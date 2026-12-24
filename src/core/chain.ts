/**
 * Roller chain and its sprockets, at the sizes of ASME B29.1 (the #25 to #50
 * chains every parts shop sells): the outline of a sprocket's teeth, and where
 * each link of a chain sits round two or more sprockets, one roller in every
 * tooth gap it wraps.
 */
import type { Vec2, Vec3 } from './types';

export interface ChainSize {
  /** Roller to roller, mm. */
  pitch: number;
  roller: number;
  /** Between the inner plates. */
  inner: number;
  pin: number;
  /** Height and thickness of the side plates. */
  plate: number;
  gauge: number;
  /** Thickness of the teeth of its sprockets. */
  tooth: number;
  kgPerMetre: number;
  /** Breaking load, N. */
  breaks: number;
}

export const CHAINS: Record<string, ChainSize> = {
  '#25': { pitch: 6.35, roller: 3.3, inner: 3.18, pin: 2.31, plate: 5.9, gauge: 0.76, tooth: 2.8, kgPerMetre: 0.13, breaks: 3470 },
  '#35': { pitch: 9.525, roller: 5.08, inner: 4.77, pin: 3.58, plate: 9, gauge: 1.27, tooth: 4.27, kgPerMetre: 0.31, breaks: 7830 },
  '#41': { pitch: 12.7, roller: 7.77, inner: 6.35, pin: 3.58, plate: 9.9, gauge: 1.27, tooth: 5.77, kgPerMetre: 0.39, breaks: 6670 },
  '#40': { pitch: 12.7, roller: 7.92, inner: 7.85, pin: 3.96, plate: 12, gauge: 1.52, tooth: 7.21, kgPerMetre: 0.61, breaks: 13900 },
  '#50': { pitch: 15.875, roller: 10.16, inner: 9.4, pin: 5.08, plate: 15, gauge: 2.03, tooth: 8.71, kgPerMetre: 1.01, breaks: 21700 },
};
export const CHAIN_SIZES = Object.keys(CHAINS);

/** Overall width of a chain, across the heads of its pins. */
export const chainWidth = (c: ChainSize) => r2(c.inner + 4 * c.gauge + 1.6);
/** Radius of the circle the chain's pins run on round a sprocket. */
export const pitchRadius = (chain: string, teeth: number) => CHAINS[chain].pitch / (2 * Math.sin(Math.PI / teeth));
/** Radius to the tips of a sprocket's teeth. */
export const tipRadius = (chain: string, teeth: number) => (CHAINS[chain].pitch * (0.6 + 1 / Math.tan(Math.PI / teeth))) / 2;
/** The widest a hub may be beside the teeth, for the chain's plates to clear it. */
export const hubRoom = (chain: string, teeth: number) => 2 * pitchRadius(chain, teeth) - CHAINS[chain].plate;

const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4 + 0;

/** The outline of a sprocket, anticlockwise, with a gap between teeth on +X. */
export function sprocketOutline(chain: string, teeth: number): Vec2[] {
  const c = CHAINS[chain], rp = pitchRadius(chain, teeth), tip = tipRadius(chain, teeth);
  // the roller sits in an arc a hair bigger than itself, then the flanks open outwards to the tips
  const seat = 0.5025 * c.roller + 0.06, half = ((70 - 45 / teeth) * Math.PI) / 180, steps = teeth > 40 ? 4 : 6;
  const gap: [number, number][] = [];
  for (let i = 0; i <= steps; i++) { const f = (half * i) / steps; gap.push([rp - seat * Math.cos(f), seat * Math.sin(f)]); }
  const [x0, y0] = gap[gap.length - 1], dx = Math.sin(half), dy = Math.cos(half);
  // along the flank to the tip circle, or to the middle of the tooth
  const mid = Math.PI / teeth;
  let t = 0;
  for (let k = 0; k < 60; k++) {
    const n = t + tip / 200, x = x0 + n * dx, y = y0 + n * dy;
    if (Math.hypot(x, y) > tip || Math.atan2(y, x) > 0.93 * mid) break;
    t = n;
  }
  gap.push([x0 + t * dx, y0 + t * dy]);
  const out: Vec2[] = [];
  const both = [...gap.slice(1).reverse().map(([x, y]) => [x, -y] as [number, number]), ...gap];
  for (let k = 0; k < teeth; k++) {
    const a = 2 * mid * k, ca = Math.cos(a), sa = Math.sin(a);
    for (const [x, y] of both) out.push([r4(x * ca - y * sa), r4(x * sa + y * ca)]);
  }
  return out;
}

/** A sprocket as a chain meets it, in the plane it runs in. */
export interface ChainWheel { x: number; y: number; teeth: number; /** Which way one of its tooth gaps faces, radians. */ gap: number }

export interface LaidChain {
  /** The middle of every roller, in order round the loop, an even number of them. */
  rollers: Vec2[];
  /** With two sprockets: how far apart they are drawn, and how far apart this many links needs them. */
  apart?: number;
  wants?: number;
}

/** Lays a chain round sprockets listed anticlockwise: a roller in each gap it wraps, and straight runs between. */
export function layChain(chain: string, wheels: ChainWheel[]): LaidChain {
  const p = CHAINS[chain].pitch, TAU = 2 * Math.PI;
  const R = wheels.map((w) => pitchRadius(chain, w.teeth));
  const n = wheels.length;
  // which way the run from each wheel to the next faces outwards
  const out = wheels.map((w, i) => {
    const q = wheels[(i + 1) % n], d = Math.hypot(q.x - w.x, q.y - w.y);
    return Math.atan2(q.y - w.y, q.x - w.x) - Math.acos(Math.max(-1, Math.min(1, (R[i] - R[(i + 1) % n]) / d)));
  });
  const arcs = wheels.map((w, i) => {
    const step = TAU / w.teeth, from = out[(i + n - 1) % n];
    let to = out[i];
    while (to < from - 1e-9) to += TAU;
    while (to > from + TAU) to -= TAU;
    let a = w.gap + Math.ceil((from - w.gap) / step - 0.08) * step;
    const list: Vec2[] = [];
    for (; a <= to + 0.08 * step; a += step) list.push([w.x + R[i] * Math.cos(a), w.y + R[i] * Math.sin(a)]);
    if (!list.length) { const m = w.gap + Math.round(((from + to) / 2 - w.gap) / step) * step; list.push([w.x + R[i] * Math.cos(m), w.y + R[i] * Math.sin(m)]); }
    return list;
  });
  const runs = arcs.map((a, i) => { const s = a[a.length - 1], e = arcs[(i + 1) % n][0]; return { s, e, long: Math.hypot(e[0] - s[0], e[1] - s[1]) }; });
  const links = runs.map((r) => Math.max(1, Math.round(r.long / p)));
  const total = () => arcs.reduce((s, a) => s + a.length - 1, 0) + links.reduce((s, k) => s + k, 0);
  if (total() % 2) {
    // inner and outer links take turns, so a loop has an even number: the run that minds least gives or takes one
    let best = { i: 0, by: 1, off: Infinity };
    runs.forEach((r, i) => { for (const by of [-1, 1]) if (links[i] + by > 0) { const off = Math.abs(r.long / (links[i] + by) - p); if (off < best.off) best = { i, by, off }; } });
    links[best.i] += best.by;
  }
  const rollers: Vec2[] = [];
  arcs.forEach((a, i) => {
    rollers.push(...a);
    const { s, e } = runs[i];
    for (let k = 1; k < links[i]; k++) rollers.push([s[0] + ((e[0] - s[0]) * k) / links[i], s[1] + ((e[1] - s[1]) * k) / links[i]]);
  });
  const made: LaidChain = { rollers: rollers.map(([x, y]) => [r2(x), r2(y)] as Vec2) };
  if (n === 2) {
    made.apart = Math.hypot(wheels[1].x - wheels[0].x, wheels[1].y - wheels[0].y);
    made.wants = chainCentres(chain, wheels[0].teeth, wheels[1].teeth, made.apart).centres;
  }
  return made;
}

/** The number of links nearest to a centre distance, always even, and the distance at which that many run at the right tension. */
export function chainCentres(chain: string, t1: number, t2: number, centres: number): { links: number; centres: number } {
  const p = CHAINS[chain].pitch, k = ((t2 - t1) / (2 * Math.PI)) ** 2;
  const long = (C: number) => (2 * C) / p + (t1 + t2) / 2 + (k * p) / C;
  const links = 2 * Math.round(long(centres) / 2);
  let lo = centres / 2, hi = centres * 2;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (long(m) < links) lo = m; else hi = m; }
  return { links, centres: (lo + hi) / 2 };
}

/** The pulleys of a chain as a belt has them: where each sprocket is, and the radius its band's inside runs at. */
export const chainPulleys = (chain: string, wheels: ChainWheel[]): Vec3[] =>
  wheels.map((w) => [r4(w.x), r4(w.y), r4(pitchRadius(chain, w.teeth) - CHAINS[chain].plate / 2)]);

/**
 * Which link of a laid chain a point near it belongs to, in the chain's own
 * frame. Link k runs from roller k to the next: even ones are inner links and
 * carry the rollers, odd ones outer links and carry the pins.
 */
export function linkOver(chain: string, rollers: Vec2[]): (x: number, y: number, z: number) => number {
  const c = CHAINS[chain], n = rollers.length, w = c.inner / 2;
  return (x, y, z) => {
    const h = Math.abs(z), outer = h > w + c.gauge + 0.05 ? 1 : 0;
    let best = outer, least = Infinity;
    for (let k = outer; k < n; k += 2) {
      const [ax, ay] = rollers[k], [bx, by] = rollers[(k + 1) % n], ux = bx - ax, uy = by - ay;
      const f = Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / (ux * ux + uy * uy || 1)));
      const d = (x - ax - f * ux) ** 2 + (y - ay - f * uy) ** 2;
      if (d < least) { least = d; best = k; }
    }
    return best;
  };
}

/**
 * How each link has moved from where it was laid, after the chain has gone
 * `gone` links round: the cosine and sine of its turn, then its shift.
 */
export function linksAt(rollers: Vec2[], gone: number): [number, number, number, number][] {
  const n = rollers.length, at = (i: number) => rollers[((i % n) + n) % n];
  const whole = Math.floor(gone), f = gone - whole;
  // between two places of a roller, a smooth curve through its neighbours: round on a sprocket, straight between them
  const place = (i: number): Vec2 => {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const g = (k: 0 | 1) => 0.5 * (2 * p1[k] + (p2[k] - p0[k]) * f + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * f * f + (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * f * f * f);
    return [g(0), g(1)];
  };
  const now = rollers.map((_, i) => place(i + whole));
  return rollers.map(([ax, ay], k) => {
    const [bx, by] = at(k + 1), [cx, cy] = now[k], [dx, dy] = now[(k + 1) % n];
    const a = Math.atan2(dy - cy, dx - cx) - Math.atan2(by - ay, bx - ax), c = Math.cos(a), s = Math.sin(a);
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    return [c, s, (cx + dx) / 2 - (c * mx - s * my), (cy + dy) / 2 - (s * mx + c * my)];
  });
}
