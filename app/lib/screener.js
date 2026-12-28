// Browser-side screener scan for the starter sample and custom watchlists.
// Full-universe scans run on the server (server/engine.js); both paths share
// the scoring code in ./scoring.js.
import { callTool, fetchStockHistory, fetchIndexHistory } from './mcp.js';
import { buildModel } from './analysis.js';
import { round, mean } from './format.js';
import {
  BENCHMARK_INDEX, MIN_HISTORY, FULL_52W_SESSIONS, SCORE_WEIGHTS, STRENGTH_LABELS,
  TREND_ALIGNMENT_LABELS, DECISION_CATEGORIES, HISTORY_MONTHS,
  computeRelativeStrength, cleanMeta, buildBenchmarkLookup, summariseIndex,
  normaliseBreadth, normaliseMood, buildRow, rankRows,
} from './scoring.js';

export {
  BENCHMARK_INDEX, MIN_HISTORY, FULL_52W_SESSIONS, SCORE_WEIGHTS, STRENGTH_LABELS,
  TREND_ALIGNMENT_LABELS, DECISION_CATEGORIES, computeRelativeStrength, summariseIndex,
};

export const MAX_UNIVERSE = 30;

// Deliberately named a sample, not an index. The connected MCP has no index
// constituent endpoint, so this list must not be presented as NIFTY 50.
export const STARTER_SYMBOLS = Object.freeze([
  'RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'SBIN', 'BHARTIARTL', 'ITC',
  'LT', 'AXISBANK', 'MARUTI', 'SUNPHARMA', 'TATASTEEL', 'HINDALCO', 'BAJFINANCE',
  'HCLTECH', 'NTPC', 'COALINDIA', 'TITAN', 'CIPLA',
]);

/**
 * Run a full scan for the given symbols in the browser.
 * - 12 months of daily OHLCV per stock (4 MCP calls).
 * - One 24-month Nifty 500 benchmark (2 MCP calls), market breadth and VIX.
 * - Rows with insufficient or stale history are excluded, never scored with zeros.
 * - A symbol-level failure is reported; the scan result marks itself failed/partial.
 */
export async function runScreen(symbols, opts = {}) {
  const list = [...new Set((symbols || []).map(s => String(s).trim().toUpperCase()).filter(Boolean))];
  if (!list.length) throw new Error('Enter at least one NSE symbol.');
  if (list.length > MAX_UNIVERSE) throw new Error(`A scan is limited to ${MAX_UNIVERSE} symbols. Remove some symbols and try again.`);
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const metaFor = typeof opts.metaFor === 'function' ? opts.metaFor : () => null;
  const startedAt = new Date().toISOString();

  onProgress({ stage: 'benchmark', detail: 'Fetching Nifty 500 benchmark, market breadth and India VIX' });
  const [benchRes, breadthRes, moodRes] = await Promise.allSettled([
    fetchIndexHistory(BENCHMARK_INDEX, 24),
    callTool('get_market_breadth', { date: 'today' }, { retries: 1 }),
    callTool('get_market_mood', { date: 'today' }, { retries: 1 }),
  ]);

  if (benchRes.status === 'rejected') {
    throw new Error(`Could not load the Nifty 500 benchmark: ${String(benchRes.reason?.message || benchRes.reason || 'unknown error')}. Relative strength needs this history. Previous results are unchanged.`);
  }
  const benchRows = benchRes.value?.rows || [];
  const lookup = buildBenchmarkLookup(benchRows);
  if (lookup.rows < 30) {
    throw new Error('The Nifty 500 benchmark history is too short. Previous results are unchanged.');
  }
  const benchmark = {
    name: BENCHMARK_INDEX, from: lookup.from, to: lookup.to, sessions: lookup.rows,
    summary: summariseIndex(benchRows, BENCHMARK_INDEX),
  };
  const breadth = breadthRes.status === 'fulfilled' ? normaliseBreadth(breadthRes.value, lookup.to) : null;
  const mood = moodRes.status === 'fulfilled' ? normaliseMood(moodRes.value) : null;

  const models = new Map();
  const rows = [];
  const excluded = [];
  const failures = [];
  const total = list.length;

  for (let i = 0; i < total; i++) {
    const symbol = list[i];
    let meta = cleanMeta(symbol, metaFor(symbol));
    onProgress({ stage: 'stock', done: i, total, index: i, symbol, detail: `Fetching 12 months of daily OHLCV for ${symbol}` });
    try {
      // Unknown symbols are resolved through the live NSE symbol search.
      if (!metaFor(symbol)) {
        const res = await callTool('search_symbols', { query: symbol }, { retries: 1 });
        const results = Array.isArray(res?.results) ? res.results : Array.isArray(res?.data) ? res.data : [];
        const hit = results.find(r => String(r.symbol || '').toUpperCase() === symbol);
        if (!hit) {
          excluded.push({ symbol, name: '', reason: 'Symbol was not found in the live NSE symbol search.' });
          onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: not found` });
          continue;
        }
        meta = cleanMeta(symbol, {
          name: hit.company_name || hit.name || hit.company || symbol,
          series: hit.series || '',
          query: symbol,
        });
      }

      const stock = await fetchStockHistory(symbol, null, HISTORY_MONTHS);
      const stockRows = stock.rows || [];
      if (!stockRows.length) {
        excluded.push({ symbol, name: meta.name, reason: 'No daily OHLCV history was returned.' });
        onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: no history` });
        continue;
      }
      const lastDate = stockRows[stockRows.length - 1].date;
      if (stockRows.length < MIN_HISTORY) {
        excluded.push({ symbol, name: meta.name, reason: `Insufficient history: ${stockRows.length} sessions; at least ${MIN_HISTORY} are needed for EMA 200.` });
        onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: insufficient history` });
        continue;
      }
      if (lastDate !== lookup.to) {
        excluded.push({ symbol, name: meta.name, reason: `Stale data: last trade date ${lastDate}; the latest market session is ${lookup.to}.` });
        onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: stale data` });
        continue;
      }

      const ctx = {
        symbol, meta, lookup: null, asOf: lookup.to, fetchedAt: new Date().toISOString(),
        stock: { rows: stockRows },
        indices: { [BENCHMARK_INDEX]: { index: BENCHMARK_INDEX, rows: benchRows } },
        indexPerf: {},
        extras: {},
        failures: [],
      };
      let M;
      try {
        M = buildModel(ctx);
      } catch (e) {
        failures.push({ symbol, name: meta.name, error: String(e?.message || e).slice(0, 240) });
        onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: calculation failed` });
        continue;
      }
      const rs = computeRelativeStrength(M, lookup);
      const row = buildRow(M, meta, rs);
      if (!row) {
        excluded.push({ symbol, name: meta.name, reason: 'Technical strength could not be scored from the returned data.' });
        onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: not scored` });
        continue;
      }
      rows.push(row);
      models.set(symbol, M);
      onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: ${row.score.toFixed(2)}/10 · ${row.decision}` });
    } catch (e) {
      failures.push({ symbol, name: meta?.name || symbol, error: String(e?.message || e).slice(0, 240) });
      onProgress({ stage: 'stock-done', done: i + 1, total, index: i, symbol, detail: `${symbol}: failed` });
    }
  }

  rankRows(rows);

  onProgress({ stage: 'done', done: total, total, detail: 'Ranking is ready' });
  return {
    startedAt, completedAt: new Date().toISOString(),
    dataDate: lookup.to,
    symbolsRequested: total,
    symbolsRanked: rows.length,
    symbolsExcluded: excluded.length,
    symbolsFailed: failures.length,
    rows, excluded, failures, models,
    benchmark,
    market: { breadth, mood },
  };
}

/** Aggregate scanned rows into a sector table. */
export function buildSectorRows(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const key = r.sector || 'Unclassified';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  const out = [];
  for (const [sector, list] of map) {
    const scores = list.map(r => r.score).filter(Number.isFinite);
    const rsAvg = list.map(r => r.rsAvgPp).filter(Number.isFinite);
    const dayPct = list.map(r => r.dayPct).filter(Number.isFinite);
    out.push({
      sector, count: list.length,
      avgScore: scores.length ? round(mean(scores), 2) : null,
      strongCount: list.filter(r => r.score >= 7.5).length,
      avgRsPp: rsAvg.length ? round(mean(rsAvg), 2) : null,
      avgDayPct: dayPct.length ? round(mean(dayPct), 2) : null,
      bullishCount: list.filter(r => r.dailyDir === 'up' && r.weeklyDir === 'up').length,
      dailyUpCount: list.filter(r => r.dailyDir === 'up').length,
      topStocks: [...list].sort((a, b) => a.rank - b.rank).slice(0, 3).map(r => r.symbol),
    });
  }
  return out.sort((a, b) => ((b.avgScore ?? -1) - (a.avgScore ?? -1)) || (b.count - a.count) || a.sector.localeCompare(b.sector));
}
