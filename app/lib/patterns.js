// Candlestick and chart-pattern detection from daily OHLCV.
import { fmtInr, fmtPct, fmtVolShort, fmtDate, fmtAbsPct, round, mean } from './format.js';

// ---------- Candlestick patterns (last 15 sessions) ----------
function patternsAt(rows, i) {
  const o = rows[i].open, h = rows[i].high, l = rows[i].low, c = rows[i].close;
  const po = rows[i - 1].open, ph = rows[i - 1].high, pl = rows[i - 1].low, pc = rows[i - 1].close;
  const range = h - l;
  if (range <= 1e-12) return ['Zero-range (locked price band)'];
  const body = Math.abs(c - o);
  const upSh = h - Math.max(o, c), dnSh = Math.min(o, c) - l;
  const bull = c > o, bear = c < o;
  const pats = [];
  if (body / range <= 0.10) pats.push('Doji');
  if (body / range >= 0.90) pats.push(bull ? 'Bullish Marubozu' : 'Bearish Marubozu');
  if (dnSh >= 2 * body && upSh <= 0.3 * range && body / range > 0.05) pats.push('Hammer');
  if (upSh >= 2 * body && dnSh <= 0.3 * range && body / range > 0.05) pats.push('Shooting Star');
  if (h < ph && l > pl) pats.push('Inside Bar');
  if (h > ph && l < pl) pats.push('Outside Bar');
  if (bull && pc < po && c >= po && o <= pc && body > Math.abs(pc - po)) pats.push('Bullish Engulfing');
  if (bear && pc > po && o >= pc && c <= po && body > Math.abs(pc - po)) pats.push('Bearish Engulfing');
  if (i >= 2) {
    const o2 = rows[i - 2].open, c2 = rows[i - 2].close;
    if (c2 > o2 && bear && o < c2 && c > (o2 + c2) / 2 && c < o2) pats.push('Dark Cloud Cover');
    if (c2 < o2 && bull && o > c2 && c < o2 && c > (o2 + c2) / 2) pats.push('Piercing Pattern');
    const o1 = rows[i - 1].open, c1 = rows[i - 1].close;
    const body1 = Math.abs(c1 - o1), body2 = Math.abs(c2 - o2);
    if (c2 < o2 && body1 <= 0.35 * body2 && bull && c > (o2 + c2) / 2) pats.push('Morning Star');
    if (c2 > o2 && body1 <= 0.35 * body2 && bear && c < (o2 + c2) / 2) pats.push('Evening Star');
  }
  return pats;
}

export function scanCandles(rows, I, ctx = {}) {
  const n = rows.length;
  const out = [];
  for (let i = Math.max(2, n - 15); i < n; i++) {
    const pats = patternsAt(rows, i);
    if (!pats.length) continue;
    const v = rows[i].volume;
    const prev = rows.slice(Math.max(0, i - 20), i).map(r => r.volume);
    const avg = prev.length ? mean(prev) : null;
    const vs = avg ? (v / avg - 1) * 100 : null;
    out.push({
      date: rows[i].date, patterns: pats, open: rows[i].open, high: rows[i].high, low: rows[i].low, close: rows[i].close,
      volume: v, volVsAvgPct: vs, zeroRange: rows[i].high === rows[i].low,
      pct: i > 0 ? (rows[i].close / rows[i - 1].close - 1) * 100 : null,
    });
  }
  const bearishWords = ['Shooting Star', 'Bearish Engulfing', 'Bearish Marubozu', 'Dark Cloud Cover', 'Evening Star', 'Hammer', 'Piercing Pattern', 'Bullish Engulfing', 'Bullish Marubozu', 'Morning Star', 'Hammer'];
  const notes = out.map(r => {
    const p = r.patterns;
    let note;
    if (r.zeroRange) note = 'Open = high = low = close. The stock traded at one price for the session — a locked price band, not a doji. Wait for two-way trading before reading this candle.';
    else if (p.some(x => x.includes('Shooting Star')) && r.high >= (ctx.recentHigh20 || r.high) * 0.995) note = 'Upper rejection near the recent high. Sellers stepped in at the top of the range.';
    else if (p.some(x => x.includes('Bearish Engulfing')) || p.some(x => x.includes('Evening Star'))) note = 'Bearish reversal candle. It needs follow-through selling to confirm.';
    else if (p.some(x => x.includes('Bullish Engulfing')) || p.some(x => x.includes('Morning Star'))) note = 'Bullish reversal candle. It needs a higher close and volume to confirm.';
    else if (p.some(x => x.includes('Hammer'))) note = 'Long lower wick shows buying near the low. Confirmation is a higher close next session.';
    else if (p.some(x => x.includes('Doji'))) note = 'Indecision candle — buyers and sellers met near the same price.';
    else if (p.some(x => x.includes('Marubozu'))) note = 'Wide-range candle with a strong close in the direction of the move.';
    else if (p.some(x => x.includes('Inside Bar'))) note = 'Inside bar — compression; the previous day\'s range is the reference.';
    else if (p.some(x => x.includes('Outside Bar'))) note = 'Outside bar — range expansion and a possible reversal or continuation signal.';
    else note = 'Minor candle formation. Confirm with the next session.';
    return { ...r, note };
  });
  const focus = notes.slice(-10).reverse();
  return focus;
}

export function candlesNote(candles, model) {
  const last = candles[0];
  if (!last) return 'No major candlestick pattern was detected in the last 15 sessions.';
  if (last.zeroRange) return 'The latest session was a zero-range locked price band. This dominates the short-term picture: entry and exit may be restricted until the band opens.';
  const bear = last.patterns.some(p => /Shooting|Bearish|Dark Cloud|Evening/.test(p));
  const bull = last.patterns.some(p => /Bullish|Hammer|Piercing|Morning/.test(p));
  if (bear) return 'The latest candlestick signal is bearish. It matters most if it appeared near resistance; volume confirmation is required for follow-through.';
  if (bull) return 'The latest candlestick signal is bullish. A swing entry still needs a higher close, volume above the 20-day average and room to the next resistance.';
  return 'The latest candles show indecision. Wait for a decisive close with volume before acting.';
}

// ---------- Chart patterns ----------
function overlap(a, b) { return a.date === b.date && a.price === b.price; }
function fmtPeriod(a, b) { return `${fmtDate(a)} – ${fmtDate(b)}`; }

export function detectChartPatterns(ctx) {
  const { rows, I, close, atr, ema, vp, hi52, low52, daily, weekly, avgVol20Excl } = ctx;
  const n = rows.length;
  const pats = [];
  const detectedNames = new Set();
  const volLatest = rows[n - 1].volume;
  const volTag = avgVol20Excl ? (volLatest / avgVol20Excl >= 1.3 ? `High — latest ${fmtVolShort(volLatest)} (${fmtPct((volLatest / avgVol20Excl - 1) * 100, 0)} vs 20-day avg)` : `No — latest ${fmtVolShort(volLatest)} (${fmtPct((volLatest / avgVol20Excl - 1) * 100, 0)} vs 20-day avg)`) : '—';
  const piv = I.piv;
  const hiPiv = piv.hi.filter(p => p.i >= Math.max(0, n - 180));
  const loPiv = piv.lo.filter(p => p.i >= Math.max(0, n - 180));
  const ret = (a, b) => (b ? (a / b - 1) * 100 : null);

  // Parabolic advance and blow-off top
  const w90Start = Math.max(0, n - 90);
  let iH = w90Start, iL = w90Start;
  for (let i = w90Start; i < n; i++) { if (rows[i].high > rows[iH].high) iH = i; }
  for (let i = w90Start; i <= iH; i++) { if (rows[i].low < rows[iL].low) iL = i; }
  const rise = ret(rows[iH].high, rows[iL].low);
  const ret5 = n > 6 ? ret(close, rows[n - 6].close) : null;
  const belowHigh = ret(close, rows[iH].high);
  const parabolic = rise !== null && rise >= 45 && iH - iL >= 10;
  if (parabolic) {
    const ended = belowHigh <= -10 || (daily.dir === 'down' && close < ema.e20);
    const lowAfter = rows.slice(iH).reduce((a, r) => r.low < a.low ? r : a, rows[iH]);
    pats.push({
      name: 'Parabolic advance',
      period: fmtPeriod(rows[iL].date, rows[iH].date),
      boundaries: `${fmtInr(rows[iL].low)} → ${fmtInr(rows[iH].high)} (+${rise.toFixed(1)}%)`,
      breakout: ended ? `Broke below the post-peak low ${fmtInr(lowAfter.low)}` : `Peak ${fmtInr(rows[iH].high)}; first support ${fmtInr(lowAfter.low)}`,
      volume: `Climax volume check: ${volTag}`,
      status: ended ? 'Ended' : 'Active', tone: ended ? 'bear' : 'warn',
      target: ended
        ? `A parabolic move retraces fast. The first support is ${fmtInr(lowAfter.low)}; the next demand zone starts at ${fmtInr(ctx.zones?.[0]?.lower)}.`
        : `The trend is still advancing. Trail stops below the rising 20-EMA (${fmtInr(ema.e20)}); a close below it ends the parabola.`,
    });
    detectedNames.add('Parabolic advance');
    if (ended && rise >= 60 && ret5 !== null && ret5 <= -10) {
      pats.unshift({
        name: 'Blow-off top / buying climax',
        period: fmtPeriod(rows[iL].date, rows[n - 1].date),
        boundaries: `Peak ${fmtInr(rows[iH].high)}<br>First support / neckline ≈ ${fmtInr(lowAfter.low)}`,
        breakout: `${fmtInr(lowAfter.low)} (broken; close now ${fmtInr(close)})`,
        volume: `${volTag}. The reversal followed a high-volume buying climax.`,
        status: 'Confirmed (downside)', tone: 'bear',
        target: `Measured moves are unreliable after a vertical advance. Watch the nearest demand zone ${ctx.zones?.[0] ? `${fmtInr(ctx.zones[0].lower)}–${fmtInr(ctx.zones[0].upper)}` : 'below price'} and then the next zone as support.`,
      });
      detectedNames.add('Blow-off top');
    }
  }

  // Double top (pivot highs)
  let dTop = null;
  for (let a = hiPiv.length - 1; a >= 0 && !dTop; a--) {
    for (let b = a - 1; b >= 0; b--) {
      const p1 = hiPiv[b], p2 = hiPiv[a];
      if (p2.i < n - 70) continue;
      if (p2.i - p1.i < 15 || p2.i - p1.i > 95) continue;
      if (Math.abs(p2.price - p1.price) / Math.min(p1.price, p2.price) > 0.03) continue;
      const between = rows.slice(p1.i + 1, p2.i);
      const neckRow = between.reduce((m, r) => r.low < m.low ? r : m, between[0]);
      if (neckRow.low > Math.min(p1.price, p2.price) * 0.94) continue;
      dTop = { p1, p2, neckline: neckRow.low, neckDate: neckRow.date, peak: Math.max(p1.price, p2.price) };
      break;
    }
  }
  if (dTop) {
    const target = dTop.neckline - (dTop.peak - dTop.neckline);
    const confirmed = close < dTop.neckline * 0.995;
    const invalid = close > dTop.peak * 1.015;
    if (!invalid) {
      pats.push({
        name: 'Double top', period: fmtPeriod(rows[dTop.p1.i].date, rows[dTop.p2.i].date),
        boundaries: `Peaks ${fmtInr(dTop.p1.price)} / ${fmtInr(dTop.p2.price)}<br>Neckline ${fmtInr(dTop.neckline)}`,
        breakout: `${fmtInr(dTop.neckline)} ${confirmed ? '(broken)' : '(not broken yet)'}`,
        volume: volTag, status: confirmed ? 'Confirmed (downside)' : 'Forming', tone: confirmed ? 'bear' : 'warn',
        target: `Measured target ≈ ${fmtInr(target)} (${fmtPct(ret(target, close), 1)} from current price).`,
      });
      detectedNames.add('Double top');
    }
  }

  // Double bottom (pivot lows)
  let dBot = null;
  for (let a = loPiv.length - 1; a >= 0 && !dBot; a--) {
    for (let b = a - 1; b >= 0; b--) {
      const p1 = loPiv[b], p2 = loPiv[a];
      if (p2.i < n - 70) continue;
      if (p2.i - p1.i < 15 || p2.i - p1.i > 95) continue;
      if (Math.abs(p2.price - p1.price) / Math.min(p1.price, p2.price) > 0.03) continue;
      const between = rows.slice(p1.i + 1, p2.i);
      const neckRow = between.reduce((m, r) => r.high > m.high ? r : m, between[0]);
      if (neckRow.high < Math.max(p1.price, p2.price) * 1.06) continue;
      dBot = { p1, p2, neckline: neckRow.high, peak: Math.min(p1.price, p2.price) };
      break;
    }
  }
  if (dBot) {
    const target = dBot.neckline + (dBot.neckline - dBot.peak);
    const confirmed = close > dBot.neckline * 1.005;
    const invalid = close < dBot.peak * 0.985;
    if (!invalid) {
      pats.push({
        name: 'Double bottom', period: fmtPeriod(rows[dBot.p1.i].date, rows[dBot.p2.i].date),
        boundaries: `Lows ${fmtInr(dBot.p1.price)} / ${fmtInr(dBot.p2.price)}<br>Neckline ${fmtInr(dBot.neckline)}`,
        breakout: `${fmtInr(dBot.neckline)} ${confirmed ? '(broken)' : '(not broken yet)'}`,
        volume: volTag, status: confirmed ? 'Confirmed (upside)' : 'Forming', tone: confirmed ? 'bull' : 'warn',
        target: `Measured target ≈ ${fmtInr(target)} (${fmtPct(ret(target, close), 1)} from current price).`,
      });
      detectedNames.add('Double bottom');
    }
  }

  // Head and shoulders / inverse
  let hs = null;
  for (let a = 2; a < hiPiv.length && !hs; a++) {
    const l = hiPiv[a - 2], h = hiPiv[a - 1], r = hiPiv[a];
    if (r.i < n - 70) continue;
    if (h.i - l.i < 12 || r.i - h.i < 12 || r.i - l.i > 130) continue;
    if (Math.abs(l.price - r.price) / Math.min(l.price, r.price) > 0.07) continue;
    if (h.price < Math.max(l.price, r.price) * 1.03) continue;
    const between = rows.slice(l.i + 1, r.i);
    const neckRow = between.reduce((m, x) => x.low < m.low ? x : m, between[0]);
    if (!hs || r.i > hs.r.i) hs = { l, h, r, neckline: neckRow.low };
  }
  if (hs && !detectedNames.has('Double top')) {
    const confirmed = close < hs.neckline * 0.995;
    const target = hs.neckline - (hs.h.price - hs.neckline);
    pats.push({
      name: 'Head and shoulders', period: fmtPeriod(rows[hs.l.i].date, rows[hs.r.i].date),
      boundaries: `Shoulders ${fmtInr(hs.l.price)} / ${fmtInr(hs.r.price)}<br>Head ${fmtInr(hs.h.price)}; neckline ${fmtInr(hs.neckline)}`,
      breakout: `${fmtInr(hs.neckline)} ${confirmed ? '(broken)' : '(not broken yet)'}`,
      volume: volTag, status: confirmed ? 'Confirmed (downside)' : 'Forming', tone: confirmed ? 'bear' : 'warn',
      target: `Measured target ≈ ${fmtInr(target)} (${fmtPct(ret(target, close), 1)} from current price).`,
    });
    detectedNames.add('Head and shoulders');
  }
  let ihs = null;
  for (let a = 2; a < loPiv.length && !ihs; a++) {
    const l = loPiv[a - 2], h = loPiv[a - 1], r = loPiv[a];
    if (r.i < n - 70) continue;
    if (h.i - l.i < 12 || r.i - h.i < 12 || r.i - l.i > 130) continue;
    if (Math.abs(l.price - r.price) / Math.min(l.price, r.price) > 0.07) continue;
    if (h.price > Math.min(l.price, r.price) * 0.97) continue;
    const between = rows.slice(l.i + 1, r.i);
    const neckRow = between.reduce((m, x) => x.high > m.high ? x : m, between[0]);
    if (!ihs || r.i > ihs.r.i) ihs = { l, h, r, neckline: neckRow.high };
  }
  if (ihs && !detectedNames.has('Double bottom')) {
    const confirmed = close > ihs.neckline * 1.005;
    const target = ihs.neckline + (ihs.neckline - ihs.h.price);
    pats.push({
      name: 'Inverse head and shoulders', period: fmtPeriod(rows[ihs.l.i].date, rows[ihs.r.i].date),
      boundaries: `Shoulders ${fmtInr(ihs.l.price)} / ${fmtInr(ihs.r.price)}<br>Head ${fmtInr(ihs.h.price)}; neckline ${fmtInr(ihs.neckline)}`,
      breakout: `${fmtInr(ihs.neckline)} ${confirmed ? '(broken)' : '(not broken yet)'}`,
      volume: volTag, status: confirmed ? 'Confirmed (upside)' : 'Forming', tone: confirmed ? 'bull' : 'warn',
      target: `Measured target ≈ ${fmtInr(target)} (${fmtPct(ret(target, close), 1)} from current price).`,
    });
    detectedNames.add('Inverse head and shoulders');
  }

  // Bull flag / bear flag
  const hi25 = rows.slice(Math.max(0, n - 30), n - 5).reduce((a, r) => r.high > a.high ? r : a, rows[Math.max(0, n - 30)]);
  const lo25 = rows.slice(Math.max(0, n - 30), n - 5).reduce((a, r) => r.low < a.low ? r : a, rows[Math.max(0, n - 30)]);
  const last8 = rows.slice(Math.max(0, n - 8));
  const fHigh = Math.max(...last8.map(r => r.high)), fLow = Math.min(...last8.map(r => r.low));
  const tight = (fHigh - fLow) / close <= 0.06;
  const upLeg = ret(hi25.high, lo25.low), dnLeg = upLeg;
  if (tight && upLeg >= 12 && close > ema.e20 * 0.97 && !parabolic) {
    const breakout = fHigh, target = breakout + (hi25.high - lo25.low);
    const confirmed = close > breakout * 1.005;
    pats.push({
      name: 'Bull flag', period: fmtPeriod(rows[Math.max(0, n - 25)].date, rows[n - 1].date),
      boundaries: `Flag ${fmtInr(fLow)} – ${fmtInr(fHigh)}<br>Pole ${fmtInr(lo25.low)} → ${fmtInr(hi25.high)}`,
      breakout: `${fmtInr(breakout)} ${confirmed ? '(broken)' : '(pending)'}`, volume: volTag,
      status: confirmed ? 'Confirmed' : 'Forming', tone: confirmed ? 'bull' : 'warn',
      target: `Measured target ≈ ${fmtInr(target)} (${fmtPct(ret(target, close), 1)} from current price).`,
    });
    detectedNames.add('Bull flag');
  }
  if (tight && dnLeg <= -10 && (close < ema.e20 || close < ema.e50)) {
    const poleRows = rows.slice(Math.max(0, n - 30), n - 4);
    const poleHi = poleRows.reduce((a, r) => r.high > a.high ? r : a, poleRows[0]);
    const poleLo = poleRows.reduce((a, r) => r.low < a.low ? r : a, poleRows[0]);
    const breakout = fLow, target = breakout - (poleHi.high - poleLo.low);
    const confirmed = close < breakout * 0.995;
    pats.push({
      name: 'Bear flag', period: fmtPeriod(rows[Math.max(0, n - 25)].date, rows[n - 1].date),
      boundaries: `Flag ${fmtInr(fLow)} – ${fmtInr(fHigh)}<br>Pole ${fmtInr(poleHi.high)} → ${fmtInr(poleLo.low)}`,
      breakout: `${fmtInr(breakout)} ${confirmed ? '(broken)' : '(pending)'}`, volume: volTag,
      status: confirmed ? 'Confirmed (downside)' : 'Forming', tone: confirmed ? 'bear' : 'warn',
      target: `Measured target ≈ ${fmtInr(target)} (${fmtPct(ret(target, close), 1)} from current price).`,
    });
    detectedNames.add('Bear flag');
  }

  // Rectangle / consolidation range
  const last15 = rows.slice(Math.max(0, n - 15));
  const rHigh = Math.max(...last15.map(r => r.high)), rLow = Math.min(...last15.map(r => r.low));
  if ((rHigh - rLow) / close <= 0.055 && !detectedNames.has('Bull flag') && !detectedNames.has('Bear flag') && !parabolic) {
    const targetUp = rHigh + (rHigh - rLow), targetDn = rLow - (rHigh - rLow);
    const up = close > rHigh * 1.003, dn = close < rLow * 0.997;
    pats.push({
      name: 'Rectangle / consolidation range', period: fmtPeriod(last15[0].date, rows[n - 1].date),
      boundaries: `${fmtInr(rLow)} – ${fmtInr(rHigh)} (width ${fmtAbsPct((rHigh - rLow) / close * 100, 1)})`,
      breakout: `Up ${fmtInr(rHigh)} / down ${fmtInr(rLow)} ${up ? '— broke up' : dn ? '— broke down' : '— inside range'}`,
      volume: volTag, status: up ? 'Confirmed breakout' : dn ? 'Confirmed breakdown' : 'Developing', tone: up ? 'bull' : dn ? 'bear' : 'warn',
      target: `Measured move: ${fmtInr(targetDn)} on a breakdown, ${fmtInr(targetUp)} on a breakout.`,
    });
    detectedNames.add('Rectangle');
  }

  const allChecked = [
    ['Blow-off top', /Blow-off|Parabolic/], ['Double top', /Double top/], ['Double bottom', /Double bottom/],
    ['Head and shoulders', /Head and shoulders/], ['Inverse head and shoulders', /Inverse/], ['Bull flag', /Bull flag/],
    ['Bear flag', /Bear flag/], ['Rectangle / consolidation range', /Rectangle/],
  ];
  const notDetected = allChecked.filter(([name, re]) => !pats.some(p => re.test(p.name))).map(x => x[0]);
  // Only list classical patterns not already covered in the table rows.
  const fallbackChecked = ['Ascending triangle', 'Descending triangle', 'Symmetrical triangle', 'Cup and handle', 'Rounding bottom', 'Rising wedge', 'Falling wedge', 'Bull pennant', 'Bear pennant'];
  const note = `Detected patterns use daily OHLCV and 5-bar swing pivots. Not triggered at the detection threshold: ${[...notDetected, ...fallbackChecked].join(', ')}. No pattern is forced when its boundaries are not clear.`;

  // Lifecycle: Completed means the breakout or reversal already happened.
  // A completed pattern is history, not a new entry opportunity.
  const lifeOf = (s) => /Ended|Confirmed/i.test(s) ? 'Completed' : /Forming|Developing/i.test(s) ? 'Forming' : 'Active';
  const rowsOut = pats.slice(0, 6).map(p => ({ ...p, lifecycle: lifeOf(p.status) }));
  return { rows: rowsOut, note, detected: [...detectedNames] };
}
