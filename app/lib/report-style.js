// Embedded CSS and JavaScript for the self-contained report (same design system as the saved reports).
export const REPORT_CSS = `
:root{--bg:#070d18;--bg2:#0c1424;--panel:#101a2c;--panel2:#0d1626;--line:#1e2c47;--text:#e6edf7;--muted:#8ea2bf;--green:#22c55e;--red:#ef4444;--amber:#f59e0b;--blue:#38bdf8;--purple:#c084fc;--white:#e2e8f0}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#12203a 0%,var(--bg) 60%);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;line-height:1.48;font-size:15px}
.wrap{max-width:1280px;margin:0 auto;padding:22px 18px 60px}
header.top{display:flex;flex-wrap:wrap;justify-content:space-between;gap:14px;align-items:flex-end;border-bottom:1px solid var(--line);padding-bottom:16px;margin-bottom:18px}
.brand{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:var(--blue);font-weight:700}
h1{margin:4px 0 2px;font-size:28px;letter-spacing:-.01em}
.sub{color:var(--muted);font-size:13.5px}
.verdict{background:linear-gradient(135deg,#3a1010,#1a0808);border:1px solid #8a1c1c;border-radius:14px;padding:12px 18px;min-width:290px}
.verdict .q{font-size:11px;color:#fca5a5;letter-spacing:.08em;text-transform:uppercase;font-weight:700}
.verdict .a{font-size:24px;font-weight:800;color:#f87171;margin-top:3px}
.verdict .n{font-size:12.5px;color:#f3c6c6;margin-top:3px}
.verdict.amber{background:linear-gradient(135deg,#3a2a05,#1a1405);border-color:#8a6408}
.verdict.amber .q{color:#f6c453}.verdict.amber .a{color:#fbbf24}.verdict.amber .n{color:#e7d4a4}
.verdict.green{background:linear-gradient(135deg,#07301b,#05170d);border-color:#15803d}
.verdict.green .q{color:#86efac}.verdict.green .a{color:#4ade80}.verdict.green .n{color:#bbf7d0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:12px;margin-bottom:18px}
.card{background:linear-gradient(180deg,var(--panel),var(--panel2));border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.card .k{font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);font-weight:700}
.card .v{font-size:20px;font-weight:750;margin-top:3px}
.card .s{font-size:12px;color:var(--muted);margin-top:2px}
.big{font-size:26px}
.green{color:var(--green)}.red{color:var(--red)}.amber{color:var(--amber)}.blue{color:var(--blue)}.white{color:var(--white)}
section{background:linear-gradient(180deg,var(--panel),var(--panel2));border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:16px 0}
h2{font-size:18px;margin:0 0 12px;letter-spacing:.01em;display:flex;align-items:center;gap:8px}
h2:before{content:"";width:4px;height:18px;border-radius:2px;background:var(--blue);display:inline-block}
h3{font-size:15px;margin:18px 0 8px;color:#d7e3f4}
p{margin:8px 0}
.muted{color:var(--muted);font-size:12.8px}
table{width:100%;border-collapse:collapse;font-size:13.6px}
th{text-align:left;color:var(--muted);font-size:11.5px;letter-spacing:.08em;text-transform:uppercase;padding:9px 10px;border-bottom:1px solid var(--line);background:#0b1322}
td{padding:9px 10px;border-bottom:1px solid #162238;vertical-align:top}
tr:hover td{background:#0e1a2e}
td.num{font-variant-numeric:tabular-nums;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
.tbl-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:10px}
.chip{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap;border:1px solid transparent}
.chip.bull{background:rgba(34,197,94,.13);color:#4ade80;border-color:rgba(34,197,94,.35)}
.chip.bear{background:rgba(239,68,68,.13);color:#f87171;border-color:rgba(239,68,68,.35)}
.chip.warn{background:rgba(245,158,11,.13);color:#fbbf24;border-color:rgba(245,158,11,.35)}
.chip.neu{background:rgba(148,163,184,.13);color:#cbd5e1;border-color:rgba(148,163,184,.32)}
.chart{width:100%;height:auto;display:block;border-radius:8px}
.chart-scroll{width:100%}
.chart-scroll{scrollbar-color:#2a3d5e #0b1322;scrollbar-width:thin}
.chart-scroll::-webkit-scrollbar{height:8px}
.chart-scroll::-webkit-scrollbar-thumb{background:#2a3d5e;border-radius:4px}
.chart-scroll::-webkit-scrollbar-track{background:#0b1322}
@media(max-width:720px){.chart-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}.chart-scroll svg.chart{min-width:860px}}
.ax{fill:#8ea2bf;font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.zlab{font-size:11px;font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ptag{fill:#0b1322;font-size:11.5px;font-weight:800;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.chartbox{border:1px solid var(--line);border-radius:10px;padding:10px;background:#0a1120;margin:10px 0}
.legend{display:flex;flex-wrap:wrap;gap:14px;align-items:center;font-size:12.5px;color:var(--muted);margin:6px 0 2px}
.legend label{display:flex;gap:6px;align-items:center;cursor:pointer;user-select:none}
.sw{width:16px;height:3px;border-radius:2px;display:inline-block}
.readout{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;color:#cbd5e1;background:#0b1322;border:1px solid var(--line);border-radius:8px;padding:7px 10px;margin:2px 0 8px;min-height:32px}
.note{background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.3);border-radius:10px;padding:10px 13px;font-size:13.4px;color:#f6e2b8;margin:10px 0}
.note.red{background:rgba(239,68,68,.08);border-color:rgba(239,68,68,.32);color:#fbd0d0}
.note.green{background:rgba(34,197,94,.08);border-color:rgba(34,197,94,.3);color:#c9f5d8}
.note.amber{background:rgba(245,158,11,.08);border-color:rgba(245,158,11,.3);color:#f6e2b8}
ul,ol{margin:8px 0 8px 18px;padding:0}li{margin:4px 0}
details{border:1px solid var(--line);border-radius:10px;background:#0a1221;margin:10px 0;padding:0 14px}
details[open]{padding-bottom:12px}
summary{cursor:pointer;padding:12px 0;font-weight:700;color:#dbe7f7;list-style:none;display:flex;justify-content:space-between;gap:10px;align-items:center}
summary::-webkit-details-marker{display:none}
summary:after{content:"+";color:var(--blue);font-size:18px;font-weight:700}
details[open] summary:after{content:"–"}
.plan{display:grid;grid-template-columns:1fr 1fr;gap:14px}
@media(max-width:800px){.plan{grid-template-columns:1fr}h1{font-size:22px}.wrap{padding:14px 12px 50px}section{padding:14px 13px}}
.plan .box{border:1px solid var(--line);border-radius:10px;padding:12px 14px;background:#0b1322}
.kv{display:flex;justify-content:space-between;gap:10px;border-bottom:1px dashed #1a2942;padding:6px 0;font-size:13.6px}
.kv:last-child{border-bottom:none}
.kv b{font-variant-numeric:tabular-nums;text-align:right}
footer{color:var(--muted);font-size:12.3px;margin-top:26px;border-top:1px solid var(--line);padding-top:14px}
.toc{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.toc a{color:#bfdbfe;text-decoration:none;background:#0e1b30;border:1px solid var(--line);padding:4px 10px;border-radius:999px;font-size:12.3px}
.toc a:hover{border-color:var(--blue)}
`;

export function buildReportJs(M) {
  const safeJson = JSON.stringify(M.chart).replace(/</g, '\\u003c');
  return `
const CD = ${safeJson};
function toggleSeries(id, on){
  const el = document.getElementById(id);
  if(el) el.style.display = on ? 'block' : 'none';
}
(function(){
  const svg = document.getElementById('priceSvg');
  if(!svg) return;
  const xhair = document.getElementById('xhair');
  const readout = document.getElementById('readout');
  const rect = document.getElementById('hoverRect');
  const ml=58, mr=78, W=1200, n=CD.dates.length, pw=W-ml-mr;
  function hide(){
    xhair.style.display='none';
    readout.textContent='Hover over the price chart to read daily values.';
  }
  hide();
  rect.addEventListener('mousemove', function(e){
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const loc = pt.matrixTransform(svg.getScreenCTM().inverse());
    let i = Math.round((loc.x - ml)/pw*(n-1));
    i = Math.max(0, Math.min(n-1, i));
    const x = ml + i*pw/(n-1);
    xhair.setAttribute('x1', x); xhair.setAttribute('x2', x); xhair.style.display='block';
    const f = v => (v===null||v===undefined) ? '–' : Number(v).toLocaleString('en-IN',{maximumFractionDigits:2});
    readout.textContent = CD.dates[i] + '  |  O ' + f(CD.open[i]) + '  H ' + f(CD.high[i]) + '  L ' + f(CD.low[i]) + '  C ' + f(CD.close[i]) + '  |  EMA9 ' + f(CD.ema9[i]) + '  EMA20 ' + f(CD.ema20[i]) + '  EMA50 ' + f(CD.ema50[i]) + '  EMA200 ' + f(CD.ema200[i]) + '  |  RSI ' + f(CD.rsi[i]) + '  |  Vol ' + f(CD.volume[i]);
  });
  rect.addEventListener('mouseleave', hide);
})();
`;
}
