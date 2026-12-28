// Indicator dashboard and multi-timeframe table.
import { fmtInr, fmtNum, fmtPct, fmtAbsPct, fmtDate, fmtMonth, fmtMonthShort, fmtVolShort, fmtInt, round, signed } from './format.js';

function near(a, b, tol = 0.01) { return b && Math.abs(a - b) / b <= tol; }
function vs(close, v) { return (v === null || v === undefined) ? null : (close / v - 1) * 100; }

export function buildIndicatorRows(M) {
  const { close, ema, rsi14, rsiPrev, macd, adx, atr14, atrPct, bb, srsi, supertrend, sdir, vp, volume, daily, last: lastRow } = M;
  const rows = [];
  const tone = (sig, bearTone) => sig === bearTone ? 'bear' : 'bull';
  const ePct = (v) => vs(close, v);

  // 1-6: moving averages
  rows.push({
    name: 'Price vs EMA 9', reading: ema.ema9 !== null ? `${fmtNum(close)} vs ${fmtNum(ema.ema9)} (${fmtPct(ePct(ema.ema9), 1)})` : '—',
    signal: ema.ema9 === null ? 'N/A' : close >= ema.ema9 ? 'Bullish' : 'Bearish', tone: ema.ema9 === null ? 'neu' : close >= ema.ema9 ? 'bull' : 'bear',
    text: ema.ema9 === null ? 'Not enough history for EMA 9.' : close < ema.ema9
      ? `Price is ${fmtAbsPct(ePct(ema.ema9))} below the 9-EMA. ${M.slopes.e9 < 0 ? 'The short-term average is falling and acts as immediate resistance.' : 'The 9-EMA is the first dynamic resistance.'}`
      : `Price is ${fmtAbsPct(ePct(ema.ema9))} above the 9-EMA. ${M.slopes.e9 > 0 ? 'The average is rising and is the first dynamic support.' : 'The 9-EMA is the first dynamic support.'}`,
  });
  if (ema.ema20 !== null && ema.ema21 !== null) {
    const bothAbove = close >= ema.ema20 && close >= ema.ema21, bothBelow = close <= ema.ema20 && close <= ema.ema21;
    rows.push({
      name: 'Price vs EMA 20 / 21', reading: `${fmtNum(close)} vs ${fmtNum(ema.ema20)} / ${fmtNum(ema.ema21)}`,
      signal: bothAbove ? 'Bullish' : bothBelow ? 'Bearish' : 'Mixed', tone: bothAbove ? 'bull' : bothBelow ? 'bear' : 'warn',
      text: bothBelow ? `Price is ${fmtAbsPct(ePct(Math.max(ema.ema20, ema.ema21)))}–${fmtAbsPct(Math.max(Math.abs(ePct(ema.ema20)), Math.abs(ePct(ema.ema21))))} below EMA 20 and EMA 21. Both act as overhead supply.` : bothAbove ? `Price is above EMA 20 and EMA 21. They are the first support cluster on a pullback.` : 'Price is between EMA 20 and EMA 21 — no clean short-term signal. Wait for a close on either side.',
    });
  } else {
    rows.push({ name: 'Price vs EMA 20 / 21', reading: '—', signal: 'N/A', tone: 'neu', text: 'Not enough history for EMA 20/21.' });
  }
  if (ema.ema50 !== null) {
    const above = close >= ema.ema50;
    rows.push({
      name: 'Price vs EMA 50 / SMA 50', reading: `${fmtNum(close)} vs ${fmtNum(ema.ema50)} / ${fmtNum(ema.sma50)}`,
      signal: above ? (close >= (ema.sma50 ?? close) ? 'Bullish' : 'Mixed') : (close <= (ema.sma50 ?? close) ? 'Bearish' : 'Mixed'),
      tone: above ? (close >= (ema.sma50 ?? close) ? 'bull' : 'warn') : (close <= (ema.sma50 ?? close) ? 'bear' : 'warn'),
      text: `Price is ${fmtPct(ePct(ema.ema50), 1)} versus EMA 50 and ${fmtPct(ePct(ema.sma50), 1)} versus SMA 50. ${above ? 'The 50-day averages are medium-term support.' : 'The 50-day averages are medium-term resistance.'} ${M.slopes.e50 < 0 ? 'The 50-EMA is turning down.' : 'The 50-EMA is rising.'}`,
    });
  } else rows.push({ name: 'Price vs EMA 50 / SMA 50', reading: '—', signal: 'N/A', tone: 'neu', text: 'Not enough history for EMA 50/SMA 50.' });
  if (ema.ema100 !== null) {
    const above = close >= ema.ema100;
    rows.push({
      name: 'Price vs EMA 100', reading: `${fmtNum(close)} vs ${fmtNum(ema.ema100)}`, signal: above ? 'Bullish' : 'Bearish', tone: above ? 'bull' : 'bear',
      text: `Price closed ${fmtAbsPct(ePct(ema.ema100))} ${above ? 'above' : 'below'} the 100-EMA (${fmtNum(ema.ema100)}) on ${fmtDate(M.to)}. ${above ? 'This is medium-term support.' : 'This was the last medium-term support before the 200-EMA.'}`,
    });
  } else rows.push({ name: 'Price vs EMA 100', reading: '—', signal: 'N/A', tone: 'neu', text: 'Not enough history for EMA 100.' });
  if (ema.ema200 !== null) {
    const above200 = close >= ema.ema200;
    const aboveSma = ema.sma200 === null ? above200 : close >= ema.sma200;
    const shortTermOk = ema.ema50 === null ? true : close >= ema.ema50;
    rows.push({
      name: 'Price vs EMA 200 / SMA 200', reading: `${fmtNum(close)} vs ${fmtNum(ema.ema200)} / ${fmtNum(ema.sma200)}`,
      signal: above200 && aboveSma ? (shortTermOk ? 'Bullish (long-term)' : 'Bullish (long-term only)') : (!above200 && !aboveSma ? 'Bearish (long-term)' : 'Mixed'),
      tone: above200 && aboveSma ? (shortTermOk ? 'bull' : 'warn') : (!above200 && !aboveSma ? 'bear' : 'warn'),
      text: `Price is ${fmtPct(ePct(ema.ema200), 1)} versus EMA 200 and ${fmtPct(ePct(ema.sma200), 1)} versus SMA 200. Long-term averages lag. ${above200 ? (shortTermOk ? 'They support the primary uptrend.' : 'They do not cancel the short-term weakness.') : 'The long-term trend is damaged.'}`,
    });
  } else rows.push({ name: 'Price vs EMA 200 / SMA 200', reading: '—', signal: 'N/A', tone: 'neu', text: 'Less than 200 sessions of history — the 200-day averages cannot be calculated.' });

  // EMA stack
  {
    const vals = [ema.ema9, ema.ema20, ema.ema21, ema.ema50, ema.ema100, ema.ema200].filter(x => x !== null && x !== undefined);
    const stackUp = vals.length >= 3 && vals.every((v, i) => i === 0 || vals[i - 1] > v);
    const stackDown = vals.length >= 3 && vals.every((v, i) => i === 0 || vals[i - 1] < v);
    let gapNote = '';
    if (ema.ema9 !== null && ema.ema20 !== null) {
      const gap = ema.ema9 - ema.ema20, gapPct = Math.abs(gap) / close * 100;
      if (gap > 0 && gapPct < 1.2) gapNote = `EMA 9 sits only ${fmtInr(gap)} above EMA 20 — a bearish cross is close if price stays weak.`;
      if (gap < 0 && gapPct < 1.2) gapNote = `EMA 9 is only ${fmtInr(Math.abs(gap))} below EMA 20 — a bullish cross is close if price recovers.`;
    }
    rows.push({
      name: 'EMA stack (9/20/21/50/100/200)', reading: vals.map(v => fmtNum(v)).join(' &gt; '),
      signal: stackUp ? 'Fully stacked up' : stackDown ? 'Fully stacked down' : 'Mixed / rolling over', tone: stackUp ? (close >= (ema.ema50 ?? close) ? 'bull' : 'warn') : stackDown ? 'bear' : 'warn',
      text: `Price is above ${M.aboveCount} of ${vals.length} EMAs (EMA ${(M.emaCounts?.aboveList || []).join(', ') || 'none'}) and below ${M.belowCount} (EMA ${(M.emaCounts?.belowList || []).join(', ') || 'none'}). ${gapNote || (stackUp ? 'The averages keep a bullish order.' : stackDown ? 'The averages are in bearish order.' : 'The averages are not in a clean order; trend conviction is low.')}`,
    });
  }

  // RSI
  {
    const rsiArr = M.I.rsi.slice(-15).filter(x => x !== null);
    const maxR = Math.max(...rsiArr), minR = Math.min(...rsiArr);
    const maxIdx = M.I.rsi.lastIndexOf(maxR), minIdx = M.I.rsi.lastIndexOf(minR);
    let signal, tone, extra;
    if (rsi14 >= 70) { signal = 'Overbought'; tone = 'warn'; extra = 'Overbought in a rising stock can stay overbought. Chase risk is high.'; }
    else if (rsi14 <= 30) { signal = rsi14 < rsiPrev ? 'Oversold (bearish)' : 'Oversold'; tone = 'bear'; extra = daily.dir === 'down' ? 'Oversold in a falling stock can stay oversold; it is not a buy signal by itself.' : 'Oversold; watch for a bullish reversal candle.'; }
    else if (rsi14 >= 55) { signal = 'Bullish momentum'; tone = 'bull'; extra = 'Momentum is positive but below the overbought zone.'; }
    else if (rsi14 <= 45) { signal = rsi14 < rsiPrev ? 'Weak momentum' : 'Weak / stabilising'; tone = rsi14 < rsiPrev ? 'bear' : 'warn'; extra = 'Momentum is below the midline.'; }
    else { signal = 'Neutral'; tone = 'neu'; extra = 'Momentum is near the midline — no clear edge.'; }
    const div = M.rsiDivergence === 'bearish' ? 'Bearish divergence: price made a higher high while RSI made a lower high.' : M.rsiDivergence === 'bullish' ? 'Bullish divergence: price made a lower low while RSI made a higher low.' : 'No clear bullish or bearish divergence.';
    const extreme = rsi14 <= 30 && maxR >= 65 ? ` RSI fell from ${maxR.toFixed(2)} (${fmtDate(M.rows[maxIdx].date, false)}) to ${rsi14.toFixed(2)}.` : rsi14 >= 70 && minR <= 40 ? ` RSI rose from ${minR.toFixed(2)} (${fmtDate(M.rows[minIdx].date, false)}) to ${rsi14.toFixed(2)}.` : '';
    rows.push({ name: 'RSI 14', reading: rsi14.toFixed(2), signal, tone, text: `${extreme.trim()}${extreme ? ' ' : ''}${extra} ${div}` });
  }

  // MACD
  {
    let crossNote = M.crossDaysAgo !== null && M.crossDaysAgo <= 5 ? ` A ${M.crossType} crossover occurred ${M.crossDaysAgo === 0 ? 'today' : M.crossDaysAgo === 1 ? 'one session ago' : M.crossDaysAgo + ' sessions ago'}.` : ' No fresh crossover in the last five sessions.';
    rows.push({
      name: 'MACD (12,26,9)', reading: `Line ${macd.line.toFixed(3)} · Signal ${macd.signal.toFixed(3)} · Hist ${signed(macd.hist, 3)}`,
      signal: M.crossType === 'bearish' && M.crossDaysAgo <= 3 ? 'Bearish crossover' : M.crossType === 'bullish' && M.crossDaysAgo <= 3 ? 'Bullish crossover' : macd.line > macd.signal ? 'Bullish' : 'Bearish',
      tone: macd.line > macd.signal ? 'bull' : 'bear',
      text: `The MACD line is ${macd.line > macd.signal ? 'above' : 'below'} its signal line; the histogram is ${signed(macd.hist, 3)} (previous session ${signed(macd.prevHist, 3)}).${crossNote} The line is ${macd.line >= 0 ? 'above' : 'below'} zero.`,
    });
  }

  // ADX
  {
    const up = adx.pdi >= adx.mdi;
    let signal, tone;
    if (adx.adx >= 25) { signal = `Strong ${up ? 'uptrend' : 'downtrend'}`; tone = up ? 'bull' : 'bear'; }
    else if (adx.adx >= 20) { signal = `Developing ${up ? 'uptrend' : 'downtrend'}`; tone = up ? 'bull' : 'warn'; }
    else { signal = 'Weak trend / range'; tone = 'neu'; }
    rows.push({
      name: 'ADX 14 / +DI / −DI', reading: `${adx.adx.toFixed(2)} · +DI ${adx.pdi.toFixed(2)} · −DI ${adx.mdi.toFixed(2)}`, signal, tone,
      text: `${up ? '+DI' : '−DI'} (${Math.max(adx.pdi, adx.mdi).toFixed(2)}) is above ${up ? '−DI' : '+DI'} (${Math.min(adx.pdi, adx.mdi).toFixed(2)}) and ADX is ${adx.adx.toFixed(2)}. ${adx.adx >= 25 ? 'Trend strength is high and points ' + (up ? 'up' : 'down') + '.' : adx.adx < 20 ? 'Trend strength is low; moves may be choppy.' : 'Trend strength is building.'}`,
    });
  }

  // ATR
  {
    const volTone = atrPct >= 6 ? 'warn' : atrPct >= 4 ? 'warn' : 'neu';
    const label = atrPct >= 7 ? 'Extreme volatility' : atrPct >= 4 ? 'High volatility' : atrPct >= 2 ? 'Moderate volatility' : 'Low volatility';
    rows.push({
      name: 'ATR 14', reading: `${atr14.toFixed(2)} (${atrPct.toFixed(2)}% of price)`, signal: label, tone: volTone,
      text: `The average daily range is ${atrPct.toFixed(1)}% of price. A 2×ATR stop distance is about ${fmtInr(2 * atr14)}. ${atrPct >= 6 ? 'With this volatility a stop can be hit by normal noise; size the position smaller.' : 'Size the position so a stop at 1.5–2×ATR fits the risk budget.'}`,
    });
  }

  // Bollinger
  {
    const pos = close > bb.upper ? 'above' : close < bb.lower ? 'below' : close >= bb.mid ? 'upper half' : 'lower half';
    let signal, tone;
    if (close > bb.upper) { signal = 'Above upper band (extended)'; tone = 'warn'; }
    else if (close < bb.lower) { signal = 'Below lower band (oversold / extended)'; tone = 'bear'; }
    else if (close >= bb.mid) { signal = close >= (ema.ema20 ?? close) ? 'Bullish' : 'Upper half'; tone = close >= (ema.ema20 ?? close) ? 'bull' : 'warn'; }
    else { signal = close <= (ema.ema20 ?? close) ? 'Bearish' : 'Lower half'; tone = close <= (ema.ema20 ?? close) ? 'bear' : 'warn'; }
    const widthText = bb.widthPct >= 20 ? 'Wide bands show high volatility; band touches are not reliable support or resistance signals.' : bb.widthPct <= 8 ? 'Narrow bands show compression — a range expansion may follow.' : 'Bands are of normal width.';
    rows.push({
      name: 'Bollinger Bands (20,2)', reading: `Upper ${bb.upper.toFixed(2)} · Mid ${bb.mid.toFixed(2)} · Lower ${bb.lower.toFixed(2)} · Width ${bb.widthPct.toFixed(2)}%`,
      signal, tone, text: `Price is in the ${pos} of the bands (${fmtPct(vs(close, bb.lower), 1)} vs the lower band, ${fmtPct(vs(close, bb.upper), 1)} vs the upper band). ${widthText}`,
    });
  }

  // Stoch RSI
  {
    if (srsi.k !== null && srsi.d !== null) {
      const bull = srsi.k > srsi.d;
      const tone = srsi.k >= 80 ? 'warn' : srsi.k <= 20 ? 'bear' : bull ? 'bull' : 'bear';
      const sig = srsi.k >= 80 ? 'Overbought' : srsi.k <= 20 ? 'Oversold' : bull ? 'Bullish' : 'Bearish';
      rows.push({ name: 'Stochastic RSI (14,14,3,3)', reading: `K ${srsi.k.toFixed(2)} · D ${srsi.d.toFixed(2)}`, signal: sig, tone, text: `K is ${bull ? 'above' : 'below'} D. ${srsi.k >= 80 ? 'Overbought — a pullback is possible.' : srsi.k <= 20 ? 'Oversold — watch for a bullish cross.' : bull ? 'Short-term momentum is turning up.' : 'Short-term momentum is weak.'}` });
    } else rows.push({ name: 'Stochastic RSI (14,14,3,3)', reading: '—', signal: 'N/A', tone: 'neu', text: 'Not enough history.' });
  }

  // OBV
  {
    let signal, tone, text;
    const ret20 = M.ret20 ?? 0;
    if (M.obv20 === null) { signal = 'N/A'; tone = 'neu'; text = 'Not enough history.'; }
    else if (M.obv20 > 0 && ret20 > 0) { signal = 'Confirms uptrend'; tone = 'bull'; text = `OBV rose ${fmtPct(M.obv20, 1)} over 20 sessions while price rose ${fmtPct(ret20, 1)}. Volume flow supports the advance.`; }
    else if (M.obv20 < 0 && ret20 < 0) { signal = 'Confirms downtrend'; tone = 'bear'; text = `OBV fell ${fmtPct(M.obv20, 1)} over 20 sessions while price fell ${fmtPct(ret20, 1)}. Volume flow confirms distribution.`; }
    else if (M.obv20 > 0 && ret20 < 0) { signal = 'Caution — volume/price divergence'; tone = 'warn'; text = `OBV is ${fmtPct(M.obv20, 1)} over 20 sessions while price is ${fmtPct(ret20, 1)}. OBV lags the fall and can be distorted by circuit sessions; do not read it as accumulation.`; }
    else { signal = 'Caution — weak volume flow'; tone = 'warn'; text = `OBV is ${fmtPct(M.obv20, 1)} over 20 sessions while price is ${fmtPct(ret20, 1)}. Volume is not confirming the rise.`; }
    if (M.climax) text += ` A buying-climax day (${fmtVolShort(M.rows[M.climaxInfo.i].volume)}, ${M.climaxInfo.ratio.toFixed(1)}× its 20-day average) was followed by a fall.`;
    rows.push({ name: 'OBV', reading: `${fmtInt(M.obv)} · 20-day change ${fmtPct(M.obv20, 2)}`, signal, tone, text });
  }

  // Supertrend
  {
    const dir = sdir === 1 ? 'up' : 'down';
    const bull = sdir === 1 && close > supertrend;
    rows.push({
      name: 'Supertrend (10,3)', reading: `${supertrend !== null ? supertrend.toFixed(2) : '—'} · direction ${dir.toUpperCase()}`, signal: bull ? 'Bullish' : 'Bearish', tone: bull ? 'bull' : 'bear',
      text: `Supertrend is ${bull ? 'below price — it is a trailing support' : 'above price — it is overhead resistance'} at ${supertrend !== null ? fmtInr(supertrend) : '—'}. A daily close ${bull ? 'below' : 'above'} it flips the signal ${bull ? 'down' : 'up'}.`,
    });
  }

  rows.push({ name: 'VWAP', reading: 'Not available', signal: 'N/A', tone: 'neu', text: 'The NSE MCP serves end-of-day data only, so intraday VWAP cannot be calculated.' });

  // Volume
  {
    const ratio = volume.ratio;
    const upDay = close >= M.rows[M.n - 1].open;
    let signal, tone;
    if (ratio >= 1.5) { signal = 'High volume'; tone = upDay ? 'bull' : 'warn'; }
    else if (ratio <= 0.7) { signal = 'Low volume'; tone = 'warn'; }
    else { signal = 'Normal volume'; tone = 'neu'; }
    let text = `Latest volume ${fmtVolShort(volume.last)} versus the 20-day average of ${fmtVolShort(volume.avg20excl)} (${fmtPct(volume.lastVsAvg, 1)}). 60-day average ${fmtVolShort(volume.avg60)}.`;
    if (ratio <= 0.4 && (M.lowerCircuitToday || M.upperCircuitToday || lastRow.isZero)) text = `Volume was the lowest in recent sessions because the stock was locked at the ${M.lowerCircuitToday ? 'lower' : M.upperCircuitToday ? 'upper' : 'price'} band with trades at one price. Latest ${fmtVolShort(volume.last)} (${fmtPct(volume.lastVsAvg, 1)} vs the 20-day average).`;
    else if (upDay && ratio >= 1.5) text += ' A high-volume up day supports the move.';
    else if (!upDay && ratio >= 1.5) text += ' High-volume selling is a warning.';
    else if (ratio <= 0.7) text += upDay ? ' The rise lacks volume confirmation.' : ' Selling pressure eased, but demand is not visible either.';
    rows.push({ name: 'Volume vs 20-day average', reading: `Latest ${fmtVolShort(volume.last)} vs avg ${fmtVolShort(volume.avg20excl)} (${fmtPct(volume.lastVsAvg, 1)})`, signal, tone, text });
  }
  return rows;
}

export function buildMTF(M) {
  const { monthly, weekly, daily, ema, rsi14, adx, supertrend, sdir, close, hi52, low52, rows } = M;
  const n = M.n;
  const vs = (a, b) => b === null || b === undefined ? null : (a / b - 1) * 100;
  const rowsOut = [];

  // Monthly
  {
    const mo = monthly;
    const seq = mo.closes.map((c, i) => ({ c, key: mo.keys[i] })).slice(-5).map(x => `${fmtNum(x.c)} (${fmtMonthShort(x.key)}${x.key === mo.keys[mo.keys.length - 1] ? ', partial' : ''})`).join(' → ');
    const up = mo.dir === 'up';
    const chipTone = up ? (mo.label.includes('top') ? 'warn' : 'bull') : mo.dir === 'down' ? 'bear' : 'neu';
    const emaParts = [['EMA 9', mo.ema9], ['EMA 12', mo.ema12], ['EMA 24', mo.ema24]].filter(x => x[1] !== null && x[1] !== undefined);
    const emaText = emaParts.map(([k, v]) => `${k} (${fmtNum(v)})`).join(', ');
    const aboveCount = emaParts.filter(([, v]) => close > v).length;
    rowsOut.push({
      tf: 'Monthly', coverage: `${mo.count} monthly candles (${fmtMonth(mo.first.key)} – ${fmtMonth(mo.last.key)}; partial ${fmtMonth(mo.last.key)}). Limited to about 2 years of history.`,
      trend: `<span class="chip ${chipTone}">${up ? (mo.label.includes('top') ? 'Uptrend, top forming' : 'Uptrend') : mo.dir === 'down' ? 'Downtrend' : 'Sideways'}</span> Monthly closes: ${seq}.`,
      ma: emaParts.length ? `Price is ${aboveCount === emaParts.length ? 'above' : aboveCount === 0 ? 'below' : 'mixed versus'} monthly ${emaText}.` : 'Not enough monthly history for the EMAs.',
      read: `Long-term trend is ${up ? 'still up' : 'down'}: price is ${fmtPct(vs(close, mo.ema9), 1)} versus monthly EMA 9 and ${fmtPct(vs(close, mo.ema24), 1)} versus EMA 24. ${up && (mo.lastChange ?? 0) < -5 ? 'The latest month is erasing part of the prior gain — a possible blow-off top.' : ''} The monthly read uses only ${mo.count} candles, so it is not a full multi-year cycle view.`,
    });
  }

  // Weekly
  {
    const wk = weekly;
    const wHighs = (M.I.weekly.slice(-8).map(w => w.high));
    const largest = wk.worst && Math.abs(wk.worst.pct) > 15 && wk.worst.end === wk.last.end;
    const chg = wk.lastChange ?? 0;
    const chipTone = wk.dir === 'up' ? (wk.label.includes('losing') ? 'warn' : 'bull') : wk.dir === 'down' ? 'bear' : 'neu';
    const emaTexts = [];
    const cmp = (label, v) => { if (v === null || v === undefined) return null; return `weekly ${label} (${fmtNum(v)})`; };
    const belowList = [cmp('EMA 9', wk.ema9), cmp('EMA 20', wk.ema20)].filter(Boolean);
    const above50 = wk.ema50 !== null && wk.ema50 !== undefined && close > wk.ema50;
    const maText = `Price is ${close < (wk.ema9 ?? close) ? 'below' : 'above'} weekly EMA 9 (${fmtNum(wk.ema9)}), ${close < (wk.ema20 ?? close) ? 'below' : 'above'} EMA 20 (${fmtNum(wk.ema20)}), and ${fmtPct(vs(close, wk.ema50), 1)} ${above50 ? 'above' : 'below'} EMA 50 (${fmtNum(wk.ema50)}).`;
    rowsOut.push({
      tf: 'Weekly', coverage: `${wk.count} weekly candles (${fmtDate(wk.first.start)} – week of ${fmtDate(wk.last.end)}; current week is ${wk.partial ? 'partial' : 'complete'}).`,
      trend: `<span class="chip ${chipTone}">${wk.label}</span> The week of ${fmtDate(wk.last.end, false)} ${chg >= 0 ? 'rose' : 'fell'} ${fmtAbsPct(chg)} (${fmtNum(wk.count > 1 ? M.I.weekly[wk.count - 2].close : wk.last.close)} → ${fmtNum(wk.last.close)})${wk.partial ? ' week to date' : ''}${largest ? (wk.partial ? ', the largest weekly fall in the two-year data so far (week incomplete)' : ', the largest weekly fall in the two-year data') : ''}. Recent weekly highs: ${wHighs.map(fmtNum).join(' → ')}.`,
      ma: maText,
      read: `The weekly trend is ${wk.dir === 'up' ? 'up' : wk.dir === 'down' ? 'down' : 'sideways'}. Price is ${fmtPct(vs(close, wk.ema9), 1)} versus the 9-week EMA and ${fmtPct(vs(close, wk.ema20), 1)} versus the 20-week EMA. ${wk.partial ? `The week is not complete; a close near ₹${fmtNum(close)} would confirm the weekly signal.` : 'The week is complete.'}`,
    });
  }

  // Daily
  {
    const last15 = rows.slice(Math.max(0, n - 15));
    let hi = last15[0];
    for (const r of last15) if (r.high > hi.high) hi = r;
    const sessions = n - rows.indexOf(hi);
    const chg = (close / hi.high - 1) * 100;
    const above = [], below = [];
    for (const [k, v] of [['EMA 10', ema.ema100], ['EMA 50', ema.ema50], ['EMA 20', ema.ema20], ['EMA 21', ema.ema21], ['EMA 9', ema.ema9], ['EMA 100', ema.ema100], ['EMA 200', ema.ema200]]) {
      if (v === null || v === undefined) continue;
      if (k === 'EMA 10') continue;
      if (close < v) below.push(`${k} (${fmtNum(v)})`); else above.push(`${k} (${fmtNum(v)})`);
    }
    const emaText = `Price is ${below.length ? 'below ' + below.join(', ') : ''}${below.length && above.length ? '; it is ' : ''}${above.length ? 'above ' + above.join(', ') : ''}.`;
    const chipTone = daily.dir === 'up' ? 'bull' : daily.dir === 'down' ? 'bear' : 'neu';
    let trendText = `<span class="chip ${chipTone}">${daily.label}</span> `;
    if (chg <= -1 && sessions <= 12) trendText += `Price fell from ₹${fmtNum(hi.high)} (${fmtDate(hi.date)}) to ₹${fmtNum(close)} (${fmtDate(M.to)}) in ${sessions} sessions (${fmtPct(chg)}).`;
    else trendText += `The last 20 sessions moved ${fmtPct(M.ret20 ?? 0)}; the last 5 sessions moved ${fmtPct(daily.ret5 ?? 0)}.`;
    if (M.circuitDays >= 1) trendText += ` ${M.circuitDaysText}.`;
    rowsOut.push({
      tf: 'Daily', coverage: `${n} daily candles (${fmtDate(M.from)} – ${fmtDate(M.to)}).`, trend: trendText,
      ma: `${emaText} Supertrend ${sdir === 1 ? 'up' : 'down'} at ${supertrend !== null ? fmtNum(supertrend) : '—'}. RSI ${rsi14.toFixed(2)}; ADX ${adx.adx.toFixed(2)} with −DI ${adx.mdi.toFixed(2)} vs +DI ${adx.pdi.toFixed(2)}.`,
      read: `Short-term trend is ${daily.dir === 'up' ? 'up' : daily.dir === 'down' ? 'down' : 'sideways'}. ${daily.dir === 'down' ? 'Buying now is counter-trend while price is still falling.' : 'Look for a confirmed trigger before entering.'}`,
    });
  }

  // Alignment text
  const dirs = { monthly: monthly.dir, weekly: weekly.dir, daily: daily.dir };
  const upTfs = [], downTfs = [];
  for (const [k, v] of Object.entries(dirs)) { if (v === 'up') upTfs.push(k); else if (v === 'down') downTfs.push(k); }
  let alignTone = 'neu', alignText;
  if (daily.dir === 'up' && weekly.dir === 'up' && monthly.dir !== 'down') {
    alignTone = 'bull'; alignText = `<strong>Alignment:</strong> weekly and daily both point up${monthly.dir === 'up' ? '; the monthly trend also points up' : ''}. This is a positive alignment for a long swing trade.`;
  } else if (daily.dir === 'down' && weekly.dir === 'down' && monthly.dir !== 'up') {
    alignTone = 'bear'; alignText = `<strong>Alignment:</strong> weekly and daily both point down${monthly.dir === 'down' ? '; the monthly trend also points down' : ''}. This is a negative alignment for a long swing trade.`;
  } else if (daily.dir === 'down' && weekly.dir === 'down' && monthly.dir === 'up') {
    alignTone = 'bear'; alignText = `<strong>Alignment:</strong> weekly and daily point down; the monthly average is still up. The alignment is negative for a 2–12 week trade: both timeframes that matter are down.`;
  } else if (daily.dir === 'up' && weekly.dir === 'up' && monthly.dir === 'down') {
    alignTone = 'warn'; alignText = `<strong>Alignment:</strong> weekly and daily point up, but the monthly trend is down. Treat this as a counter-trend rally until the monthly trend repairs.`;
  } else if (upTfs.length > downTfs.length) {
    alignTone = 'warn'; alignText = `<strong>Alignment:</strong> mixed. ${upTfs.join(' and ')} point up; ${downTfs.length ? downTfs.join(' and ') + ' point down' : 'no timeframe points down'}. Wait for weekly and daily to agree.`;
  } else if (downTfs.length > upTfs.length) {
    alignTone = 'bear'; alignText = `<strong>Alignment:</strong> mixed. ${downTfs.join(' and ')} point down; ${upTfs.length ? upTfs.join(' and ') + ' point up' : 'no timeframe points up'}. The weight of evidence is negative for a long trade.`;
  } else {
    alignTone = 'neu'; alignText = `<strong>Alignment:</strong> timeframes are mixed (${upTfs.length} up, ${downTfs.length} down). No clear multi-timeframe edge.`;
  }
  alignText += ` <strong>Limitation:</strong> the MCP history covers about 2 years, so the monthly read uses only ${monthly.count} candles and does not assess a full multi-year cycle.`;

  return { rows: rowsOut, alignment: alignText, alignmentTone: alignTone };
}
