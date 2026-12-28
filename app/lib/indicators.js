// Technical indicators and data preparation.
// Formulas mirror the Python analysis engine used for the saved reports:
// EMA/SMA on closes, Wilder RSI/ATR/ADX, MACD 12/26/9, Bollinger 20/2 (population SD),
// Stochastic RSI 14/14/3/3, OBV, Supertrend 10/3, ISO-week and calendar-month candles.

export function ema(vals, p) {
  const n = vals.length;
  const out = new Array(n).fill(null);
  if (n < p) return out;
  const k = 2 / (p + 1);
  let s = 0;
  for (let i = 0; i < p; i++) s += vals[i];
  out[p - 1] = s / p;
  for (let i = p; i < n; i++) out[i] = vals[i] * k + out[i - 1] * (1 - k);
  return out;
}

export function sma(vals, p) {
  const n = vals.length;
  const out = new Array(n).fill(null);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += vals[i];
    if (i >= p) sum -= vals[i - p];
    if (i >= p - 1) out[i] = sum / p;
  }
  return out;
}

export function rsi(vals, p = 14) {
  const n = vals.length;
  const out = new Array(n).fill(null);
  if (n <= p) return out;
  const gains = [], losses = [];
  for (let i = 1; i < n; i++) {
    const ch = vals[i] - vals[i - 1];
    gains.push(Math.max(ch, 0));
    losses.push(Math.max(-ch, 0));
  }
  let ag = gains.slice(0, p).reduce((a, b) => a + b, 0) / p;
  let al = losses.slice(0, p).reduce((a, b) => a + b, 0) / p;
  out[p] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = p; i < gains.length; i++) {
    ag = (ag * (p - 1) + gains[i]) / p;
    al = (al * (p - 1) + losses[i]) / p;
    out[i + 1] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}

export function macd(vals, fast = 12, slow = 26, sig = 9) {
  const n = vals.length;
  const ef = ema(vals, fast), es = ema(vals, slow);
  const line = new Array(n).fill(null);
  for (let i = 0; i < n; i++) if (ef[i] !== null && es[i] !== null) line[i] = ef[i] - es[i];
  const valid = line.filter(x => x !== null);
  const sigValid = ema(valid, sig);
  const signal = new Array(n).fill(null);
  const off = n - valid.length;
  for (let i = 0; i < sigValid.length; i++) if (sigValid[i] !== null) signal[off + i] = sigValid[i];
  const hist = new Array(n).fill(null);
  for (let i = 0; i < n; i++) if (line[i] !== null && signal[i] !== null) hist[i] = line[i] - signal[i];
  return { line, signal, hist };
}

export function atrWilder(H, L, C, p = 14) {
  const n = C.length;
  const tr = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    tr[i] = i === 0 ? H[i] - L[i] : Math.max(H[i] - L[i], Math.abs(H[i] - C[i - 1]), Math.abs(L[i] - C[i - 1]));
  }
  const out = new Array(n).fill(null);
  if (n < p + 1) return { atr: out, tr };
  out[p] = tr.slice(1, p + 1).reduce((a, b) => a + b, 0) / p;
  for (let i = p + 1; i < n; i++) out[i] = (out[i - 1] * (p - 1) + tr[i]) / p;
  return { atr: out, tr };
}

export function adxWilder(H, L, C, p = 14) {
  const n = C.length;
  const { tr } = atrWilder(H, L, C, p);
  const plusDM = new Array(n).fill(0), minusDM = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = H[i] - H[i - 1], dn = L[i - 1] - L[i];
    plusDM[i] = (up > dn && up > 0) ? up : 0;
    minusDM[i] = (dn > up && dn > 0) ? dn : 0;
  }
  const atr = new Array(n).fill(null);
  if (n > p) {
    atr[p] = tr.slice(1, p + 1).reduce((a, b) => a + b, 0) / p;
    for (let i = p + 1; i < n; i++) atr[i] = (atr[i - 1] * (p - 1) + tr[i]) / p;
  }
  let sp = plusDM.slice(1, p + 1).reduce((a, b) => a + b, 0);
  let sm = minusDM.slice(1, p + 1).reduce((a, b) => a + b, 0);
  const pdi = new Array(n).fill(null), mdi = new Array(n).fill(null), dx = new Array(n).fill(null), adx = new Array(n).fill(null);
  const calc = (i) => {
    if (atr[i] !== null && atr[i] > 0) {
      pdi[i] = 100 * (sp / p) / atr[i];
      mdi[i] = 100 * (sm / p) / atr[i];
      const denom = pdi[i] + mdi[i];
      dx[i] = denom ? 100 * Math.abs(pdi[i] - mdi[i]) / denom : 0;
    }
  };
  if (n > p) calc(p);
  for (let i = p + 1; i < n; i++) {
    sp = sp - sp / p + plusDM[i];
    sm = sm - sm / p + minusDM[i];
    calc(i);
  }
  const first = 2 * p;
  if (n > first) {
    const win = dx.slice(p + 1, first + 1).filter(x => x !== null);
    if (win.length) {
      adx[first] = win.reduce((a, b) => a + b, 0) / p;
      for (let i = first + 1; i < n; i++) if (dx[i] !== null && adx[i - 1] !== null) adx[i] = (adx[i - 1] * (p - 1) + dx[i]) / p;
    }
  }
  return { pdi, mdi, adx };
}

export function bollinger(vals, p = 20, k = 2) {
  const n = vals.length;
  const mid = sma(vals, p), up = new Array(n).fill(null), lo = new Array(n).fill(null);
  for (let i = p - 1; i < n; i++) {
    let m = 0;
    for (let j = i - p + 1; j <= i; j++) m += vals[j];
    m /= p;
    let v = 0;
    for (let j = i - p + 1; j <= i; j++) v += (vals[j] - m) ** 2;
    const sd = Math.sqrt(v / p);
    up[i] = mid[i] + k * sd;
    lo[i] = mid[i] - k * sd;
  }
  return { up, mid, lo };
}

export function stochRsi(vals, rp = 14, sp = 14, kp = 3, dp = 3) {
  const n = vals.length;
  const rs = rsi(vals, rp);
  const st = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (i < rp - 1) continue;
    const win = rs.slice(i - rp + 1, i + 1);
    if (win.some(x => x === null)) continue;
    const mn = Math.min(...win), mx = Math.max(...win);
    st[i] = mx === mn ? 0 : (rs[i] - mn) / (mx - mn) * 100;
  }
  const smooth = (arr, p) => {
    const out = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
      const win = arr.slice(Math.max(0, i - p + 1), i + 1);
      if (win.length === p && win.every(x => x !== null)) out[i] = win.reduce((a, b) => a + b, 0) / p;
    }
    return out;
  };
  const k = smooth(st, kp), d = smooth(k, dp);
  return { k, d, st };
}

export function supertrend(H, L, C, p = 10, mult = 3) {
  const n = C.length;
  const { atr } = atrWilder(H, L, C, p);
  const st = new Array(n).fill(null), dir = new Array(n).fill(null), fub = new Array(n).fill(null), flb = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (atr[i] === null) continue;
    const hl2 = (H[i] + L[i]) / 2, bu = hl2 + mult * atr[i], bl = hl2 - mult * atr[i];
    if (fub[i - 1] === null || fub[i - 1] === undefined) {
      fub[i] = bu; flb[i] = bl; dir[i] = 1; st[i] = bl;
    } else {
      fub[i] = (bu < fub[i - 1] || C[i - 1] > fub[i - 1]) ? bu : fub[i - 1];
      flb[i] = (bl > flb[i - 1] || C[i - 1] < flb[i - 1]) ? bl : flb[i - 1];
      if (st[i - 1] === fub[i - 1] && C[i] > fub[i]) dir[i] = 1;
      else if (st[i - 1] === flb[i - 1] && C[i] < flb[i]) dir[i] = -1;
      else dir[i] = dir[i - 1];
      st[i] = dir[i] === 1 ? flb[i] : fub[i];
    }
  }
  return { st, dir };
}

export function isoWeekKey(ds) {
  const d = new Date(ds + 'T00:00:00Z');
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function aggregateCandles(rows, fmt) {
  const buckets = new Map();
  const order = [];
  for (const r of rows) {
    const key = fmt === 'W' ? isoWeekKey(r.date) : r.date.slice(0, 7);
    let b = buckets.get(key);
    if (!b) {
      b = { key, start: r.date, end: r.date, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume };
      buckets.set(key, b); order.push(key);
    } else {
      b.end = r.date;
      b.high = Math.max(b.high, r.high);
      b.low = Math.min(b.low, r.low);
      b.close = r.close;
      b.volume += r.volume;
    }
  }
  return order.map(k => buckets.get(k));
}

export function candleEma(candles, periods) {
  const closes = candles.map(c => c.close);
  const res = {};
  for (const p of periods) {
    const e = ema(closes, p);
    res[`ema${p}`] = e[e.length - 1];
  }
  return res;
}

export function findPivots(rows, wing = 5) {
  const hi = [], lo = [];
  for (let i = wing; i < rows.length - wing; i++) {
    let isHi = true, isLo = true;
    for (let j = i - wing; j <= i + wing; j++) {
      if (j === i) continue;
      // Left side may tie; the right side must be strictly lower/higher.
      // This picks one pivot for a flat top/bottom instead of none or many.
      if (j < i ? rows[j].high > rows[i].high : rows[j].high >= rows[i].high) isHi = false;
      if (j < i ? rows[j].low < rows[i].low : rows[j].low <= rows[i].low) isLo = false;
    }
    if (isHi) hi.push({ date: rows[i].date, price: rows[i].high, i });
    if (isLo) lo.push({ date: rows[i].date, price: rows[i].low, i });
  }
  return { hi, lo };
}

export function volumeProfile(rows, bins = 28) {
  const pmin = Math.min(...rows.map(r => r.low));
  const pmax = Math.max(...rows.map(r => r.high));
  const step = (pmax - pmin) / bins;
  const vp = new Array(bins).fill(0);
  for (const r of rows) {
    const loB = Math.max(0, Math.min(bins - 1, Math.floor((r.low - pmin) / step)));
    const hiB = Math.max(0, Math.min(bins - 1, Math.floor((r.high - pmin) / step)));
    const cnt = hiB - loB + 1;
    for (let b = loB; b <= hiB; b++) vp[b] += r.volume / cnt;
  }
  const total = vp.reduce((a, b) => a + b, 0);
  const pocI = vp.indexOf(Math.max(...vp));
  const va = new Set([pocI]);
  let acc = vp[pocI];
  while (acc < 0.70 * total) {
    const loI = Math.min(...va) - 1, hiI = Math.max(...va) + 1;
    const cand = [];
    if (loI >= 0) cand.push([vp[loI], loI]);
    if (hiI < bins) cand.push([vp[hiI], hiI]);
    if (!cand.length) break;
    cand.sort((a, b) => b[0] - a[0]);
    va.add(cand[0][1]); acc += cand[0][0];
  }
  const vmax = Math.max(...vp);
  const hvn = [], lvn = [];
  vp.forEach((v, b) => {
    const item = { lo: pmin + b * step, hi: pmin + (b + 1) * step, vol_pct: total ? 100 * v / total : 0 };
    if (v / vmax >= 0.65) hvn.push(item);
    if (v / vmax <= 0.20) lvn.push(item);
  });
  return {
    poc: pmin + (pocI + 0.5) * step,
    vah: pmin + (Math.max(...va) + 1) * step,
    val: pmin + Math.min(...va) * step,
    pmin, pmax, bins: vp.map((v, b) => ({ lo: pmin + b * step, hi: pmin + (b + 1) * step, mid: pmin + (b + 0.5) * step, vol: v })),
    hvn, lvn, rowsUsed: rows.length, from: rows[0].date, to: rows[rows.length - 1].date, total,
  };
}

export function computeIndicators(rows) {
  const n = rows.length;
  const dates = rows.map(r => r.date);
  const O = rows.map(r => r.open), H = rows.map(r => r.high), L = rows.map(r => r.low), C = rows.map(r => r.close), V = rows.map(r => r.volume);
  const e9 = ema(C, 9), e20 = ema(C, 20), e21 = ema(C, 21), e50 = ema(C, 50), e100 = ema(C, 100), e200 = ema(C, 200);
  const s50 = sma(C, 50), s200 = sma(C, 200);
  const r14 = rsi(C, 14);
  const m = macd(C);
  const { atr: atr14, tr } = atrWilder(H, L, C, 14);
  const { pdi, mdi, adx: adx14 } = adxWilder(H, L, C, 14);
  const bb = bollinger(C, 20, 2);
  const srsi = stochRsi(C);
  const obv = new Array(n).fill(0);
  for (let i = 1; i < n; i++) obv[i] = obv[i - 1] + (C[i] > C[i - 1] ? V[i] : (C[i] < C[i - 1] ? -V[i] : 0));
  const stRes = supertrend(H, L, C, 10, 3);
  const vol20 = new Array(n).fill(null);
  for (let i = 19; i < n; i++) {
    let s = 0; for (let j = i - 19; j <= i; j++) s += V[j];
    vol20[i] = s / 20;
  }
  const avgVol20Excl = n >= 21 ? V.slice(n - 21, n - 1).reduce((a, b) => a + b, 0) / 20 : (n ? V.slice(0, Math.max(1, n - 1)).reduce((a, b) => a + b, 0) / Math.max(1, n - 1) : 0);
  const weekly = aggregateCandles(rows, 'W');
  const monthly = aggregateCandles(rows, 'M');
  const wkEma = candleEma(weekly, [9, 10, 20, 50]);
  const moEma = candleEma(monthly, [9, 12, 24]);
  const piv = findPivots(rows, 5);
  const cutoff1y = n > 246 ? dates[n - 246] : dates[0];
  const vpRows = rows.filter(r => r.date >= cutoff1y);
  const vp = volumeProfile(vpRows, 28);
  const startI = Math.max(0, n - 252);
  const emaHist = {
    ema20_10d: e20.slice(Math.max(0, n - 11), n),
    ema50_10d: e50.slice(Math.max(0, n - 11), n),
    ema200_10d: e200.slice(Math.max(0, n - 11), n),
  };
  const chart = {
    dates: dates.slice(startI), open: O.slice(startI), high: H.slice(startI), low: L.slice(startI), close: C.slice(startI),
    ema9: e9.slice(startI), ema20: e20.slice(startI), ema21: e21.slice(startI), ema50: e50.slice(startI), ema100: e100.slice(startI), ema200: e200.slice(startI),
    rsi: r14.slice(startI), macd: m.line.slice(startI), signal: m.signal.slice(startI), hist: m.hist.slice(startI),
    volume: V.slice(startI), vol20: vol20.slice(startI),
  };
  return {
    dates, O, H, L, C, V, TV: rows.map(r => r.totalTradedValue || 0), n, rows,
    ema: { e9, e20, e21, e50, e100, e200 }, sma: { s50, s200 }, rsi: r14, macd: m,
    atr14, tr, pdi, mdi, adx14, bb, srsi, obv, st: stRes.st, sdir: stRes.dir, vol20, avgVol20Excl,
    weekly, monthly, wkEma, moEma, piv, vp, chart, emaHist,
  };
}

export function ohlcIssues(rows) {
  const issues = [];
  let prev = null;
  for (const r of rows) {
    if (!(r.low <= r.open && r.open <= r.high && r.low <= r.close && r.close <= r.high && r.low <= r.high)) issues.push({ type: 'ohlc', date: r.date });
    if (r.volume === null || r.volume === undefined || r.volume < 0) issues.push({ type: 'volume', date: r.date });
    if (prev && r.date <= prev.date) issues.push({ type: 'order', date: r.date });
    prev = r;
  }
  return issues;
}
