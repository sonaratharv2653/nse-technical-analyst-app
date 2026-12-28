// Setup evaluation, decision engine, trade plan and technical rating.
import { fmtInr, fmtPct, fmtVolShort, fmtDate, fmtAbsPct, round, clamp, mean, last } from './format.js';

function rrOf(entry, stop, target) {
  if (!(entry > stop) || !(target > entry)) return null;
  return (target - entry) / (entry - stop);
}

function targetList(entry, M) {
  const m = M;
  const out = [];
  const supplies = m.zones.filter(z => z.type === 'Supply').sort((a, b) => a.upper - b.upper);
  for (const z of supplies) {
    const p = round(z.upper, 2);
    if (p > entry * 1.012 && !out.some(t => Math.abs(t - p) / p < 0.012)) out.push(p);
    if (out.length >= 4) break;
  }
  for (const k of [1.5, 2.5, 4, 6, 8]) {
    if (out.length >= 4) break;
    const p = round(entry + k * m.atr14, 2);
    if (!out.some(t => Math.abs(t - p) / p < 0.015)) out.push(p);
  }
  out.sort((a, b) => a - b);
  const risk = entry - (m._candidateStop ?? 0);
  return out.slice(0, 3);
}

function makeTargets(entry, stop) {
  return (targets) => targets.map(p => ({
    price: p,
    upsidePct: (p / entry - 1) * 100,
    rr: rrOf(entry, stop, p) ?? 0,
  }));
}

function detectRecentBreakout(rows) {
  const n = rows.length;
  let lastBreak = null, lastBreakdown = null;
  if (n < 25) return { lastBreak, lastBreakdown, failed: false };
  for (let i = Math.max(20, n - 12); i < n; i++) {
    let ph = -Infinity, pl = Infinity, vsum = 0;
    for (let j = i - 20; j < i; j++) { ph = Math.max(ph, rows[j].high); pl = Math.min(pl, rows[j].low); vsum += rows[j].volume; }
    const avg = vsum / 20;
    if (rows[i].close > ph * 1.001 && rows[i].volume >= avg * 1.2) lastBreak = { i, date: rows[i].date, level: ph, close: rows[i].close, volRatio: rows[i].volume / avg };
    if (rows[i].close < pl * 0.999 && rows[i].volume >= avg * 1.2) lastBreakdown = { i, date: rows[i].date, level: pl, close: rows[i].close, volRatio: rows[i].volume / avg };
  }
  const failed = !!(lastBreak && rows.slice(lastBreak.i + 1).some(r => r.close < lastBreak.level * 0.995));
  return { lastBreak, lastBreakdown, failed };
}

export function evaluateTrade(M) {
  const { close, atr14, ema, zones, keyLevels, daily, weekly, monthly, rsi14, macd, adx, srsi, st, sdir, vp, volume, last: lastRow } = M;
  const rows = M.rows;
  const n = rows.length;
  const demand = zones.filter(z => z.type === 'Demand').sort((a, b) => b.upper - a.upper);
  const supply = zones.filter(z => z.type === 'Supply').sort((a, b) => a.lower - b.lower);
  const D1 = demand[0], S1 = supply[0];
  const br = detectRecentBreakout(rows);
  const prior20High = Math.max(...rows.slice(Math.max(0, n - 21), n - 1).map(r => r.high));
  const prior20Low = Math.min(...rows.slice(Math.max(0, n - 21), n - 1).map(r => r.low));
  const rangeRows = rows.slice(Math.max(0, n - 13), n - 1);
  const rangeHigh = Math.max(...rangeRows.map(r => r.high)), rangeLow = Math.min(...rangeRows.map(r => r.low));
  const rangeWidthPct = (rangeHigh - rangeLow) / close * 100;
  const ret20 = n > 21 ? (close / rows[n - 22].close - 1) * 100 : 0;
  const ret5 = n > 6 ? (close / rows[n - 6].close - 1) * 100 : 0;
  const stackVals = [ema.ema9, ema.ema20, ema.ema21, ema.ema50, ema.ema100, ema.ema200].filter(x => x !== null && x !== undefined);
  const stackUp = stackVals.length >= 3 && stackVals.every((v, i) => i === 0 || stackVals[i - 1] > v);
  const stackDown = stackVals.length >= 3 && stackVals.every((v, i) => i === 0 || stackVals[i - 1] < v);
  // Use the single canonical EMA count from the analysis model (same six EMAs as the dashboard).
  const ec = M.emaCounts || { total: 0, above: 0, below: 0, aboveList: [], belowList: [] };
  const aboveCount = ec.above;
  const belowCount = ec.below;
  const emaTotal = ec.total;

  // Quick reward:risk at the current price. Target = next overhead resistance
  // (the upper edge of the first supply zone, or the 52-week high when it is
  // higher); stop = the lower edge of the support zone that must hold.
  const hiTarget = M.hi52.price > close * 1.02 ? M.hi52.price : null;
  const sTarget = S1 && S1.upper > close * 1.005 ? S1.upper : null;
  const bullMode = M.daily.dir === 'up' || stackUp;
  let quickTarget;
  if (bullMode) quickTarget = hiTarget || sTarget || close + 1.5 * atr14;
  else {
    // In a weak trend use the nearest overhead barrier, not a distant 52-week high.
    const barriers = [S1 ? S1.upper : null, ema.ema20, ema.ema50, M.supertrend, M.hi52.price].filter(v => v !== null && v !== undefined && v > close * 1.005);
    quickTarget = barriers.length ? Math.min(...barriers) : (sTarget || close + 1.5 * atr14);
  }
  const D2 = demand[1];
  const quickStopZone = bullMode && D2 ? D2 : D1;
  const quickStop = quickStopZone ? Math.max(0.01, quickStopZone.lower) : Math.max(0.01, close - 1.5 * atr14);
  if (quickStop >= close) quickTarget = sTarget || close + 1.5 * atr14;
  const quickRR = close > quickStop ? (quickTarget - close) / (close - quickStop) : null;

  // ---------- Candidate trade plans ----------
  const yearlyHi = M.hi52.price;
  function candidatePullback() {
    let z = demand.find(x => x.upper <= close * 0.996);
    let source = 'demand zone';
    if (!z && ema.ema20 && ema.ema50) {
      const lo = Math.min(ema.ema20, ema.ema50), hi = Math.max(ema.ema20, ema.ema50);
      if (hi < close * 0.996) { z = { lower: lo * 0.985, upper: hi * 1.01, id: 'EMA cluster' }; source = 'EMA 20/50 cluster'; }
    }
    if (!z) return null;
    let lo = round(Math.max(0.01, z.lower), 2), hi = round(Math.min(z.upper, close * 0.996), 2);
    if (hi <= lo) { hi = round(lo + Math.max(atr14 * 0.5, close * 0.01), 2); if (hi >= close) return null; }
    const entryRef = round((lo + hi) / 2, 2);
    const stop = round(Math.max(0.01, lo - Math.max(0.35 * atr14, 0.01 * lo)), 2);
    if (stop >= entryRef) return null;
    M._candidateStop = stop;
    const targets = makeTargets(entryRef, stop)(targetList(entryRef, M));
    M._candidateStop = 0;
    const risk = entryRef - stop;
    const valid = targets.length >= 2 && targets[1].rr >= 2 && targets[0].rr >= 1.2;
    return {
      kind: 'pullback', decision: 'WAIT FOR PULLBACK', setupType: 'Pullback / trend continuation',
      entryZone: [lo, hi], entryRef, stop, risk, riskPct: risk / entryRef * 100, targets, valid,
      trigger: `Daily bullish reversal candle inside ₹${lo.toFixed(2)}–${hi.toFixed(2)} (higher close, hammer/engulfing) with volume ≥ 1.5× the 20-day average (about ${fmtVolShort(volume.avg20excl * 1.5)}).`,
      invalidation: `Setup invalidation (before entry): a daily close below ₹${stop.toFixed(2)} means the pullback zone failed; do not enter.`,
      breakoutFail: null, hardStop: stop,
      holding: '4–10 weeks (20–50 sessions)', zoneRef: z.id, source,
    };
  }

  function candidateBreakout() {
    const level = round(keyLevels.breakout, 2);
    if (!(level > close * 1.001)) return null;
    const lo = round(level * 1.002, 2), hi = round(level * 1.03, 2), entryRef = round(level * 1.01, 2);
    const stop = round(Math.max(0.01, level - Math.max(0.9 * atr14, 0.015 * level)), 2);
    if (stop >= entryRef) return null;
    M._candidateStop = stop;
    const targets = makeTargets(entryRef, stop)(targetList(entryRef, M));
    M._candidateStop = 0;
    const risk = entryRef - stop;
    const valid = targets.length >= 2 && targets[1].rr >= 2 && targets[0].rr >= 1.2;
    return {
      kind: 'breakout', decision: 'WAIT FOR BREAKOUT', setupType: 'Breakout / consolidation breakout',
      entryZone: [lo, hi], entryRef, stop, risk, riskPct: risk / entryRef * 100, targets, valid,
      trigger: `Daily close above ₹${level.toFixed(2)} with volume ≥ 1.5× the 20-day average (about ${fmtVolShort(volume.avg20excl * 1.5)}). Enter only after the close confirms the breakout.`,
      invalidation: `Setup invalidation (before entry): a daily close back below ₹${level.toFixed(2)} is a failed breakout and cancels this plan before entry.`,
      breakoutFail: `Breakout failure: daily close back below ₹${level.toFixed(2)} (failed breakout).`,
      hardStop: stop,
      holding: '4–10 weeks (20–50 sessions)', level, zoneRef: 'Supply', source: 'breakout level',
    };
  }

  function candidateRetest() {
    const level = round(br.lastBreak ? br.lastBreak.level : keyLevels.breakout, 2);
    const lo = round(level * 0.985, 2), hi = round(level * 1.03, 2), entryRef = round(level * 1.005, 2);
    const stop = round(Math.max(0.01, lo - Math.max(0.4 * atr14, 0.01 * lo)), 2);
    if (stop >= entryRef) return null;
    M._candidateStop = stop;
    const targets = makeTargets(entryRef, stop)(targetList(entryRef, M));
    M._candidateStop = 0;
    const risk = entryRef - stop;
    const valid = targets.length >= 2 && targets[1].rr >= 2 && targets[0].rr >= 1.2;
    return {
      kind: 'retest', decision: 'BUY ON RETEST', setupType: 'Breakout and retest',
      entryZone: [lo, hi], entryRef, stop, risk, riskPct: risk / entryRef * 100, targets, valid, level,
      trigger: `Price holds above ₹${level.toFixed(2)} and prints a bullish reversal candle in ₹${lo.toFixed(2)}–${hi.toFixed(2)} with volume ≥ 1.3× the 20-day average.`,
      invalidation: `Setup invalidation (before entry): a daily close below ₹${lo.toFixed(2)} (under the retest zone and the breakout level ₹${level.toFixed(2)}) means the retest failed; do not enter.`,
      breakoutFail: `Failed retest: daily close below ₹${lo.toFixed(2)}.`,
      hardStop: stop,
      holding: '3–8 weeks (15–40 sessions)', zoneRef: 'Breakout retest', source: 'retest of breakout',
    };
  }

  function candidateBuyNow() {
    const entryRef = round(close, 2);
    const lo = round(Math.max(0.01, close - 0.25 * atr14), 2), hi = round(close + 0.25 * atr14, 2);
    let stop = round(Math.max(0.01, close - Math.max(1.5 * atr14, close * 0.035)), 2);
    if (br.lastBreak && br.lastBreak.level < close) {
      const bStop = round(br.lastBreak.level - Math.max(0.55 * atr14, 0.012 * br.lastBreak.level), 2);
      if (bStop < close - 0.55 * atr14 && bStop > stop) stop = bStop;
    }
    if (stop >= entryRef) return null;
    M._candidateStop = stop;
    const targets = makeTargets(entryRef, stop)(targetList(entryRef, M));
    M._candidateStop = 0;
    const risk = entryRef - stop;
    const valid = targets.length >= 2 && targets[1].rr >= 2 && targets[0].rr >= 1.2;
    return {
      kind: 'buy-now', decision: 'BUY NOW', setupType: br.lastBreak && !br.failed ? 'Breakout confirmation' : 'Trend continuation',
      entryZone: [lo, hi], entryRef, stop, risk, riskPct: risk / entryRef * 100, targets, valid,
      trigger: `Entry trigger has occurred: price is above the breakout level with confirming volume. Buy near ₹${fmtInr(close)}; do not chase more than 1% above it.`,
      invalidation: `Setup invalidation: a daily close below the protective stop ₹${stop.toFixed(2)} ends the trade.${br.lastBreak ? ` A close back below the breakout level ₹${br.lastBreak.level.toFixed(2)} first is a failed-breakout warning.` : ''}`,
      breakoutFail: br.lastBreak ? `Failed breakout: daily close back below ₹${br.lastBreak.level.toFixed(2)}.` : null,
      hardStop: stop,
      holding: '4–10 weeks (20–50 sessions)', zoneRef: 'Current price', source: 'confirmed trigger',
    };
  }

  function candidateHold() {
    const entryRef = round(close, 2);
    const stVal = (st !== null && sdir === 1 && st < close) ? st : null;
    let stop = round(Math.max(0.01, entryRef - 2 * atr14), 2);
    if (stVal) stop = round(Math.max(stop, stVal), 2);
    if (ema.ema20 && ema.ema20 < close) stop = round(Math.max(stop, ema.ema20 * 0.96), 2);
    if (stop >= entryRef) stop = round(entryRef - Math.max(1.5 * atr14, entryRef * 0.04), 2);
    M._candidateStop = stop;
    const targets = makeTargets(entryRef, stop)(targetList(entryRef, M));
    M._candidateStop = 0;
    const risk = entryRef - stop;
    return {
      kind: 'hold', decision: 'HOLD / TRAIL STOP LOSS', setupType: 'Trend continuation (existing position)',
      entryZone: [round(Math.max(0.01, close - 0.5 * atr14), 2), close], entryRef, stop, risk, riskPct: risk / entryRef * 100, targets,
      valid: targets.length >= 1, trigger: 'No new entry. Existing holders trail the stop and book partial profit at the targets.',
      invalidation: `Setup invalidation: a weekly close below the 20-week EMA ends the hold. The protective trailing stop is a daily close below ₹${stop.toFixed(2)}.`,
      breakoutFail: null, hardStop: stop,
      holding: 'Trail the position while the trend holds', zoneRef: 'Trailing stop', source: 'Supertrend / 20-EMA',
    };
  }

  // ---------- Component scores (first seven) ----------
  const sMTF = clamp(4.5 + [daily, weekly, monthly].reduce((a, t) => a + (t.dir === 'up' ? 1.2 : t.dir === 'down' ? -1.6 : 0), 0)
    + (daily.dir === weekly.dir && weekly.dir === monthly.dir ? (daily.dir === 'up' ? 0.7 : -0.7) : 0)
    + (daily.dir === 'down' && weekly.dir === 'down' ? -0.5 : 0));

  let sEMA = 5;
  for (const v of [ema.ema9, ema.ema20, ema.ema50, ema.ema100, ema.ema200]) if (v !== null && v !== undefined) sEMA += close > v ? 0.8 : -0.8;
  if (stackUp) sEMA += close > (ema.ema20 ?? close) ? 1 : 0.2;
  if (stackDown) sEMA -= close < (ema.ema20 ?? close) ? 1 : 0.2;
  if (M.slopes.e20 < 0) sEMA -= 0.5; if (M.slopes.e20 > 0) sEMA += 0.3;
  sEMA = clamp(sEMA);

  let sMom = 5;
  sMom += rsi14 < 30 ? -1.8 : rsi14 < 40 ? -1.0 : rsi14 < 50 ? -0.4 : rsi14 < 60 ? 0.5 : rsi14 < 70 ? 0.9 : 0.2;
  sMom += macd.line > macd.signal ? 1.2 : -1.2;
  if (macd.hist > 0 && macd.hist > (macd.prevHist ?? macd.hist)) sMom += 0.5;
  if (macd.hist < 0 && macd.hist < (macd.prevHist ?? macd.hist)) sMom -= 0.5;
  sMom += adx.pdi > adx.mdi ? 0.8 : -0.8;
  if (adx.adx >= 30 && adx.mdi > adx.pdi) sMom -= 0.3;
  if (adx.adx < 18) sMom -= 0.3;
  if (srsi.k !== null && srsi.d !== null) sMom += srsi.k > srsi.d ? 0.4 : -0.4;
  sMom = clamp(sMom, 1, 10);

  let sVol = 5;
  const upDay = lastRow.close >= lastRow.open;
  if (upDay && volume.ratio >= 1.3) sVol += 1.2; else if (upDay && volume.ratio < 0.75) sVol -= 0.5;
  if (!upDay && volume.ratio >= 1.5) sVol -= 1.4; else if (!upDay && volume.ratio >= 1.2) sVol -= 0.7;
  if (M.obv20 !== null) {
    if (M.obv20 > 0 && ret20 > 0) sVol += 0.8;
    else if (M.obv20 < 0 && ret20 < 0) sVol -= 0.8;
    else if (M.obv20 > 0 && ret20 < 0) sVol -= 0.4;
    else if (M.obv20 < 0 && ret20 > 0) sVol -= 0.4;
  }
  if (close > vp.vah) sVol += 0.6; else if (close < vp.poc) sVol -= 0.5;
  if (M.climax) sVol -= 0.8;
  if (M.circuitDays >= 2) sVol -= 0.8; else if (M.circuitDays === 1) sVol -= 0.3;
  sVol = clamp(sVol, 0.5, 10);

  const pos52 = (close - M.low52.price) / (M.hi52.price - M.low52.price);
  let sPA = 5;
  sPA += pos52 > 0.75 ? 1.0 : pos52 > 0.5 ? 0 : pos52 < 0.25 ? -1.2 : -0.8;
  sPA += daily.dir === 'up' ? 0.9 : daily.dir === 'down' ? -1.0 : 0;
  if (daily.label.includes('sharp') || ret5 <= -12) sPA -= 1.0;
  if (ema.ema50 !== null) sPA += close > ema.ema50 ? 0.5 : -0.8;
  if (ema.ema200 !== null) sPA += close > ema.ema200 ? 0.3 : -0.5;
  const sinceHigh = (close / M.hi52.price - 1) * 100;
  if (sinceHigh <= -15) sPA -= 0.7; else if (sinceHigh >= -4) sPA += 0.3;
  if (ema.ema50 === null || close > ema.ema50) sPA += M.structure.higherHighs && M.structure.higherLows ? 0.7 : (M.structure.lowerHighs && M.structure.lowerLows ? -0.7 : 0);
  else if (M.structure.lowerHighs && M.structure.lowerLows) sPA -= 0.7;
  sPA = clamp(sPA, 0.5, 10);

  let sPat = 5;
  for (const p of M.patterns.rows.slice(0, 3)) {
    // Completed patterns (breakout or reversal already done) get a small weight only.
    if (p.lifecycle === 'Completed') sPat += p.tone === 'bull' ? 0.3 : p.tone === 'bear' ? -0.3 : 0;
    else if (p.lifecycle === 'Forming') sPat += p.tone === 'bull' ? 0.4 : p.tone === 'bear' ? -0.4 : 0;
    else sPat += p.tone === 'bull' ? 0.9 : p.tone === 'bear' ? -0.9 : 0;
  }
  if (M.candles.length) {
    const c = M.candles[0];
    if (c.zeroRange) sPat -= 1.0;
    else if (c.patterns.some(p => /Shooting|Bearish|Dark Cloud|Evening/.test(p))) sPat -= 0.8;
    else if (c.patterns.some(p => /Bullish|Hammer|Piercing|Morning/.test(p))) sPat += 0.7;
  }
  if (M.rsiDivergence === 'bearish') sPat -= 0.5;
  if (M.rsiDivergence === 'bullish') sPat += 0.5;
  sPat = clamp(sPat, 0.5, 10);

  let sZone = 5;
  if (D1) {
    const distD = (close - D1.upper) / close * 100;
    if (!D1.projected && distD >= 0 && distD <= 3) sZone += 0.9; else if (!D1.projected && distD > 3 && distD <= 8) sZone += 0.3; else if (distD > 15) sZone -= 0.4;
    if (D1.confluences.length >= 2) sZone += 0.4;
  }
  if (S1) {
    const distS = (S1.lower - close) / close * 100;
    if (distS >= 0 && distS <= 4) sZone -= 0.6;
  }
  if (close > vp.vah) { sZone += 0.5; if (daily.dir === 'down' && close < (ema.ema50 ?? close)) sZone -= 0.7; }
  if (close < vp.poc) sZone += 0.2;
  if (daily.dir === 'down' && ema.ema50 !== null && close < ema.ema50) sZone -= 1.5;
  if (M.circuitDays >= 2) sZone -= 0.5;
  sZone = clamp(sZone, 0.5, 10);

  const prelimWeighted = 0.15 * sMTF + 0.10 * sEMA + 0.10 * sMom + 0.15 * sVol + 0.15 * sPA + 0.10 * sPat + 0.10 * sZone;
  const preScore = prelimWeighted / 0.85;

  // ---------- Decision ----------
  const plans = {
    pullback: candidatePullback(), breakout: candidateBreakout(), retest: candidateRetest(),
    buyNow: candidateBuyNow(), hold: candidateHold(),
  };
  const severeDown = daily.dir === 'down' && weekly.dir === 'down' && (ema.ema50 === null || close < ema.ema50);
  const circuitDanger = M.circuitDays >= 2 || (M.circuitDays >= 1 && daily.label.includes('sharp'));
  const uptrend = (daily.dir === 'up' || weekly.dir === 'up') && (ema.ema50 === null || close > ema.ema50) && weekly.dir !== 'down';

  let decision = 'NO TRADE';
  let plan = null;
  let decisionMode = 'none';
  if (severeDown || circuitDanger || preScore < 4.6) {
    decision = 'AVOID';
  } else if (preScore < 5.8) {
    decision = 'NO TRADE';
  } else if (uptrend) {
    if (plans.hold.valid && rsi14 >= 70 && close > (ema.ema20 ?? close) * 1.10 && preScore >= 6.5) {
      decision = 'HOLD / TRAIL STOP LOSS'; plan = plans.hold; decisionMode = 'hold';
    } else if (br.lastBreak && !br.failed && br.lastBreak.i >= n - 4 && close > br.lastBreak.level && rsi14 < 72 && plans.buyNow.valid && preScore >= 6.2) {
      decision = 'BUY NOW'; plan = plans.buyNow; decisionMode = 'buy-now';
    } else if (br.lastBreak && !br.failed && br.lastBreak.i >= n - 12 && close >= br.lastBreak.level * 0.98 && close <= br.lastBreak.level * 1.08 && plans.retest.valid) {
      decision = 'BUY ON RETEST'; plan = plans.retest; decisionMode = 'retest';
    } else if (close <= keyLevels.breakout * 1.03 && close >= keyLevels.breakout * 0.88 && plans.breakout.valid && preScore >= 6.0) {
      decision = 'WAIT FOR BREAKOUT'; plan = plans.breakout; decisionMode = 'breakout';
    } else if (plans.pullback && plans.pullback.valid) {
      decision = 'WAIT FOR PULLBACK'; plan = plans.pullback; decisionMode = 'pullback';
    } else if (plans.breakout && plans.breakout.valid) {
      decision = 'WAIT FOR BREAKOUT'; plan = plans.breakout; decisionMode = 'breakout';
    } else if (plans.hold.valid && preScore >= 6.2) {
      decision = 'HOLD / TRAIL STOP LOSS'; plan = plans.hold; decisionMode = 'hold';
    } else {
      decision = 'NO TRADE';
    }
  }
  if (['WAIT FOR PULLBACK', 'WAIT FOR BREAKOUT', 'BUY ON RETEST', 'BUY NOW'].includes(decision) && (!plan || !plan.valid)) {
    decision = preScore < 5.0 ? 'AVOID' : 'NO TRADE'; plan = null; decisionMode = 'none';
  }

  // ---------- Setup score & rating ----------
  let sSetup;
  if (!plan) sSetup = clamp(quickRR !== null && quickRR >= 1.5 ? 2.5 : 1.2, 0.5, 3.5);
  else {
    const rr2 = plan.targets[1]?.rr ?? 0;
    sSetup = 5 + (rr2 >= 2 ? 1 : 0) + (rr2 >= 2.5 ? 1 : 0) + (rr2 >= 3 ? 0.8 : 0) + (decision === 'BUY NOW' ? 1 : decision === 'BUY ON RETEST' ? 0.5 : -0.5);
    sSetup = clamp(sSetup, 2, 9.5);
  }
  const total = 0.15 * sMTF + 0.10 * sEMA + 0.10 * sMom + 0.15 * sVol + 0.15 * sPA + 0.10 * sPat + 0.10 * sZone + 0.15 * sSetup;
  const rawTotal = round(total, 2);
  // Entry-condition cap: strong indicators must not inflate the overall rating when
  // the decision is AVOID, NO TRADE or a wait/hold with no confirmed entry.
  // The adjustment is shown explicitly in the rating table so the sums stay honest.
  const ratingCaps = { 'AVOID': 4.9, 'NO TRADE': 5.9, 'WAIT FOR PULLBACK': 6.9, 'WAIT FOR BREAKOUT': 6.9, 'HOLD / TRAIL STOP LOSS': 6.9 };
  const cap = ratingCaps[decision];
  const adjustment = cap !== undefined && rawTotal > cap ? round(cap - rawTotal, 2) : 0;
  const rounded = round(rawTotal + adjustment, 2);
  const ratingLabel = rounded >= 9 ? 'Exceptional' : rounded >= 8 ? 'Strong' : rounded >= 7 ? 'Good' : rounded >= 6 ? 'Developing' : rounded >= 5 ? 'Weak' : 'Unfavourable';
  const ratingTone = rounded >= 7 ? 'bull' : rounded >= 5 ? 'warn' : 'bear';
  const decisionTone = decision === 'BUY NOW' || decision === 'BUY ON RETEST' ? 'bull' : (decision === 'AVOID' || decision === 'NO TRADE') ? 'bear' : 'warn';

  // ---------- Setup check table ----------
  const setupRows = [];
  const e20 = ema.ema20, e50 = ema.ema50, e200 = ema.ema200;
  // 1 Breakout
  if (br.lastBreak && br.failed) {
    setupRows.push(['Breakout', ['Failed breakout', 'bear'], `Price closed above ₹${br.lastBreak.level.toFixed(2)} on ${fmtDate(br.lastBreak.date)} but closed back below it. The breakout failed at ${fmtInr(br.lastBreak.close)}.`]);
  } else if (br.lastBreak) {
    const hold = close >= br.lastBreak.level;
    setupRows.push(['Breakout', hold ? ['Confirmed', 'bull'] : ['Developing', 'warn'], `Daily close above the 20-day high ₹${br.lastBreak.level.toFixed(2)} on ${fmtDate(br.lastBreak.date)} with volume ${br.lastBreak.volRatio.toFixed(1)}× the 20-day average. Price is now ₹${close.toFixed(2)}, ${hold ? 'above' : 'below'} that level.`]);
  } else {
    const near = keyLevels.breakout / close <= 1.05;
    setupRows.push(['Breakout', [near ? 'Developing' : 'Not Confirmed', near ? 'warn' : 'neu'], `No volume-confirmed close above the 20-day high ₹${prior20High.toFixed(2)} yet. Trigger: daily close above ₹${keyLevels.breakout.toFixed(2)} with volume ≥ 1.5× the 20-day average.`]);
  }
  // 2 Breakout and retest
  if (br.lastBreak && br.failed) setupRows.push(['Breakout and retest', ['Invalidated', 'bear'], `The ${fmtDate(br.lastBreak.date)} breakout above ₹${br.lastBreak.level.toFixed(2)} failed. Price is back below the breakout level, so there is no retest setup.`]);
  else if (br.lastBreak) {
    const near = close >= br.lastBreak.level * 0.98 && close <= br.lastBreak.level * 1.08;
    setupRows.push(['Breakout and retest', [near ? 'Developing' : 'Not Confirmed', near ? 'warn' : 'neu'], near ? `Price is ${fmtPct((close / br.lastBreak.level - 1) * 100)} versus the breakout level ₹${br.lastBreak.level.toFixed(2)}. A bullish hold in ₹${(br.lastBreak.level * 0.985).toFixed(2)}–${(br.lastBreak.level * 1.03).toFixed(2)} would complete the retest.` : `Breakout level ₹${br.lastBreak.level.toFixed(2)} is ${fmtPct((br.lastBreak.level / close - 1) * 100)} away — price has moved beyond the retest window.`]);
  } else setupRows.push(['Breakout and retest', ['Not Applicable', 'neu'], 'No confirmed breakout in the last 10 sessions to retest.']);
  // 3 Pullback
  if (weekly.dir === 'up' && daily.dir === 'up' && close > (e50 ?? close)) {
    const near = D1 && !D1.projected && D1.upper >= close * 0.96;
    setupRows.push(['Pullback entry', [near ? 'Developing' : 'Not Confirmed', near ? 'warn' : 'neu'], `Primary uptrend is intact. Price is ${D1 ? fmtPct((close / D1.upper - 1) * 100) + ' above the first demand zone ' + fmtInr(D1.lower) + '–' + fmtInr(D1.upper) : 'above rising EMAs'}. A reversal candle at support with volume is required.`]);
  } else if (daily.dir === 'down' || close < (e50 ?? close)) {
    setupRows.push(['Pullback entry', ['Not Confirmed', 'bear'], `A pullback entry needs an intact uptrend. Daily trend is ${daily.label.toLowerCase()} and price is ${e50 ? fmtPct((close / e50 - 1) * 100) + ' versus the 50-EMA' : 'below short-term averages'}. This is not a pullback in an uptrend.`]);
  } else setupRows.push(['Pullback entry', ['Developing', 'warn'], `Price is pulling back toward ${D1 ? fmtInr(D1.lower) + '–' + fmtInr(D1.upper) : 'the EMA20/50 area'}; wait for the pullback to end with a bullish confirmation candle.`]);
  // 4 Consolidation breakout
  const tight = rangeWidthPct <= 6;
  if (tight) {
    const up = close > rangeHigh, dn = close < rangeLow;
    setupRows.push(['Consolidation breakout', up ? ['Confirmed breakout', 'bull'] : dn ? ['Invalidated (broke down)', 'bear'] : ['Developing', 'warn'], `12-session range ₹${rangeLow.toFixed(2)}–₹${rangeHigh.toFixed(2)} (width ${rangeWidthPct.toFixed(1)}%). Price is ${up ? 'above the range high' : dn ? 'below the range low' : 'inside the range'}.`]);
  } else setupRows.push(['Consolidation breakout', ['Not Applicable', 'neu'], `No tight base: the last 12 sessions range from ₹${rangeLow.toFixed(2)} to ₹${rangeHigh.toFixed(2)} (width ${rangeWidthPct.toFixed(1)}% of price).`]);
  // 5 Trend continuation
  const tcUp = daily.dir === 'up' && weekly.dir === 'up' && (stackUp || aboveCount >= 3);
  const tcDown = daily.dir === 'down' && weekly.dir === 'down' && (stackDown || belowCount >= 3);
  setupRows.push(['Trend continuation', tcUp ? ['Confirmed', 'bull'] : tcDown ? ['Confirmed (downside)', 'bear'] : ['Not Confirmed', 'warn'], tcUp ? `Daily and weekly trend up; ${aboveCount} of 5 key EMAs below price; ADX ${adx.adx.toFixed(2)} with +DI ${adx.pdi.toFixed(2)} vs −DI ${adx.mdi.toFixed(2)}.` : tcDown ? `−DI ${adx.mdi.toFixed(2)} vs +DI ${adx.pdi.toFixed(2)}, ADX ${adx.adx.toFixed(2)}, price below ${belowCount} of 5 key EMAs. A trend-following trade would be short, not long; this report covers long swing setups only.` : `Timeframes are mixed: daily ${daily.dir}, weekly ${weekly.dir}, monthly ${monthly.dir}. Wait for alignment.`]);
  // 6 Risk conditions
  if (M.circuitDays >= 1) setupRows.push(['Circuit / gap risk', ['Active', 'bear'], `${M.circuitDaysText}. In this state a buyer cannot control the entry and a holder may not be able to exit.`]);
  else if (Math.abs(lastRow.pct) >= 8 || atr14 / close >= 0.06) setupRows.push(['Volatility / gap risk', ['Active', 'warn'], `ATR is ${M.atrPct.toFixed(2)}% of price and the latest session moved ${fmtPct(lastRow.pct)}. Stops can slip in a fast market.`]);

  // ---------- Plan presentation ----------
  const planHeading = {
    'WAIT FOR PULLBACK': 'Trading plan — pullback entry', 'WAIT FOR BREAKOUT': 'Trading plan — breakout entry (conditional)',
    'BUY ON RETEST': 'Trading plan — breakout retest entry', 'BUY NOW': 'Trading plan — buy now',
    'HOLD / TRAIL STOP LOSS': 'Trading plan — hold / trail stop loss', 'NO TRADE': 'What would change the view — revisit conditions (no trade plan issued)',
    'AVOID': 'What would change the view — revisit conditions (no trade plan issued)',
  }[decision];

  const targets = plan?.targets || [];
  const tText = targets.map((t, i) => `Target ${i + 1} ₹${t.price.toFixed(2)} · ${fmtPct(t.upsidePct, 1)} · RR ${t.rr.toFixed(1)}`).join(' | ');

  const decisionReasonShort = decision === 'AVOID'
    ? `${daily.label}. Price is ${ema.ema50 ? fmtPct((close / ema.ema50 - 1) * 100) + ' versus the 50-EMA' : 'below its short-term averages'} and ${adx.mdi > adx.pdi ? '−DI is above +DI' : 'momentum is weak'}.`
    : decision === 'NO TRADE' ? 'Trend, momentum and reward-to-risk do not align for a long swing entry.'
    : decision === 'WAIT FOR PULLBACK' ? `Uptrend intact, but reward-to-risk at ${fmtInr(close)} is poor; wait for the pullback zone.`
    : decision === 'WAIT FOR BREAKOUT' ? `Price is below the breakout level ${fmtInr(plan?.level ?? keyLevels.breakout)}; wait for a volume-confirmed close.`
    : decision === 'BUY ON RETEST' ? `Breakout confirmed; wait for the retest of ${fmtInr(plan?.level)} with a bullish candle.`
    : decision === 'BUY NOW' ? 'Entry trigger confirmed with trend and volume support.'
    : 'Strong uptrend, but price is extended; trail the stop instead of adding.';

  const buildVerdict = () => {
    if (decision === 'WAIT FOR PULLBACK') {
      return { a: 'WAIT FOR PULLBACK', n: `Do not buy at ${fmtInr(close)}. Wait for ${fmtInr(plan.entryZone[0])}–${plan.entryZone[1]} (reference ${fmtInr(plan.entryRef)}) + bullish confirmation. A daily close below ${fmtInr(plan.entryZone[0])} cancels the pullback idea before entry; the protective stop after entry is ${fmtInr(plan.stop)}.` };
    }
    if (decision === 'WAIT FOR BREAKOUT') {
      const lvl = plan.level ?? round(plan.entryRef / 1.01, 2);
      return { a: 'WAIT FOR BREAKOUT', n: `Do not buy at ${fmtInr(close)}. Wait for a daily close above ${fmtInr(lvl)} with volume ≥ 1.5× the 20-day average. A daily close back below ${fmtInr(lvl)} cancels this setup before entry (failed breakout); the protective stop after entry is ${fmtInr(plan.stop)}.` };
    }
    if (decision === 'BUY ON RETEST') {
      return { a: 'BUY ON RETEST', n: `Do not chase. Buy the retest of ${fmtInr(plan.level)} in ${fmtInr(plan.entryZone[0])}–${fmtInr(plan.entryZone[1])} with a bullish candle and volume. A daily close below ${fmtInr(plan.entryZone[0])} cancels the retest idea; the protective stop after entry is ${fmtInr(plan.stop)}.` };
    }
    if (decision === 'BUY NOW') {
      return { a: 'BUY NOW', n: `Entry trigger met at ${fmtInr(close)}. Stop ${fmtInr(plan.stop)} (risk ${plan.riskPct.toFixed(1)}%). First target ${fmtInr(plan.targets[0].price)}.` };
    }
    if (decision === 'HOLD / TRAIL STOP LOSS') {
      return { a: 'HOLD / TRAIL STOP LOSS', n: `Do not add at ${fmtInr(close)}. Existing holders trail the stop at ${fmtInr(plan.stop)}. New buyers should wait for a pullback or a fresh breakout.` };
    }
    if (decision === 'NO TRADE') {
      return { a: 'NO TRADE', n: `No valid long setup at ${fmtInr(close)}. Do not buy until price confirms a breakout or a pullback with volume. NO TRADE CURRENTLY.` };
    }
    return { a: 'AVOID', n: `Do not buy. ${decisionReasonShort}${M.circuitDays >= 1 ? ' ' + M.circuitDaysText + '.' : ''} NO TRADE CURRENTLY.` };
  };
  const verdict = buildVerdict();

  // ---------- Ratings table ----------
  const reasons = {
    mtf: `Daily ${daily.label.toLowerCase()}; weekly ${weekly.label.toLowerCase()}; monthly ${monthly.label.toLowerCase()}.`,
    ema: `Price is above ${aboveCount} of ${emaTotal} EMAs${ec.aboveList?.length ? ' (EMA ' + ec.aboveList.join(', ') + ')' : ''} and below ${belowCount}${ec.belowList?.length ? ' (EMA ' + ec.belowList.join(', ') + ')' : ''}. Values: EMA 9 ${ema.ema9?.toFixed(2) ?? '—'}, EMA 20 ${e20?.toFixed(2) ?? '—'}, EMA 21 ${ema.ema21?.toFixed(2) ?? '—'}, EMA 50 ${e50?.toFixed(2) ?? '—'}, EMA 100 ${ema.ema100?.toFixed(2) ?? '—'}, EMA 200 ${e200?.toFixed(2) ?? '—'}. ${stackUp ? 'EMAs are stacked up.' : stackDown ? 'EMAs are stacked down.' : 'EMAs are mixed.'}`,
    mom: `RSI ${rsi14.toFixed(2)}; MACD line ${macd.line.toFixed(3)} vs signal ${macd.signal.toFixed(3)} (hist ${macd.hist >= 0 ? '+' : '−'}${Math.abs(macd.hist).toFixed(3)}); ADX ${adx.adx.toFixed(2)} with −DI ${adx.mdi.toFixed(2)} vs +DI ${adx.pdi.toFixed(2)}.`,
    vol: `Latest volume ${fmtVolShort(volume.last)} (${fmtPct(volume.lastVsAvg, 1)} vs 20-day avg ex-latest). ${M.obv20 !== null ? 'OBV 20-day change ' + fmtPct(M.obv20, 1) + '.' : ''} Price is ${close > vp.vah ? 'above the estimated VAH ' + fmtInr(vp.vah) : close < vp.poc ? 'below the estimated POC ' + fmtInr(vp.poc) : 'inside the estimated value area ' + fmtInr(vp.val) + '–' + fmtInr(vp.vah)}. Delivery data is unavailable.`,
    pa: `Price is ${fmtPct((close / M.hi52.price - 1) * 100)} from the 52-week high and ${fmtPct((close / M.low52.price - 1) * 100)} above the 52-week low (${(pos52 * 100).toFixed(1)}% of the range). Daily trend ${daily.label.toLowerCase()}; 5-session move ${fmtPct(ret5)}; structure: ${M.structureSummary}.`,
    pat: `${M.patterns.rows.length ? M.patterns.rows.slice(0, 3).map(p => `${p.name} (${p.status}${p.lifecycle === 'Completed' ? ' — completed, not a new entry' : ''})`).join('; ') : 'No classical chart pattern detected'}. ${M.candles.length ? 'Latest candle: ' + M.candles[0].patterns.join(' + ') + '.' : ''}`,
    zones: `${D1 ? `First demand ${fmtInr(D1.lower)}–${fmtInr(D1.upper)} (${D1.anchors[0]?.source || 'zone'}, ${D1.status.toLowerCase()})` : 'No demand zone below price'}; ${S1 ? `first supply ${fmtInr(S1.lower)}–${fmtInr(S1.upper)} (${S1.status.toLowerCase()})` : 'no supply zone above price'}. Price is ${close > vp.vah ? 'above the 12-month value area (VAH ' + fmtInr(vp.vah) + ')' : 'inside or below the 12-month value area'}.`,
    setup: plan ? `${plan.setupType}. ${decision}. Reference entry ${fmtInr(plan.entryRef)}, stop ${fmtInr(plan.stop)}, risk ${plan.riskPct.toFixed(1)}%. Target 1 ${fmtInr(plan.targets[0]?.price)} (RR ${plan.targets[0]?.rr.toFixed(1)}), Target 2 ${fmtInr(plan.targets[1]?.price)} (RR ${plan.targets[1]?.rr.toFixed(1)}).` : `No valid long setup. A quick trade at ${fmtInr(close)} toward ${fmtInr(quickTarget)} with a stop at ${fmtInr(quickStop)} gives about ${quickRR !== null ? quickRR.toFixed(2) + ':1' : '—'} before costs.`,
  };
  const ratingRows = [
    ['Multi-timeframe Trend', 15, round(sMTF, 1), reasons.mtf],
    ['EMA Structure', 10, round(sEMA, 1), reasons.ema],
    ['RSI, MACD and Momentum', 10, round(sMom, 1), reasons.mom],
    ['Volume and Volume Profile', 15, round(sVol, 1), reasons.vol],
    ['Price Action and Market Structure', 15, round(sPA, 1), reasons.pa],
    ['Chart and Candlestick Patterns', 10, round(sPat, 1), reasons.pat],
    ['Demand and Supply Zones', 10, round(sZone, 1), reasons.zones],
    ['Swing Setup Quality and Risk-Reward', 15, round(sSetup, 1), reasons.setup],
  ];

  // ---------- Management text ----------
  const management = plan ? {
    initial: `Protective stop at ${fmtInr(plan.stop)} on a daily closing basis, only after the entry trigger occurs. Risk no more than 1% of capital per trade; position size = risk budget ÷ ${fmtInr(plan.risk)} per share.`,
    partial: `Sell one-third at ${fmtInr(plan.targets[0]?.price)} and move the stop to entry; sell one-third at ${fmtInr(plan.targets[1]?.price)}; trail the rest.`,
    trail: `After Target 1, trail below the Supertrend${st !== null ? ' (' + fmtInr(st) + ')' : ''} or below the 20-day EMA (${e20 ? fmtInr(e20) : '—'}); exit on a weekly close below the 20-week EMA${M.weekly.ema20 ? ' (' + fmtInr(M.weekly.ema20) + ')' : ''}.`,
    early: `Early exit before the protective stop: high-volume bearish engulfing or rejection at ${S1 ? fmtInr(S1.lower) + '–' + fmtInr(S1.upper) : 'resistance'}; ADX below 20 with −DI above +DI.`,
    invalidation: `${plan.breakoutFail ? plan.breakoutFail + ' ' : ''}${plan.invalidation}`,
  } : null;

  const setupStatus = ['BUY NOW'].includes(decision) ? 'Confirmed' : ['AVOID', 'NO TRADE'].includes(decision) ? 'No valid long setup' : 'Developing';

  return {
    quickRR, quickTarget, quickStop, preScore: round(preScore, 2), decision, decisionTone, rating: { total: rounded, rawTotal, adjustment, cap: cap !== undefined && adjustment ? cap : null, label: ratingLabel, tone: ratingTone, rows: ratingRows }, plan, planHeading,
    plans, breakoutInfo: br, rangeInfo: { high: rangeHigh, low: rangeLow, widthPct: rangeWidthPct, tight }, prior20High, prior20Low, ret20, ret5,
    setupRows, verdict, decisionReasonShort, setupStatus, management, targetsText: tText, stackUp, stackDown, aboveCount, belowCount, pos52,
    ratingRows,
    statusForCard: setupStatus,
  };
}
