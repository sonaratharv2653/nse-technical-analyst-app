// Demand / supply zones, confluence evidence and support-resistance levels.
import { fmtInr, fmtDate, round, mean } from './format.js';

function parseActionPrice(action) {
  const p = action?.purpose || '';
  const m = /(?:rs\.?|₹)\s*([\d,]+(?:\.\d+)?)/i.exec(p);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function addAnchor(list, price, date, i, source) {
  if (!Number.isFinite(price) || price <= 0) return;
  if (list.some(a => Math.abs(a.price - price) < 1e-6 && a.date === date)) return;
  list.push({ price, date, i, source });
}

function clusterAnchors(anchors, relTol) {
  const sorted = [...anchors].sort((a, b) => a.price - b.price);
  const clusters = [];
  for (const a of sorted) {
    let c = clusters.find(cl => a.price <= cl.min * (1 + relTol));
    if (!c) { c = { items: [], min: a.price, mid: a.price }; clusters.push(c); }
    c.items.push(a);
    c.mid = mean(c.items.map(x => x.price));
  }
  return clusters;
}

export function buildZones(ctx) {
  const { rows, I, ema, vp, close, atr, hi52, low52, ca } = ctx;
  const n = rows.length;
  const buf = Math.max(close * 0.004, atr * 0.12);
  const relTol = Math.max(0.035, Math.min(0.085, 0.9 * atr / close));
  const tol = Math.max(close * 0.025, atr * 0.5);

  const levels = [];
  const addLv = (price, label, kind) => { if (price !== null && price !== undefined && Number.isFinite(price) && price > 0) levels.push({ price, label, kind }); };
  addLv(ema.ema9, 'EMA 9', 'ma'); addLv(ema.ema20, 'EMA 20', 'ma'); addLv(ema.ema21, 'EMA 21', 'ma');
  addLv(ema.ema50, 'EMA 50', 'ma'); addLv(ema.ema100, 'EMA 100', 'ma'); addLv(ema.ema200, 'EMA 200', 'ma');
  addLv(ema.sma50, 'SMA 50', 'ma'); addLv(ema.sma200, 'SMA 200', 'ma');
  addLv(I.bb.up[n - 1], 'Upper Bollinger Band', 'ma'); addLv(I.bb.mid[n - 1], '20-day SMA (Bollinger mid)', 'ma'); addLv(I.bb.lo[n - 1], 'Lower Bollinger Band', 'ma');
  if (I.st[n - 1] !== null) addLv(I.st[n - 1], `Supertrend (${I.sdir[n - 1] === 1 ? 'up' : 'down'})`, 'st');
  addLv(vp.vah, 'estimated 12-month VAH', 'vp'); addLv(vp.poc, 'estimated 12-month POC', 'vp'); addLv(vp.val, 'estimated 12-month VAL', 'vp');
  const hvnTop = [...vp.hvn].sort((a, b) => b.vol_pct - a.vol_pct).slice(0, 3);
  for (const h of hvnTop) addLv((h.lo + h.hi) / 2, `estimated HVN ₹${h.lo.toFixed(2)}–${h.hi.toFixed(2)}`, 'vp');
  addLv(hi52.price, `52-week high (${fmtDate(hi52.date)})`, 'extreme');
  addLv(low52.price, `52-week low (${fmtDate(low52.date)})`, 'extreme');
  for (const a of (ca?.actions || [])) {
    const p = parseActionPrice(a);
    if (p) addLv(p, `corporate-action reference price ₹${p} (ex ${fmtDate(a.exDate)})`, 'ca');
  }

  // ---------- Demand anchors ----------
  const demandAnchors = [];
  for (const p of I.piv.lo) if (p.i >= n - 260 && p.price < close * 0.997) addAnchor(demandAnchors, p.price, p.date, p.i, 'Swing low');
  // Additional 3-bar pivot lows capture recent shelves that 5-bar pivots confirm too late.
  for (let i = Math.max(3, n - 140); i < n - 2; i++) {
    let isLo = true;
    for (let j = i - 3; j <= i + 3; j++) if (j >= 0 && j < n && rows[j].low < rows[i].low) { isLo = false; break; }
    if (isLo && rows[i].low < close * 0.997) addAnchor(demandAnchors, rows[i].low, rows[i].date, i, 'Minor 3-bar low');
  }
  for (const h of vp.hvn) {
    if (h.lo < close * 0.997) addAnchor(demandAnchors, h.lo, rows[n - 1].date, n - 6, 'estimated HVN floor');
    if (h.hi < close * 0.997) addAnchor(demandAnchors, h.hi, rows[n - 1].date, n - 6, 'estimated HVN top');
  }
  for (const [label, v] of [['EMA 20', ema.ema20], ['EMA 50', ema.ema50], ['EMA 100', ema.ema100], ['EMA 200', ema.ema200], ['SMA 50', ema.sma50], ['SMA 200', ema.sma200]]) {
    if (v !== null && v !== undefined && v < close * 0.997) addAnchor(demandAnchors, v, rows[n - 1].date, n - 6, `${label} support`);
  }
  if (I.st[n - 1] !== null && I.st[n - 1] < close * 0.997) addAnchor(demandAnchors, I.st[n - 1], rows[n - 1].date, n - 6, 'Supertrend support');
  if (vp.poc < close * 0.997) addAnchor(demandAnchors, vp.poc, rows[n - 1].date, n - 6, 'estimated POC');
  if (vp.vah < close * 0.997) addAnchor(demandAnchors, vp.vah, rows[n - 1].date, n - 6, 'estimated VAH');
  if (low52.price < close * 0.997) addAnchor(demandAnchors, low52.price, low52.date, rows.findIndex(r => r.date === low52.date), '52-week low');
  for (const w of [10, 20, 60]) {
    const start = Math.max(0, n - w);
    let m = rows[start];
    for (let i = start; i < n; i++) if (rows[i].low < m.low) m = rows[i];
    if (m.low < close * 0.997) addAnchor(demandAnchors, m.low, m.date, rows.indexOf(m), `${w}-session low`);
  }
  if (demandAnchors.length < 2) {
    for (const k of [1.5, 2.5, 4]) addAnchor(demandAnchors, round(close - k * atr, 2), rows[n - 1].date, n - 1, 'Projected support (no swing low below price)');
  }

  // ---------- Supply anchors ----------
  const supplyAnchors = [];
  for (const p of I.piv.hi) if (p.i >= n - 260 && p.price > close * 1.003) addAnchor(supplyAnchors, p.price, p.date, p.i, 'Swing high');
  for (let i = Math.max(3, n - 140); i < n - 1; i++) {
    let isHi = true;
    for (let j = i - 3; j <= i + 3; j++) if (j >= 0 && j < n && rows[j].high > rows[i].high) { isHi = false; break; }
    if (isHi && rows[i].high > close * 1.003) addAnchor(supplyAnchors, rows[i].high, rows[i].date, i, 'Minor 3-bar high');
  }
  for (const h of vp.hvn) {
    if (h.hi > close * 1.003) addAnchor(supplyAnchors, h.hi, rows[n - 1].date, n - 6, 'estimated HVN top');
    if (h.lo > close * 1.003) addAnchor(supplyAnchors, h.lo, rows[n - 1].date, n - 6, 'estimated HVN floor');
  }
  for (const [label, v] of [['EMA 9', ema.ema9], ['EMA 20', ema.ema20], ['EMA 50', ema.ema50], ['EMA 100', ema.ema100], ['EMA 200', ema.ema200], ['SMA 50', ema.sma50], ['SMA 200', ema.sma200]]) {
    if (v !== null && v !== undefined && v > close * 1.003) addAnchor(supplyAnchors, v, rows[n - 1].date, n - 6, `${label} resistance`);
  }
  if (I.st[n - 1] !== null && I.st[n - 1] > close * 1.003) addAnchor(supplyAnchors, I.st[n - 1], rows[n - 1].date, n - 6, 'Supertrend resistance');
  if (I.bb.lo[n - 1] !== null && I.bb.lo[n - 1] > close * 1.003) addAnchor(supplyAnchors, I.bb.lo[n - 1], rows[n - 1].date, n - 6, 'Lower Bollinger Band');
  if (vp.vah > close * 1.003) addAnchor(supplyAnchors, vp.vah, rows[n - 1].date, n - 6, 'estimated VAH');
  if (hi52.price > close * 1.003) addAnchor(supplyAnchors, hi52.price, hi52.date, rows.findIndex(r => r.date === hi52.date), '52-week high');
  for (const w of [10, 20, 60]) {
    const start = Math.max(0, n - w);
    let m = rows[start];
    for (let i = start; i < n; i++) if (rows[i].high > m.high) m = rows[i];
    if (m.high > close * 1.003) addAnchor(supplyAnchors, m.high, m.date, rows.indexOf(m), `${w}-session high`);
  }
  if (supplyAnchors.length < 2) {
    for (const k of [1.5, 2.5, 4]) addAnchor(supplyAnchors, round(close + k * atr, 2), rows[n - 1].date, n - 1, 'Projected resistance (no swing high above price)');
  }

  function makeZone(cluster, type) {
    const items = cluster.items;
    const projected = items.every(a => a.source.startsWith('Projected'));
    let base, upper, lower, formI = Math.max(...items.map(a => Math.max(0, Math.min(a.i ?? n - 1, n - 1))));
    if (type === 'Demand') {
      base = Math.min(...items.map(a => a.price));
      upper = Math.max(...items.map(a => a.price)) + (projected ? buf * 1.6 : buf);
      lower = base - (projected ? buf * 1.6 : buf);
      const inc = levels.filter(l => l.price >= base - tol && l.price <= base + tol).sort((a, b) => Math.abs(a.price - base) - Math.abs(b.price - base)).slice(0, 4);
      for (const l of inc) { lower = Math.min(lower, l.price - buf * 0.25); upper = Math.max(upper, l.price + buf * 0.25); }
      upper = Math.min(upper, close * 0.997);
      lower = Math.min(lower, upper - Math.max(buf * 0.8, close * 0.003));
      const incFinal = inc.filter(l => l.price >= lower - buf && l.price <= upper + buf);
      return finishZone({ lower, upper, type, items, inc: incFinal, formI, projected });
    } else {
      base = Math.max(...items.map(a => a.price));
      lower = Math.min(...items.map(a => a.price)) - (projected ? buf * 1.6 : buf);
      upper = base + (projected ? buf * 1.6 : buf);
      const inc = levels.filter(l => l.price >= base - tol && l.price <= base + tol).sort((a, b) => Math.abs(a.price - base) - Math.abs(b.price - base)).slice(0, 4);
      for (const l of inc) { lower = Math.min(lower, l.price - buf * 0.25); upper = Math.max(upper, l.price + buf * 0.25); }
      lower = Math.max(lower, close * 1.003);
      upper = Math.max(upper, lower + Math.max(buf * 0.8, close * 0.003));
      const incFinal = inc.filter(l => l.price >= lower - buf && l.price <= upper + buf);
      return finishZone({ lower, upper, type, items, inc: incFinal, formI, projected });
    }
  }

  function finishZone(z) {
    const { lower, upper, type, items, inc, formI, projected } = z;
    const startJ = Math.min(n - 1, Math.max(0, formI + 1));
    let touches = 0, episodes = 0, inZone = false, broken = false;
    for (let j = startJ; j < n; j++) {
      const r = rows[j];
      const inside = r.low <= upper && r.high >= lower;
      if (inside) { touches++; if (!inZone) episodes++; }
      inZone = inside;
      if (type === 'Supply' && r.close > upper * 1.004) broken = true;
      if (type === 'Demand' && r.close < lower * 0.996) broken = true;
    }
    // Only count a break if price is still beyond the zone at the end.
    if (type === 'Supply' && close <= upper) broken = false;
    if (type === 'Demand' && close >= lower) broken = false;
    let status;
    if (projected) status = 'Projected — no historical reaction';
    else if (broken) status = 'Tested (broken / invalidated)';
    else if (close >= lower && close <= upper) status = 'Price inside zone';
    else if (episodes >= 3) status = `Tested (${episodes}×)`;
    else if (episodes >= 1) status = episodes === 1 ? 'Tested once' : 'Tested (2×)';
    else status = 'Fresh';
    let strength;
    if (projected) strength = 'Projected';
    else {
      const s = inc.length + (items.length >= 2 ? 1 : 0) + (episodes >= 2 ? 1 : 0);
      strength = s >= 4 ? 'Strong' : s >= 2 ? 'Medium–Strong' : s >= 1 ? 'Medium' : 'Weak';
    }
    const nearPoc = [ctx.vp?.poc, ctx.vp?.val, type === 'Demand' ? low52.price : hi52.price].some(v => v && v >= lower - close * 0.01 && v <= upper + close * 0.01);
    let tf = 'Daily';
    if (nearPoc) tf = type === 'Supply' && hi52.price >= lower && hi52.price <= upper ? 'Daily / Weekly' : 'Weekly';
    if (projected) tf = 'Projection';
    const noteParts = [];
    const incLabels = inc.map(l => l.label.toLowerCase());
    const norm = (s) => s.toLowerCase().replace(/ (top|floor|support|resistance)$/i, '').replace(/^estimated (12-month )?/, '');
    for (const a of items.slice(0, 2)) {
      if (a.source.startsWith('estimated')) continue;
      const key = norm(a.source);
      if (incLabels.some(l => l.includes(key) || key.includes(norm(l)))) continue;
      noteParts.push(`${a.source} ${fmtInr(a.price)} (${fmtDate(a.date)})`);
    }
    if (inc.length) noteParts.push(inc.map(l => `${l.label} ${fmtInr(l.price)}`).join('; '));
    if (projected) noteParts.push('No historical swing level on this side — ATR projection only');
    return {
      type, lower: round(lower, 2), upper: round(upper, 2), tf, strength, status,
      note: noteParts.join('; '), confluences: inc.map(l => l.label), anchors: items.map(a => ({ price: a.price, date: a.date, source: a.source })),
      touches, projected, formed: rows[Math.min(n - 1, Math.max(0, formI))]?.date,
    };
  }

  function mergeZones(list, type) {
    const sorted = [...list].sort((a, b) => type === 'Demand' ? b.upper - a.upper : a.lower - b.lower);
    const out = [];
    for (const z of sorted) {
      const lastZ = out[out.length - 1];
      const overlaps = lastZ && (type === 'Demand' ? z.upper >= lastZ.lower * 0.998 : z.lower <= lastZ.upper * 1.002);
      if (overlaps) {
        lastZ.lower = Math.min(lastZ.lower, z.lower); lastZ.upper = Math.max(lastZ.upper, z.upper);
        lastZ.note = [...new Set([...lastZ.note.split('; '), ...z.note.split('; ')])].join('; ');
        lastZ.confluences = [...new Set([...lastZ.confluences, ...z.confluences])];
        lastZ.anchors = [...lastZ.anchors, ...z.anchors].slice(0, 4);
        lastZ.touches = Math.max(lastZ.touches, z.touches);
        lastZ.strength = ['Strong', 'Medium–Strong', 'Medium', 'Weak', 'Projected'].find(s => [lastZ.strength, z.strength].includes(s)) || lastZ.strength;
        if (['Fresh', 'Tested once'].includes(lastZ.status) && !['Fresh', 'Tested once'].includes(z.status)) lastZ.status = z.status;
      } else out.push({ ...z });
    }
    return out;
  }
  let demandZones = clusterAnchors(demandAnchors, relTol).map(c => makeZone(c, 'Demand')).filter(z => z.upper < close || (z.lower <= close && close <= z.upper));
  demandZones = mergeZones(demandZones, 'Demand').slice(0, 5);
  // Add lower projections if there are fewer than 2 demand zones.
  let lastLow = demandZones.length ? Math.min(...demandZones.map(z => z.lower)) : close;
  for (const k of [1.5, 2.5, 4]) {
    if (demandZones.length >= 2) break;
    const p = round(lastLow - k * atr, 2);
    if (p <= 0) break;
    const z = makeZone({ items: [{ price: p, date: rows[n - 1].date, i: n - 1, source: 'Projected support (ATR-based)' }], mid: p }, 'Demand');
    demandZones.push(z); lastLow = z.lower;
  }

  let supplyZones = clusterAnchors(supplyAnchors, relTol).map(c => makeZone(c, 'Supply')).filter(z => z.lower > close || (z.lower <= close && close <= z.upper));
  supplyZones = mergeZones(supplyZones, 'Supply').slice(0, 5);
  let lastHigh = supplyZones.length ? Math.max(...supplyZones.map(z => z.upper)) : close;
  for (const k of [1.5, 2.5, 4]) {
    if (supplyZones.length >= 2) break;
    const p = round(lastHigh + k * atr, 2);
    const z = makeZone({ items: [{ price: p, date: rows[n - 1].date, i: n - 1, source: 'Projected resistance (ATR-based)' }], mid: p }, 'Supply');
    supplyZones.push(z); lastHigh = z.upper;
  }

  demandZones = demandZones.slice(0, 5).map((z, i) => ({ ...z, id: `D${i + 1}` }));
  supplyZones = supplyZones.slice(0, 5).map((z, i) => ({ ...z, id: `S${i + 1}` }));
  return [...demandZones, ...supplyZones];
}

export function buildSRRows(zones, ctx) {
  const { close, hi52, low52, vp, supertrend, keyLevels } = ctx;
  const d = zones.filter(z => z.type === 'Demand');
  const s = zones.filter(z => z.type === 'Supply');
  const rows = [];
  const dLabels = ['Immediate support', 'Support 2', 'Support 3', 'Major support'];
  d.forEach((z, i) => rows.push([dLabels[i] || `Support ${i + 1}`, `${z.lower.toFixed(2)} – ${z.upper.toFixed(2)}`, `${z.status}. ${z.note}`, z.lower, z.upper]));
  const sLabels = ['Immediate resistance', 'Resistance 2', 'Strong resistance 1', 'Strong resistance 2'];
  s.forEach((z, i) => rows.push([sLabels[i] || `Resistance ${i + 1}`, `${z.lower.toFixed(2)} – ${z.upper.toFixed(2)}`, `${z.status}. ${z.note}`, z.lower, z.upper]));
  rows.push(['Breakout level (trend repair)', keyLevels.breakout.toFixed(2), keyLevels.breakoutNote, null, null]);
  rows.push(['Breakdown level', keyLevels.breakdown.toFixed(2), keyLevels.breakdownNote, null, null]);
  rows.push(['52-week high / low', `${hi52.price.toFixed(2)} / ${low52.price.toFixed(2)}`, `High ${fmtDate(hi52.date)}; low ${fmtDate(low52.date)}; price at ${((close - low52.price) / (hi52.price - low52.price) * 100).toFixed(2)}% of the 52-week range, ${((close / hi52.price - 1) * 100).toFixed(2)}% below the high and ${((close / low52.price - 1) * 100).toFixed(2)}% above the low.`, null, null]);
  rows.push(['Estimated value area (12 months)', `${vp.val.toFixed(2)} – ${vp.vah.toFixed(2)}`, `POC ${fmtInr(vp.poc)}; VAH ${fmtInr(vp.vah)}; VAL ${fmtInr(vp.val)}. Estimated from daily OHLCV, not exchange volume-at-price.`, null, null]);
  return rows;
}
