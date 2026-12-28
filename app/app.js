// UI controller: ticker search, live NSE fetch, report preview and one-click HTML download.
import { SYMBOLS } from './data/symbols.js';
import { callTool } from './lib/mcp.js';
import { gatherData } from './lib/engine.js';
import { buildModel } from './lib/analysis.js';
import { buildReport } from './lib/report.js';

const $ = (id) => document.getElementById(id);
const form = $('searchForm');
const input = $('ticker');
const analyzeBtn = $('analyzeBtn');
const suggestBox = $('suggest');
const progressBox = $('progress');
const progressTitle = $('progressTitle');
const progressDetail = $('progressDetail');
const progressHint = $('progressHint');
const errorBox = $('error');
const errorTitle = $('errorTitle');
const errorMsg = $('errorMsg');
const errorCands = $('errorCandidates');
const retryBtn = $('retryBtn');
const emptyBox = $('empty');
const resultBox = $('result');
const frame = $('reportFrame');
const reportTitle = $('reportTitle');
const reportMeta = $('reportMeta');
const downloadBtn = $('downloadBtn');
const openTab = $('openTab');

let current = null;
let openUrl = null;
let running = false;
let lastInput = '';
let elapsedTimer = null;
let frameObserver = null;
let activeIdx = -1;
let currentSuggestions = [];

// ---------- Symbol bundle ----------
const INDEX = Object.entries(SYMBOLS).map(([sym, a]) => ({ sym, name: a[0] || '' }));
const NAME_WORDS = INDEX.map(e => e.name.toUpperCase());

function metaFor(sym) {
  const a = SYMBOLS[sym];
  if (!a) return { name: '', series: '', industry: '', sector: '', sectorSource: '', size: '', query: sym };
  return { name: a[0] || '', series: a[1] || '', industry: a[2] || '', sector: a[3] || '', sectorSource: a[4] || '', size: a[5] || '', query: sym };
}

// ---------- Suggestions ----------
function findSuggestions(raw) {
  const q = raw.trim().toUpperCase();
  if (!q) return [];
  const out = [];
  for (let i = 0; i < INDEX.length; i++) {
    const e = INDEX[i];
    let score = 99;
    if (e.sym === q) score = 0;
    else if (e.sym.startsWith(q)) score = 1;
    else if (e.sym.includes(q)) score = 2;
    else {
      const nm = NAME_WORDS[i];
      if (nm.startsWith(q)) score = 3;
      else if (nm.split(/[^A-Z0-9]+/).some(w => w.startsWith(q))) score = 4;
      else if (nm.includes(q)) score = 5;
    }
    if (score < 99) out.push({ e, score, i });
  }
  out.sort((a, b) => a.score - b.score || a.e.sym.length - b.e.sym.length || a.e.sym.localeCompare(b.e.sym));
  return out.slice(0, 8);
}

function closeSuggest() {
  suggestBox.hidden = true;
  suggestBox.textContent = '';
  input.setAttribute('aria-expanded', 'false');
  activeIdx = -1;
  currentSuggestions = [];
}

function openSuggest(items) {
  currentSuggestions = items;
  activeIdx = -1;
  suggestBox.textContent = '';
  if (!items.length) { closeSuggest(); return; }
  items.forEach((it, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'option');
    b.dataset.idx = String(idx);
    const s = document.createElement('span'); s.className = 'sym'; s.textContent = it.e.sym;
    const n = document.createElement('span'); n.className = 'nm'; n.textContent = it.e.name;
    b.append(s, n);
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { input.value = it.e.sym; closeSuggest(); runAnalysis(it.e.sym); });
    suggestBox.appendChild(b);
  });
  suggestBox.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function highlightSuggest() {
  [...suggestBox.children].forEach((el, i) => el.classList.toggle('active', i === activeIdx));
}

input.addEventListener('input', () => {
  openSuggest(findSuggestions(input.value));
});
input.addEventListener('focus', () => {
  if (input.value.trim() && !currentSuggestions.length) openSuggest(findSuggestions(input.value));
});
input.addEventListener('blur', () => setTimeout(closeSuggest, 120));
input.addEventListener('keydown', (e) => {
  if (suggestBox.hidden || !currentSuggestions.length) {
    if (e.key === 'Escape') closeSuggest();
    return;
  }
  if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx = (activeIdx + 1) % currentSuggestions.length; highlightSuggest(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx = (activeIdx - 1 + currentSuggestions.length) % currentSuggestions.length; highlightSuggest(); }
  else if (e.key === 'Enter' && activeIdx >= 0) {
    e.preventDefault();
    const it = currentSuggestions[activeIdx];
    input.value = it.e.sym; closeSuggest(); runAnalysis(it.e.sym);
  } else if (e.key === 'Escape') closeSuggest();
});

// ---------- Resolve input to an NSE symbol ----------
function candidateButton(c) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = c.symbol || c;
  b.addEventListener('click', () => { input.value = c.symbol || c; runAnalysis(c.symbol || c); });
  return b;
}

function candidateList(err) {
  return (err?.candidates || []).map(c => ({
    symbol: String(c.symbol || '').toUpperCase(),
    name: c.company_name || c.name || c.company || '',
  })).filter(c => c.symbol);
}

async function resolveTicker(raw) {
  const q = raw.trim();
  if (!q) { const e = new Error('Enter an NSE ticker symbol, for example RELIANCE.'); e.title = 'Enter a ticker'; throw e; }
  const up = q.toUpperCase();
  const squashed = up.replace(/\s+/g, '');
  if (SYMBOLS[up]) return { symbol: up, meta: metaFor(up), query: up };
  if (SYMBOLS[squashed]) return { symbol: squashed, meta: metaFor(squashed), query: squashed };

  // Not in the bundled list: ask the live NSE symbol search.
  progressDetail.textContent = `Looking up “${q}” in the NSE symbol list`;
  let res;
  try { res = await callTool('search_symbols', { query: q }); }
  catch (e) { throw new Error(`Could not search for “${q}” on the NSE MCP: ${e.message || e}`); }
  const results = Array.isArray(res?.results) ? res.results : Array.isArray(res?.data) ? res.data : [];
  if (!results.length) {
    const e = new Error(`No NSE equity symbol matches “${q}”. Check the spelling, or pick a suggestion from the search box.`);
    e.title = 'Symbol not found';
    throw e;
  }
  let hit = results.find(r => String(r.symbol).toUpperCase() === up || String(r.symbol).toUpperCase() === squashed);
  if (!hit && results.length === 1) hit = results[0];
  if (!hit) {
    const e = new Error(`“${q}” matches more than one NSE symbol. Pick the one you mean:`);
    e.title = 'Choose a symbol';
    e.candidates = results.slice(0, 10);
    throw e;
  }
  const sym = String(hit.symbol).toUpperCase();
  const base = SYMBOLS[sym] ? metaFor(sym) : { name: '', series: hit.series || '', industry: '', sector: '', sectorSource: '', size: '' };
  if (!base.name) base.name = hit.company_name || hit.name || hit.company || sym;
  if (!base.series) base.series = hit.series || '';
  base.query = q;
  return { symbol: sym, meta: base, query: q };
}

// ---------- Status helpers ----------
function friendlyError(e) {
  const msg = String(e?.message || e || 'Unknown error');
  if (/failed to fetch|networkerror|load failed|fetch failed|aborted/i.test(msg)) {
    return { title: 'Could not reach the NSE Bhavcopy MCP', text: 'The data service did not answer from this browser. Check your internet connection and try again. If you are on a restricted network, switch networks.\n\nTechnical detail: ' + msg };
  }
  if (/HTTP 5\d\d|Invalid response|Unreadable response|Empty response/i.test(msg)) {
    return { title: 'The NSE data service returned an error', text: 'The NSE Bhavcopy MCP is busy or unavailable. Wait a moment and try again.\n\nTechnical detail: ' + msg };
  }
  return { title: e?.title || 'Could not build the report', text: msg };
}

function showError(e) {
  const f = friendlyError(e);
  errorTitle.textContent = f.title;
  errorMsg.textContent = f.text;
  errorCands.textContent = '';
  const cands = candidateList(e);
  if (cands.length) {
    errorCands.hidden = false;
    const lbl = document.createElement('span'); lbl.textContent = 'Matches:';
    errorCands.appendChild(lbl);
    for (const c of cands) errorCands.appendChild(candidateButton(c));
  } else errorCands.hidden = true;
  errorBox.hidden = false;
  retryBtn.hidden = false;
  resultBox.hidden = true;
  emptyBox.hidden = true;
}

function showProgress(title) {
  errorBox.hidden = true;
  resultBox.hidden = true;
  emptyBox.hidden = true;
  progressBox.hidden = false;
  progressTitle.textContent = title;
  progressDetail.textContent = 'Connecting to the NSE Bhavcopy MCP';
  const t0 = Date.now();
  progressHint.textContent = 'This takes about 10–30 seconds. Keep this tab open.';
  clearInterval(elapsedTimer);
  elapsedTimer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    progressHint.textContent = `Elapsed ${s} s · usually 10–30 s. Keep this tab open.`;
  }, 1000);
}

function finishProgress() {
  clearInterval(elapsedTimer);
  elapsedTimer = null;
  progressBox.hidden = true;
}

// ---------- Report frame ----------
function fitFrame() {
  try {
    const d = frame.contentDocument;
    if (!d || !d.documentElement) return;
    // Use body.scrollHeight only: documentElement.scrollHeight includes the
    // iframe viewport and would feed back into the frame height on each resize.
    const h = d.body ? d.body.scrollHeight : 0;
    if (h > 200) frame.style.height = (h + 4) + 'px';
  } catch (_) { /* cross-origin guard; srcdoc is same-origin */ }
}

frame.addEventListener('load', () => {
  fitFrame();
  setTimeout(fitFrame, 250);
  setTimeout(fitFrame, 1000);
  try {
    if (frameObserver) frameObserver.disconnect();
    if (frame.contentDocument && frame.contentDocument.body) {
      frameObserver = new ResizeObserver(fitFrame);
      frameObserver.observe(frame.contentDocument.body);
    }
  } catch (_) { /* ignore */ }
});
window.addEventListener('resize', fitFrame);

// ---------- Main flow ----------
async function runAnalysis(rawInput) {
  if (running) return;
  const raw = String(rawInput ?? '').trim();
  lastInput = raw;
  running = true;
  analyzeBtn.disabled = true;
  analyzeBtn.textContent = 'Analyzing…';
  current = null;
  downloadBtn.disabled = true;
  openTab.href = '#';
  showProgress(`Building the report for ${raw.toUpperCase() || 'ticker'}…`);
  try {
    const resolved = await resolveTicker(raw);
    const { symbol, meta, query } = resolved;
    input.value = symbol;
    progressTitle.textContent = `Building the report for ${symbol}`;
    progressDetail.textContent = meta.name || 'Fetching NSE data';
    try { history.replaceState(null, '', `?symbol=${encodeURIComponent(symbol)}`); } catch (_) { /* ignore */ }

    const data = await gatherData(symbol, { ...meta, query }, ({ detail }) => {
      if (detail) progressDetail.textContent = detail;
    });
    progressDetail.textContent = 'Calculating indicators, zones, patterns and the trade plan';
    await new Promise(r => setTimeout(r, 30));

    const M = buildModel(data);
    const R = buildReport(M);
    current = R;

    reportTitle.textContent = R.title;
    reportMeta.textContent = `${M.n} sessions · ${meta.name || symbol} · latest EOD session ${M.to} · ${(R.bytes / 1024).toFixed(0)} KB self-contained HTML`;
    downloadBtn.disabled = false;
    if (openUrl) URL.revokeObjectURL(openUrl);
    openUrl = URL.createObjectURL(new Blob([R.html], { type: 'text/html;charset=utf-8' }));
    openTab.href = openUrl;

    finishProgress();
    errorBox.hidden = true;
    emptyBox.hidden = true;
    resultBox.hidden = false;
    frame.style.height = '700px';
    frame.srcdoc = R.html;
    document.title = `${symbol} — Technical Analysis & Swing Trading Report`;
    resultBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    finishProgress();
    showError(e);
  } finally {
    running = false;
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = 'Analyze';
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  closeSuggest();
  if (!running) runAnalysis(input.value);
});

retryBtn.addEventListener('click', () => { if (!running) runAnalysis(lastInput || input.value); });

downloadBtn.addEventListener('click', () => {
  if (!current) return;
  const blob = new Blob([current.html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = current.filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

window.addEventListener('popstate', () => {
  const s = new URLSearchParams(location.search).get('symbol');
  if (s && !running && s.toUpperCase() !== (current?.filename || '').split('_')[0]) runAnalysis(s);
});

document.querySelectorAll('#examples [data-sym]').forEach(btn => {
  btn.addEventListener('click', () => { const s = btn.dataset.sym; input.value = s; closeSuggest(); runAnalysis(s); });
});

// ---------- Deep link ----------
const startSym = new URLSearchParams(location.search).get('symbol');
if (startSym) {
  input.value = startSym.toUpperCase();
  runAnalysis(startSym);
} else {
  input.focus();
}
