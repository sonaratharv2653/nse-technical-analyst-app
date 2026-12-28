// UI controller for the NSE Technical Strength Screener.
// Primary dataset: the server-side full-NSE background scan (D1 job state,
// R2 last good dataset). Fallback: the browser scan for starter/custom
// watchlists, kept in localStorage so a failed refresh never replaces it.
import { SYMBOLS } from './data/symbols.js';
import {
  runScreen, buildSectorRows, STARTER_SYMBOLS, MAX_UNIVERSE,
  STRENGTH_LABELS, SCORE_WEIGHTS, BENCHMARK_INDEX,
} from './lib/screener.js';
import { buildReport } from './lib/report.js';
import { esc, fmtInr, fmtPct, fmtNum, fmtInt, fmtDate } from './lib/format.js';

const $ = (id) => document.getElementById(id);
const CACHE_KEY = 'nseScreenerV1';
const SOURCE_PREF_KEY = 'nseScreenerSource';
const TABS = ['overview', 'rankings', 'sectors', 'status'];
const RS_KEYS = ['1M', '3M', '6M', '1Y'];

const state = {
  rows: [], excluded: [], failures: [], job: null, history: [],
  models: new Map(), dataDate: null, lastGoodAt: null, savedAt: null,
  benchmark: null, market: { breadth: null, mood: null }, universeLabel: '', sectorRows: [],
  source: 'none', serverInfo: null, serverAvailable: false, serverChecked: false, serverInitDone: false,
  loadingServer: false, serverDatasetJob: null, serverDatasetStatus: null, serverError: '',
};
let running = false;
let startingServer = false;
let pollTimer = null;
let pollBusy = false;
let activeTab = 'overview';
let currentDetail = null;
let page = 1;
let pageSize = 20;
let filters = { search: '', sector: '', strength: '', minScore: '', trend: '', decision: '', turnover: '' };
let sort = { key: 'rank', dir: 1 };

// ---------- Formatting helpers ----------
function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(d) + ' IST';
  } catch (_) { return d.toLocaleString(); }
}
function fmtPp(x) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  const v = Number(x);
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + ' pp';
}
function fmtPp2(x) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  const v = Number(x);
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + ' pp';
}
function signClass(x) { return x > 0 ? 'up' : x < 0 ? 'down' : 'flat'; }
function dirGlyph(d) { return d === 'up' ? '↑' : d === 'down' ? '↓' : '→'; }
function dirWord(d) { return d === 'up' ? 'up' : d === 'down' ? 'down' : 'sideways'; }
function fmtTurnoverCr(x) { return (x === null || x === undefined || !Number.isFinite(Number(x))) ? '—' : `₹${fmtNum(x, 1)} cr`; }
function chip(text, tone, title = '') {
  return `<span class="chip ${esc(tone || 'neu')}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
}

// ---------- Symbol metadata ----------
function metaFor(symbol) {
  const a = SYMBOLS[symbol];
  if (!a) return null;
  return {
    name: a[0] || symbol, series: a[1] || '', industry: a[2] || '', sector: a[3] || '',
    sectorSource: a[4] || '', size: a[5] || '', sectorLabel: a[2] || a[3] || 'Unclassified', query: symbol,
  };
}

// ---------- Persistence ----------
function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return false;
    const c = JSON.parse(raw);
    if (!c || c.version !== 1 || !Array.isArray(c.rows)) return false;
    if (!c.rows.every(r => r && typeof r.symbol === 'string')) return false;
    state.rows = c.rows;
    state.excluded = Array.isArray(c.excluded) ? c.excluded : [];
    state.failures = Array.isArray(c.failures) ? c.failures : [];
    state.job = c.job || null;
    state.history = Array.isArray(c.history) ? c.history : [];
    state.dataDate = c.dataDate || null;
    state.lastGoodAt = c.lastGoodAt || null;
    state.savedAt = c.savedAt || null;
    state.benchmark = c.benchmark || null;
    state.market = c.market && typeof c.market === 'object' ? c.market : { breadth: null, mood: null };
    state.universeLabel = c.universeLabel || '';
    state.sectorRows = buildSectorRows(state.rows);
    state.models = new Map();
    state.source = 'browser';
    return true;
  } catch (e) {
    console.warn('Could not read the saved screener scan:', e);
    return false;
  }
}

function peekLocalCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (!c || c.version !== 1 || !Array.isArray(c.rows)) return null;
    return c;
  } catch (_) { return null; }
}
function getSourcePref() { try { return localStorage.getItem(SOURCE_PREF_KEY); } catch (_) { return null; } }
function setSourcePref(src) { try { localStorage.setItem(SOURCE_PREF_KEY, src); } catch (_) { /* ignore */ } }

function saveCache() {
  try {
    const payload = {
      version: 1, savedAt: state.savedAt || new Date().toISOString(), dataDate: state.dataDate,
      lastGoodAt: state.lastGoodAt, rows: state.rows, excluded: state.excluded, failures: state.failures,
      job: state.job, history: state.history.slice(0, 10), benchmark: state.benchmark,
      market: state.market, universeLabel: state.universeLabel,
    };
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    return true;
  } catch (e) {
    console.warn('Could not save the screener scan:', e);
    return false;
  }
}

// ---------- Banner and progress ----------
function showBanner(type, title, text) {
  const b = $('banner');
  b.className = `banner ${type}`;
  b.hidden = false;
  b.innerHTML = `<div><strong>${esc(title)}</strong><span>${esc(text)}</span></div><button type="button" class="banner-close" data-action="dismiss-banner" aria-label="Dismiss message">×</button>`;
}
function hideBanner() { $('banner').hidden = true; $('banner').textContent = ''; }

function updateButtons() {
  const sj = state.serverInfo?.job;
  const serverRunning = !!(sj && sj.status === 'running');
  document.querySelectorAll('[data-action="refresh"]').forEach(btn => {
    if (running) { btn.disabled = true; btn.textContent = 'Browser scan running…'; }
    else if (startingServer) { btn.disabled = true; btn.textContent = 'Starting server scan…'; }
    else if (serverRunning) { btn.disabled = true; btn.textContent = `Full NSE scan running (${fmtInt(sj.done || 0)} / ${fmtInt(sj.total || 0)})…`; }
    else { btn.disabled = false; btn.textContent = 'Refresh Full NSE Scan'; }
  });
  const b = $('runBrowserScan');
  if (b) {
    b.disabled = running || serverRunning || startingServer;
    b.textContent = running ? 'Browser scan running…' : 'Run browser scan';
    b.title = serverRunning ? 'A full NSE server scan is running. Cancel it or wait before using the browser fallback.' : '';
  }
  const cancel = $('cancelServerScan');
  if (cancel) cancel.hidden = !(serverRunning && !running);
}

function activeProgress() {
  if (running) return { kind: 'browser', job: state.job };
  const sj = state.serverInfo?.job;
  if (sj && sj.status === 'running') return { kind: 'server', job: sj };
  return null;
}

function applyProgress() {
  const p = activeProgress();
  const card = $('progressCard');
  if (!p || !p.job) { card.hidden = true; updateButtons(); return; }
  card.hidden = false;
  const job = p.job || {};
  const total = Math.max(1, Number(job.total || job.symbolsRequested || 1));
  const done = Math.max(0, Math.min(total, Number(job.done || 0)));
  const finished = p.kind === 'browser' && job.stage === 'done';
  const pct = finished ? 100 : Math.round(done / total * 100);
  $('progressBar').style.width = `${pct}%`;
  $('progressTrack')?.setAttribute('aria-valuenow', String(pct));
  if (p.kind === 'server') {
    $('progressCount').textContent = `${done} of ${total} checked · ${pct}%`;
    $('progressTitle').textContent = `Full NSE background scan${done ? ` — ${fmtInt(done)} of ${fmtInt(total)} checked` : ''}`;
    $('progressDetail').textContent = /^Batch saved\. Waiting to resume/.test(job.detail || '')
      ? 'Paused between batches. This page resumes it automatically…'
      : (job.detail || 'Working on the server…');
  } else {
    $('progressCount').textContent = job.stage === 'benchmark' ? 'Market context'
      : job.stage === 'done' ? 'Ranking ready' : `${done} of ${total} checked`;
    $('progressTitle').textContent = job.stage === 'benchmark' ? 'Fetching market context…'
      : job.stage === 'done' ? 'Building the ranking…'
        : job.stage === 'stock-done' ? `Checked ${job.symbol || 'stock'} (${done} of ${total})`
          : `Scanning ${job.symbol || 'stocks'} (${Math.min(done + 1, total)} of ${total})`;
    $('progressDetail').textContent = job.detail || 'Working…';
  }
  updateButtons();
}

// ---------- Status and tabs ----------
function renderHeaderStatus() {
  const el = $('topStatus');
  const sj = state.serverInfo?.job;
  const serverRunning = !!(sj && sj.status === 'running');
  if (running) {
    el.className = 'pill run';
    el.textContent = `Browser scan: ${state.job?.done || 0} of ${state.job?.total || state.job?.symbolsRequested || 0}`;
  } else if (serverRunning) {
    el.className = 'pill run';
    el.textContent = `Full NSE scan: ${fmtInt(sj.done || 0)} of ${fmtInt(sj.total || 0)} checked`;
  } else if (state.loadingServer) {
    el.className = 'pill run';
    el.textContent = 'Loading server dataset…';
  } else if (state.rows.length) {
    el.className = 'pill ok';
    el.textContent = `${state.source === 'server' ? 'Server full-NSE' : 'Browser scan'} · ${fmtDate(state.dataDate, true)} · ${fmtInt(state.rows.length)} ranked`;
    el.title = state.lastGoodAt ? `Last successful scan: ${fmtDateTime(state.lastGoodAt)}` : '';
  } else if (sj?.status === 'failed') {
    el.className = 'pill bad';
    el.textContent = 'Last server scan failed';
  } else if (state.job?.status === 'failed') {
    el.className = 'pill bad';
    el.textContent = 'Last browser scan failed';
  } else {
    el.className = 'pill';
    el.textContent = 'No saved scan yet';
  }
}

function renderTabs() {
  for (const tab of TABS) {
    const btn = $(`tabBtn-${tab}`);
    const panel = $(`tab-${tab}`);
    const on = tab === activeTab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
    panel.hidden = !on;
  }
}

function switchTab(tab) {
  if (!TABS.includes(tab)) return;
  activeTab = tab;
  try { history.replaceState(null, '', `#${tab}`); } catch (_) { /* ignore */ }
  renderTabs();
}

function emptyScanHTML() {
  const failed = state.job?.status === 'failed' && state.job.error
    ? `<div class="callout bear"><strong>Last browser scan failed.</strong> ${esc(state.job.error)}</div>` : '';
  return `<div class="empty-state">
    <h2>No scan results yet</h2>
    ${failed}
    <p>Click <b>Refresh Full NSE Scan</b> to start the background scan of the full NSE equity list on the server. It saves progress after each batch and keeps the last good dataset. Opening this page resumes the scan automatically if it paused. To scan a small custom list in this browser, use the <b>browser scan fallback</b> in Ranked stocks.</p>
    <button class="btn primary" type="button" data-action="refresh">Refresh Full NSE Scan</button>
    <p class="footnote">A full-universe scan makes about four NSE MCP calls per stock and takes about 20–30 minutes while this page stays open. Progress and the last good dataset are stored on the server. The browser fallback scans up to ${MAX_UNIVERSE} symbols in about 1–2 minutes.</p>
  </div>`;
}

// ---------- Overview ----------
function returnChips(returns, keys = ['1D', '1W', '1M', '3M', '6M', '1Y']) {
  return `<div class="link-list">${keys.map(k => {
    const v = returns?.[k];
    const cls = v === null || v === undefined ? 'flat' : signClass(v);
    return `<span class="chip neu"><span class="dim">${esc(k)}</span>&nbsp;<b class="${cls}">${v === null || v === undefined ? '—' : fmtPct(v)}</b></span>`;
  }).join('')}</div>`;
}

function renderOverview() {
  const el = $('overviewContent');
  const rows = state.rows;
  if (!rows.length) { el.innerHTML = emptyScanHTML(); return; }

  const counts = Object.fromEntries(STRENGTH_LABELS.map(l => [l, 0]));
  for (const r of rows) if (r.strengthLabel in counts) counts[r.strengthLabel]++;
  const requested = rows.length + state.excluded.length + state.failures.length;
  const br = state.market?.breadth;
  const mood = state.market?.mood;
  const vix = mood?.vix;
  const bs = state.benchmark?.summary;
  const topRows = rows.slice(0, 5);
  const sectors = state.sectorRows.slice(0, 5);

  const sourceNote = state.source === 'server'
    ? `<div class="notice"><strong>Server full-NSE dataset.</strong> ${esc(state.universeLabel || 'Full NSE equity list')} · saved on the server · EOD data date ${esc(fmtDate(state.dataDate, true))}${state.serverDatasetStatus === 'partial' ? ' · partial result (some symbols failed; see Refresh &amp; data status)' : ''}. This is the last good dataset; a failed scan never replaces it.</div>`
    : `<div class="notice"><strong>Browser scan results.</strong> ${esc(state.universeLabel || 'Saved in this browser')} · saved in this browser only. Use <b>Refresh Full NSE Scan</b> for the server dataset.</div>`;
  let html = `${sourceNote}<div class="cards">
    <div class="stat blue"><span class="k">Latest EOD data date</span><span class="v">${esc(fmtDate(state.dataDate, true))}</span><span class="s">Data date, not the refresh time</span></div>
    <div class="stat"><span class="k">Last successful scan</span><span class="v smallv">${esc(fmtDateTime(state.lastGoodAt))}</span><span class="s">${state.source === 'server' ? 'Completed by the server background scan' : 'Completed by this browser'}</span></div>
    <div class="stat"><span class="k">Stocks requested</span><span class="v">${fmtInt(requested)}</span><span class="s">${esc(state.universeLabel || 'Saved universe')}</span></div>
    <div class="stat green"><span class="k">Ranked successfully</span><span class="v">${fmtInt(rows.length)}</span><span class="s">All required components available</span></div>
    <div class="stat amber"><span class="k">Excluded</span><span class="v">${fmtInt(state.excluded.length)}</span><span class="s">Insufficient, stale or unknown symbol</span></div>
    <div class="stat red"><span class="k">Failed</span><span class="v">${fmtInt(state.failures.length)}</span><span class="s">MCP or calculation errors</span></div>
  </div>`;

  html += `<div class="panel">
    <div class="panel-head"><div><h2>Strength distribution</h2><div class="muted">Technical Strength Score across the ranked stocks. This is not the trade decision.</div></div></div>
    <div class="band-grid">
      ${STRENGTH_LABELS.map(label => {
        const tone = label === 'Weak' ? 'bear' : label === 'Neutral / Mixed' ? 'warn' : label === 'Improving / Moderately Strong' ? 'info' : 'bull';
        return `<div class="band"><span>${chip(label, tone)}</span><b>${counts[label]}</b></div>`;
      }).join('')}
    </div>
  </div>`;

  html += `<div class="panel">
    <div class="panel-head"><div><h2>Market context</h2><div class="muted">Fetched with the same scan. Context only: these figures do not change any stock's strength score.</div></div></div>
    <div class="cards">
      <div class="stat blue"><span class="k">${esc(BENCHMARK_INDEX)}</span><span class="v">${bs ? fmtNum(bs.close, 2) : '—'}</span><span class="s">${bs ? `Close on ${esc(fmtDate(bs.date, true))} · ${fmtInt(bs.sessions)} sessions` : 'Benchmark history unavailable'}</span>${bs ? `<div style="margin-top:7px">${returnChips(bs.returns)}</div>` : ''}</div>
      <div class="stat"><span class="k">Market breadth (${esc(fmtDate(br?.date || state.dataDate, true))})</span><span class="v">${br ? `${fmtInt(br.advances)} / ${fmtInt(br.declines)}` : '—'}</span><span class="s">${br ? `Advances / declines · A/D ratio ${fmtNum(br.adRatio, 2)} · ${fmtInt(br.total)} stocks` : 'Not available from the MCP response'}</span></div>
      <div class="stat ${vix?.level >= 20 ? 'red' : 'amber'}"><span class="k">India VIX</span><span class="v">${vix ? fmtNum(vix.level, 2) : '—'}</span><span class="s">${vix ? `${fmtPct(vix.change1d)} on the day${vix.direction ? ` · ${esc(vix.direction)} versus 1 week ago` : ''}` : 'Not available from the MCP response'}</span></div>
    </div>
  </div>`;

  html += `<div class="panel">
    <div class="panel-head"><div><h2>Top 5 by technical strength</h2><div class="muted">Click a symbol to open the stock detail.</div></div><button type="button" class="linkbtn" data-tab="rankings">Open all ranked stocks →</button></div>
    <div class="table-wrap"><table class="grid narrow" style="min-width:680px"><thead><tr><th>Rank</th><th>Symbol / company</th><th>Sector</th><th class="num">Strength</th><th>Band</th><th>Decision</th><th class="num">RS vs Nifty 500</th></tr></thead><tbody>
      ${topRows.map(r => `<tr data-open-symbol="${esc(r.symbol)}" style="cursor:pointer"><td>${r.rank}</td><td><span class="sym">${esc(r.symbol)}</span><span class="name-sub">${esc(r.name)}</span></td><td>${esc(r.sector)}</td><td class="num strength-num">${fmtNum(r.score, 2)}</td><td>${chip(r.strengthLabel, r.strengthTone)}</td><td>${chip(r.decisionCategory, r.decisionTone, r.decision)}</td><td class="num"><span class="${signClass(r.rsHeadlinePp)}">${fmtPp(r.rsHeadlinePp)}</span><span class="name-sub">${esc(r.rsHeadlinePeriod || '')}</span></td></tr>`).join('')}
    </tbody></table></div>
  </div>`;

  html += `<div class="panel">
    <div class="panel-head"><div><h2>Top sectors by average strength</h2><div class="muted">Sector labels come from bundled symbol metadata, not an MCP constituent feed.</div></div><button type="button" class="linkbtn" data-tab="sectors">Open sector strength →</button></div>
    ${sectors.length ? `<div class="table-wrap"><table class="grid narrow" style="min-width:600px"><thead><tr><th>Sector / industry</th><th class="num">Stocks</th><th class="num">Avg strength</th><th class="num">Strong+</th><th class="num">Avg RS</th><th>Top stocks</th></tr></thead><tbody>
      ${sectors.map(s => `<tr style="cursor:default"><td>${esc(s.sector)}</td><td class="num">${s.count}</td><td class="num strength-num">${fmtNum(s.avgScore, 2)}</td><td class="num">${s.strongCount}</td><td class="num"><span class="${signClass(s.avgRsPp)}">${fmtPp(s.avgRsPp)}</span></td><td><div class="sector-top">${s.topStocks.map(sym => `<button type="button" class="linkbtn" data-open-symbol="${esc(sym)}">${esc(sym)}</button>`).join('')}</div></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted small">No sector data.</p>'}
  </div>`;

  html += `<div class="panel"><h2>How to read the two outputs</h2>
    <ul class="plain">
      <li><b>Technical Strength Score (0–10)</b> is the weighted sum of trend, EMA structure, momentum, volume, price action, patterns, zones and relative strength. The weights are ${SCORE_WEIGHTS.map(w => `${w.label} ${w.weight}%`).join(', ')}.</li>
      <li><b>Setup quality and decision</b> are separate. A stock can score high on strength and still be <b>WAIT</b> because it is extended, below resistance or has poor reward-to-risk. <b>TRADE CANDIDATE</b> means the entry trigger passed the rules; it is not an order. <b>HOLD / TRAIL</b> is for existing holders only.</li>
      <li><b>Data coverage:</b> the score uses only stocks with at least 200 sessions, a last trade date equal to the latest market session, and a Nifty 500 benchmark match. Missing data is not replaced with zero.</li>
    </ul>
  </div>`;

  el.innerHTML = html;
}

// ---------- Ranked stocks ----------
const COLUMNS = [
  { id: 'rank', label: 'Rank', sort: 'rank', num: true },
  { id: 'symbol', label: 'Symbol / company', sort: 'symbol' },
  { id: 'sector', label: 'Sector', sort: 'sector' },
  { id: 'price', label: 'Price', sort: 'price', num: true },
  { id: 'day', label: 'Chg %', sort: 'dayPct', num: true },
  { id: 'score', label: 'Strength', sort: 'score', num: true },
  { id: 'band', label: 'Band', sort: 'score' },
  { id: 'trend', label: 'Trend D/W/M', sort: 'trendAlignmentLabel' },
  { id: 'ema', label: 'EMA stack', sort: 'emaStack' },
  { id: 'rsi', label: 'RSI', sort: 'rsi', num: true },
  { id: 'adx', label: 'ADX', sort: 'adx', num: true },
  { id: 'vol', label: 'Vol ratio', sort: 'volRatio', num: true },
  { id: 'rs', label: 'RS vs Nifty 500', sort: 'rsHeadlinePp', num: true },
  { id: 'setup', label: 'Setup', sort: 'setupScore', num: true },
  { id: 'decision', label: 'Decision', sort: 'decisionCategory' },
  { id: 'flags', label: 'Flags', sort: 'flagCount' },
  { id: 'date', label: 'Data date', sort: 'dataDate' },
];
const STRING_SORT_KEYS = new Set(['symbol', 'sector', 'trendAlignmentLabel', 'emaStack', 'decisionCategory', 'dataDate']);
const ASC_KEYS = new Set(['rank', 'symbol', 'sector', 'dataDate']);

function sortValue(r, key) {
  switch (key) {
    case 'flagCount': return r.dataFlags?.length || 0;
    case 'trendAlignmentLabel': return r.trendAlignmentLabel || '';
    case 'decisionCategory': return `${r.decisionCategory || ''} ${r.decision || ''}`;
    case 'emaStack': return r.emaStack || '';
    case 'dataDate': return r.dataDate || '';
    case 'symbol': return r.symbol || '';
    case 'sector': return r.sector || '';
    default: return r[key];
  }
}

function filteredSortedRows() {
  const q = filters.search.trim().toUpperCase();
  const minScore = filters.minScore === '' ? null : Number(filters.minScore);
  const minTurnover = filters.turnover === '' ? null : Number(filters.turnover);
  const list = state.rows.filter(r => {
    if (q && !(String(r.symbol).toUpperCase().includes(q) || String(r.name).toUpperCase().includes(q))) return false;
    if (filters.sector && r.sector !== filters.sector) return false;
    if (filters.strength && r.strengthLabel !== filters.strength) return false;
    if (minScore !== null && Number.isFinite(minScore) && r.score < minScore) return false;
    if (filters.trend && r.trendAlignment !== filters.trend) return false;
    if (filters.decision && r.decisionCategory !== filters.decision) return false;
    if (minTurnover !== null && Number.isFinite(minTurnover) && (r.avgTurnoverCr === null || r.avgTurnoverCr < minTurnover)) return false;
    return true;
  });
  list.sort((a, b) => {
    const va = sortValue(a, sort.key), vb = sortValue(b, sort.key);
    let c = 0;
    if (STRING_SORT_KEYS.has(sort.key)) {
      c = String(va ?? '').localeCompare(String(vb ?? '')) * sort.dir;
    } else {
      const an = (va === null || va === undefined || !Number.isFinite(Number(va))) ? null : Number(va);
      const bn = (vb === null || vb === undefined || !Number.isFinite(Number(vb))) ? null : Number(vb);
      if (an === null && bn === null) c = 0;
      else if (an === null) c = 1;
      else if (bn === null) c = -1;
      else c = (an - bn) * sort.dir;
    }
    return c || (a.rank - b.rank);
  });
  return list;
}

function populateSectorFilter() {
  const sel = $('fSector');
  const cur = filters.sector;
  const sectors = [...new Set(state.rows.map(r => r.sector || 'Unclassified'))].sort((a, b) => a.localeCompare(b));
  sel.innerHTML = '<option value="">All sectors</option>' + sectors.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  if (cur && sectors.includes(cur)) sel.value = cur;
  else { filters.sector = ''; sel.value = ''; }
}

function handleSort(key) {
  if (sort.key === key) sort.dir = -sort.dir;
  else { sort.key = key; sort.dir = ASC_KEYS.has(key) ? 1 : -1; }
  page = 1;
  renderTable();
}

function rowHTML(r) {
  const flags = r.dataFlags || [];
  const flagTitle = flags.join(' ');
  const flagCell = flags.length
    ? `<span class="flag" title="${esc(flagTitle)}" aria-label="${esc(flagTitle)}">⚠</span>`
    : '<span class="dim">—</span>';
  const trendTitle = `Daily ${dirWord(r.dailyDir)}; weekly ${dirWord(r.weeklyDir)}; monthly ${dirWord(r.monthlyDir)}. ${r.trendAlignmentLabel}.`;
  const trend = `<span class="trend-mini" title="${esc(trendTitle)}"><span class="${esc(r.dailyDir)}">D${dirGlyph(r.dailyDir)}</span><span class="${esc(r.weeklyDir)}">W${dirGlyph(r.weeklyDir)}</span><span class="${esc(r.monthlyDir)}">M${dirGlyph(r.monthlyDir)}</span></span>`;
  const decisionTitle = (r.decisionNote || '') + (r.verdict?.n ? ` ${r.verdict.n}` : '');
  return `<tr tabindex="0" data-symbol="${esc(r.symbol)}" aria-label="Open detailed view for ${esc(r.symbol)}">
    <td class="num">${r.rank}</td>
    <td><span class="sym">${esc(r.symbol)}</span><span class="name-sub">${esc(r.name)}</span></td>
    <td>${esc(r.sector)}</td>
    <td class="num">${esc(fmtInr(r.price))}</td>
    <td class="num"><span class="${signClass(r.dayPct)}">${esc(fmtPct(r.dayPct))}</span></td>
    <td class="num"><span class="strength-num">${esc(fmtNum(r.score, 2))}</span></td>
    <td>${chip(r.strengthLabel, r.strengthTone)}</td>
    <td>${trend}</td>
    <td>${chip(r.emaStack, r.emaStackTone)}<span class="name-sub">${esc(r.emaAbove ?? '—')} / ${esc(r.emaTotal ?? 6)} above</span></td>
    <td class="num">${esc(fmtNum(r.rsi, 1))}</td>
    <td class="num">${esc(fmtNum(r.adx, 1))}</td>
    <td class="num">${r.volRatio === null || r.volRatio === undefined ? '—' : esc(r.volRatio.toFixed(2) + '×')}</td>
    <td class="num"><span class="${signClass(r.rsHeadlinePp)}">${esc(fmtPp(r.rsHeadlinePp))}</span><span class="name-sub">${esc(r.rsHeadlinePeriod || '—')} · RS score ${esc(fmtNum(r.rsScore, 1))}</span></td>
    <td class="num">${esc(fmtNum(r.setupScore, 1))}<span class="name-sub">of 10</span></td>
    <td><span title="${esc(decisionTitle)}">${chip(r.decisionCategory, r.decisionTone, decisionTitle)}</span><span class="name-sub">${esc(r.decision)}</span></td>
    <td>${flagCell}</td>
    <td><span class="cell-nowrap">${esc(fmtDate(r.dataDate, true))}</span></td>
  </tr>`;
}

function updateSortIndicators() {
  document.querySelectorAll('#rankTable thead th').forEach(th => {
    const key = th.dataset.sort;
    const active = key === sort.key;
    const arrow = th.querySelector('.arrow');
    if (arrow) arrow.textContent = active ? (sort.dir === 1 ? '▲' : '▼') : '';
    th.setAttribute('aria-sort', active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none');
  });
}

function renderTable() {
  const wrap = $('tableWrap');
  const exportBtn = $('exportCsv');
  if (!state.rows.length) {
    wrap.innerHTML = emptyScanHTML();
    $('resultCount').textContent = 'No scan results yet';
    exportBtn.disabled = true;
    $('pager').hidden = true;
    return;
  }
  const list = filteredSortedRows();
  $('resultCount').textContent = `${list.length} shown of ${state.rows.length} ranked`;
  exportBtn.disabled = !list.length;
  if (!list.length) {
    wrap.innerHTML = `<div class="empty-state" style="border:none;background:transparent"><h2>No stocks match these filters</h2><p>Change or clear the filters to see ranked stocks again.</p><button class="btn ghost" type="button" data-action="clear-filters">Clear filters</button></div>`;
    $('pager').hidden = true;
    return;
  }
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  page = Math.min(Math.max(1, page), totalPages);
  const start = (page - 1) * pageSize;
  const pageRows = list.slice(start, start + pageSize);
  const head = COLUMNS.map(c => `<th data-sort="${esc(c.sort)}" class="${c.num ? 'num' : ''}" aria-sort="none"><button type="button" data-sort="${esc(c.sort)}">${esc(c.label)}<span class="arrow"></span></button></th>`).join('');
  wrap.innerHTML = `<table class="grid" id="rankTable"><thead><tr>${head}</tr></thead><tbody>${pageRows.map(rowHTML).join('')}</tbody></table>`;
  updateSortIndicators();
  $('pager').hidden = false;
  $('pageInfo').textContent = `Page ${page} of ${totalPages} · rows ${start + 1}–${Math.min(start + pageSize, list.length)}`;
  $('prevPage').disabled = page <= 1;
  $('nextPage').disabled = page >= totalPages;
}

function clearFilters() {
  filters = { search: '', sector: '', strength: '', minScore: '', trend: '', decision: '', turnover: '' };
  $('fSearch').value = ''; $('fSector').value = ''; $('fStrength').value = '';
  $('fMinScore').value = ''; $('fTrend').value = ''; $('fDecision').value = ''; $('fTurnover').value = '';
  page = 1;
  renderTable();
}

function buildUniverseLabel(mode, symbols) {
  return mode === 'starter' ? `Starter sample (${symbols.length} stocks, not an index)` : `Custom watchlist (${symbols.length} symbol${symbols.length === 1 ? '' : 's'})`;
}

function parseUniverse() {
  const mode = $('universeMode').value;
  if (mode === 'starter') return { mode, symbols: [...STARTER_SYMBOLS], label: buildUniverseLabel('starter', STARTER_SYMBOLS) };
  const parts = String($('universeInput').value || '').split(/[\s,;]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
  if (!parts.length) throw new Error('Enter at least one NSE symbol, or choose the starter sample.');
  const bad = parts.filter(s => !/^[A-Z0-9&-]+$/.test(s));
  if (bad.length) throw new Error(`These entries do not look like NSE symbols: ${bad.slice(0, 5).join(', ')}. Use letters and numbers only, for example RELIANCE or M&M.`);
  const symbols = [...new Set(parts)];
  if (symbols.length > MAX_UNIVERSE) throw new Error(`A scan is limited to ${MAX_UNIVERSE} symbols. You entered ${symbols.length}. Remove some and try again.`);
  return { mode, symbols, label: buildUniverseLabel('custom', symbols) };
}

// ---------- Run scan ----------
async function runScan() {
  if (running) return;
  const sj = state.serverInfo?.job;
  if (sj && sj.status === 'running') {
    showBanner('warn', 'Full NSE scan is running', 'The browser fallback pauses while the full NSE server scan runs. Cancel it or wait for it to finish.');
    return;
  }
  let uni;
  try { uni = parseUniverse(); }
  catch (e) { showBanner('bad', 'Could not start the scan', String(e?.message || e)); return; }
  hideBanner();
  const { symbols, label } = uni;
  const startedAt = new Date().toISOString();
  running = true;
  updateButtons();
  state.job = {
    status: 'running', startedAt, completedAt: null, symbolsRequested: symbols.length,
    symbolsRanked: null, symbolsExcluded: null, symbolsFailed: null, dataDate: null,
    errors: [], error: null, universeLabel: label, total: symbols.length, done: 0,
    stage: 'benchmark', detail: 'Fetching Nifty 500 benchmark, market breadth and India VIX',
  };
  applyProgress();
  renderHeaderStatus();
  renderStatus();
  try {
    const res = await runScreen(symbols, {
      metaFor,
      onProgress: (p) => {
        state.job = {
          ...state.job, ...p,
          total: p.total ?? symbols.length,
          done: p.done ?? state.job.done ?? 0,
        };
        applyProgress();
        renderHeaderStatus();
      },
    });
    const status = res.symbolsFailed > 0 ? 'partial' : 'completed';
    const completedAt = res.completedAt;
    state.rows = res.rows;
    state.excluded = res.excluded;
    state.failures = res.failures;
    state.models = res.models;
    state.dataDate = res.dataDate;
    state.benchmark = res.benchmark;
    state.market = res.market;
    state.source = 'browser';
    setSourcePref('browser');
    state.universeLabel = label;
    state.lastGoodAt = completedAt;
    state.savedAt = new Date().toISOString();
    state.sectorRows = buildSectorRows(state.rows);
    state.job = {
      status, startedAt: res.startedAt, completedAt, symbolsRequested: res.symbolsRequested,
      symbolsRanked: res.symbolsRanked, symbolsExcluded: res.symbolsExcluded, symbolsFailed: res.symbolsFailed,
      dataDate: res.dataDate, errors: res.failures, error: null, universeLabel: label,
    };
    state.history.unshift({
      startedAt: res.startedAt, completedAt, status, symbolsRequested: res.symbolsRequested,
      symbolsRanked: res.symbolsRanked, symbolsExcluded: res.symbolsExcluded, symbolsFailed: res.symbolsFailed,
      dataDate: res.dataDate, universeLabel: label, error: '',
    });
    state.history = state.history.slice(0, 10);
    saveCache();
    page = 1;
    activeTab = 'rankings';
    try { history.replaceState(null, '', '#rankings'); } catch (_) { /* ignore */ }
    renderAll();
    const parts = [`${res.symbolsRanked} ranked`, `${res.symbolsExcluded} excluded`, `${res.symbolsFailed} failed`];
    if (status === 'completed') {
      showBanner('ok', `Scan complete for data date ${fmtDate(res.dataDate, true)}`, `${parts.join(' · ')}. Last good results are saved in this browser.`);
    } else {
      showBanner('warn', `Scan completed with errors for data date ${fmtDate(res.dataDate, true)}`, `${parts.join(' · ')}. This is a partial result, not a full-universe refresh. Only validated stocks are ranked; see Refresh & data status.`);
    }
  } catch (e) {
    const msg = String(e?.message || e);
    const failedAt = new Date().toISOString();
    state.job = {
      status: 'failed', startedAt, completedAt: failedAt, symbolsRequested: symbols.length,
      symbolsRanked: null, symbolsExcluded: null, symbolsFailed: null, dataDate: null,
      errors: [], error: msg, universeLabel: label,
    };
    state.history.unshift({
      startedAt, completedAt: failedAt, status: 'failed', symbolsRequested: symbols.length,
      symbolsRanked: 0, symbolsExcluded: 0, symbolsFailed: symbols.length, dataDate: null,
      universeLabel: label, error: msg,
    });
    state.history = state.history.slice(0, 10);
    saveCache();
    renderAll();
    showBanner('bad', 'Scan failed — previous results are unchanged', `${msg}${state.rows.length ? ' The last good ranking is still shown.' : ''}`);
  } finally {
    running = false;
    updateButtons();
    applyProgress();
    renderHeaderStatus();
    renderStatus();
  }
}

// ---------- Server full-NSE scan ----------
async function fetchServerStatus({ silent = true } = {}) {
  state.serverChecked = true;
  try {
    const res = await fetch('/api/scan/status', { cache: 'no-store', headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw new Error(data?.error || `HTTP ${res.status}`);
    state.serverAvailable = true;
    state.serverError = '';
    state.serverInfo = data;
    return data;
  } catch (e) {
    state.serverAvailable = false;
    state.serverError = String(e?.message || e);
    if (!silent) console.warn('Server scan status unavailable:', e);
    return null;
  }
}

// Ask the server for status at once when the page becomes visible again, comes
// back from the back/forward cache, or the network returns. The status call
// resumes a paused server job, so a reopened page continues the scan.
function nudgeServerResume() {
  if (!state.serverInitDone || running) return;
  clearTimeout(pollTimer);
  scheduleServerPoll(100);
}

function scheduleServerPoll(delay = 2500) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    if (pollBusy) { scheduleServerPoll(2500); return; }
    pollBusy = true;
    try { await updateFromServer(); } finally { pollBusy = false; }
    if (state.serverInfo?.job?.status === 'running') scheduleServerPoll(2500);
  }, delay);
}

async function updateFromServer({ initial = false } = {}) {
  const prev = state.serverInfo;
  const data = await fetchServerStatus({ silent: true });
  if (!data) {
    state.serverInitDone = true;
    applyProgress(); renderHeaderStatus(); renderSourceBar(); updateButtons();
    if (activeTab === 'status') renderStatus();
    // A short network failure at page open must not stop the retry loop: try
    // again so a running server scan still resumes when status is reachable.
    const permanent = /^HTTP (404|503)/.test(state.serverError) || /not configured/i.test(state.serverError);
    if (!permanent) scheduleServerPoll(12000);
    return null;
  }
  const prevJob = prev?.job || null;
  const job = data.job || null;
  const finishedNow = !initial && state.serverInitDone && prevJob && job && prevJob.id === job.id
    && prevJob.status === 'running' && job.status !== 'running';
  if (finishedNow) {
    if (job.status === 'completed' || job.status === 'partial') {
      const parts = `${fmtInt(job.symbolsRanked)} ranked · ${fmtInt(job.symbolsExcluded)} excluded · ${fmtInt(job.symbolsFailed)} failed`;
      const wasEmpty = state.source === 'none' || !state.rows.length;
      if (state.source === 'server' || wasEmpty) {
        const ok = await loadServerDataset({ silent: true });
        if (ok) {
          setSourcePref('server');
          if (wasEmpty) { activeTab = 'rankings'; try { history.replaceState(null, '', '#rankings'); } catch (_) { /* ignore */ } }
          showBanner(job.status === 'partial' ? 'warn' : 'ok',
            `Full NSE scan ${job.status === 'partial' ? 'completed with errors' : 'complete'} for data date ${fmtDate(job.dataDate, true)}`,
            `${parts}. The last good server dataset is shown and saved.`);
        } else {
          showBanner('warn', 'Full NSE scan finished, but the dataset could not be loaded', `${parts}. Reload the page or click Load server dataset.`);
        }
      } else {
        showBanner('ok', `Full NSE scan ${job.status === 'partial' ? 'completed with errors' : 'complete'}`,
          `${parts}. The server dataset is ready. Click Load server dataset in Ranked stocks to view it.`);
      }
    } else if (job.status === 'failed') {
      showBanner('bad', 'Full NSE scan failed — previous dataset is unchanged', job.error || 'The background scan failed. The last good dataset is still shown.');
    } else if (job.status === 'cancelled') {
      showBanner('warn', 'Full NSE scan cancelled — previous dataset is unchanged', 'The background job stopped. You can start a new scan when ready.');
    }
  }
  state.serverInitDone = true;
  if (job && job.status === 'running') scheduleServerPoll(2500);
  applyProgress(); renderHeaderStatus(); renderSourceBar(); updateButtons();
  if (finishedNow) renderAll();
  else if (activeTab === 'status') renderStatus();
  return data;
}

async function loadServerDataset({ silent = false } = {}) {
  state.loadingServer = true;
  renderHeaderStatus(); renderSourceBar();
  try {
    const res = await fetch('/api/scan/data', { cache: 'no-store' });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { const j = await res.json(); if (j?.error) msg = j.error; } catch (_) { /* ignore */ }
      throw new Error(msg);
    }
    const d = await res.json();
    if (!d || d.version !== 2 || !Array.isArray(d.rows)) throw new Error('The server dataset has an unexpected format.');
    state.source = 'server';
    state.rows = d.rows;
    state.excluded = Array.isArray(d.excluded) ? d.excluded : [];
    state.failures = Array.isArray(d.failures) ? d.failures : [];
    state.models = new Map();
    state.dataDate = d.dataDate || null;
    state.lastGoodAt = d.completedAt || d.savedAt || null;
    state.savedAt = d.savedAt || null;
    state.benchmark = d.benchmark || null;
    state.market = d.market && typeof d.market === 'object' ? d.market : { breadth: null, mood: null };
    state.universeLabel = d.universeLabel || 'Full NSE equity list';
    state.sectorRows = buildSectorRows(state.rows);
    state.serverDatasetJob = d.jobId || null;
    state.serverDatasetStatus = d.status || 'completed';
    page = 1;
    return true;
  } catch (e) {
    if (!silent) showBanner('bad', 'Could not load the server dataset', String(e?.message || e));
    return false;
  } finally {
    state.loadingServer = false;
    renderHeaderStatus(); renderSourceBar(); updateButtons();
  }
}

async function startServerScan() {
  if (running) { showBanner('warn', 'Browser scan is running', 'Wait for the browser scan to finish before starting the full NSE scan.'); return; }
  const sj = state.serverInfo?.job;
  if (sj && sj.status === 'running') {
    showBanner('info', 'Full NSE scan is already running', 'Progress is shown above. The scan continues on the server.');
    scheduleServerPoll(1000);
    return;
  }
  if (startingServer) return;
  if (state.serverChecked && !state.serverAvailable) {
    showBanner('bad', 'Server scan is not available here', 'The server scan API and storage are not reachable. Use the browser scan fallback in Ranked stocks for the starter sample or a custom watchlist.');
    return;
  }
  startingServer = true; hideBanner(); updateButtons(); renderStatus();
  try {
    const res = await fetch('/api/scan/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Scan-Client': 'web' }, body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409) {
      if (data.job) state.serverInfo = { ...(state.serverInfo || {}), job: data.job };
      showBanner('info', 'Full NSE scan is already running', 'Progress is shown above. The scan continues on the server.');
      scheduleServerPoll(1200);
    } else if (!res.ok) {
      throw new Error(data.error || `Server returned HTTP ${res.status}`);
    } else {
      if (data.job) state.serverInfo = { ...(state.serverInfo || {}), job: data.job };
      showBanner(data.resumed ? 'info' : 'ok', data.resumed ? 'Full NSE scan resumed' : 'Full NSE scan started on the server',
        'Keep this page open (a background tab is fine) so the scan keeps moving. Progress is saved on the server, so opening this page resumes the scan automatically if it pauses. The last good dataset is replaced only when the scan completes.');
      scheduleServerPoll(1200);
    }
  } catch (e) {
    const msg = String(e?.message || e);
    showBanner('bad', 'Could not start the full NSE scan', `${msg} The previous dataset is unchanged.`);
    await fetchServerStatus({ silent: true });
  } finally {
    startingServer = false;
    updateButtons(); applyProgress(); renderHeaderStatus(); renderStatus();
  }
}

async function cancelServerScan() {
  if (running) return;
  const sj = state.serverInfo?.job;
  if (!sj || sj.status !== 'running') return;
  try {
    const res = await fetch('/api/scan/cancel', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Scan-Client': 'web' }, body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    await updateFromServer();
  } catch (e) {
    showBanner('bad', 'Could not cancel the scan', String(e?.message || e));
  }
}

function renderSourceBar() {
  const label = $('datasetSourceLabel');
  const btn = $('switchDataset');
  if (!label || !btn) return;
  const cache = peekLocalCache();
  const hasCache = !!(cache && Array.isArray(cache.rows) && cache.rows.length);
  const hasServer = !!(state.serverInfo?.lastGood) && state.serverAvailable;
  let text = 'No dataset loaded';
  let mode = '';
  let btnText = '';
  if (state.source === 'server') {
    text = `Server full-NSE dataset · ${fmtInt(state.rows.length)} ranked · EOD ${fmtDate(state.dataDate, true)}`;
    if (state.serverDatasetStatus === 'partial') text += ' · partial';
    mode = 'browser';
    btnText = 'View browser results';
  } else if (state.source === 'browser') {
    text = `Browser scan · ${state.universeLabel || 'saved in this browser'} · ${fmtInt(state.rows.length)} ranked · EOD ${fmtDate(state.dataDate, true)}`;
    mode = 'server';
    btnText = 'Load server dataset';
  } else if (state.loadingServer) {
    text = 'Loading server dataset…';
  }
  label.textContent = text;
  const showBtn = (mode === 'server' && hasServer) || (mode === 'browser' && hasCache);
  btn.hidden = !showBtn;
  if (showBtn) { btn.dataset.switchTo = mode; btn.textContent = btnText; }
}

async function switchDatasetSource(mode) {
  if (mode === 'server') {
    if (state.loadingServer) return;
    const ok = await loadServerDataset();
    if (ok) {
      setSourcePref('server');
      activeTab = 'rankings';
      try { history.replaceState(null, '', '#rankings'); } catch (_) { /* ignore */ }
      renderAll();
      const lg = state.serverInfo?.lastGood;
      // Replace the "click Load server dataset" prompt now that it is loaded.
      if (lg && /Click Load server dataset/i.test($('banner').textContent || '')) {
        showBanner(lg.status === 'partial' ? 'warn' : 'ok',
          `Full NSE scan ${lg.status === 'partial' ? 'completed with errors' : 'complete'} for data date ${fmtDate(lg.dataDate, true)}`,
          `${fmtInt(lg.symbolsRanked)} ranked · ${fmtInt(lg.symbolsExcluded)} excluded · ${fmtInt(lg.symbolsFailed)} failed. The last good server dataset is shown and saved.`);
      }
    }
  } else if (mode === 'browser') {
    const loaded = loadCache();
    if (!loaded) { showBanner('warn', 'No browser results are saved', 'Run a browser scan fallback to build one.'); return; }
    state.source = 'browser';
    setSourcePref('browser');
    page = 1;
    renderAll();
    showBanner('info', 'Showing browser scan results', 'These results are saved in this browser only. The server dataset is unchanged.');
  }
}

// ---------- Sector strength ----------
function renderSectors() {
  const el = $('sectorContent');
  if (!state.rows.length) { el.innerHTML = emptyScanHTML(); return; }
  const sectors = state.sectorRows;
  let html = `<div class="panel">
    <div class="panel-head"><div><h2>Sector strength</h2><div class="muted">Average scores across the ranked stocks in this scan. Small groups are shown as they are; they are not statistically robust.</div></div></div>
    <div class="notice warn" style="margin:0 0 12px"><strong>Sector labels.</strong> The MCP has no sector or industry mapping. Labels come from bundled symbol metadata (industry, sector proxy, or company-name keyword). Stocks without a label are grouped as <b>Unclassified</b>. These groups are not official NSE sector indices.</div>
    <div class="table-wrap"><table class="grid narrow" id="sectorTable"><thead><tr>
      <th>Sector / industry</th><th class="num">Stocks</th><th class="num">Avg strength</th><th class="num">Strong+ (≥7.5)</th>
      <th class="num">Avg RS vs Nifty 500</th><th>Bullish D+W trend</th><th class="num">Avg daily chg</th><th>Top ranked stocks</th>
    </tr></thead><tbody>
    ${sectors.map(s => `<tr style="cursor:default">
      <td><b>${esc(s.sector)}</b></td>
      <td class="num">${s.count}</td>
      <td class="num strength-num">${esc(fmtNum(s.avgScore, 2))}</td>
      <td class="num">${s.strongCount}</td>
      <td class="num"><span class="${signClass(s.avgRsPp)}">${esc(fmtPp(s.avgRsPp))}</span></td>
      <td>${s.bullishCount} of ${s.count} <span class="name-sub">${s.dailyUpCount} up on the day</span></td>
      <td class="num"><span class="${signClass(s.avgDayPct)}">${esc(fmtPct(s.avgDayPct))}</span></td>
      <td><div class="sector-top">${s.topStocks.map(sym => `<button type="button" class="linkbtn" data-open-symbol="${esc(sym)}">${esc(sym)}</button>`).join('')}</div></td>
    </tr>`).join('')}
    </tbody></table></div>
    <p class="footnote">Avg RS is the equal-weight average of the stock's relative-strength percentage points over the available 1M, 3M, 6M and 1Y periods versus Nifty 500. Each period is capped at ±25 pp before averaging. Sector averages include every ranked stock in the group, whatever its decision.</p>
  </div>`;
  el.innerHTML = html;
}

// ---------- Refresh & data status ----------
function jobStatusChip(job) {
  const map = {
    running: ['Running', 'run'], completed: ['Completed', 'bull'], partial: ['Completed with errors', 'warn'],
    failed: ['Failed', 'bear'], cancelled: ['Cancelled', 'warn'], queued: ['Queued', 'neu'],
  };
  const [label, tone] = map[job?.status] || ['No run yet', 'neu'];
  return chip(label, tone);
}

function historyRowsTable(history, emptyMsg) {
  if (!history || !history.length) return `<p class="muted small">${esc(emptyMsg)}</p>`;
  return `<div class="table-wrap"><table class="grid narrow" style="min-width:840px"><thead><tr>
    <th>Started</th><th>Completed</th><th>Status</th><th class="num">Requested</th><th class="num">Ranked</th><th class="num">Excluded</th><th class="num">Failed</th><th>Data date</th><th>Universe</th>
  </tr></thead><tbody>${history.map(h => `<tr style="cursor:default">
    <td>${esc(fmtDateTime(h.startedAt))}</td><td>${esc(fmtDateTime(h.completedAt))}</td>
    <td>${chip(({ completed: 'Completed', partial: 'Partial', failed: 'Failed', running: 'Running', cancelled: 'Cancelled' }[h.status] || h.status || '—'), h.status === 'completed' ? 'bull' : (h.status === 'partial' || h.status === 'cancelled') ? 'warn' : h.status === 'failed' ? 'bear' : 'neu')}</td>
    <td class="num">${h.symbolsRequested ?? '—'}</td><td class="num">${h.symbolsRanked ?? '—'}</td>
    <td class="num">${h.symbolsExcluded ?? '—'}</td><td class="num">${h.symbolsFailed ?? '—'}</td>
    <td>${h.dataDate ? esc(fmtDate(h.dataDate, true)) : '—'}</td><td>${esc(h.universeLabel || '—')}</td>
  </tr>`).join('')}</tbody></table></div>`;
}

function serverPanelHTML() {
  const si = state.serverInfo || {};
  const job = si.job;
  const lg = si.lastGood;
  const hist = Array.isArray(si.history) ? si.history : [];
  let html = `<div class="panel">
    <div class="panel-head"><div><h2>Server full-NSE scan</h2><div class="muted">Background job on the server. Progress is stored in the database; the last good dataset is stored separately and is replaced only by a complete, validated scan.</div></div>
    <button class="btn primary" type="button" data-action="refresh">Refresh Full NSE Scan</button></div>`;
  if (!state.serverAvailable) {
    html += `<div class="callout warn"><strong>Server scan API is not reachable.</strong> ${state.serverError ? esc(state.serverError) + '. ' : ''}The browser scan fallback below is still available. The full NSE scan needs the deployed Worker with its database and file storage.</div>`;
  } else if (!job) {
    html += '<p class="muted small">No full NSE scan has run on the server yet. Click <b>Refresh Full NSE Scan</b> to start the first background scan.</p>';
  } else {
    html += `<div class="status-grid">
      <div class="stat"><span class="k">Server scan status</span><span class="v smallv">${jobStatusChip(job)}</span><span class="s">${esc(job.detail || '—')}</span></div>
      <div class="stat blue"><span class="k">Progress</span><span class="v">${fmtInt(job.done || 0)} / ${fmtInt(job.total || 0)}</span><span class="s">${job.progressPct ?? 0}% of symbols checked${job.lastStock ? ` · last: ${esc(job.lastStock)}` : ''}</span></div>
      <div class="stat"><span class="k">Started</span><span class="v smallv">${esc(fmtDateTime(job.startedAt))}</span><span class="s">Completed ${esc(fmtDateTime(job.completedAt))}</span></div>
      <div class="stat blue"><span class="k">Latest EOD data date</span><span class="v">${job.dataDate ? esc(fmtDate(job.dataDate, true)) : '—'}</span><span class="s">Separate from the refresh timestamp</span></div>
    </div>
    <div class="cards">
      <div class="stat"><span class="k">Universe</span><span class="v smallv">${esc(job.universeLabel || '—')}</span><span class="s">Bundled official NSE symbol list</span></div>
      <div class="stat green"><span class="k">Ranked so far</span><span class="v">${fmtInt(job.symbolsRanked || 0)}</span><span class="s">Validated and scored</span></div>
      <div class="stat amber"><span class="k">Excluded so far</span><span class="v">${fmtInt(job.symbolsExcluded || 0)}</span><span class="s">Insufficient or stale history</span></div>
      <div class="stat red"><span class="k">Failed so far</span><span class="v">${fmtInt(job.symbolsFailed || 0)}</span><span class="s">MCP or calculation errors</span></div>
    </div>`;
    if (job.status === 'failed' && job.error) {
      html += `<div class="callout bear"><strong>Last server scan failed.</strong> ${esc(job.error)}</div>`;
      if (lg) html += `<div class="callout warn">The failed scan did not overwrite the last good server dataset (data date ${esc(fmtDate(lg.dataDate, true))}).</div>`;
    }
    if (job.status === 'partial') html += `<div class="callout warn"><strong>Partial result saved.</strong> ${job.symbolsFailed} of ${job.symbolsRequested} symbols failed, which is within the 25% limit. Failed symbols are not ranked. The dataset is marked partial.</div>`;
    if (job.status === 'running') html += `<div class="callout info"><strong>Scan in progress.</strong> Keep this page open (a background tab is fine) to keep the scan moving. Progress is saved after each batch, so if the scan pauses, opening this page resumes it automatically from the last saved batch. The last good dataset stays visible until this scan completes.</div>`;
  }

  html += `<h3>Last good server dataset</h3>`;
  if (lg) {
    html += `<dl class="kv">
      <dt>Data date</dt><dd>${esc(fmtDate(lg.dataDate, true))}</dd>
      <dt>Saved</dt><dd>${esc(fmtDateTime(lg.savedAt))} · job ${esc(String(lg.jobId || '').slice(0, 8))}</dd>
      <dt>Status</dt><dd>${chip(lg.status === 'partial' ? 'Partial' : 'Completed', lg.status === 'partial' ? 'warn' : 'bull')}${lg.status === 'partial' ? ' — some symbols failed; failed symbols are not ranked.' : ''}</dd>
      <dt>Universe</dt><dd>${esc(lg.universeLabel || '—')}</dd>
      <dt>Counts</dt><dd>${fmtInt(lg.symbolsRequested)} requested · ${fmtInt(lg.symbolsRanked)} ranked · ${fmtInt(lg.symbolsExcluded)} excluded · ${fmtInt(lg.symbolsFailed)} failed</dd>
      <dt>Storage</dt><dd>Cloudflare D1 for job state, R2 for the dataset file${lg.bytes ? ` (~${fmtNum(lg.bytes / 1048576, 2)} MB gzip)` : ''}. Kept until the next validated scan replaces it.</dd>
    </dl>`;
  } else {
    html += '<p class="muted small">No server dataset is saved yet.</p>';
  }
  html += `<h3>Server scan history</h3>${historyRowsTable(hist, 'No server scans have run yet.')}`;
  html += `</div>`;
  return html;
}

function browserPanelHTML() {
  const lc = state.source === 'browser'
    ? { rows: state.rows, excluded: state.excluded, failures: state.failures, dataDate: state.dataDate, lastGoodAt: state.lastGoodAt, savedAt: state.savedAt, universeLabel: state.universeLabel, benchmark: state.benchmark, job: state.job, history: state.history }
    : (peekLocalCache() || null);
  const job = lc?.job || null;
  const hist = Array.isArray(lc?.history) ? lc.history : [];
  let html = `<div class="panel">
    <div class="panel-head"><div><h2>Browser scan fallback</h2><div class="muted">Runs in this browser for the starter sample or a custom watchlist of up to ${MAX_UNIVERSE} symbols. Results are saved in this browser only and never replace the server dataset.</div></div>
    <button class="btn ghost" type="button" data-action="run-browser-scan">Run browser scan</button></div>`;
  if (!job) {
    html += '<p class="muted small">No browser scan has run in this browser yet. Choose the browser scan universe in Ranked stocks and click Run browser scan.</p>';
  } else {
    html += `<div class="status-grid">
      <div class="stat"><span class="k">Browser scan status</span><span class="v smallv">${jobStatusChip(job)}</span><span class="s">${job.status === 'running' ? esc(job.detail || 'Working…') : 'Last attempt in this browser'}</span></div>
      <div class="stat"><span class="k">Started</span><span class="v smallv">${esc(fmtDateTime(job.startedAt))}</span><span class="s">Completed ${esc(fmtDateTime(job.completedAt))}</span></div>
      <div class="stat blue"><span class="k">Latest EOD date received</span><span class="v">${job.dataDate ? esc(fmtDate(job.dataDate, true)) : '—'}</span><span class="s">Separate from the refresh timestamp</span></div>
      <div class="stat"><span class="k">Universe</span><span class="v smallv">${esc(job.universeLabel || lc?.universeLabel || '—')}</span><span class="s">Starter sample or custom watchlist</span></div>
    </div>`;
    if (job.status === 'failed' && job.error) {
      html += `<div class="callout bear"><strong>Last browser scan failed.</strong> ${esc(job.error)}</div>`;
      if (lc?.rows?.length) html += `<div class="callout warn">The failed browser scan did not overwrite the saved browser ranking. It is still from data date ${esc(fmtDate(lc.dataDate, true))}.</div>`;
    }
    if (job.errors?.length) {
      html += `<h3>Error summary by symbol</h3><ul class="plain">${job.errors.map(e => `<li><b>${esc(e.symbol)}</b>: ${esc(e.error || 'Unknown error')}</li>`).join('')}</ul>`;
    }
    if (state.source === 'browser' && lc?.excluded?.length && job.status !== 'running') {
      html += `<h3>Excluded symbols in the shown browser result (not ranked)</h3><ul class="plain">${lc.excluded.map(e => `<li><b>${esc(e.symbol)}</b>${e.name ? ` (${esc(e.name)})` : ''}: ${esc(e.reason || 'Excluded')}</li>`).join('')}</ul>`;
    }
    if (job.status === 'partial') html += `<div class="callout warn"><strong>Partial browser result.</strong> ${job.symbolsFailed} of ${job.symbolsRequested} requested symbols failed.</div>`;
  }

  html += `<h3>Last browser dataset saved in this browser</h3>`;
  if (lc && lc.rows?.length) {
    html += `<dl class="kv">
      <dt>Data date</dt><dd>${esc(fmtDate(lc.dataDate, true))}</dd>
      <dt>Last successful browser scan</dt><dd>${esc(fmtDateTime(lc.lastGoodAt))}</dd>
      <dt>Last cache write</dt><dd>${esc(fmtDateTime(lc.savedAt))}</dd>
      <dt>Universe</dt><dd>${esc(lc.universeLabel || 'Saved universe')}</dd>
      <dt>Counts</dt><dd>${lc.rows.length} ranked · ${(lc.excluded || []).length} excluded · ${(lc.failures || []).length} failed</dd>
      <dt>Benchmark</dt><dd>${lc.benchmark ? `${esc(BENCHMARK_INDEX)} · ${fmtInt(lc.benchmark.sessions || 0)} sessions · ${esc(fmtDate(lc.benchmark.from, true))} to ${esc(fmtDate(lc.benchmark.to, true))}` : '—'}</dd>
    </dl>`;
  } else html += '<p class="muted small">No successful browser scan is cached yet.</p>';
  html += `<h3>Browser scan history</h3>${historyRowsTable(hist, 'No browser scans are recorded in this browser yet.')}`;
  html += `</div>`;
  return html;
}

function renderStatus() {
  const el = $('statusContent');
  let html = serverPanelHTML() + browserPanelHTML();
  html += `<div class="panel"><h2>Data source, formulas and limits</h2>
    <ul class="plain">
      <li><b>Source:</b> the connected NSE Bhavcopy MCP (mcp.nseindia.in), end-of-day only. The MCP has no index-constituent tool and no sector mapping. Index filters are therefore shown as unavailable.</li>
      <li><b>Server universe:</b> the bundled official NSE equity list (2,663 symbols: EQ, BE and BZ series). It is a current-list snapshot, so delisted symbols are not included. The scan checks each symbol for data quality; symbols with insufficient or stale history are excluded, not scored.</li>
      <li><b>Browser fallback universe:</b> starter sample of 20 stocks (not an index) or a custom watchlist of up to ${MAX_UNIVERSE} symbols. Symbols outside the bundled NSE list are checked with the live symbol search.</li>
      <li><b>Background job:</b> the server scan runs in small batches on the server. Job state and per-symbol results are stored in Cloudflare D1; the last good dataset is stored as a compressed file in Cloudflare R2. This hosting platform has no scheduler, so a scan moves only while the screener page is open or while something calls <span class="mono">/api/scan/status</span>. Closing the page pauses the scan between batches; opening the page resumes it automatically from the last saved batch. An external monitor that calls that URL once a minute keeps a scan moving with no page open. A scan that fails, is cancelled, has no ranked rows, or has more than 25% symbol failures does not replace the last good dataset.</li>
      <li><b>History:</b> 12 months of daily OHLCV per stock, fetched as four MCP calls of three months each. ${BENCHMARK_INDEX} uses 24 months for relative strength. End-of-day only; today's data means the latest completed session.</li>
      <li><b>Minimum data:</b> at least 200 sessions for EMA 200, and the last trade date must equal the latest market session. Other symbols are excluded, never scored with zero values.</li>
      <li><b>Prices are unadjusted.</b> Single-day moves of 20% or more are flagged for a corporate-action or circuit check. A flag is a warning, not a price adjustment.</li>
      <li><b>Technical Strength Score:</b> weighted sum of eight component scores on 0–10. Weights: ${SCORE_WEIGHTS.map(w => `${esc(w.label)} ${w.weight}%`).join(', ')}. The trade decision and setup quality are not part of this score.</li>
      <li><b>Relative strength:</b> stock return minus Nifty 500 return over matching base dates for 1M, 3M, 6M and 1Y. Equal-weight average in percentage points, each period capped at ±25 pp. RS score = 5 + 0.4 × average, capped to 0–10.</li>
      <li><b>Sector strength:</b> groups come from bundled symbol metadata, not MCP data. Industry labels are present for about 500 large and mid-cap symbols; other symbols are grouped as Unclassified. Treat small groups with care.</li>
      <li><b>Not built yet:</b> index-constituent filters and dated index-membership snapshots. They need an official constituent history, which the MCP does not provide.</li>
    </ul>
  </div>`;
  el.innerHTML = html;
}

function renderAll() {
  renderTabs();
  renderSourceBar();
  renderOverview();
  populateSectorFilter();
  renderTable();
  renderSectors();
  renderStatus();
  renderHeaderStatus();
  updateButtons();
  applyProgress();
}

// ---------- Stock detail modal ----------
function quickGridHTML(r) {
  const cards = [
    ['Price', fmtInr(r.price), `${fmtPct(r.dayPct)} on the day`],
    ['Technical strength', `${fmtNum(r.score, 2)} / 10`, r.strengthLabel],
    ['Setup quality', r.setupScore === null ? '—' : `${fmtNum(r.setupScore, 1)} / 10`, r.setupStatus || 'Separate from strength'],
    ['Decision', r.decision, r.decisionCategory],
    ['Relative strength', fmtPp2(r.rsHeadlinePp), `${r.rsHeadlinePeriod || '—'} vs Nifty 500 · RS score ${fmtNum(r.rsScore, 1)}`],
    ['RSI / ADX', `${fmtNum(r.rsi, 1)} / ${fmtNum(r.adx, 1)}`, 'RSI 14 / ADX 14'],
    ['EMA stack', r.emaStack, `${r.emaAbove ?? '—'} of ${r.emaTotal ?? 6} tracked EMAs below price`],
    ['20D average turnover', fmtTurnoverCr(r.avgTurnoverCr), 'Approximate: close × volume'],
    ['Trend alignment', r.trendAlignmentLabel, `Daily ${r.dailyDir} · weekly ${r.weeklyDir} · monthly ${r.monthlyDir}`],
    ['Data date', fmtDate(r.dataDate, true), `${fmtInt(r.sessions)} sessions`],
  ];
  return `<div class="quick-grid">${cards.map(([k, v, s]) => `<div class="quick"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span><span class="s">${esc(s)}</span></div>`).join('')}</div>`;
}

function breakdownHTML(r) {
  const rows = (r.components || []).map(c => `<tr>
    <td><b>${esc(c.label)}</b></td><td class="num">${esc(fmtNum(c.weight, 0))}%</td>
    <td class="num">${esc(fmtNum(c.score, 2))}</td><td class="num">${esc(fmtNum(c.contribution, 2))}</td>
    <td class="reason">${esc(c.reason || '')}</td></tr>`).join('');
  const covered = (r.components || []).reduce((a, c) => a + (c.score !== null && c.score !== undefined ? Number(c.weight) : 0), 0);
  return `<h3 class="detail-subhead">Technical score breakdown</h3>
    <div class="table-wrap"><table class="mini"><thead><tr><th>Component</th><th class="num">Weight</th><th class="num">Score /10</th><th class="num">Contribution</th><th>Why</th></tr></thead>
    <tbody>${rows}<tr><td><b>Technical Strength Score</b></td><td class="num">${esc(fmtNum(covered, 0))}%</td><td class="num"><b>${esc(fmtNum(r.score, 2))}</b></td><td class="num"><b>${esc(fmtNum(r.score, 2))}</b></td><td class="reason">Weighted total. Technical condition only; the trade decision and setup quality are separate.</td></tr></tbody></table></div>`;
}

function planHTML(r) {
  const p = r.plan;
  if (!p) {
    return `<h3 class="detail-subhead">Entry / stop / target plan</h3><div class="callout"><strong>No trade plan was issued.</strong> ${esc(r.verdict?.n || r.decisionNote || 'No valid long setup at the current price.')}</div>`;
  }
  const riskPerShare = (Number.isFinite(p.entryRef) && Number.isFinite(p.stop)) ? p.entryRef - p.stop : null;
  const targets = (p.targets || []).length
    ? p.targets.map((t, i) => `T${i + 1} ${fmtInr(t.price)} (RR ${fmtNum(t.rr, 1)}, upside ${fmtPct(t.upsidePct, 1)})`).join(' · ')
    : 'No target levels';
  const lines = [
    ['Setup type', p.setupType || '—'],
    ['Decision', `${r.decision} (${r.decisionCategory})`],
    ['Entry zone', p.entryZone ? `${fmtInr(p.entryZone[0])} – ${fmtInr(p.entryZone[1])}` : '—'],
    ['Reference entry', fmtInr(p.entryRef)],
    ['Protective stop (after entry)', `${fmtInr(p.stop)}${riskPerShare !== null ? ` · risk ${fmtInr(riskPerShare)} per share (${fmtNum(p.riskPct, 1)}%)` : ''}`],
    ['Targets', targets],
    ['Trigger', p.trigger || '—'],
    ['Breakout failure', p.breakoutFail || '—'],
    ['Invalidation', p.invalidation || '—'],
    ['Holding period', p.holding || '—'],
  ];
  return `<h3 class="detail-subhead">Entry / stop / target plan</h3><div class="callout info"><strong>${esc(r.decision)}</strong> — ${esc(r.decisionNote || '')}</div><dl class="kv">${lines.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}

function levelsHTML(r) {
  const l = r.levels || {};
  const zone = z => z ? `${fmtInr(z.lower)} – ${fmtInr(z.upper)}${z.status ? ` (${z.status})` : ''}` : '—';
  return `<h3 class="detail-subhead">Key levels</h3><dl class="kv">
    <dt>First demand / support zone</dt><dd>${esc(zone(l.support))}</dd>
    <dt>First supply / resistance zone</dt><dd>${esc(zone(l.resistance))}</dd>
    <dt>Breakout reference (model)</dt><dd>${esc(fmtInr(l.breakout))}</dd>
    <dt>Breakdown reference (model)</dt><dd>${esc(fmtInr(l.breakdown))}</dd>
    <dt>52-week high</dt><dd>${esc(fmtInr(l.hi52))}${l.hi52Date ? ` (${esc(fmtDate(l.hi52Date, true))})` : ''}</dd>
    <dt>52-week low</dt><dd>${esc(fmtInr(l.low52))}${l.low52Date ? ` (${esc(fmtDate(l.low52Date, true))})` : ''}</dd>
    <dt>ATR 14 as % of price</dt><dd>${r.atrPct === null || r.atrPct === undefined ? '—' : esc(fmtNum(r.atrPct, 2) + '%')}</dd>
  </dl>`;
}

function setupChecksHTML(r) {
  const checks = r.setupChecks || [];
  if (!checks.length) return '';
  return `<h3 class="detail-subhead">Swing setup checks</h3><div class="table-wrap"><table class="mini"><thead><tr><th>Check</th><th>Status</th><th>Evidence</th></tr></thead><tbody>
    ${checks.map(c => `<tr><td><b>${esc(c.name)}</b></td><td>${chip(c.status || '—', c.tone)}</td><td class="reason">${esc(c.note || '')}</td></tr>`).join('')}
  </tbody></table></div>`;
}

function rsHTML(r) {
  const periods = r.rsPeriods || {};
  const rows = RS_KEYS.map(k => {
    const p = periods[k];
    if (!p) return `<tr><td><b>${esc(k)}</b></td><td class="num" colspan="4" style="text-align:left;color:var(--muted)">Not available — history is shorter than the period.</td></tr>`;
    return `<tr><td><b>${esc(k)}</b></td><td class="num"><span class="${signClass(p.stockPct)}">${esc(fmtPct(p.stockPct))}</span></td><td class="num"><span class="${signClass(p.benchPct)}">${esc(fmtPct(p.benchPct))}</span></td><td class="num"><span class="${signClass(p.pp)}">${esc(fmtPp2(p.pp))}</span></td><td>${esc(fmtDate(p.baseDate, true))}</td></tr>`;
  }).join('');
  const rsComp = (r.components || []).find(c => c.key === 'rs');
  return `<h3 class="detail-subhead">Relative strength versus Nifty 500</h3>
    <div class="table-wrap"><table class="mini"><thead><tr><th>Period</th><th class="num">${esc(r.symbol)} return</th><th class="num">Nifty 500 return</th><th class="num">Difference</th><th>Stock base date</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="modal-note">${esc(rsComp?.reason || '')}</p>`;
}

function flagsHTML(r) {
  const flags = r.dataFlags || [];
  return `<h3 class="detail-subhead">Data-quality flags</h3>${flags.length
    ? `<ul class="plain">${flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul>`
    : '<p class="modal-note">No data-quality flags were raised for this stock in the scan.</p>'}`;
}

function attachFrameFit(frame) {
  frame.addEventListener('load', () => {
    const fit = () => {
      try {
        const h = frame.contentDocument?.body?.scrollHeight || 0;
        if (h > 400) frame.style.height = `${h + 8}px`;
      } catch (_) { /* guard */ }
    };
    fit();
    setTimeout(fit, 300);
    setTimeout(fit, 1200);
  });
}

function openDetail(symbol) {
  const row = state.rows.find(r => r.symbol === symbol);
  if (!row) return;
  const M = state.models.get(symbol);
  let report = null, reportErr = null;
  if (M) {
    try { report = buildReport(M); }
    catch (e) { reportErr = String(e?.message || e); }
  }
  currentDetail = { row, report };
  $('detailTitle').textContent = `${row.symbol} — ${row.name}`;
  $('detailSub').textContent = `Rank #${row.rank} of ${state.rows.length} · ${row.sector} · EOD data date ${fmtDate(row.dataDate, true)}`;
  $('detailOpen').href = `./index.html?symbol=${encodeURIComponent(row.symbol)}`;
  $('detailDownload').hidden = !report;

  const verdictTone = row.decisionCategory === 'TRADE CANDIDATE' ? 'bull' : row.decisionCategory === 'WAIT' ? 'warn' : row.decisionCategory === 'HOLD / TRAIL' ? 'info' : row.decisionCategory === 'NO TRADE' ? 'bear' : 'info';
  const verdict = `<div class="callout ${verdictTone}"><strong>${esc(row.verdict?.a || row.decision)}</strong> — ${esc(row.verdict?.n || row.decisionNote || '')}${row.decisionCategory === 'HOLD / TRAIL' ? ' <b>Existing-holder management only. This is not a fresh entry.</b>' : ''}</div>`;

  let reportHTML = '';
  if (report) {
    reportHTML = `<h3 class="detail-subhead">Full technical report</h3>
      <p class="modal-note">Built from this scan's 12-month history and the shared analysis engine. To fetch 24 months plus every market-context dataset, use <b>Open live full report</b>.</p>
      <iframe id="detailFrame" class="detail-frame" title="Technical analysis report for ${esc(row.symbol)}" sandbox="allow-scripts allow-same-origin allow-popups allow-downloads"></iframe>`;
  } else {
    const noModel = state.source === 'server'
      ? 'This row came from the server full-NSE dataset. The dataset stores the ranking, signals and plan summary, not the full report model.'
      : 'This row came from a saved scan in an earlier browser session, so the full model is no longer in memory.';
    reportHTML = `<div class="callout info"><strong>Full report not embedded for this saved row.</strong> ${reportErr ? `The report could not be built from the saved scan data: ${esc(reportErr)}.` : noModel} Click <b>Open live full report</b> to fetch 24 months of data and all context datasets for ${esc(row.symbol)}.</div>`;
  }

  $('detailBody').innerHTML = [
    quickGridHTML(row), verdict, breakdownHTML(row), planHTML(row), levelsHTML(row),
    setupChecksHTML(row), rsHTML(row), flagsHTML(row),
    `<p class="modal-note"><b>Metadata:</b> sector label “${esc(row.sector)}” (source: ${esc(row.sectorSource || 'bundled metadata')}; bundled symbol metadata, not an exchange constituent feed). Daily OHLCV and Nifty 500: NSE Bhavcopy MCP, end-of-day, unadjusted prices. Not investment advice.</p>`,
    reportHTML,
  ].join('');

  if (report) {
    const frame = $('detailFrame');
    if (frame) { attachFrameFit(frame); frame.srcdoc = report.html; }
  }
  $('detailModal').hidden = false;
  document.body.classList.add('modal-open');
  $('detailClose').focus();
}

function closeDetail() {
  $('detailModal').hidden = true;
  document.body.classList.remove('modal-open');
  $('detailBody').innerHTML = '';
  currentDetail = null;
}

// ---------- CSV export ----------
function csvCell(v) {
  const s = (v === null || v === undefined) ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv() {
  const list = filteredSortedRows();
  if (!list.length) return;
  const header = ['Rank', 'Symbol', 'Company', 'Sector', 'Price', 'DailyChangePct', 'StrengthScore', 'StrengthLabel', 'DailyTrend', 'WeeklyTrend', 'MonthlyTrend', 'TrendAlignment', 'EMAStack', 'EMAAbove', 'EMATotal', 'RSI14', 'ADX14', 'VolumeRatio20', 'RSHeadlinePeriod', 'RSHeadlinePctPoints', 'RSScore', 'RSAvgPctPoints', 'SetupScore', 'SetupStatus', 'DecisionCategory', 'DecisionRaw', 'DataDate', 'Sessions', 'DataFlags'];
  const lines = [header];
  for (const r of list) {
    lines.push([r.rank, r.symbol, r.name, r.sector, r.price, r.dayPct, r.score, r.strengthLabel,
      r.dailyDir, r.weeklyDir, r.monthlyDir, r.trendAlignmentLabel, r.emaStack, r.emaAbove, r.emaTotal,
      r.rsi, r.adx, r.volRatio, r.rsHeadlinePeriod, r.rsHeadlinePp, r.rsScore, r.rsAvgPp,
      r.setupScore, r.setupStatus, r.decisionCategory, r.decision, r.dataDate, r.sessions, (r.dataFlags || []).join(' | ')]);
  }
  const csv = lines.map(row => row.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `NSE_strength_screener_${state.dataDate || 'latest'}.csv`;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function downloadDetailReport() {
  const report = currentDetail?.report;
  if (!report) return;
  const blob = new Blob([report.html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = report.filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------- Events and start-up ----------
function updateUniverseUI() {
  const custom = $('universeMode').value === 'custom';
  $('customUniverse').hidden = !custom;
  if (custom && !$('universeInput').value.trim()) $('universeInput').value = STARTER_SYMBOLS.join(', ');
}

function onFilterChange() {
  filters.search = $('fSearch').value;
  filters.sector = $('fSector').value;
  filters.strength = $('fStrength').value;
  filters.minScore = $('fMinScore').value;
  filters.trend = $('fTrend').value;
  filters.decision = $('fDecision').value;
  filters.turnover = $('fTurnover').value;
  page = 1;
  renderTable();
}

function bindEvents() {
  document.addEventListener('click', (e) => {
    const refresh = e.target.closest('[data-action="refresh"]');
    if (refresh) { if (!refresh.disabled) startServerScan(); return; }
    const browserRun = e.target.closest('[data-action="run-browser-scan"]');
    if (browserRun) { if (!browserRun.disabled) runScan(); return; }
    const cancelServer = e.target.closest('[data-action="cancel-server-scan"]');
    if (cancelServer) { cancelServerScan(); return; }
    const switchBtn = e.target.closest('#switchDataset');
    if (switchBtn) { switchDatasetSource(switchBtn.dataset.switchTo); return; }
    const dismiss = e.target.closest('[data-action="dismiss-banner"]');
    if (dismiss) { hideBanner(); return; }
    const clear = e.target.closest('[data-action="clear-filters"]');
    if (clear) { clearFilters(); return; }
    const tab = e.target.closest('[data-tab]');
    if (tab && !tab.closest('#rankTable')) { switchTab(tab.dataset.tab); return; }
    const sym = e.target.closest('[data-open-symbol]');
    if (sym) { e.preventDefault(); openDetail(sym.dataset.openSymbol); return; }
    const sortBtn = e.target.closest('#rankTable th button[data-sort]');
    if (sortBtn) { handleSort(sortBtn.dataset.sort); return; }
    const row = e.target.closest('#rankTable tbody tr[data-symbol]');
    if (row) { openDetail(row.dataset.symbol); return; }
  });

  $('tableWrap').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('tr[data-symbol]');
    if (!row) return;
    e.preventDefault();
    openDetail(row.dataset.symbol);
  });

  ['fSearch', 'fSector', 'fStrength', 'fMinScore', 'fTrend', 'fDecision', 'fTurnover'].forEach(id => {
    const el = $(id);
    el.addEventListener('input', onFilterChange);
    el.addEventListener('change', onFilterChange);
  });
  $('universeMode').addEventListener('change', updateUniverseUI);
  $('pageSize').addEventListener('change', () => { pageSize = Number($('pageSize').value) || 20; page = 1; renderTable(); });
  $('prevPage').addEventListener('click', () => { if (page > 1) { page--; renderTable(); } });
  $('nextPage').addEventListener('click', () => { page++; renderTable(); });
  $('exportCsv').addEventListener('click', exportCsv);
  $('detailClose').addEventListener('click', closeDetail);
  $('detailDownload').addEventListener('click', downloadDetailReport);
  $('detailModal').addEventListener('click', (e) => { if (e.target === $('detailModal')) closeDetail(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('detailModal').hidden) closeDetail(); });
  window.addEventListener('hashchange', () => {
    const h = location.hash.replace('#', '');
    if (TABS.includes(h) && h !== activeTab && $('detailModal').hidden) { activeTab = h; renderTabs(); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) nudgeServerResume(); });
  window.addEventListener('focus', nudgeServerResume);
  window.addEventListener('pageshow', nudgeServerResume);
  window.addEventListener('online', nudgeServerResume);
}

async function init() {
  const loaded = loadCache();
  $('universeMode').value = 'starter';
  updateUniverseUI();
  const hash = location.hash.replace('#', '');
  const hashTab = TABS.includes(hash) ? hash : null;
  activeTab = hashTab || (loaded && state.rows.length ? 'rankings' : 'overview');
  bindEvents();
  renderAll();

  const pref = getSourcePref();
  const data = await updateFromServer({ initial: true });
  const lastGood = data?.lastGood || null;
  let wantServer = false;
  if (lastGood) {
    if (pref === 'browser' && loaded) wantServer = false;
    else wantServer = true;
  }
  if (wantServer) {
    const ok = await loadServerDataset({ silent: true });
    if (ok) { setSourcePref('server'); state.serverDatasetJob = state.serverDatasetJob || lastGood.jobId; }
    else if (!loaded) showBanner('warn', 'Could not load the server dataset', 'Try again with Load server dataset, or use the browser scan fallback.');
  } else if (loaded) {
    state.source = 'browser';
  }
  activeTab = hashTab || (state.rows.length ? 'rankings' : 'overview');
  renderAll();
  const job = state.serverInfo?.job;
  if (job && job.status === 'running') { scheduleServerPoll(2000); applyProgress(); renderHeaderStatus(); }
}

init();
