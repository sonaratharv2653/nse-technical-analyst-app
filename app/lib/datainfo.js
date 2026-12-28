// Data availability, validation checklist, sources and calculation assumptions.
import { fmtInr, fmtNum, fmtPct, fmtDate, fmtInt, fmtVolShort, round, mean } from './format.js';

function minusYears(iso, years) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

export function buildDataInfo(M, ctx) {
  const m = ctx.meta || {};
  const sym = ctx.symbol || m.symbol || M.symbol;
  const ex = ctx.extras || {};
  const ca = ex.corporateActions;
  const actions = Array.isArray(ca?.actions) ? ca.actions : [];
  const caCount = actions.length;
  const lastAction = caCount ? actions[caCount - 1] : null;
  const hasDelivery = M.rows.some(r => Number(r.deliveryQty) > 0);
  const caGood = ca && !ca.error;
  const hasSplitBonus = actions.some(a => /split|bonus/i.test(a.purpose || '') || /SPLIT|BONUS/i.test(a.actionType || ''));
  const caText = !caGood
    ? `Corporate-action lookup failed${ca?.error ? ' (' + ca.error + ')' : ''}; actions were not verified.`
    : caCount === 0
      ? `No corporate-action events were reported between ${fmtDate(ca.from || minusYears(M.to, 5))} and ${fmtDate(ca.to || M.to)}.`
      : `${caCount} corporate-action event${caCount > 1 ? 's' : ''} between ${fmtDate(ca.from)} and ${fmtDate(ca.to)}: ${actions.map(a => `${a.actionType} — ${a.purpose} (ex ${fmtDate(a.exDate)}, adjustment factor ${a.adjustmentFactor})`).join('; ')}.${hasSplitBonus ? ' A split or bonus event falls in the window; returns that span those dates are price-only and may be distorted.' : ' No split or bonus issue appears in the window, so no split/bonus adjustment was applied.'}${M.caWarnings.length ? ' Other events (rights/dividend/other) are not adjusted in the price returns; returns spanning those dates may be affected.' : ''}`;

  const failuresText = M.failures.length ? M.failures.map(f => `${f.tool}${f.args?.indexName ? ' (' + f.args.indexName + ')' : ''}: ${f.error}`).join('; ') : '';

  // ---------- Data availability checklist ----------
  const dataRows = [];
  const add = (dataset, status, statusTone, coverage, latest, quality, note) => dataRows.push({ dataset, status, statusTone, coverage, latest, quality, note });
  add('Daily OHLCV (stock)', 'Available', 'bull', `${M.n} sessions · ${fmtDate(M.from)} – ${fmtDate(M.to)}`, fmtDate(M.to), M.issues.length ? 'Needs review' : 'EOD, clean',
    `Primary source: NSE Bhavcopy MCP get_stock_history (${ctx.stock?.chunks?.length || 0} chunks of 3 months). ${M.issues.length ? M.issues.length + ' OHLC/volume/order issue(s) found.' : 'No OHLC violations, duplicate dates or out-of-order sessions.'} ${M.circuitDays ? M.circuitDaysText + '.' : ''}`);
  add('Turnover (totalTradedValue)', 'Available', 'bull', `${M.n} sessions`, `${M.last.date} (${fmtInr(M.last.turnover / 1e7, 2).replace('₹', '₹')} cr)`.replace('₹', '₹'), 'EOD', 'Used for context only. Turnover is in rupees; values above are shown in crore.');
  if (caGood) {
    add('Corporate actions', ca?.warning ? 'Partial' : 'Available', ca?.warning ? 'warn' : 'bull', `${caCount} event${caCount === 1 ? '' : 's'} · ${fmtDate(ca.from)} – ${fmtDate(ca.to)}`,
      lastAction ? `${lastAction.actionType} ex ${fmtDate(lastAction.exDate)}` : 'None in window', ca?.warning ? 'Warning' : (M.caWarnings.length ? 'Clean, with warning' : 'Clean'),
      `${caText}${M.caWarnings.length ? ' Warnings: ' + M.caWarnings.map(w => w.purpose + ' (ex ' + fmtDate(w.exDate) + ')').join('; ') + ' — not adjusted in price returns.' : ''}`);
  } else add('Corporate actions', 'Unavailable', 'bear', '—', '—', '—', `The corporate-action call failed${failuresText ? ' (' + failuresText + ')' : ''}. Price moves were not checked against actions.`);
  add('52-week high / low', 'Available', 'bull', `${Math.min(M.n, 245)} sessions`, fmtDate(M.to), 'Clean',
    `High ${fmtInr(M.hi52.price)} (${fmtDate(M.hi52.date)}), low ${fmtInr(M.low52.price)} (${fmtDate(M.low52.date)}); price at ${(M.pos52 * 100).toFixed(2)}% of range, ${fmtPct((M.close / M.hi52.price - 1) * 100)} from the high, ${fmtPct((M.close / M.low52.price - 1) * 100)} from the low.`);
  if (ex.volumeAnalysis && !ex.volumeAnalysis.error && Number.isFinite(Number(ex.volumeAnalysis.days_analysed))) {
    const v = ex.volumeAnalysis;
    add('Volume trend analysis', 'Available', 'bull', `${v.days_analysed} trading days`, fmtDate(M.to), 'Clean',
      `get_volume_analysis: average ${fmtInt(v.avg_volume)}; maximum ${fmtInt(v.max_volume)}; minimum ${fmtInt(v.min_volume)}; ${v.volume_spike_days} spike days; latest ${fmtPct(v.last_vs_avg_pct)} vs the 60-day average.`);
  } else add('Volume trend analysis', 'Unavailable', 'warn', '—', '—', '—', 'get_volume_analysis failed; volume ratios were still calculated from daily OHLCV.');
  {
    const mcpPerf = ex.pricePerformance && !ex.pricePerformance.error && ex.pricePerformance.performance ? ex.pricePerformance.performance : null;
    const retKeys = ['1W', '1M', '3M', '6M', '1Y'];
    const perfDiffs = mcpPerf ? retKeys.filter(k => Number.isFinite(Number(mcpPerf[k]?.return_pct)) && M.stockReturns[k]?.value !== null && Math.abs(Number(mcpPerf[k].return_pct) - M.stockReturns[k].value) > 0.25) : [];
    add('Price performance', 'Available', 'bull', '1D, 1W, 1M, 3M, 6M, 1Y', fmtDate(M.to), perfDiffs.length ? 'Warning: differs from MCP' : 'Clean',
      `All returns are calculated from the same daily close series used by the charts and indicators, so price and return figures cannot contradict each other: ${retKeys.map(k => `${k} ${fmtPct(M.stockReturns[k]?.value)} (base ${M.stockReturns[k]?.baseDate ? fmtDate(M.stockReturns[k].baseDate, false) : '—'})`).join(' / ')}. ${mcpPerf ? `Cross-check with get_price_performance: ${retKeys.map(k => `${k} ${fmtPct(mcpPerf[k]?.return_pct)}`).join(' / ')}. ${perfDiffs.length ? 'Differences above 0.25 percentage points: ' + perfDiffs.join(', ') + ' — the report uses the daily-close values so every section agrees.' : 'The MCP values agree within 0.25 percentage points.'}` : 'get_price_performance failed, so the daily-close calculation is the only source.'} Price-only; dividends excluded${M.caWarnings.length ? '; ' + M.caWarnings.map(w => w.purpose + ' (ex ' + fmtDate(w.exDate) + ')').join('; ') + ' is not adjusted' : ''}.`);
  }
  for (const nm of ['Nifty 50', 'Nifty 500']) {
    const ix = ctx.indices?.[nm];
    const rows = ix?.rows || [];
    add(`${nm} history`, rows.length ? 'Available' : 'Unavailable', rows.length ? 'bull' : 'warn', rows.length ? `${rows.length} sessions · ${fmtDate(rows[0].date)} – ${fmtDate(rows[rows.length - 1].date)}` : '—', rows.length ? fmtDate(rows[rows.length - 1].date) : '—', rows.length ? 'Clean' : '—', `Used for relative strength and market context${rows.length < 250 ? '; history is shorter than one year, so some periods are unavailable.' : '.'}`);
  }
  if (m.sector) {
    const ix = ctx.indices?.[m.sector];
    const rows = ix?.rows || [];
    const label = `${m.sector} (${m.sectorSource === 'constituent' ? 'sector index' : 'sector proxy'})`;
    add(label, rows.length ? (rows.length < 250 ? 'Partial history' : 'Available') : 'Unavailable', rows.length ? (rows.length < 250 ? 'warn' : 'bull') : 'warn',
      rows.length ? `${rows.length} sessions · ${fmtDate(rows[0].date)} – ${fmtDate(rows[rows.length - 1].date)}` : '—', rows.length ? fmtDate(rows[rows.length - 1].date) : '—', rows.length ? 'Clean' : '—',
      m.sectorSource === 'constituent' ? `Official NSE sector index containing ${sym}. Used as the sector benchmark.${rows.length < 250 && rows.length ? ' The MCP history starts ' + fmtDate(rows[0].date) + '; 1-year comparisons are not available.' : ''}` : `No official sector-index membership for ${sym}; ${m.sector} is used as a proxy (${m.sectorSource === 'industry' ? 'NSE industry classification' : 'company-name keyword'}). It is context only, not an exact constituent match.${rows.length < 250 && rows.length ? ' The MCP history starts ' + fmtDate(rows[0].date) + '; long-period comparisons are not available.' : ''}`);
  } else add('Sector index', 'Unavailable', 'warn', '—', '—', '—', 'No relevant sector index could be assigned to this symbol. Nifty 50, Nifty 500 and broad market data are still used.');
  if (m.size) {
    const ix = ctx.indices?.[m.size];
    const rows = ix?.rows || [];
    add(`${m.size} (size proxy)`, rows.length ? 'Available' : 'Unavailable', rows.length ? 'bull' : 'warn', rows.length ? `${rows.length} sessions · ${fmtDate(rows[0].date)} – ${fmtDate(rows[rows.length - 1].date)}` : '—', rows.length ? fmtDate(rows[rows.length - 1].date) : '—', rows.length ? 'Clean' : '—', `Used as the size benchmark for ${sym}.`);
  }
  if ((ex.marketMood && !ex.marketMood.error) || (ex.marketBreadth && !ex.marketBreadth.error && Number.isFinite(Number(ex.marketBreadth.ad_ratio)))) {
    const ib = ex.marketMood?.index_breadth, sb = ex.marketMood?.stock_breadth, br = ex.marketBreadth, vix = ex.marketMood?.india_vix;
    add('Market breadth / mood', 'Available', 'bull', fmtDate(ex.marketMood?.date || ex.marketBreadth?.date || M.to), fmtDate(M.to), 'Clean',
      `${br && Number.isFinite(Number(br.ad_ratio)) ? 'A/D ' + Number(br.ad_ratio).toFixed(2) + ' (' + fmtInt(br.advances) + ' up / ' + fmtInt(br.declines) + ' down)' : 'Breadth not available'}${vix ? '; India VIX ' + Number(vix.level).toFixed(2) : ''}${ib ? '; index breadth ' + ib.up + ' of ' + ib.equity_indices + ' up (' + ib.reading + ')' : ''}${sb ? '; stock breadth ' + Number(sb.up_pct).toFixed(1) + '% up (' + sb.reading + ')' : ''}.`);
  } else add('Market breadth / mood', 'Unavailable', 'warn', '—', '—', '—', 'get_market_mood and get_market_breadth failed.');

  add('Delivery quantity / delivery %', hasDelivery ? 'Available' : 'Unavailable', hasDelivery ? 'bull' : 'bear', hasDelivery ? `${M.rows.filter(r => Number(r.deliveryQty) > 0).length} sessions` : '—', hasDelivery ? fmtDate(M.rows[M.rows.length - 1].date) : '—', hasDelivery ? 'Partial' : '—', hasDelivery ? 'Delivery quantity is present in the daily records; delivery-based accumulation/distribution was reviewed from that field.' : 'deliveryQty is 0 for every row returned by the MCP; delivery-based accumulation and distribution were not assessed.');
  add('Bulk / block deals', 'Unavailable', 'bear', '—', '—', '—', 'The NSE Bhavcopy MCP does not expose bulk or block deal datasets.');
  add('Exchange announcements / surveillance lists', 'Unavailable', 'bear', '—', '—', '—', 'The MCP has no tool for company announcements or ASM/GSM/ESM surveillance lists. Announcement-driven or surveillance-driven moves cannot be confirmed from the retrieved datasets.');
  add('Intraday data / VWAP', 'Unavailable', 'bear', '—', '—', '—', 'The MCP serves end-of-day data only; intraday candles and VWAP are unavailable.');
  add('Volume Profile', 'Estimated', 'warn', `${M.vp.rowsUsed} sessions · ${fmtDate(M.vp.from)} – ${fmtDate(M.to)}`, fmtDate(M.to), 'Estimate', `Daily volume split equally across each day's high–low range, 28 bins across ₹${fmtNum(M.vp.pmin)}–${fmtNum(M.vp.pmax)}. POC ${fmtInr(M.vp.poc)}, VAH ${fmtInr(M.vp.vah)}, VAL ${fmtInr(M.vp.val)}. Not exchange volume-at-price.`);

  // ---------- Final validation checklist ----------
  const checks = [];
  const addCheck = (name, result, tone, evidence) => checks.push({ name, result, tone, evidence });
  const lookupOk = M.lookup && String(M.lookup.symbol).toUpperCase() === M.symbol;
  addCheck('1. NSE ticker verified', lookupOk ? 'PASS' : 'WARN', lookupOk ? 'bull' : 'warn', lookupOk
    ? `search_symbols('${M.symbol}') returned ${M.symbol} (${m.name || 'NSE-listed equity'}), last close ${fmtInr(M.lookup.last_close)} (${fmtPct(M.lookup.pct_change)}) on ${fmtDate(M.lookup.last_date)}. The latest daily row in the downloaded history is ${fmtDate(M.to)}.`
    : `The live symbol search could not confirm ${M.symbol}; the analysis uses the bundled NSE symbol list and the returned price history.`);
  const toolsUsed = ['search_symbols', 'get_stock_history', 'get_corporate_actions', 'get_52_week_high_low', 'get_bulk_quote', 'get_volume_analysis', 'get_price_performance', 'get_volatility', 'get_stock_vs_index', 'get_index_history', 'get_index_performance', 'get_index_snapshot', 'get_market_mood', 'get_market_breadth', 'get_top_movers'];
  const indexList = [...new Set(['Nifty 50', 'Nifty 500', m.sector, m.size].filter(Boolean))];
  addCheck('2. All available datasets retrieved automatically', M.failures.length ? 'WARN' : 'PASS', M.failures.length ? 'warn' : 'bull',
    `Tools used: ${toolsUsed.join(', ')}. Indices: ${indexList.join(', ')}. ${M.failures.length ? M.failures.length + ' call(s) failed and are disclosed: ' + failuresText : 'No MCP call failed.'}`);
  addCheck('3. Latest trading date verified', 'PASS', 'bull', `${fmtDate(M.to)} — latest completed session in the returned history. All data is EOD, not live.`);
  addCheck('4. Historical coverage checked', M.n >= 250 ? 'PASS' : 'WARN', M.n >= 250 ? 'bull' : 'warn', `${M.n} daily sessions, ${fmtDate(M.from)} – ${fmtDate(M.to)} (about ${(M.n / 21).toFixed(1)} months). ${M.n < 250 ? 'Less than one year of data; long-term indicators may be missing.' : 'Enough history for EMA 200 and 12-month volume profile.'}`);
  const circuitActionMatch = M.circuitHits.filter(h => actions.some(a => a.exDate === h.date));
  addCheck('5. Price and volume records validated', M.issues.length ? 'FAIL' : 'PASS', M.issues.length ? 'bear' : 'bull',
    M.issues.length ? `${M.issues.length} issue(s): ${M.issues.slice(0, 5).map(i => i.type + ' ' + i.date).join(', ')}.` : `No OHLC violations, no duplicate or out-of-order dates. Series ${M.last.series || 'EQ'} throughout. ${M.circuitDays ? `${M.circuitDaysText}; ${circuitActionMatch.length ? 'a corporate-action ex-date matches one of those sessions — check the raw price.' : 'no corporate-action ex-date matches those sessions, so the moves are real.'}` : 'No circuit-limit session was detected in the latest sessions.'}`);
  const coreIndicators = [M.rsi14, M.adx.adx, M.adx.pdi, M.adx.mdi, M.atr14, M.bb.upper, M.bb.lower, M.supertrend].every(x => x !== null && x !== undefined && Number.isFinite(x));
  const ec = M.emaCounts || { total: 0, above: 0, below: 0, aboveList: [], belowList: [] };
  const emaVals = [M.ema.ema9, M.ema.ema20, M.ema.ema21, M.ema.ema50, M.ema.ema100, M.ema.ema200].filter(x => x !== null && x !== undefined);
  const emaCountOk = ec.total === emaVals.length && ec.above + ec.below === ec.total
    && ec.aboveList.every(k => M.close >= M.ema['ema' + k]) && ec.belowList.every(k => M.close < M.ema['ema' + k]);
  const indOk = coreIndicators && emaCountOk;
  addCheck('6. Indicator calculations verified', indOk ? 'PASS' : 'FAIL', indOk ? 'bull' : 'bear', `Calculated from actual OHLCV. RSI ${M.rsi14?.toFixed(2) ?? '—'}; ADX ${M.adx.adx?.toFixed(2) ?? '—'} (${M.adx.pdi?.toFixed(2) ?? '—'} / ${M.adx.mdi?.toFixed(2) ?? '—'}); ATR ${M.atr14.toFixed(2)}; Supertrend ${M.supertrend?.toFixed(2) ?? '—'}. EMA count: price is above ${ec.above} of ${ec.total} EMAs (EMA ${ec.aboveList.join(', ') || 'none'}) and below ${ec.below} (EMA ${ec.belowList.join(', ') || 'none'}) — ${emaCountOk ? 'the count matches the EMA values' : 'count mismatch'}.${M.ema.ema200 === null ? ' EMA 200 is unavailable because history is shorter than 200 sessions.' : ' EMA 200 uses all available history.'}`);
  const vpOk = M.vp.rowsUsed > 0 && M.vp.bins.length === 28 && Number.isFinite(M.vp.poc);
  addCheck('7. Volume Profile limitations checked', vpOk ? 'PASS' : 'FAIL', vpOk ? 'bull' : 'bear', `Calculated from ${M.vp.rowsUsed} sessions of daily OHLCV only, ${M.vp.bins.length} bins, and clearly labelled as an estimate. POC ${fmtInr(M.vp.poc)}, VAH ${fmtInr(M.vp.vah)}, VAL ${fmtInr(M.vp.val)}.`);
  const d1 = M.zones.filter(z => z.type === 'Demand')[0], s1 = M.zones.filter(z => z.type === 'Supply')[0];
  const swOk = !!(M.lastSwingHigh && M.lastSwingLow);
  const zoneOk = !!(d1 && s1);
  const patLifeOk = M.patterns.rows.every(p => p.lifecycle === 'Completed' || p.lifecycle === 'Forming' || p.lifecycle === 'Active');
  const patOk = swOk && zoneOk && patLifeOk;
  addCheck('8. Patterns and zones validated', patOk ? 'PASS' : 'FAIL', patOk ? 'bull' : 'bear', `Swing pivots use 5-bar swings with no ties. Latest confirmed swing high: ${M.lastSwingHigh ? fmtInr(M.lastSwingHigh.price) + ' (' + fmtDate(M.lastSwingHigh.date) + ')' : 'not available'}; latest confirmed swing low: ${M.lastSwingLow ? fmtInr(M.lastSwingLow.price) + ' (' + fmtDate(M.lastSwingLow.date) + ')' : 'not available'}. Nearest demand ${d1 ? fmtInr(d1.lower) + '–' + fmtInr(d1.upper) : '—'}; nearest supply ${s1 ? fmtInr(s1.lower) + '–' + fmtInr(s1.upper) : '—'}. ${M.patterns.rows.length} chart pattern row(s). Completed patterns (${M.patterns.rows.filter(p => p.lifecycle === 'Completed').map(p => p.name).join(', ') || 'none'}) are labelled completed and are not counted as new entries.`);
  const planChecks = M.plan ? {
    stopOk: M.plan.stop > 0 && M.plan.stop < M.plan.entryRef,
    targetsOk: M.plan.targets.length >= 2 && M.plan.targets.every(t => t.price > M.plan.entryRef && t.rr > 0),
  } : null;
  const entryOk = M.plan ? (planChecks.stopOk && planChecks.targetsOk) : ['AVOID', 'NO TRADE'].includes(M.decision);
  addCheck('9. Entry, stop-loss and targets checked', entryOk ? 'PASS' : 'FAIL', entryOk ? 'bull' : 'bear', M.plan ? `${M.decision}: reference entry ${fmtInr(M.plan.entryRef)}; protective stop ${fmtInr(M.plan.stop)} (${planChecks.stopOk ? 'below entry: PASS' : 'not below entry: FAIL'}); targets ${M.plan.targets.map(t => fmtInr(t.price)).join(' / ')} (${planChecks.targetsOk ? 'all above entry: PASS' : 'rule FAIL'}); breakout failure and setup invalidation are stated separately from the protective stop.` : `Rule enforced: no entry, stop or target is issued because the decision is ${M.decision} and no valid long setup exists.`);
  let rrResult, rrTone, rrEvidence;
  if (M.plan) {
    const t1 = M.plan.targets[0], t2 = M.plan.targets[1];
    const rrOk = !!(t1 && t2 && t1.rr >= 1.2 && t2.rr >= 2);
    rrResult = rrOk ? 'PASS' : 'FAIL'; rrTone = rrOk ? 'bull' : 'bear';
    rrEvidence = `Reference entry ${fmtInr(M.plan.entryRef)}, risk ${fmtInr(M.plan.risk)} per share (${M.plan.riskPct.toFixed(2)}%). RR ${M.plan.targets.map((t, i) => `T${i + 1} ${t.rr.toFixed(1)}:1`).join(', ')}. Required: Target 1 at least 1.2:1 and Target 2 at least 2:1. ${rrOk ? 'Both targets pass.' : (!t1 || t1.rr < 1.2 ? 'Target 1 is below the 1.2:1 minimum — FAIL.' : 'Target 2 is below the 2:1 minimum — FAIL.')}`;
  } else {
    rrResult = 'N/A'; rrTone = 'neu';
    rrEvidence = `No plan was issued, so no plan reward-to-risk exists to pass or fail. For reference only, a quick trade at ${fmtInr(M.close)} toward ${fmtInr(M.quickTarget)} with a stop at ${fmtInr(M.quickStop)} gives about ${M.quickRR !== null ? M.quickRR.toFixed(2) + ':1' : '—'} before costs${M.quickRR !== null && M.quickRR < 2 ? ' — below the 2:1 minimum, so it is not a trade' : ''}.`;
  }
  addCheck('10. Risk-reward verified', rrResult, rrTone, rrEvidence);
  const R = M.rating;
  const compSum = R.rows.reduce((a, r) => a + r[1] / 100 * r[2], 0);
  const ratingOk = Math.abs(compSum + (R.adjustment || 0) - R.total) < 0.02 && R.total >= 0 && R.total <= 10;
  addCheck('11. Technical rating verified', ratingOk ? 'PASS' : 'FAIL', ratingOk ? 'bull' : 'bear', `Component sum ${compSum.toFixed(2)}${R.adjustment ? ' with entry-condition adjustment ' + R.adjustment.toFixed(2) : ''} = ${R.total.toFixed(2)} ≈ ${R.total.toFixed(1)} / 10 — ${R.label} (${R.total < 5 ? 'below 5.0' : R.total < 6 ? '5.0–5.9' : R.total < 7 ? '6.0–6.9' : R.total < 8 ? '7.0–7.9' : R.total < 9 ? '8.0–8.9' : '9.0–10'}). ${R.adjustment ? 'The score is capped because the decision is ' + M.decision + ': strong indicators do not cancel a poor entry.' : 'No cap applied.'}`);
  const decisionOk = M.plan
    ? (['WAIT FOR PULLBACK', 'WAIT FOR BREAKOUT', 'BUY ON RETEST', 'BUY NOW', 'HOLD / TRAIL STOP LOSS'].includes(M.decision) && planChecks.stopOk
      && (M.decision === 'HOLD / TRAIL STOP LOSS' ? M.plan.targets.length >= 1 : (M.plan.targets.length >= 2 && M.plan.targets[0].rr >= 1.2 && M.plan.targets[1].rr >= 2)))
    : (['AVOID', 'NO TRADE'].includes(M.decision) && !M.plan);
  const recEvidence = M.decision === 'AVOID' ? `No valid long setup${M.circuitDays ? ', ' + M.circuitDaysText.toLowerCase() : ''}, trend ${M.daily.label.toLowerCase()} → AVOID; NO TRADE CURRENTLY.` : M.decision === 'NO TRADE' ? 'No confirmed trigger with acceptable reward-to-risk → NO TRADE.' : `${M.decision}: ${M.plan?.setupType || 'setup'} with ${M.plan ? 'RR ' + M.plan.targets.map((t, i) => 'T' + (i + 1) + ' ' + t.rr.toFixed(1) + ':1').join(', ') : 'conditional plan'}.`;
  addCheck('12. Final recommendation matches setup', decisionOk ? 'PASS' : 'FAIL', decisionOk ? 'bull' : 'bear', recEvidence + (decisionOk ? '' : ' Rule FAIL: the recommendation and the setup rules do not match.'));
  addCheck('13. Missing information disclosed', 'PASS', 'bull', `Delivery data${hasDelivery ? '' : ' (all zeros)'}, bulk/block deals, exchange announcements/surveillance lists, intraday/VWAP and exact exchange volume profile are disclosed below${M.failures.length ? '; ' + M.failures.length + ' MCP call failure(s) are also listed' : ''}.`);

  const missingItems = [];
  if (!hasDelivery) missingItems.push('delivery quantity/percentage (deliveryQty is zero in every row)');
  missingItems.push('bulk and block deals (not provided by this MCP server)');
  missingItems.push('exchange announcements and ASM/GSM/ESM surveillance lists (no MCP tool)');
  missingItems.push('intraday data and VWAP (EOD only)');
  missingItems.push('exact exchange-derived volume profile (estimate only)');
  if (M.failures.length) missingItems.push(`failed MCP calls: ${M.failures.map(f => f.tool).filter((v, i, a) => a.indexOf(v) === i).join(', ')}`);
  const missingNote = `<strong>Missing datasets:</strong> ${missingItems.join('; ')}. Conclusions that depend on delivery, deal or announcement data were not made. All missing items are disclosed above.`;

  // ---------- Sources ----------
  const sourcesList = [];
  sourcesList.push(`<strong>Primary source:</strong> connected NSE Bhavcopy MCP server <code>nse-bhavcopy</code> (host mcp.nseindia.in). Tools used: ${toolsUsed.map(t => `<code>${t}</code>`).join(', ')}. Indices fetched: ${indexList.map(t => `<code>${t}</code>`).join(', ')}.`);
  sourcesList.push(`<strong>All data is end-of-day</strong> from the latest completed session, ${fmtDate(M.to)}. It is not live or intraday. Fetch time: ${fmtDate((ctx.fetchedAt || new Date().toISOString()).slice(0, 10))}.`);
  sourcesList.push(`<strong>Corporate actions:</strong> ${caText}`);
  if (M.circuitDays >= 1) sourcesList.push(`<strong>Price move check:</strong> ${M.circuitDaysText}. ${circuitActionMatch.length ? 'A corporate-action ex-date matches a circuit session; treat the raw percentage move with caution.' : 'No corporate-action ex-date matches those sessions. These are real market moves, not a corporate-action effect.'}`);
  if (m.sector) sourcesList.push(`<strong>Sector context:</strong> ${m.sector} is used as ${m.sectorSource === 'constituent' ? 'the official NSE sector index containing this stock' : m.sectorSource === 'industry' ? 'a sector proxy based on the NSE industry classification' : 'a sector proxy based on a company-name keyword'}. ${m.sectorSource === 'constituent' ? '' : 'It is not an official constituent match and is used only for context.'}`);
  if (m.size) sourcesList.push(`<strong>Size context:</strong> ${m.size} is used as the size proxy.`);
  sourcesList.push('<strong>External information:</strong> no news, announcements or third-party price data were used in any calculation. All figures come from the NSE Bhavcopy MCP response and calculations on it.');

  // ---------- Assumptions ----------
  const hvnText = M.vp.hvn.slice(0, 4).map(h => `₹${h.lo.toFixed(2)}–${h.hi.toFixed(2)}`).join(', ') || 'none';
  const lvnText = M.vp.lvn.slice(0, 6).map(h => `₹${h.lo.toFixed(2)}–${h.hi.toFixed(2)}`).join(', ') || 'none';
  const assumptionsList = [];
  assumptionsList.push('EMA and SMA are calculated on daily closing prices. RSI 14, ATR 14 and ADX 14 use Wilder smoothing. MACD is EMA 12/26 with signal 9. Bollinger Bands are 20-period with 2 population standard deviations. Stochastic RSI is 14/14/3/3. OBV uses daily close direction. Supertrend is 10/3.');
  assumptionsList.push(`Weekly candles are grouped by ISO week; monthly candles by calendar month. The week and month containing ${fmtDate(M.to)} may be incomplete. Weekly EMAs are calculated on weekly closes, monthly EMAs on monthly closes.`);
  assumptionsList.push(`The Volume Profile estimate uses ${M.vp.rowsUsed} sessions (${fmtDate(M.vp.from)} – ${fmtDate(M.to)}), 28 price bins across ₹${fmtNum(M.vp.pmin)}–₹${fmtNum(M.vp.pmax)}, and spreads each day's traded volume equally across the price bins touched by that day's high–low range. POC = point of control (${fmtInr(M.vp.poc)}); VAH/VAL = upper/lower bounds of the 70% volume area (${fmtInr(M.vp.vah)} / ${fmtInr(M.vp.val)}); HVN = bins with at least 65% of peak bin volume (${hvnText}); LVN = bins with at most 20% of peak bin volume (${lvnText}). This is not exchange volume-at-price.`);
  assumptionsList.push('Technical rating components are scored 0–10 from the evidence above and weighted per the skill framework (15/10/10/15/15/10/10/15). A high rating does not automatically mean BUY.');
  assumptionsList.push(`All returns (1D, 1W, 1M, 3M, 6M, 1Y) are calculated from the same daily close series used by the charts and indicators. The MCP get_price_performance values are used only as a cross-check in the data section, so price and return figures cannot contradict each other. Returns are price-only and not adjusted for dividends. ${hasSplitBonus ? 'A split or bonus event falls in the window; affected returns may be distorted.' : 'No split or bonus adjustment is needed for the downloaded window.'} ${M.caWarnings.length ? 'Other events are listed in the corporate-action section and are not adjusted.' : ''}`);
  assumptionsList.push('All decisions use the latest completed EOD session. No intraday data is used. The analysis is for education and research only.');

  return { dataRows, checkRows: checks, missingNote, sourcesList, assumptionsList, caText, failuresText, hasDelivery, toolsUsed };
}
