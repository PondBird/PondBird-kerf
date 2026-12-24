/**
 * Paths and outlines for pipes, sweeps, lofts and smooth revolves: a smooth
 * spline through route points, straight runs joined by bends of a set radius,
 * trimming and extending a path, sweep frames that do not twist, and outlines
 * resampled to the same number of points so they can be joined up.
 *
 * Plain arrays in and out, so it runs anywhere (the app, the tests, the kernel).
 */
import type { PathCorners, Vec2, Vec3 } from './types';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const dist = (a: Vec3, b: Vec3) => len(sub(a, b));
export const unit3 = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** The path without repeated points. */
export function cleanPath(path: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const q of path) {
    const last = out[out.length - 1];
    if (!last || dist(q, last) > 1e-6) out.push([q[0], q[1], q[2]]);
  }
  return out;
}

export function pathLength(path: Vec3[]): number {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += dist(path[i], path[i - 1]);
  return s;
}

/** The radius of the circle through three points (Infinity when they are in line). */
function circumradius(a: Vec3, b: Vec3, c: Vec3): number {
  const ab = dist(a, b), bc = dist(b, c), ca = dist(c, a);
  const area2 = len(cross3(sub(b, a), sub(c, a)));
  return area2 < 1e-12 ? Infinity : (ab * bc * ca) / (2 * area2);
}

/** The tightest radius a sampled path turns on (Infinity for a straight one). */
export function tightestRadius(path: Vec3[]): number {
  let r = Infinity;
  for (let i = 1; i + 1 < path.length; i++) r = Math.min(r, circumradius(path[i - 1], path[i], path[i + 1]));
  return r;
}

/**
 * A smooth open curve through every point (centripetal Catmull-Rom, so it does not
 * loop or overshoot at uneven spacing), carried straight on at the ends. Sampled
 * finely, then thinned to a point every few degrees of turn or every `maxStep` mm.
 */
export function splineThrough(points: Vec3[], maxStep: number): Vec3[] {
  const P = cleanPath(points);
  const n = P.length;
  if (n < 3) return P;
  const at = (i: number): Vec3 => (i < 0 ? sub(mul(P[0], 2), P[1]) : i >= n ? sub(mul(P[n - 1], 2), P[n - 2]) : P[i]);
  const fine: Vec3[] = [];
  const keep = new Set<number>();
  for (let i = 0; i + 1 < n; i++) {
    keep.add(fine.length);
    span3(at(i - 1), P[i], P[i + 1], at(i + 2), Math.max(8, Math.min(256, Math.ceil(dist(P[i], P[i + 1]) / 0.25))), fine);
  }
  keep.add(fine.length);
  fine.push(P[n - 1]);
  return thin(fine, keep, maxStep);
}

/** Keeps the marked points, and others every 4° of turn or `maxStep` mm. */
function thin(fine: Vec3[], keep: Set<number>, maxStep: number): Vec3[] {
  const out: Vec3[] = [fine[0]];
  let turned = 0, run = 0;
  for (let i = 1; i < fine.length; i++) {
    run += dist(fine[i], fine[i - 1]);
    if (i + 1 < fine.length) {
      const a = unit3(sub(fine[i], fine[i - 1])), b = unit3(sub(fine[i + 1], fine[i]));
      turned += Math.acos(Math.max(-1, Math.min(1, dot3(a, b))));
    }
    if (keep.has(i) || i === fine.length - 1 || turned >= (4 * Math.PI) / 180 || run >= maxStep) {
      out.push(fine[i]);
      turned = 0;
      run = 0;
    }
  }
  return cleanPath(out);
}

/** One corner of a route as it is bent: which way, how far, and the radius it gets. */
export interface CornerFit {
  /** The corner's place among the points given, and among them with repeated ones left out. */
  index: number;
  place: number;
  /** How far the route turns there, in radians. */
  turn: number;
  /** The straight length each side of the corner that the bend takes up. */
  setback: number;
  /** The radius it gets, on the line itself: the one asked for, or less where there is no room for it. */
  radius: number;
  /** Unit vectors along the run in, and from the start of the bend towards its centre. */
  along: Vec3;
  inward: Vec3;
}

/** Corners that turn less than this are taken as straight. */
const STRAIGHT = (0.5 * Math.PI) / 180;

/**
 * The bends at a route's corners. `radius` is one for all of them, or a list with
 * one for each point between the ends. Where two bends are too close for the radii
 * asked for, both are made tighter by as much, so they meet end to end.
 */
export function fitCorners(points: Vec3[], radius: number | readonly number[]): { path: Vec3[]; corners: CornerFit[] } {
  const P: Vec3[] = [], from: number[] = [];
  points.forEach((q, i) => {
    const last = P[P.length - 1];
    if (!last || dist(q, last) > 1e-6) { P.push([q[0], q[1], q[2]]); from.push(i); }
  });
  const n = P.length;
  const corners: CornerFit[] = [];
  const need = new Array<number>(n).fill(0);
  for (let i = 1; i + 1 < n; i++) {
    const a = unit3(sub(P[i], P[i - 1])), b = unit3(sub(P[i + 1], P[i]));
    const turn = Math.acos(Math.max(-1, Math.min(1, dot3(a, b))));
    if (turn < STRAIGHT) continue;
    const R = typeof radius === 'number' ? radius : radius[from[i] - 1] ?? radius[radius.length - 1] ?? 0;
    need[i] = Math.max(0, R) * Math.tan(turn / 2);
    corners.push({ index: from[i], place: i, turn, setback: need[i], radius: R, along: a, inward: unit3(sub(b, mul(a, dot3(a, b)))) });
  }
  let k = 0;
  for (let i = 1; i + 1 < n; i++) {
    if (corners[k]?.place !== i) continue;
    const c = corners[k++];
    // the whole run at an end, less a hair so that some of it is left; shared with the next bend elsewhere
    const share = (j: number, L: number, end: boolean) => { const room = end ? L * 0.999 : L, want = need[i] + need[j]; return want > room ? room / want : 1; };
    const s = Math.min(share(i - 1, dist(P[i], P[i - 1]), i === 1), share(i + 1, dist(P[i + 1], P[i]), i + 2 === n));
    if (s < 1) { c.setback = need[i] * s; c.radius = c.setback / Math.tan(c.turn / 2); }
  }
  return { path: P, corners };
}

/**
 * Straight runs between the points, joined at each corner by an arc of `radius`
 * on the centre line (one for all, or a list with one for each corner). Where two
 * corners are too close for that radius, the bends are made tighter to fit;
 * `tightest` is the smallest radius used.
 */
export function bendsThrough(points: Vec3[], radius: number | readonly number[]): { path: Vec3[]; tightest: number } {
  const { path: P, corners } = fitCorners(points, radius);
  if (!corners.length) return { path: P, tightest: Infinity };
  const at = new Map(corners.map((c) => [c.place, c]));
  const out: Vec3[] = [P[0]];
  let tightest = Infinity;
  for (let i = 1; i + 1 < P.length; i++) {
    const c = at.get(i);
    if (!c) { out.push(P[i]); continue; }
    const R = c.radius;
    tightest = Math.min(tightest, R);
    const start = sub(P[i], mul(c.along, c.setback));
    const centre = add(start, mul(c.inward, R));
    const steps = Math.max(2, Math.min(48, Math.ceil(c.turn / ((5 * Math.PI) / 180))));
    for (let k = 0; k <= steps; k++) {
      const phi = (c.turn * k) / steps;
      out.push(add(centre, add(mul(c.inward, -R * Math.cos(phi)), mul(c.along, R * Math.sin(phi)))));
    }
  }
  out.push(P[P.length - 1]);
  return { path: cleanPath(out), tightest };
}

/** The centre line a pipe or sweep follows, from its route points and how its corners are made. */
export function centreLine(points: Vec3[], corners: PathCorners, bendRadius: number | readonly number[], size: number): { path: Vec3[]; tightest: number } {
  if (corners === 'sharp') return { path: cleanPath(points), tightest: Infinity };
  if (corners === 'bend') return bendsThrough(points, bendRadius);
  const path = splineThrough(points, Math.max(1, Math.min(8, size)));
  return { path, tightest: tightestRadius(path) };
}

/** The sharpest turn at any point of a path, in degrees. */
export function sharpestTurn(path: Vec3[]): number {
  let worst = 0;
  for (let i = 1; i + 1 < path.length; i++) {
    const a = unit3(sub(path[i], path[i - 1])), b = unit3(sub(path[i + 1], path[i]));
    worst = Math.max(worst, (Math.acos(Math.max(-1, Math.min(1, dot3(a, b)))) * 180) / Math.PI);
  }
  return worst;
}

/** The path with `d0` mm taken off the start and `d1` off the end. */
export function trimPath(path: Vec3[], d0: number, d1: number): Vec3[] {
  const cut = (P: Vec3[], d: number): Vec3[] => {
    let left = d;
    for (let i = 1; i < P.length; i++) {
      const L = dist(P[i], P[i - 1]);
      if (left < L) return [add(P[i - 1], mul(unit3(sub(P[i], P[i - 1])), left)), ...P.slice(i)];
      left -= L;
    }
    return [P[P.length - 1]];
  };
  const a = d0 > 0 ? cut(path, d0) : path;
  const b = d1 > 0 ? cut([...a].reverse(), d1).reverse() : a;
  return cleanPath(b);
}

/** The path carried straight on by `d` mm past both ends. */
export function extendPath(path: Vec3[], d: number): Vec3[] {
  const n = path.length;
  const t0 = unit3(sub(path[1], path[0])), t1 = unit3(sub(path[n - 1], path[n - 2]));
  return [sub(path[0], mul(t0, d)), ...path, add(path[n - 1], mul(t1, d))];
}

/**
 * Sweep frames along a path: the tangent at each point (the mean of the runs either
 * side) and a sideways direction carried along without twisting (rotation-minimising
 * frames by double reflection, Wang et al. 2008). The profile's x runs along
 * cross(T, U), its right as seen looking along the path, and its y along U, up for a
 * path that starts level.
 */
export function pathFrames(P: Vec3[]): { T: Vec3[]; U: Vec3[] } {
  const n = P.length;
  const T: Vec3[] = P.map((_, i) => {
    const a = i > 0 ? unit3(sub(P[i], P[i - 1])) : null;
    const b = i < n - 1 ? unit3(sub(P[i + 1], P[i])) : null;
    if (a && b) { const m = unit3(add(a, b)); return dot3(m, m) > 0.5 ? m : b; }
    return (a ?? b)!;
  });
  const t0 = T[0];
  const ref: Vec3 = Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let u = unit3(cross3(cross3(t0, ref), t0));
  const U: Vec3[] = [u];
  for (let i = 0; i < n - 1; i++) {
    const v1 = sub(P[i + 1], P[i]);
    const c1 = dot3(v1, v1);
    const uL = sub(u, mul(v1, (2 / c1) * dot3(v1, u)));
    const tL = sub(T[i], mul(v1, (2 / c1) * dot3(v1, T[i])));
    const v2 = sub(T[i + 1], tL);
    const c2 = dot3(v2, v2);
    u = c2 > 1e-12 ? unit3(sub(uL, mul(v2, (2 / c2) * dot3(v2, uL)))) : unit3(uL);
    U.push(u);
  }
  return { T, U };
}

// ---------------------------------------------------------------------------
// Outlines
// ---------------------------------------------------------------------------

/** Twice the signed area of an outline: positive when it runs anticlockwise. */
export function signedArea2(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s;
}

/** The outline without repeated points (the last not repeating the first), anticlockwise. */
export function cleanOutline(pts: Vec2[], ccw = true): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-6) out.push([p[0], p[1]]);
  }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-6) out.pop();
  if ((signedArea2(out) > 0) !== ccw) out.reverse();
  return out;
}

/**
 * The outline with `n` points, keeping every corner it has: the extra points go
 * along its sides in proportion to their length.
 */
export function resampleOutline(pts: Vec2[], n: number): Vec2[] {
  const m = pts.length;
  if (m >= n) return pts.map((p) => [p[0], p[1]] as Vec2);
  const lens = pts.map((p, i) => { const q = pts[(i + 1) % m]; return Math.hypot(q[0] - p[0], q[1] - p[1]); });
  const total = lens.reduce((a, b) => a + b, 0) || 1;
  const extra = n - m;
  const want = lens.map((l) => (extra * l) / total);
  const count = want.map(Math.floor);
  let left = extra - count.reduce((a, b) => a + b, 0);
  const order = want.map((w, i) => [w - Math.floor(w), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (left <= 0) break; count[i]++; left--; }
  const out: Vec2[] = [];
  for (let i = 0; i < m; i++) {
    const p = pts[i], q = pts[(i + 1) % m];
    for (let k = 0; k <= count[i]; k++) {
      const t = k / (count[i] + 1);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/** Turns a ring (same point count) to start where it lines up best with `prev`, so a loft between them does not twist. */
export function alignOutline(ring: Vec2[], prev: Vec2[]): Vec2[] {
  const n = ring.length;
  const c = (r: Vec2[]) => r.reduce((s, p) => [s[0] + p[0] / r.length, s[1] + p[1] / r.length], [0, 0]);
  const [ax, ay] = c(ring), [bx, by] = c(prev);
  let best = 0, bestCost = Infinity;
  for (let s = 0; s < n; s++) {
    let cost = 0;
    for (let k = 0; k < n && cost < bestCost; k++) {
      const p = ring[(k + s) % n], q = prev[k];
      const dx = p[0] - ax - (q[0] - bx), dy = p[1] - ay - (q[1] - by);
      cost += dx * dx + dy * dy;
    }
    if (cost < bestCost) { bestCost = cost; best = s; }
  }
  return ring.map((_, k) => ring[(k + best) % n]);
}

/** Appends `steps` points of the centripetal Catmull-Rom span from p1 to p2 (without p2). */
function span3(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, steps: number, out: Vec3[]) {
  const t01 = Math.max(1e-4, Math.sqrt(dist(p0, p1))), t12 = Math.max(1e-4, Math.sqrt(dist(p1, p2))), t23 = Math.max(1e-4, Math.sqrt(dist(p2, p3)));
  const m1 = add(sub(p2, p1), sub(mul(sub(p1, p0), t12 / t01), mul(sub(p2, p0), t12 / (t01 + t12))));
  const m2 = add(sub(p2, p1), sub(mul(sub(p3, p2), t12 / t23), mul(sub(p3, p1), t12 / (t12 + t23))));
  for (let k = 0; k < steps; k++) {
    const t = k / steps, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    out.push([
      h00 * p1[0] + h10 * m1[0] + h01 * p2[0] + h11 * m2[0],
      h00 * p1[1] + h10 * m1[1] + h01 * p2[1] + h11 * m2[1],
      h00 * p1[2] + h10 * m1[2] + h01 * p2[2] + h11 * m2[2],
    ]);
  }
}

const to3 = (p: Vec2): Vec3 => [p[0], p[1], 0];
const to2 = (p: Vec3): Vec2 => [p[0], p[1]];

/** A smooth open curve through 2D points (centripetal Catmull-Rom), ends fixed. */
export function smoothOpen2(pts: Vec2[], perSpan = 10): Vec2[] {
  const P = pts.map(to3);
  const n = P.length;
  if (n < 3) return pts.map((p) => [p[0], p[1]] as Vec2);
  const at = (i: number): Vec3 => (i < 0 ? sub(mul(P[0], 2), P[1]) : i >= n ? sub(mul(P[n - 1], 2), P[n - 2]) : P[i]);
  const out: Vec3[] = [];
  for (let i = 0; i + 1 < n; i++) span3(at(i - 1), P[i], P[i + 1], at(i + 2), perSpan, out);
  out.push(P[n - 1]);
  return out.map(to2);
}

/** A closed outline without points given twice in a row, or the first one again at the end. */
export function withoutRepeats(pts: Vec2[]): Vec2[] {
  const out = pts.filter((p, i) => { const q = pts[(i + pts.length - 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
  return out.length >= 3 ? out : pts;
}

/** A smooth closed curve through 2D points (centripetal Catmull-Rom). */
export function smoothClosed2(given: Vec2[], perSpan = 10): Vec2[] {
  const pts = withoutRepeats(given);
  const P = pts.map(to3);
  const n = P.length;
  if (n < 3) return pts.map((p) => [p[0], p[1]] as Vec2);
  const at = (i: number) => P[((i % n) + n) % n];
  const out: Vec3[] = [];
  for (let i = 0; i < n; i++) span3(at(i - 1), at(i), at(i + 1), at(i + 2), perSpan, out);
  return out.map(to2);
}

/**
 * A revolve profile ([radius, z]) made smooth: each run of points off the axis
 * becomes a curve through them. The stretches along the axis, and the sides that
 * meet it, stay straight.
 */
export function smoothProfile(pts: Vec2[]): Vec2[] {
  const n = pts.length;
  if (n < 3) return pts;
  const onAxis = (p: Vec2) => p[0] <= 1e-9;
  const start = pts.findIndex(onAxis);
  // nowhere on the axis: a closed curve (a ring's section)
  if (start < 0) return smoothClosed2(pts).map(([r, z]) => [Math.max(0, r), z] as Vec2);
  // start at a point on the axis, so no run wraps round the end of the list
  const ring = [...pts.slice(start), ...pts.slice(0, start)];
  const out: Vec2[] = [];
  let run: Vec2[] = [ring[0]];
  for (let i = 1; i <= n; i++) {
    const p = ring[i % n];
    run.push(p);
    if (!onAxis(p)) continue;
    // a run from the axis out and back: a curve through the points off the axis, with
    // the sides that meet the axis left straight (a flat base or top stays flat)
    const piece = run.length >= 5 ? [run[0], ...smoothOpen2(run.slice(1, -1)), run[run.length - 1]] : run;
    out.push(...piece.slice(0, -1).map(([r, z]) => [Math.max(0, r), z] as Vec2));
    run = [p];
  }
  return out;
}
