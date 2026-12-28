// Server-side full-universe scan engine.
// A background job chains small batches through the Worker itself. Job state
// and per-symbol results live in D1; the last good dataset lives in R2 and is
// only replaced after a complete, validated scan.
import { SYMBOLS } from '../app/data/symbols.js';
import { buildModel } from '../app/lib/analysis.js';
import {
  BENCHMARK_INDEX, MIN_HISTORY, HISTORY_MONTHS, computeRelativeStrength, cleanMeta,
  buildBenchmarkLookup, summariseIndex, normaliseBreadth, normaliseMood, buildRow, rankRows,
} from '../app/lib/scoring.js';
import { callTool, fetchStockHistory, fetchIndexHistory, sleep } from './mcp.js';

// This hosting platform caps the outbound calls of one Worker invocation at
// about 20. A batch of 4 uses 16 MCP calls plus 1 self-trigger for the next
// batch, which leaves room for 3 MCP retries. Each batch runs in its own
// triggered invocation so it does not share that budget with context loading
// or status queries. The D1 work is kept to 3 statements for the same reason.
export const BATCH_SIZE = 4;
export const STALE_MS = 90_000;
export const COOLDOWN_MS = 60_000;
export const MAX_FAILURE_RATIO = 0.25;
export const LEASE_MS = 60_000;
export const STEP_STALE_MS = 2500;
export const SYMBOL_TIMEOUT_MS = 10_000;
// Cloudflare stops Worker-to-Worker chains after 16 nested invocations. Stop
// before that and let the next status check start a fresh chain.
export const MAX_CHAIN_DEPTH = 10;
const DATASET_KEY = 'datasets/last-good.json.gz';
const JOB_COLS = 'id, status, universe, universe_label, started_at, completed_at, heartbeat_at, lease_until, total, done, ranked, excluded, failed, data_date, error, detail, last_stock, saved_at, attempts';

const seriesRank = s => (s === 'EQ' ? 0 : s === 'BE' ? 1 : s === 'BZ' ? 2 : 3);
// Full NSE equity list bundled from the official NSE EQUITY_L file. EQ first,
// then BE and BZ, alphabetically inside each series.
export const UNIVERSE = Object.freeze(Object.keys(SYMBOLS).sort((a, b) =>
  (seriesRank(SYMBOLS[a][1]) - seriesRank(SYMBOLS[b][1])) || a.localeCompare(b)));

export function universeSymbols() { return UNIVERSE; }
export function universeLabel() { return `Full NSE equity list (${UNIVERSE.length} symbols)`; }

export function metaForSymbol(symbol) {
  const a = SYMBOLS[symbol];
  if (!a) return null;
  return {
    name: a[0] || symbol, series: a[1] || '', industry: a[2] || '', sector: a[3] || '',
    sectorSource: a[4] || '', size: a[5] || '',
    sectorLabel: a[2] || a[3] || 'Unclassified', query: symbol,
  };
}

let schemaPromise = null;
export function ensureSchema(env) {
  const db = env.DB;
  if (!schemaPromise) {
    const p = db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, status TEXT NOT NULL, token TEXT NOT NULL,
        universe TEXT NOT NULL DEFAULT 'all', universe_label TEXT NOT NULL,
        started_at TEXT NOT NULL, completed_at TEXT, heartbeat_at TEXT,
        total INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0,
        ranked INTEGER NOT NULL DEFAULT 0, excluded INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0, data_date TEXT, error TEXT, detail TEXT,
        last_stock TEXT, saved_at TEXT, context_json TEXT,
        attempts INTEGER NOT NULL DEFAULT 0, lease_until TEXT
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS job_results (
        job_id TEXT NOT NULL, symbol TEXT NOT NULL, kind TEXT NOT NULL,
        row_json TEXT, meta_json TEXT, PRIMARY KEY (job_id, symbol)
      )`),
      db.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)'),
      db.prepare('CREATE INDEX IF NOT EXISTS idx_jobs_started ON jobs(started_at DESC)'),
    ]).then(async () => {
      // Migration for databases created before the scan lease was added.
      try { await db.prepare('ALTER TABLE jobs ADD COLUMN lease_until TEXT').run(); } catch (_) { /* already exists */ }
      return true;
    }).catch(e => { schemaPromise = null; throw e; });
    schemaPromise = p;
  }
  return schemaPromise;
}

export function summarizeJob(job) {
  if (!job) return null;
  const total = Number(job.total || 0);
  const done = Number(job.done || 0);
  const heartbeat = job.heartbeat_at || null;
  const stale = job.status === 'running' && !!heartbeat && (Date.now() - Date.parse(heartbeat) > STALE_MS);
  return {
    id: job.id, status: job.status, universe: job.universe, universeLabel: job.universe_label,
    startedAt: job.started_at, completedAt: job.completed_at || null, heartbeatAt: heartbeat,
    total, done, ranked: Number(job.ranked || 0), excluded: Number(job.excluded || 0), failed: Number(job.failed || 0),
    symbolsRequested: total, symbolsRanked: Number(job.ranked || 0),
    symbolsExcluded: Number(job.excluded || 0), symbolsFailed: Number(job.failed || 0),
    dataDate: job.data_date || null, detail: job.detail || '', lastStock: job.last_stock || null,
    error: job.error || null, savedAt: job.saved_at || null, stale,
    progressPct: total ? Math.min(100, Math.round(done / total * 100)) : 0,
  };
}

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

async function getJob(db, id) {
  return db.prepare(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`).bind(id).first();
}

async function getRunning(db) {
  return db.prepare(`SELECT ${JOB_COLS}, token FROM jobs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1`).first();
}

async function markTriggerFailure(env, jobId, msg) {
  try {
    await env.DB.prepare("UPDATE jobs SET detail = ? WHERE id = ? AND status = 'running'")
      .bind(`Continuation could not start: ${msg}`.slice(0, 300), jobId).run();
  } catch (_) { /* best effort */ }
}

async function triggerStep(env, origin, jobId, token, chainDepth = 1) {
  try {
    const res = await fetch(`${origin}/api/scan/step`, {
      method: 'POST',
      headers: {
        'X-Scan-Token': token, 'X-Scan-Trigger': '1', 'X-Scan-Chain': String(chainDepth),
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    const txt = await res.text().catch(() => '');
    if (!res.ok) {
      const msg = `HTTP ${res.status} from ${origin}/api/scan/step ${txt.slice(0, 140)}`.trim();
      await markTriggerFailure(env, jobId, msg);
      return { ok: false, error: msg };
    }
    return { ok: true };
  } catch (e) {
    const msg = `${String(e?.message || e).slice(0, 180)} (origin ${origin})`;
    await markTriggerFailure(env, jobId, msg);
    return { ok: false, error: msg };
  }
}

// Start the next batch in its own Worker invocation. A batch run inside the
// current request would share its subrequest budget with context loading or
// status queries, which can push a large batch over the free-plan limit.
async function kickJob(env, origin, job, depth = 1) {
  const jobId = job.id;
  const t = await triggerStep(env, origin, jobId, job.token, depth);
  if (!t.ok) {
    try {
      await env.DB.prepare("UPDATE jobs SET detail = ?, lease_until = NULL WHERE id = ? AND status = 'running'")
        .bind(`Batch saved. Waiting to resume. Trigger: ${t.error || 'unknown error'}`.slice(0, 300), jobId).run();
    } catch (_) { /* best effort */ }
  }
  return t;
}

async function releaseLease(db, jobId) {
  try { await db.prepare('UPDATE jobs SET lease_until = NULL WHERE id = ?').bind(jobId).run(); } catch (_) { /* ignore */ }
}

async function loadContext() {
  const bench = await fetchIndexHistory(BENCHMARK_INDEX, 24, { retries: 2 });
  const benchRows = bench.rows || [];
  const lookup = buildBenchmarkLookup(benchRows);
  if (lookup.rows < 30) throw new Error('The Nifty 500 benchmark history is too short.');
  const [breadthRes, moodRes] = await Promise.allSettled([
    callTool('get_market_breadth', { date: 'today' }, { retries: 1 }),
    callTool('get_market_mood', { date: 'today' }, { retries: 1 }),
  ]);
  const benchmark = {
    name: BENCHMARK_INDEX, from: lookup.from, to: lookup.to, sessions: lookup.rows,
    summary: summariseIndex(benchRows, BENCHMARK_INDEX),
  };
  const breadth = breadthRes.status === 'fulfilled' ? normaliseBreadth(breadthRes.value, lookup.to) : null;
  const mood = moodRes.status === 'fulfilled' ? normaliseMood(moodRes.value) : null;
  return { benchRows, benchmark, market: { breadth, mood }, latestDate: lookup.to };
}

/** Start a full-universe background scan. */
export async function startScan(env, ctx, origin, opts = {}) {
  await ensureSchema(env);
  const db = env.DB;
  const now = new Date().toISOString();
  const running = await getRunning(db);
  if (running) {
    const staleCutoff = new Date(Date.now() - STALE_MS).toISOString();
    if (running.heartbeat_at && running.heartbeat_at >= staleCutoff) {
      return { status: 409, body: { error: 'A full NSE scan is already running.', job: summarizeJob(running) } };
    }
    await db.prepare("UPDATE jobs SET heartbeat_at = ?, detail = ?, lease_until = NULL WHERE id = ? AND status = 'running'")
      .bind(now, 'Resuming background scan', running.id).run();
    await kickJob(env, origin, running, 1);
    return { status: 202, body: { resumed: true, job: summarizeJob({ ...running, heartbeat_at: now, detail: 'Resuming background scan' }) } };
  }

  const last = await db.prepare(`SELECT ${JOB_COLS} FROM jobs ORDER BY started_at DESC LIMIT 1`).first();
  if (last && last.completed_at && (last.status === 'completed' || last.status === 'partial')) {
    const age = Date.now() - Date.parse(last.completed_at);
    if (age >= 0 && age < COOLDOWN_MS) {
      return {
        status: 429,
        body: {
          error: `The last scan finished less than a minute ago. Try again in ${Math.max(1, Math.ceil((COOLDOWN_MS - age) / 1000))} seconds.`,
          job: summarizeJob(last),
        },
      };
    }
  }

  const all = universeSymbols();
  const limit = Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0
    ? Math.min(all.length, Math.floor(Number(opts.limit))) : 0;
  const total = limit || all.length;
  const label = limit ? `Preview test subset (first ${total} of ${all.length} symbols)` : universeLabel();
  const jobId = crypto.randomUUID();
  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
  await db.batch([
    db.prepare('DELETE FROM job_results'),
    db.prepare(`INSERT INTO jobs (id, status, token, universe, universe_label, started_at, heartbeat_at, total, done, ranked, excluded, failed, detail)
      VALUES (?, 'running', ?, 'all', ?, ?, ?, ?, 0, 0, 0, 0, ?)`)
      .bind(jobId, token, label, now, now, total, 'Fetching Nifty 500 benchmark, market breadth and India VIX'),
  ]);

  let context;
  try {
    context = await loadContext();
  } catch (e) {
    const msg = String(e?.message || e).slice(0, 400);
    const failedAt = new Date().toISOString();
    await db.prepare("UPDATE jobs SET status = 'failed', completed_at = ?, error = ?, detail = ? WHERE id = ?")
      .bind(failedAt, msg, 'Could not load market context', jobId).run();
    const row = await getJob(db, jobId);
    return { status: 502, body: { error: `Could not start the full scan: ${msg}. The last good dataset is unchanged.`, job: summarizeJob(row) } };
  }
  const ready = new Date().toISOString();
  await db.prepare("UPDATE jobs SET context_json = ?, data_date = ?, heartbeat_at = ?, detail = ? WHERE id = ? AND status = 'running'")
    .bind(JSON.stringify(context), context.latestDate, ready, 'Starting background scan', jobId).run();
  // Start the first batch in its own invocation. If this trigger fails, the
  // waiting marker lets the next status check start it.
  await kickJob(env, origin, { id: jobId, token }, 1);
  const row = await getJob(db, jobId);
  return { status: 202, body: { job: summarizeJob(row) } };
}

/** Handle an internal step trigger. Responds at once; the batch runs in waitUntil. */
export async function handleStep(env, ctx, origin, token, chainDepth = 0) {
  if (!token) return { status: 403, body: { error: 'Missing scan token.' } };
  const row = await env.DB.prepare('SELECT id, status, done, total FROM jobs WHERE token = ? LIMIT 1').bind(token).first();
  if (!row || row.status !== 'running') return { status: 200, body: { ok: true, stopped: true } };
  ctx.waitUntil(processBatch(env, ctx, origin, row.id, {
    chainDepth, expectedDone: Number(row.done || 0), total: Number(row.total || 0),
  }).catch(e => recordBatchError(env, row.id, e)));
  return { status: 202, body: { accepted: true, jobId: row.id } };
}

async function recordBatchError(env, jobId, err) {
  try {
    const job = await env.DB.prepare('SELECT id, status, attempts FROM jobs WHERE id = ?').bind(jobId).first();
    if (!job || job.status !== 'running') return;
    const attempts = Number(job.attempts || 0) + 1;
    const msg = String(err?.message || err).slice(0, 400);
    if (attempts >= 5) {
      const now = new Date().toISOString();
      await env.DB.prepare("UPDATE jobs SET status = 'failed', completed_at = ?, error = ?, detail = ?, attempts = ?, lease_until = NULL WHERE id = ? AND status = 'running'")
        .bind(now, `Background batch failed 5 times: ${msg}. The last good dataset is unchanged.`, 'Scan failed; last good dataset kept', attempts, jobId).run();
    } else {
      const staleHeartbeat = new Date(Date.now() - STALE_MS - 1000).toISOString();
      await env.DB.prepare('UPDATE jobs SET attempts = ?, error = ?, detail = ?, heartbeat_at = ?, lease_until = NULL WHERE id = ? AND status = ?')
        .bind(attempts, msg, `Batch error: ${msg}. Waiting to resume.`, staleHeartbeat, jobId, 'running').run();
    }
  } catch (_) { /* best effort */ }
}

async function scanSymbol(symbol, job, context, lookup) {
  const meta = cleanMeta(symbol, metaForSymbol(symbol));
  try {
    const stock = await fetchStockHistory(symbol, HISTORY_MONTHS, { retries: 1, retryDelayMs: 500, timeoutMs: SYMBOL_TIMEOUT_MS });
    const stockRows = stock.rows || [];
    if (!stockRows.length) {
      return { symbol, kind: 'excluded', meta: { name: meta.name, reason: 'No daily OHLCV history was returned.' } };
    }
    if (stockRows.length < MIN_HISTORY) {
      return { symbol, kind: 'excluded', meta: { name: meta.name, reason: `Insufficient history: ${stockRows.length} sessions; at least ${MIN_HISTORY} are needed for EMA 200.` } };
    }
    const lastDate = stockRows[stockRows.length - 1].date;
    if (lastDate !== job.data_date) {
      return { symbol, kind: 'excluded', meta: { name: meta.name, reason: `Stale data: last trade date ${lastDate}; the latest market session is ${job.data_date}.` } };
    }
    const ctx = {
      symbol, meta, lookup: null, asOf: job.data_date, fetchedAt: new Date().toISOString(),
      stock: { rows: stockRows },
      indices: { [BENCHMARK_INDEX]: { index: BENCHMARK_INDEX, rows: context.benchRows } },
      indexPerf: {},
      extras: {},
      failures: [],
    };
    let M;
    try {
      M = buildModel(ctx);
    } catch (e) {
      return { symbol, kind: 'failed', meta: { name: meta.name, error: String(e?.message || e).slice(0, 240) } };
    }
    const rs = computeRelativeStrength(M, lookup);
    const row = buildRow(M, meta, rs);
    if (!row) {
      return { symbol, kind: 'excluded', meta: { name: meta.name, reason: 'Technical strength could not be scored from the returned data.' } };
    }
    return { symbol, kind: 'ranked', row };
  } catch (e) {
    return { symbol, kind: 'failed', meta: { name: meta.name, error: String(e?.message || e).slice(0, 240) } };
  }
}

export async function processBatch(env, ctx, origin, jobId, opts = {}) {
  const db = env.DB;
  const all = universeSymbols();

  // The trigger already read done and total from the job row. Requiring the
  // same done value in the claim means a stale trigger cannot start a duplicate
  // batch. The claim returns the fresh job row, so this takes one D1 statement.
  let expDone = opts.expectedDone;
  let expTotal = opts.total;
  if (expDone === undefined || expTotal === undefined) {
    const p = await db.prepare('SELECT done, total FROM jobs WHERE id = ?').bind(jobId).first();
    if (!p) return false;
    expDone = Number(p.done || 0);
    expTotal = Number(p.total || 0);
  }
  const total = Math.min(Number(expTotal || 0), all.length);
  const start = Number(expDone || 0);
  const batch = all.slice(start, Math.min(total, start + BATCH_SIZE));
  const claimDetail = batch.length
    ? `Scanning ${batch[0]} to ${batch[batch.length - 1]} (${start + 1}–${start + batch.length} of ${total})`
    : 'Finishing scan';
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseUntil = new Date(nowMs + LEASE_MS).toISOString();
  const job = await db.prepare(
    `UPDATE jobs SET lease_until = ?, heartbeat_at = ?, detail = ?, last_stock = ?
     WHERE id = ? AND status = 'running' AND done = ? AND (lease_until IS NULL OR lease_until < ?)
     RETURNING ${JOB_COLS}, context_json, token`
  ).bind(leaseUntil, nowIso, claimDetail, batch[0] || null, jobId, start, nowIso).first();
  if (!job) return false;
  if (start >= total) { await finalizeJob(env, jobId); return true; }
  if (!job.context_json) {
    await releaseLease(db, jobId);
    throw new Error('Market context is missing for this job.');
  }
  const context = JSON.parse(job.context_json);
  const lookup = buildBenchmarkLookup(context.benchRows || []);

  // Fetch the whole batch at the same time. The MCP client schedules every
  // HTTP call through one paced queue, so this raises throughput without
  // bursting the upstream. Each symbol still fetches its 4 history chunks in
  // order (the next chunk needs the previous next_end_date).
  const results = await Promise.all(batch.map(symbol => scanSymbol(symbol, job, context, lookup)));
  let ranked = Number(job.ranked || 0), excluded = Number(job.excluded || 0), failed = Number(job.failed || 0);
  for (const r of results) {
    if (r.kind === 'ranked') ranked++;
    else if (r.kind === 'excluded') excluded++;
    else failed++;
  }

  const done = start + results.length;
  const final = done >= total;
  const now = new Date().toISOString();
  // Two D1 statements: the guarded job update, then all result rows in one
  // multi-row insert. Fewer statements leave subrequest room for MCP retries.
  // If the job was cancelled meanwhile the guarded UPDATE changes nothing,
  // the inserted rows are ignored, and finalize does not run.
  const saved = await db.batch([
    db.prepare(
      `UPDATE jobs SET done = ?, ranked = ?, excluded = ?, failed = ?, heartbeat_at = ?, detail = ?, last_stock = ?, attempts = 0, error = NULL${final ? '' : ', lease_until = NULL'} WHERE id = ? AND status = 'running'`
    ).bind(done, ranked, excluded, failed, now, `${done} of ${total} checked`, batch[batch.length - 1], jobId),
    db.prepare(
      `INSERT OR REPLACE INTO job_results (job_id, symbol, kind, row_json, meta_json) VALUES ${results.map(() => '(?, ?, ?, ?, ?)').join(', ')}`
    ).bind(...results.flatMap(r => [jobId, r.symbol, r.kind, r.row ? JSON.stringify(r.row) : null, r.meta ? JSON.stringify(r.meta) : null])),
  ]);
  if (!(saved?.[0]?.meta?.changes > 0)) return false;

  if (final) { await finalizeJob(env, jobId); return true; }

  // Stop a self-triggered chain before the runtime nesting limit. The next
  // status check (open page or external ping) starts a fresh chain.
  const depth = Math.max(0, Number(opts.chainDepth) || 0);
  const waitingDetail = `Batch saved. Waiting to resume at ${done} of ${total}.`;
  if (depth >= MAX_CHAIN_DEPTH) {
    await db.prepare("UPDATE jobs SET detail = ? WHERE id = ? AND status = 'running'").bind(waitingDetail, jobId).run();
    return true;
  }

  let t = await triggerStep(env, origin, jobId, job.token, depth + 1);
  if (!t.ok && !t.stopped) {
    await sleep(1000);
    t = await triggerStep(env, origin, jobId, job.token, depth + 1);
  }
  if (!t.ok && !t.stopped) {
    await db.prepare("UPDATE jobs SET detail = ? WHERE id = ? AND status = 'running'")
      .bind(`${waitingDetail}${t.error ? ' Trigger: ' + t.error : ''}`.slice(0, 300), jobId).run();
  }
  return true;
}

// Gzip a list of JSON text chunks without building one large string in memory.
async function gzipJsonChunks(chunks) {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  const parts = [];
  const pumping = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) parts.push(value);
    }
  })();
  const enc = new TextEncoder();
  let buf = '';
  for (const chunk of chunks) {
    buf += chunk;
    if (buf.length >= 64 * 1024) { await writer.write(enc.encode(buf)); buf = ''; }
  }
  if (buf) await writer.write(enc.encode(buf));
  await writer.close();
  await pumping;
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out.buffer;
}

// Stream the dataset JSON: fixed fields, then rows one at a time, then the rest.
function* datasetChunks(head, rows, tail) {
  yield JSON.stringify(head).slice(0, -1) + ',"rows":[';
  let first = true;
  for (const row of rows) {
    yield (first ? '' : ',') + JSON.stringify(row);
    first = false;
  }
  yield '],' + JSON.stringify(tail).slice(1);
}

export async function finalizeJob(env, jobId) {
  const db = env.DB;
  const job = await db.prepare(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`).bind(jobId).first();
  if (!job || job.status !== 'running') return;
  const context = await db.prepare('SELECT context_json FROM jobs WHERE id = ?').bind(jobId).first();
  let ctxData = {};
  try { ctxData = context?.context_json ? JSON.parse(context.context_json) : {}; } catch (_) { ctxData = {}; }

  const rows = [], excluded = [], failures = [];
  let cursor = '';
  for (;;) {
    const page = await db.prepare(
      'SELECT symbol, kind, row_json, meta_json FROM job_results WHERE job_id = ? AND symbol > ? ORDER BY symbol LIMIT 400'
    ).bind(jobId, cursor).all();
    const list = page.results || [];
    if (!list.length) break;
    for (const rec of list) {
      let meta = {};
      try { meta = rec.meta_json ? JSON.parse(rec.meta_json) : {}; } catch (_) { meta = {}; }
      if (rec.kind === 'ranked' && rec.row_json) {
        try { const row = JSON.parse(rec.row_json); rows.push(row); } catch (_) { failures.push({ symbol: rec.symbol, name: meta.name || rec.symbol, error: 'Stored row was unreadable.' }); }
      } else if (rec.kind === 'excluded') {
        excluded.push({ symbol: rec.symbol, name: meta.name || '', reason: meta.reason || 'Excluded' });
      } else {
        failures.push({ symbol: rec.symbol, name: meta.name || rec.symbol, error: meta.error || 'Unknown error' });
      }
    }
    cursor = list[list.length - 1].symbol;
    if (list.length < 400) break;
  }

  const total = Number(job.total || 0);
  const failureRatio = total ? failures.length / total : 1;
  if (!rows.length || failureRatio > MAX_FAILURE_RATIO) {
    const now = new Date().toISOString();
    const reason = !rows.length ? 'No stock could be ranked.' : `${failures.length} of ${total} symbols failed (more than ${Math.round(MAX_FAILURE_RATIO * 100)}%).`;
    await db.prepare("UPDATE jobs SET status = 'failed', completed_at = ?, error = ?, detail = ?, lease_until = NULL WHERE id = ? AND status = 'running'")
      .bind(now, `${reason} The last good dataset is unchanged.`, 'Scan failed validation; last good dataset kept.', jobId).run();
    await db.prepare('DELETE FROM job_results WHERE job_id = ?').bind(jobId).run();
    return;
  }

  // Do not overwrite the last good dataset if the job was cancelled meanwhile.
  const fresh = await db.prepare('SELECT status FROM jobs WHERE id = ?').bind(jobId).first();
  if (!fresh || fresh.status !== 'running') return;

  rankRows(rows);
  const completedAt = new Date().toISOString();
  const status = failures.length > 0 ? 'partial' : 'completed';
  const head = {
    version: 2, source: 'server', jobId, status,
    savedAt: completedAt, lastGoodAt: completedAt, startedAt: job.started_at, completedAt,
    dataDate: job.data_date,
    universeLabel: job.universe_label,
    symbolsRequested: total, symbolsRanked: rows.length,
    symbolsExcluded: excluded.length, symbolsFailed: failures.length,
  };
  const tail = {
    excluded, failures,
    benchmark: ctxData.benchmark || null,
    market: ctxData.market || { breadth: null, mood: null },
    job: summarizeJob({ ...job, status, completed_at: completedAt, saved_at: completedAt, ranked: rows.length, excluded: excluded.length, failed: failures.length }),
  };
  const gz = await gzipJsonChunks(datasetChunks(head, rows, tail));
  await env.FILES.put(DATASET_KEY, gz, {
    httpMetadata: { contentType: 'application/octet-stream' },
    customMetadata: { jobId, dataDate: job.data_date || '', status },
  });
  const summary = {
    jobId, dataDate: job.data_date, status, savedAt: completedAt, completedAt, startedAt: job.started_at,
    universeLabel: job.universe_label, symbolsRequested: total, symbolsRanked: rows.length,
    symbolsExcluded: excluded.length, symbolsFailed: failures.length, bytes: gz.byteLength, source: 'server',
  };
  await db.batch([
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_good', ?)").bind(JSON.stringify(summary)),
    db.prepare("UPDATE jobs SET status = ?, completed_at = ?, saved_at = ?, heartbeat_at = ?, detail = ?, error = NULL, lease_until = NULL WHERE id = ? AND status = 'running'")
      .bind(status, completedAt, completedAt, completedAt, `Completed: ${rows.length} ranked, ${excluded.length} excluded, ${failures.length} failed`, jobId),
  ]);
  await db.prepare('DELETE FROM job_results WHERE job_id = ?').bind(jobId).run();
}

/** Status, last good summary, and recent job history. Also resumes stalled jobs. */
export async function getStatus(env, ctx, origin) {
  await ensureSchema(env);
  const db = env.DB;
  let job = await db.prepare(`SELECT ${JOB_COLS} FROM jobs ORDER BY started_at DESC LIMIT 1`).first();
  let recovering = false;
  const running = await getRunning(db);
  if (running) {
    const nowMs = Date.now();
    const hbAge = running.heartbeat_at ? nowMs - Date.parse(running.heartbeat_at) : Infinity;
    const leaseFree = !running.lease_until || Date.parse(running.lease_until) < nowMs;
    // A job that paused at a chain boundary says so in its detail. Resume it
    // on the first status call (for example, the moment the page opens).
    const pausedWaiting = typeof running.detail === 'string' && running.detail.startsWith('Batch saved. Waiting to resume');
    if (leaseFree && (hbAge > STEP_STALE_MS || pausedWaiting)) {
      // The self-trigger did not run (or the job paused at a chain boundary).
      // Start a fresh step invocation; the lease prevents duplicate batches.
      recovering = true;
      await kickJob(env, origin, running, 1);
    }
    job = await db.prepare(`SELECT ${JOB_COLS} FROM jobs WHERE id = ?`).bind(running.id).first();
  }
  const metaRow = await db.prepare("SELECT value FROM meta WHERE key = 'last_good'").bind().first();
  let lastGood = null;
  try { lastGood = metaRow ? JSON.parse(metaRow.value) : null; } catch (_) { lastGood = null; }
  const hist = await db.prepare(`SELECT ${JOB_COLS} FROM jobs ORDER BY started_at DESC LIMIT 10`).all();
  return {
    job: summarizeJob(job),
    activeJob: running ? summarizeJob(job) : null,
    lastGood,
    history: (hist.results || []).map(summarizeJob),
    recovering,
    serverTime: new Date().toISOString(),
  };
}

export async function cancelScan(env) {
  await ensureSchema(env);
  const db = env.DB;
  const running = await getRunning(db);
  if (!running) return { status: 200, body: { cancelled: false, job: null, message: 'No full NSE scan is running.' } };
  const now = new Date().toISOString();
  const res = await db.prepare(
    "UPDATE jobs SET status = 'cancelled', completed_at = ?, heartbeat_at = ?, detail = ?, lease_until = NULL WHERE id = ? AND status = 'running'"
  ).bind(now, now, 'Cancelled by user. Last good dataset is unchanged.', running.id).run();
  await db.prepare('DELETE FROM job_results WHERE job_id = ?').bind(running.id).run();
  const row = await getJob(db, running.id);
  return { status: 200, body: { cancelled: (res.meta?.changes || 0) > 0, job: summarizeJob(row) } };
}

export async function getDatasetResponse(env) {
  if (!env.FILES) return jsonResponse({ error: 'Server storage is not configured.' }, 503);
  const obj = await env.FILES.get(DATASET_KEY);
  if (!obj) return jsonResponse({ error: 'No server dataset has been built yet.' }, 404);
  // The object is stored gzipped. Inflate here and return plain JSON without a
  // Content-Encoding header so the edge/browser handles transfer encoding once.
  const gz = await obj.arrayBuffer();
  const plain = await new Response(
    new Response(gz).body.pipeThrough(new DecompressionStream('gzip'))
  ).arrayBuffer();
  return new Response(plain, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(plain.byteLength),
      'Cache-Control': 'no-store',
      'X-Dataset-Job': obj.customMetadata?.jobId || '',
    },
  });
}

export { jsonResponse };
