// Shared formatting helpers. Negative numbers use a true minus sign (−) to match the reports.
export const MINUS = '−';

export function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
export function round(x, d = 2) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return null;
  const m = 10 ** d;
  return Math.round((Number(x) + Number.EPSILON) * m) / m;
}
export function clamp(x, lo = 0, hi = 10) { return Math.max(lo, Math.min(hi, x)); }
export function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; }
export function last(a) { return a && a.length ? a[a.length - 1] : null; }
export function sum(a) { return a.reduce((x, y) => x + y, 0); }
export function pctChange(a, b) { return (b && Number.isFinite(a) && Number.isFinite(b)) ? (a / b - 1) * 100 : null; }
export function signed(x, d = 2, suffix = '') {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  const v = round(Number(x), d);
  return (v < 0 ? MINUS : (v > 0 ? '+' : '')) + Math.abs(v).toFixed(d) + suffix;
}
export function fmtPct(x, d = 2) { return signed(x, d, '%'); }
export function fmtAbsPct(x, d = 1) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  return Math.abs(Number(x)).toFixed(d) + '%';
}
export function fmtNum(x, d = 2) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  return Number(x).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtInr(x, d = 2) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  const v = round(Number(x), d);
  return (v < 0 ? MINUS : '') + '₹' + Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtInt(x) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  return Math.round(Number(x)).toLocaleString('en-IN');
}
export function fmtVolShort(x) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  const n = Math.abs(Number(x));
  if (n >= 1e7) return `${(n / 1e7).toFixed(2)} crore`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(2)} lakh`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return fmtInt(n);
}
export function fmtAxisVol(x) {
  if (x === null || x === undefined) return '—';
  const n = Math.abs(Number(x));
  if (n >= 1e7) return `${(n / 1e7).toFixed(1)}Cr`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(0)}L`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(n);
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dateObj(iso) { return new Date(iso + 'T00:00:00Z'); }
export function fmtDate(iso, withYear = true) {
  if (!iso) return '—';
  const d = dateObj(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${withYear ? ' ' + d.getUTCFullYear() : ''}`;
}
export function fmtMonth(ym) {
  if (!ym) return '—';
  const [y, m] = ym.split('-');
  const mi = Number(m) - 1;
  if (mi < 0 || mi > 11) return String(ym);
  return `${MONTHS[mi]} ${y}`;
}
export function fmtMonthShort(ym) {
  if (!ym) return '—';
  const m = Number(ym.split('-')[1]) - 1;
  return MONTHS[m] || String(ym);
}
export function toneOf(x) { return x > 0 ? 'green' : x < 0 ? 'red' : 'muted'; }
export function toneClass(x) { return x > 0 ? 'green' : x < 0 ? 'red' : ''; }
export function pctText(x, d = 2) {
  if (x === null || x === undefined || !Number.isFinite(Number(x))) return '—';
  return fmtPct(x, d);
}
export function decadeLabel(n) {
  return n >= 1e7 ? `${(n / 1e7).toFixed(2)} crore` : n >= 1e5 ? `${(n / 1e5).toFixed(2)} lakh` : fmtInt(n);
}
