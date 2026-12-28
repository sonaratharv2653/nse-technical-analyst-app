// Server-side NSE Bhavcopy MCP client for the background full-universe scan.
// The upstream sits behind rate control: fast bursts get HTTP 403
// "Access Denied", while a steady pace of about 10-12 calls/s with a few
// calls in flight is accepted. The scheduler below keeps a fixed start gap,
// caps concurrent calls, and pauses every queued call after a 403/429 so the
// limit can recover instead of hammering the upstream.
const UPSTREAM = 'https://mcp.nseindia.in/bhavcopy/cm/mcp';
export const MIN_START_GAP_MS = 90;   // about 11 calls per second
export const MAX_INFLIGHT = 8;        // calls in flight at the same time
let rpcId = 1;
const queue = [];
let nextStart = 0;
let pauseUntil = 0;
let inflight = 0;
let pumping = false;

export function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function pump() {
  if (pumping) return;
  pumping = true;
  (async () => {
    while (queue.length) {
      const wait = Math.max(nextStart, pauseUntil) - Date.now();
      if (wait > 0) { await sleep(wait); continue; }
      if (inflight >= MAX_INFLIGHT) { await sleep(10); continue; }
      const job = queue.shift();
      nextStart = Date.now() + MIN_START_GAP_MS;
      inflight++;
      Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => { inflight--; });
    }
    pumping = false;
    if (queue.length) pump();
  })().catch(() => { pumping = false; });
}

function enqueue(fn) {
  return new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    pump();
  });
}

function parseBody(text) {
  const t = text.trim();
  if (!t) throw new Error('Empty response from NSE MCP');
  if (t.startsWith('{') || t.startsWith('[')) {
    const j = JSON.parse(t);
    return Array.isArray(j) ? j[j.length - 1] : j;
  }
  let out = null;
  for (const line of t.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        try { out = JSON.parse(payload); } catch (_) { /* ignore keepalive */ }
      }
    }
  }
  if (!out) throw new Error('Unreadable response from NSE MCP');
  return out;
}

function parseToolResult(result) {
  if (!result) return null;
  const content = result.content || [];
  for (const c of content) {
    if (c.type === 'text' && typeof c.text === 'string') {
      try { return JSON.parse(c.text); } catch (_) { return { text: c.text }; }
    }
  }
  if (result.structuredContent) return result.structuredContent;
  return result;
}

async function rpc(method, params, timeoutMs = 45000) {
  return enqueue(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(UPSTREAM, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2025-06-18',
          'Origin': 'https://mcp.nseindia.in',
          'User-Agent': 'nse-technical-analyst-app/2.0',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const limited = res.status === 403 || res.status === 429;
        const err = new Error(limited
          ? `NSE MCP rate limited (HTTP ${res.status})`
          : `NSE MCP HTTP ${res.status}${text ? ': ' + text.slice(0, 200) : ''}`);
        err.status = res.status;
        err.rateLimited = limited;
        throw err;
      }
      const msg = parseBody(text);
      if (msg && msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error));
      if (!msg || !('result' in msg)) throw new Error('Invalid response from NSE MCP');
      return msg.result;
    } finally {
      clearTimeout(timer);
    }
  });
}

export async function callTool(name, args = {}, opts = {}) {
  const retries = opts.retries ?? 2;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await rpc('tools/call', { name, arguments: args }, opts.timeoutMs ?? 45000);
      if (r && r.isError) {
        const parsed = parseToolResult(r);
        throw new Error(parsed?.error || parsed?.text || `Tool ${name} failed`);
      }
      if (!r || typeof r !== 'object' || (!r.content && !r.structuredContent)
        || (Array.isArray(r.content) && r.content.length === 0 && !r.structuredContent)) {
        throw new Error(`Empty result from NSE MCP tool ${name}`);
      }
      const out = parseToolResult(r);
      if (out && typeof out === 'object' && !Array.isArray(out) && Object.keys(out).length === 0) {
        throw new Error(`Empty object result from NSE MCP tool ${name}`);
      }
      return out;
    } catch (e) {
      lastErr = e;
      if (e?.rateLimited) {
        // Pause the whole queue, not only this call, so the rate window recovers.
        const backoff = Math.min(10_000, 1_500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 300);
        pauseUntil = Math.max(pauseUntil, Date.now() + backoff);
      }
      if (attempt < retries) {
        const base = opts.retryDelayMs ?? 700 * (attempt + 1);
        const wait = e?.rateLimited ? Math.max(base, pauseUntil - Date.now()) : base;
        await sleep(wait);
      }
    }
  }
  throw lastErr;
}

export async function fetchStockHistory(symbol, months = 12, opts = {}) {
  const chunks = [];
  let end = 'today';
  const maxChunks = Math.max(1, Math.ceil(months / 3));
  for (let i = 0; i < maxChunks; i++) {
    const d = await callTool('get_stock_history', { symbol, months: 3, endDate: end }, opts);
    chunks.push(d);
    const nxt = d?.next_end_date;
    if (!nxt || nxt === end) break;
    end = nxt;
  }
  const byDate = new Map();
  for (const ch of chunks) for (const r of (ch.data || [])) byDate.set(r.date, r);
  const rows = [...byDate.keys()].sort().map(k => byDate.get(k));
  return { rows, chunks: chunks.map(c => ({ from: c.from_date, to: c.to_date, days: c.trading_days })) };
}

export async function fetchIndexHistory(name, months = 24, opts = {}) {
  const chunks = [];
  let end = 'today', remaining = months;
  while (remaining > 0) {
    const m = Math.min(12, remaining);
    const d = await callTool('get_index_history', { indexName: name, months: m, endDate: end }, opts);
    chunks.push(d);
    remaining -= m;
    const nxt = d?.next_end_date;
    if (!nxt || nxt === end) break;
    end = nxt;
  }
  const byDate = new Map();
  for (const ch of chunks) for (const r of (ch.data || [])) byDate.set(r.date, r);
  const rows = [...byDate.keys()].sort().map(k => byDate.get(k));
  return { index: name, rows };
}
