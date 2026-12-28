// Market context, index performance and relative strength.
import { fmtNum, fmtPct, fmtDate, fmtInt, round, signed } from './format.js';

const PERIODS = ['1D', '1W', '1M', '3M', '6M', '1Y'];
const PERIOD_DAYS = { '1W': 5, '1M': 22, '3M': 66, '6M': 126, '1Y': 245 };

function indexSummary(B, ctx, name, role) {
  if (!name) return null;
  const hist = (ctx.indices?.[name]?.rows || []).map(r => ({ date: r.date, close: Number(r.close), pctChange: r.pctChange }));
  const perf = ctx.indexPerf?.[name];
  const last = hist.length ? hist[hist.length - 1] : null;
  const close = perf && Number.isFinite(Number(perf.close)) ? Number(perf.close) : (last ? last.close : null);
  const returns = {};
  for (const p of PERIODS) {
    let v = perf?.returns?.[p]?.return_pct;
    if (v === undefined || v === null) {
      if (p === '1D') {
        if (last && hist.length >= 2) v = (last.close / hist[hist.length - 2].close - 1) * 100;
        else if (last && Number.isFinite(Number(last.pctChange))) v = Number(last.pctChange);
      } else {
        const d = PERIOD_DAYS[p];
        if (hist.length > d) v = (hist[hist.length - 1].close / hist[hist.length - 1 - d].close - 1) * 100;
      }
    }
    returns[p] = v !== undefined && v !== null && Number.isFinite(Number(v)) ? round(Number(v), 2) : null;
  }
  return {
    name: perf?.index || name, requestedName: name, role, close: close !== null ? round(close, 2) : null, returns,
    rows: hist.length, from: hist[0]?.date || null, to: last?.date || null,
    source: 'NSE Bhavcopy MCP get_index_performance / get_index_history',
  };
}

export function buildContext(M, ctx) {
  const m = ctx.meta || {};
  const nifty50 = indexSummary(M, ctx, 'Nifty 50', 'benchmark');
  const nifty500 = indexSummary(M, ctx, 'Nifty 500', 'broad market');
  const sectorRole = m.sector ? (m.sectorSource === 'constituent' ? 'sector index' : m.sectorSource === 'industry' ? 'sector proxy — industry' : 'sector proxy — name keyword') : null;
  const sector = indexSummary(M, ctx, m.sector, sectorRole);
  const sizeRaw = indexSummary(M, ctx, m.size, 'size proxy');
  // Avoid a duplicate row/sentence when the size proxy is the same index as a benchmark.
  const size = sizeRaw && ![nifty50, nifty500, sector].some(ix => ix && ix.name === sizeRaw.name) ? sizeRaw : null;

  const stockReturns = {};
  for (const p of PERIODS) stockReturns[p] = M.stockReturns[p]?.value !== null && M.stockReturns[p]?.value !== undefined ? round(M.stockReturns[p].value, 2) : null;
  const stockDay = M.last.pct;

  const indexRows = [{ label: M.symbol, role: 'stock', close: round(M.close, 2), returns: stockReturns, isStock: true, muted: false }];
  for (const ix of [nifty50, nifty500, sector, size]) {
    if (!ix) continue;
    const suffix = ix.role ? ` (${ix.role})` : '';
    indexRows.push({ label: ix.name + suffix, role: ix.role, close: ix.close, returns: ix.returns, isStock: false, muted: false });
  }

  // Relative strength bullets.
  const rs = ctx.extras || {};
  const symbol = M.symbol;
  const rsBullets = [];
  const fmtVs = (res, label) => {
    if (!res) return `<strong>Vs ${label} (1 year):</strong> comparison not available (the MCP call failed or returned no data).`;
    if (res.error) return `<strong>Vs ${label} (1 year):</strong> comparison not available — ${res.error}.`;
    const parts = [`${symbol} ${fmtPct(res.stock?.return_pct)} vs ${label} ${fmtPct(res.index?.return_pct)} → ${res.outperformance_pct_points >= 0 ? 'outperformance' : 'underperformance'} <strong>${signed(res.outperformance_pct_points, 2)} percentage points</strong>`, `beta ${res.beta !== null && res.beta !== undefined ? Number(res.beta).toFixed(3) : '—'}`, `correlation ${res.correlation !== null && res.correlation !== undefined ? Number(res.correlation).toFixed(3) : '—'}`];
    let extra = '';
    const warns = [...(res.warnings || [])];
    if (res.other_corporate_actions?.length) {
      const txt = res.other_corporate_actions.map(a => `${a.purpose} (ex ${fmtDate(a.ex_date)})`).join('; ');
      extra = ` <em>Warning:</em> ${txt} falls in the 12-month window and is not adjusted in the price return.`;
    } else if (warns.length) extra = ` <em>Warning:</em> ${warns.join(' ')}`;
    return `<strong>Vs ${label} (1 year):</strong> ${parts.join('; ')}.${extra}`;
  };
  rsBullets.push(fmtVs(rs.vsNifty50, 'Nifty 50'));
  rsBullets.push(fmtVs(rs.vsNifty500, 'Nifty 500'));
  if (m.sector) rsBullets.push(fmtVs(rs.vsSector, sector?.name || m.sector));

  // Short/medium-term relative strength using the context table.
  if (nifty50) {
    const v1m = stockReturns['1M'], s1m = sector?.returns?.['1M'], n1m = nifty50.returns['1M'];
    const v1w = stockReturns['1W'], n1w = nifty50.returns['1W'];
    const diff = (a, b) => (a !== null && b !== null) ? `${fmtPct(a - b, 2)} (${a - b >= 0 ? 'outperformance' : 'underperformance'})` : '—';
    let text = `<strong>Short and medium term:</strong> over 1 month the stock is ${fmtPct(v1m)} versus Nifty 50 ${fmtPct(n1m)}${sector ? ` and ${sector.name} ${fmtPct(s1m)}` : ''} — ${diff(v1m, n1m)} versus Nifty 50${sector ? `, ${diff(v1m, s1m)} versus the sector` : ''}. Over 1 week it is ${fmtPct(v1w)} versus Nifty 50 ${fmtPct(n1w)} — ${diff(v1w, n1w)}.`;
    rsBullets.push(text);
  }
  let stockSpecificNote = '';
  const nDay = nifty50?.returns?.['1D'];
  const sDay = sector?.returns?.['1D'];
  if (nDay !== null && nDay !== undefined) {
    if (stockDay <= -5 && nDay > -2 && (sDay === null || sDay === undefined || sDay > -3)) stockSpecificNote = 'The fall is stock-specific, not a market or sector move.';
    else if (stockDay >= 5 && nDay < 2 && (sDay === null || sDay === undefined || sDay < 3)) stockSpecificNote = 'The rise is stock-specific, not a market or sector move.';
    else if (Math.abs(stockDay - nDay) <= 2) stockSpecificNote = 'The daily move is in line with the broader market.';
    else stockSpecificNote = `The stock moved ${signed(stockDay - nDay, 2)} percentage points versus Nifty 50 on the day.`;
  } else stockSpecificNote = 'Index data for the day is not available, so the move cannot be split into market and stock-specific parts.';
  rsBullets.push(`<strong>On the day (${fmtDate(M.to)}):</strong> Nifty 50 ${fmtPct(nDay)}, Nifty 500 ${fmtPct(nifty500?.returns?.['1D'])}${sector ? `, ${sector.name} ${fmtPct(sDay)}` : ''}${size ? `, ${size.name} ${fmtPct(size.returns?.['1D'])}` : ''}, while ${symbol} moved ${fmtPct(stockDay)}. ${stockSpecificNote}`);

  // Broader market.
  const mood = rs.marketMood;
  const breadth = rs.marketBreadth;
  const marketBullets = [];
  let marketRead = '';
  if (mood?.india_vix) {
    const v = mood.india_vix;
    const tone = v.level >= 20 ? 'High volatility raises gap risk and demands smaller position sizes.' : v.level >= 15 ? 'Moderate volatility.' : 'Low and falling volatility is calm for equities in general, but it does not remove stock-specific risk.';
    marketBullets.push(`<strong>India VIX ${Number(v.level).toFixed(2)}</strong> (${fmtPct(v.change_1d_pct)} on the day; ${fmtPct(v.vs_1w_ago?.change_pct)} vs 1 week ago; ${fmtPct(v.vs_1m_ago?.change_pct)} vs 1 month ago; percentile ${v.range?.percentile ?? '—'} over 1 year; ${v.vs_1w_ago?.direction || 'flat'}). ${tone}`);
  } else marketBullets.push('<strong>India VIX:</strong> not available from the MCP response.');
  if (breadth) {
    const ib = mood?.index_breadth, sb = mood?.stock_breadth;
    marketBullets.push(`<strong>Breadth:</strong> ${fmtInt(breadth.advances)} advances vs ${fmtInt(breadth.declines)} declines (A/D ${Number(breadth.ad_ratio).toFixed(2)}${mood?.date ? ', ' + (ib?.reading || 'mixed') : ''})${ib ? `; ${ib.up} of ${ib.equity_indices} equity indices advanced (${Number(ib.up_pct).toFixed(1)}%, ${ib.reading})` : ''}${sb ? `; ${Number(sb.up_pct).toFixed(1)}% of ${fmtInt(sb.stocks)} mainboard stocks advanced (${sb.reading})` : ''}.`);
  } else marketBullets.push('<strong>Breadth:</strong> not available from the MCP response.');
  if (mood?.benchmarks) {
    const b = mood.benchmarks;
    const list = [];
    for (const k of ['Nifty 50', 'Nifty 500', 'NIFTY Midcap 100', 'NIFTY Smallcap 100', 'Nifty Next 50']) {
      if (b[k]) list.push(`${k} ${fmtPct(b[k].change_pct)} at ${fmtNum(b[k].close)}`);
    }
    if (list.length) marketBullets.push(`<strong>Benchmarks:</strong> ${list.join('; ')}.`);
  }
  if (mood) {
    const ib = mood.index_breadth, sb = mood.stock_breadth;
    marketRead = `Broader market breadth shows a ${ib?.reading || 'mixed'} and ${sector ? 'the sector' : 'the market'} is ${sDay === null || sDay === undefined ? 'not clearly directional' : sDay > 0.5 ? 'up' : sDay < -0.5 ? 'down' : 'flat'} on the day. ${stockSpecificNote} Market strength does not fix a stock-specific fall, and a weak market is not always the cause of a stock move.`;
  } else marketRead = 'Broader market data is not available, so market conditions could not be assessed.';

  // Context source note.
  const baseDates = ['1W', '1M', '3M', '6M', '1Y'].map(p => M.stockReturns[p]?.baseDate ? `${p} ${fmtDate(M.stockReturns[p].baseDate, false)}` : null).filter(Boolean).join(' / ');
  const perfSource = M.stockReturns['1Y']?.source === 'MCP' ? ` Stock returns from get_price_performance${baseDates ? ` (base dates ${baseDates})` : ''}.` : ' Stock returns calculated from the daily closes.';
  const caWarn = M.caWarnings.length ? ` The stock's returns are price-only and are not adjusted for ${M.caWarnings.map(w => w.purpose + ' (ex ' + fmtDate(w.exDate) + ')').join('; ')}.` : ' Returns are price-only and exclude dividends.';
  const contextSource = `Source: NSE Bhavcopy MCP get_index_performance, get_index_history, get_stock_vs_index, get_market_mood and get_market_breadth.${perfSource}${caWarn}`;

  // Top movers note.
  let moversNote = '';
  const tl = rs.topLosers;
  if (tl?.stocks) {
    const hit = tl.stocks.find(s => String(s.symbol).toUpperCase() === symbol);
    if (hit) moversNote = `${symbol} was among the top losers of the day (${fmtPct(hit.pct_change)}) on ${fmtDate(tl.date)}.`;
  }

  return { stockDay, nifty50, nifty500, sector, size, indexRows, rsBullets, marketBullets, marketRead, stockSpecificNote, contextSource, moversNote, asOf: M.to };
}
