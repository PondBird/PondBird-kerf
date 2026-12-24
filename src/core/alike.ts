/**
 * Whether two solids are the same part, wherever they are and however they are
 * turned: one drawing, one mould, one programme on the mill does for both. A
 * left-hand part and its mirror image are two different parts unless the shape
 * is its own mirror image, as a wheel is.
 */
import type { Manifold } from 'manifold-3d';

/** Points and weights on a triangle that add up any cubic exactly. */
const RULE: [number, number, number, number][] = [[1 / 3, 1 / 3, 1 / 3, -27 / 48], [0.6, 0.2, 0.2, 25 / 48], [0.2, 0.6, 0.2, 25 / 48], [0.2, 0.2, 0.6, 25 / 48]];

/** Numbers that do not change when a solid is moved or turned. The two in `hand` change sign in a mirror. */
export interface ShapePrint { volume: number; area: number; spread: [number, number, number]; hand: [number, number] }

export function shapePrint(m: Manifold): ShapePrint {
  const mesh = m.getMesh(), P = mesh.vertProperties, T = mesh.triVerts, np = mesh.numProp;
  const n = T.length / 3, normal = new Float64Array(3 * n), areas = new Float64Array(n);
  const c = [0, 0, 0];
  let area = 0;
  const at = (t: number, k: number, axis: number) => P[T[3 * t + k] * np + axis];
  for (let t = 0; t < n; t++) {
    const e = [0, 1, 2].map((x) => at(t, 1, x) - at(t, 0, x)), f = [0, 1, 2].map((x) => at(t, 2, x) - at(t, 0, x));
    const w = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(w[0], w[1], w[2]);
    if (!(l > 0)) continue;
    areas[t] = l / 2;
    area += l / 2;
    for (let x = 0; x < 3; x++) { normal[3 * t + x] = w[x] / l; c[x] += (l / 6) * (at(t, 0, x) + at(t, 1, x) + at(t, 2, x)); }
  }
  if (!(area > 0)) return { volume: 0, area: 0, spread: [0, 0, 0], hand: [0, 0] };
  for (let x = 0; x < 3; x++) c[x] /= area;
  // how the surface is spread about its middle, second and third moments
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0], v = [0, 0, 0];
  const r = [0, 0, 0];
  const point = (t: number, q: [number, number, number, number]) => { for (let x = 0; x < 3; x++) r[x] = q[0] * at(t, 0, x) + q[1] * at(t, 1, x) + q[2] * at(t, 2, x) - c[x]; };
  for (let t = 0; t < n; t++) {
    if (!areas[t]) continue;
    for (const q of RULE) {
      point(t, q);
      const w = areas[t] * q[3], rr = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
      for (let i = 0; i < 3; i++) { v[i] += w * rr * r[i]; for (let j = 0; j < 3; j++) M[3 * i + j] += w * r[i] * r[j]; }
    }
  }
  const trace = M[0] + M[4] + M[8], size = Math.sqrt(trace / area) || 1;
  for (let i = 0; i < 9; i++) M[i] /= trace || 1;
  for (let i = 0; i < 3; i++) v[i] /= area * size ** 3;
  const times = (u: number[]) => [0, 1, 2].map((i) => M[3 * i] * u[0] + M[3 * i + 1] * u[1] + M[3 * i + 2] * u[2]);
  const triple = (a: number[], b: number[], d: number[]) => a[0] * (b[1] * d[2] - b[2] * d[1]) + a[1] * (b[2] * d[0] - b[0] * d[2]) + a[2] * (b[0] * d[1] - b[1] * d[0]);
  // lopsided the one way or the other, and twisted like a left or a right-hand screw
  const mv = times(v), lopsided = triple(v, mv, times(mv));
  let twist = 0;
  for (let t = 0; t < n; t++) {
    if (!areas[t]) continue;
    point(t, RULE[0]);
    const k = [normal[3 * t], normal[3 * t + 1], normal[3 * t + 2]];
    twist += (areas[t] * triple(r, k, times(k))) / (area * size);
  }
  const minors = M[0] * M[4] - M[1] * M[3] + M[0] * M[8] - M[2] * M[6] + M[4] * M[8] - M[5] * M[7];
  return { volume: m.volume(), area, spread: [size, minors, triple(M.slice(0, 3), M.slice(3, 6), M.slice(6, 9))], hand: [lopsided, twist] };
}

const near = (a: number, b: number, share: number) => Math.abs(a - b) <= share * Math.max(Math.abs(a), Math.abs(b));

/** Whether two solids are the same part ('same'), one the mirror image of the other ('mirrored'), or different (null). */
export function compareShapes(a: ShapePrint, b: ShapePrint): 'same' | 'mirrored' | null {
  if (!near(a.volume, b.volume, 1e-4) || !near(a.area, b.area, 1e-4) || !near(a.spread[0], b.spread[0], 1e-4)) return null;
  if (Math.abs(a.spread[1] - b.spread[1]) > 1e-5 || Math.abs(a.spread[2] - b.spread[2]) > 1e-5) return null;
  const off = (s: number) => a.hand.every((h, i) => Math.abs(h - s * b.hand[i]) <= 1e-6 + 1e-3 * Math.max(Math.abs(h), Math.abs(b.hand[i])));
  return off(1) ? 'same' : off(-1) ? 'mirrored' : null;
}
