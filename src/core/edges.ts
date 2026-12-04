/**
 * Rounding and bevelling edges. A mesh kernel has no fillet operation, so an
 * edge is rounded by cutting away (outside corners) or filling in (inside
 * corners) the sliver between the corner and a circular arc that touches both
 * faces, along the whole edge. That works for any straight edge between two
 * flat faces, which covers boxes, plates, pockets, slots and drawn outlines,
 * including bodies made with Join and Cut.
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
}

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
): Uint8Array {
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
  return out;
}

/** Every straight edge between two flat faces, merged end to end. */
export function sharpEdges(solid: Manifold, minLength = 0.05): SharpEdge[] {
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
  const curved = markCurved(nt, tri, normals, pos, edgeTris, cosCurved, cosSharp);
  // pieces of sharp edges, grouped by the pair of face directions and the line they lie on
  const groups = new Map<string, { a: V; b: V; n1: V; n2: V; convex: boolean }[]>();
  for (const [k, ts] of edgeTris) {
    if (ts.length !== 2) continue;
    const [t1, t2] = ts;
    const c = dot(normals[t1], normals[t2]);
    if (c > cosSharp || curved[t1] || curved[t2]) continue;
    const [ia, ib] = k.split(',').map(Number);
    const a = pos[ia], b = pos[ib];
    // which side is which: the vertex of t2 off the edge lies below t1's plane at an outside corner
    const off = tri(t2).find((x) => x !== ia && x !== ib)!;
    const convex = dot(normals[t1], sub(pos[off], a)) < 0;
    let n1 = normals[t1], n2 = normals[t2];
    if (lexLess(n2, n1)) [n1, n2] = [n2, n1];
    const dir = unit(sub(b, a));
    // the line's identity: its direction (sign-free) and where it crosses the plane through the origin
    const d = lexLess(dir, mul(dir, -1)) ? mul(dir, -1) : dir;
    const foot = sub(a, mul(d, dot(a, d)));
    const key = [...n1, ...n2, ...d, ...foot].map((x) => Math.round(x * 1e3)).join(',') + (convex ? 'x' : 'v');
    const list = groups.get(key);
    const piece = { a, b, n1, n2, convex };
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
    const flush = () => {
      const length = cur.s1 - cur.s0;
      if (length >= minLength) out.push({ a: cur.p0, b: cur.p1, n1: pieces[0].n1, n2: pieces[0].n2, convex: pieces[0].convex, length });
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
  return out;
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
  const edges = sharpEdges(solid);
  const bb = solid.boundingBox();
  const reach = Math.max(5, 0.5 * Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]));
  const cuts: Manifold[] = [], fills: Manifold[] = [];
  const missing: number[] = [];
  mods.forEach((mod, i) => {
    const e = findEdge(edges, mod, reach);
    if (!e) { missing.push(i); return; }
    (e.convex ? cuts : fills).push(edgeTool(e, mod.kind, mod.size));
  });
  let out = solid.translate(0, 0, 0);
  try {
    if (cuts.length) { const next = M.difference([out, ...cuts]); out.delete(); out = next; }
    if (fills.length) { const next = M.union([out, ...fills]); out.delete(); out = next; }
  } finally {
    for (const t of [...cuts, ...fills]) t.delete();
  }
  return { solid: out, missing };
}
