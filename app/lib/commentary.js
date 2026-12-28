// Executive summary, market phase, trade-plan copy and revisit conditions.
import { fmtInr, fmtNum, fmtPct, fmtAbsPct, fmtDate, fmtVolShort, fmtInt, round, signed } from './format.js';

function emaList(M) {
  const m = M.ema;
  return [['9', m.ema9], ['20', m.ema20], ['21', m.ema21], ['50', m.ema50], ['100', m.ema100], ['200', m.ema200]].filter(([, v]) => v !== null && v !== undefined);
}
function belowText(M) {
  const close = M.close;
  const vals = emaList(M);
  const below = vals.filter(([, v]) => close < v).map(([k]) => `EMA ${k} (${fmtNum(M.ema['ema' + k])})`);
  const above = vals.filter(([, v]) => close >= v).map(([k]) => `EMA ${k} (${fmtNum(M.ema['ema' + k])})`);
  if (below.length && above.length) return `below ${below.join(', ')} and above ${above.join(', ')}`;
  if (below.length) return `below ${below.join(', ')}`;
  if (above.length) return `above ${above.join(', ')}`;
  return 'near its moving averages';
}

function buildPhase(M) {
  const { close, rows, n, hi52, low52, ema, daily, weekly, monthly, keyLevels, atr14 } = M;
  const dateOf = (i) => fmtDate(rows[Math.max(0, Math.min(n - 1, i))].date);
  const bullets = [];
  const first = rows[0];
  const chg2y = (close / first.close - 1) * 100;
  bullets.push(`<strong>Long-term (${fmtDate(M.from)} – ${fmtDate(M.to)}):</strong> price ${chg2y >= 0 ? 'rose' : 'fell'} from ₹${fmtNum(first.close)} to ₹${fmtNum(close)} (${fmtPct(chg2y)}). The 52-week range is ₹${fmtNum(low52.price)} (${fmtDate(low52.date)}) to ₹${fmtNum(hi52.price)} (${fmtDate(hi52.date)}); 2-year extremes are ₹${fmtNum(M.yearLow.price)} and ₹${fmtNum(M.yearHigh.price)}.`);

  // Recent leg: 90-session low to the highest high after it (or highest high in the window).
  const start90 = Math.max(0, n - 90);
  let loI = start90, hiI = start90;
  for (let i = start90; i < n; i++) if (rows[i].low < rows[loI].low) loI = i;
  let hiAfter = loI;
  for (let i = loI; i < n; i++) if (rows[i].high > rows[hiAfter].high) hiAfter = i;
  for (let i = start90; i < loI; i++) if (rows[i].high > rows[hiAfter].high) hiAfter = i;
  const legPct = (rows[hiAfter].high / rows[loI].low - 1) * 100;
  bullets.push(`<strong>Recent leg:</strong> the lowest low in 90 sessions was ₹${fmtNum(rows[loI].low)} (${dateOf(loI)}); the highest high was ₹${fmtNum(rows[hiAfter].high)} (${dateOf(hiAfter)}) — a ${fmtPct(legPct)} move. Price is now ${fmtPct((close / rows[hiAfter].high - 1) * 100)} below that high.`);

  // Last 10 sessions: biggest moves and heaviest volume.
  const last10 = rows.slice(Math.max(1, n - 10));
  const moves = [];
  for (let i = Math.max(1, n - 10); i < n; i++) moves.push({ i, date: rows[i].date, pct: (rows[i].close / rows[i - 1].close - 1) * 100 });
  moves.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
  const topMoves = moves.slice(0, 3).sort((a, b) => a.i - b.i).map(m => `${fmtDate(m.date, false)} ${fmtPct(m.pct, 1)}`).join('; ');
  const hv = last10.reduce((a, r) => r.volume > a.volume ? r : a, last10[0]);
  const hvPct = M.volume.avg20excl ? (hv.volume / M.volume.avg20excl - 1) * 100 : null;
  bullets.push(`<strong>Last 10 sessions:</strong> the largest moves were ${topMoves}. The heaviest volume was ${fmtVolShort(hv.volume)} on ${fmtDate(hv.date)} (${fmtPct(hvPct, 0)} vs the 20-day average). ${M.circuitDays >= 1 ? M.circuitDaysText + '.' : ''}`);

  // Phase label.
  const pos52 = M.pos52;
  const range20 = daily.range20 ?? ((Math.max(...rows.slice(-20).map(r => r.high)) - Math.min(...rows.slice(-20).map(r => r.low))) / close * 100);
  let label, tone;
  if (daily.dir === 'down' && weekly.dir === 'down') {
    if (M.circuitDays >= 2 || M.ret5 <= -15) { label = 'Markdown — sharp fall' + (M.climax ? ' after a buying climax' : ''); tone = 'bear'; }
    else if (ema.ema50 !== null && close < ema.ema50 && ema.ema200 !== null && close < ema.ema200) { label = 'Markdown (downtrend)'; tone = 'bear'; }
    else if (ema.ema200 !== null && close > ema.ema200) { label = 'Correction within a longer uptrend'; tone = 'warn'; }
    else { label = 'Markdown (downtrend)'; tone = 'bear'; }
  } else if (daily.dir === 'up' && weekly.dir === 'up') {
    if (range20 <= 6) { label = 'Consolidation before continuation'; tone = 'warn'; }
    else if (close >= hi52.price * 0.95) { label = 'Markup (uptrend near highs)'; tone = 'bull'; }
    else { label = 'Markup (uptrend)'; tone = 'bull'; }
  } else if (monthly.dir === 'up' && weekly.dir === 'up' && daily.dir === 'down') {
    label = close > (ema.ema50 ?? close) ? 'Corrective pullback within a primary uptrend' : 'Distribution / deeper correction'; tone = close > (ema.ema50 ?? close) ? 'warn' : 'bear';
  } else if (range20 <= 6) { label = 'Consolidation / range'; tone = 'warn'; }
  else if (pos52 >= 0.8 && daily.dir === 'down') { label = 'Distribution near the top'; tone = 'bear'; }
  else { label = 'Transition / mixed'; tone = 'warn'; }

  // Cross of 50-EMA / 200-EMA in the last 5 sessions.
  const e50 = M.I.ema.e50, e200 = M.I.ema.e200;
  const crosses = [];
  if (n > 6) {
    const i0 = n - 6;
    if (e50[i0] !== null && close < e50[i0] && rows[i0].close >= e50[i0]) crosses.push('lost the 50-EMA');
    if (e50[i0] !== null && close > e50[i0] && rows[i0].close <= e50[i0]) crosses.push('reclaimed the 50-EMA');
    if (e200[i0] !== null && close < e200[i0] && rows[i0].close >= e200[i0]) crosses.push('lost the 200-EMA');
    if (e200[i0] !== null && close > e200[i0] && rows[i0].close <= e200[i0]) crosses.push('reclaimed the 200-EMA');
  }
  const crossText = crosses.length ? ` In the last five sessions price ${crosses.join(' and ')}.` : '';
  const lastSwHi = M.lastSwingHigh || (M.structure.swHi.length ? M.structure.swHi[M.structure.swHi.length - 1] : null);
  const lastSwLo = M.lastSwingLow || (M.structure.swLo.length ? M.structure.swLo[M.structure.swLo.length - 1] : null);
  const d1 = M.zones.filter(z => z.type === 'Demand')[0], s1 = M.zones.filter(z => z.type === 'Supply')[0];
  const read = `<strong>Current phase:</strong> ${label.toLowerCase()}.${crossText} Swing structure shows ${M.structureSummary}${lastSwHi ? `; the latest swing high is ₹${fmtNum(lastSwHi.price)} (${fmtDate(lastSwHi.date)})` : ''}${lastSwLo ? ` and the latest swing low is ₹${fmtNum(lastSwLo.price)} (${fmtDate(lastSwLo.date)})` : ''}. ${d1 ? `The nearest demand zone is ₹${fmtNum(d1.lower)}–${fmtNum(d1.upper)}.` : ''} ${s1 ? `The nearest supply zone is ₹${fmtNum(s1.lower)}–${fmtNum(s1.upper)}.` : ''} The first sign of a change of character to the upside is a daily close above ₹${fmtNum(s1 ? s1.lower : keyLevels.breakout)}; a decisive trend repair needs a close above ₹${fmtNum(keyLevels.breakout)}.`;

  return { label, tone, bullets, read };
}

function buildSummary(M) {
  const { close, symbol, daily, weekly, monthly, ema, rsi14, macd, adx, srsi, atrPct, atr14, vp, volume, hi52, low52, plan, decision, keyLevels } = M;
  const noteTone = M.decisionTone === 'bull' ? 'green' : M.decisionTone === 'warn' ? 'amber' : 'red';
  const fromHigh = (close / hi52.price - 1) * 100;
  const fromLow = (close / low52.price - 1) * 100;
  const symbolHtml = symbol;
  let answerHtml = '';
  if (decision === 'AVOID') {
    const rest = M.circuitDays >= 1
      ? `${M.circuitDaysText}. Price is ${fmtPct(fromHigh)} from the 52-week high (₹${fmtNum(hi52.price)}, ${fmtDate(hi52.date)}), and there is no valid long setup. NO TRADE CURRENTLY.`
      : `Price is ${fmtPct(fromHigh)} from the 52-week high (₹${fmtNum(hi52.price)}, ${fmtDate(hi52.date)}) and the daily trend is ${daily.label.toLowerCase()}. There is no valid long setup and NO TRADE CURRENTLY.`;
    answerHtml = `<strong>Answer: NO — do not buy ${symbolHtml} now. AVOID.</strong> ${rest}`;
  } else if (decision === 'NO TRADE') {
    answerHtml = `<strong>Answer: NO TRADE — do not buy at ${fmtInr(close)}.</strong> The trend, momentum and reward-to-risk do not give a valid low-risk long setup. NO TRADE CURRENTLY.`;
  } else if (decision === 'WAIT FOR PULLBACK') {
    answerHtml = `<strong>Answer: WAIT — do not buy at ${fmtInr(close)}.</strong> The primary trend is up, but the stock is extended and risk-reward at the current price is poor. The actionable plan is a pullback entry in ₹${fmtNum(plan.entryZone[0])}–${fmtNum(plan.entryZone[1])} (reference ${fmtInr(plan.entryRef)}), only after a bullish confirmation candle with volume. A daily close below ₹${fmtNum(plan.entryZone[0])} cancels the pullback idea before entry; the protective stop after entry is ₹${fmtNum(plan.stop)}.`;
  } else if (decision === 'WAIT FOR BREAKOUT') {
    answerHtml = `<strong>Answer: WAIT — do not buy at ${fmtInr(close)}.</strong> Price is below the breakout level ₹${fmtNum(keyLevels.breakout)}. Wait for a daily close above it with volume at least 1.5× the 20-day average. A daily close back below ₹${fmtNum(keyLevels.breakout)} cancels the setup before entry (failed breakout); the protective stop after entry is ₹${fmtNum(plan.stop)}.`;
  } else if (decision === 'BUY ON RETEST') {
    answerHtml = `<strong>Answer: BUY ON RETEST — do not chase at ${fmtInr(close)}.</strong> The breakout above ₹${fmtNum(plan.level)} is confirmed. Buy the retest in ₹${fmtNum(plan.entryZone[0])}–${fmtNum(plan.entryZone[1])} only with a bullish candle and volume. Stop ${fmtInr(plan.stop)}; first target ${fmtInr(plan.targets[0]?.price)}.`;
  } else if (decision === 'BUY NOW') {
    answerHtml = `<strong>Answer: YES — buy ${symbolHtml} at ${fmtInr(close)}.</strong> The entry trigger has occurred with trend and volume support. Stop ${fmtInr(plan.stop)} (risk ${plan.riskPct.toFixed(1)}%). Targets ${plan.targets.map(t => fmtInr(t.price)).join(' / ')}. Do not chase more than 1% above the entry.`;
  } else if (decision === 'HOLD / TRAIL STOP LOSS') {
    answerHtml = `<strong>Answer: HOLD / TRAIL STOP LOSS — do not add at ${fmtInr(close)}.</strong> The uptrend is strong but price is extended. Existing holders trail the stop at ${fmtInr(plan.stop)}; new buyers should wait for a pullback or a fresh breakout.`;
  }

  const bullets = [];
  // 1 Trend
  bullets.push(`<strong>${daily.label}.</strong> Price is ${belowText(M)}. The daily EMA stack is ${M.emaStackUp ? 'bullish' : M.emaStackDown ? 'bearish' : 'mixed'}. Supertrend is ${M.sdir === 1 ? 'up' : 'down'} at ${M.supertrend !== null ? fmtInr(M.supertrend) : '—'}. Weekly trend: ${weekly.label.toLowerCase()}; monthly trend: ${monthly.label.toLowerCase()}.`);

  // 2 Momentum
  const rsiHist = M.I.rsi.slice(-15).filter(x => x !== null);
  const rsiMax = Math.max(...rsiHist), rsiMaxIdx = M.I.rsi.lastIndexOf(rsiMax);
  const rsiSwing = rsiMax >= 65 && rsi14 <= 45 ? `RSI 14 fell from ${rsiMax.toFixed(2)} (${fmtDate(M.rows[rsiMaxIdx].date, false)}) to ${rsi14.toFixed(2)}` : `RSI 14 is ${rsi14.toFixed(2)}`;
  const macdText = M.crossDaysAgo !== null && M.crossDaysAgo <= 5 ? `MACD made a ${M.crossType} crossover ${M.crossDaysAgo === 0 ? 'today' : M.crossDaysAgo === 1 ? 'one session ago' : M.crossDaysAgo + ' sessions ago'}; histogram ${signed(macd.hist, 2)}` : `MACD histogram is ${signed(macd.hist, 2)} (line ${macd.line.toFixed(2)} vs signal ${macd.signal.toFixed(2)})`;
  bullets.push(`<strong>Momentum.</strong> ${rsiSwing}. ${macdText}. ${adx.pdi >= adx.mdi ? '+DI' : '−DI'} (${Math.max(adx.pdi, adx.mdi).toFixed(2)}) is ${adx.pdi >= adx.mdi ? 'above' : 'far above'} ${adx.pdi >= adx.mdi ? '−DI' : '+DI'} (${Math.min(adx.pdi, adx.mdi).toFixed(2)}) with ADX ${adx.adx.toFixed(2)}. Stochastic RSI K ${M.srsi.k?.toFixed(2) ?? '—'} vs D ${M.srsi.d?.toFixed(2) ?? '—'}. ${M.rsiDivergence ? (M.rsiDivergence === 'bearish' ? 'Bearish RSI divergence is present.' : 'Bullish RSI divergence is present.') : 'No clear RSI divergence.'}`);

  // 3 Volume and VP
  let volText = `<strong>Volume and value area.</strong> Latest volume was ${fmtVolShort(volume.last)} (${fmtPct(volume.lastVsAvg, 1)} vs the 20-day average of ${fmtVolShort(volume.avg20excl)}).`;
  if (M.climax && M.climaxInfo) volText += ` The heaviest day in the last 60 sessions was ${fmtVolShort(M.rows[M.climaxInfo.i].volume)} on ${fmtDate(M.climaxInfo.date)} (${M.climaxInfo.ratio.toFixed(1)}× its 20-day average), near the top of the move — a buying climax.`;
  if (M.circuitDays >= 1) volText += ` ${M.circuitDaysText}.`;
  volText += ` The estimated 12-month volume profile has POC ₹${fmtNum(vp.poc)}, VAH ₹${fmtNum(vp.vah)} and VAL ₹${fmtNum(vp.val)}; price is ${close > vp.vah ? 'above VAH in a thin-volume area' : close < vp.poc ? 'below POC' : 'inside the value area'}.`;
  bullets.push(volText);

  // 4 Structure and zones
  const d1 = M.zones.filter(z => z.type === 'Demand')[0], s1 = M.zones.filter(z => z.type === 'Supply')[0];
  bullets.push(`<strong>Market structure.</strong> Price is ${fmtPct(fromHigh)} from the 52-week high (₹${fmtNum(hi52.price)}, ${fmtDate(hi52.date)}) and ${fmtPct(fromLow)} above the 52-week low (₹${fmtNum(low52.price)}, ${fmtDate(low52.date)}). Structure shows ${M.structureSummary}. ${M.phase.label}. ${d1 ? `Nearest demand: ₹${fmtNum(d1.lower)}–${fmtNum(d1.upper)}.` : ''} ${s1 ? `Nearest supply: ₹${fmtNum(s1.lower)}–${fmtNum(s1.upper)}.` : ''}`);

  // 5 Risk / reward
  if (plan) {
    const t1 = plan.targets[0], t2 = plan.targets[1];
    const planRr = t2 ? `Reward-to-risk is ${t1 ? t1.rr.toFixed(1) : '—'}:1 to Target 1${t2 ? ` and ${t2.rr.toFixed(1)}:1 to Target 2` : ''}; the plan needs at least 1.2:1 to Target 1 and 1:2 to Target 2, so ${t1 && t1.rr >= 1.2 && t2.rr >= 2 ? 'both targets pass.' : (!t1 || t1.rr < 1.2 ? 'Target 1 is below its minimum.' : 'Target 2 is below the 1:2 minimum.')}` : '';
    const quickText = M.quickRR !== null && M.quickRR < 1.2 ? 'At the current price the quick-trade reward-to-risk is poor, so do not enter before the plan trigger.' : 'At the current price the plan reward-to-risk is better than a quick trade.';
    bullets.push(`<strong>Risk and reward.</strong> A quick long at ${fmtInr(close)} toward ${fmtInr(M.quickTarget)} with a stop at ${fmtInr(M.quickStop)} gives about ${M.quickRR !== null ? M.quickRR.toFixed(2) + ':1' : '—'} before costs. ${quickText} The ${decision.toLowerCase()} plan uses a reference entry of ${fmtInr(plan.entryRef)}, stop ${fmtInr(plan.stop)} (risk ${fmtInr(plan.risk)}, ${plan.riskPct.toFixed(1)}%) and targets at ${plan.targets.map(t => fmtInr(t.price)).join(' / ')}. ${planRr}`);
  } else {
    bullets.push(`<strong>Risk and reward.</strong> Even a quick trade at ${fmtInr(close)} toward ${fmtInr(M.quickTarget)} with a stop at ${fmtInr(M.quickStop)} gives about ${M.quickRR !== null ? M.quickRR.toFixed(2) + ':1' : '—'} before costs. ${M.quickRR !== null && M.quickRR >= 2 ? 'The reward is adequate, but the setup still lacks a confirmed entry trigger.' : 'That is below the 1:2 minimum.'} ${atrPct >= 4 ? `ATR is ${atrPct.toFixed(1)}% of price, so a stop can slip in normal trading.` : ''} ${M.circuitDays >= 1 ? 'With a locked price band, a stop may not fill at the chosen price.' : ''}`);
  }

  // 6 Market context
  const ci = M.contextInfo;
  if (ci) {
    const day = ci.stockDay;
    bullets.push(`<strong>Market context.</strong> On ${fmtDate(M.to)} the stock moved ${fmtPct(day)} while Nifty 50 moved ${fmtPct(ci.nifty50?.returns?.['1D'])}${ci.sector ? `, ${ci.sector.name} moved ${fmtPct(ci.sector.returns?.['1D'])}` : ''}${ci.size ? ` and ${ci.size.name} moved ${fmtPct(ci.size.returns?.['1D'])}` : ''}. ${ci.stockSpecificNote}`);
  }

  // 7 Decision
  let actionBullet;
  if (plan) actionBullet = `<strong>Decision: ${decision}.</strong> ${plan.trigger} ${plan.invalidation}`;
  else actionBullet = `<strong>Decision: ${decision} — NO TRADE CURRENTLY.</strong> Watch ${d1 ? `₹${fmtNum(d1.lower)}–${fmtNum(d1.upper)}` : 'the nearest demand zone'} as first support and ₹${fmtNum(keyLevels.breakout)} as the level that would repair the trend. Do not buy before a volume-confirmed close above it or a tested reversal at support.`;
  bullets.push(actionBullet);

  return { noteTone, answerHtml, bullets };
}

function buildPlanCopy(M) {
  const { plan, decision, close, keyLevels, zones, atr14, volume, ema, supertrend, sdir, rsi14, adx, hi52, low52, quickRR, quickTarget, quickStop } = M;
  const d1 = zones.filter(z => z.type === 'Demand')[0], s1 = zones.filter(z => z.type === 'Supply')[0];
  const fromHigh = (close / hi52.price - 1) * 100;
  const planRows = [], whyRows = [], revisitBullets = [];
  let setupNote = '', planNote = '';

  if (plan) {
    planRows.push(['Current price (EOD)', fmtInr(close), '']);
    planRows.push(['Decision', decision, M.decisionTone === 'bull' ? 'green' : M.decisionTone === 'warn' ? 'amber' : 'red']);
    planRows.push(['Setup type', plan.setupType, '']);
    planRows.push(['Entry zone', `₹${fmtNum(plan.entryZone[0])} – ₹${fmtNum(plan.entryZone[1])}`, '']);
    planRows.push(['Reference entry', fmtInr(plan.entryRef), '']);
    planRows.push(['Entry trigger', plan.trigger, '']);
    planRows.push([decision === 'HOLD / TRAIL STOP LOSS' ? 'Protective trailing stop (after entry)' : 'Protective stop (after entry, close basis)', fmtInr(plan.stop), '']);
    planRows.push(['Risk per share', `${fmtInr(plan.risk)} (${plan.riskPct.toFixed(2)}%)`, '']);
    plan.targets.forEach((t, i) => planRows.push([`Target ${i + 1}`, `₹${fmtNum(t.price)} · ${fmtPct(t.upsidePct, 1)} · RR ${t.rr.toFixed(1)}`, '']));
    planRows.push(['Holding period', plan.holding, '']);
    if (plan.breakoutFail) planRows.push(['Breakout failure (cancels the setup)', plan.breakoutFail, '']);
    planRows.push(['Setup invalidation', plan.invalidation, '']);

    if (decision === 'WAIT FOR PULLBACK' || decision === 'WAIT FOR BREAKOUT' || decision === 'HOLD / TRAIL STOP LOSS') {
      const riskNow = close - plan.stop;
      const r1 = plan.targets[0] ? plan.targets[0].price - close : null;
      const r2 = plan.targets[1] ? plan.targets[1].price - close : null;
      whyRows.push(['Risk from current price to stop', `${fmtInr(Math.max(0, riskNow))} (${Math.abs(riskNow / close * 100).toFixed(1)}%)`, '']);
      if (r1 !== null) whyRows.push(['Reward to Target 1', `${fmtInr(r1)} (RR at current price ${riskNow > 0 ? (r1 / riskNow).toFixed(2) : '—'})`, '']);
      if (r2 !== null) whyRows.push(['Reward to Target 2', `${fmtInr(r2)} (RR at current price ${riskNow > 0 ? (r2 / riskNow).toFixed(2) : '—'})`, '']);
      whyRows.push(['Minimum required', '1:2 (prefer 1:2.5+)', '']);
      whyRows.push(['Plan reward:risk at reference entry', plan.targets.map(t => `Target ${plan.targets.indexOf(t) + 1} ${t.rr.toFixed(1)}:1`).join(' · '), '']);
      setupNote = `<strong>NO TRADE CURRENTLY at ${fmtInr(close)}.</strong> The setup is ${M.setupStatus.toLowerCase()}. ${decision === 'HOLD / TRAIL STOP LOSS' ? `Existing holders can trail the stop at ${fmtInr(plan.stop)}; new buyers should not chase.` : `Do not buy before the entry trigger occurs in ${fmtInr(plan.entryZone[0])}–${fmtInr(plan.entryZone[1])} and is confirmed by price and volume.`}`;
      planNote = `<strong>${decision} at ${fmtInr(close)}.</strong> ${M.decisionReasonShort} The plan is conditional: wait for the trigger, then use the stated stop.`;
    } else {
      whyRows.push(['Risk at entry', `${fmtInr(plan.risk)} per share (${plan.riskPct.toFixed(2)}% of entry)`, '']);
      whyRows.push(['Reward to Target 1', plan.targets[0] ? `${fmtInr(plan.targets[0].price - plan.entryRef)} (RR ${plan.targets[0].rr.toFixed(1)}:1)` : '—', '']);
      whyRows.push(['Reward to Target 2', plan.targets[1] ? `${fmtInr(plan.targets[1].price - plan.entryRef)} (RR ${plan.targets[1].rr.toFixed(1)}:1)` : '—', '']);
      whyRows.push(['Minimum required', '1:2 (prefer 1:2.5+)', '']);
      setupNote = `<strong>${decision} at ${fmtInr(close)}.</strong> ${plan.trigger} ${plan.invalidation}`;
      planNote = `<strong>${decision} at ${fmtInr(close)}.</strong> ${M.decisionReasonShort}`;
    }
  } else {
    setupNote = `<strong>NO TRADE CURRENTLY at ${fmtInr(close)}.</strong> No long setup is confirmed. ${decision === 'AVOID' ? 'The trend and momentum are against a long trade.' : 'The evidence does not meet the entry rules.'} Protect capital first.`;
    planNote = `<strong>No entry, stop loss or target is issued because there is no valid long setup.</strong> The conditions below are for watching only. They are not buy signals until they occur and are confirmed.`;

    whyRows.push(['Decision', decision, M.decisionTone === 'bull' ? 'green' : 'red']);
    if (M.circuitDays >= 1) whyRows.push(['Circuit session(s)', M.circuitDaysText, 'red']);
    whyRows.push(['Distance from 52-week high', `${fmtPct(fromHigh)} (high ₹${fmtNum(hi52.price)}, ${fmtDate(hi52.date)})`, 'red']);
    whyRows.push(['Daily trend', `${M.daily.label} · daily EMA stack ${M.emaStackUp ? 'up' : M.emaStackDown ? 'down' : 'mixed'}`, '']);
    whyRows.push(['ADX / −DI vs +DI', `${adx.adx.toFixed(2)} · −DI ${adx.mdi.toFixed(2)} vs +DI ${adx.pdi.toFixed(2)}`, adx.mdi > adx.pdi ? 'red' : 'green']);
    whyRows.push(['RSI 14', `${rsi14.toFixed(2)}`, rsi14 < 40 ? 'red' : rsi14 > 65 ? 'amber' : '']);
    whyRows.push(['ATR 14 (% of price)', `${M.atr14.toFixed(2)} (${M.atrPct.toFixed(2)}% per day)`, M.atrPct >= 5 ? 'red' : '']);
    whyRows.push(['Quick-trade RR (to ' + fmtInr(quickTarget) + ', stop ' + fmtInr(quickStop) + ')', `≈ ${quickRR !== null ? quickRR.toFixed(2) : '—'} : 1`, quickRR !== null && quickRR >= 2 ? 'green' : 'red']);

    const volNeed = fmtVolShort(volume.avg20excl * 1.5);
    const firstSup = d1 ? `₹${fmtNum(d1.lower)}–${fmtNum(d1.upper)}` : 'the nearest demand zone';
    revisitBullets.push(`<strong>Condition 1 — base and reclaim (preferred).</strong> Let the stock trade freely and form a base or higher low above ${firstSup}. Then a daily close above ₹${fmtNum(keyLevels.breakout)} on volume of at least 1.5× the 20-day average (about ${volNeed}) would mark a trend repair. A stop below the higher low would then be required. First reference levels above that: ₹${fmtNum(s1 ? s1.lower : hi52.price)}–${fmtNum(s1 ? s1.upper : hi52.price)}.`);
    const d2 = zones.filter(z => z.type === 'Demand')[1];
    if (d2) revisitBullets.push(`<strong>Condition 2 — deeper demand zone.</strong> If selling continues into ₹${fmtNum(d2.lower)}–${fmtNum(d2.upper)}, watch for a high-volume reversal candle and a higher low. A stop below ₹${fmtNum(round(d2.lower - Math.max(0.35 * atr14, d2.lower * 0.01), 2))} would be required. This is a counter-trend watch level, not an entry now.`);
    revisitBullets.push(`<strong>Condition 3 — what cancels the bearish view.</strong> A daily close above ₹${fmtNum(s1 ? s1.lower : keyLevels.breakout)} is the first sign of a pause; a close above ₹${fmtNum(keyLevels.breakout)} repairs the trend; a close above the 52-week high ₹${fmtNum(hi52.price)} returns the stock to new highs. Until then, any bounce is a counter-trend move inside a ${M.daily.dir === 'down' ? 'downtrend' : 'weak structure'}.`);
    revisitBullets.push(`<strong>For existing holders.</strong> ${M.daily.dir === 'down' ? `The technical view does not support averaging down. Price is ${fmtPct((close / (ema.ema50 ?? close) - 1) * 100)} versus the 50-EMA${M.supertrend !== null ? ` and the Supertrend (${M.supertrend > close ? 'resistance' : 'support'}) is at ${fmtInr(M.supertrend)}` : ''}. ${M.circuitDays >= 1 ? 'With a locked price band, exit liquidity can vanish — plan for this risk.' : 'Use a stop and reduce risk rather than averaging down.'}` : 'Trail a stop below the 20-day EMA or the latest swing low and avoid adding until the trend is confirmed again.'}`);
  }
  return { planRows, whyRows, revisitBullets, setupNote, planNote };
}

export function buildCommentary(M) {
  M.phase = buildPhase(M);
  M.summary = buildSummary(M);
  const pc = buildPlanCopy(M);
  M.planRows = pc.planRows; M.whyRows = pc.whyRows; M.revisitBullets = pc.revisitBullets; M.setupNote = pc.setupNote; M.planNote = pc.planNote;
}
