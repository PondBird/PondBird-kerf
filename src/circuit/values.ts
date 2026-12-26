/** Component values as people write them: 4.7k, 100n, 2k2, 1M. */
const UNITS: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9, R: 1, r: 1 };

export function parseValue(text: string | number | undefined, fallback = 0): number {
  if (typeof text === 'number') return text;
  const s = (text ?? '').trim().replace(/\s+/g, '').replace(/(ohms?|Ω|F|H|V|A|Hz)$/i, '');
  const mid = /^(\d+)([pnuµμmkKMGRr])(\d+)$/.exec(s);
  if (mid) return Number(`${mid[1]}.${mid[3]}`) * UNITS[mid[2]];
  const m = /^([+-]?\d*\.?\d+(?:e[+-]?\d+)?)([pnuµμmkKMGRr]?)$/i.exec(s);
  if (!m) return fallback;
  return Number(m[1]) * (m[2] ? UNITS[m[2]] ?? 1 : 1);
}

export const isValue = (text: string) => Number.isFinite(parseValue(text, NaN));

/** 4700 → "4.7 k", for putting a unit after. */
export function si(v: number, unit = ''): string {
  if (!v) return `0 ${unit}`.trim();
  const a = Math.abs(v);
  const [f, p] = a >= 1e9 ? [1e9, 'G'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e3 ? [1e3, 'k'] : a >= 1 ? [1, ''] : a >= 1e-3 ? [1e-3, 'm'] : a >= 1e-6 ? [1e-6, 'µ'] : a >= 1e-9 ? [1e-9, 'n'] : [1e-12, 'p'];
  const n = v / f;
  return `${Number(n.toPrecision(3))} ${p}${unit}`.trim();
}

const BANDS = ['#1a1a1a', '#6b3d1e', '#c62828', '#ef7d1a', '#f2d024', '#2e8b3a', '#2458c5', '#7a3fa0', '#8a8f96', '#f5f5f0'];
/** The colour bands of a resistor: two digits, the multiplier, and 5 % gold. */
export function resistorBands(ohms: number): string[] {
  if (!(ohms > 0)) return ['#1a1a1a'];
  let e = Math.floor(Math.log10(ohms)) - 1, d = Math.round(ohms / 10 ** e);
  if (d >= 100) { d = Math.round(d / 10); e++; }
  const mult = e === -1 ? '#c9a227' : e === -2 ? '#c0c4c9' : BANDS[Math.max(0, Math.min(9, e))];
  return [BANDS[Math.floor(d / 10)], BANDS[d % 10], mult, '#c9a227'];
}
