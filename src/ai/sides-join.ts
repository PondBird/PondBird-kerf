/**
 * Keeps the drawn parts together. Kerf moves, sizes and traces each part of a
 * drawing by itself, to lie where the picture shows it; what touched in the
 * drawing must still touch afterwards, or the model comes out with daylight
 * between its parts. A part that sits on another one stays on it.
 */
import type { Vec2 } from '../core/types';
import { sideAxes, spanAlong, type Side, type SideShape, type SideShapes } from './sides';

/** Two parts that touch as they are drawn. */
export interface Joint {
  /** The smaller one, and the one it touches. */
  part: string;
  to: string;
  /** Drawn on the face of the other rather than beside it: how far it reaches over the edge of it, at the most, in mm. */
  on: number | null;
  /** How far the two reach into each other as drawn, in mm. */
  deep: number;
}

type Ring = Vec2[];
const add = (a: Vec2, b: Vec2, k = 1): Vec2 => [a[0] + k * b[0], a[1] + k * b[1]];
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const area = (p: Ring) => Math.abs(p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * y; }, 0) / 2);

export function insideRing(p: Vec2, ring: Ring): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > p[1]) !== (by > p[1]) && p[0] < ((bx - ax) * (p[1] - ay)) / (by - ay) + ax) c = !c;
  }
  return c;
}

/** The nearest point of a closed line to a point. */
export function nearestOn(p: Vec2, ring: Ring): { at: Vec2; d: number } {
  let at = ring[0], d = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], dx = ring[i][0] - ax, dy = ring[i][1] - ay, t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
    const q: Vec2 = [ax + t * dx, ay + t * dy], l = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (l < d) { d = l; at = q; }
  }
  return { at, d };
}

const crosses = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => {
  const s = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return s(a, b, c) * s(a, b, d) < 0 && s(c, d, a) * s(c, d, b) < 0;
};

/** How far apart two outlines are, with the two points nearest each other; 0 where they meet or cover each other. */
export function apart(a: Ring, b: Ring): { d: number; from: Vec2; to: Vec2 } {
  let best = { d: Infinity, from: a[0], to: b[0] };
  for (const p of a) { const q = nearestOn(p, b); if (q.d < best.d) best = { d: q.d, from: p, to: q.at }; }
  for (const p of b) { const q = nearestOn(p, a); if (q.d < best.d) best = { d: q.d, from: q.at, to: p }; }
  if (best.d === 0 || insideRing(a[0], b) || insideRing(b[0], a)) return { ...best, d: 0 };
  // two bars laid across each other have no corner inside
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (crosses(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return { ...best, d: 0 };
  return best;
}

/** How wide an outline is where it is narrowest between two stretches of its edge, in mm: 0 where it folds over itself, and falls into pieces when it is built. */
export function neck(ring: Ring): number {
  const n = ring.length, along = [0];
  for (let i = 0; i < n; i++) along.push(along[i] + Math.hypot(ring[(i + 1) % n][0] - ring[i][0], ring[(i + 1) % n][1] - ring[i][1]));
  const round = along[n];
  let least = Infinity;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const a = ring[j], b = ring[(j + 1) % n];
    if (i === j || i === (j + 1) % n) continue;
    if (j > i + 1 && crosses(ring[i], ring[(i + 1) % n], a, b)) return 0;
    // from each corner and from the middle of each edge
    for (const half of [0, 0.5]) {
      const o = ring[(i + 1) % n], p: Vec2 = [ring[i][0] + half * (o[0] - ring[i][0]), ring[i][1] + half * (o[1] - ring[i][1])], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))), q: Vec2 = [a[0] + t * dx, a[1] + t * dy], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (d >= least) continue;
      // the way round to it is long, so it is a narrow place and not a corner; and what lies between is the part, not a notch in it
      const s = Math.abs(along[i] + half * (along[i + 1] - along[i]) - along[j] - t * (along[j + 1] - along[j])), way = Math.min(s, round - s);
      if (way > 3 * d && (d < 1e-6 || insideRing([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], ring))) least = d;
    }
  }
  return least;
}

/** Whether an outline made from another is folded or pinched where the first was not. */
export const spoilt = (ring: Ring, was: Ring, size: number) => { const now = neck(ring); return now < 0.004 * size && now < 0.6 * neck(was); };

/** The outermost ring of a part on a side, thinned to the points that shape it. */
export function outlineOn(all: SideShapes, side: Side, part: string): Ring[] {
  return (all[side] ?? []).filter((s) => s.part === part && s.rings.length).map((s) => thin(s.rings[0]));
}
function thin(ring: Ring): Ring {
  if (ring.length <= 24) return ring;
  const step = ring.length / 24;
  return Array.from({ length: 24 }, (_, k) => ring[Math.floor(k * step)]);
}

const nearest = (A: Ring[], B: Ring[]) => A.flatMap((a) => B.map((b) => apart(a, b))).reduce((m, q) => (q.d < m.d ? q : m), { d: Infinity, from: [0, 0] as Vec2, to: [0, 0] as Vec2 });
/** How far the points of a part lie outside another one, at the most. */
const outside = (A: Ring[], B: Ring[]) => Math.max(0, ...A.flat().map((p) => (B.some((b) => insideRing(p, b)) ? 0 : Math.min(...B.map((b) => nearestOn(p, b).d)))));

/** How far apart two parts are, seen from one side. */
export const gapOn = (all: SideShapes, side: Side, a: string, b: string) => nearest(outlineOn(all, side, a), outlineOn(all, side, b));

/** The parts that touch each other in a drawing, seen from the side the picture shows best. */
export function jointsOf(all: SideShapes, side: Side, size: number): Joint[] {
  const parts = [...new Set((all[side] ?? []).filter((s) => s.rings.length).map((s) => s.part))], { through } = sideAxes(side), out: Joint[] = [];
  const rings = parts.map((p) => outlineOn(all, side, p)), deep = parts.map((p) => spanAlong(all, through, p)), big = rings.map((r) => r.reduce((s, q) => s + area(q), 0));
  const touch = 0.006 * size;
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    const a = deep[i], b = deep[j];
    // one behind the other with air between them only looks as if it touched
    if (a && b && Math.max(a.lo - b.hi, b.lo - a.hi) > 1.5 * touch) continue;
    if (nearest(rings[i], rings[j]).d > touch) continue;
    const [s, l] = big[i] <= big[j] ? [i, j] : [j, i], over = outside(rings[s], rings[l]), own = Math.sqrt(big[s]);
    const pts = rings[s].flat(), mid: Vec2 = [pts.reduce((t, p) => t + p[0], 0) / pts.length, pts.reduce((t, p) => t + p[1], 0) / pts.length];
    out.push({ part: parts[s], to: parts[l], on: over < 0.35 * own && big[s] < 0.5 * big[l] && rings[l].some((r) => insideRing(mid, r)) ? over : null, deep: into(rings[s], rings[l]) });
  }
  // one that sits on a face is held by that one: what else it happens to touch is chance
  return out.filter((j) => { const held = out.filter((q) => q.on !== null && q.part === j.part).sort((p, q) => p.on! - q.on!)[0]; return !held || held === j; });
}

/** How far two parts reach into each other: how far one would have to be moved, across or up, to come free. */
function into(A: Ring[], B: Ring[]): number {
  return Math.max(0, Math.min(...[0, 1].map((k) => { const a = A.flat().map((p) => p[k]), b = B.flat().map((p) => p[k]); return Math.min(Math.max(...a) - Math.min(...b), Math.max(...b) - Math.min(...a)); })));
}

/** How much further than it was drawn a part has sunk into the one it stands against: one that swallows its neighbour hides it. */
export const sunk = (j: Joint, A: Ring[], B: Ring[]) => (j.on === null ? Math.max(0, into(A, B) - j.deep) : 0);

/** What a joint has come apart by, in mm: air between the two, and how much further one that sits on the other now reaches over its edge. */
export function strain(j: Joint, A: Ring[], B: Ring[]): number {
  return j.on === null ? nearest(A, B).d : Math.max(0, outside(A, B) - j.on);
}

/** Where a ray from `p` along `n` first meets an outline, in mm, or null. */
function reach(p: Vec2, n: Vec2, rings: Ring[]): number | null {
  let best: number | null = null;
  for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j], e: Vec2 = [ring[i][0] - a[0], ring[i][1] - a[1]], det = e[0] * n[1] - e[1] * n[0];
    if (Math.abs(det) < 1e-9) continue;
    const w: Vec2 = [a[0] - p[0], a[1] - p[1]], t = (e[0] * w[1] - e[1] * w[0]) / det, s = (n[0] * w[1] - n[1] * w[0]) / det;
    if (s >= -1e-9 && s <= 1 + 1e-9 && t > -1e-6 && (best === null || t < best)) best = Math.max(0, t);
  }
  return best;
}

/**
 * An outline whose end that faces another part is drawn out to meet it. The end
 * takes the shape of what it meets, so no sliver of air is left between them.
 */
export function drawnOut(ring: Ring, to: Ring[], size: number): Ring | null {
  const g = nearest([ring], to);
  if (!(g.d > 1e-6) || !Number.isFinite(g.d)) return null;
  let n: Vec2 = [(g.to[0] - g.from[0]) / g.d, (g.to[1] - g.from[1]) / g.d];
  // straight along or up, unless it plainly goes at an angle
  for (const e of [[1, 0], [-1, 0], [0, 1], [0, -1]] as Vec2[]) if (dot(n, e) > 0.8) n = e;
  const side: Vec2 = [-n[1], n[0]], over = to.flat().map((p) => dot(p, side)), lo = Math.min(...over), hi = Math.max(...over), most = Math.max(2.2 * g.d, g.d + 0.03 * size);
  // only its near end: the far side of a thin part stays where it is
  const along = ring.map((p) => dot(p, n)), deep = Math.min(Math.max(0.018 * size, 0.6 * g.d), 0.4 * (Math.max(...along) - Math.min(...along)));
  const front = Math.max(...ring.filter((p) => { const s = dot(p, side); return s > lo - 0.02 * size && s < hi + 0.02 * size; }).map((p) => dot(p, n)), dot(g.from, n));
  // the points of the end, and how far each has to go
  const hits = ring.map((p) => (dot(p, n) < front - deep ? null : reach(p, n, to)));
  const moves = ring.map((p, i) => {
    if (dot(p, n) < front - deep) return 0;
    const t = hits[i];
    if (t !== null && t <= most) return t;
    // beside the other part: along with the end it belongs to
    const s = dot(p, side);
    return s < lo - 0.25 * (hi - lo) - 0.03 * size || s > hi + 0.25 * (hi - lo) + 0.03 * size ? 0 : g.d + front - dot(p, n);
  });
  if (!moves.some((m) => m > 0)) return null;
  const out = tidied(ring.map((p, i) => add(p, n, moves[i])));
  return nearest([out], to).d < 0.35 * g.d + 1e-3 && area(out) > 0.85 * area(ring) ? out : null;
}

/** Points of an outline that all but lie on a neighbour's edge put exactly on it, so that two parts share one clean line. */
export function shared(ring: Ring, others: Ring[], near: number): Ring {
  const at = ring.map((p) => { let best = { at: p, d: near }; for (const o of others) { const q = nearestOn(p, o); if (q.d < best.d) best = q; } return best.at; });
  return tidied(at);
}

/** Without points on top of each other, or on the straight line between their neighbours. */
export function tidied(ring: Ring): Ring {
  let out = ring.filter((p, i) => { const q = ring[(i + 1) % ring.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-3; });
  for (let again = true; again && out.length > 3;) {
    again = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const a = out[(i + out.length - 1) % out.length], b = out[i], c = out[(i + 1) % out.length], u: Vec2 = [b[0] - a[0], b[1] - a[1]], v: Vec2 = [c[0] - b[0], c[1] - b[1]], lu = Math.hypot(...u), lv = Math.hypot(...v), w = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const off = Math.abs(u[0] * v[1] - u[1] * v[0]) / Math.max(1e-9, w);
      // on the line, or there and back again
      if (off < 0.02 * Math.min(lu, lv) + 1e-3 || dot(u, v) < -0.985 * lu * lv) { out = out.filter((_, k) => k !== i); again = true; i--; }
    }
  }
  return out.length >= 3 ? out : ring;
}

/** A part shifted through a side, so that it touches the other again where the drawing had them touch. */
export function depthGap(was: SideShapes, now: SideShapes, side: Side, j: Joint, size: number): number {
  const { through } = sideAxes(side), of = (all: SideShapes) => { const a = spanAlong(all, through, j.part), b = spanAlong(all, through, j.to); return a && b ? { front: a.lo - b.hi, back: b.lo - a.hi } : null; };
  const p = of(was), q = of(now);
  if (!p || !q) return 0;
  const least = 0.002 * size;
  if (q.front > Math.max(least, p.front + 1e-6)) return -(q.front - Math.max(0, Math.min(p.front, least)));
  if (q.back > Math.max(least, p.back + 1e-6)) return q.back - Math.max(0, Math.min(p.back, least));
  return 0;
}

export const shapeOf = (all: SideShapes, side: Side, part: string): SideShape | null => { const l = (all[side] ?? []).filter((s) => s.part === part && s.rings.length); return l.length === 1 ? l[0] : null; };
