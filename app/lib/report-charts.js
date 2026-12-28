// Self-contained inline SVG charts for the report: price + EMAs + zones, RSI, MACD, volume, volume profile.
import { fmtInr, fmtNum, fmtPct, fmtVolShort, fmtDate, fmtAbsPct, round, signed } from './format.js';

function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const f = raw / 10 ** exp;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nf * 10 ** exp;
}

function ticks(min, max, target = 8) {
  const step = niceStep((max - min) / target);
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const out = [];
  for (let v = lo; v <= hi + step * 1e-6; v += step) out.push(round(v, 6));
  return out;
}

export function buildPriceSvg(M) {
  const CH = M.chart, n = CH.dates.length;
  const W = 1200, H = 440, ml = 58, mr = 78, mt = 22, mb = 28;
  const pw = W - ml - mr, ph = H - mt - mb;
  const lows = CH.low.filter(v => v !== null), highs = CH.high.filter(v => v !== null);
  const dataMin = Math.min(...lows), dataMax = Math.max(...highs);
  const zones = M.zones.filter(z => z.upper >= dataMin * 0.75 && z.lower <= dataMax * 1.25);
  let rawMin = Math.min(dataMin, ...zones.filter(z => z.type === 'Demand').map(z => z.lower));
  let rawMax = Math.max(dataMax, ...zones.filter(z => z.type === 'Supply').map(z => z.upper));
  for (const k of ['ema9', 'ema20', 'ema50', 'ema200']) for (const v of CH[k]) if (v !== null) { rawMin = Math.min(rawMin, v); rawMax = Math.max(rawMax, v); }
  const pad = (rawMax - rawMin) * 0.04;
  const tk = ticks(rawMin - pad, rawMax + pad, 8);
  const ymin = tk[0], ymax = tk[tk.length - 1];
  const X = (i) => ml + i * pw / Math.max(1, n - 1);
  const Y = (v) => mt + (ymax - v) * ph / (ymax - ymin);
  const out = [`<svg id="priceSvg" viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${M.symbol} daily price chart with EMA overlays">`];
  out.push(`<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#0b1322" stroke="#1e2a44"/>`);
  for (const lv of tk) {
    const y = Y(lv);
    out.push(`<line x1="${ml}" y1="${y.toFixed(1)}" x2="${ml + pw}" y2="${y.toFixed(1)}" stroke="#1b2740" stroke-width="1"/>`);
    out.push(`<text x="${ml - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax">${fmtNum(lv, lv % 1 === 0 ? 0 : 2)}</text>`);
  }
  const seen = new Set();
  for (let i = 0; i < n; i++) {
    const m = CH.dates[i].slice(0, 7);
    if (!seen.has(m)) {
      seen.add(m);
      const x = X(i);
      out.push(`<line x1="${x.toFixed(1)}" y1="${mt}" x2="${x.toFixed(1)}" y2="${mt + ph}" stroke="#16213a" stroke-width="1"/>`);
      const d = new Date(m + '-01T00:00:00Z');
      const label = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }) + ' ' + String(d.getUTCFullYear()).slice(2);
      if (i < n - 10) out.push(`<text x="${(x + 3).toFixed(1)}" y="${H - 9}" class="ax">${label}</text>`);
    }
  }
  const zoneFill = { Demand: '#22c55e', Supply: '#ef4444' };
  for (const z of zones) {
    const y1 = Y(Math.min(ymax, z.upper)), y2 = Y(Math.max(ymin, z.lower));
    const col = zoneFill[z.type] || '#94a3b8';
    out.push(`<rect x="${ml}" y="${y1.toFixed(1)}" width="${pw}" height="${Math.max(2, y2 - y1).toFixed(1)}" fill="${col}" fill-opacity="0.11" stroke="${col}" stroke-opacity="0.35" stroke-dasharray="4 3"/>`);
    const inside = z.type === 'Supply' ? z.lower <= M.close * 1.6 : z.upper >= M.close * 0.55;
    if (inside) out.push(`<text x="${ml + 6}" y="${(y1 + 12).toFixed(1)}" class="zlab" fill="${col}">${z.id} ${z.type} ${z.lower.toFixed(2)}–${z.upper.toFixed(2)}</text>`);
  }
  // Key horizontal levels: 52w high, Supertrend, nearest supply/demand boundaries, 52w low.
  const d1 = M.zones.find(z => z.type === 'Demand'), s1 = M.zones.find(z => z.type === 'Supply');
  const rawLevels = [
    [M.hi52.price, '#ef4444'], [M.supertrend, '#f59e0b'], [s1 ? s1.lower : null, '#f59e0b'],
    [M.keyLevels.breakout, '#f59e0b'], [d1 ? d1.upper : null, '#22c55e'], [d1 ? d1.lower : null, '#22c55e'],
    [M.low52.price, '#22c55e'],
  ];
  const used = [];
  for (const [lv, col] of rawLevels) {
    if (lv === null || lv === undefined || !Number.isFinite(lv) || lv < ymin || lv > ymax) continue;
    if (used.some(u => Math.abs(u - lv) / lv < 0.006)) continue;
    used.push(lv);
    const y = Y(lv);
    out.push(`<line x1="${ml}" y1="${y.toFixed(1)}" x2="${ml + pw}" y2="${y.toFixed(1)}" stroke="${col}" stroke-opacity="0.55" stroke-dasharray="2 4" stroke-width="1"/>`);
    out.push(`<text x="${W - mr + 6}" y="${(y + 3).toFixed(1)}" class="ax" fill="${col}">${lv.toFixed(2)}</text>`);
  }
  const cw = Math.max(1.4, pw / n * 0.62);
  for (let i = 0; i < n; i++) {
    const o = CH.open[i], h = CH.high[i], l = CH.low[i], c = CH.close[i];
    const col = c >= o ? '#22c55e' : '#ef4444';
    const x = X(i);
    out.push(`<line x1="${x.toFixed(1)}" y1="${Y(h).toFixed(1)}" x2="${x.toFixed(1)}" y2="${Y(l).toFixed(1)}" stroke="${col}" stroke-width="1"/>`);
    const yo = Y(o), yc = Y(c), top = Math.min(yo, yc), bot = Math.max(yo, yc);
    out.push(`<rect x="${(x - cw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${cw.toFixed(1)}" height="${Math.max(1, bot - top).toFixed(1)}" fill="${col}"/>`);
  }
  for (const [key, col, w] of [['ema200', '#e2e8f0', 1.7], ['ema50', '#a78bfa', 1.7], ['ema20', '#38bdf8', 1.6], ['ema9', '#f59e0b', 1.5]]) {
    const pts = CH[key].map((v, i) => v === null ? null : `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).filter(Boolean).join(' ');
    if (pts) out.push(`<polyline id="ln-${key}" points="${pts}" fill="none" stroke="${col}" stroke-width="${w}" stroke-opacity="0.95"/>`);
  }
  const yl = Y(CH.close[n - 1]);
  out.push(`<line x1="${ml}" y1="${yl.toFixed(1)}" x2="${ml + pw}" y2="${yl.toFixed(1)}" stroke="#ffffff" stroke-opacity="0.35" stroke-dasharray="1 3"/>`);
  out.push(`<rect x="${W - mr + 2}" y="${(yl - 10).toFixed(1)}" width="70" height="20" rx="3" fill="#ffffff"/>`);
  out.push(`<text x="${W - mr + 37}" y="${(yl + 4).toFixed(1)}" text-anchor="middle" class="ptag">${CH.close[n - 1].toFixed(2)}</text>`);
  out.push(`<line id="xhair" x1="0" y1="${mt}" x2="0" y2="${mt + ph}" stroke="#93c5fd" stroke-width="1" stroke-dasharray="3 3" style="display:none"/>`);
  out.push(`<rect id="hoverRect" x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="transparent" style="cursor:crosshair"/>`);
  out.push('</svg>');
  return out.join('');
}

export function buildRsiSvg(M) {
  const CH = M.chart, n = CH.dates.length;
  const W = 1200, H = 160, ml = 58, mr = 74, mt = 12, mb = 20, pw = W - ml - mr, ph = H - mt - mb;
  const X = (i) => ml + i * pw / Math.max(1, n - 1), Y = (v) => mt + (100 - v) * ph / 100;
  const out = [`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="RSI 14 chart">`];
  out.push(`<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#0b1322" stroke="#1e2a44"/>`);
  for (const [lv, col] of [[70, '#ef4444'], [50, '#64748b'], [30, '#22c55e']]) {
    const y = Y(lv);
    out.push(`<line x1="${ml}" y1="${y.toFixed(1)}" x2="${ml + pw}" y2="${y.toFixed(1)}" stroke="${col}" stroke-opacity="0.5" stroke-dasharray="4 4"/>`);
    out.push(`<text x="${ml - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax">${lv}</text>`);
  }
  const pts = CH.rsi.map((v, i) => v === null ? null : `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).filter(Boolean).join(' ');
  out.push(`<polyline points="${pts}" fill="none" stroke="#c084fc" stroke-width="1.8"/>`);
  const last = CH.rsi[n - 1];
  if (last !== null) {
    const yl = Y(last);
    out.push(`<rect x="${W - mr + 2}" y="${(yl - 9).toFixed(1)}" width="52" height="18" rx="3" fill="#c084fc"/>`);
    out.push(`<text x="${W - mr + 28}" y="${(yl + 4).toFixed(1)}" text-anchor="middle" class="ptag">${last.toFixed(2)}</text>`);
  }
  out.push('</svg>');
  return out.join('');
}

export function buildMacdSvg(M) {
  const CH = M.chart, n = CH.dates.length;
  const W = 1200, H = 190, ml = 58, mr = 74, mt = 12, mb = 20, pw = W - ml - mr, ph = H - mt - mb;
  const vals = [...CH.macd, ...CH.signal, ...CH.hist].filter(v => v !== null).map(v => Math.abs(v));
  const m = niceStep((Math.max(...vals, 0.01)) / 2) * 2;
  const X = (i) => ml + i * pw / Math.max(1, n - 1), Y = (v) => mt + (m - v) * ph / (2 * m);
  const out = [`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="MACD chart">`];
  out.push(`<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#0b1322" stroke="#1e2a44"/>`);
  const y0 = Y(0);
  out.push(`<line x1="${ml}" y1="${y0.toFixed(1)}" x2="${ml + pw}" y2="${y0.toFixed(1)}" stroke="#64748b" stroke-width="1"/>`);
  out.push(`<text x="${ml - 8}" y="${(y0 + 4).toFixed(1)}" text-anchor="end" class="ax">0</text>`);
  out.push(`<text x="${ml - 8}" y="${(Y(m) + 4).toFixed(1)}" text-anchor="end" class="ax">${fmtNum(m, m < 1 ? 2 : 0)}</text>`);
  out.push(`<text x="${ml - 8}" y="${(Y(-m) + 4).toFixed(1)}" text-anchor="end" class="ax">${fmtNum(-m, m < 1 ? 2 : 0)}</text>`);
  const bw = Math.max(1.6, pw / n * 0.55);
  for (let i = 0; i < n; i++) {
    const v = CH.hist[i];
    if (v === null) continue;
    const col = v >= 0 ? '#22c55e' : '#ef4444';
    out.push(`<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${Math.min(Y(v), y0).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(Y(v) - y0).toFixed(1)}" fill="${col}" fill-opacity="0.65"/>`);
  }
  for (const [key, col, w] of [['macd', '#38bdf8', 1.8], ['signal', '#f59e0b', 1.6]]) {
    const pts = CH[key].map((v, i) => v === null ? null : `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).filter(Boolean).join(' ');
    out.push(`<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="${w}"/>`);
  }
  const md = M.macd;
  out.push(`<text x="${ml + 8}" y="${mt + 14}" class="ax"><tspan fill="#38bdf8">MACD ${md.line.toFixed(3)}</tspan>  <tspan fill="#f59e0b">Signal ${md.signal.toFixed(3)}</tspan>  <tspan fill="#e2e8f0">Hist ${signed(md.hist, 3)}</tspan></text>`);
  out.push('</svg>');
  return out.join('');
}

export function buildVolumeSvg(M) {
  const CH = M.chart, n = CH.dates.length;
  const W = 1200, H = 180, ml = 58, mr = 74, mt = 12, mb = 20, pw = W - ml - mr, ph = H - mt - mb;
  const vmax = Math.max(...CH.volume, 1);
  const step = niceStep(vmax / 5);
  const vm = Math.ceil(vmax * 1.08 / step) * step;
  const X = (i) => ml + i * pw / Math.max(1, n - 1), Y = (v) => mt + (vm - v) * ph / vm;
  const out = [`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Volume chart">`];
  out.push(`<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#0b1322" stroke="#1e2a44"/>`);
  for (let lv = 0; lv <= vm + step * 0.01; lv += step) {
    const y = Y(lv);
    out.push(`<line x1="${ml}" y1="${y.toFixed(1)}" x2="${ml + pw}" y2="${y.toFixed(1)}" stroke="#1b2740"/>`);
    out.push(`<text x="${ml - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax">${lv === 0 ? '0' : fmtAxis(lv)}</text>`);
  }
  const bw = Math.max(1.4, pw / n * 0.6);
  for (let i = 0; i < n; i++) {
    const col = CH.close[i] >= CH.open[i] ? '#22c55e' : '#ef4444';
    out.push(`<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${Y(CH.volume[i]).toFixed(1)}" width="${bw.toFixed(1)}" height="${(mt + ph - Y(CH.volume[i])).toFixed(1)}" fill="${col}" fill-opacity="0.72"/>`);
  }
  const pts = CH.vol20.map((v, i) => v === null ? null : `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).filter(Boolean).join(' ');
  if (pts) out.push(`<polyline points="${pts}" fill="none" stroke="#f59e0b" stroke-width="1.7"/>`);
  const val = M.volume;
  out.push(`<text x="${ml + 8}" y="${mt + 14}" class="ax"><tspan fill="#f59e0b">20-day average volume ${(val.avg20incl / 1e6).toFixed(2)}M</tspan>  <tspan fill="#e2e8f0">Latest ${fmtVolShort(val.last)} (${fmtPct(val.lastVsAvg, 1)} vs 20-day avg ex-latest)</tspan></text>`);
  out.push('</svg>');
  return out.join('');
}

function fmtAxis(x) {
  const n = Math.abs(x);
  if (n >= 1e7) return `${(n / 1e7).toFixed(1)}Cr`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(0)}L`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(n);
}

export function buildVpSvg(M) {
  const D = M.vp, W = 720, H = 460, bins = D.bins;
  const pmin = D.pmin, pmax = D.pmax;
  const left = 78, right = 150, top = 18, bottom = 30;
  const bwMax = W - left - right, bhTotal = H - top - bottom;
  const Y = (p) => top + (pmax - p) * bhTotal / (pmax - pmin);
  const vmax = Math.max(...bins.map(b => b.vol), 1);
  const out = [`<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Estimated volume profile">`];
  out.push(`<rect x="${left}" y="${top}" width="${bwMax}" height="${bhTotal}" fill="#0b1322" stroke="#1e2a44"/>`);
  for (const b of bins) {
    const y1 = Y(b.hi), y2 = Y(b.lo), w = b.vol / vmax * bwMax;
    const inVa = D.val <= (b.lo + b.hi) / 2 && (b.lo + b.hi) / 2 <= D.vah;
    const col = inVa ? '#f59e0b' : '#64748b';
    out.push(`<rect x="${left}" y="${(y1 + 0.5).toFixed(1)}" width="${Math.max(0.5, w).toFixed(1)}" height="${Math.max(1.5, y2 - y1 - 1).toFixed(1)}" fill="${col}" fill-opacity="${inVa ? '0.82' : '0.5'}"/>`);
  }
  const step = niceStep((pmax - pmin) / 8);
  for (let lv = Math.ceil(pmin / step) * step; lv <= pmax + step * 0.01; lv += step) {
    const y = Y(lv);
    out.push(`<line x1="${left}" y1="${y.toFixed(1)}" x2="${left + bwMax}" y2="${y.toFixed(1)}" stroke="#1b2740"/>`);
    out.push(`<text x="${left - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="ax">${fmtNum(lv, lv % 1 === 0 ? 0 : 2)}</text>`);
  }
  for (const [lbl, val, col] of [['POC', D.poc, '#f59e0b'], ['VAH', D.vah, '#22c55e'], ['VAL', D.val, '#22c55e'], ['Price', M.close, '#e2e8f0']]) {
    const y = Y(val);
    if (y < top - 2 || y > top + bhTotal + 2) continue;
    out.push(`<line x1="${left}" y1="${y.toFixed(1)}" x2="${left + bwMax}" y2="${y.toFixed(1)}" stroke="${col}" stroke-width="1.4" stroke-dasharray="5 3"/>`);
    out.push(`<text x="${left + bwMax + 6}" y="${(y + 4).toFixed(1)}" class="ax" fill="${col}">${lbl} ${val.toFixed(2)}</text>`);
  }
  out.push(`<text x="${left}" y="${H - 9}" class="ax">Estimated from 12 months of daily OHLCV (not exchange volume-at-price)</text>`);
  out.push('</svg>');
  return out.join('');
}
