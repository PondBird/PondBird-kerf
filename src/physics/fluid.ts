/**
 * Air and water round what moves in Simulate: drag, the lift of wings and
 * blades, propellers and fans that push, and things that float.
 *
 * Every body's surface is told as some dozens of patches, each with its place,
 * the way it faces and its area. A patch that faces the flow is pushed, one
 * that faces away is sucked on, and a thin sheet, wing or blade is pushed
 * across its face in proportion to how much it leans into the flow until it
 * stalls, as a flat plate is. So a ball falls to about its real top speed, a
 * sheet of card flutters down, and a wing lifts.
 *
 * A propeller also draws the air through itself, which takes most of its bite
 * away. How fast comes from momentum: the push it gives is the air it speeds
 * up (Glauert's rotor disc). Without that a propeller would lift three or four
 * times what a real one does.
 *
 * What is under water is pushed up by the weight of the water it takes the
 * place of. The hollow of a boat keeps the water out until the water stands
 * above its lowest edge; then it fills up.
 *
 * Units: mm, kg, s. Densities are given in kg/m³.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import { TriangleBVH } from '../core/bvh';
import type { Vec3 } from '../core/types';
import { waterAt, type Environment } from './environments';
import { meshIntegrals, principal, type M3, type V3 } from './mass';
import type { MeshData } from './model';

/** kg/m³ to kg/mm³. */
const M3MM = 1e-9;
export const WATER = 1000;

/** What an engine body does and takes, as far as is needed here. */
export interface FluidHandle {
  translation(): { x: number; y: number; z: number };
  rotation(): { x: number; y: number; z: number; w: number };
  linvel(): { x: number; y: number; z: number };
  angvel(): { x: number; y: number; z: number };
  applyImpulse(v: { x: number; y: number; z: number }, wake: boolean): void;
  applyTorqueImpulse(v: { x: number; y: number; z: number }, wake: boolean): void;
}

/** A body as it is told to the fluid. */
export interface FluidPart {
  /** The model body it is, and which of its engine bodies. */
  body: number;
  seg: number;
  rb: FluidHandle;
  /** Its shapes as the physics starts them, world. */
  meshes: MeshData[];
  /** Where the engine body starts. */
  p0: Vector3;
  q0: Quaternion;
  mass: number;
  inertia: M3;
  /** Bodies with the same number shelter each other from the flow. */
  group: number;
  /** What it turns on, when it is made to turn: it may be a propeller. World, unit axis. */
  spins?: { at: V3; axis: V3 };
  /** Moves nothing about it (the blades of a fan, which has figures of its own). */
  calm?: boolean;
}

// ---------------------------------------------------------------- the surface

/** Faces an ordinary shape has: blunt ones, sheets, and the thin edges of those. A blade: both sides of a strip of a propeller's blade in one (one more when what leans it at 9-11 points the way it turns). */
const BLUNT = 0, SHEET = 1, EDGE = 2, BLADE = 3;

/** Patches as rows of numbers: place (0-2) and normal (3-5) in the body's frame, area, kind, lift slope, and which way its leading edge is (9-11; for a blade, how its hollow side leans it toward the back). */
const ROW = 12;

export interface Surface {
  n: number;
  data: Float64Array;
  /** Exposed area, mm², and how far out the furthest patch is. */
  area: number;
  reach: number;
}

interface Bit { x: number; y: number; z: number; nx: number; ny: number; nz: number; a: number; tri: [number, number, number, number][] }

/** Groups a surface into patches: triangles that lie near each other and face much the same way. World coordinates. */
function gather(meshes: MeshData[], most: number): Bit[] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) for (let i = 0; i < m.positions.length; i++) { const k = i % 3, v = m.positions[i]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  if (!(span > 0)) return [];
  // a part of some size keeps to itself: a wing set at three degrees is not one with the plate beside it
  const sizes = meshes.map((m) => {
    const P = m.positions, T = m.indices;
    let a = 0;
    for (let i = 0; i + 2 < T.length; i += 3) { const p = 3 * T[i], q = 3 * T[i + 1], r = 3 * T[i + 2], x = P[q] - P[p], y = P[q + 1] - P[p + 1], z = P[q + 2] - P[p + 2], u = P[r] - P[p], v = P[r + 1] - P[p + 1], w = P[r + 2] - P[p + 2]; a += Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) / 2; }
    return a;
  }), whole = sizes.reduce((s, a) => s + a, 0), own = sizes.map((a, i) => (meshes.length > 1 && a > 0.015 * whole ? i + 1 : 0));
  let bits: Bit[] = [];
  for (let split = most > 100 ? 20 : 8; split >= 2; split = Math.floor(split * 0.75)) {
    const cell = (span * 1.0001) / split;
    const map = new Map<number, Bit>();
    const put = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, depth: number, tag: number) => {
      const ab = (ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2, bc = (bx - cx) ** 2 + (by - cy) ** 2 + (bz - cz) ** 2, ca = (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2;
      const long = Math.max(ab, bc, ca);
      if (long > 1.44 * cell * cell && depth < 14) {
        // cut across the longest side
        if (long === ab) { const x = (ax + bx) / 2, y = (ay + by) / 2, z = (az + bz) / 2; put(ax, ay, az, x, y, z, cx, cy, cz, depth + 1, tag); put(x, y, z, bx, by, bz, cx, cy, cz, depth + 1, tag); }
        else if (long === bc) { const x = (bx + cx) / 2, y = (by + cy) / 2, z = (bz + cz) / 2; put(ax, ay, az, bx, by, bz, x, y, z, depth + 1, tag); put(ax, ay, az, x, y, z, cx, cy, cz, depth + 1, tag); }
        else { const x = (cx + ax) / 2, y = (cy + ay) / 2, z = (cz + az) / 2; put(ax, ay, az, bx, by, bz, x, y, z, depth + 1, tag); put(x, y, z, bx, by, bz, cx, cy, cz, depth + 1, tag); }
        return;
      }
      const nx = ((by - ay) * (cz - az) - (bz - az) * (cy - ay)) / 2, ny = ((bz - az) * (cx - ax) - (bx - ax) * (cz - az)) / 2, nz = ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
      const a = Math.hypot(nx, ny, nz);
      if (!(a > 0)) return;
      const x = (ax + bx + cx) / 3, y = (ay + by + cy) / 3, z = (az + bz + cz) / 3;
      // the way it faces: which side of a cube, and which of the nine squares on it
      const X = Math.abs(nx), Y = Math.abs(ny), Z = Math.abs(nz), side = X >= Y && X >= Z ? 0 : Y >= Z ? 1 : 2, big = side === 0 ? nx : side === 1 ? ny : nz;
      const u = (side === 0 ? ny : nx) / Math.abs(big), v = (side === 2 ? ny : nz) / Math.abs(big);
      const way = (side * 2 + (big > 0 ? 1 : 0)) * 9 + Math.min(2, Math.floor((u + 1) * 1.5)) * 3 + Math.min(2, Math.floor((v + 1) * 1.5));
      const key = ((Math.floor((x - lo[0]) / cell) * 32 + Math.floor((y - lo[1]) / cell)) * 32 + Math.floor((z - lo[2]) / cell) + tag * 32768) * 54 + way;
      let b = map.get(key);
      if (!b) map.set(key, (b = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, a: 0, tri: [] }));
      b.x += x * a; b.y += y * a; b.z += z * a; b.nx += nx; b.ny += ny; b.nz += nz; b.a += a;
      if (b.tri.length < 40) b.tri.push([x, y, z, a]);
      else { const least = b.tri.reduce((p, q, i) => (q[3] < b!.tri[p][3] ? i : p), 0); if (b.tri[least][3] < a) b.tri[least] = [x, y, z, a]; }
    };
    meshes.forEach((m, k) => {
      const P = m.positions, T = m.indices;
      for (let i = 0; i + 2 < T.length; i += 3) { const a = 3 * T[i], b = 3 * T[i + 1], c = 3 * T[i + 2]; put(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2], 0, own[k]); }
    });
    bits = [...map.values()];
    if (bits.length <= most) break;
  }
  for (const b of bits) { b.x /= b.a; b.y /= b.a; b.z /= b.a; }
  // the few largest say nearly all of it
  const all = bits.reduce((s, b) => s + b.a, 0);
  bits.sort((p, q) => q.a - p.a);
  return bits.filter((b, i) => i < 1.5 * most && b.a > 1e-4 * all && Math.hypot(b.nx, b.ny, b.nz) > 0.2 * b.a);
}

function treeOf(meshes: MeshData[]): TriangleBVH {
  const n = meshes.reduce((s, m) => s + m.indices.length, 0), tri = new Float32Array(n * 3);
  let o = 0;
  for (const m of meshes) for (let i = 0; i < m.indices.length; i++) { const v = 3 * m.indices[i]; tri[o++] = m.positions[v]; tri[o++] = m.positions[v + 1]; tri[o++] = m.positions[v + 2]; }
  return new TriangleBVH(tri);
}

/** How far a ray from inside goes before it is out in the open, through parts that touch. */
function wayOut(tree: TriangleBVH, o: Vec3, d: Vec3, most: number): number {
  const all = tree.passes(o, d, most);
  let depth = 1;
  for (let i = 0; i < all.length; i++) {
    depth += all[i].out ? -1 : 1;
    if (depth <= 0 && !(all[i + 1] && !all[i + 1].out && all[i + 1].t - all[i].t < 0.06)) return all[i].t;
  }
  return most;
}

/** Whether a ray from just off a surface runs into a solid. */
function sheltered(trees: TriangleBVH[], o: Vec3, d: Vec3, far: number): boolean {
  return trees.some((t) => t.passes(o, d, far).some((h) => !h.out));
}

/** A body's surface as patches the flow acts on, in the frame of its engine body. `blade`: with the detail a propeller needs. */
export function surfaceOf(part: FluidPart, tree: TriangleBVH, near: TriangleBVH[], blade: boolean): Surface {
  const bits = gather(part.meshes, blade ? 220 : 110), turns = blade ? new Vector3(...part.spins!.axis) : null;
  const span = Math.hypot(tree.max[0] - tree.min[0], tree.max[1] - tree.min[1], tree.max[2] - tree.min[2]);
  const back = part.q0.clone().invert(), v = new Vector3();
  const rows: number[] = [], strips: Slice[] = [];
  let area = 0, reach = 0;
  for (const b of bits) {
    const l = Math.hypot(b.nx, b.ny, b.nz), n: Vec3 = [b.nx / l, b.ny / l, b.nz / l];
    // points of it that are really on the surface, the nearest to its middle first
    const spots = [...b.tri].sort((p, q) => (p[0] - b.x) ** 2 + (p[1] - b.y) ** 2 + (p[2] - b.z) ** 2 - ((q[0] - b.x) ** 2 + (q[1] - b.y) ** 2 + (q[2] - b.z) ** 2));
    const some = [spots[0], spots[Math.floor(spots.length / 2)], spots[spots.length - 1]].filter((s, i, a) => a.indexOf(s) === i);
    const lift = 0.02;
    const open = some.filter((s) => !sheltered(blade ? [tree] : [tree, ...near], [s[0] - n[0] * lift, s[1] - n[1] * lift, s[2] - n[2] * lift], n, 1.2 * span)).length / some.length;
    if (!open) continue;
    // how thick it is there, and how far it goes on each way across
    const p = spots[0], inside: Vec3 = [p[0] - n[0] * lift, p[1] - n[1] * lift, p[2] - n[2] * lift], down: Vec3 = [-n[0], -n[1], -n[2]];
    const thick = lift + wayOut(tree, inside, down, 2 * span);
    const mid: Vec3 = [p[0] - (n[0] * thick) / 2, p[1] - (n[1] * thick) / 2, p[2] - (n[2] * thick) / 2];
    const e1 = new Vector3(Math.abs(n[0]) < 0.8 ? 1 : 0, Math.abs(n[0]) < 0.8 ? 0 : 1, 0).cross(v.set(...n)).normalize(), e2 = new Vector3(...n).cross(e1);
    if (turns) {
      // a blade is told by the way it goes round: across it from edge to edge
      const round = new Vector3(p[0] - part.spins!.at[0], p[1] - part.spins!.at[1], p[2] - part.spins!.at[2]).cross(turns).negate();
      v.set(...n); round.addScaledVector(v, -round.dot(v));
      if (round.length() > 1e-3 * span) { e1.copy(round.normalize()); e2.set(...n).cross(e1); }
    }
    const across: [number, number][] = [];
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 4, d: Vec3 = [e1.x * Math.cos(a) + e2.x * Math.sin(a), e1.y * Math.cos(a) + e2.y * Math.sin(a), e1.z * Math.cos(a) + e2.z * Math.sin(a)];
      across.push([wayOut(tree, mid, d, 2 * span), wayOut(tree, mid, [-d[0], -d[1], -d[2]], 2 * span)]);
    }
    const widths = across.map(([a, c]) => a + c), chord = Math.min(...widths), long = Math.max(...widths);
    let kind = thick < 0.3 * chord ? SHEET : thick > 3 * chord ? EDGE : BLUNT;
    // the wall of something hollow is no sheet: the flow does not reach its other side
    if (kind === SHEET && sheltered([tree], [p[0] + down[0] * (thick + lift), p[1] + down[1] * (thick + lift), p[2] + down[2] * (thick + lift)], down, 1.2 * span)) kind = BLUNT;
    const ar = long / Math.max(chord, 1e-6), slope = blade ? 5.7 : (2 * Math.PI * ar) / (ar + 2);
    const lean = (i: number) => { const [a, c] = across[i]; return (c - a) / Math.max(1e-6, a + c); };
    const lead = e1.clone().multiplyScalar(lean(0)).addScaledVector(e2, blade ? 0 : lean(2)).applyQuaternion(back);
    const at = v.set(b.x, b.y, b.z).sub(part.p0).applyQuaternion(back);
    const A = l * open;
    area += b.a * open;
    reach = Math.max(reach, at.length());
    const face = new Vector3(...n).applyQuaternion(back);
    if (turns && kind !== EDGE) {
      const from = new Vector3(b.x - part.spins!.at[0], b.y - part.spins!.at[1], b.z - part.spins!.at[2]);
      from.addScaledVector(turns, -from.dot(turns));
      const side = new Vector3(Math.abs(turns.x) < 0.8 ? 1 : 0, Math.abs(turns.x) < 0.8 ? 0 : 1, 0).cross(turns).normalize(), up = new Vector3().crossVectors(turns, side);
      strips.push({ at: at.clone(), n: face.clone(), a: A, chord, fore: lean(0), ahead: e1.clone().applyQuaternion(back), r: from.length(), turn: Math.atan2(from.dot(up), from.dot(side)), sheet: kind === SHEET, row: rows.length });
    }
    rows.push(at.x, at.y, at.z, face.x, face.y, face.z, A, kind, slope, lead.x, lead.y, lead.z);
  }
  if (strips.some((b) => b.sheet)) return { ...bladeRows(rows, strips), area, reach };
  return { n: rows.length / ROW, data: Float64Array.from(rows), area, reach };
}

/** A patch of something that turns, as its blades are made of: how far out it is and at what angle about the axle. */
interface Slice { at: Vector3; n: Vector3; ahead: Vector3; a: number; chord: number; fore: number; r: number; turn: number; sheet: boolean; row: number }

/** Puts the patches of blades together into strips from hub to tip, both sides of a blade in one: it lifts and stalls as a whole. */
function bladeRows(rows: number[], all: Slice[]): { n: number; data: Float64Array } {
  const R = Math.max(...all.map((b) => b.r)), rings = 10, gone = new Set<number>(), out: number[] = [];
  for (let k = 0; k < rings; k++) {
    const ring = all.filter((b) => b.r >= (k * R) / rings && (b.r < ((k + 1) * R) / rings || k === rings - 1)).sort((a, b) => a.turn - b.turn);
    if (!ring.length) continue;
    const r = ((k + 0.5) * R) / rings, wide = ring.filter((b) => b.sheet).reduce((m, b) => Math.max(m, b.chord), 0);
    if (!wide) continue;
    // one blade goes on until there is a gap
    let start = ring.findIndex((b, i) => (b.turn - ring[(i + ring.length - 1) % ring.length].turn + (i ? 0 : 2 * Math.PI)) * r > 0.6 * wide);
    if (start < 0) start = 0;
    const groups: Slice[][] = [];
    for (let i = 0; i < ring.length; i++) {
      const b = ring[(start + i) % ring.length], last = groups[groups.length - 1]?.slice(-1)[0];
      let gap = last ? b.turn - last.turn : Infinity;
      if (gap < 0) gap += 2 * Math.PI;
      if (gap * r > 0.6 * wide) groups.push([b]); else groups[groups.length - 1].push(b);
    }
    for (const g of groups) {
      const sheet = g.filter((b) => b.sheet), S = sheet.reduce((s, b) => s + b.a, 0) / 2;
      if (!(S > 0)) continue;
      const main = sheet.reduce((a, b) => (b.a > a.a ? b : a)), mid = new Vector3(), tip = new Vector3(), at = new Vector3();
      // how it leans from its front edge to its back one: the straight line that fits its patches best
      const way = (b: Slice) => (b.n.dot(main.n) < 0 ? -1 : 1), f0 = sheet.reduce((s, b) => s + b.a * b.fore, 0) / (2 * S);
      let spread = 0;
      for (const b of sheet) { mid.addScaledVector(b.n, (b.a * way(b)) / (2 * S)); at.addScaledVector(b.at, b.a / (2 * S)); spread += b.a * (b.fore - f0) ** 2; }
      if (spread > 0.02 * S) {
        for (const b of sheet) tip.addScaledVector(b.n, (b.a * way(b) * (b.fore - f0)) / spread);
        mid.addScaledVector(tip, -f0); const back34 = -0.5 * tip.dot(main.ahead); tip.copy(main.ahead).multiplyScalar(back34);
      }
      const l = mid.length() || 1, lean = tip.divideScalar(l), hollow = lean.dot(main.ahead) > 0;
      mid.divideScalar(l);
      out.push(at.x, at.y, at.z, mid.x, mid.y, mid.z, S, hollow ? BLADE + 1 : BLADE, 5.7, lean.x, lean.y, lean.z);
      // the rounded edges of the strip are in it
      const edge = g.filter((b) => !b.sheet), small = edge.reduce((s, b) => s + b.a, 0) < 1.2 * S;
      for (const b of g) if (b.sheet || small) gone.add(b.row);
    }
  }
  const kept: number[] = [];
  for (let o = 0; o < rows.length; o += ROW) if (!gone.has(o)) kept.push(...rows.slice(o, o + ROW));
  kept.push(...out);
  return { n: kept.length / ROW, data: Float64Array.from(kept) };
}

/** How hard a sheet is pushed across its face, as a share of ½ρv² on its area: more the more it leans into the flow, then stalled. */
const sheetPush = (s: number, slope: number) => Math.min(slope * s, 0.95 + 0.25 * s);

/** What the flow does to a surface: force (0-2) and turning (3-5) about the body's centre, in its own frame. */
export type Load = Float64Array;

/**
 * Adds up the push of a flow on patches. `u` is the air's speed past the
 * centre and `w` the body's turning, both in the body's own frame; `rho(i)`
 * is the density (kg/mm³) at patch i, and `gust` what the air does there besides (three numbers each).
 */
export function flowLoad(s: Surface, u: V3, w: V3, rho: number | Float64Array, out: Load, gust: Float64Array | null = null): number {
  const D = s.data;
  let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0, top = 0;
  for (let i = 0, o = 0; i < s.n; i++, o += ROW) {
    const r = typeof rho === 'number' ? rho : rho[i];
    if (!r) continue;
    const x = D[o], y = D[o + 1], z = D[o + 2];
    let ux = u[0] - (w[1] * z - w[2] * y), uy = u[1] - (w[2] * x - w[0] * z), uz = u[2] - (w[0] * y - w[1] * x);
    if (gust) { ux += gust[3 * i]; uy += gust[3 * i + 1]; uz += gust[3 * i + 2]; }
    const V2 = ux * ux + uy * uy + uz * uz;
    if (V2 < 1e-6) continue;
    if (V2 > top) top = V2;
    const V = Math.sqrt(V2), kind = D[o + 7], q = 0.5 * r * V2 * D[o + 6];
    let nx = D[o + 3], ny = D[o + 4], nz = D[o + 5];
    if (kind >= BLADE) {
      // curved, it bites as the back of it faces: three quarters of the way from the edge that goes first
      const way = (ux * D[o + 9] + uy * D[o + 10] + uz * D[o + 11] < 0) === (kind > BLADE) ? 1 : -1;
      nx += way * D[o + 9]; ny += way * D[o + 10]; nz += way * D[o + 11];
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= l; ny /= l; nz /= l;
    }
    // how squarely the flow meets it: 1 head on, -1 from behind
    const lean = -(ux * nx + uy * ny + uz * nz) / V, a = Math.abs(lean);
    let c: number, spare = 0, rub = 0.006;
    if (kind >= BLADE) {
      const thin = 1 - Math.min(1, Math.max(0, (a - 0.22) / 0.25));
      c = (thin * Math.min(D[o + 8] * a, 1.25) + (1 - thin) * (0.95 + 0.25 * a)) * (lean < 0 ? -1 : 1);
      spare = 0.93 * thin; rub = 0.02;
    } else if (kind === SHEET) {
      c = 0.5 * sheetPush(a, D[o + 8]) * (lean < 0 ? -1 : 1);
      if (a < 0.5) {
        const fore = -(ux * D[o + 9] + uy * D[o + 10] + uz * D[o + 11]) / V, thin = 1 - Math.min(1, Math.max(0, (a - 0.2) / 0.3));
        // at a small angle most of it is near the leading edge, a quarter of the way back on average
        c *= 1 + 1.5 * fore * thin;
        // and the suction round its front takes away some of what would hold it back
        spare = 0.5 * thin;
      }
    } else if (kind === EDGE) c = lean > 0 ? 0.35 * a * a : 0;
    else c = lean > 0 ? 0.75 * a * a : -0.35 * Math.min(1, Math.max(0, (a - 0.15) / 0.45));
    // and a little drag along it
    const f = -c * q, k = (rub * q - spare * f * -lean) / V;
    const X = f * nx + k * ux, Y = f * ny + k * uy, Z = f * nz + k * uz;
    fx += X; fy += Y; fz += Z;
    tx += y * Z - z * Y; ty += z * X - x * Z; tz += x * Y - y * X;
  }
  out[0] = fx; out[1] = fy; out[2] = fz; out[3] = tx; out[4] = ty; out[5] = tz;
  return Math.sqrt(top);
}

// ---------------------------------------------------------------- propellers

/** A body whose blades push the air along the line it turns about. */
export interface Rotor {
  part: number;
  body: number;
  /** In the body's frame: a point on the axle, and which way it points. */
  hub: V3;
  axis: V3;
  radius: number;
  disc: number;
  /** How fast it draws the air along its axis now, mm/s. */
  wash: number;
  /** Standing still in air of 1 kg/mm³, turning at 1 rad/s forwards (+) and backwards: its push along the axis, and the turning it takes. */
  ahead: { push: number; drag: number };
  astern: { push: number; drag: number };
  /** What it pushes with now along its axis, kg·mm/s². */
  push: number;
}

/** Solves how fast a rotor draws the air: the air through its disc, sped up by twice this, carries off what it pushes with. */
export function washOf(push: number, disc: number, rho: number, through: number, past: number): number {
  if (!rho) return 0;
  let h = Math.abs(push) / (2 * rho * disc);
  // moving sideways it always meets fresh air
  if (past > 0) h = (-past * past + Math.sqrt(past ** 4 + 4 * h * h)) / 2;
  const way = push > 0 ? -1 : 1, along = through * way;
  // the wash goes the way the air comes through already (climbing), or against it (sinking, or a windmill)
  if (along >= 0) return way * (Math.sqrt((along * along) / 4 + h) - along / 2);
  const half = -along / 2;
  return way * (h < half * half ? half - Math.sqrt(half * half - h) : half + Math.sqrt(h - half * half));
}

function still(s: Surface, axis: V3, disc: number, omega: number): { push: number; drag: number } {
  const w: V3 = [axis[0] * omega, axis[1] * omega, axis[2] * omega], L = new Float64Array(6);
  const at = (wash: number) => { flowLoad(s, [axis[0] * wash, axis[1] * wash, axis[2] * wash], w, 1, L); return L[0] * axis[0] + L[1] * axis[1] + L[2] * axis[2]; };
  const first = at(0);
  let lo = 0, hi = Math.abs(omega) * s.reach;
  const way = first > 0 ? -1 : 1;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2, F = at(way * m) * -way; if (F > 2 * disc * m * m) lo = m; else hi = m; }
  const push = at(way * lo);
  return { push: push / omega ** 2, drag: -((L[3] * axis[0] + L[4] * axis[1] + L[5] * axis[2]) * Math.sign(omega)) / omega ** 2 };
}

// ---------------------------------------------------------------- floating

/** Cells round a hollow body, so it is known where its water would come in. */
class Hull {
  readonly n: [number, number, number];
  readonly cell: V3;
  readonly lo: V3;
  readonly solid: Uint8Array;
  /** A wall between a cell and the next one along x, y and z. */
  private wall: [Uint8Array, Uint8Array, Uint8Array];
  /** The height the water has to reach to get into each cell, along `up`, and how far it has filled. */
  readonly brim: Float32Array;
  readonly full: Float32Array;
  private up: V3 = [0, 0, 0];
  /** Cells that stay dry below the water outside: the hollow. */
  hollow: number[] = [];
  /** mm³ that a cell stands for. */
  readonly each: number;
  readonly step: number;

  constructor(tree: TriangleBVH, p0: Vector3, cells = 4200) {
    const size = [0, 1, 2].map((k) => Math.max(tree.max[k] - tree.min[k], 0.01));
    const c = Math.cbrt((size[0] * size[1] * size[2]) / cells);
    const n = size.map((s) => Math.max(4, Math.min(44, Math.round(s / c)))) as V3;
    this.cell = size.map((s, k) => s / n[k]) as V3;
    // one row of open water all round
    this.n = n.map((x) => x + 2) as V3;
    this.lo = [0, 1, 2].map((k) => tree.min[k] - this.cell[k] - [p0.x, p0.y, p0.z][k]) as V3;
    const [X, Y, Z] = this.n, N = X * Y * Z;
    this.solid = new Uint8Array(N);
    this.wall = [new Uint8Array(N), new Uint8Array(N), new Uint8Array(N)];
    this.brim = new Float32Array(N);
    this.full = new Float32Array(N);
    this.each = this.cell[0] * this.cell[1] * this.cell[2];
    this.step = Math.cbrt(this.each);
    // rays along every row of cells: off the middle by a hair, so none runs along an edge
    const from: V3 = [p0.x, p0.y, p0.z];
    for (let k = 0; k < 3; k++) {
      const a = (k + 1) % 3, b = (k + 2) % 3, d: Vec3 = [0, 0, 0];
      d[k] = 1;
      for (let i = 0; i < this.n[a]; i++) for (let j = 0; j < this.n[b]; j++) {
        const o: Vec3 = [0, 0, 0];
        o[k] = this.lo[k] + from[k];
        o[a] = this.lo[a] + from[a] + (i + 0.5037) * this.cell[a];
        o[b] = this.lo[b] + from[b] + (j + 0.4959) * this.cell[b];
        let depth = 0, at = 0;
        const id = (m: number) => { const q = [0, 0, 0]; q[k] = m; q[a] = i; q[b] = j; return this.index(q[0], q[1], q[2]); };
        const mid = (m: number) => (m + 0.5) * this.cell[k];
        for (const h of tree.passes(o, d)) {
          // cells whose middle is passed before it are inside or out as it was
          while (at < this.n[k] && mid(at) < h.t) { if (depth > 0 && k === 2) this.solid[id(at)] = 1; at++; }
          depth = Math.max(0, depth + (h.out ? -1 : 1));
          if (at > 0 && at < this.n[k]) this.wall[k][id(at - 1)] = 1;
        }
      }
    }
    this.fill([0, 0, 1]);
  }

  index(i: number, j: number, k: number) { return (i * this.n[1] + j) * this.n[2] + k; }

  /** Works out anew how high the water has to stand to get into each cell, with the body turned so `up` is up. True when anything changed. */
  fill(up: V3): boolean {
    if (up[0] * this.up[0] + up[1] * this.up[1] + up[2] * this.up[2] > 0.9997) return false;
    this.up = [...up];
    const [X, Y, Z] = this.n, brim = this.brim, solid = this.solid;
    const height = new Float32Array(brim.length), done = new Uint8Array(brim.length);
    for (let i = 0, c = 0; i < X; i++) for (let j = 0; j < Y; j++) for (let k = 0; k < Z; k++, c++) height[c] = up[0] * (this.lo[0] + (i + 0.5) * this.cell[0]) + up[1] * (this.lo[1] + (j + 0.5) * this.cell[1]) + up[2] * (this.lo[2] + (k + 0.5) * this.cell[2]);
    brim.fill(Infinity);
    // from the open water in, always over the lowest edge first
    const heap: number[] = [], less = (a: number, b: number) => brim[a] < brim[b];
    const push = (c: number) => { let i = heap.push(c) - 1; while (i) { const p = (i - 1) >> 1; if (!less(heap[i], heap[p])) break; [heap[i], heap[p]] = [heap[p], heap[i]]; i = p; } };
    const pop = () => {
      const first = heap[0], last = heap.pop()!;
      if (heap.length) { heap[0] = last; for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && less(heap[l], heap[m])) m = l; if (r < heap.length && less(heap[r], heap[m])) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } }
      return first;
    };
    for (let i = 0; i < X; i++) for (let j = 0; j < Y; j++) for (let k = 0; k < Z; k++) if (!i || !j || !k || i === X - 1 || j === Y - 1 || k === Z - 1) { const c = this.index(i, j, k); brim[c] = height[c]; push(c); }
    const di = Y * Z, dj = Z;
    while (heap.length) {
      const c = pop();
      if (done[c]) continue;
      done[c] = 1;
      const k = c % Z, j = Math.floor(c / Z) % Y, i = Math.floor(c / di);
      const go = (n: number, wall: number) => {
        if (wall || solid[n] || done[n]) return;
        const b = Math.max(height[n], brim[c]);
        if (b < brim[n]) { brim[n] = b; push(n); }
      };
      if (i > 0) go(c - di, this.wall[0][c - di]);
      if (i < X - 1) go(c + di, this.wall[0][c]);
      if (j > 0) go(c - dj, this.wall[1][c - dj]);
      if (j < Y - 1) go(c + dj, this.wall[1][c]);
      if (k > 0) go(c - 1, this.wall[2][c - 1]);
      if (k < Z - 1) go(c + 1, this.wall[2][c]);
    }
    this.hollow = [];
    for (let c = 0; c < brim.length; c++) if (!solid[c] && brim[c] > height[c] + 0.6 * this.step) this.hollow.push(c);
    return true;
  }

  middle(c: number, out: Vector3): Vector3 {
    const Z = this.n[2], Y = this.n[1], k = c % Z, j = Math.floor(c / Z) % Y, i = Math.floor(c / (Y * Z));
    return out.set(this.lo[0] + (i + 0.5) * this.cell[0], this.lo[1] + (j + 0.5) * this.cell[1], this.lo[2] + (k + 0.5) * this.cell[2]);
  }

  /** Whether a point (its own frame) is where the hull keeps the water out, with the water at `level` along up. */
  dry(x: number, y: number, z: number, level: number): boolean {
    const i = Math.floor((x - this.lo[0]) / this.cell[0]), j = Math.floor((y - this.lo[1]) / this.cell[1]), k = Math.floor((z - this.lo[2]) / this.cell[2]);
    if (i < 0 || j < 0 || k < 0 || i >= this.n[0] || j >= this.n[1] || k >= this.n[2]) return false;
    const c = this.index(i, j, k);
    return this.brim[c] > level && this.brim[c] < Infinity ? this.full[c] < 0.5 : this.brim[c] === Infinity && !this.solid[c];
  }
}

// ---------------------------------------------------------------- the whole of it

interface Run extends FluidPart {
  surface: Surface;
  rotor: Rotor | null;
  /** Points its solid is told as, for floating: place and mm³ each. */
  points: Float64Array;
  hull: Hull | null;
  volume: number;
  /** 1 where a hull keeps the water off: points, then patches. */
  dry: Uint8Array;
  /** Steps between two looks at it. */
  every: number;
  least: number;
  rho: Float64Array;
  /** How the air moves at each patch: the wash of a propeller in front of it. */
  gust: Float64Array;
  rb: FluidHandle;
}

const tmpQ = new Quaternion(), tmpV = new Vector3(), tmpU = new Vector3(), tmpW = new Vector3(), tmpM = new Matrix4();

export class Fluid {
  readonly runs: Run[] = [];
  readonly rotors: Rotor[] = [];
  /** Bodies of the propellers that turn with nothing to push on. */
  readonly idle: number[] = [];
  private hulls: Run[] = [];
  private count = 0;
  private load = new Float64Array(6);
  private readonly air: number;
  /** How far under the water each body is, 0 to 1, by model body. */
  readonly sunk: number[] = [];

  constructor(private env: Environment, parts: FluidPart[], private dt: number, private gravity: () => number) {
    this.air = env.air * M3MM;
    if (!this.air && !env.water) {
      for (const p of parts) if (p.spins && p.mass > 0) {
        const surface = surfaceOf(p, treeOf(p.meshes), [], true);
        if (surface.n && this.rotorOf({ ...p, surface } as Run, 0)) this.idle.push(p.body);
      }
      return;
    }
    const trees = parts.map((p) => treeOf(p.meshes));
    const area = parts.map((_, i) => trees[i].area.reduce((s, a) => s + a, 0));
    const whole = new Map<number, number>();
    parts.forEach((p, i) => whole.set(p.group, (whole.get(p.group) ?? 0) + area[i]));
    parts.forEach((p, i) => {
      if (!trees[i].count || !(p.mass > 0)) return;
      // the bolts of a machine feel nothing worth the working out, unless they may float off
      const small = area[i] < 0.004 * whole.get(p.group)! && !p.spins;
      if (small && !env.water) return;
      const box = trees[i], pad = 2;
      const near = parts.map((_, k) => k).filter((k) => k !== i && parts[k].group === p.group && area[k] > 0.004 * whole.get(p.group)! && [0, 1, 2].every((c) => trees[k].max[c] > box.min[c] - pad - span(box) && trees[k].min[c] < box.max[c] + pad + span(box))).map((k) => trees[k]);
      const surface: Surface = p.calm ? { n: 0, data: new Float64Array(0), area: 0, reach: 0 } : surfaceOf(p, trees[i], near, !!p.spins);
      const moments = principal(p.inertia).moments;
      const run: Run = {
        ...p, surface, rotor: null, points: new Float64Array(0), hull: null, volume: 0, dry: new Uint8Array(0), rho: new Float64Array(surface.n), gust: new Float64Array(3 * surface.n),
        every: 1, least: Math.max(1e-9, Math.min(...moments)),
      };
      if (p.spins && surface.n) run.rotor = this.rotorOf(run, this.runs.length);
      run.every = Math.max(1, Math.floor(1 / ((run.rotor ? 1500 : 240) * dt)));
      if (env.water) this.float(run, trees[i]);
      this.runs.push(run);
      if (run.rotor) this.rotors.push(run.rotor);
      if (run.hull) this.hulls.push(run);
    });
  }

  private rotorOf(p: Run, part: number): Rotor | null {
    const back = p.q0.clone().invert(), axis = new Vector3(...p.spins!.axis).applyQuaternion(back).normalize(), hub = new Vector3(...p.spins!.at).sub(p.p0).applyQuaternion(back);
    const a: V3 = [axis.x, axis.y, axis.z], D = p.surface.data;
    let radius = 0, blades = false;
    for (let i = 0; i < p.surface.n; i++) if (D[i * ROW + 7] >= BLADE) blades = true;
    if (!blades) return null;
    const line = new Vector3(...p.spins!.axis).normalize();
    for (const m of p.meshes) for (let i = 0; i < m.positions.length; i += 3) {
      const r = tmpV.set(m.positions[i] - p.spins!.at[0], m.positions[i + 1] - p.spins!.at[1], m.positions[i + 2] - p.spins!.at[2]);
      radius = Math.max(radius, r.addScaledVector(line, -r.dot(line)).length());
    }
    if (!(radius > 0)) return null;
    const disc = Math.PI * radius * radius;
    const ahead = still(p.surface, a, disc, 100), astern = still(p.surface, a, disc, -100);
    // a wheel or a gear turns the air a little, but does not push it along
    if (Math.max(Math.abs(ahead.push), Math.abs(astern.push)) < 0.0025 * disc * radius * radius) return null;
    return { part, body: p.body, hub: [hub.x, hub.y, hub.z], axis: a, radius, disc, wash: 0, ahead, astern, push: 0 };
  }

  /** Where a body's solid is, and whether it is hollow like a boat. */
  private float(run: Run, tree: TriangleBVH) {
    run.volume = Math.abs(run.meshes.reduce((s, m) => s + meshIntegrals(m.positions, m.indices, 1, [run.p0.x, run.p0.y, run.p0.z])[0], 0));
    const back = run.q0.clone().invert(), plain = run.q0.w > 0.999999;
    const pts: number[] = [];
    if (plain) {
      const hull = new Hull(tree, run.p0);
      const solid: number[] = [];
      for (let c = 0; c < hull.solid.length; c++) if (hull.solid[c]) solid.push(c);
      if (solid.length >= 60) {
        // neighbours together, down to a few hundred
        const m = Math.max(1, Math.round(Math.cbrt(solid.length / 350))), Z = hull.n[2], Y = hull.n[1], map = new Map<number, [number, number, number, number]>();
        for (const c of solid) {
          const k = Math.floor((c % Z) / m), j = Math.floor((Math.floor(c / Z) % Y) / m), i = Math.floor(Math.floor(c / (Y * Z)) / m), key = (i * 64 + j) * 64 + k;
          const at = hull.middle(c, tmpV), q = map.get(key) ?? [0, 0, 0, 0];
          q[0] += at.x; q[1] += at.y; q[2] += at.z; q[3]++;
          map.set(key, q);
        }
        for (const q of map.values()) pts.push(q[0] / q[3], q[1] / q[3], q[2] / q[3], (run.volume * q[3]) / solid.length);
      }
      if (hull.hollow.length * hull.each > 0.05 * run.volume) run.hull = hull;
    }
    if (!pts.length) {
      // too thin for that: its volume is shared out over its surface
      const bits = gather(run.meshes, 120), all = bits.reduce((s, b) => s + b.a, 0);
      for (const b of bits) { const at = tmpV.set(b.x, b.y, b.z).sub(run.p0).applyQuaternion(back); pts.push(at.x, at.y, at.z, (run.volume * b.a) / all); }
    }
    run.points = Float64Array.from(pts);
    run.dry = new Uint8Array(pts.length / 4 + run.surface.n);
  }

  /** The density of what is at a place, kg/mm³. */
  private at(z: number, level: number, soft: number): number {
    if (level === -Infinity) return this.air;
    const under = Math.max(0, Math.min(1, (level - z) / soft + 0.5));
    return this.air + under * (WATER * M3MM - this.air);
  }

  /** Pushes on everything for one step of the physics. */
  step(time: number) {
    const n = this.count++;
    if (this.hulls.length && n % Math.max(1, Math.round(1 / (30 * this.dt))) === 0) this.lookIn(time, Math.max(1, Math.round(1 / (30 * this.dt))) * this.dt);
    for (const r of this.runs) if (n % r.every === 0) this.push(r, time, r.every * this.dt);
  }

  /** Which points and patches a hull keeps dry now, and whether it takes in water. */
  private lookIn(time: number, dt: number) {
    const p = new Vector3(), q = new Quaternion();
    for (const r of this.runs) r.dry.fill(0);
    for (const h of this.hulls) {
      const hull = h.hull!, t = h.rb.translation(), o = h.rb.rotation();
      q.set(o.x, o.y, o.z, o.w).invert();
      const up = tmpU.set(0, 0, 1).applyQuaternion(q);
      hull.fill([up.x, up.y, up.z]);
      const level = waterAt(this.env, t.x, t.y, time) - t.z;
      const pace = dt / Math.max(0.4, 1.4 * Math.sqrt(h.surface.reach / 250));
      for (const c of hull.hollow) {
        const over = level - hull.brim[c];
        if (over > 0) hull.full[c] = Math.min(1, hull.full[c] + pace * Math.min(1, 0.2 + over / (0.05 * h.surface.reach + 1)));
      }
      const far = 2 * h.surface.reach;
      for (const r of this.runs) {
        const T = r.rb.translation(), Q = r.rb.rotation();
        if (Math.hypot(T.x - t.x, T.y - t.y, T.z - t.z) > far + r.surface.reach) continue;
        tmpM.makeRotationFromQuaternion(tmpQ.set(Q.x, Q.y, Q.z, Q.w));
        const look = (x: number, y: number, z: number) => {
          p.set(x, y, z).applyMatrix4(tmpM);
          p.set(p.x + T.x - t.x, p.y + T.y - t.y, p.z + T.z - t.z).applyQuaternion(q);
          return hull.dry(p.x, p.y, p.z, level);
        };
        const k = r.points.length / 4;
        // the hull's own walls are in the water whatever is in it
        if (r !== h) for (let i = 0; i < k; i++) if (look(r.points[4 * i], r.points[4 * i + 1], r.points[4 * i + 2])) r.dry[i] = 1;
        const D = r.surface.data, off = 0.7 * hull.step;
        for (let i = 0; i < r.surface.n; i++) { const e = i * ROW; if (look(D[e] + off * D[e + 3], D[e + 1] + off * D[e + 4], D[e + 2] + off * D[e + 5])) r.dry[k + i] = 1; }
      }
    }
  }

  /** What the propellers of its machine blow at each patch of a body, in the body's frame. False when it stands in none of it. */
  private wash(r: Run, t: { x: number; y: number; z: number }): boolean {
    let any = false;
    for (const rot of this.rotors) {
      const p = this.runs[rot.part];
      if (Math.abs(rot.wash) < 50 || p.group !== r.group) continue;
      const pt = p.rb.translation(), po = p.rb.rotation(), o = r.rb.rotation();
      const turn = tmpQ.set(po.x, po.y, po.z, po.w), way = rot.wash > 0 ? 1 : -1, R = rot.radius;
      const a = tmpU.set(rot.axis[0], rot.axis[1], rot.axis[2]).multiplyScalar(way).applyQuaternion(turn), h = tmpW.set(rot.hub[0], rot.hub[1], rot.hub[2]).applyQuaternion(turn);
      h.set(h.x + pt.x - t.x, h.y + pt.y - t.y, h.z + pt.z - t.z);
      // how far down the stream its middle is
      const far = -h.dot(a), reach = r.surface.reach;
      if (far < -reach || far > 8 * R + reach || Math.sqrt(Math.max(0, h.lengthSq() - far * far)) > R + reach) continue;
      const back = tmpQ.set(-o.x, -o.y, -o.z, o.w);
      a.applyQuaternion(back); h.applyQuaternion(back);
      if (!any) r.gust.fill(0);
      any = true;
      const D = r.surface.data;
      for (let i = 0, e = 0; i < r.surface.n; i++, e += ROW) {
        const x = D[e] - h.x, y = D[e + 1] - h.y, z = D[e + 2] - h.z, s = x * a.x + y * a.y + z * a.z;
        if (s < 0 || s > 8 * R) continue;
        // the stream gets faster and narrower at first, and frays further on
        const pull = s / Math.sqrt(s * s + R * R), rim = R * (1 - 0.25 * pull), off = Math.sqrt(Math.max(0, x * x + y * y + z * z - s * s));
        const v = Math.abs(rot.wash) * (1 + pull) * Math.min(1, Math.max(0, (rim - off) / (0.12 * R) + 0.5)) * Math.min(1, (8 * R - s) / (4 * R));
        r.gust[3 * i] += v * a.x; r.gust[3 * i + 1] += v * a.y; r.gust[3 * i + 2] += v * a.z;
      }
    }
    return any;
  }

  private push(r: Run, time: number, dt: number) {
    const v = r.rb.linvel(), w = r.rb.angvel(), wind = this.env.wind, water = !!this.env.water, s = r.surface;
    const fast = Math.hypot(v.x - wind[0], v.y - wind[1], v.z - wind[2]) + Math.hypot(w.x, w.y, w.z) * s.reach;
    let level = -Infinity;
    const t = r.rb.translation();
    if (water) { level = waterAt(this.env, t.x, t.y, time); if (t.z - s.reach > level + 1) level = -Infinity; }
    const blown = !r.rotor && this.wash(r, t);
    if (level === -Infinity) { this.sunk[r.body] = 0; if ((fast < 25 && !blown) || !this.air) return; }
    const o = r.rb.rotation(), q = tmpQ.set(o.x, o.y, o.z, o.w);
    // the third row of its rotation: how high a point of it is above its centre
    const ux = 2 * (q.x * q.z - q.w * q.y), uy = 2 * (q.y * q.z + q.w * q.x), uz = 1 - 2 * (q.x * q.x + q.y * q.y);
    const L = this.load;
    let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0;

    if (level > -Infinity) {
      // ---- the water it takes the place of
      const P = r.points, g = this.gravity(), k = P.length / 4;
      const soft = Math.max(1, Math.cbrt(r.volume / Math.max(1, k)));
      let vol = 0, mx = 0, my = 0, mz = 0, all = r.volume;
      const add = (x: number, y: number, z: number, size: number, blur: number) => {
        const under = (level - t.z - (ux * x + uy * y + uz * z)) / blur + 0.5;
        if (under <= 0) return;
        const V = size * Math.min(1, under);
        vol += V; mx += V * x; my += V * y; mz += V * z;
      };
      for (let i = 0; i < k; i++) if (!r.dry[i]) add(P[4 * i], P[4 * i + 1], P[4 * i + 2], P[4 * i + 3], soft);
      if (r.hull) {
        const h = r.hull, top = level - t.z;
        for (const c of h.hollow) all += h.each * (1 - h.full[c]);
        for (const c of h.hollow) if (h.brim[c] > top) { const m = h.middle(c, tmpV); add(m.x, m.y, m.z, h.each * (1 - h.full[c]), h.step); }
      }
      this.sunk[r.body] = Math.min(1, vol / Math.max(1e-9, all));
      if (vol > 0) {
        const m = WATER * M3MM * vol, up = m * g;
        fx += up * ux; fy += up * uy; fz += up * uz;
        const bx = mx / vol, by = my / vol, bz = mz / vol;
        tx += by * up * uz - bz * up * uy; ty += bz * up * ux - bx * up * uz; tz += bx * up * uy - by * up * ux;
        // the waves it makes going up and down and rocking take that out of it
        const calm = Math.min(0.3 * Math.sqrt(Math.max(g, 100) / Math.cbrt(vol)), 0.4 / dt), damp = Math.min(calm * m, (0.4 * r.mass) / dt) * v.z;
        fx -= damp * ux; fy -= damp * uy; fz -= damp * uz;
        const spin = tmpW.set(w.x, w.y, w.z).applyQuaternion(q.clone().invert());
        const J = r.inertia, turn = calm * Math.min(1, m / r.mass);
        tx -= turn * (J[0] * spin.x + J[1] * spin.y + J[2] * spin.z); ty -= turn * (J[3] * spin.x + J[4] * spin.y + J[5] * spin.z); tz -= turn * (J[6] * spin.x + J[7] * spin.y + J[8] * spin.z);
      }
    }

    if (s.n && (fast > 1 || blown)) {
      // ---- the flow past it
      const back = tmpQ.set(-o.x, -o.y, -o.z, o.w);
      const u = tmpU.set(wind[0] - v.x, wind[1] - v.y, wind[2] - v.z).applyQuaternion(back), spin = tmpW.set(w.x, w.y, w.z).applyQuaternion(back);
      let rho: number | Float64Array = this.air;
      if (level > -Infinity) {
        rho = r.rho;
        const D = s.data, k = r.points.length / 4;
        for (let i = 0; i < s.n; i++) { const e = i * ROW; r.rho[i] = r.dry[k + i] ? 0 : this.at(t.z + ux * D[e] + uy * D[e + 1] + uz * D[e + 2], level, Math.max(0.5, 0.6 * Math.sqrt(D[e + 6]))); }
        // in water there is no wind
        if (level > t.z) u.set(-v.x, -v.y, -v.z).applyQuaternion(back);
        if (blown) for (let i = 0; i < s.n; i++) if (r.rho[i] > 2 * this.air) r.gust[3 * i] = r.gust[3 * i + 1] = r.gust[3 * i + 2] = 0;
      }
      let met = fast;
      const U: V3 = [u.x, u.y, u.z], W: V3 = [spin.x, spin.y, spin.z];
      const rot = r.rotor;
      if (rot) {
        const a = rot.axis, dense = level > -Infinity ? this.at(t.z, level, rot.radius) : this.air;
        const through = U[0] * a[0] + U[1] * a[1] + U[2] * a[2], past = Math.sqrt(Math.max(0, U[0] ** 2 + U[1] ** 2 + U[2] ** 2 - through * through));
        U[0] += a[0] * rot.wash; U[1] += a[1] * rot.wash; U[2] += a[2] * rot.wash;
        flowLoad(s, U, W, rho, L);
        rot.push = L[0] * a[0] + L[1] * a[1] + L[2] * a[2];
        const want = washOf(rot.push, rot.disc, dense, through, past);
        // the air takes a moment to get going
        const lag = Math.min(0.05, Math.max(0.004, (0.5 * rot.radius) / (Math.abs(want) + Math.abs(through) + past + 1)));
        rot.wash += (want - rot.wash) * Math.min(0.5, dt / lag);
      } else met = Math.max(met, flowLoad(s, U, W, rho, L, blown ? r.gust : null));
      // no step may turn the flow round: light things in thick water would shake
      const speed = Math.max(met, 1), I = Math.max(r.least, 1e-9);
      const hard = Math.hypot(L[0], L[1], L[2]) * dt / r.mass, twist = Math.hypot(L[3], L[4], L[5]) * dt / I;
      const ease = Math.min(1, (0.5 * speed) / Math.max(hard, 1e-12), (0.5 * speed) / Math.max(s.reach, 1) / Math.max(twist, 1e-12));
      fx += L[0] * ease; fy += L[1] * ease; fz += L[2] * ease; tx += L[3] * ease; ty += L[4] * ease; tz += L[5] * ease;
    }
    if (!Number.isFinite(fx + fy + fz + tx + ty + tz)) return;
    q.set(o.x, o.y, o.z, o.w);
    const F = tmpU.set(fx * dt, fy * dt, fz * dt).applyQuaternion(q), T = tmpW.set(tx * dt, ty * dt, tz * dt).applyQuaternion(q);
    r.rb.applyImpulse({ x: F.x, y: F.y, z: F.z }, true);
    r.rb.applyTorqueImpulse({ x: T.x, y: T.y, z: T.z }, true);
  }
}

function span(t: TriangleBVH): number { return 0.5 * Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2]); }
