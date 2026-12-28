// NSE Bhavcopy MCP client (Streamable HTTP JSON-RPC).
// Calls go to the same-origin /api/mcp proxy (Cloudflare Worker in production,
// scripts/dev_server.py locally). The upstream MCP sends two conflicting
// Access-Control-Allow-Origin headers, so browsers cannot call it directly.
const BASE = (typeof location !== 'undefined' ? '' : 'http://127.0.0.1:3000') + '/api/mcp';
let rpcId = 1;
let initialized = false;
let initPromise = null;

// Serialize all upstream calls with a small gap. The NSE MCP server returns
// empty results when many requests arrive at once, so parallel bursts fail.
let chain = Promise.resolve();
let lastEnd = 0;
const MIN_GAP_MS = 180;
function enqueue(task) {
  const p = chain.then(async () => {
    const wait = lastEnd + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try { return await task(); } finally { lastEnd = Date.now(); }
  });
  chain = p.then(() => {}, () => {});
  return p;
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

async function rpc(method, params, timeoutMs = 60000) {
  return enqueue(async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(BASE, {
        method: 'POST',
        mode: 'cors',
        headers: {
          'Content-Type': 'application/json',
          'MCP-Protocol-Version': '2025-06-18',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`NSE MCP HTTP ${res.status}${text ? ': ' + text.slice(0, 300) : ''}`);
      const msg = parseBody(text);
      if (msg && msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error));
      if (!msg || !('result' in msg)) throw new Error('Invalid response from NSE MCP');
      return msg.result;
    } finally {
      clearTimeout(timer);
    }
  });
}

export async function init() {
  if (initialized) return;
  if (!initPromise) {
    initPromise = rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'nse-technical-analyst-app', version: '1.0' },
    }, 30000).then(() => { initialized = true; }).finally(() => { initPromise = null; });
  }
  return initPromise;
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

export async function callTool(name, args = {}, opts = {}) {
  const retries = opts.retries ?? 2;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      if (!initialized) await init();
      const r = await rpc('tools/call', { name, arguments: args }, opts.timeoutMs ?? 60000);
      if (r && r.isError) {
        const parsed = parseToolResult(r);
        throw new Error(parsed?.error || parsed?.text || `Tool ${name} failed`);
      }
      if (!r || typeof r !== 'object' || (!r.content && !r.structuredContent) || (Array.isArray(r.content) && r.content.length === 0 && !r.structuredContent)) {
        throw new Error(`Empty result from NSE MCP tool ${name}`);
      }
      const out = parseToolResult(r);
      if (out && typeof out === 'object' && !Array.isArray(out) && Object.keys(out).length === 0) {
        throw new Error(`Empty object result from NSE MCP tool ${name}`);
      }
      return out;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await sleep(900 * (attempt + 1));
    }
  }
  throw lastErr;
}

export function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

export async function fetchStockHistory(symbol, onChunk, months = 27) {
  const chunks = [];
  let end = 'today';
  const maxChunks = Math.max(1, Math.ceil(months / 3));
  for (let i = 0; i < maxChunks; i++) {
    const d = await callTool('get_stock_history', { symbol, months: 3, endDate: end });
    chunks.push(d);
    if (onChunk) onChunk(i + 1, d?.data?.length || 0);
    const nxt = d?.next_end_date;
    if (!nxt || nxt === end) break;
    end = nxt;
    await sleep(120);
  }
  const byDate = new Map();
  for (const ch of chunks) for (const r of (ch.data || [])) byDate.set(r.date, r);
  const rows = [...byDate.keys()].sort().map(k => byDate.get(k));
  return { rows, chunks: chunks.map(c => ({ from: c.from_date, to: c.to_date, days: c.trading_days })) };
}

export async function fetchIndexHistory(name, months = 24) {
  const chunks = [];
  let end = 'today', remaining = months;
  while (remaining > 0) {
    const m = Math.min(12, remaining);
    const d = await callTool('get_index_history', { indexName: name, months: m, endDate: end });
    chunks.push(d);
    remaining -= m;
    const nxt = d?.next_end_date;
    if (!nxt || nxt === end) break;
    end = nxt;
    await sleep(100);
  }
  const byDate = new Map();
  for (const ch of chunks) for (const r of (ch.data || [])) byDate.set(r.date, r);
  const rows = [...byDate.keys()].sort().map(k => byDate.get(k));
  return { index: name, rows };
}
