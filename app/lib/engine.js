// Data retrieval and orchestration for the NSE technical analyst app.
import { init, callTool, fetchStockHistory, fetchIndexHistory, sleep } from './mcp.js';

export function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function minusYears(iso, years) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

export async function verifySymbol(symbol, query) {
  const res = await callTool('search_symbols', { query: query || symbol });
  const results = Array.isArray(res?.results) ? res.results : [];
  let hit = results.find(r => String(r.symbol).toUpperCase() === symbol);
  if (!hit && results.length === 1) hit = results[0];
  if (!hit) {
    const err = new Error(`NSE symbol ${symbol} was not found in the live symbol search.`);
    err.code = 'SYMBOL_NOT_FOUND';
    err.candidates = results;
    throw err;
  }
  return hit;
}

/**
 * Fetch every dataset used by the report. Core stock history failure throws;
 * all other failures are returned in `failures` and disclosed in the report.
 */
export async function gatherData(symbol, meta, onProgress = () => {}) {
  const step = (name, detail) => onProgress({ name, detail });
  step('connect', 'Connecting to the NSE Bhavcopy MCP');
  await init();

  const failures = [];
  const fail = (tool, args, e) => {
    failures.push({ tool, args, error: String(e?.message || e).slice(0, 240) });
  };
  const safe = async (tool, args, label) => {
    try { return await callTool(tool, args); }
    catch (e) { fail(tool, args, e); return null; }
  };

  step('verify', `Verifying NSE ticker ${symbol}`);
  let lookup = null;
  try { lookup = await verifySymbol(symbol, meta?.query || symbol); }
  catch (e) {
    if (e.code === 'SYMBOL_NOT_FOUND') throw e;
    fail('search_symbols', { query: symbol }, e);
  }

  const asOf = lookup?.last_date || todayIso();

  const indexNames = [];
  for (const nm of ['Nifty 50', 'Nifty 500', meta?.sector, meta?.size]) {
    if (nm && !indexNames.includes(nm)) indexNames.push(nm);
  }

  step('history', 'Fetching 24 months of daily OHLCV from NSE Bhavcopy');
  const stockPromise = fetchStockHistory(symbol, (chunk, count) => {
    step('history', `Fetching daily OHLCV · chunk ${chunk} (${count} rows)`);
  });

  // All independent requests run in parallel.
  const indexHistPromises = {};
  for (const nm of indexNames) {
    indexHistPromises[nm] = fetchIndexHistory(nm, 24).catch(e => { fail('get_index_history', { indexName: nm }, e); return { index: nm, rows: [] }; });
  }

  const extrasPromises = {
    fiftyTwo: callTool('get_52_week_high_low', { symbol }).catch(e => { fail('get_52_week_high_low', { symbol }, e); return null; }),
    bulkQuote: callTool('get_bulk_quote', { symbols: [symbol] }).catch(e => { fail('get_bulk_quote', { symbol }, e); return null; }),
    volumeAnalysis: callTool('get_volume_analysis', { symbol, days: 60 }).catch(e => { fail('get_volume_analysis', { symbol, days: 60 }, e); return null; }),
    pricePerformance: callTool('get_price_performance', { symbol }).catch(e => { fail('get_price_performance', { symbol }, e); return null; }),
    vsNifty50: callTool('get_stock_vs_index', { symbol, indexName: 'Nifty 50', months: 12, date: 'today' }).catch(e => { fail('get_stock_vs_index', { symbol, indexName: 'Nifty 50' }, e); return null; }),
    vsNifty500: callTool('get_stock_vs_index', { symbol, indexName: 'Nifty 500', months: 12, date: 'today' }).catch(e => { fail('get_stock_vs_index', { symbol, indexName: 'Nifty 500' }, e); return null; }),
    vsSector: meta?.sector
      ? callTool('get_stock_vs_index', { symbol, indexName: meta.sector, months: 12, date: 'today' }).catch(e => { fail('get_stock_vs_index', { symbol, indexName: meta.sector }, e); return null; })
      : Promise.resolve(null),
    marketMood: callTool('get_market_mood', { date: 'today' }).catch(e => { fail('get_market_mood', { date: 'today' }, e); return null; }),
    marketBreadth: callTool('get_market_breadth', { date: 'today' }).catch(e => { fail('get_market_breadth', { date: 'today' }, e); return null; }),
    indexSnapshot: callTool('get_index_snapshot', { date: 'today', filter: '' }).catch(e => { fail('get_index_snapshot', { date: 'today', filter: '' }, e); return null; }),
    volatility: callTool('get_volatility', { symbol, days: 60 }).catch(e => { fail('get_volatility', { symbol, days: 60 }, e); return null; }),
    topLosers: callTool('get_top_movers', { date: 'today', n: 10, direction: 'loss' }).catch(e => { fail('get_top_movers', { date: 'today', n: 10, direction: 'loss' }, e); return null; }),
    corporateActions: callTool('get_corporate_actions', { symbol, fromDate: minusYears(asOf, 5), toDate: asOf }).catch(e => { fail('get_corporate_actions', { symbol }, e); return null; }),
  };

  const indexPerfPromises = {};
  for (const nm of indexNames) {
    indexPerfPromises[nm] = callTool('get_index_performance', { indexName: nm, date: 'today' }).catch(e => { fail('get_index_performance', { indexName: nm }, e); return null; });
  }

  step('extras', 'Fetching corporate actions, indices and market context');
  const stock = await stockPromise;
  // Await each entry's promise explicitly: Promise.all does not unwrap promises
  // nested inside [key, promise] pairs.
  const settle = async (obj) => Object.fromEntries(await Promise.all(Object.entries(obj).map(async ([k, p]) => [k, await p])));
  const [extras, indexHistory, indexPerf] = await Promise.all([
    settle(extrasPromises), settle(indexHistPromises), settle(indexPerfPromises),
  ]);

  return {
    symbol,
    meta: { ...(meta || {}), symbol },
    lookup,
    asOf,
    stock,
    indices: indexHistory,
    extras,
    indexPerf,
    failures,
    fetchedAt: new Date().toISOString(),
  };
}

export { callTool, sleep };
