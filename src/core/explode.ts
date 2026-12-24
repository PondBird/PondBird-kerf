/**
 * The exploded view: works out how far each piece of a design moves so all of
 * them can be seen apart. Only the picture changes, never the design.
 *
 * Each piece moves straight out from the middle of the design, twice as far
 * from it at full spread. That alone leaves parts on one axis inside each
 * other (a shaft in its bearing, what a housing holds), so from the biggest
 * piece down each one still in another's way is also pushed clear of it, the
 * shortest way there is.
 */
import type { Manifold } from 'manifold-3d';
import { Matrix4 } from 'three';
import type { Doc, Vec3 } from './types';
import type { GeometryEngine } from './kernel';
import { worldMatrix } from './doc';

/** Something that moves by itself: a whole body, one of its separate lumps, or a part joined into it. */
export interface ExplodePiece {
  /** The top-level body it belongs to. */
  id: string;
  /** The whole body, drawn as it is; otherwise its own shape is in `mesh`, in the body's frame. */
  whole: boolean;
  /** Corners in the design's space, for working out where it goes. */
  world: Float32Array;
  mesh: { positions: Float32Array; indices: Uint32Array };
  /** How far it moves at full spread, mm. */
  offset: Vec3;
}

/** The share of full spread at which everything is meant to be clear of everything else. */
export const CLEAR_AT = 0.5;
/** More pieces than this out of one body are left together: a text, or a surface covered in knobs. */
const MOST_LUMPS = 80;
const MOST_PARTS = 250;

type Box = [number, number, number, number, number, number];

function meshOf(solid: Manifold, m?: Matrix4): { positions: Float32Array; indices: Uint32Array } {
  const mesh = solid.getMesh(), n = mesh.numProp, P = mesh.vertProperties, positions = new Float32Array((P.length / n) * 3);
  for (let i = 0, j = 0; i < P.length; i += n, j += 3) { positions[j] = P[i]; positions[j + 1] = P[i + 1]; positions[j + 2] = P[i + 2]; }
  return { positions: m ? moved(positions, m) : positions, indices: new Uint32Array(mesh.triVerts) };
}

function moved(P: Float32Array, m: Matrix4): Float32Array {
  const e = m.elements, out = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) out[i + k] = e[k] * P[i] + e[4 + k] * P[i + 1] + e[8 + k] * P[i + 2] + e[12 + k];
  return out;
}

/** The parts that add material to a body: what is joined into it, not what is cut from it. */
function joinedParts(doc: Doc, id: string): string[] {
  const n = doc.nodes[id];
  if (n.kind !== 'combine' || !n.children.length) return [id];
  if (n.op === 'union') return n.children.flatMap((c) => joinedParts(doc, c));
  if (n.op === 'subtract') return joinedParts(doc, n.children[0]);
  return [id];
}

/** What comes apart, and how far each piece goes. `joined` also takes bodies made of several parts back to those parts. */
export function explodePieces(doc: Doc, engine: GeometryEngine, joined = false): ExplodePiece[] {
  const out: ExplodePiece[] = [];
  let count = 0;
  for (const id of doc.order) {
    const n = doc.nodes[id];
    if (!n?.visible || (n.kind === 'part' && n.shape === 'hole')) continue;
    const solid = engine.localSolid(doc, id);
    if (!solid || solid.isEmpty()) continue;
    const toWorld = worldMatrix(doc, id), back = toWorld.clone().invert(), bits: Manifold[] = [], spent: Manifold[] = [];
    try {
      const parts = joined ? joinedParts(doc, id) : [id];
      if (parts.length > 1 && parts.length + count < MOST_PARTS) {
        for (const p of parts) {
          const own = engine.localSolid(doc, p);
          if (!own) continue;
          // only what can still be seen of it: cut, rounded and hollowed as the body is
          const placed = own.transform([...back.clone().multiply(worldMatrix(doc, p)).elements] as never), seen = placed.intersect(solid);
          placed.delete();
          if (seen.isEmpty()) seen.delete(); else bits.push(seen);
        }
      }
      // a bought component is one thing; anything else that is several lumps (four wheels from one pattern) is several
      const lumps = (bits.length ? bits.splice(0) : [solid]).flatMap((s) => {
        const own = s !== solid;
        if (!own && n.component) return [s];
        const apart = s.decompose();
        if (apart.length < 2 || apart.length > MOST_LUMPS || count + apart.length > MOST_PARTS) { apart.forEach((x) => x.delete()); if (own) spent.push(s); return [s]; }
        spent.push(...apart);
        if (own) s.delete();
        return apart;
      });
      count += lumps.length;
      for (const s of lumps) {
        const mesh = meshOf(s);
        out.push({ id, whole: lumps.length === 1, mesh, world: moved(mesh.positions, toWorld), offset: [0, 0, 0] });
      }
    } finally {
      for (const s of [...bits, ...spent]) s.delete();
    }
  }
  explodeOffsets(out.map((p) => ({ positions: p.world, indices: p.mesh.indices }))).forEach((o, i) => { out[i].offset = o; });
  return out;
}

const boxOf = (P: ArrayLike<number>): Box => {
  const b: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) { const k = i % 3, v = P[i]; if (v < b[k]) b[k] = v; if (v > b[k + 3]) b[k + 3] = v; }
  return b;
};

/**
 * The room a shape takes up, as small boxes. What it closes in on two sides or
 * more counts too: a shaft in a tube is in the tube's way, but an engine
 * standing on a frame is not in the frame's.
 */
function room(P: ArrayLike<number>, T: ArrayLike<number>, box: Box, most: number): Box[] {
  const dim = [0, 1, 2].map((k) => box[k + 3] - box[k]), cell = Math.max(...dim, 1e-6) / most;
  const n = dim.map((d) => Math.max(1, Math.ceil(d / cell - 1e-6))), step = dim.map((d, k) => Math.max(d / n[k], 1e-9));
  const cells = new Array<Box | null>(n[0] * n[1] * n[2]).fill(null);
  const at = (i: number, j: number, k: number) => i + n[0] * (j + n[1] * k);
  const place = (v: number, k: number) => Math.min(n[k] - 1, Math.max(0, Math.floor((v - box[k]) / step[k])));
  const add = (a: number[], b: number[], c: number[], depth: number) => {
    const lo = [0, 1, 2].map((k) => Math.min(a[k], b[k], c[k])), hi = [0, 1, 2].map((k) => Math.max(a[k], b[k], c[k]));
    const from = lo.map(place), to = hi.map(place);
    // a long slanting triangle fills far less than its box: cut it in half until it does not matter
    if (depth < 9 && [0, 1, 2].filter((k) => to[k] > from[k]).length > 1) {
      const len = (p: number[], q: number[]) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
      const ab = len(a, b), bc = len(b, c), ca = len(c, a), mid = (p: number[], q: number[]) => p.map((v, k) => (v + q[k]) / 2);
      if (ab >= bc && ab >= ca) { const m = mid(a, b); add(a, m, c, depth + 1); add(m, b, c, depth + 1); }
      else if (bc >= ca) { const m = mid(b, c); add(a, b, m, depth + 1); add(a, m, c, depth + 1); }
      else { const m = mid(c, a); add(a, b, m, depth + 1); add(m, b, c, depth + 1); }
      return;
    }
    for (let k = from[2]; k <= to[2]; k++) for (let j = from[1]; j <= to[1]; j++) for (let i = from[0]; i <= to[0]; i++) {
      const w = [i, j, k], here = at(i, j, k), old = cells[here];
      const b0 = w.map((x, q) => Math.max(lo[q], box[q] + x * step[q])), b1 = w.map((x, q) => Math.min(hi[q], box[q] + (x + 1) * step[q]));
      cells[here] = old ? [Math.min(old[0], b0[0]), Math.min(old[1], b0[1]), Math.min(old[2], b0[2]), Math.max(old[3], b1[0]), Math.max(old[4], b1[1]), Math.max(old[5], b1[2])] : [b0[0], b0[1], b0[2], b1[0], b1[1], b1[2]];
    }
  };
  const pt = (i: number) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
  for (let t = 0; t < T.length; t += 3) add(pt(T[t]), pt(T[t + 1]), pt(T[t + 2]), 0);
  // the first and last thing met along each line of cells
  const span = [0, 1, 2].map((ax) => {
    const [u, v] = [0, 1, 2].filter((x) => x !== ax), first = new Int16Array(n[u] * n[v]).fill(9999), last = new Int16Array(n[u] * n[v]).fill(-1);
    for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
      if (!cells[at(i, j, k)]) continue;
      const w = [i, j, k], line = w[u] + n[u] * w[v];
      first[line] = Math.min(first[line], w[ax]); last[line] = Math.max(last[line], w[ax]);
    }
    return { u, v, first, last };
  });
  const out: Box[] = [];
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
    const w = [i, j, k], c = cells[at(i, j, k)];
    const closed = span.filter(({ u, v, first, last }, ax) => { const line = w[u] + n[u] * w[v]; return first[line] <= w[ax] && last[line] >= w[ax] && (c || (first[line] < w[ax] && last[line] > w[ax])); }).length;
    const inside = !c && closed >= 2;
    if (inside) out.push([0, 1, 2].map((q) => box[q] + w[q] * step[q]).concat([0, 1, 2].map((q) => box[q] + (w[q] + 1) * step[q])) as Box);
    else if (c) out.push(c);
  }
  return out;
}

/** The way a shaft, a wheel or a bolt comes out: along its axis, the one its box is as wide as it is high about. */
function ownAxis(b: Box): number {
  const d = [0, 1, 2].map((k) => b[k + 3] - b[k]), even = (p: number, q: number) => Math.abs(p - q) < 0.08 * Math.max(p, q);
  const about = [0, 1, 2].filter((k) => { const [u, v] = [0, 1, 2].filter((x) => x !== k); return even(d[u], d[v]); });
  return about.length === 1 ? about[0] : -1;
}

/** How far each shape goes at full spread. */
export function explodeOffsets(shapes: { positions: ArrayLike<number>; indices: ArrayLike<number> }[]): Vec3[] {
  if (shapes.length < 2) return shapes.map(() => [0, 0, 0]);
  const boxes = shapes.map((s) => boxOf(s.positions));
  const all = [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b[k]))).concat([3, 4, 5].map((k) => Math.max(...boxes.map((b) => b[k]))));
  const middle = [0, 1, 2].map((k) => (all[k] + all[k + 3]) / 2), size = Math.hypot(all[3] - all[0], all[4] - all[1], all[5] - all[2]);
  const gap = 0.018 * size, most = shapes.length > 120 ? 4 : 7;
  const bulk = (b: Box) => (b[3] - b[0] + 0.01 * size) * (b[4] - b[1] + 0.01 * size) * (b[5] - b[2] + 0.01 * size);
  const order = boxes.map((_, i) => i).sort((a, b) => bulk(boxes[b]) - bulk(boxes[a]) || a - b);
  const placed: { box: Box; cells: Box[]; axis: number }[] = [], out: Vec3[] = shapes.map(() => [0, 0, 0]);
  const shift = (b: Box, o: number[]): Box => [b[0] + o[0], b[1] + o[1], b[2] + o[2], b[3] + o[0], b[4] + o[1], b[5] + o[2]];
  for (const i of order) {
    const b = boxes[i], from = [0, 1, 2].map((k) => (b[k] + b[k + 3]) / 2 - middle[k]), far = Math.hypot(...from) || 1;
    // straight out, to where it is at the share of the spread where all should be clear
    const o = from.map((v) => (Math.abs(v) < 1e-3 * size ? 0 : v));
    const cells = room(shapes[i].positions, shapes[i].indices, b, most).map((c) => shift(c, o)), whole = shift(b, o);
    let best: { cost: number; ax: number; by: number } | null = null;
    const axis = ownAxis(b), along = new Set(axis >= 0 ? [axis] : []);
    // a ring comes off along the shaft it is on
    for (const p of placed) if (p.axis >= 0 && [0, 1, 2].every((k) => k === p.axis || Math.abs(p.box[k] + p.box[k + 3] - whole[k] - whole[k + 3]) < 0.1 * (p.box[k + 3] - p.box[k])) && whole[p.axis] < p.box[p.axis + 3] && p.box[p.axis] < whole[p.axis + 3]) along.add(p.axis);
    for (let ax = 0; ax < 3 && (!best || best.by !== 0); ax++) {
      const [u, v] = [0, 1, 2].filter((x) => x !== ax);
      // the places along this axis where it would be in something's way
      const taken: [number, number][] = [];
      for (const p of placed) {
        if (whole[u] - gap >= p.box[u + 3] || p.box[u] - gap >= whole[u + 3] || whole[v] - gap >= p.box[v + 3] || p.box[v] - gap >= whole[v + 3]) continue;
        for (const c of cells) for (const q of p.cells) {
          if (c[u] + 0.02 * gap >= q[u + 3] || q[u] + 0.02 * gap >= c[u + 3] || c[v] + 0.02 * gap >= q[v + 3] || q[v] + 0.02 * gap >= c[v + 3]) continue;
          taken.push([q[ax] - c[ax + 3] - gap, q[ax + 3] - c[ax] + gap]);
        }
      }
      taken.sort((p, q) => p[0] - q[0]);
      const merged: [number, number][] = [];
      for (const t of taken) { const last = merged[merged.length - 1]; if (last && t[0] <= last[1]) last[1] = Math.max(last[1], t[1]); else merged.push([...t]); }
      const here = merged.find((t) => t[0] < -1e-9 && t[1] > 1e-9);
      if (!here) { best = { cost: 0, ax, by: 0 }; break; }
      for (const by of here) {
        // rather further out than back across the middle, and rather up than down
        const lean = (Math.sign(by) * from[ax]) / far, cost = Math.abs(by) * (along.size && !along.has(ax) ? 3 : 1) * (1 - 0.45 * lean) * (ax === 2 && by < 0 ? 1.25 : 1);
        if (!best || cost < best.cost - 1e-6 * size) best = { cost, ax, by };
      }
    }
    if (best?.by) o[best.ax] += best.by;
    const go = best?.by ? [0, 1, 2].map((k) => (k === best!.ax ? best!.by : 0)) : null;
    placed.push({ box: shift(b, o), cells: go ? cells.map((c) => shift(c, go)) : cells, axis });
    out[i] = o as Vec3;
  }
  // nothing goes below where the lowest piece stood
  const sunk = CLEAR_AT * Math.min(0, ...out.map((o, i) => boxes[i][2] + o[2] / CLEAR_AT - all[2]));
  return out.map((o) => [o[0] / CLEAR_AT, o[1] / CLEAR_AT, (o[2] - sunk) / CLEAR_AT]);
}

/** Whether taking joined bodies apart too is what someone means: a design that is one or two bodies, made of many parts. */
export function takeApartByDefault(doc: Doc): boolean {
  const seen = doc.order.filter((id) => doc.nodes[id]?.visible && !(doc.nodes[id].kind === 'part' && (doc.nodes[id] as { shape?: string }).shape === 'hole'));
  return seen.length > 0 && seen.length <= 2 && seen.some((id) => joinedParts(doc, id).length > 1);
}
