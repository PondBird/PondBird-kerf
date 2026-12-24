/**
 * A bounding volume hierarchy over a triangle mesh, for fast ray casts: wall
 * thickness, line of sight for a cutter or a mould, and inside tests.
 */
import type { Manifold } from 'manifold-3d';
import type { Vec3 } from './types';

const LEAF = 4;
const EPS = 1e-9;

export class TriangleBVH {
  /** Triangle corners, 9 numbers per triangle. */
  readonly tri: Float32Array;
  /** Unit normal per triangle (counter-clockwise winding faces out). */
  readonly normal: Float32Array;
  /** Area per triangle, mm². */
  readonly area: Float32Array;
  readonly count: number;
  /** Bounding box of the mesh. */
  readonly min: Vec3;
  readonly max: Vec3;
  // per node: box (6 floats); children or a range of `order`
  private box: Float32Array;
  private left: Int32Array;
  private right: Int32Array;
  private start: Int32Array;
  private end: Int32Array;
  private order: Int32Array;
  private nodes = 0;

  constructor(tri: Float32Array) {
    this.tri = tri;
    const n = (this.count = tri.length / 9);
    this.normal = new Float32Array(n * 3);
    this.area = new Float32Array(n);
    const cen = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const o = i * 9;
      const ux = tri[o + 3] - tri[o], uy = tri[o + 4] - tri[o + 1], uz = tri[o + 5] - tri[o + 2];
      const vx = tri[o + 6] - tri[o], vy = tri[o + 7] - tri[o + 1], vz = tri[o + 8] - tri[o + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      const len = Math.hypot(cx, cy, cz);
      this.area[i] = len / 2;
      if (len > 0) { this.normal[i * 3] = cx / len; this.normal[i * 3 + 1] = cy / len; this.normal[i * 3 + 2] = cz / len; }
      cen[i * 3] = (tri[o] + tri[o + 3] + tri[o + 6]) / 3;
      cen[i * 3 + 1] = (tri[o + 1] + tri[o + 4] + tri[o + 7]) / 3;
      cen[i * 3 + 2] = (tri[o + 2] + tri[o + 5] + tri[o + 8]) / 3;
    }
    const cap = 2 * n + 1;
    this.box = new Float32Array(cap * 6);
    this.left = new Int32Array(cap).fill(-1);
    this.right = new Int32Array(cap).fill(-1);
    this.start = new Int32Array(cap);
    this.end = new Int32Array(cap);
    this.order = new Int32Array(n);
    for (let i = 0; i < n; i++) this.order[i] = i;
    if (n) this.build(cen);
    this.min = n ? [this.box[0], this.box[1], this.box[2]] : [0, 0, 0];
    this.max = n ? [this.box[3], this.box[4], this.box[5]] : [0, 0, 0];
  }

  /** From a Manifold solid, in its own frame. */
  static fromSolid(solid: Manifold): TriangleBVH {
    const m = solid.getMesh();
    const P = m.vertProperties, s = m.numProp, T = m.triVerts;
    const tri = new Float32Array(T.length * 3);
    for (let i = 0; i < T.length; i++) {
      const v = T[i] * s;
      tri[i * 3] = P[v];
      tri[i * 3 + 1] = P[v + 1];
      tri[i * 3 + 2] = P[v + 2];
    }
    return new TriangleBVH(tri);
  }

  private build(cen: Float32Array) {
    const stack: [number, number, number][] = [[this.alloc(0, this.count), 0, this.count]];
    while (stack.length) {
      const [node, s, e] = stack.pop()!;
      this.fit(node, s, e);
      if (e - s <= LEAF) continue;
      // split at the median of the centroids along the longest side of their box
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = s; i < e; i++) {
        const t = this.order[i] * 3;
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], cen[t + k]); hi[k] = Math.max(hi[k], cen[t + k]); }
      }
      const ax = hi[0] - lo[0] >= hi[1] - lo[1] && hi[0] - lo[0] >= hi[2] - lo[2] ? 0 : hi[1] - lo[1] >= hi[2] - lo[2] ? 1 : 2;
      const mid = (s + e) >> 1;
      this.select(cen, ax, s, e - 1, mid);
      const l = this.alloc(s, mid), r = this.alloc(mid, e);
      this.left[node] = l;
      this.right[node] = r;
      stack.push([l, s, mid], [r, mid, e]);
    }
  }

  private alloc(s: number, e: number): number {
    const i = this.nodes++;
    this.start[i] = s;
    this.end[i] = e;
    return i;
  }

  private fit(node: number, s: number, e: number) {
    const b = this.box, o = node * 6, T = this.tri;
    b[o] = b[o + 1] = b[o + 2] = Infinity;
    b[o + 3] = b[o + 4] = b[o + 5] = -Infinity;
    for (let i = s; i < e; i++) {
      const t = this.order[i] * 9;
      for (let v = 0; v < 9; v += 3) for (let k = 0; k < 3; k++) {
        const x = T[t + v + k];
        if (x < b[o + k]) b[o + k] = x;
        if (x > b[o + 3 + k]) b[o + 3 + k] = x;
      }
    }
  }

  /** Quickselect: puts the k-th smallest centroid (along `ax`) at position k. */
  private select(cen: Float32Array, ax: number, lo: number, hi: number, k: number) {
    const O = this.order;
    while (hi > lo) {
      const pivot = cen[O[(lo + hi) >> 1] * 3 + ax];
      let i = lo, j = hi;
      while (i <= j) {
        while (cen[O[i] * 3 + ax] < pivot) i++;
        while (cen[O[j] * 3 + ax] > pivot) j--;
        if (i <= j) { const t = O[i]; O[i] = O[j]; O[j] = t; i++; j--; }
      }
      if (k <= j) hi = j;
      else if (k >= i) lo = i;
      else return;
    }
  }

  /** Distance along the ray at which it enters the node's box, or Infinity. */
  private enter(node: number, o: Vec3, inv: Vec3, tMax: number): number {
    const b = this.box, i = node * 6;
    let t0 = 0, t1 = tMax;
    for (let k = 0; k < 3; k++) {
      let a = (b[i + k] - o[k]) * inv[k], c = (b[i + 3 + k] - o[k]) * inv[k];
      if (a > c) { const t = a; a = c; c = t; }
      if (a > t0) t0 = a;
      if (c < t1) t1 = c;
      if (t0 > t1 + 1e-7) return Infinity;
    }
    return t0;
  }

  /** Where the ray crosses triangle `t`, or -1. */
  private hit(t: number, o: Vec3, d: Vec3): number {
    const T = this.tri, i = t * 9;
    const ax = T[i], ay = T[i + 1], az = T[i + 2];
    const e1x = T[i + 3] - ax, e1y = T[i + 4] - ay, e1z = T[i + 5] - az;
    const e2x = T[i + 6] - ax, e2y = T[i + 7] - ay, e2z = T[i + 8] - az;
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < EPS) return -1;
    const inv = 1 / det;
    const sx = o[0] - ax, sy = o[1] - ay, sz = o[2] - az;
    const u = (sx * px + sy * py + sz * pz) * inv;
    if (u < -1e-7 || u > 1 + 1e-7) return -1;
    const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < -1e-7 || u + v > 1 + 1e-7) return -1;
    return (e2x * qx + e2y * qy + e2z * qz) * inv;
  }

  private walk(o: Vec3, d: Vec3, tMin: number, tMax: number, visit: (t: number, tri: number) => number): void {
    if (!this.count) return;
    const inv: Vec3 = [1 / (d[0] || 1e-30), 1 / (d[1] || 1e-30), 1 / (d[2] || 1e-30)];
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      // a miss is Infinity, which is not less than an unbounded tMax either
      if (!(this.enter(node, o, inv, tMax) < tMax)) continue;
      const l = this.left[node];
      if (l < 0) {
        for (let i = this.start[node]; i < this.end[node]; i++) {
          const tri = this.order[i];
          const t = this.hit(tri, o, d);
          if (t > tMin && t < tMax) tMax = visit(t, tri);
        }
        continue;
      }
      stack.push(this.right[node], l);
    }
  }

  /** The nearest crossing with tMin < t < tMax, or null. `d` must be a unit vector. */
  raycast(o: Vec3, d: Vec3, tMin = 1e-6, tMax = Infinity): { t: number; tri: number } | null {
    let best: { t: number; tri: number } | null = null;
    this.walk(o, d, tMin, tMax, (t, tri) => {
      best = { t, tri };
      return t;
    });
    return best;
  }

  /** True when the ray crosses the mesh between tMin and tMax. */
  blocked(o: Vec3, d: Vec3, tMin = 1e-6, tMax = Infinity): boolean {
    let found = false;
    this.walk(o, d, tMin, tMax, () => { found = true; return -Infinity; });
    return found;
  }

  /** Every crossing along the ray, in order, with crossings through a shared edge counted once. */
  crossings(o: Vec3, d: Vec3, tMax = Infinity): number[] {
    const ts: number[] = [];
    this.walk(o, d, 0, tMax, (t) => { ts.push(t); return tMax; });
    ts.sort((a, b) => a - b);
    const out: number[] = [];
    for (const t of ts) if (!out.length || t - out[out.length - 1] > 1e-5) out.push(t);
    return out;
  }

  /** Every surface along the ray, in order, and whether it goes out of a solid there (else into one). */
  passes(o: Vec3, d: Vec3, tMax = Infinity): { t: number; out: boolean }[] {
    const all: { t: number; out: boolean }[] = [];
    this.walk(o, d, 0, tMax, (t, tri) => {
      const n = tri * 3, N = this.normal;
      all.push({ t, out: N[n] * d[0] + N[n + 1] * d[1] + N[n + 2] * d[2] > 0 });
      return tMax;
    });
    return all.sort((a, b) => a.t - b.t);
  }

  /** True when the point is inside the solid (odd number of crossings along a skew ray). */
  inside(p: Vec3): boolean {
    let n = 0;
    this.walk(p, SKEW, 0, Infinity, () => { n++; return Infinity; });
    return n % 2 === 1;
  }

  /** Distance from p to the nearest point of the surface (searching no further than maxDist). */
  nearest(p: Vec3, maxDist = Infinity): number {
    if (!this.count) return Infinity;
    let best = maxDist * maxDist;
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      if (this.boxDist2(node, p) >= best) continue;
      const l = this.left[node];
      if (l < 0) {
        for (let i = this.start[node]; i < this.end[node]; i++) {
          const d2 = this.triDist2(this.order[i], p);
          if (d2 < best) best = d2;
        }
        continue;
      }
      const r = this.right[node];
      // visit the nearer child first
      if (this.boxDist2(l, p) < this.boxDist2(r, p)) stack.push(r, l);
      else stack.push(l, r);
    }
    return Math.sqrt(best);
  }

  /** The nearest point of the surface to p, within maxDist, with its triangle. */
  closest(p: Vec3, maxDist = Infinity): { dist: number; point: Vec3; tri: number } | null {
    if (!this.count) return null;
    let best = maxDist * maxDist, bestTri = -1;
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      if (this.boxDist2(node, p) >= best) continue;
      const l = this.left[node];
      if (l < 0) {
        for (let i = this.start[node]; i < this.end[node]; i++) {
          const d2 = this.triDist2(this.order[i], p);
          if (d2 < best) { best = d2; bestTri = this.order[i]; }
        }
        continue;
      }
      const r = this.right[node];
      if (this.boxDist2(l, p) < this.boxDist2(r, p)) stack.push(r, l);
      else stack.push(l, r);
    }
    if (bestTri < 0) return null;
    return { dist: Math.sqrt(best), point: this.triClosest(bestTri, p), tri: bestTri };
  }

  /** The point of triangle t nearest to p (the same cases as triDist2). */
  private triClosest(t: number, p: Vec3): Vec3 {
    const T = this.tri, i = t * 9;
    const a: Vec3 = [T[i], T[i + 1], T[i + 2]], b: Vec3 = [T[i + 3], T[i + 4], T[i + 5]], c: Vec3 = [T[i + 6], T[i + 7], T[i + 8]];
    const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const at = (s: number, u: Vec3, w: number, v: Vec3): Vec3 => [a[0] + s * u[0] + w * v[0], a[1] + s * u[1] + w * v[1], a[2] + s * u[2] + w * v[2]];
    const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
    const d1 = dot(ab, ap), d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0) return a;
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return b;
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), ab, 0, ac);
    const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6) return c;
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, ab, d2 / (d2 - d6), ac);
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      return [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])];
    }
    const denom = 1 / (va + vb + vc);
    return at(vb * denom, ab, vc * denom, ac);
  }

  private boxDist2(node: number, p: Vec3): number {
    const b = this.box, o = node * 6;
    let d = 0;
    for (let k = 0; k < 3; k++) {
      const v = p[k] < b[o + k] ? b[o + k] - p[k] : p[k] > b[o + 3 + k] ? p[k] - b[o + 3 + k] : 0;
      d += v * v;
    }
    return d;
  }

  /** Squared distance from p to triangle t (Ericson, Real-Time Collision Detection 5.1.5). */
  private triDist2(t: number, p: Vec3): number {
    const T = this.tri, i = t * 9;
    const ax = T[i], ay = T[i + 1], az = T[i + 2];
    const abx = T[i + 3] - ax, aby = T[i + 4] - ay, abz = T[i + 5] - az;
    const acx = T[i + 6] - ax, acy = T[i + 7] - ay, acz = T[i + 8] - az;
    const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az;
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    const sq = (x: number, y: number, z: number) => x * x + y * y + z * z;
    if (d1 <= 0 && d2 <= 0) return sq(apx, apy, apz);
    const bpx = p[0] - T[i + 3], bpy = p[1] - T[i + 4], bpz = p[2] - T[i + 5];
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return sq(bpx, bpy, bpz);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      return sq(apx - v * abx, apy - v * aby, apz - v * abz);
    }
    const cpx = p[0] - T[i + 6], cpy = p[1] - T[i + 7], cpz = p[2] - T[i + 8];
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return sq(cpx, cpy, cpz);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      return sq(apx - w * acx, apy - w * acy, apz - w * acz);
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      return sq(bpx - w * (acx - abx), bpy - w * (acy - aby), bpz - w * (acz - abz));
    }
    const denom = 1 / (va + vb + vc);
    const v = vb * denom, w = vc * denom;
    return sq(apx - abx * v - acx * w, apy - aby * v - acy * w, apz - abz * v - acz * w);
  }

  /**
   * The stretches of the line p + d·s, for s from `from` to `to`, that lie inside
   * the solid, as [start, end] pairs of s.
   */
  insideRanges(p: Vec3, d: Vec3, from: number, to: number): [number, number][] {
    const pad = Math.hypot(this.max[0] - this.min[0], this.max[1] - this.min[1], this.max[2] - this.min[2]) + 1;
    const o: Vec3 = [p[0] + d[0] * (from - pad), p[1] + d[1] * (from - pad), p[2] + d[2] * (from - pad)];
    const ts = this.crossings(o, d, to - from + 2 * pad).map((t) => t + from - pad);
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < ts.length; i += 2) {
      const a = Math.max(from, ts[i]), b = Math.min(to, ts[i + 1]);
      if (b > a) out.push([a, b]);
    }
    return out;
  }
}

/** A direction no flat face of a CAD part is likely to be parallel to. */
const SKEW: Vec3 = (() => {
  const v = [0.5773, 0.5721, 0.5826];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();
