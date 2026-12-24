/**
 * The cross-section of a part with cut corners, such as an octagon tube, fitted
 * to the picture. How far down its bevels reach is hard to judge by eye, and a
 * slot drawn on the wrong face follows from it; but the picture shows the creases
 * between the faces as lines, and each face in one shade.
 */
import type { Vec2 } from '../core/types';
import { drawModel, type ModelView } from './camera';
import { SIDES, roughSolid, sideAxes, type RoughSolid, type Side, type SideShapes } from './sides';
import { edgeFit, lineAt, wayAcross, type Evidence } from './sides-check';

/** A box with corners cut off: its ends, and how much each corner loses across and up (0: a square corner), in the order lower left, lower right, upper right, upper left. */
interface Cut { box: [number, number, number, number]; cut: Vec2[] }

/** An outline read as a box with cut corners; null when it is anything else. */
export function readCut(ring: Vec2[]): Cut | null {
  if (ring.length < 5 || ring.length > 8) return null;
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]), box: Cut['box'] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], near = 0.004 * Math.max(box[2] - box[0], box[3] - box[1]);
  const on = (p: Vec2) => [Math.abs(p[0] - box[0]) < near, Math.abs(p[1] - box[1]) < near, Math.abs(p[0] - box[2]) < near, Math.abs(p[1] - box[3]) < near];
  if (ring.some((p) => !on(p).some(Boolean))) return null;
  const corner = ([a, b]: [number, number]): Vec2 | null => {
    // the nearest points to it along the two edges that meet in it
    const X = a ? box[2] : box[0], Y = b ? box[3] : box[1], dx = ring.filter((p) => on(p)[b ? 3 : 1]).map((p) => Math.abs(p[0] - X)), dy = ring.filter((p) => on(p)[a ? 2 : 0]).map((p) => Math.abs(p[1] - Y));
    return dx.length && dy.length ? [Math.min(...dx), Math.min(...dy)] : null;
  };
  const cut = ([[0, 0], [1, 0], [1, 1], [0, 1]] as Array<[number, number]>).map(corner);
  if (cut.some((c) => !c)) return null;
  const clean = cut.map((c): Vec2 => (c![0] < near || c![1] < near ? [0, 0] : c!));
  return clean.some((c) => c[0] > 0) ? { box, cut: clean } : null;
}

export function drawCut({ box: [x0, y0, x1, y1], cut }: Cut): Vec2[] {
  const [a, b, c, d] = cut, out: Vec2[] = [[x0 + a[0], y0], [x1 - b[0], y0], [x1, y0 + b[1]], [x1, y1 - c[1]], [x1 - c[0], y1], [x0 + d[0], y1], [x0, y1 - d[1]], [x0, y0 + a[1]]];
  return out.filter((p, i) => { const q = out[(i + 7) % 8]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
}

/** How much of the creases inside a part, where one of its faces meets the next, lies on lines of the picture; and how many pixels of them show. */
export function creaseFit(e: Evidence, view: ModelView, part: string): { share: number; n: number } {
  const own = e.names.indexOf(part), { id, normal } = view, { w, h } = e;
  let n = 0, hit = 0;
  const same = (i: number, j: number) => normal[3 * i] * normal[3 * j] + normal[3 * i + 1] * normal[3 * j + 1] + normal[3 * i + 2] * normal[3 * j + 2] > 0.94;
  for (let y = 4; y < h - 4; y++) for (let x = 4; x < w - 4; x++) {
    const i = y * w + x;
    if (id[i] !== own || ((id[i + 1] !== own || same(i, i + 1)) && (id[i + w] !== own || same(i, i + w)))) continue;
    // well inside the part: its outline is another matter
    if ([i - 4, i + 4, i - 4 * w, i + 4 * w].some((j) => id[j] !== own)) continue;
    const d = wayAcross((X, Y) => same(Y * w + X, i), x, y);
    if (!d) continue;
    n++;
    if (lineAt(e, x + 0.5, y + 0.5, d[0], d[1], 2)) hit++;
  }
  return { share: n ? hit / n : 0, n };
}

export interface Section { shapes: SideShapes; rough: RoughSolid; said: string }

/** Moves the bevels of a part up or down its section until its creases lie on the picture's lines; null when that finds nothing better. */
export function fitSection(all: SideShapes, facing: Side, part: string, rough: RoughSolid, e: Evidence, worth: (r: RoughSolid) => number): Section | null {
  const own = rough.names.indexOf(part), through = sideAxes(facing).through;
  // the views that show it end on, whose outline runs through the depth
  const reads = SIDES.flatMap((s) => {
    if (sideAxes(s).through === through || !all[s]) return [];
    const list = all[s]!.filter((q) => q.part === part && q.rings.length), c = list.length === 1 && !list[0].mirrored ? readCut(list[0].rings[0]) : null;
    return c ? [{ s, c }] : [];
  });
  if (own < 0 || !reads.length) return null;
  const { s: side, c } = reads[0], flip = sideAxes(side).across !== through;
  // the way that runs through the depth cannot be seen: the slant each bevel was drawn with is kept
  const W = c.box[2] - c.box[0], H = c.box[3] - c.box[1], long = flip ? W : H;
  const upper = flip ? [1, 2] : [2, 3], lower = flip ? [0, 3] : [0, 1], size = (k: number) => c.cut[k][flip ? 0 : 1], drawn = [Math.max(...lower.map(size)), Math.max(...upper.map(size))];
  if (!drawn.some((v) => v > 0)) return null;
  const scaled = (d: [number, number]): SideShapes => {
    const cut = c.cut.map((q, k): Vec2 => {
      const g = upper.includes(k) ? 1 : 0, f = drawn[g] > 0 ? d[g] / drawn[g] : 0, [a, b] = [q[0] * f, q[1] * f];
      // into the depth it goes no further than on a regular octagon, unless it was drawn so: past that it gets steeper, and a flat face stays between the two
      return flip ? [a, Math.min(b, Math.max(q[1], 0.293 * H))] : [Math.min(a, Math.max(q[0], 0.293 * W)), b];
    });
    const ring = drawCut({ box: c.box, cut }), other = SIDES.find((s) => s !== side && sideAxes(s).through === sideAxes(side).through), out: SideShapes = { ...all };
    for (const s of [side, other]) if (s && all[s]) out[s] = all[s]!.map((q) => (q.part === part && q.rings.length ? { ...q, rings: [ring, ...q.rings.slice(1)] } : q));
    return out;
  };
  const make = (shapes: SideShapes) => { const one = roughSolid(shapes, part); return one.meshes.length ? { ...rough, meshes: rough.meshes.map((m, j) => (j === own ? one.meshes[0] : m)) } : null; };
  const value = (d: [number, number]) => {
    const shapes = scaled(d), solid = make(shapes);
    if (!solid) return null;
    const view = drawModel(solid.meshes, e.cam, e.w, e.h), f = creaseFit(e, view, part);
    return { shapes, solid, d, share: f.share, n: f.n, v: f.share + 0.5 * edgeFit({ ...e, names: solid.names, view }, part) - 5 * worth(solid) };
  };
  const first = value([drawn[0], drawn[1]]);
  if (!first) return null;
  let best = first;
  const most = 0.46 * long;
  for (const step of [0.045, 0.012]) for (const g of [1, 0]) {
    if (!(drawn[g] > 0)) continue;
    const from = best.d[g];
    for (let k = step > 0.02 ? -4 : -3; k <= (step > 0.02 ? 6 : 3); k++) {
      const to = from + k * step * long;
      if (!k || to < 0.04 * long || to > most) continue;
      const got = value(g ? [best.d[0], to] : [to, best.d[1]]);
      if (got && got.n > 40 && got.v > best.v + 0.004) best = got;
    }
  }
  if (best === first || best.v < first.v + 0.05 || best.share < 0.45) return null;
  const r = (v: number) => Math.round(10 * v) / 10;
  const words = ([[1, flip ? 'right' : 'upper'], [0, flip ? 'left' : 'lower']] as Array<[number, string]>).flatMap(([g, name]) => (Math.abs(best.d[g] - drawn[g]) > 0.02 * long ? [`${name} bevels ${r(best.d[g])} mm instead of ${r(drawn[g])}`] : []));
  return words.length ? { shapes: best.shapes, rough: best.solid, said: `${part}: ${words.join(', ')} in the ${side} view, where the picture shows the creases` } : null;
}
