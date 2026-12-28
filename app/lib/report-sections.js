// HTML sections shared by the app preview and the downloadable report.
import { fmtInr, fmtNum, fmtPct, fmtVolShort, fmtDate, fmtInt, esc, round, signed } from './format.js';
import { buildPriceSvg, buildRsiSvg, buildMacdSvg, buildVolumeSvg, buildVpSvg } from './report-charts.js';

const chip = (text, tone) => `<span class="chip ${tone || 'neu'}">${text}</span>`;
const GREEN_RED = (v) => v === null || v === undefined ? '' : v > 0 ? 'green' : v < 0 ? 'red' : '';

function renderSummary(M) {
  return `<section id="summary">
  <h2>Executive summary</h2>
  <div class="note ${M.summary.noteTone}">${M.summary.answerHtml}</div>
  <ul>
    ${M.summary.bullets.map(b => `<li>${b}</li>`).join('\n    ')}
  </ul>
</section>`;
}

function renderIndicators(M) {
  const rows = M.indicatorRows.map(r => `<tr><td><strong>${r.name}</strong></td><td class="num">${r.reading}</td><td>${chip(r.signal, r.tone)}</td><td>${r.text}</td></tr>`).join('');
  return `<section id="ind">
  <h2>Indicator dashboard</h2>
  <p class="muted">All readings are calculated from NSE EOD data up to ${fmtDate(M.to)}. RSI, ADX and ATR use Wilder smoothing. Actual values, not estimates.</p>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Indicator</th><th>Reading</th><th>Signal</th><th>Interpretation</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
</section>`;
}

function renderCharts(M) {
  return `<section id="charts">
  <h2>Charts</h2>
  <div class="chartbox">
    <div class="legend">
      <strong style="color:#e6edf7">Price with EMAs (last ${M.chart.dates.length} sessions)</strong>
      <label><input type="checkbox" checked onchange="toggleSeries('ln-ema9',this.checked)"><span class="sw" style="background:#f59e0b"></span>EMA 9</label>
      <label><input type="checkbox" checked onchange="toggleSeries('ln-ema20',this.checked)"><span class="sw" style="background:#38bdf8"></span>EMA 20</label>
      <label><input type="checkbox" checked onchange="toggleSeries('ln-ema50',this.checked)"><span class="sw" style="background:#a78bfa"></span>EMA 50</label>
      <label><input type="checkbox" checked onchange="toggleSeries('ln-ema200',this.checked)"><span class="sw" style="background:#e2e8f0"></span>EMA 200</label>
      <span>Zones: green = demand, red = supply</span>
    </div>
    <div class="readout" id="readout">Hover over the price chart to read daily values.</div>
    <div class="chart-scroll">${buildPriceSvg(M)}</div>
  </div>
  <div class="chartbox">
    <div class="legend"><strong style="color:#e6edf7">RSI 14</strong><span>70 overbought · 50 midline · 30 oversold</span></div>
    <div class="chart-scroll">${buildRsiSvg(M)}</div>
  </div>
  <div class="chartbox">
    <div class="legend"><strong style="color:#e6edf7">MACD (12, 26, 9)</strong><span><span class="sw" style="background:#38bdf8"></span> MACD</span><span><span class="sw" style="background:#f59e0b"></span> Signal</span><span>Histogram green/red</span></div>
    <div class="chart-scroll">${buildMacdSvg(M)}</div>
  </div>
  <div class="chartbox">
    <div class="legend"><strong style="color:#e6edf7">Volume with 20-day average</strong><span>Green = up day · Red = down day</span></div>
    <div class="chart-scroll">${buildVolumeSvg(M)}</div>
  </div>
  <div class="chartbox">
    <div class="legend"><strong style="color:#e6edf7">Volume Profile — estimated</strong><span>POC ₹${M.vp.poc.toFixed(2)} · VAH ₹${M.vp.vah.toFixed(2)} · VAL ₹${M.vp.val.toFixed(2)} · price ₹${fmtNum(M.close)}</span></div>
    <div class="chart-scroll">${buildVpSvg(M)}</div>
  </div>
  <p class="muted">Support, resistance and zones are drawn from actual swing highs and lows in the 2-year daily series plus moving-average, Supertrend and estimated volume-profile confluences. The price chart shows the last ${M.chart.dates.length} sessions; EMA 200 uses data from before that window. Volume Profile is an estimate from daily OHLCV only — it is not exchange volume-at-price.</p>
</section>`;
}

function renderMtf(M) {
  const rows = M.mtf.rows.map(r => `<tr><td><strong>${r.tf}</strong><br><span class='muted'>${r.coverage}</span></td><td>${r.trend}</td><td>${r.ma}</td><td>${r.read}</td></tr>`).join('');
  return `<details id="mtf" open>
  <summary>Multi-timeframe analysis (monthly · weekly · daily)</summary>
  <div class="tbl-wrap"><table>
    <thead><tr><th style="width:22%">Timeframe &amp; coverage</th><th style="width:26%">Trend &amp; structure</th><th style="width:24%">Moving averages / momentum</th><th>Read</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  <p class="note">${M.mtf.alignment}</p>
</details>`;
}

function renderStructure(M) {
  const patternRows = M.patterns.rows.length
    ? M.patterns.rows.map(p => {
      const done = p.lifecycle === 'Completed';
      const lifeNote = done ? ' Completed — the breakout or reversal has already happened, so this is not a new entry opportunity.' : p.lifecycle === 'Forming' ? ' Still forming — no entry until the breakout confirms.' : ' Active.';
      return `<tr><td><strong>${p.name}</strong></td><td>${p.period}</td><td class="num">${p.boundaries}</td><td class="num">${p.breakout}</td><td>${p.volume}</td><td>${chip(p.status, done ? 'neu' : p.tone)}${lifeNote} ${p.target}</td></tr>`;
    }).join('')
    : `<tr><td><strong>No clear classical chart pattern</strong></td><td>—</td><td>—</td><td>—</td><td>—</td><td>${chip('Not present', 'neu')} Price structure is ${M.daily.label.toLowerCase()}; no measured pattern target is issued.</td></tr>`;
  const candleRows = M.candles.length
    ? M.candles.map(c => {
      const bear = c.zeroRange || c.patterns.some(p => /Shooting|Bearish|Dark Cloud|Evening/.test(p));
      const bull = c.patterns.some(p => /Bullish|Hammer|Piercing|Morning/.test(p));
      const tone = bear ? 'bear' : bull ? 'bull' : 'neu';
      const label = bear ? 'Bearish' : bull ? 'Bullish' : 'Neutral';
      const vol = c.volVsAvgPct === null ? fmtVolShort(c.volume) : `${fmtVolShort(c.volume)} (${fmtPct(c.volVsAvgPct, 0)} vs 20-day avg)`;
      return `<tr><td>${fmtDate(c.date)}</td><td><strong>${c.patterns.join(' + ')}</strong></td><td class="num">${c.low.toFixed(2)} – ${c.high.toFixed(2)}</td><td>${chip(label, tone)}</td><td class="num">${vol}</td><td>${c.note}</td></tr>`;
    }).join('')
    : `<tr><td colspan="6" class="muted">No major candlestick pattern was detected in the last 15 sessions.</td></tr>`;
  return `<details id="structure" open>
  <summary>Price action, market structure and chart patterns</summary>
  <h3>Market phase</h3>
  <ul>
    ${M.phase.bullets.map(b => `<li>${b}</li>`).join('\n    ')}
  </ul>
  <p>${M.phase.read}</p>
  <h3>Chart patterns</h3>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Pattern</th><th>Formation period</th><th>Boundaries</th><th>Breakout level</th><th>Volume confirmation</th><th>Status / target</th></tr></thead>
    <tbody>${patternRows}</tbody>
  </table></div>
  <p class="muted">${M.patterns.note}</p>
  <h3>Candlestick patterns (last 15 sessions)</h3>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Date</th><th>Pattern</th><th>Price range</th><th>Direction</th><th>Volume</th><th>Note</th></tr></thead>
    <tbody>${candleRows}</tbody>
  </table></div>
  <p class="muted">${M.candleNote}</p>
</details>`;
}

function renderZones(M) {
  const zoneRows = M.zones.map(z => `<tr><td><strong>${z.id}</strong></td><td>${chip(z.type, z.type === 'Demand' ? 'bull' : 'bear')}</td><td class="num">${z.lower.toFixed(2)} – ${z.upper.toFixed(2)}</td><td>${z.tf}</td><td>${z.strength}</td><td>${z.status}</td><td class="muted">${z.note}</td></tr>`).join('');
  const srRows = M.srRows.map(r => `<tr><td>${r[0]}</td><td class="num">${r[1]}</td><td>${r[2]}</td></tr>`).join('');
  return `<details id="zones" open>
  <summary>Demand and supply zones, support and resistance</summary>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Zone</th><th>Type</th><th>Range (₹)</th><th>Timeframe</th><th>Strength</th><th>Status</th><th>Evidence</th></tr></thead>
    <tbody>${zoneRows}</tbody>
  </table></div>
  <h3>Support and resistance</h3>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Level</th><th>Price range (₹)</th><th>Type / evidence</th></tr></thead>
    <tbody>${srRows}</tbody>
  </table></div>
  <p class="muted">Zones are built from actual swing highs and lows in the daily series, with moving averages, Supertrend, Bollinger Bands, corporate-action reference prices and the estimated volume profile as confluences. Status "Fresh" means price has not revisited the zone since it formed; "Tested" counts separate visits. The volume profile is estimated from daily OHLCV only.</p>
</details>`;
}

function renderSetup(M) {
  const rows = M.setupRows.map(r => `<tr><td>${r[0]}</td><td>${chip(r[1][0], r[1][1])}</td><td>${r[2]}</td></tr>`).join('');
  const tone = M.decisionTone === 'bull' ? 'green' : M.decisionTone === 'warn' ? 'amber' : 'red';
  return `<details id="setup" open>
  <summary>Swing trading setup check (2–12 weeks)</summary>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Setup type</th><th>Status</th><th>Evidence</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  <div class="note ${tone}">${M.setupNote}</div>
</details>`;
}

function renderPlan(M) {
  const tone = M.decisionTone === 'bull' ? 'green' : M.decisionTone === 'warn' ? 'amber' : 'red';
  const kv = (rows) => rows.map(r => `<div class="kv"><span>${r[0]}</span><b class="${r[2] || ''}">${r[1]}</b></div>`).join('');
  let boxes = '', after = '';
  if (M.plan) {
    const wait = ['WAIT FOR PULLBACK', 'WAIT FOR BREAKOUT', 'BUY ON RETEST', 'HOLD / TRAIL STOP LOSS'].includes(M.decision);
    const title2 = wait ? 'Why not buy now?' : 'Risk and reward check';
    let para;
    if (M.decision === 'WAIT FOR BREAKOUT') para = `Entering before the volume-confirmed breakout is a guess. Price is still below the trigger, so the setup is not confirmed. Wait for a daily close above the trigger in ${fmtInr(M.plan.entryZone[0])}–${fmtInr(M.plan.entryZone[1])} with the required volume. Risk no more than 1% of capital per trade; position size = risk budget ÷ ${fmtInr(M.plan.risk)}.`;
    else if (M.decision === 'BUY ON RETEST') para = `Chasing the breakout before the retest gives a worse entry and a wider stop. Wait for price to hold above the breakout level and print the reversal candle in ${fmtInr(M.plan.entryZone[0])}–${fmtInr(M.plan.entryZone[1])} with volume. Risk no more than 1% of capital per trade; position size = risk budget ÷ ${fmtInr(M.plan.risk)}.`;
    else if (M.decision === 'HOLD / TRAIL STOP LOSS') para = `This plan is for existing holders only. A new buyer at the current price takes the same risk without the cushion of an existing position. Risk no more than 1% of capital per trade; position size = risk budget ÷ ${fmtInr(M.plan.risk)}.`;
    else if (M.decision === 'BUY NOW') para = `The entry trigger has occurred. Risk per share is ${fmtInr(M.plan.risk)} (${M.plan.riskPct.toFixed(2)}% of entry). Risk no more than 1% of capital per trade; position size = risk budget ÷ ${fmtInr(M.plan.risk)}. Do not chase more than 1% above the reference entry.`;
    else para = `Buying at the current price does not give the plan's reward-to-risk. The entry is conditional: wait for the trigger in ${fmtInr(M.plan.entryZone[0])}–${fmtInr(M.plan.entryZone[1])} and require price and volume confirmation. Risk no more than 1% of capital per trade; position size = risk budget ÷ ${fmtInr(M.plan.risk)}.`;
    boxes = `<div class="plan">
    <div class="box">
      <h3 style="margin-top:0">Setup parameters (reference entry ${fmtInr(M.plan.entryRef)})</h3>
      ${kv(M.planRows)}
    </div>
    <div class="box">
      <h3 style="margin-top:0">${title2}</h3>
      ${kv(M.whyRows)}
      <p class="muted" style="margin-top:10px">${para}</p>
    </div>
  </div>`;
    if (M.management) {
      after = `<h3>Trade management</h3>
  <ul>
    <li><strong>Initial stop and sizing.</strong> ${M.management.initial}</li>
    <li><strong>Partial profit booking.</strong> ${M.management.partial}</li>
    <li><strong>Trailing stop.</strong> ${M.management.trail}</li>
    <li><strong>Early exit.</strong> ${M.management.early}</li>
    <li><strong>Setup invalidation.</strong> ${M.management.invalidation}</li>
  </ul>`;
    }
  } else {
    const params = [
      ['Current price (EOD)', fmtInr(M.close), ''],
      ['Decision', M.decision, tone === 'red' ? 'red' : tone === 'green' ? 'green' : 'amber'],
      ['Setup type', 'None — no valid long setup', ''],
      ['Entry zone', 'None', ''], ['Entry trigger', 'None', ''], ['Stop loss', 'None', ''], ['Targets', 'None', ''],
      ['Risk-reward', 'Not applicable', ''], ['Holding period', '2–12 weeks when a setup appears', ''], ['Invalidation', 'Not applicable — no setup', ''],
    ];
    boxes = `<div class="plan">
    <div class="box">
      <h3 style="margin-top:0">Setup parameters</h3>
      ${kv(params)}
    </div>
    <div class="box">
      <h3 style="margin-top:0">Why not buy now?</h3>
      ${kv(M.whyRows)}
      <p class="muted" style="margin-top:10px">A low RSI or a large fall does not create a swing setup. Swing longs need a base, a higher low and a reclaim of resistance with volume — none of that is confirmed yet. Protect capital first.</p>
    </div>
  </div>
  <h3>Revisit conditions (watch only)</h3>
  <ul>
    ${M.revisitBullets.map(b => `<li>${b}</li>`).join('\n    ')}
  </ul>`;
  }
  return `<details id="plan" open>
  <summary>${M.planHeading}</summary>
  <div class="note ${tone}">${M.planNote}</div>
  ${boxes}
  ${after}
</details>`;
}

function retCell(v) {
  return `<td class="num ${GREEN_RED(v)}">${fmtPct(v)}</td>`;
}

function renderContext(M) {
  const C = M.contextInfo;
  const rows = C.indexRows.map(r => `<tr><td>${r.isStock ? `<strong>${esc(r.label)}</strong>` : esc(r.label)}</td><td class="num">${fmtNum(r.close)}</td>${retCell(r.returns['1D'])}${retCell(r.returns['1W'])}${retCell(r.returns['1M'])}${retCell(r.returns['3M'])}${retCell(r.returns['6M'])}${retCell(r.returns['1Y'])}</tr>`).join('');
  return `<details id="context" open>
  <summary>Market context and relative strength (${fmtDate(M.to)})</summary>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Index / metric</th><th>Close</th><th>1D</th><th>1W</th><th>1M</th><th>3M</th><th>6M</th><th>1Y</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  ${C.moversNote ? `<p class="muted">${C.moversNote}</p>` : ''}
  <p class="muted">${C.contextSource}</p>
  <h3>Relative strength</h3>
  <ul>
    ${C.rsBullets.map(b => `<li>${b}</li>`).join('\n    ')}
  </ul>
  <h3>Broader market (${fmtDate(M.to)})</h3>
  <ul>
    ${C.marketBullets.map(b => `<li>${b}</li>`).join('\n    ')}
  </ul>
  <p><strong>Read:</strong> ${C.marketRead}</p>
</details>`;
}

function ratingRange(total) {
  if (total >= 9) return '9.0–10 = Exceptional';
  if (total >= 8) return '8.0–8.9 = Strong';
  if (total >= 7) return '7.0–7.9 = Good';
  if (total >= 6) return '6.0–6.9 = Developing';
  if (total >= 5) return '5.0–5.9 = Weak';
  return 'Below 5.0 = Unfavourable';
}

function renderRating(M) {
  const R = M.rating;
  const rows = R.rows.map(r => `<tr><td>${r[0]}</td><td class="num">${r[1]}%</td><td class="num">${r[2].toFixed(1)}</td><td class="num">${(r[1] / 100 * r[2]).toFixed(2)}</td><td>${r[3]}</td></tr>`).join('');
  const adjRow = R.adjustment && R.adjustment < 0
    ? `<tr><td><strong>Entry-condition adjustment</strong></td><td class="num">—</td><td class="num">—</td><td class="num">${R.adjustment.toFixed(2)}</td><td>The indicator-weighted score is ${R.rawTotal.toFixed(2)}. It is capped at ${R.cap.toFixed(1)} because the decision is ${M.decision}: no confirmed low-risk entry exists. Strong indicators do not make a poor entry a buy.</td></tr>`
    : '';
  return `<details id="rating" open>
  <summary>Technical rating out of 10</summary>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Component</th><th>Weight</th><th>Score /10</th><th>Weighted</th><th>Reason</th></tr></thead>
    <tbody>
      ${rows}
      ${adjRow}
      <tr style="background:#0e1b30"><td><strong>Total</strong></td><td class="num"><strong>100%</strong></td><td class="num"><strong>${R.total.toFixed(2)}</strong></td><td class="num"><strong>${R.total.toFixed(2)}</strong></td><td><strong>${chip(`${R.total.toFixed(1)} / 10 — ${R.label}`, R.tone)} ${ratingRange(R.total)}. A high rating does not automatically mean BUY; the setup must also be confirmed.</strong></td></tr>
    </tbody>
  </table></div>
</details>`;
}

function renderData(M) {
  const dataRows = M.dataRows.map(r => `<tr><td><strong>${r.dataset}</strong></td><td>${chip(r.status, r.statusTone)}</td><td>${r.coverage}</td><td>${r.latest}</td><td>${r.quality}</td><td>${r.note}</td></tr>`).join('');
  const checkRows = M.checkRows.map(r => `<tr><td>${r.name}</td><td>${chip(r.result, r.tone)}</td><td>${r.evidence}</td></tr>`).join('');
  return `<details id="data">
  <summary>Data sources, limitations and calculation assumptions</summary>
  <h3>Data availability checklist</h3>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Dataset</th><th>Status</th><th>Coverage</th><th>Latest</th><th>Quality</th><th>Limitations / notes</th></tr></thead>
    <tbody>${dataRows}</tbody>
  </table></div>
  <h3>Sources</h3>
  <ul>
    ${M.sourcesList.map(s => `<li>${s}</li>`).join('\n    ')}
  </ul>
  <h3>Calculation assumptions</h3>
  <ul>
    ${M.assumptionsList.map(s => `<li>${s}</li>`).join('\n    ')}
  </ul>
  <h3>Final validation checklist</h3>
  <div class="tbl-wrap"><table>
    <thead><tr><th>Check</th><th>Result</th><th>Evidence</th></tr></thead>
    <tbody>${checkRows}</tbody>
  </table></div>
  <div class="note">${M.missingNote}</div>
</details>`;
}

export function renderSections(M) {
  return [renderSummary(M), renderIndicators(M), renderCharts(M), renderMtf(M), renderStructure(M), renderZones(M), renderSetup(M), renderPlan(M), renderContext(M), renderRating(M), renderData(M)].join('\n\n');
}
