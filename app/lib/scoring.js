// Pure scoring and ranking helpers shared by the browser scan and the
// server-side full-universe scan. No network or DOM access.
import { round, clamp, mean } from './format.js';

export const BENCHMARK_INDEX = 'Nifty 500';
export const MIN_HISTORY = 200;      // EMA 200 needs 200 completed sessions.
export const FULL_52W_SESSIONS = 245;
export const HISTORY_MONTHS = 12;    // 4 MCP calls per stock (3 months per call).

// Blueprint V1.0 weights. The first seven component scores come from the same
// rating table used in the single-stock report. The eighth component is
// relative strength versus Nifty 500, replacing the report's setup component,
// so the strength score measures technical condition only.
export const SCORE_WEIGHTS = Object.freeze([
  { key: 'mtf', label: 'Multi-timeframe Trend', weight: 15 },
  { key: 'ema', label: 'EMA Structure', weight: 10 },
  { key: 'mom', label: 'RSI, MACD and Momentum', weight: 10 },
  { key: 'vol', label: 'Volume and Volume Profile', weight: 15 },
  { key: 'pa', label: 'Price Action and Market Structure', weight: 15 },
  { key: 'pat', label: 'Chart and Candlestick Patterns', weight: 10 },
  { key: 'zone', label: 'Demand and Supply Zones', weight: 10 },
  { key: 'rs', label: 'Relative Strength vs Nifty 500', weight: 15 },
]);

const COMPONENT_KEYS = ['mtf', 'ema', 'mom', 'vol', 'pa', 'pat', 'zone'];
const RS_PERIODS = [['1M', 21], ['3M', 63], ['6M', 126], ['1Y', 245]];

const STRENGTH_BANDS = [
  { min: 8.5, label: 'Very Strong', tone: 'bull' },
  { min: 7.5, label: 'Strong', tone: 'bull' },
  { min: 6.5, label: 'Improving / Moderately Strong', tone: 'info' },
  { min: 5.0, label: 'Neutral / Mixed', tone: 'warn' },
  { min: -Infinity, label: 'Weak', tone: 'bear' },
];

export const STRENGTH_LABELS = STRENGTH_BANDS.map(b => b.label);

export const TREND_ALIGNMENT_LABELS = Object.freeze({
  'strong-bull': 'Strong bullish alignment',
  bull: 'Bullish alignment',
  mixed: 'Mixed',
  bear: 'Bearish alignment',
  'strong-bear': 'Strong bearish alignment',
});

export const DECISION_CATEGORIES = Object.freeze([
  'TRADE CANDIDATE', 'WAIT', 'HOLD / TRAIL', 'NO TRADE', 'INSUFFICIENT DATA',
]);

function numOrNull(x) {
  if (x === null || x === undefined || x === '') return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

function strengthBand(score) {
  return STRENGTH_BANDS.find(b => score >= b.min) || STRENGTH_BANDS[STRENGTH_BANDS.length - 1];
}

function trendAlignment(daily, weekly, monthly) {
  const d = daily?.dir, w = weekly?.dir, m = monthly?.dir;
  if (d === 'up' && w === 'up' && m === 'up') return { key: 'strong-bull', label: TREND_ALIGNMENT_LABELS['strong-bull'], tone: 'bull' };
  if (d === 'up' && w === 'up') return { key: 'bull', label: TREND_ALIGNMENT_LABELS.bull, tone: 'bull' };
  if (d === 'down' && w === 'down' && m === 'down') return { key: 'strong-bear', label: TREND_ALIGNMENT_LABELS['strong-bear'], tone: 'bear' };
  if (d === 'down' && w === 'down') return { key: 'bear', label: TREND_ALIGNMENT_LABELS.bear, tone: 'bear' };
  return { key: 'mixed', label: TREND_ALIGNMENT_LABELS.mixed, tone: 'neu' };
}

function decisionMeta(decision) {
  const d = String(decision || 'NO TRADE');
  if (d === 'BUY NOW') return { category: 'TRADE CANDIDATE', tone: 'bull', note: 'Entry trigger confirmed by the rules. This is not an automatic order.' };
  if (d === 'BUY ON RETEST') return { category: 'WAIT', tone: 'warn', note: 'A breakout is confirmed, but the entry is conditional on a retest. Do not chase.' };
  if (d === 'WAIT FOR BREAKOUT') return { category: 'WAIT', tone: 'warn', note: 'Wait for a volume-confirmed close above the trigger before any entry.' };
  if (d === 'WAIT FOR PULLBACK') return { category: 'WAIT', tone: 'warn', note: 'Trend is strong, but the current price has poor reward-to-risk. Wait for the pullback zone.' };
  if (d === 'HOLD / TRAIL STOP LOSS') return { category: 'HOLD / TRAIL', tone: 'info', note: 'Existing-holder management only. This is not a fresh-entry opportunity.' };
  if (d === 'INSUFFICIENT DATA') return { category: 'INSUFFICIENT DATA', tone: 'neu', note: 'Required data is missing. The stock is excluded from the ranking.' };
  if (d === 'AVOID') return { category: 'NO TRADE', tone: 'bear', note: 'Weak structure. No long swing trade is valid.' };
  return { category: 'NO TRADE', tone: 'bear', note: 'Mandatory checks failed or no valid long setup is present.' };
}

function signedPp(x) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  const v = round(Number(x), 2);
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + ' pp';
}

export function cleanMeta(symbol, meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const industry = String(m.industry || '').trim();
  const sector = String(m.sector || '').trim();
  return {
    name: String(m.name || m.company_name || m.company || symbol).trim() || symbol,
    series: String(m.series || '').trim(),
    industry,
    sector,
    sectorSource: String(m.sectorSource || m.sector_source || '').trim(),
    size: String(m.size || '').trim(),
    sectorLabel: String(m.sectorLabel || industry || sector || 'Unclassified').trim() || 'Unclassified',
    query: m.query || symbol,
  };
}

export function buildBenchmarkLookup(rows) {
  const clean = (rows || []).map(r => ({ date: r.date, close: Number(r.close) }))
    .filter(r => typeof r.date === 'string' && r.date && Number.isFinite(r.close) && r.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    dates: clean.map(r => r.date),
    closes: clean.map(r => r.close),
    rows: clean.length,
    from: clean[0]?.date || null,
    to: clean[clean.length - 1]?.date || null,
  };
}

function closeOnOrBefore(lookup, date) {
  if (!date || !lookup.rows) return null;
  let lo = 0, hi = lookup.rows - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lookup.dates[mid] <= date) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans >= 0 ? { date: lookup.dates[ans], close: lookup.closes[ans] } : null;
}

/** Relative strength versus Nifty 500 on matching base dates (percentage points). */
export function computeRelativeStrength(M, lookup) {
  const periods = {};
  const PERIOD_CAP_PP = 25;
  let available = 0, sumPp = 0;
  for (const [key] of RS_PERIODS) {
    const sr = M.stockReturns?.[key];
    periods[key] = null;
    if (!sr || sr.value === null || sr.value === undefined || !sr.baseDate) continue;
    const base = closeOnOrBefore(lookup, sr.baseDate);
    const end = closeOnOrBefore(lookup, M.to);
    if (!base || !end || !(base.close > 0)) continue;
    const benchPct = (end.close / base.close - 1) * 100;
    const pp = Number(sr.value) - benchPct;
    periods[key] = {
      stockPct: round(Number(sr.value), 2),
      benchPct: round(benchPct, 2),
      pp: round(pp, 2),
      baseDate: sr.baseDate,
      benchBaseDate: base.date,
    };
    available++;
    // Cap one extreme period so a single long-horizon move cannot dominate.
    sumPp += Math.max(-PERIOD_CAP_PP, Math.min(PERIOD_CAP_PP, pp));
  }
  if (!available) {
    return { score: null, avgPp: null, periods, headlinePp: null, headlinePeriod: null, reason: 'Nifty 500 comparison is unavailable.' };
  }
  const avgPp = sumPp / available;
  const score = clamp(5 + 0.4 * avgPp, 0, 10);
  const parts = RS_PERIODS.map(([k]) => periods[k]).filter(Boolean);
  // Use the same order as RS_PERIODS for the explanation.
  const labels = RS_PERIODS.filter(([k]) => periods[k]).map(([k]) => `${k} ${signedPp(periods[k].pp)}`);
  const reason = `Outperformance versus Nifty 500: ${labels.join(', ')}. Equal-weight average ${signedPp(avgPp)} with each period capped at ±${PERIOD_CAP_PP} pp; score = 5 + 0.4 × average, capped to 0–10.`;
  const headlinePeriod = periods['3M'] ? '3M' : periods['1M'] ? '1M' : periods['6M'] ? '6M' : '1Y';
  return {
    score: round(score, 2), avgPp: round(avgPp, 2), periods,
    headlinePp: periods[headlinePeriod]?.pp ?? null, headlinePeriod,
    reason: parts.length ? reason : 'Nifty 500 comparison is unavailable.',
  };
}

function discontinuityFlags(M) {
  const flags = [];
  const rows = M.rows || [];
  const from = Math.max(1, rows.length - FULL_52W_SESSIONS);
  const moves = [];
  for (let i = from; i < rows.length; i++) {
    const prev = rows[i - 1]?.close;
    if (!(prev > 0)) continue;
    const ch = (rows[i].close / prev - 1) * 100;
    if (Math.abs(ch) >= 20) moves.push(`${rows[i].date} (${ch > 0 ? '+' : '−'}${Math.abs(ch).toFixed(1)}%)`);
  }
  if (moves.length) flags.push(`Single-day move of 20% or more on ${moves.slice(-3).join(', ')} — check for a split, bonus or circuit event.`);
  if (M.circuitDays >= 1 && !moves.length) flags.push(`${M.circuitDaysText}. Entry or exit may be restricted.`);
  if (M.n < FULL_52W_SESSIONS) flags.push(`Only ${M.n} sessions of history: EMA 200 is valid, but the 52-week range uses a shorter window.`);
  return flags;
}

function summarisePlan(plan) {
  if (!plan) return null;
  return {
    kind: plan.kind || '',
    setupType: plan.setupType || '',
    decision: plan.decision || '',
    entryZone: Array.isArray(plan.entryZone) ? plan.entryZone.map(v => round(v, 2)) : null,
    entryRef: round(plan.entryRef, 2),
    stop: round(plan.stop, 2),
    hardStop: round(plan.hardStop ?? plan.stop, 2),
    riskPct: round(plan.riskPct, 2),
    valid: !!plan.valid,
    targets: (plan.targets || []).map(t => ({ price: round(t.price, 2), rr: round(t.rr, 2), upsidePct: round(t.upsidePct, 2) })),
    level: plan.level !== undefined && plan.level !== null ? round(plan.level, 2) : null,
    trigger: plan.trigger || '',
    invalidation: plan.invalidation || '',
    breakoutFail: plan.breakoutFail || '',
    holding: plan.holding || '',
    source: plan.source || '',
  };
}

export function buildRow(M, meta, rs) {
  const ratingRows = Array.isArray(M.ratingRows) ? M.ratingRows : [];
  if (ratingRows.length < 7) return null;
  const components = ratingRows.slice(0, 7).map((r, i) => {
    const score = numOrNull(r[2]);
    return {
      key: COMPONENT_KEYS[i], label: r[0], weight: Number(r[1]) || 0,
      score: score === null ? null : round(score, 2), reason: r[3] || '',
    };
  });
  components.push({
    key: 'rs', label: 'Relative Strength vs Nifty 500', weight: 15,
    score: rs.score === null ? null : round(rs.score, 2), reason: rs.reason,
  });
  const coveredWeight = components.reduce((a, c) => a + (c.score !== null ? c.weight : 0), 0);
  if (!(coveredWeight > 0)) return null;
  const weighted = components.reduce((a, c) => a + (c.score !== null ? c.score * c.weight : 0), 0);
  const score = round(weighted / coveredWeight, 2);
  for (const c of components) {
    c.contribution = c.score !== null ? round(c.score * c.weight / coveredWeight, 2) : null;
  }
  const coveragePct = round(coveredWeight, 0);
  const band = strengthBand(score);
  const align = trendAlignment(M.daily, M.weekly, M.monthly);
  const decision = M.decision || 'NO TRADE';
  const dm = decisionMeta(decision);
  const setupScore = numOrNull(ratingRows[7]?.[2]);
  const demand = (M.zones || []).filter(z => z.type === 'Demand').sort((a, b) => b.upper - a.upper);
  const supply = (M.zones || []).filter(z => z.type === 'Supply').sort((a, b) => a.lower - b.lower);
  const D1 = demand[0], S1 = supply[0];
  const zoneSummary = z => z ? { lower: round(z.lower, 2), upper: round(z.upper, 2), status: z.status || '', note: z.note || '' } : null;
  const emaStack = M.stackUp ? 'Bullish' : M.stackDown ? 'Bearish' : 'Mixed';
  const emaStackTone = M.stackUp ? 'bull' : M.stackDown ? 'bear' : 'neu';
  const flags = discontinuityFlags(M);
  const sectorLabel = meta.sectorLabel || meta.industry || meta.sector || 'Unclassified';

  return {
    rank: 0,
    symbol: M.symbol,
    name: meta.name || M.symbol,
    sector: sectorLabel,
    sectorSource: meta.industry ? 'industry' : (meta.sector ? (meta.sectorSource || 'bundled metadata') : 'unclassified'),
    sectorRaw: meta.sector || '',
    industry: meta.industry || '',
    series: meta.series || '',
    price: round(M.close, 2),
    dayPct: round(M.last?.pct, 2),
    score,
    strengthLabel: band.label,
    strengthTone: band.tone,
    coveragePct,
    dailyDir: M.daily?.dir || 'sideways',
    weeklyDir: M.weekly?.dir || 'sideways',
    monthlyDir: M.monthly?.dir || 'sideways',
    trendAlignment: align.key,
    trendAlignmentLabel: align.label,
    trendAlignmentTone: align.tone,
    emaStack,
    emaStackTone,
    emaAbove: M.emaCounts?.above ?? null,
    emaTotal: M.emaCounts?.total ?? 6,
    rsi: round(M.rsi14, 2),
    adx: round(M.adx?.adx, 2),
    volRatio: round(M.volume?.ratio, 2),
    avgTurnoverCr: round(mean((M.rows || []).slice(-20).map(r => r.close * r.volume)) / 1e7, 2),
    atrPct: round(M.atrPct, 2),
    rsScore: rs.score,
    rsAvgPp: rs.avgPp,
    rsHeadlinePp: rs.headlinePp,
    rsHeadlinePeriod: rs.headlinePeriod,
    rsPeriods: rs.periods,
    setupScore: setupScore === null ? null : round(setupScore, 2),
    setupStatus: M.setupStatus || '',
    decision,
    decisionCategory: dm.category,
    decisionTone: dm.tone,
    decisionNote: dm.note,
    verdict: M.verdict ? { a: M.verdict.a || '', n: M.verdict.n || '' } : null,
    plan: summarisePlan(M.plan),
    levels: {
      support: zoneSummary(D1),
      resistance: zoneSummary(S1),
      breakout: round(M.keyLevels?.breakout, 2),
      breakdown: round(M.keyLevels?.breakdown, 2),
      hi52: round(M.hi52?.price, 2),
      low52: round(M.low52?.price, 2),
      hi52Date: M.hi52?.date || null,
      low52Date: M.low52?.date || null,
    },
    setupChecks: (M.setupRows || []).map(r => ({
      name: r[0], status: r[1]?.[0] || '', tone: r[1]?.[1] || 'neu', note: r[2] || '',
    })),
    components,
    dataFlags: flags,
    dataDate: M.to,
    sessions: M.n,
  };
}

/** Stable ranking used by both scans. */
export function rankRows(rows) {
  rows.sort((a, b) => (b.score - a.score) || (b.coveragePct - a.coveragePct)
    || ((b.rsScore ?? -1) - (a.rsScore ?? -1)) || ((b.setupScore ?? -1) - (a.setupScore ?? -1))
    || a.symbol.localeCompare(b.symbol));
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

export function summariseIndex(rows, name = BENCHMARK_INDEX) {
  const clean = (rows || []).map(r => ({ date: r.date, close: Number(r.close) }))
    .filter(r => r.date && Number.isFinite(r.close) && r.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const n = clean.length;
  if (!n) return null;
  const last = clean[n - 1];
  const ret = days => (n > days ? round((last.close / clean[n - 1 - days].close - 1) * 100, 2) : null);
  return {
    name,
    date: last.date,
    close: round(last.close, 2),
    sessions: n,
    returns: {
      '1D': n > 1 ? round((last.close / clean[n - 2].close - 1) * 100, 2) : null,
      '1W': ret(5), '1M': ret(21), '3M': ret(63), '6M': ret(126), '1Y': ret(245),
    },
  };
}

export function normaliseBreadth(raw, fallbackDate) {
  if (!raw || typeof raw !== 'object') return null;
  const advances = numOrNull(raw.advances), declines = numOrNull(raw.declines);
  if (advances === null || declines === null) return null;
  return {
    date: raw.date || fallbackDate || null,
    total: numOrNull(raw.total_stocks),
    advances, declines,
    unchanged: numOrNull(raw.unchanged) || 0,
    adRatio: numOrNull(raw.ad_ratio) ?? (declines ? round(advances / declines, 2) : null),
  };
}

export function normaliseMood(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const vix = raw.india_vix || null;
  const sb = raw.stock_breadth || null;
  const ib = raw.index_breadth || null;
  return {
    date: raw.date || null,
    vix: vix ? {
      level: numOrNull(vix.level), change1d: numOrNull(vix.change_1d_pct),
      direction: vix.vs_1w_ago?.direction || null,
    } : null,
    benchmarks: raw.benchmarks || null,
    stockBreadth: sb ? { up: numOrNull(sb.up), down: numOrNull(sb.down), upPct: numOrNull(sb.up_pct), reading: sb.reading || '' } : null,
    indexBreadth: ib ? { up: numOrNull(ib.up), down: numOrNull(ib.down), upPct: numOrNull(ib.up_pct), reading: ib.reading || '', equityIndices: numOrNull(ib.equity_indices) } : null,
  };
}
