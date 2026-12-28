// Full self-contained HTML report document (preview + download use this exact string).
import { fmtInr, fmtPct, fmtNum, fmtDate, fmtVolShort, esc } from './format.js';
import { REPORT_CSS, buildReportJs } from './report-style.js';
import { renderSections } from './report-sections.js';

function toneColor(tone) { return tone === 'bull' ? 'green' : tone === 'warn' ? 'amber' : tone === 'bear' ? 'red' : ''; }
function verdictClass(tone) { return tone === 'bull' ? ' green' : tone === 'warn' ? ' amber' : ''; }
function ratingCardRange(total) {
  if (total >= 9) return '9.0–10';
  if (total >= 8) return '8.0–8.9';
  if (total >= 7) return '7.0–7.9';
  if (total >= 6) return '6.0–6.9';
  if (total >= 5) return '5.0–5.9';
  return 'below 5.0';
}

function shortCompany(name) {
  let s = String(name || '').trim();
  s = s.replace(/\s+Limited\.?$/i, ' Ltd').replace(/\s+Ltd\.?$/i, ' Ltd');
  return s;
}

function trendCard(M) {
  const m = M.monthly.dir, w = M.weekly.dir, d = M.daily.dir;
  if (d === 'up' && w === 'up' && m === 'up') return { v: 'Uptrend', tone: 'bull', s: 'Monthly, weekly and daily all up' };
  if (d === 'up' && w === 'up' && m !== 'up') return { v: 'Uptrend (counter-trend)', tone: 'warn', s: 'Daily and weekly up; monthly still down' };
  if (d === 'down' && w === 'up' && m === 'up') return { v: 'Uptrend · Pullback', tone: 'warn', s: 'Monthly & weekly up; daily corrective' };
  if (d === 'down' && w === 'up') return { v: 'Pullback · mixed', tone: 'warn', s: 'Weekly up, monthly down; daily pullback' };
  if (d === 'down' && w === 'down' && m === 'up') return { v: 'Downtrend (short term)', tone: 'bear', s: 'Daily and weekly down; monthly still up' };
  if (d === 'down' && w === 'down' && m !== 'up') return { v: 'Downtrend', tone: 'bear', s: `Monthly ${M.monthly.label.toLowerCase()}, weekly and daily down` };
  if (d === 'up' && w === 'down') return { v: 'Rebound in a downtrend', tone: 'warn', s: 'Daily up; weekly still down' };
  return { v: 'Sideways / mixed', tone: 'warn', s: `Monthly ${m}, weekly ${w}, daily ${d}` };
}

function decisionSub(M) {
  if (M.decision === 'BUY NOW') return 'Entry trigger met';
  if (M.decision === 'BUY ON RETEST') return 'Wait for the retest entry';
  if (M.decision === 'WAIT FOR PULLBACK') return 'Not a buy at the current price';
  if (M.decision === 'WAIT FOR BREAKOUT') return 'Not a buy until the breakout confirms';
  if (M.decision === 'HOLD / TRAIL STOP LOSS') return 'For existing holders';
  if (M.decision === 'NO TRADE') return 'No long trade currently';
  return 'No long trade currently';
}

export function buildReport(M) {
  const m = M.meta || {};
  const dateText = fmtDate(M.to);
  const vc = verdictClass(M.decisionTone);
  const tc = toneColor(M.decisionTone);
  const tr = trendCard(M);
  const ratingTone = toneColor(M.rating.tone);
  const shortName = shortCompany(M.name);
  const industry = m.industry || (m.sector ? `Sector proxy: ${m.sector}` : 'NSE-listed equity');
  const setupSub = M.plan
    ? (M.decisionTone === 'bull' ? `Trigger met at ${fmtInr(M.plan.entryRef)}` : `Conditional plan · reference ${fmtInr(M.plan.entryRef)}`)
    : `NO TRADE CURRENTLY at ${fmtInr(M.close)}`;
  const circuitTag = M.last.lowerCircuit ? ' · lower circuit' : M.last.upperCircuit ? ' · upper circuit' : '';
  const planLabel = M.plan ? 'Trading plan' : 'What would change the view';
  const toc = `<div class="toc"><a href="#ind">Indicators</a><a href="#charts">Charts</a><a href="#mtf">Multi-timeframe</a><a href="#structure">Structure &amp; patterns</a><a href="#zones">Zones &amp; S/R</a><a href="#setup">Swing setup</a><a href="#plan">${planLabel}</a><a href="#context">Market context</a><a href="#rating">Rating</a><a href="#data">Data &amp; validation</a></div>`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(M.symbol)} — Technical Analysis &amp; Swing Trading Report (${dateText})</title>
<style>${REPORT_CSS}</style>
</head>
<body>
<div class="wrap">
<header class="top">
  <div>
    <div class="brand">NSE Automated Technical Analyst</div>
    <h1>${esc(M.name)} <span class="muted" style="font-weight:500">· NSE: ${esc(M.symbol)}</span></h1>
    <div class="sub">Swing trading analysis · Holding horizon 2–12 weeks · Data source: NSE Bhavcopy MCP (EOD) · Latest completed session: ${dateText}</div>
  </div>
  <div class="verdict${vc}">
    <div class="q">Should I buy, wait, or not trade?</div>
    <div class="a">${M.verdict.a}</div>
    <div class="n">${M.verdict.n}</div>
  </div>
</header>

<div class="grid">
  <div class="card"><div class="k">Company</div><div class="v" style="font-size:16px">${esc(shortName)}</div><div class="s">${esc(industry)}</div></div>
  <div class="card"><div class="k">NSE ticker</div><div class="v big">${esc(M.symbol)}</div><div class="s">Series ${esc(M.last.series || m.series || 'EQ')} (${dateText})</div></div>
  <div class="card"><div class="k">Latest price (EOD)</div><div class="v big white">${fmtInr(M.close)}</div><div class="s ${M.last.pct >= 0 ? 'green' : 'red'}">${fmtPct(M.last.pct)} on ${dateText}${circuitTag}</div></div>
  <div class="card"><div class="k">Data date</div><div class="v">${dateText}</div><div class="s">EOD, not live · ${M.n} sessions from ${fmtDate(M.from)}</div></div>
  <div class="card"><div class="k">Trend direction</div><div class="v ${toneColor(tr.tone)}" style="font-size:17px">${tr.v}</div><div class="s">${tr.s}</div></div>
  <div class="card"><div class="k">Technical rating</div><div class="v ${ratingTone}">${M.rating.total.toFixed(1)} / 10</div><div class="s">${M.rating.label} (${ratingCardRange(M.rating.total)})</div></div>
  <div class="card"><div class="k">Final decision</div><div class="v ${tc}" style="font-size:18px">${M.decision}</div><div class="s">${decisionSub(M)}</div></div>
  <div class="card"><div class="k">Setup status</div><div class="v ${tc}" style="font-size:17px">${M.setupStatus}</div><div class="s">${setupSub}</div></div>
</div>

${toc}

${renderSections(M)}

<footer>
  <p><strong>Source and disclaimer:</strong> Data retrieved from the official NSE Bhavcopy MCP (nse-bhavcopy) on ${dateText}. This report is for education and research only and is not investment advice or a recommendation to buy, sell or hold any security. Past price action and technical levels do not guarantee future results. Consult a SEBI-registered investment adviser before making investment decisions.</p>
  <p>Report generated by the nse-automated-technical-analyst skill · Single self-contained HTML file · All values are EOD as of ${dateText}.</p>
</footer>
</div>
<script>${buildReportJs(M)}</script>
</body>
</html>`;
  const filename = `${M.symbol}_technical_analysis_${M.to}.html`;
  return { html, filename, title: `${M.symbol} — Technical Analysis & Swing Trading Report (${dateText})`, bytes: html.length };
}
