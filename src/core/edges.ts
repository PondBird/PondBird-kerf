/**
 * Rounding and bevelling edges. A mesh kernel has no fillet operation, so an
 * edge is rounded by cutting away (outside corners) or filling in (inside
 * corners) the sliver between the corner and a circular arc that touches both
 * faces, along the whole edge. That works for any straight edge between two
 * flat faces, which covers boxes, plates, pockets, slots and drawn outlines,
 * including bodies made with Join and Cut.
 *
 * A curved edge, where a flat face meets a round side (the rim of a cylinder,
 * the edge of a hole, the rounded ends of a slot), is rounded by sweeping the
 * same corner profile along it as one piece: the profile sits at each corner
 * of the round side's facets, mitred, so the round's facets line up with the
 * round side's and nothing overlaps. Straight edges that carry on from a
 * curved one in the same direction (the sides of a slot) join the sweep, so a
 * whole rim is rounded in one smooth piece.
 */
import type { CrossSection, Manifold, Mat4, Vec2 as MVec2 } from 'manifold-3d';
import type { EdgeMod, Vec3 } from './types';
import { kernel } from './kernel';

/** A straight edge between two flat faces, in the solid's own frame. */
export interface SharpEdge {
  a: Vec3;
  b: Vec3;
  /** Outward normals of the two faces, ordered so the pair is the same whichever side it was found from. */
  n1: Vec3;
  n2: Vec3;
  /** True for an outside corner (material inside the angle), false for an inside corner. */
  convex: boolean;
  length: number;
  /** How far each face reaches from the edge: a round or bevel wider than this would eat the whole face. */
  w1?: number;
  w2?: number;
}

/** A chain of mesh edges where a flat face meets a round side, in the solid's own frame. */
export interface CurvedEdge {
  curved: true;
  /** Outward normal of the flat face. */
  n1: Vec3;
  /** The chain's corners, in order; a closed loop does not repeat the first. */
  pts: Vec3[];
  /** Outward normal of the round side along each piece (pts[i] to pts[i + 1]). */
  normals: Vec3[];
  closed: boolean;
  convex: boolean;
  length: number;
  /** How far a round or bevel may reach across the flat face before it meets itself (the curve's radius), or Infinity. */
  limit: number;
  /** How far the round side runs from the edge (the height of a cylinder, the depth of a hole). */
  wall: number;
}

export type AnyEdge = SharpEdge | CurvedEdge;

type V = Vec3;
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V): V => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Faces meeting at more than this are an edge; less is a facet of a curved surface. */
const SHARP_DEG = 20;
/** Triangles whose neighbours differ by a little (a facet of a cylinder or a fillet) are on a curved surface. */
const CURVED_DEG = 0.5;

function lexLess(a: V, b: V): boolean {
  for (let i = 0; i < 3; i++) {
    const d = a[i] - b[i];
    if (Math.abs(d) > 1e-6) return d < 0;
  }
  return false;
}

/**
 * Which triangles are facets of a curved surface (a cylinder, or a rounded
 * edge) rather than part of a flat face. Triangles are grouped into flat
 * patches; a patch that meets its neighbour at a small angle is a facet when
 * it is about as narrow as that neighbour. A flat face beside a rounded edge
 * also meets a facet at a small angle (the round is tangent to it), but it is
 * many times wider than the facet, so it stays flat and keeps its other edges.
 */
function markCurved(
  nt: number, tri: (t: number) => [number, number, number], normals: V[], pos: V[],
  edgeTris: Map<string, number[]>, cosCurved: number, cosSharp: number,
): { curved: Uint8Array; patch: Int32Array } {
  // flat patches: neighbours facing the same way
  const patch = new Int32Array(nt).fill(-1);
  const adj: number[][] = Array.from({ length: nt }, () => []);
  for (const ts of edgeTris.values()) {
    if (ts.length !== 2) continue;
    adj[ts[0]].push(ts[1]);
    adj[ts[1]].push(ts[0]);
  }
  let np = 0;
  for (let t = 0; t < nt; t++) {
    if (patch[t] >= 0) continue;
    const stack = [t];
    patch[t] = np;
    while (stack.length) {
      const u = stack.pop()!;
      for (const w of adj[u]) {
        if (patch[w] < 0 && dot(normals[u], normals[w]) >= cosCurved) { patch[w] = np; stack.push(w); }
      }
    }
    np++;
  }
  const area = new Float64Array(np);
  for (let t = 0; t < nt; t++) {
    const [i, j, k] = tri(t);
    area[patch[t]] += 0.5 * len(cross(sub(pos[j], pos[i]), sub(pos[k], pos[i])));
  }
  // how long each patch runs beside each neighbour it meets at a small angle
  const beside = new Map<number, Map<number, number>>();
  for (const [k, ts] of edgeTris) {
    if (ts.length !== 2) continue;
    const [a, b] = [patch[ts[0]], patch[ts[1]]];
    if (a === b) continue;
    const c = dot(normals[ts[0]], normals[ts[1]]);
    if (!(c < cosCurved && c > cosSharp)) continue;
    const [ia, ib] = k.split(',').map(Number);
    const l = len(sub(pos[ia], pos[ib]));
    for (const [x, y] of [[a, b], [b, a]]) {
      let m = beside.get(x);
      if (!m) beside.set(x, (m = new Map()));
      m.set(y, (m.get(y) ?? 0) + l);
    }
  }
  const width = (p: number) => {
    const m = beside.get(p);
    let run = 0;
    if (m) for (const l of m.values()) run = Math.max(run, l);
    return run > 0 ? area[p] / run : Infinity;
  };
  const isCurved = new Uint8Array(np);
  for (const [p, m] of beside) {
    const w = width(p);
    for (const q of m.keys()) if (w < 4 * width(q)) { isCurved[p] = 1; break; }
  }
  const out = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) out[t] = isCurved[patch[t]];
  return { curved: out, patch };
}

/** Every straight edge between two flat faces, merged end to end. */
export function sharpEdges(solid: Manifold, minLength = 0.05): SharpEdge[] {
  return findEdges(solid, minLength).sharp;
}

/** Straight edges between flat faces, and curved edges where a flat face meets a round side. */
export function findEdges(solid: Manifold, minLength = 0.05): { sharp: SharpEdge[]; curved: CurvedEdge[] } {
  const mesh = solid.getMesh();
  const np = mesh.numProp;
  const vp = mesh.vertProperties;
  const tv = mesh.triVerts;
  // weld vertices by position (the mesh may split them along property seams)
  const weld = new Map<string, number>();
  const pos: V[] = [];
  const vid = new Int32Array(vp.length / np);
  for (let i = 0; i < vid.length; i++) {
    const p: V = [vp[i * np], vp[i * np + 1], vp[i * np + 2]];
    const k = `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)},${Math.round(p[2] * 1e5)}`;
    let j = weld.get(k);
    if (j === undefined) { j = pos.length; pos.push(p); weld.set(k, j); }
    vid[i] = j;
  }
  const nt = tv.length / 3;
  const tri = (t: number): [number, number, number] => [vid[tv[3 * t]], vid[tv[3 * t + 1]], vid[tv[3 * t + 2]]];
  const normals: V[] = [];
  for (let t = 0; t < nt; t++) {
    const [i, j, k] = tri(t);
    normals.push(unit(cross(sub(pos[j], pos[i]), sub(pos[k], pos[i]))));
  }
  // edge → the two triangles that share it
  const edgeTris = new Map<string, number[]>();
  for (let t = 0; t < nt; t++) {
    const v = tri(t);
    for (let e = 0; e < 3; e++) {
      const a = v[e], b = v[(e + 1) % 3];
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      const list = edgeTris.get(k);
      if (list) list.push(t); else edgeTris.set(k, [t]);
    }
  }
  const cosSharp = Math.cos((SHARP_DEG * Math.PI) / 180);
  const cosCurved = Math.cos((CURVED_DEG * Math.PI) / 180);
  const { curved, patch } = markCurved(nt, tri, normals, pos, edgeTris, cosCurved, cosSharp);
  // the corners of each flat face, to measure how far it reaches from an edge
  let corners: Map<number, Set<number>> | null = null;
  const cornersOf = (p: number) => {
    if (!corners) {
      corners = new Map();
      for (let t = 0; t < nt; t++) {
        let set = corners.get(patch[t]);
        if (!set) corners.set(patch[t], (set = new Set()));
        for (const v of tri(t)) set.add(v);
      }
    }
    return corners.get(p)!;
  };
  const reachOf = (patches: Set<number>, a: V, across: V) => {
    let w = 0;
    for (const p of patches) for (const v of cornersOf(p)) w = Math.max(w, Math.abs(dot(sub(pos[v], a), across)));
    return w;
  };
  // pieces of sharp edges, grouped by the pair of face directions and the line they lie on
  const groups = new Map<string, { a: V; b: V; n1: V; n2: V; convex: boolean; p1: number; p2: number }[]>();
  // pieces of curved edges: a flat face on one side, a facet of a round side on the other
  const bends: Bend[] = [];
  for (const [k, ts] of edgeTris) {
    if (ts.length !== 2) continue;
    const [t1, t2] = ts;
    const c = dot(normals[t1], normals[t2]);
    if (c > cosSharp || (curved[t1] && curved[t2])) continue;
    if (curved[t1] || curved[t2]) {
      const [ia, ib] = k.split(',').map(Number);
      const [tf, tc] = curved[t1] ? [t2, t1] : [t1, t2];
      const off = tri(tc).find((x) => x !== ia && x !== ib)!;
      // how far the facet runs from the edge
      const ab = unit(sub(pos[ib], pos[ia])), ao = sub(pos[off], pos[ia]);
      const wall = len(sub(ao, mul(ab, dot(ao, ab))));
      bends.push({ ia, ib, n1: normals[tf], n2: normals[tc], convex: dot(normals[tf], sub(pos[off], pos[ia])) < 0, wall });
      continue;
    }
    const [ia, ib] = k.split(',').map(Number);
    const a = pos[ia], b = pos[ib];
    // which side is which: the vertex of t2 off the edge lies below t1's plane at an outside corner
    const off = tri(t2).find((x) => x !== ia && x !== ib)!;
    const convex = dot(normals[t1], sub(pos[off], a)) < 0;
    let n1 = normals[t1], n2 = normals[t2], p1 = patch[t1], p2 = patch[t2];
    if (lexLess(n2, n1)) [n1, n2, p1, p2] = [n2, n1, p2, p1];
    const dir = unit(sub(b, a));
    // the line's identity: its direction (sign-free) and where it crosses the plane through the origin
    const d = lexLess(dir, mul(dir, -1)) ? mul(dir, -1) : dir;
    const foot = sub(a, mul(d, dot(a, d)));
    const key = [...n1, ...n2, ...d, ...foot].map((x) => Math.round(x * 1e3)).join(',') + (convex ? 'x' : 'v');
    const list = groups.get(key);
    const piece = { a, b, n1, n2, convex, p1, p2 };
    if (list) list.push(piece); else groups.set(key, [piece]);
  }
  const out: SharpEdge[] = [];
  for (const pieces of groups.values()) {
    const d = unit(sub(pieces[0].b, pieces[0].a));
    const spans = pieces.map((p) => {
      const s0 = dot(p.a, d), s1 = dot(p.b, d);
      return s0 < s1 ? { s0, s1, p0: p.a, p1: p.b } : { s0: s1, s1: s0, p0: p.b, p1: p.a };
    }).sort((x, y) => x.s0 - y.s0);
    let cur = { ...spans[0] };
    const { n1, n2, convex } = pieces[0];
    const f1 = new Set(pieces.map((p) => p.p1)), f2 = new Set(pieces.map((p) => p.p2));
    const flush = () => {
      const length = cur.s1 - cur.s0;
      if (length < minLength) return;
      const a = cur.p0;
      out.push({
        a, b: cur.p1, n1, n2, convex, length,
        w1: reachOf(f1, a, unit(cross(d, n1))), w2: reachOf(f2, a, unit(cross(d, n2))),
      });
    };
    for (const sp of spans.slice(1)) {
      if (sp.s0 <= cur.s1 + 1e-6) {
        if (sp.s1 > cur.s1) { cur.s1 = sp.s1; cur.p1 = sp.p1; }
      } else {
        flush();
        cur = { ...sp };
      }
    }
    flush();
  }
  return { sharp: out, curved: chainBends(bends, pos) };
}

interface Bend { ia: number; ib: number; n1: V; n2: V; convex: boolean; wall: number }

/** Joins the pieces of curved edges into chains along each flat face. */
function chainBends(bends: Bend[], pos: V[]): CurvedEdge[] {
  const groups = new Map<string, typeof bends>();
  for (const b of bends) {
    const key = [...b.n1, dot(b.n1, pos[b.ia]) / 10].map((x) => Math.round(x * 1e3)).join(',') + (b.convex ? 'x' : 'v');
    const list = groups.get(key);
    if (list) list.push(b); else groups.set(key, [b]);
  }
  const out: CurvedEdge[] = [];
  for (const list of groups.values()) {
    const at = new Map<number, number[]>();
    list.forEach((b, i) => { for (const v of [b.ia, b.ib]) at.set(v, [...(at.get(v) ?? []), i]); });
    const used = new Uint8Array(list.length);
    const walk = (start: number, from: number) => {
      // from a vertex, along unused pieces
      const vs = [from];
      const ns: V[] = [];
      let v = from, i = start, wall = Infinity;
      while (i >= 0 && !used[i]) {
        used[i] = 1;
        const b = list[i];
        v = b.ia === v ? b.ib : b.ia;
        vs.push(v);
        ns.push(b.n2);
        wall = Math.min(wall, b.wall);
        i = (at.get(v) ?? []).find((j) => !used[j]) ?? -1;
      }
      return { vs, ns, wall };
    };
    // open chains first (from an end), then loops
    const ends = [...at.entries()].filter(([, l]) => l.length === 1).map(([v]) => v);
    const chains: { vs: number[]; ns: V[]; wall: number; closed: boolean }[] = [];
    for (const v of ends) {
      const i = at.get(v)![0];
      if (!used[i]) chains.push({ ...walk(i, v), closed: false });
    }
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      const c = walk(i, list[i].ia);
      const closed = c.vs.length > 2 && c.vs[c.vs.length - 1] === c.vs[0];
      if (closed) c.vs.pop();
      chains.push({ ...c, closed });
    }
    const { n1, convex } = list[0];
    for (const c of chains) {
      const pts = c.vs.map((v) => pos[v]);
      const segs = c.ns.length;
      let length = 0;
      for (let i = 0; i < segs; i++) length += len(sub(pts[(i + 1) % pts.length], pts[i]));
      if (length < 0.05) continue;
      out.push({ curved: true, n1, pts, normals: c.ns, closed: c.closed, convex, length, limit: curveLimit(pts, c.ns, c.closed, convex), wall: c.wall });
    }
  }
  return out;
}

/**
 * How far a round may reach across the flat face before it meets itself: the
 * radius of the curve, where the face lies on the inside of it (the end of a
 * cylinder, the floor of a round pocket). Infinity where it lies outside (the
 * top face round a hole, a plate round a boss).
 */
function curveLimit(pts: V[], ns: V[], closed: boolean, convex: boolean): number {
  let limit = Infinity;
  const n = ns.length;
  for (let i = 0; i + 1 < n + (closed ? 1 : 0); i++) {
    const j = (i + 1) % n;
    const turn = Math.acos(Math.max(-1, Math.min(1, dot(ns[i], ns[j]))));
    if (turn < 1e-4) continue;
    const mid = (k: number) => mul(add(pts[k], pts[(k + 1) % pts.length]), 0.5);
    const step = sub(mid(j), mid(i));
    const diverging = dot(sub(ns[j], ns[i]), step) > 0;
    if (convex !== diverging) continue;
    // the midpoints of two facets of a circle of radius R are R sin(turn) apart
    limit = Math.min(limit, len(step) / Math.sin(Math.min(turn, Math.PI / 2)));
  }
  return limit;
}

/** Distance from a point to a segment. */
export function pointSegment(p: V, a: V, b: V): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return len(sub(p, add(a, mul(ab, t))));
}

/** The edge a modifier means: the same pair of face directions, nearest the point it was made at. */
export function findEdge(edges: SharpEdge[], mod: Pick<EdgeMod, 'n1' | 'n2' | 'at'>, reach = Infinity): SharpEdge | null {
  let n1 = mod.n1, n2 = mod.n2;
  if (lexLess(n2, n1)) [n1, n2] = [n2, n1];
  const cos = Math.cos((2 * Math.PI) / 180);
  let best: SharpEdge | null = null;
  let bestD = reach;
  for (const e of edges) {
    if (dot(e.n1, n1) < cos || dot(e.n2, n2) < cos) continue;
    const d = pointSegment(mod.at, e.a, e.b);
    if (d < bestD) { bestD = d; best = e; }
  }
  return best;
}

/** The curved edge a modifier means: on a face facing the same way, with the round side facing the same way nearest the point it was made at. */
export function findCurved(edges: CurvedEdge[], mod: Pick<EdgeMod, 'n1' | 'n2' | 'at'>, reach = Infinity): CurvedEdge | null {
  const cos1 = Math.cos((2 * Math.PI) / 180), cos2 = Math.cos((20 * Math.PI) / 180);
  let best: CurvedEdge | null = null;
  let bestD = reach;
  for (const e of edges) {
    if (dot(e.n1, mod.n1) < cos1) continue;
    for (let i = 0; i < e.normals.length; i++) {
      if (dot(e.normals[i], mod.n2) < cos2) continue;
      const d = pointSegment(mod.at, e.pts[i], e.pts[(i + 1) % e.pts.length]);
      if (d < bestD) { bestD = d; best = e; }
    }
  }
  return best;
}

/** Where a modifier for a curved edge is pinned: the middle of its lowest piece, so the same edge always gives the same one. */
export function curvedAnchor(e: CurvedEdge): { at: Vec3; n2: Vec3 } {
  let bi = 0;
  let best: V | null = null;
  for (let i = 0; i < e.normals.length; i++) {
    const m = mul(add(e.pts[i], e.pts[(i + 1) % e.pts.length]), 0.5);
    if (!best || lexLess(m, best)) { best = m; bi = i; }
  }
  const r = (x: number) => Math.round(x * 1e4) / 1e4;
  return { at: best!.map(r) as Vec3, n2: e.normals[bi].map((x) => Math.round(x * 1e5) / 1e5) as Vec3 };
}

/** Why a round or bevel of this size does not fit a curved edge, or null when it does. */
export function curvedTooBig(e: CurvedEdge, kind: EdgeMod['kind'], size: number): string | null {
  const reach = setback({ n1: e.n1, n2: e.normals[0] }, kind, size);
  const mm = (x: number) => Math.round(x * 100) / 100;
  const what = `A ${mm(size)} mm ${kind === 'round' ? 'round' : 'bevel'}`;
  if (reach > e.limit * 0.98) return `${what} is bigger than the curve it follows (radius ${mm(e.limit)} mm): use less than ${mm(e.limit)} mm.`;
  if (reach > e.wall * 1.01) return `${what} reaches further than the round side it runs down (${mm(e.wall)} mm): use less than ${mm(e.wall)} mm.`;
  return null;
}

/** Why a round or bevel of this size does not fit a straight edge (it would eat a whole face beside it), or null when it does. */
export function sharpTooBig(e: SharpEdge, kind: EdgeMod['kind'], size: number): string | null {
  const reach = setback(e, kind, size);
  const w = Math.min(e.w1 ?? Infinity, e.w2 ?? Infinity);
  if (!(reach > w * 1.01)) return null;
  const mm = (x: number) => Math.round(x * 100) / 100;
  const most = Math.floor((w * size) / reach * 100) / 100;
  return `A ${mm(size)} mm ${kind === 'round' ? 'round' : 'bevel'} is wider than the face beside the edge (${mm(w)} mm): use ${mm(most)} mm or less.`;
}

/** The piece that rounds or bevels a curved edge: the corner profile swept along it. */
export function curvedTools(e: CurvedEdge, kind: EdgeMod['kind'], size: number): Manifold[] {
  const why = curvedTooBig(e, kind, size);
  if (why) throw new Error(why);
  return [sweepTool({ n1: e.n1, pts: e.pts, normals: e.normals, closed: e.closed, convex: e.convex }, kind, size)];
}

/** A chain of edges along one flat face (normal n1): its corners, and the other face's outward normal along each piece. */
export interface SweepPath {
  n1: Vec3;
  pts: Vec3[];
  /** One per piece: pts[i] to pts[i + 1] (and back to pts[0] when closed). */
  normals: Vec3[];
  closed: boolean;
  convex: boolean;
}

/**
 * The corner profile of a round or bevel across an edge between faces with
 * normals n1 and n2, as offsets from a point on the edge: a whisker past face
 * 1, the arc (or the bevel), a whisker past face 2, and a point just outside
 * the corner. `steps` is how many pieces the arc is made of.
 */
export function cornerProfile(n1: V, n2: V, convex: boolean, kind: EdgeMod['kind'], size: number, steps: number): V[] {
  const k = Math.max(-1, Math.min(1, dot(n1, n2)));
  const eps = Math.max(0.01, size * 0.02);
  const s = convex ? -1 : 1;
  const pts: V[] = [];
  if (kind === 'chamfer') {
    const into1 = mul(unit(sub(n2, mul(n1, k))), s), into2 = mul(unit(sub(n1, mul(n2, k))), s);
    const p1 = mul(into1, size), p2 = mul(into2, size);
    pts.push(add(p1, mul(n1, -s * eps)), p1, p2, add(p2, mul(n2, -s * eps)));
  } else {
    const c = mul(add(n1, n2), (s * size) / (1 + k));
    const p1 = sub(c, mul(n1, s * size));
    const p2 = sub(c, mul(n2, s * size));
    const u1 = unit(sub(p1, c)), u2 = unit(sub(p2, c));
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
    const w = unit(sub(u2, mul(u1, dot(u1, u2))));
    pts.push(add(p1, mul(n1, -s * eps)));
    for (let i = 0; i <= steps; i++) {
      const t = (ang * i) / steps;
      pts.push(add(c, mul(add(mul(u1, Math.cos(t)), mul(w, Math.sin(t))), size)));
    }
    pts.push(add(p2, mul(n2, -s * eps)));
  }
  pts.push(mul(add(n1, n2), -s * eps));
  return pts;
}

/** How many pieces the arc of a round across faces n1 and n2 is made of. */
function arcSteps(n1: V, n2: V, size: number): number {
  const ang = Math.PI - Math.acos(Math.max(-1, Math.min(1, dot(n1, n2))));
  // the arc turns through the angle between the faces' normals
  const turn = Math.PI - ang;
  return Math.max(4, Math.ceil((turn * size) / 0.35), Math.ceil(turn / ((3 * Math.PI) / 180)));
}

/**
 * The solid swept along a chain of edges with the corner profile: at each
 * corner the profile lies in the plane halfway between the pieces either side
 * (stretched across so both pieces keep the right size), and neighbouring
 * profiles are joined by flat strips. Open chains end square.
 */
export function sweepTool(path: SweepPath, kind: EdgeMod['kind'], size: number): Manifold {
  const { Manifold: M, Mesh } = kernel();
  const { n1, pts, normals, closed, convex } = path;
  const K = pts.length;
  const segs = normals.length;
  const dirOf = (i: number) => unit(sub(pts[(i + 1) % K], pts[i]));
  let steps = 4;
  if (kind === 'round') for (const n of normals) steps = Math.max(steps, arcSteps(n1, n, size));
  const rings: V[][] = [];
  for (let k = 0; k < K; k++) {
    const inSeg = k > 0 ? k - 1 : closed ? segs - 1 : -1;
    const outSeg = k < segs ? k : -1;
    const nv = inSeg >= 0 && outSeg >= 0 ? unit(add(normals[inSeg], normals[outSeg])) : normals[outSeg >= 0 ? outSeg : inSeg];
    const dIn = inSeg >= 0 ? dirOf(inSeg) : null, dOut = outSeg >= 0 ? dirOf(outSeg) : null;
    const m = dIn && dOut ? unit(add(dIn, dOut)) : (dOut ?? dIn)!;
    // cos of half the turn: how much the profile stretches across the corner
    const half = dOut ? dot(m, dOut) : 1;
    const stretch = 1 / Math.max(0.5, half);
    const h = unit(cross(m, n1));
    rings.push(cornerProfile(n1, nv, convex, kind, size, steps).map((o) => add(pts[k], add(o, mul(h, dot(o, h) * (stretch - 1))))));
  }
  const P = rings[0].length;
  const verts = new Float32Array(K * P * 3);
  rings.forEach((r, k) => r.forEach((p, j) => verts.set(p, (k * P + j) * 3)));
  const tris: number[] = [];
  const at = (k: number, j: number) => (k % K) * P + (j % P);
  for (let k = 0; k < segs; k++) {
    for (let j = 0; j < P; j++) {
      const a0 = at(k, j), a1 = at(k, j + 1), b0 = at(k + 1, j), b1 = at(k + 1, j + 1);
      tris.push(a0, a1, b1, a0, b1, b0);
    }
  }
  if (!closed) {
    const c = P - 1, e = (K - 1) * P;
    for (let j = 0; j + 2 < P; j++) {
      tris.push(c, j + 1, j);
      tris.push(e + c, e + j, e + j + 1);
    }
  }
  const make = () => new M(new Mesh({ numProp: 3, vertProperties: verts, triVerts: new Uint32Array(tris) }));
  let out = make();
  if (out.volume() < 0) {
    out.delete();
    for (let i = 0; i < tris.length; i += 3) { const x = tris[i + 1]; tris[i + 1] = tris[i + 2]; tris[i + 2] = x; }
    out = make();
  }
  if (out.status() !== 'NoError' || out.isEmpty()) {
    out.delete();
    throw new Error('That round could not be made along this edge. Try a smaller size.');
  }
  return out;
}

/**
 * Joins curved edges and the straight edges that carry on from them in the
 * same direction (a slot's rim: two arcs and two straight sides) into chains
 * to sweep as one piece. Only edges rounded or bevelled by the same amount,
 * on the same flat face and the same kind of corner, are joined.
 */
export function joinPaths(curved: SweepPath[], straight: SharpEdge[]): { paths: SweepPath[]; leftover: SharpEdge[] } {
  const cosFace = Math.cos((2 * Math.PI) / 180), cosTurn = Math.cos((25 * Math.PI) / 180);
  const near = (a: V, b: V) => len(sub(a, b)) < 1e-3;
  const paths = curved.map((c) => ({ ...c, pts: [...c.pts], normals: [...c.normals] }));
  const left = new Set(straight);
  // a straight edge as a one-piece path on the face n1, if it has a face facing that way
  const asPath = (e: SharpEdge, n1: V, convex: boolean): SweepPath | null => {
    if (e.convex !== convex) return null;
    if (dot(e.n1, n1) > cosFace) return { n1, pts: [e.a, e.b], normals: [e.n2], closed: false, convex };
    if (dot(e.n2, n1) > cosFace) return { n1, pts: [e.a, e.b], normals: [e.n1], closed: false, convex };
    return null;
  };
  const reverse = (q: SweepPath): SweepPath => ({ ...q, pts: [...q.pts].reverse(), normals: [...q.normals].reverse() });
  // tries to add a piece at the end of p; true when something was added
  const extend = (p: SweepPath, pool: SweepPath[], fromStraight: boolean): boolean => {
    const end = p.pts[p.pts.length - 1], endN = p.normals[p.normals.length - 1];
    for (let i = 0; i < pool.length; i++) {
      let q = pool[i];
      if (q === p || q.closed || q.convex !== p.convex || dot(q.n1, p.n1) < cosFace) continue;
      if (near(q.pts[q.pts.length - 1], end)) q = reverse(q);
      if (!near(q.pts[0], end) || dot(q.normals[0], endN) < cosTurn) continue;
      p.pts.push(...q.pts.slice(1));
      p.normals.push(...q.normals);
      pool.splice(i, 1);
      if (fromStraight) left.delete((q as SweepPath & { src?: SharpEdge }).src!);
      return true;
    }
    return false;
  };
  const out: SweepPath[] = [];
  const pool = [...paths];
  while (pool.length) {
    let p = pool.shift()!;
    if (!p.closed) {
      for (let pass = 0; pass < 2; pass++) {
        for (;;) {
          const straights = [...left].map((e) => Object.assign(asPath(e, p.n1, p.convex) ?? { n1: [0, 0, 0] as V, pts: [], normals: [], closed: true, convex: p.convex }, { src: e }))
            .filter((q) => q.pts.length);
          if (extend(p, pool, false) || extend(p, straights, true)) continue;
          break;
        }
        p = reverse(p);
      }
      if (p.pts.length > 3 && near(p.pts[0], p.pts[p.pts.length - 1]) && dot(p.normals[0], p.normals[p.normals.length - 1]) > cosTurn) {
        p.pts.pop();
        p.closed = true;
      }
    }
    out.push(p);
  }
  return { paths: out, leftover: [...left] };
}

/** How far a round or bevel of this size reaches across each face from the edge. */
export function setback(e: Pick<SharpEdge, 'n1' | 'n2'>, kind: EdgeMod['kind'], size: number): number {
  if (kind === 'chamfer') return size;
  // the angle between the faces, inside the material for an outside corner
  const k = Math.max(-1, Math.min(1, dot(e.n1, e.n2)));
  const between = Math.PI - Math.acos(k);
  return size / Math.tan(between / 2);
}

/**
 * The solid to cut away (outside corner) or add (inside corner) to round or
 * bevel one edge. The outline is drawn across the edge and run along it.
 */
export function edgeTool(e: SharpEdge, kind: EdgeMod['kind'], size: number): Manifold {
  const { CrossSection: CS } = kernel();
  const dir = unit(sub(e.b, e.a));
  // across the edge: X along n1, Y = dir × n1, so (X, Y, dir) is right-handed
  const X = e.n1;
  const Y = unit(cross(dir, X));
  const to2 = (v: V): MVec2 => [dot(v, X), dot(v, Y)];
  const n1 = e.n1, n2 = e.n2;
  const k = dot(n1, n2);
  // a whisker past the faces so the cut leaves no skin
  const eps = Math.max(0.01, size * 0.02);
  const s = e.convex ? -1 : 1; // which way the arc's centre lies: into the material, or into the open corner
  const pts: V[] = [];
  if (kind === 'chamfer') {
    // along each face, away from the edge
    const t1 = unit(cross(dir, n1)), t2 = unit(cross(dir, n2));
    const into1 = dot(t1, n2) * s > 0 ? t1 : mul(t1, -1);
    const into2 = dot(t2, n1) * s > 0 ? t2 : mul(t2, -1);
    const p1 = mul(into1, size), p2 = mul(into2, size);
    pts.push(add(p1, mul(n1, -s * eps)), p1, p2, add(p2, mul(n2, -s * eps)), mul(add(n1, n2), -s * eps));
  } else {
    const c = mul(add(n1, n2), (s * size) / (1 + k));
    const p1 = sub(c, mul(n1, s * size));
    const p2 = sub(c, mul(n2, s * size));
    // the short arc from p1 to p2 about c, on the edge's side
    const u1 = unit(sub(p1, c)), u2 = unit(sub(p2, c));
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
    const w = unit(sub(u2, mul(u1, dot(u1, u2))));
    const steps = Math.max(4, Math.ceil((ang * size) / 0.35), Math.ceil(ang / ((3 * Math.PI) / 180)));
    pts.push(add(p1, mul(n1, -s * eps)));
    for (let i = 0; i <= steps; i++) {
      const t = (ang * i) / steps;
      pts.push(add(c, mul(add(mul(u1, Math.cos(t)), mul(w, Math.sin(t))), size)));
    }
    pts.push(add(p2, mul(n2, -s * eps)), mul(add(n1, n2), -s * eps));
  }
  const cs: CrossSection = new CS([pts.map(to2)], 'EvenOdd');
  try {
    const prism = cs.extrude(e.length, 0, 0, [1, 1], false);
    try {
      const m = [X[0], X[1], X[2], 0, Y[0], Y[1], Y[2], 0, dir[0], dir[1], dir[2], 0, e.a[0], e.a[1], e.a[2], 1];
      return prism.transform(m as unknown as Mat4);
    } finally {
      prism.delete();
    }
  } finally {
    cs.delete();
  }
}

/**
 * Applies rounded and bevelled edges to a solid. Every edge is found on the
 * solid as it was before any of them, so neighbouring edges are all rounded
 * from the same starting shape. Returns the new solid (the caller owns it)
 * and the edges that could not be found.
 */
export function applyEdgeMods(solid: Manifold, mods: EdgeMod[]): { solid: Manifold; missing: number[] } {
  const { Manifold: M } = kernel();
  const { sharp: edges, curved } = findEdges(solid);
  const bb = solid.boundingBox();
  const reach = Math.max(5, 0.5 * Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]));
  const cuts: Manifold[] = [], fills: Manifold[] = [];
  const missing: number[] = [];
  // edges found for each size of round or bevel, so tangent neighbours can be swept together
  const groups = new Map<string, { kind: EdgeMod['kind']; size: number; curved: CurvedEdge[]; sharp: SharpEdge[] }>();
  try {
    mods.forEach((mod, i) => {
      const key = `${mod.kind}:${mod.size}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { kind: mod.kind, size: mod.size, curved: [], sharp: [] }));
      if (mod.curve) {
        const c = findCurved(curved, mod, reach);
        if (!c) { missing.push(i); return; }
        const why = curvedTooBig(c, mod.kind, mod.size);
        if (why) throw new Error(why);
        if (!g.curved.includes(c)) g.curved.push(c);
        return;
      }
      const e = findEdge(edges, mod, reach);
      if (!e) { missing.push(i); return; }
      const why = sharpTooBig(e, mod.kind, mod.size);
      if (why) throw new Error(why);
      if (!g.sharp.includes(e)) g.sharp.push(e);
    });
    for (const g of groups.values()) {
      const { paths, leftover } = g.curved.length
        ? joinPaths(g.curved.map((c) => ({ n1: c.n1, pts: c.pts, normals: c.normals, closed: c.closed, convex: c.convex })), g.sharp)
        : { paths: [], leftover: g.sharp };
      for (const p of paths) (p.convex ? cuts : fills).push(sweepTool(p, g.kind, g.size));
      for (const e of leftover) (e.convex ? cuts : fills).push(edgeTool(e, g.kind, g.size));
    }
  } catch (err) {
    for (const t of [...cuts, ...fills]) t.delete();
    throw err;
  }
  let out = solid.translate(0, 0, 0);
  try {
    if (cuts.length) { const next = M.difference([out, ...cuts]); out.delete(); out = next; }
    if (fills.length) { const next = M.union([out, ...fills]); out.delete(); out = next; }
    // a round meets the faces either side of it at a tangent, which leaves slivers: fold them away
    // (nothing moves by more than a micron)
    const tidy = out.simplify(1e-3);
    out.delete();
    out = tidy;
  } finally {
    for (const t of [...cuts, ...fills]) t.delete();
  }
  return { solid: out, missing };
}
