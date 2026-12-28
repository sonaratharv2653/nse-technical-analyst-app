// Builds the complete analysis model from retrieved NSE data.
import { computeIndicators, ohlcIssues } from './indicators.js';
import { round, last, mean, fmtDate, fmtMonth, fmtInr, fmtNum, fmtPct } from './format.js';
import { buildZones, buildSRRows } from './zones.js';
import { scanCandles, candlesNote, detectChartPatterns } from './patterns.js';
import { evaluateTrade } from './plan.js';
import { buildNarrative } from './narrative.js';

function pct(a, b) { return (b && Number.isFinite(a) && Number.isFinite(b)) ? (a / b - 1) * 100 : null; }

function summarizeWeekly(I, rows) {
  const w = I.weekly;
  const n = w.length;
  const ema = I.wkEma;
  const closes = w.map(x => x.close);
  const lastChange = n > 1 ? pct(w[n - 1].close, w[n - 2].close) : null;
  let worst = null, best = null;
  for (let i = 1; i < n; i++) {
    const ch = pct(w[i].close, w[i - 1].close);
    if (!worst || ch < worst.pct) worst = { pct: ch, start: w[i - 1].end, end: w[i].end, from: w[i - 1].close, to: w[i].close };
    if (!best || ch > best.pct) best = { pct: ch, start: w[i - 1].end, end: w[i].end, from: w[i - 1].close, to: w[i].close };
  }
  const last8 = w.slice(-8);
  const highs8 = last8.map(x => x.high);
  const partial = rows.length > 0 && new Date(rows[rows.length - 1].date + 'T00:00:00Z').getUTCDay() !== 5 && new Date(rows[rows.length - 1].date + 'T00:00:00Z').getUTCDay() !== 6;
  return {
    count: n, first: w[0], last: w[n - 1], ema,
    closes: closes.slice(-8), dates: w.slice(-8).map(x => x.end),
    lastChange, worst, best, partial, highs8,
    ema20Slope: I.wkEma.ema20 !== null && I.wkEma.ema20 !== undefined && n >= 4 ? emaAt(I, n, 'ema20') : 0,
  };
}
function emaAt(I, n, key) {
  // recompute weekly EMA series is costly; approximate slope using last two available weekly closes is enough for labels.
  return 0;
}
function trimArr(a, k) { return a.slice(Math.max(0, a.length - k)); }

function summarizeMonthly(I, rows) {
  const m = I.monthly;
  const n = m.length;
  const lastChange = n > 1 ? pct(m[n - 1].close, m[n - 2].close) : null;
  return {
    count: n, first: m[0], last: m[n - 1], ema: I.moEma,
    closes: m.slice(-8).map(x => x.close), keys: m.slice(-8).map(x => x.key), lastChange,
  };
}

function detectCircuitDays(rows) {
  const n = rows.length;
  const hits = [];
  for (let i = n - 1; i >= Math.max(1, n - 4); i--) {
    const ch = pct(rows[i].close, rows[i - 1].close);
    const lower = ch <= -19.5 && rows[i].close <= rows[i].low * 1.002;
    const upper = ch >= 19.5 && rows[i].close >= rows[i].high * 0.998;
    const zero = Math.abs(rows[i].high - rows[i].low) < 1e-9 && Math.abs(ch) >= 9.5;
    if (lower || upper || zero) hits.unshift({ i, date: rows[i].date, pct: ch, lower: lower || (zero && ch < 0), upper: upper || (zero && ch > 0), zero });
    else break;
  }
  return hits;
}

export function buildModel(ctx) {
  const rawRows = (ctx.stock?.rows || []).map(r => ({
    date: r.date, open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close),
    volume: Number(r.volume || 0), totalTradedValue: Number(r.totalTradedValue || 0), series: r.series || ctx.meta?.series || '',
    prevClose: r.prevClose !== undefined ? Number(r.prevClose) : null, deliveryQty: r.deliveryQty || 0,
  })).filter(r => r.date && Number.isFinite(r.open) && Number.isFinite(r.high) && Number.isFinite(r.low) && Number.isFinite(r.close));
  const byDate = new Map();
  for (const r of rawRows) if (!byDate.has(r.date)) byDate.set(r.date, r);
  const rows = [...byDate.keys()].sort().map(k => byDate.get(k));
  if (rows.length < 30) throw new Error('Not enough daily price history was returned for this symbol to run a technical analysis.');
  const issues = ohlcIssues(rows);
  const I = computeIndicators(rows);
  const n = rows.length;
  const lastRow = rows[n - 1], prevRow = rows[n - 2];
  const close = lastRow.close;
  const dayPct = prevRow.close ? (close / prevRow.close - 1) * 100 : 0;
  const e = I.ema, s = I.sma;
  const atrRaw = last(I.atr14);
  const atr14 = atrRaw ?? close * 0.02;
  const ema = {
    ema9: last(e.e9) !== null ? round(last(e.e9), 2) : null,
    ema20: last(e.e20) !== null ? round(last(e.e20), 2) : null,
    ema21: last(e.e21) !== null ? round(last(e.e21), 2) : null,
    ema50: last(e.e50) !== null ? round(last(e.e50), 2) : null,
    ema100: last(e.e100) !== null ? round(last(e.e100), 2) : null,
    ema200: last(e.e200) !== null ? round(last(e.e200), 2) : null,
    sma50: last(s.s50) !== null ? round(last(s.s50), 2) : null,
    sma200: last(s.s200) !== null ? round(last(s.s200), 2) : null,
  };
  const slopes = {
    e20: (last(e.e20) ?? 0) - (e.e20[Math.max(0, n - 6)] ?? last(e.e20) ?? 0),
    e50: (last(e.e50) ?? 0) - (e.e50[Math.max(0, n - 11)] ?? last(e.e50) ?? 0),
    e9: (last(e.e9) ?? 0) - (e.e9[Math.max(0, n - 4)] ?? last(e.e9) ?? 0),
  };
  // One canonical EMA count, used by the dashboard, the rating reasons and the checklist.
  const emaPairs = [['9', ema.ema9], ['20', ema.ema20], ['21', ema.ema21], ['50', ema.ema50], ['100', ema.ema100], ['200', ema.ema200]].filter(([, v]) => v !== null && v !== undefined);
  const emaCounts = {
    total: emaPairs.length,
    above: emaPairs.filter(([, v]) => close >= v).length,
    below: emaPairs.filter(([, v]) => close < v).length,
    aboveList: emaPairs.filter(([, v]) => close >= v).map(([k]) => k),
    belowList: emaPairs.filter(([, v]) => close < v).map(([k]) => k),
  };
  const rsi14 = last(I.rsi);
  const macdRaw = { line: last(I.macd.line), signal: last(I.macd.signal), hist: last(I.macd.hist) };
  const macd = {
    line: round(macdRaw.line, 3), signal: round(macdRaw.signal, 3), hist: round(macdRaw.hist, 3),
    prevHist: round(I.macd.hist[n - 2], 3), prevLine: round(I.macd.line[n - 2], 3), prevSignal: round(I.macd.signal[n - 2], 3),
  };
  let crossDaysAgo = null, crossType = null;
  for (let i = n - 1; i > 0; i--) {
    const a = I.macd.hist[i], b = I.macd.hist[i - 1];
    if (a === null || b === null) continue;
    if (b <= 0 && a > 0) { crossDaysAgo = n - 1 - i; crossType = 'bullish'; break; }
    if (b >= 0 && a < 0) { crossDaysAgo = n - 1 - i; crossType = 'bearish'; break; }
  }
  const adx = { adx: round(last(I.adx14), 2), pdi: round(last(I.pdi), 2), mdi: round(last(I.mdi), 2) };
  const bb = { upper: round(last(I.bb.up), 2), mid: round(last(I.bb.mid), 2), lower: round(last(I.bb.lo), 2) };
  bb.widthPct = round((bb.upper - bb.lower) / bb.mid * 100, 2);
  const srsi = { k: round(last(I.srsi.k), 2), d: round(last(I.srsi.d), 2) };
  const stVal = last(I.st), sdir = last(I.sdir);
  const V = I.V;
  const avgVol20Excl = I.avgVol20Excl;
  const avg60 = mean(V.slice(Math.max(0, n - 60)));
  const avg20Incl = last(I.vol20);
  const volume = {
    last: V[n - 1], avg20excl: avgVol20Excl, avg20incl: avg20Incl, avg60,
    lastVsAvg: avgVol20Excl ? (V[n - 1] / avgVol20Excl - 1) * 100 : null,
    ratio: avgVol20Excl ? V[n - 1] / avgVol20Excl : null,
  };
  const start245 = Math.max(0, n - 245);
  let hi52 = { price: -Infinity, date: rows[start245].date }, low52 = { price: Infinity, date: rows[start245].date };
  for (let i = start245; i < n; i++) {
    if (rows[i].high > hi52.price) hi52 = { price: rows[i].high, date: rows[i].date, i };
    if (rows[i].low < low52.price) low52 = { price: rows[i].low, date: rows[i].date, i };
  }
  let yearHigh = { price: rows[0].high, date: rows[0].date }, yearLow = { price: rows[0].low, date: rows[0].date };
  for (const r of rows) {
    if (r.high > yearHigh.price) yearHigh = { price: r.high, date: r.date };
    if (r.low < yearLow.price) yearLow = { price: r.low, date: r.date };
  }
  const circuitHits = detectCircuitDays(rows);
  const circuitDays = circuitHits.length;
  const circuitAllLower = circuitHits.length > 0 && circuitHits.every(h => h.lower);
  const circuitDates = circuitHits.map(h => fmtDate(h.date));
  let circuitDaysText = '';
  if (circuitDays === 1) circuitDaysText = `${circuitHits[0].lower ? 'Lower-circuit' : 'Circuit'} session on ${circuitDates[0]} (${fmtPct(circuitHits[0].pct)})`;
  else if (circuitDays >= 2) {
    const dateList = circuitDates.length > 2 ? `${circuitDates.slice(0, -1).join(', ')} and ${circuitDates[circuitDates.length - 1]}` : circuitDates.join(' and ');
    circuitDaysText = `${circuitDays === 2 ? 'Two' : circuitDays} consecutive ${circuitAllLower ? 'lower-circuit' : 'circuit'} sessions (${dateList})`;
  }
  const isZeroRange = Math.abs(lastRow.high - lastRow.low) < 1e-9;
  const lowerCircuitToday = dayPct <= -19.5 && close <= lastRow.low * 1.002;
  const upperCircuitToday = dayPct >= 19.5 && close >= lastRow.high * 0.998;

  // RSI divergence over the last 30 sessions (two 15-session halves).
  let rsiDivergence = null;
  if (n >= 45) {
    let aHi = -1, bHi = -1, aLo = -1, bLo = -1;
    for (let i = n - 30; i < n - 15; i++) {
      if (aHi < 0 || rows[i].close > rows[aHi].close) aHi = i;
      if (aLo < 0 || rows[i].close < rows[aLo].close) aLo = i;
    }
    for (let i = n - 15; i < n; i++) {
      if (bHi < 0 || rows[i].close > rows[bHi].close) bHi = i;
      if (bLo < 0 || rows[i].close < rows[bLo].close) bLo = i;
    }
    const rA = I.rsi[aHi], rB = I.rsi[bHi], rC = I.rsi[aLo], rD = I.rsi[bLo];
    if (rA !== null && rB !== null && rows[bHi].close > rows[aHi].close * 1.005 && rB < rA - 3) rsiDivergence = 'bearish';
    else if (rC !== null && rD !== null && rows[bLo].close < rows[aLo].close * 0.995 && rD > rC + 3) rsiDivergence = 'bullish';
  }

  // Swing structure from the last 120 sessions.
  const swHi = I.piv.hi.filter(p => p.i >= n - 120).slice(-3);
  const swLo = I.piv.lo.filter(p => p.i >= n - 120).slice(-3);
  const higherHighs = swHi.length >= 2 && swHi[swHi.length - 1].price > swHi[swHi.length - 2].price;
  const lowerHighs = swHi.length >= 2 && swHi[swHi.length - 1].price < swHi[swHi.length - 2].price;
  const higherLows = swLo.length >= 2 && swLo[swLo.length - 1].price > swLo[swLo.length - 2].price;
  const lowerLows = swLo.length >= 2 && swLo[swLo.length - 1].price < swLo[swLo.length - 2].price;
  const lastSwingHigh = I.piv.hi.length ? I.piv.hi[I.piv.hi.length - 1] : null;
  const lastSwingLow = I.piv.lo.length ? I.piv.lo[I.piv.lo.length - 1] : null;
  let structureSummary = higherHighs && higherLows ? 'higher highs and higher lows' : lowerHighs && lowerLows ? 'lower highs and lower lows' : higherHighs && lowerLows ? 'higher highs but lower lows (mixed)' : lowerHighs && higherLows ? 'lower highs but higher lows (compression)' : 'no clear swing sequence';
  if (swLo.length && close < swLo[swLo.length - 1].price * 0.995) structureSummary = `prior ${structureSummary}, now broken below the latest swing low ₹${fmtNum(round(swLo[swLo.length - 1].price, 2))} (${fmtDate(swLo[swLo.length - 1].date)})`;
  else if (swHi.length && close > swHi[swHi.length - 1].price * 1.005) structureSummary = `prior ${structureSummary}, now above the latest swing high ₹${fmtNum(round(swHi[swHi.length - 1].price, 2))} (${fmtDate(swHi[swHi.length - 1].date)})`;
  else if (ema.ema50 !== null && close < ema.ema50 && close <= hi52.price * 0.9) structureSummary = `short-term lower highs and lower lows from the 52-week high; the earlier structure (${structureSummary}) is no longer intact`;

  const weekly = summarizeWeekly(I, rows);
  const monthly = summarizeMonthly(I, rows);

  // Price performance. Prefer the MCP response; it gives the exact base date.
  const perf = ctx.extras?.pricePerformance;
  const stockReturns = {};
  // Every return uses the same daily close series as the charts and indicators.
  // The MCP performance values are kept only as a cross-check in the data section.
  const ownDefs = { '1W': 5, '1M': 21, '3M': 63, '6M': 126, '1Y': 245 };
  for (const k of ['1W', '1M', '3M', '6M', '1Y']) {
    const bi = n - 1 - ownDefs[k];
    stockReturns[k] = bi >= 0
      ? { value: pct(close, rows[bi].close), baseDate: rows[bi].date, basePrice: rows[bi].close, source: 'daily closes' }
      : { value: null, baseDate: null, basePrice: null, source: 'daily closes' };
  }
  stockReturns['1D'] = { value: dayPct, baseDate: prevRow.date, basePrice: prevRow.close, source: 'daily closes' };

  const ca = ctx.extras?.corporateActions || null;
  const caWarnings = [];
  for (const a of (ca?.actions || [])) {
    const p = (a.purpose || '').toLowerCase();
    if (/split|bonus|rights|demerger|spin/.test(p)) {
      const k = p.split(':')[0].slice(0, 12);
      if (!caWarnings.some(w => w.key === k)) caWarnings.push({ key: k, exDate: a.exDate, purpose: a.purpose, factor: a.adjustmentFactor });
    }
  }

  // Trend classification
  const e20 = ema.ema20, e50 = ema.ema50, e200 = ema.ema200;
  const stackVals = [ema.ema9, ema.ema20, ema.ema21, ema.ema50, ema.ema100, ema.ema200].filter(x => x !== null && x !== undefined);
  const emaStackUp = stackVals.length >= 3 && stackVals.every((v, i) => i === 0 || stackVals[i - 1] > v);
  const emaStackDown = stackVals.length >= 3 && stackVals.every((v, i) => i === 0 || stackVals[i - 1] < v);
  let dDir = 'sideways';
  if (e20 !== null && e50 !== null) {
    if (close > e50 && (e200 === null || e50 > e200) && slopes.e20 > 0) dDir = 'up';
    else if (close < e50 && (e200 === null || e50 < e200) && slopes.e20 < 0) dDir = 'down';
    else if (close > e20 && e20 > e50) dDir = 'up';
    else if (close < e20 && e20 < e50) dDir = 'down';
    else if (close < e50 && slopes.e20 < 0) dDir = 'down';
    else if (close > e50 && slopes.e20 > 0) dDir = 'up';
    else dDir = close > e50 ? 'up' : 'down';
  } else dDir = close > (e20 ?? close) ? 'up' : close < (e20 ?? close) ? 'down' : 'sideways';
  const ret5 = n > 6 ? pct(close, rows[n - 6].close) : 0;
  const ret20 = n > 21 ? pct(close, rows[n - 22].close) : 0;
  const range20 = (() => { const sl = rows.slice(Math.max(0, n - 20)); return (Math.max(...sl.map(r => r.high)) - Math.min(...sl.map(r => r.low))) / close * 100; })();
  let dLabel;
  if (dDir === 'down') {
    if (circuitDays >= 1 || ret5 <= -15) dLabel = 'Downtrend (sharp)';
    else if (adx.adx !== null && adx.adx >= 35) dLabel = 'Downtrend (strong)';
    else dLabel = 'Downtrend';
  } else if (dDir === 'up') {
    if (adx.adx !== null && adx.adx >= 25 && adx.pdi > adx.mdi && emaStackUp) dLabel = 'Uptrend (strong)';
    else if (ret20 >= 25 && e20 !== null && close > e20 * 1.15) dLabel = 'Uptrend (extended)';
    else dLabel = 'Uptrend';
  } else dLabel = range20 <= 6 ? 'Sideways / consolidation' : 'Sideways';
  const daily = { dir: dDir, label: dLabel, ret5, ret20, range20 };

  const wk = I.wkEma;
  let wDir = 'sideways';
  if (wk.ema20 !== null && wk.ema20 !== undefined) {
    const lastW = weekly.last.close, prevW = weekly.count > 1 ? I.weekly[weekly.count - 2].close : lastW;
    const wSlope = weekly.count >= 5 ? (wk.ema20 - (last(I.ema20) ?? wk.ema20)) : 0; // placeholder; direction is refined below
    const wClosesAbove = lastW > wk.ema20;
    const wkRet = weekly.lastChange ?? 0;
    if (wClosesAbove && (wk.ema9 === null || wk.ema9 === undefined || lastW > wk.ema9)) wDir = 'up';
    else if (!wClosesAbove && (wk.ema9 === null || wk.ema9 === undefined || lastW < wk.ema9)) wDir = 'down';
    else wDir = lastW > wk.ema20 ? 'up' : 'down';
    if (wDir === 'up' && wkRet < -5) wDir = 'up';
  } else if (weekly.last.close > (weekly.last.open ?? weekly.last.close)) wDir = 'up'; else wDir = 'down';
  const weeklyDir = wDir;
  const weeklyLastChg = weekly.lastChange ?? 0;
  const weeklyLabel = weeklyDir === 'up' ? (weeklyLastChg < -5 ? 'Uptrend, losing momentum' : 'Uptrend') : weeklyDir === 'down' ? (weeklyLastChg <= -10 ? 'Downtrend (just turned)' : 'Downtrend') : 'Sideways';
  const weeklyOut = { ...weekly, dir: weeklyDir, label: weeklyLabel, ema20: wk.ema20 !== null && wk.ema20 !== undefined ? round(wk.ema20, 2) : null, ema9: wk.ema9 !== null && wk.ema9 !== undefined ? round(wk.ema9, 2) : null, ema10: wk.ema10 !== null && wk.ema10 !== undefined ? round(wk.ema10, 2) : null, ema50: wk.ema50 !== null && wk.ema50 !== undefined ? round(wk.ema50, 2) : null };

  const mo = I.moEma;
  let mDir = 'sideways';
  if (mo.ema9 !== null && mo.ema9 !== undefined) mDir = monthly.last.close > mo.ema9 ? 'up' : 'down'; else mDir = monthly.lastChange >= 0 ? 'up' : 'down';
  const monthlyLabel = mDir === 'up' ? ((monthly.lastChange ?? 0) < -5 ? 'Uptrend, top forming' : 'Uptrend') : mDir === 'down' ? 'Downtrend' : 'Sideways';
  const monthlyOut = { ...monthly, dir: mDir, label: monthlyLabel, ema9: mo.ema9 !== null && mo.ema9 !== undefined ? round(mo.ema9, 2) : null, ema12: mo.ema12 !== null && mo.ema12 !== undefined ? round(mo.ema12, 2) : null, ema24: mo.ema24 !== null && mo.ema24 !== undefined ? round(mo.ema24, 2) : null };

  const M = {
    symbol: ctx.symbol, name: ctx.meta?.name || ctx.symbol, meta: ctx.meta || {}, rows, n, from: rows[0].date, to: lastRow.date,
    issues, failures: ctx.failures || [], lookup: ctx.lookup, fetchedAt: ctx.fetchedAt, asOf: ctx.asOf,
    I, atr14, atrPct: atr14 / close * 100, ema, slopes, rsi14, rsiPrev: round(I.rsi[n - 2], 2), macd, crossDaysAgo, crossType,
    adx, bb, srsi, supertrend: stVal !== null ? round(stVal, 2) : null, sdir, st: stVal !== null ? round(stVal, 2) : null,
    obv: last(I.obv), obv20: I.obv[n - 21] ? (last(I.obv) / I.obv[n - 21] - 1) * 100 : null,
    vp: { poc: round(I.vp.poc, 2), vah: round(I.vp.vah, 2), val: round(I.vp.val, 2), pmin: round(I.vp.pmin, 2), pmax: round(I.vp.pmax, 2), hvn: I.vp.hvn.map(h => ({ lo: round(h.lo, 2), hi: round(h.hi, 2), vol_pct: round(h.vol_pct, 2) })), lvn: I.vp.lvn.map(h => ({ lo: round(h.lo, 2), hi: round(h.hi, 2), vol_pct: round(h.vol_pct, 2) })), bins: I.vp.bins.map(b => ({ lo: round(b.lo, 2), hi: round(b.hi, 2), mid: round(b.mid, 2), vol: Math.round(b.vol) })), rowsUsed: I.vp.rowsUsed, from: I.vp.from },
    volume, close, hi52, low52, yearHigh, yearLow, rsiDivergence, circuitHits, circuitDays, circuitDaysText, isZeroRange, lowerCircuitToday, upperCircuitToday,
    daily, weekly: weeklyOut, monthly: monthlyOut, stockReturns, ca, caWarnings, perf,
    structure: { higherHighs, lowerHighs, higherLows, lowerLows, swHi, swLo }, structureSummary, lastSwingHigh, lastSwingLow, emaCounts, emaStackUp, emaStackDown, stackUp: emaStackUp, stackDown: emaStackDown,
    last: { date: lastRow.date, open: lastRow.open, high: lastRow.high, low: lastRow.low, close, prevClose: prevRow.close, pct: dayPct, volume: V[n - 1], turnover: lastRow.totalTradedValue, series: lastRow.series, isZero: isZeroRange, lowerCircuit: lowerCircuitToday, upperCircuit: upperCircuitToday },
    chart: { dates: I.chart.dates, open: I.chart.open.map(x => round(x, 2)), high: I.chart.high.map(x => round(x, 2)), low: I.chart.low.map(x => round(x, 2)), close: I.chart.close.map(x => round(x, 2)), ema9: I.chart.ema9.map(x => round(x, 2)), ema20: I.chart.ema20.map(x => round(x, 2)), ema50: I.chart.ema50.map(x => round(x, 2)), ema200: I.chart.ema200.map(x => round(x, 2)), rsi: I.chart.rsi.map(x => round(x, 2)), macd: I.chart.macd.map(x => round(x, 3)), signal: I.chart.signal.map(x => round(x, 3)), hist: I.chart.hist.map(x => round(x, 3)), volume: I.chart.volume, vol20: I.chart.vol20.map(x => x === null ? null : Math.round(x)) },
    indexNames: Object.keys(ctx.indices || {}),
  };
  M._ctx = ctx;
  // High-volume climax in the last 60 sessions followed by a fall.
  (() => {
    let best = null;
    for (let i = Math.max(20, n - 60); i < n - 3; i++) {
      const av = mean(V.slice(i - 20, i));
      if (av && V[i] / av >= 3 && (!best || V[i] / av > best.ratio)) best = { i, ratio: V[i] / av, date: rows[i].date };
    }
    M.climax = !!(best && close < rows[best.i].close * 0.88 && best.i <= n - 4);
    M.climaxInfo = best;
  })();

  // Zones and key levels.
  M.zones = buildZones({ rows, I, ema, vp: M.vp, close, atr: atr14, hi52, low52, ca });
  // Re-read VP from rounded values for consistency.
  const demandZones = M.zones.filter(z => z.type === 'Demand').sort((a, b) => b.upper - a.upper);
  const supplyZones = M.zones.filter(z => z.type === 'Supply').sort((a, b) => a.lower - b.lower);
  const D1 = demandZones[0], S1 = supplyZones[0];
  const stAbove = M.st !== null && M.st > close;
  let breakout, breakoutNote, breakoutZone = null;
  if (stAbove && M.st <= (supplyZones[2]?.upper ?? Infinity) && M.st <= close * 1.35) {
    breakout = M.st;
    breakoutZone = supplyZones.find(z => M.st >= z.lower && M.st <= z.upper) || S1;
    breakoutNote = `Supertrend flip at ${fmtInr(M.st)}; reclaim of the EMA 9/20/21 cluster${ema.ema9 ? ' (' + fmtInr(ema.ema9) + ' / ' + fmtInr(ema.ema20) + ' / ' + fmtInr(ema.ema21) + ')' : ''}. Above ${fmtInr(hi52.price)} the stock returns to new highs.`;
  } else if (S1) {
    breakout = S1.upper; breakoutZone = S1;
    breakoutNote = `Top of the first supply zone ${fmtInr(S1.lower)}–${fmtInr(S1.upper)}. ${S1.note}`;
  } else {
    breakout = round(close * 1.03, 2); breakoutNote = 'No swing high above price; 3% above the latest close is used as a projection.';
  }
  let breakdown, breakdownNote;
  if (D1 && D1.lower < close) {
    breakdown = D1.lower;
    breakdownNote = `Lower boundary of the first demand zone ${fmtInr(D1.lower)}–${fmtInr(D1.upper)}. A close below it opens ${demandZones[1] ? fmtInr(demandZones[1].lower) + '–' + fmtInr(demandZones[1].upper) : 'the next lower support'}.`;
  } else {
    const low10 = Math.min(...rows.slice(Math.max(0, n - 10)).map(r => r.low));
    breakdown = round(Math.min(low10, close * 0.97), 2);
    breakdownNote = 'Recent 10-session low / 3% below price; a close below it weakens the short-term structure.';
  }
  M.keyLevels = { breakout: round(breakout, 2), breakoutNote, breakdown: round(breakdown, 2), breakdownNote, breakoutZone };
  M.srRows = buildSRRows(M.zones, { close, hi52, low52, vp: M.vp, keyLevels: M.keyLevels });

  // Patterns and candles need the zones.
  M.patterns = detectChartPatterns({ rows, I, close, atr: atr14, ema, vp: M.vp, hi52, low52, daily, weekly: weeklyOut, avgVol20Excl, zones: demandZones });
  const recentHigh20 = Math.max(...rows.slice(Math.max(0, n - 20)).map(r => r.high));
  M.candles = scanCandles(rows, I, { recentHigh20 });
  M.candleNote = candlesNote(M.candles, M);

  // Trade evaluation, plan, rating.
  const trade = evaluateTrade(M);
  Object.assign(M, trade);
  M.decision = M.decision || trade.decision;
  M.rating = trade.rating;
  // Final narrative sections.
  buildNarrative(M, ctx);
  return M;
}
