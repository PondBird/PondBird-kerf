/**
 * Small parts on the face of a larger one: knobs, buttons, badges, mounts. They
 * are too small for the outline of the whole to say anything about them, so each
 * is looked for by itself: its own edge and colour, moved about on the part it
 * sits on until they lie on the picture's.
 */
import type { Vec2, Vec3 } from '../core/types';
import { drawModel, project } from './camera';
import { labOf } from './fit';
import { roughSolid, rgbOf, sideAxes, type RoughSolid, type Side, type SideShapes } from './sides';
import { lineAt, wayAcross, type Evidence } from './sides-check';
import { outlineOn, strain, type Joint } from './sides-join';

export interface Detail {
  part: string;
  /** How far to move it on the side it is drawn on, in mm, and what to multiply its size by. */
  by: Vec2;
  size: number;
  /** How much of its edge lies on lines of the picture there: 0 to 1. */
  edge: number;
  /** Clearly found. */
  sure: boolean;
  /** Where it is drawn (as [x0, y0, x1, y1] of the picture, 0 to 1) with room round it, to look closer at. */
  region: [number, number, number, number];
}

/** How much of a small part's edge must lie on lines of the picture for it to count as found. */
const FOUND = 0.5;
const SIZES = [1, 0.82, 1.2];

/** Looks for one small part near where it is drawn, on the part that carries it. */
export function findDetail(all: SideShapes, side: Side, joint: Joint, rough: RoughSolid, e: Evidence, lab: Float32Array): Detail | null {
  const { w, h } = e, own = rough.names.indexOf(joint.part), on = rough.names.indexOf(joint.to), { axes, across, up, through } = sideAxes(side);
  const one = roughSolid(all, joint.part);
  if (own < 0 || on < 0 || !one.meshes.length) return null;
  const alone = drawModel(one.meshes, e.cam, w, h), P = one.meshes[0].positions;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && alone.id[y * w + x] >= 0;
  // its edge with the way across it, and a few points well inside and just outside
  const edge: number[][] = [], within: number[][] = [], beside: number[][] = [];
  let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    if (!inside(x, y)) continue;
    n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    if (inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1)) { if ((x + y) % 3 === 0) within.push([x, y]); continue; }
    // where something nearer hides it, it has no edge to be seen
    const i = y * w + x;
    if (e.view.id[i] >= 0 && e.view.id[i] !== own && e.view.depth[i] > alone.depth[i] + 1e-3) continue;
    const d = wayAcross(inside, x, y);
    if (d) { edge.push([x + 0.5, y + 0.5, d[0], d[1]]); beside.push([x - 3.5 * d[0], y - 3.5 * d[1]]); }
  }
  if (edge.length < 16 || n < 30) return null;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const light = (at: number[][], dx: number, dy: number, f: number) => {
    const L = at.flatMap(([x, y]) => { const X = Math.round(cx + f * (x - cx) + dx), Y = Math.round(cy + f * (y - cy) + dy); return X < 0 || Y < 0 || X >= w || Y >= h ? [] : [lab[3 * (Y * w + X)]]; }).sort((a, b) => a - b);
    return L.length ? L[L.length >> 1] : 0;
  };
  // darker or lighter than what it sits on, as the two are drawn
  const hue = (i: number) => { const c = rough.colors[i]; return c ? labOf(...rgbOf(c))[0] : null; }, a = hue(own), b = hue(on), want = a !== null && b !== null && Math.abs(a - b) > 25 ? a - b : 0;
  // the side's own mm for a pixel, at the part's depth
  const m = ([0, 1, 2] as const).map((k) => { let lo = Infinity, hi = -Infinity; for (let i = k; i < P.length; i += 3) { lo = Math.min(lo, P[i]); hi = Math.max(hi, P[i]); } return k === through ? (Math.sign(axes.toward[k]) > 0 ? lo : hi) : (lo + hi) / 2; }) as Vec3;
  const o = project(e.cam, m), step = (k: 0 | 1 | 2) => { const q: Vec3 = [...m]; q[k] += 1; const p = project(e.cam, q); return [p[0] - o[0], p[1] - o[1]]; };
  const A = step(across), B = step(up), det = A[0] * B[1] - B[0] * A[1];
  if (Math.abs(det) < 1e-6) return null;
  const mm = (dx: number, dy: number): Vec2 => [(B[1] * dx - B[0] * dy) / det, (A[0] * dy - A[1] * dx) / det];
  const ring = outlineOn(all, side, joint.part), to = outlineOn(all, side, joint.to), reach = Math.max(0.055 * e.size, 0.5 * Math.min(x1 - x0, y1 - y0)), size = e.size / e.cam.s;
  const box = ring.flat(), mid = [0, 1].map((k) => (Math.min(...box.map((p) => p[k])) + Math.max(...box.map((p) => p[k]))) / 2);
  const stays = (d: Vec2, f: number) => strain(joint, ring.map((r) => r.map((p) => [mid[0] + f * (p[0] - mid[0]) + d[0], mid[1] + f * (p[1] - mid[1]) + d[1]] as Vec2)), to) < 0.004 * size;
  const value = (dx: number, dy: number, f: number, every: number) => {
    let hit = 0, k = 0;
    for (let i = 0; i < edge.length; i += every) { const [x, y, nx, ny] = edge[i]; k++; if (lineAt(e, cx + f * (x - cx) + dx, cy + f * (y - cy) + dy, nx, ny, Math.min(2, e.tol))) hit++; }
    const share = hit / k, tone = want ? Math.max(-1, Math.min(1, (light(within, dx, dy, f) - light(beside, dx, dy, f)) / want)) : 0;
    return { share, v: share + 0.35 * tone - 0.2 * (Math.hypot(dx, dy) / reach) ** 2 - (f === 1 ? 0 : 0.05) };
  };
  const here = value(0, 0, 1, 1);
  let best = { dx: 0, dy: 0, f: 1, ...here };
  const grid = Math.max(2, Math.round(reach / 14)), every = Math.max(1, Math.floor(edge.length / 90));
  const look = (dx: number, dy: number, f: number, e2: number) => { if (Math.hypot(dx, dy) > reach || !stays(mm(dx, dy), f)) return; const q = value(dx, dy, f, e2); if (q.v > best.v) best = { dx, dy, f, ...q }; };
  for (const f of SIZES) for (let dy = -reach; dy <= reach; dy += grid) for (let dx = -reach; dx <= reach; dx += grid) look(dx, dy, f, every);
  for (let r = grid / 2; r >= 0.5; r /= 2) { const from = best; for (const [i, j] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]]) look(from.dx + r * i, from.dy + r * j, from.f, 1); }
  const better = best.v > here.v + 0.08 && best.share >= FOUND, room = Math.max(0.6 * Math.max(x1 - x0, y1 - y0), 0.04 * e.size), got = better ? best : { dx: 0, dy: 0, f: 1, ...here };
  return {
    part: joint.part, by: mm(got.dx, got.dy), size: got.f, edge: got.share, sure: got.share >= FOUND && got.v > got.share - 0.2,
    region: [Math.max(0, (x0 + got.dx - room) / w), Math.max(0, (y0 + got.dy - room) / h), Math.min(1, (x1 + got.dx + room) / w), Math.min(1, (y1 + got.dy + room) / h)],
  };
}
