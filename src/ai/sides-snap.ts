/**
 * A drawn outline slid onto the picture's lines. Its shape stays the one that was
 * drawn, with the same corners and with level and upright edges that stay so;
 * only where each edge lies changes. It comes out as clean as it was drawn, where
 * an outline traced from pixels has steps and spurs of its own.
 */
import type { Vec2, Vec3 } from '../core/types';
import { project } from './camera';
import { sideAxes, spanAlong, type Side, type SideShape, type SideShapes } from './sides';
import { lineAt, type Evidence } from './sides-check';
import { tidied } from './sides-join';

/** The most points an outline can have for each to be placed by itself. */
const MOST = 26;

/** `ring` with every edge moved up to `reach` pixels to lie on lines of the picture; null when it stays as it is. */
export function snapRing(all: SideShapes, side: Side, shape: SideShape, ring: Vec2[], e: Evidence, reach: number): Vec2[] | null {
  const own = e.names.indexOf(shape.part), { across, up, through, axes } = sideAxes(side), span = spanAlong(all, through, shape.part), n = ring.length;
  if (own < 0 || !span || n > MOST) return null;
  const near = Math.sign(axes.toward[through]) > 0 ? span.hi : span.lo, slack = (0.03 * e.size) / e.cam.s;
  const at = (p: Vec2) => { const q: Vec3 = [0, 0, 0]; q[across] = p[0]; q[up] = p[1]; q[through] = near; return project(e.cam, q); };
  const long = Math.max(...[0, 1].map((k) => Math.max(...ring.map((p) => p[k])) - Math.min(...ring.map((p) => p[k])))), same = 0.002 * long;
  // what can move: each corner's place across and up; the two ends of a level or upright edge together
  const group: number[][] = [0, 1].map(() => ring.map((_, i) => i));
  const root = (k: number, i: number): number => (group[k][i] === i ? i : (group[k][i] = root(k, group[k][i])));
  for (let i = 0; i < n; i++) for (const k of [0, 1]) if (Math.abs(ring[i][k] - ring[(i + 1) % n][k]) < same) group[k][root(k, i)] = root(k, (i + 1) % n);
  const moves = [0, 1].flatMap((k) => [...new Set(ring.map((_, i) => root(k, i)))].map((r) => ({ k, of: ring.flatMap((_, i) => (root(k, i) === r ? [i] : [])) })));
  const mm = 1 / (e.cam.s || 1);
  let now = ring.map((p) => [...p] as Vec2);
  /** How much of an edge lies on lines of the picture, in pixels, and how much of it can be seen. */
  const edge = (r: Vec2[], i: number): number => {
    const a = at(r[i]), b = at(r[(i + 1) % n]), dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 1) return 0;
    const steps = Math.max(2, Math.min(40, Math.round(len / 4)));
    let hit = 0;
    for (let s = 0; s < steps; s++) {
      const f = (s + 0.5) / steps, x = a[0] + f * dx, y = a[1] + f * dy;
      if (x < 1 || y < 1 || x >= e.w - 1 || y >= e.h - 1) continue;
      const j = Math.floor(y) * e.w + Math.floor(x), Z = a[2] + f * (b[2] - a[2]);
      if (e.view.id[j] >= 0 && e.view.id[j] !== own && e.view.depth[j] > Z + slack) continue;
      if (lineAt(e, x, y, -dy / len, dx / len, 1.6)) hit++;
    }
    return (len * hit) / steps;
  };
  const turned = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) => { const u = Math.atan2(b[1] - a[1], b[0] - a[0]), v = Math.atan2(d[1] - c[1], d[0] - c[0]); return Math.abs(Math.atan2(Math.sin(u - v), Math.cos(u - v))); };
  let changed = false;
  for (let round = 0; round < 3; round++) {
    let better = false;
    const step = round ? 1 : 1.5;
    for (const { k, of } of moves) {
      const edges = [...new Set(of.flatMap((i) => [(i + n - 1) % n, i]))], length = edges.reduce((s, i) => s + Math.hypot(ring[(i + 1) % n][0] - ring[i][0], ring[(i + 1) % n][1] - ring[i][1]), 0) / mm;
      const value = (r: Vec2[]) => {
        let v = edges.reduce((s, i) => s + edge(r, i), 0) / Math.max(1, length);
        // no further than it must, and no edge turned far from the way it was drawn
        v -= 0.12 * (Math.abs(r[of[0]][k] - ring[of[0]][k]) / (reach * mm)) ** 2;
        for (const i of edges) v -= 0.5 * (turned(r[i], r[(i + 1) % n], ring[i], ring[(i + 1) % n]) / 0.6) ** 2 / edges.length;
        return v;
      };
      const shift = (d: number) => now.map((p, i) => (of.includes(i) ? (k ? [p[0], p[1] + d] : [p[0] + d, p[1]]) : p) as Vec2);
      const first = value(now);
      let best = { v: first + 0.02, d: 0 };
      const far = round ? 0.4 * reach : reach;
      for (let d = -far; d <= far + 1e-9; d += step) {
        const to = now[of[0]][k] + d * mm - ring[of[0]][k];
        if (Math.abs(to) > reach * mm) continue;
        const v = value(shift(d * mm));
        if (v > best.v) best = { v, d };
      }
      if (best.d) { now = shift(best.d * mm); better = changed = true; }
    }
    if (!better) break;
  }
  return changed ? now : null;
}

/** An outline without the small steps and spurs that tracing leaves: two edges that run the same way with a step shorter than `least` between them become one. */
export function withoutSteps(ring: Vec2[], least: number): Vec2[] {
  let out = tidied(ring);
  const dir = (a: Vec2, b: Vec2) => Math.atan2(b[1] - a[1], b[0] - a[0]), len = (a: Vec2, b: Vec2) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const off = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  for (let again = true; again && out.length > 4;) {
    again = false;
    let pick = -1, small = least;
    for (let i = 0; i < out.length; i++) {
      const n = out.length, a = out[(i + n - 1) % n], b = out[i], c = out[(i + 1) % n], d = out[(i + 2) % n], l = len(b, c);
      // a step: the way before and after it is the same, and the step itself goes across
      if (l < small && off(dir(a, b), dir(c, d)) < 0.3 && off(dir(b, c), dir(a, b)) > 0.5) { small = l; pick = i; }
    }
    if (pick >= 0) {
      const n = out.length, a = out[(pick + n - 1) % n], b = out[pick], c = out[(pick + 1) % n], d = out[(pick + 2) % n];
      // onto the longer of the two edges
      const keep = len(a, b) >= len(c, d) ? [a, b] : [c, d], u = [keep[1][0] - keep[0][0], keep[1][1] - keep[0][1]], L = u[0] ** 2 + u[1] ** 2 || 1;
      const put = (p: Vec2): Vec2 => { const t = ((p[0] - keep[0][0]) * u[0] + (p[1] - keep[0][1]) * u[1]) / L; return [keep[0][0] + t * u[0], keep[0][1] + t * u[1]]; };
      const before = len(a, b) >= len(c, d), far = before ? d : a, next = put(far);
      // when the other edge is short all of it moves; a long one turns a little instead
      out = out.flatMap((p, i) => (i === pick || i === (pick + 1) % n ? (before ? (i === pick ? [] : [len(c, d) < 2 * least ? next : put(c)]) : i === pick ? [len(a, b) < 2 * least ? next : put(b)] : []) : [p]));
      out = tidied(out);
      again = true;
    }
  }
  return out;
}
