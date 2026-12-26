import type { CrossSection, Manifold, ManifoldToplevel, Mat4, Vec2 as MVec2 } from 'manifold-3d';
import Module from 'manifold-3d';
import { Matrix4 } from 'three';
import type { Doc, DocNode, EdgeCuts, LoftProfile, PartNode, ShapeParams, Vec2, Vec3 } from './types';
import { getNode, localMatrix, patternInstances, placeOf, worldMatrix } from './doc';
import { THREAD_DEPTH, coilPath, threadMesh } from './helix';
import { CHAINS } from './chain';
import { holeGeometry } from './holes';
import { cornerRadii, sheetOf } from './bends';
import { textStrokes } from './font';
import { applyEdgeMods } from './edges';
import { sculptSolid } from './sculpt';
import { elecSolid } from '../circuit/electronics';
import {
  alignOutline, centreLine, cleanOutline, cross3, dot3, extendPath, pathFrames, resampleOutline, sharpestTurn, smoothProfile, trimPath, unit3,
} from './curves';

let wasm: ManifoldToplevel | null = null;

/** Loads the Manifold WASM geometry kernel. Safe to call more than once. */
export async function initKernel(wasmUrl?: string): Promise<ManifoldToplevel> {
  if (wasm) return wasm;
  const mod = await Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined);
  mod.setup();
  mod.setMinCircularAngle(3);
  mod.setMinCircularEdgeLength(0.35);
  wasm = mod;
  return mod;
}

export function kernel(): ManifoldToplevel {
  if (!wasm) throw new Error('Geometry kernel is not loaded yet');
  return wasm;
}

/**
 * Column-major matrix for manifold. Entries within rounding error of 0 or ±1 are made
 * exact, so a 90° turn is exactly 90° and faces meant to be flush really are flush
 * (otherwise a cut can leave a sliver a few femtometres thick).
 */
export function toMat4(m: Matrix4): Mat4 {
  return Array.from(m.elements, (v, i) => {
    if (i >= 12) return v; // translation
    if (Math.abs(v) < 1e-12) return 0;
    if (Math.abs(Math.abs(v) - 1) < 1e-12) return Math.sign(v);
    return v;
  }) as unknown as Mat4;
}

/** Runs fn with a scratch list; everything pushed to it is deleted afterwards. */
function scratch<T>(fn: (keep: <U extends { delete(): void }>(o: U) => U) => T): T {
  const garbage: { delete(): void }[] = [];
  try {
    return fn((o) => { garbage.push(o); return o; });
  } finally {
    for (const g of garbage) g.delete();
  }
}

// ---------------------------------------------------------------------------
// Primitive construction (each in its local frame)
// ---------------------------------------------------------------------------

export function gearProfile(module: number, teeth: number, pressureAngleDeg: number): Vec2[] {
  const a = (pressureAngleDeg * Math.PI) / 180;
  const rp = (module * teeth) / 2;
  const rb = rp * Math.cos(a);
  const ra = rp + module;
  const rf = Math.max(rp - 1.25 * module, module * 0.5);
  const inv = (x: number) => Math.tan(x) - x;
  const half = Math.PI / (2 * teeth);
  const psi = (r: number) => {
    const ar = Math.acos(Math.min(1, rb / r));
    return Math.max(half + inv(a) - inv(ar), 0.002);
  };
  const rStart = Math.max(rb, rf);
  const N = 10;
  const radii: number[] = [];
  for (let i = 0; i <= N; i++) radii.push(rStart + ((ra - rStart) * i) / N);
  const polar = (r: number, t: number): Vec2 => [r * Math.cos(t), r * Math.sin(t)];
  const pts: Vec2[] = [];
  for (let k = 0; k < teeth; k++) {
    const c = (2 * Math.PI * k) / teeth;
    if (rf < rb) pts.push(polar(rf, c - psi(rb)));
    for (const r of radii) pts.push(polar(r, c - psi(r)));
    pts.push(polar(ra, c));
    for (let i = radii.length - 1; i >= 0; i--) pts.push(polar(radii[i], c + psi(radii[i])));
    if (rf < rb) pts.push(polar(rf, c + psi(rb)));
    pts.push(polar(rf, c + Math.PI / teeth));
  }
  return pts;
}

/** Rounds an outline's corners: outside corners first (shrink, then grow back round), then inside ones. */
function roundCorners(cs: CrossSection, r: number, keep: <U extends { delete(): void }>(o: U) => U): CrossSection {
  if (r <= 0) return cs;
  const opened = keep(keep(cs.offset(-r, 'Round')).offset(r, 'Round'));
  const closed = keep(keep(opened.offset(r, 'Round')).offset(-r, 'Round'));
  if (closed.area() <= 1e-9) throw new Error('The corner radius is too large for this outline.');
  return closed;
}

/** Extrudes an outline `h` tall, centred on z = 0, hollowed to `wall` (with the top open if asked). */
function extrudeHollow(cs: CrossSection, h: number, wall: number, openTop: boolean, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const outer = keep(cs.extrude(h, 0, 0, [1, 1], true));
  if (!(wall > 0)) return outer.translate(0, 0, 0);
  const inner2d = keep(cs.offset(-wall, 'Miter'));
  if (inner2d.area() <= 1e-9) throw new Error('The wall is too thick: nothing is left inside.');
  const ih = openTop ? h - wall + 1 : h - 2 * wall;
  const inner = keep(keep(inner2d.extrude(ih, 0, 0, [1, 1], true)).translate(0, 0, openTop ? (wall + 1) / 2 : 0));
  return outer.subtract(inner);
}

/**
 * An extrusion with the edges round its two flat faces rounded or bevelled:
 * layers of the outline (and its openings) drawn in a little more toward
 * each face, joined into one solid. Each corner moves in along its bisector;
 * near a sharp point, where moving in the full amount would turn an edge
 * over, it moves in less, so the rounding eases off there. Where the part is
 * too narrow for the size the whole rounding is made smaller until no layer
 * crosses itself.
 */
export function edgedExtrude(cs: CrossSection, h: number, kind: 'round' | 'bevel', size: number): Manifold {
  const { CrossSection: CS } = kernel();
  const rings = (cs.toPolygons() as unknown as Vec2[][]).filter((q) => q.length >= 3);
  // anticlockwise outlines and clockwise openings: a ring's left is always into the material
  const miters = rings.map((ring) => ring.map((q, i) => {
    const a = ring[(i - 1 + ring.length) % ring.length], b = ring[(i + 1) % ring.length];
    const n1 = leftNormal(a, q), n2 = leftNormal(q, b);
    const k = 1 + n1[0] * n2[0] + n1[1] * n2[1];
    let m: Vec2 = k > 1e-6 ? [(n1[0] + n2[0]) / k, (n1[1] + n2[1]) / k] : [n1[0], n1[1]];
    // no further than four times the inset at a needle-sharp point
    const len = Math.hypot(m[0], m[1]);
    if (len > 4) m = [(m[0] * 4) / len, (m[1] * 4) / len];
    return m;
  }));
  // how far each corner may move in before an edge beside it turns over (shared by the edge's two ends)
  const limits = rings.map((ring, r) => ring.map((q, i) => {
    let lim = Infinity;
    for (const [a, b, me, sign] of [[ring[(i - 1 + ring.length) % ring.length], q, miters[r][i], 1], [q, ring[(i + 1) % ring.length], miters[r][i], -1]] as Array<[Vec2, Vec2, Vec2, number]>) {
      const e: Vec2 = [b[0] - a[0], b[1] - a[1]];
      // the end at b shortens the edge when its move points back along it, the end at a when it points forward
      const s = sign > 0 ? -(me[0] * e[0] + me[1] * e[1]) : me[0] * e[0] + me[1] * e[1];
      if (s > 1e-9) lim = Math.min(lim, (0.45 * (e[0] * e[0] + e[1] * e[1])) / s);
    }
    return lim;
  }));
  const steps = kind === 'bevel' ? 1 : Math.max(3, Math.min(8, Math.ceil(size / 0.5)));
  const inset = (d: number): Vec2[][] => rings.map((ring, r) => ring.map((q, i) => {
    const t = Math.min(d, limits[r][i]);
    return [q[0] + miters[r][i][0] * t, q[1] + miters[r][i][1] * t] as Vec2;
  }));
  const shoelace = (q: Vec2[]) => { let s = 0; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
  // the deepest layer must not cross itself: the area it encloses then matches its outline's
  const crosses = (layer: Vec2[][]) => {
    const want = layer.reduce((s, q) => s + shoelace(q), 0);
    const c = new CS(layer as MVec2[][], 'Positive');
    const got = c.area();
    c.delete();
    return want <= 0 || Math.abs(got - want) > 0.005 * Math.abs(want) + 1e-6;
  };
  let s = Math.min(size, 0.49 * h);
  for (let tries = 0; tries < 8 && crosses(inset(s)); tries++) s *= 0.7;
  if (crosses(inset(s))) return cs.extrude(h, 0, 0, [1, 1], true);
  // from the front face (z = -h/2) in to full size, then out again to the back face
  const prof: Array<[number, number]> = [];
  for (let k = 0; k <= steps; k++) {
    const a = (Math.PI / 2) * (k / steps);
    prof.push(kind === 'bevel' ? [s * (1 - k / steps), s * (k / steps)] : [s * (1 - Math.sin(a)), s * (1 - Math.cos(a))]);
  }
  const stations: Vec3[][][] = [];
  const at = (d: number, z: number) => stations.push(inset(d).map((ring) => ring.map(([x, y]) => [x, y, z] as Vec3)));
  for (const [d, t] of prof) at(d, -h / 2 + t);
  for (const [d, t] of [...prof].reverse()) {
    const z = h / 2 - t;
    if (z - stations[stations.length - 1][0][0][2] > 1e-6) at(d, z);
  }
  const ends = (st: Vec3[][]) => ({ outline: st.map((ring) => ring.map(([x, y]) => [x, y] as Vec2)) });
  return ringsToSolid(stations, [ends(stations[0]), ends(stations[stations.length - 1])]);
}

/**
 * An extrusion whose outline's edges are bevelled or rounded on their way
 * into the two flat faces by how they face: those facing up (+y) by edge_cuts
 * .up, down by .down, and so on, edges in between by a share of each (by the
 * square of how much they face that way, so a uniform cut is the same all
 * round). Each cut comes in `size` from the edge on the face and runs `depth`
 * (default `size`, a 45° bevel) along the extrusion; openings stay straight.
 * This is a bar's section with its corners cut (an octagonal tube is a box
 * with its four long edges bevelled) carried along its outline. Built as
 * layers of the outline joined into one solid; cuts too big for the part are
 * made smaller until no layer crosses itself.
 */
export function cutEdgesExtrude(cs: CrossSection, h: number, cuts: EdgeCuts): Manifold {
  const { CrossSection: CS } = kernel();
  const rings = (cs.toPolygons() as unknown as Vec2[][]).filter((q) => q.length >= 3);
  const shoelace = (q: Vec2[]) => { let s = 0; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
  const outer = rings.map((q) => shoelace(q) > 0);
  const xs = rings.flat().map((q) => q[0]), ys = rings.flat().map((q) => q[1]);
  const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
  const DIRS = { up: [0, 1], down: [0, -1], left: [-1, 0], right: [1, 0] } as const;
  type Dir = keyof typeof DIRS;
  const dirs = (Object.keys(DIRS) as Dir[]).filter((d) => (cuts[d]?.size ?? 0) > 0);
  if (!dirs.length) return cs.extrude(h, 0, 0, [1, 1], true);
  // no cut more than half the part across it, nor half the extrusion deep
  const size0: Record<string, number> = {}, deep: Record<string, number> = {};
  for (const d of dirs) {
    const c = cuts[d]!;
    size0[d] = Math.min(c.size, 0.49 * (d === 'up' || d === 'down' ? spanY : spanX));
    deep[d] = Math.min(c.depth ?? c.size, 0.49 * h);
  }
  // how each corner of an outline moves for each direction's whole cut: where its two edges' moved lines meet
  const moves = rings.map((ring, r) => ring.map((q, i) => {
    const out: Record<string, Vec2> = {};
    if (!outer[r]) return out;
    const a = ring[(i - 1 + ring.length) % ring.length], b = ring[(i + 1) % ring.length];
    const n1 = leftNormal(a, q), n2 = leftNormal(q, b);
    for (const d of dirs) {
      const [dx, dy] = DIRS[d];
      // the outward normal is the opposite of the inward one
      const w1 = Math.max(0, -(n1[0] * dx + n1[1] * dy)) ** 2, w2 = Math.max(0, -(n2[0] * dx + n2[1] * dy)) ** 2;
      const d1 = w1, d2 = w2;
      if (!d1 && !d2) continue;
      const det = n1[0] * n2[1] - n1[1] * n2[0];
      let m: Vec2 = Math.abs(det) < 0.05
        ? [(n1[0] + n2[0]) * (d1 + d2) / 4, (n1[1] + n2[1]) * (d1 + d2) / 4]
        : [(d1 * n2[1] - d2 * n1[1]) / det, (n1[0] * d2 - n2[0] * d1) / det];
      const len = Math.hypot(m[0], m[1]), most = 4 * Math.max(d1, d2);
      if (len > most) m = [(m[0] * most) / len, (m[1] * most) / len];
      out[d] = m;
    }
    return out;
  }));
  const layer = (frac: Record<string, number>, scale: number): Vec2[][] => rings.map((ring, r) => ring.map((q, i) => {
    let x = q[0], y = q[1];
    for (const d of dirs) {
      const m = moves[r][i][d];
      if (!m || !frac[d]) continue;
      x += m[0] * frac[d] * size0[d] * scale; y += m[1] * frac[d] * size0[d] * scale;
    }
    return [x, y] as Vec2;
  }));
  // the deepest layer must not cross itself, nor turn any edge over
  const full = Object.fromEntries(dirs.map((d) => [d, 1]));
  const bad = (scale: number) => {
    const L = layer(full, scale);
    for (let r = 0; r < rings.length; r++) for (let i = 0; i < rings[r].length; i++) {
      const a = rings[r][i], b = rings[r][(i + 1) % rings[r].length], a2 = L[r][i], b2 = L[r][(i + 1) % rings[r].length];
      if ((b2[0] - a2[0]) * (b[0] - a[0]) + (b2[1] - a2[1]) * (b[1] - a[1]) < 0.1 * ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)) return true;
    }
    const want = L.reduce((sum, q) => sum + shoelace(q), 0);
    const c = new CS(L as MVec2[][], 'Positive');
    const got = c.area();
    c.delete();
    return want <= 0 || Math.abs(got - want) > 0.005 * Math.abs(want) + 1e-6;
  };
  let scale = 1;
  for (let tries = 0; tries < 10 && bad(scale); tries++) scale *= 0.7;
  if (bad(scale)) return cs.extrude(h, 0, 0, [1, 1], true);
  // stations in from a face: where each cut's bevel ends, or along each round's curve
  const ts = new Set<number>([0]);
  for (const d of dirs) {
    const steps = cuts[d]!.kind === 'round' ? Math.max(3, Math.min(8, Math.ceil(size0[d] / 0.5))) : 1;
    for (let k = 1; k <= steps; k++) ts.add(deep[d] * (cuts[d]!.kind === 'round' ? 1 - Math.cos((Math.PI / 2) * (k / steps)) : k / steps));
  }
  const fracAt = (t: number) => Object.fromEntries(dirs.map((d) => {
    const u = Math.min(1, t / deep[d]);
    return [d, cuts[d]!.kind === 'round' ? 1 - Math.sqrt(Math.max(0, 1 - (1 - u) ** 2)) : 1 - u];
  }));
  const tList = [...ts].sort((a, b) => a - b);
  const stations: Vec3[][][] = [];
  const at = (t: number, z: number) => stations.push(layer(fracAt(t), scale).map((ring) => ring.map(([x, y]) => [x, y, z] as Vec3)));
  for (const t of tList) at(t, -h / 2 + t);
  for (const t of [...tList].reverse()) if (h / 2 - t - (-h / 2 + tList[tList.length - 1]) > 1e-6) at(t, h / 2 - t);
  const ends = (st: Vec3[][]) => ({ outline: st.map((ring) => ring.map(([x, y]) => [x, y] as Vec2)) });
  return ringsToSolid(stations, [ends(stations[0]), ends(stations[stations.length - 1])]);
}

/** Unit normal to the left of the edge a → b. */
function leftNormal(a: Vec2, b: Vec2): Vec2 {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
  return [-dy / l, dx / l];
}

/** A box's outer shape: square edges, rounded upright corners, every edge rounded, or every edge bevelled. */
function boxSolid(w: number, d: number, h: number, cr: number, er: number, ch: number, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const { Manifold: M, CrossSection: CS } = kernel();
  if (er > 0) {
    const pts: [number, number, number][] = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      pts.push([sx * (w / 2 - er), sy * (d / 2 - er), sz * (h / 2 - er)]);
    }
    const spheres = pts.map((c) => keep(keep(M.sphere(er)).translate(c)));
    return M.hull(spheres);
  }
  if (ch > 0) {
    const pts: [number, number, number][] = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      pts.push([sx * (w / 2 - ch), sy * d / 2, sz * h / 2], [sx * w / 2, sy * (d / 2 - ch), sz * h / 2], [sx * w / 2, sy * d / 2, sz * (h / 2 - ch)]);
    }
    return M.hull(pts);
  }
  if (cr > 0) {
    const sq = keep(CS.square([w - 2 * cr, d - 2 * cr], true));
    return keep(sq.offset(cr, 'Round')).extrude(h, 0, 0, [1, 1], true);
  }
  return M.cube([w, d, h], true);
}

/** A cylinder about Z, centred, with its two end edges rounded (r) or bevelled (c). */
function cylinderSolid(d: number, h: number, r: number, c: number, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const { Manifold: M, CrossSection: CS } = kernel();
  const R = d / 2;
  if (!(r > 0) && !(c > 0)) return M.cylinder(h, R, R, undefined, true);
  const prof: MVec2[] = [[0, -h / 2]];
  if (r > 0) {
    const n = Math.max(6, Math.ceil(r * 2));
    for (let i = 0; i <= n; i++) { const a = -Math.PI / 2 + (Math.PI / 2) * (i / n); prof.push([R - r + r * Math.cos(a), -h / 2 + r + r * Math.sin(a)]); }
    for (let i = 0; i <= n; i++) { const a = (Math.PI / 2) * (i / n); prof.push([R - r + r * Math.cos(a), h / 2 - r + r * Math.sin(a)]); }
  } else {
    prof.push([R - c, -h / 2], [R, -h / 2 + c], [R, h / 2 - c], [R - c, h / 2]);
  }
  prof.push([0, h / 2]);
  return keep(new CS([prof])).revolve();
}

/** Lays an outline drawn in (y, z) along X, centred: for wedges and structural sections. */
function alongX(cs: CrossSection, length: number, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const m = keep(cs.extrude(length, 0, 0, [1, 1], true));
  // outline x → world Y, outline y → world Z, extrusion → world X
  return m.transform([0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1] as unknown as Mat4);
}

/** The cross-section of a structural section, in (y, z), centred on its bounding box. */
export function sectionOutline(kind: string, w: number, h: number, t: number): MVec2[][] {
  const rect = (y0: number, z0: number, y1: number, z1: number): MVec2[] => [[y0, z0], [y1, z0], [y1, z1], [y0, z1]];
  const W = w / 2, H = h / 2;
  switch (kind) {
    case 'angle': return [rect(-W, -H, W, -H + t), rect(-W, -H, -W + t, H)];
    case 'channel': return [rect(-W, -H, W, -H + t), rect(-W, -H, -W + t, H), rect(W - t, -H, W, H)];
    case 'tee': return [rect(-W, H - t, W, H), rect(-t / 2, -H, t / 2, H)];
    case 'ibeam': return [rect(-W, H - t, W, H), rect(-W, -H, W, -H + t), rect(-t / 2, -H, t / 2, H)];
    default: return [rect(-W, -H, W, H)];
  }
}

/** An outline and its openings (the outside first) grown by some mm, or shrunk by a negative amount. */
export function offsetOutline(rings: Vec2[][], by: number): Vec2[][] {
  const { CrossSection: CS } = kernel();
  return scratch((keep) => {
    const out = keep(keep(new CS(rings as MVec2[][], 'EvenOdd')).offset(by, 'Round')).toPolygons().map((p) => p.map((q) => [q[0], q[1]] as Vec2));
    if (!out.length) throw new Error('grow makes the outline vanish');
    const area = (p: Vec2[]) => Math.abs(p.reduce((n, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return n + x * b - a * y; }, 0));
    return out.sort((a, b) => area(b) - area(a));
  });
}

export function buildPart(node: PartNode): Manifold {
  const { Manifold: M, CrossSection: CS } = kernel();
  const p = node.params;
  return scratch((keep) => {
    const wall = p.wall ?? 0, openTop = !!p.open_top;
    switch (node.shape) {
      case 'box': {
        const w = p.width!, d = p.depth!, h = p.height!;
        const er = p.edge_radius ?? 0;
        const cr = p.corner_radius ?? 0;
        const ch = p.chamfer ?? 0;
        const outer = keep(boxSolid(w, d, h, cr, er, ch, keep));
        if (!(wall > 0)) return outer.translate(0, 0, 0);
        const ih = openTop ? h - wall + 1 : h - 2 * wall;
        const inner = keep(keep(boxSolid(w - 2 * wall, d - 2 * wall, ih, Math.max(0, cr - wall), Math.max(0, Math.min(er - wall, (Math.min(w, d, ih) - 2 * wall) / 2 - 0.01)), 0, keep))
          .translate(0, 0, openTop ? (wall + 1) / 2 : 0));
        return outer.subtract(inner);
      }
      case 'wedge': {
        const W = p.width!, D = p.depth!, H = p.height!;
        // a ramp: flat on the bottom, upright at the back (+Y), sloping down to the front edge
        return alongX(keep(new CS([[[-D / 2, -H / 2], [D / 2, -H / 2], [D / 2, H / 2]]])), W, keep);
      }
      case 'pyramid': {
        const W = p.width! / 2, D = p.depth! / 2, H = p.height! / 2;
        return M.hull([[-W, -D, -H], [W, -D, -H], [W, D, -H], [-W, D, -H], [0, 0, H]]);
      }
      case 'polygon': {
        const cs = roundCorners(keep(CS.circle(p.diameter! / 2, p.sides!)), p.corner_radius ?? 0, keep);
        return extrudeHollow(cs, p.height!, wall, openTop, keep);
      }
      case 'star': {
        const n = p.sides!, R = p.outer_diameter! / 2, r = p.inner_diameter! / 2;
        const pts: MVec2[] = [];
        for (let i = 0; i < 2 * n; i++) {
          const a = Math.PI / 2 + (Math.PI * i) / n;
          const k = i % 2 ? r : R;
          pts.push([k * Math.cos(a), k * Math.sin(a)]);
        }
        return keep(new CS([pts])).extrude(p.height!, 0, 0, [1, 1], true);
      }
      case 'text': {
        const { strokes, width } = textStrokes(p.text!, p.letter_height!);
        const pieces: CrossSection[] = [];
        for (const line of strokes) {
          for (let i = 0; i < line.length - 1 || i === 0; i++) {
            const a = keep(keep(CS.circle(width / 2, 16)).translate(line[i] as MVec2));
            const b = keep(keep(CS.circle(width / 2, 16)).translate((line[i + 1] ?? line[i]) as MVec2));
            pieces.push(keep(CS.hull([a, b])));
            if (line.length < 2) break;
          }
        }
        if (!pieces.length) throw new Error('The text has no letters to draw.');
        return keep(CS.union(pieces)).extrude(p.height!, 0, 0, [1, 1], true);
      }
      case 'section': {
        const t = p.thickness!;
        const outline = sectionOutline(p.section!, p.width!, p.height!, t);
        let cs = keep(CS.union(outline.map((o) => keep(new CS([o])))));
        if (p.section === 'box') {
          const inner = keep(new CS([sectionOutline('box', p.width! - 2 * t, p.height! - 2 * t, 0)[0]]));
          cs = keep(cs.subtract(inner));
        }
        cs = roundCorners(cs, p.corner_radius ?? 0, keep);
        return alongX(cs, p.length!, keep);
      }
      case 'cylinder': {
        const d = p.diameter!, h = p.height!;
        const outer = keep(cylinderSolid(d, h, p.edge_radius ?? 0, p.chamfer ?? 0, keep));
        if (!(wall > 0)) return outer.translate(0, 0, 0);
        const ih = openTop ? h - wall + 1 : h - 2 * wall;
        const inner = keep(keep(M.cylinder(ih, d / 2 - wall, d / 2 - wall, undefined, true)).translate(0, 0, openTop ? (wall + 1) / 2 : 0));
        return outer.subtract(inner);
      }
      case 'tube': {
        const ring = keep(keep(CS.circle(p.outer_diameter! / 2)).subtract(keep(CS.circle(p.inner_diameter! / 2))));
        return ring.extrude(p.height!, 0, 0, [1, 1], true);
      }
      case 'cone': {
        const rb = p.bottom_diameter! / 2, rt = p.top_diameter! / 2;
        if (rb > 0) return M.cylinder(p.height!, rb, rt, undefined, true);
        return keep(M.cylinder(p.height!, rt, 0, undefined, true)).rotate([180, 0, 0]);
      }
      case 'sphere':
        return M.sphere(p.diameter! / 2);
      case 'torus': {
        const c = keep(keep(CS.circle(p.minor_diameter! / 2)).translate([p.major_diameter! / 2, 0]));
        return c.revolve();
      }
      case 'slot': {
        const r = p.width! / 2;
        const off = (p.length! - p.width!) / 2;
        const a = keep(keep(CS.circle(r)).translate([-off, 0]));
        const b = keep(keep(CS.circle(r)).translate([off, 0]));
        return keep(CS.hull([a, b])).extrude(p.height!, 0, 0, [1, 1], true);
      }
      case 'hole': {
        const g = holeGeometry(p.size, p.fit, p.head, p.diameter);
        const r = g.diameter / 2, R = g.headDiameter / 2, d = p.depth!;
        if (g.head === 'none') return M.cylinder(d, r, r, undefined, true);
        const top = d / 2, bot = -d / 2, step = top - g.headDepth;
        const profile: MVec2[] = g.head === 'counterbore'
          ? [[0, bot], [r, bot], [r, step], [R, step], [R, top], [0, top]]
          : [[0, bot], [r, bot], [r, step], [R, top], [0, top]];
        return keep(new CS([profile])).revolve();
      }
      case 'gear': {
        const prof = gearProfile(p.module!, p.teeth!, p.pressure_angle ?? 20) as MVec2[];
        let cs: CrossSection = keep(new CS([prof]));
        if ((p.bore_diameter ?? 0) > 0) cs = keep(cs.subtract(keep(CS.circle(p.bore_diameter! / 2))));
        return cs.extrude(p.thickness!, 0, 0, [1, 1], true);
      }
      case 'extrude': {
        const contours = [p.points!, ...(p.holes ?? [])] as MVec2[][];
        let cs = keep(new CS(contours, 'EvenOdd'));
        if (cs.area() <= 1e-9) throw new Error('The profile has no area. Check that points trace a closed outline without crossing itself.');
        cs = roundCorners(cs, p.corner_radius ?? 0, keep);
        const er = p.edge_radius ?? 0, ch = p.chamfer ?? 0;
        if (p.edge_cuts && !(wall > 0)) return cutEdgesExtrude(cs, p.height!, p.edge_cuts);
        if ((er > 0 || ch > 0) && !(wall > 0)) return edgedExtrude(cs, p.height!, er > 0 ? 'round' : 'bevel', er > 0 ? er : ch);
        return extrudeHollow(cs, p.height!, wall, openTop, keep);
      }
      case 'revolve': {
        const pts = p.smooth ? smoothProfile(p.points!) : p.points!;
        const cs = keep(new CS([pts as MVec2[]], 'EvenOdd'));
        if (cs.area() <= 1e-9) throw new Error('The profile has no area. Use [radius, z] points that trace a closed outline.');
        // flat sides (a hexagonal or octagonal bar), turned about the axis as asked
        if (p.sides && p.sides >= 3) {
          if (!p.sides_turn) return cs.revolve(p.sides, p.angle ?? 360);
          return keep(cs.revolve(p.sides, p.angle ?? 360)).rotate([0, 0, p.sides_turn]);
        }
        return cs.revolve(undefined, p.angle ?? 360);
      }
      case 'sweep':
        return sweepSolid(p.path!, p.diameter! / 2);
      case 'pipe':
        return pipeSolid(p);
      case 'profile_sweep':
        return profileSweepSolid(p);
      case 'sheet': {
        const s = sheetOf(p);
        if (s.problem) throw new Error(s.problem);
        return keep(new CS([s.outline as MVec2[]], 'NonZero')).extrude(p.width!, 0, 0, [1, 1], true);
      }
      case 'loft':
        return loftSolid(p, keep);
      case 'sculpt':
        return sculptSolid(kernel(), p.items!, p.blend ?? 0, p.detail ?? 0);
      case 'electronics':
        return elecSolid(kernel(), p);
      case 'thread': {
        // wound longer than it is, then turned down to its length, its far end tapered so it finds the hole
        const d = p.diameter!, L = p.length!, taper = Math.min(THREAD_DEPTH * p.pitch! * 1.15, d / 4, L / 3);
        const w = threadMesh(d, p.pitch!, -L / 2, L / 2, (o) => kernel().triangulate([o as MVec2[]]) as [number, number, number][]);
        const wound = keep(new M(new (kernel().Mesh)({ numProp: 3, vertProperties: w.verts, triVerts: w.tris })));
        if (wound.status() !== 'NoError') throw new Error(`The thread could not be made (${wound.status()})`);
        const bar = keep(keep(new CS([[[0, -L / 2], [d / 2 - taper, -L / 2], [d, -L / 2 + taper + d / 2], [d, L / 2], [0, L / 2]] as MVec2[]])).revolve(24));
        return wound.intersect(bar);
      }
      case 'spring': {
        const c = { outer: p.outer_diameter!, wire: p.wire_diameter!, length: p.length!, turns: p.turns! };
        const wound = keep(sweepSolid(coilPath(c), c.wire / 2, 18));
        // both ends ground flat, so it stands on them
        return keep(wound.trimByPlane([0, 0, 1], -c.length / 2)).trimByPlane([0, 0, -1], -c.length / 2);
      }
      case 'belt': {
        if (p.chain && p.rollers) return chainSolid(p.chain, p.rollers, keep);
        // a band round the pulleys: its inside is the hull of their circles, its outside that grown by the thickness
        const inner = keep(CS.hull(p.pulleys!.map(([x, y, r]) => keep(keep(CS.circle(r, Math.max(48, Math.ceil(r * 3)))).translate([x, y])))));
        const band = keep(keep(inner.offset(p.thickness!, 'Round')).subtract(inner));
        return band.extrude(p.width!, 0, 0, [1, 1], true);
      }
    }
  });
}

/** A roller chain: inner and outer links by turns, with a pin through a roller at every joint. */
function chainSolid(size: string, rollers: Vec2[], keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const { CrossSection: CS, Manifold: M } = kernel();
  const c = CHAINS[size], n = rollers.length, W = c.inner / 2, g = c.gauge;
  const disc = (d: number, sides: number) => rollers.map(([x, y]) => circleOutline(d / 2, sides).map(([u, v]) => [x + u, y + v] as MVec2));
  // a link's plate: round its two pins, a little narrower between them
  const plates = (first: number, h: number) => Array.from({ length: n / 2 }, (_, k) => {
    const [ax, ay] = rollers[first + 2 * k], [bx, by] = rollers[(first + 2 * k + 1) % n], d = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / d, uy = (by - ay) / d, r = h / 2;
    const at = (cx: number, cy: number, a: number): MVec2 => [cx + r * (ux * Math.cos(a) - uy * Math.sin(a)), cy + r * (uy * Math.cos(a) + ux * Math.sin(a))];
    const wrap = (cx: number, cy: number, from: number) => Array.from({ length: 9 }, (_, i) => at(cx, cy, from + (Math.PI * i) / 8));
    const waist = (s: number): MVec2 => [(ax + bx) / 2 - uy * s * r * 0.72, (ay + by) / 2 + ux * s * r * 0.72];
    return [...wrap(bx, by, -Math.PI / 2), waist(1), ...wrap(ax, ay, Math.PI / 2), waist(-1)];
  });
  const layer = (loops: MVec2[][], from: number, to: number) => keep(keep(keep(new CS(loops, 'NonZero')).extrude(to - from)).translate(0, 0, from));
  // plates a hair smaller than the pitch, so neighbours of one layer stay clear of each other round a sprocket
  const h = Math.min(c.plate, c.pitch * 0.95), inner = plates(0, h), outer = plates(1, h * 0.94), gap = 0.1;
  const o = W + g + gap;
  return M.union([
    layer(disc(c.roller, 14), -W - 0.02, W + 0.02), layer(disc(c.pin, 10), -(o + g + 0.7), o + g + 0.7),
    layer(inner, W, W + g), layer(inner, -W - g, -W), layer(outer, o, o + g), layer(outer, -o - g, -o),
  ]);
}

// ---------------------------------------------------------------------------
// Pipes, sweeps and lofts: rings of points joined into a solid
// ---------------------------------------------------------------------------

const fmt1 = (v: number) => String(Math.round(v * 10) / 10);

/** A circle as `n` points, anticlockwise. */
function circleOutline(r: number, n: number): Vec2[] {
  return Array.from({ length: n }, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)] as Vec2);
}

/** Segments round a circle of radius r, a multiple of 4. */
function circleSides(r: number): number {
  return Math.max(20, Math.min(64, Math.ceil((2 * Math.PI * r) / 1.2 / 4) * 4));
}

/** How a solid made of rings is closed at one end: a flat face, or a point (a dome's tip). */
type RingCap = { outline: Vec2[][] } | { apex: Vec3 };

/**
 * A profile's contours placed square to a path at each of its points: x to the right
 * looking along the path, y up (see pathFrames). Where the path turns, each ring
 * sits on the plane halfway between the runs, stretched across the bend so the
 * section keeps its size. Unless `mitre`, a turn tighter than the profile reaches
 * into it is refused, as the inside would fold over.
 */
function sweepRings(P: Vec3[], contours: Vec2[][], mitre: boolean, what: string) {
  const n = P.length;
  if (n < 2) throw new Error(`The ${what}'s route needs at least two different points.`);
  if (mitre && sharpestTurn(P) > 120) throw new Error(`A corner of the ${what}'s route turns back too sharply to mitre (over 120°). Use smooth corners or bends, or move the point.`);
  const { T, U } = pathFrames(P);
  const stations: Vec3[][][] = [];
  for (let i = 0; i < n; i++) {
    const W = cross3(T[i], U[i]);
    let stretch = 1;
    let bend: Vec3 | null = null;
    if (i > 0 && i < n - 1) {
      const a = unit3([P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]]);
      const b = unit3([P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1], P[i + 1][2] - P[i][2]]);
      const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const dl = Math.hypot(d[0], d[1], d[2]);
      if (dl > 1e-9) {
        bend = [d[0] / dl, d[1] / dl, d[2] / dl];
        stretch = 1 / Math.max(0.5, dot3(a, T[i]));
      }
    }
    const offset = (x: number, y: number): Vec3 => {
      const o: Vec3 = [W[0] * x + U[i][0] * y, W[1] * x + U[i][1] * y, W[2] * x + U[i][2] * y];
      if (!bend || stretch === 1) return o;
      const along = dot3(o, bend) * (stretch - 1);
      return [o[0] + bend[0] * along, o[1] + bend[1] * along, o[2] + bend[2] * along];
    };
    if (!mitre && bend) {
      const [p0, p1, p2] = [P[i - 1], P[i], P[i + 1]];
      const e = (u: Vec3, v: Vec3) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
      const c = cross3([p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]]);
      const area2 = Math.hypot(c[0], c[1], c[2]);
      const radius = area2 < 1e-12 ? Infinity : (e(p0, p1) * e(p1, p2) * e(p2, p0)) / (2 * area2);
      let reach = 0;
      for (const ring of contours) for (const [x, y] of ring) reach = Math.max(reach, dot3(offset(x, y), bend));
      if (reach >= radius * 0.98) {
        throw new Error(`The route bends too tightly for this ${what}: near (${P[i].map(fmt1).join(', ')}) it turns on a ${fmt1(radius)} mm radius, but the ${what} reaches ${fmt1(reach)} mm into the bend. Spread the route points out, use a larger bend radius, or make it thinner.`);
      }
    }
    stations.push(contours.map((ring) => ring.map(([x, y]) => {
      const o = offset(x, y);
      return [P[i][0] + o[0], P[i][1] + o[1], P[i][2] + o[2]] as Vec3;
    })));
  }
  return { stations, T };
}

/**
 * A domed end on a single-contour sweep: rings shrinking round a quarter circle of
 * radius r past the end, and the tip. `start` puts it before the first ring.
 */
function domeEnd(stations: Vec3[][][], P: Vec3[], T: Vec3[], r: number, start: boolean): Vec3 {
  const i = start ? 0 : P.length - 1;
  const t = start ? T[0].map((v) => -v) as Vec3 : T[i];
  const end = stations[start ? 0 : stations.length - 1][0];
  const steps = Math.max(4, Math.min(12, Math.ceil(r / 1.5)));
  const rings: Vec3[][][] = [];
  for (let k = 1; k < steps; k++) {
    const phi = ((Math.PI / 2) * k) / steps;
    const c = Math.cos(phi), s = Math.sin(phi) * r;
    rings.push([end.map((q) => [
      P[i][0] + (q[0] - P[i][0]) * c + t[0] * s,
      P[i][1] + (q[1] - P[i][1]) * c + t[1] * s,
      P[i][2] + (q[2] - P[i][2]) * c + t[2] * s,
    ] as Vec3)]);
  }
  if (start) stations.unshift(...rings.reverse());
  else stations.push(...rings);
  return [P[i][0] + t[0] * r, P[i][1] + t[1] * r, P[i][2] + t[2] * r];
}

/**
 * A closed solid from rings: every station has a ring per contour, with the same
 * number of points at every station. Neighbouring stations are joined by side
 * walls, and the ends closed by flat faces (the contours as drawn in 2D, in the
 * same point order: outer anticlockwise, holes clockwise) or by a point.
 */
function ringsToSolid(stations: Vec3[][][], caps: [RingCap, RingCap]): Manifold {
  const { Manifold: M, Mesh, triangulate } = kernel();
  const counts = stations[0].map((c) => c.length);
  const per = counts.reduce((a, b) => a + b, 0);
  const off = counts.map((_, c) => counts.slice(0, c).reduce((a, b) => a + b, 0));
  const ns = stations.length;
  const apexes = caps.filter((c) => 'apex' in c) as { apex: Vec3 }[];
  const verts = new Float32Array((ns * per + apexes.length) * 3);
  let v = 0;
  for (const st of stations) for (const ring of st) for (const q of ring) { verts[v++] = q[0]; verts[v++] = q[1]; verts[v++] = q[2]; }
  for (const a of apexes) { verts[v++] = a.apex[0]; verts[v++] = a.apex[1]; verts[v++] = a.apex[2]; }
  const tris: number[] = [];
  for (let i = 0; i + 1 < ns; i++) {
    for (let c = 0; c < counts.length; c++) {
      const m = counts[c];
      for (let k = 0; k < m; k++) {
        const a = i * per + off[c] + k, b = i * per + off[c] + ((k + 1) % m);
        tris.push(a, a + per, b, b, a + per, b + per);
      }
    }
  }
  let apexIndex = ns * per;
  caps.forEach((cap, end) => {
    const base = end ? (ns - 1) * per : 0;
    if ('apex' in cap) {
      const tip = apexIndex++;
      const m = counts[0];
      for (let k = 0; k < m; k++) {
        const a = base + k, b = base + ((k + 1) % m);
        if (end) tris.push(tip, b, a); else tris.push(tip, a, b);
      }
      return;
    }
    for (const [i0, i1, i2] of triangulate(cap.outline as MVec2[][])) {
      if (end) tris.push(base + i0, base + i2, base + i1); else tris.push(base + i0, base + i1, base + i2);
    }
  });
  const build = () => new M(new Mesh({ numProp: 3, vertProperties: verts, triVerts: new Uint32Array(tris) }));
  let m = build();
  if (m.status() !== 'NoError') {
    const status = m.status();
    m.delete();
    throw new Error(`The shape could not be made into a solid (${status}). Check that its outline does not cross itself.`);
  }
  if (m.volume() < 0) {
    m.delete();
    for (let i = 0; i < tris.length; i += 3) { const x = tris[i + 1]; tris[i + 1] = tris[i + 2]; tris[i + 2] = x; }
    m = build();
  }
  return m;
}

/** A round bar of radius r along a centre line, with flat or domed ends. */
function roundBar(path: Vec3[], r: number, sides: number, domed: boolean, mitre: boolean, what: string): Manifold {
  const { stations, T } = sweepRings(path, [circleOutline(r, sides)], mitre, what);
  if (!domed) {
    const disc = [circleOutline(r, sides)];
    return ringsToSolid(stations, [{ outline: disc }, { outline: disc }]);
  }
  const tip1 = domeEnd(stations, path, T, r, false);
  const tip0 = domeEnd(stations, path, T, r, true);
  return ringsToSolid(stations, [{ apex: tip0 }, { apex: tip1 }]);
}

/** The centre line of a pipe or sweep, and the tightest radius it turns on. */
export function routeOf(p: ShapeParams, size: number): { path: Vec3[]; tightest: number } {
  const each = p.bend_radius ?? size * 1.5;
  return centreLine(p.path!, p.corners ?? 'smooth', p.bend_radii?.length ? cornerRadii(p.path!.length, each, p.bend_radii) : each, size);
}

/**
 * A pipe along its route: a solid rod (no wall) or a tube, with open ends, ends
 * sealed by a disc as thick as the wall, or domed ends.
 */
export function pipeSolid(p: ShapeParams): Manifold {
  const R = p.diameter! / 2, wall = p.wall ?? 0, ends = p.ends ?? 'open';
  const mitre = p.corners === 'sharp';
  const { path } = routeOf(p, 2 * R);
  const sides = circleSides(R);
  const outer = roundBar(path, R, sides, ends === 'round', mitre, 'pipe');
  if (!(wall > 0)) return outer;
  let inside = path;
  if (ends === 'open') {
    // carried on past both ends, so it opens them; the end rings move rather than add one on the end face
    const long = extendPath(path, Math.max(1, wall));
    inside = [long[0], ...path.slice(1, -1), long[long.length - 1]];
  } else if (ends === 'closed') {
    inside = trimPath(path, wall, wall);
    if (inside.length < 2) throw new Error('The route is too short for sealed ends that thick.');
  }
  const inner = roundBar(inside, R - wall, sides, ends === 'round', mitre, 'pipe');
  try {
    return outer.subtract(inner);
  } finally {
    outer.delete();
    inner.delete();
  }
}

/** Any outline (with openings) carried along a route, with flat ends. */
export function profileSweepSolid(p: ShapeParams): Manifold {
  const contours = [cleanOutline(p.points!, true), ...(p.holes ?? []).map((h) => cleanOutline(h, false))];
  const size = 2 * Math.max(...contours[0].map(([x, y]) => Math.hypot(x, y)));
  const { path } = routeOf(p, size);
  const { stations } = sweepRings(path, contours, p.corners === 'sharp', 'shape');
  return ringsToSolid(stations, [{ outline: contours }, { outline: contours }]);
}

/** Rings through a loft's sections: straight between them, or a smooth curve through them. */
function loftRings(profiles: LoftProfile[], smooth: boolean): Vec3[][][] {
  const outlines = profiles.map((q) => cleanOutline(q.points, true));
  const n = Math.min(400, Math.max(48, ...outlines.map((o) => o.length)));
  const rings: Vec2[][] = [];
  for (const o of outlines) {
    const r = resampleOutline(o, n);
    rings.push(rings.length ? alignOutline(r, rings[rings.length - 1]) : r);
  }
  const zs = profiles.map((q) => q.z);
  const lift = (ring: Vec2[], z: number): Vec3[][] => [ring.map(([x, y]) => [x, y, z] as Vec3)];
  if (!smooth || rings.length < 3) return rings.map((r, j) => lift(r, zs[j]));
  // each point's x and y as smooth functions of z (Catmull-Rom tangents over the heights)
  const tangent = (j: number, k: number): Vec2 => {
    const a = Math.max(0, j - 1), b = Math.min(rings.length - 1, j + 1);
    const dz = zs[b] - zs[a];
    return [(rings[b][k][0] - rings[a][k][0]) / dz, (rings[b][k][1] - rings[a][k][1]) / dz];
  };
  const out: Vec3[][][] = [];
  for (let j = 0; j + 1 < rings.length; j++) {
    const h = zs[j + 1] - zs[j];
    const steps = Math.max(4, Math.min(16, Math.ceil(h / 2)));
    for (let s = 0; s < steps; s++) {
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      const ring = rings[j].map((p0, k) => {
        const p1 = rings[j + 1][k], m0 = tangent(j, k), m1 = tangent(j + 1, k);
        return [
          h00 * p0[0] + h10 * h * m0[0] + h01 * p1[0] + h11 * h * m1[0],
          h00 * p0[1] + h10 * h * m0[1] + h01 * p1[1] + h11 * h * m1[1],
          zs[j] + h * t,
        ] as Vec3;
      });
      out.push([ring]);
    }
  }
  out.push(lift(rings[rings.length - 1], zs[zs.length - 1]));
  return out;
}

function loftBody(profiles: LoftProfile[], smooth: boolean): Manifold {
  const stations = loftRings(profiles, smooth);
  const flat = (st: Vec3[][]) => ({ outline: [st[0].map(([x, y]) => [x, y] as Vec2)] });
  return ringsToSolid(stations, [flat(stations[0]), flat(stations[stations.length - 1])]);
}

/**
 * A solid through cross-sections stacked up Z. With a wall it is hollow: the inside
 * is the sections drawn in by the wall, closed at the bottom and (unless open_top)
 * the top.
 */
function loftSolid(p: ShapeParams, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const { CrossSection: CS } = kernel();
  const profiles = p.profiles!;
  const smooth = p.smooth ?? true;
  const outer = loftBody(profiles, smooth);
  const wall = p.wall ?? 0;
  if (!(wall > 0)) return outer;
  keep(outer);
  const last = profiles.length - 1;
  const inner: LoftProfile[] = profiles.map((q, j) => {
    const shrunk = keep(keep(new CS([q.points as MVec2[]], 'EvenOdd')).offset(-wall, 'Miter'));
    const polys = shrunk.toPolygons() as unknown as Vec2[][];
    if (!polys.length) throw new Error('The wall is too thick: nothing is left inside a section.');
    const biggest = polys.reduce((a, b) => (Math.abs(area(b)) > Math.abs(area(a)) ? b : a));
    const z = j === 0 ? q.z + wall : j === last ? (p.open_top ? q.z + 1 : q.z - wall) : q.z;
    return { z, points: biggest.map(([x, y]) => [x, y] as Vec2) };
  });
  const hollow = keep(loftBody(inner, smooth));
  return outer.subtract(hollow);
}

function area(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return s / 2;
}

/**
 * A round section of radius r swept along a path, with flat ends. The rings
 * follow a rotation-minimising frame so the surface does not twist.
 */
export function sweepSolid(path: Vec3[], r: number, sides = r < 1.5 ? 10 : r < 5 ? 14 : 20): Manifold {
  const { Manifold: M, Mesh } = kernel();
  // drop repeated points
  const P: Vec3[] = [];
  for (const q of path) {
    const last = P[P.length - 1];
    if (!last || Math.hypot(q[0] - last[0], q[1] - last[1], q[2] - last[2]) > 1e-6) P.push(q);
  }
  if (P.length < 2) throw new Error('A sweep needs a path at least two different points long.');
  const n = P.length;
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  // tangent at each point: the mean of the segments either side
  const T: Vec3[] = P.map((_, i) => {
    const a = i > 0 ? unit(sub(P[i], P[i - 1])) : null;
    const b = i < n - 1 ? unit(sub(P[i + 1], P[i])) : null;
    if (a && b) { const m = unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]); return dot(m, m) > 0.5 ? m : b; }
    return (a ?? b)!;
  });
  // rotation-minimising frames by double reflection (Wang et al. 2008)
  const t0 = T[0];
  const ref: Vec3 = Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let u = unit(cross(cross(t0, ref), t0));
  const U: Vec3[] = [u];
  for (let i = 0; i < n - 1; i++) {
    const v1 = sub(P[i + 1], P[i]);
    const c1 = dot(v1, v1);
    const uL = sub(u, v1.map((x) => (2 / c1) * dot(v1, u) * x) as Vec3);
    const tL = sub(T[i], v1.map((x) => (2 / c1) * dot(v1, T[i]) * x) as Vec3);
    const v2 = sub(T[i + 1], tL);
    const c2 = dot(v2, v2);
    u = c2 > 1e-12 ? unit(sub(uL, v2.map((x) => (2 / c2) * dot(v2, uL) * x) as Vec3)) : unit(uL);
    U.push(u);
  }
  const verts = new Float32Array((n * sides + 2) * 3);
  for (let i = 0; i < n; i++) {
    const w = cross(T[i], U[i]);
    // at a bend the ring sits on the bisecting plane, so stretch it to keep the tube round
    let stretch = 1;
    if (i > 0 && i < n - 1) {
      const a = unit(sub(P[i], P[i - 1]));
      stretch = 1 / Math.max(0.5, dot(a, T[i]));
    }
    for (let k = 0; k < sides; k++) {
      const ang = (2 * Math.PI * k) / sides;
      const cu = Math.cos(ang) * r, cw = Math.sin(ang) * r;
      // only the part of the offset along the bend direction is stretched
      const o: Vec3 = [U[i][0] * cu + w[0] * cw, U[i][1] * cu + w[1] * cw, U[i][2] * cu + w[2] * cw];
      let q: Vec3 = o;
      if (stretch !== 1) {
        const a = unit(sub(P[i], P[i - 1])), b = unit(sub(P[i + 1], P[i]));
        const bend = sub(b, a);
        const bl = Math.hypot(bend[0], bend[1], bend[2]);
        if (bl > 1e-9) {
          const bd: Vec3 = [bend[0] / bl, bend[1] / bl, bend[2] / bl];
          const along = dot(o, bd) * (stretch - 1);
          q = [o[0] + bd[0] * along, o[1] + bd[1] * along, o[2] + bd[2] * along];
        }
      }
      const vi = (i * sides + k) * 3;
      verts[vi] = P[i][0] + q[0]; verts[vi + 1] = P[i][1] + q[1]; verts[vi + 2] = P[i][2] + q[2];
    }
  }
  const c0 = n * sides, c1 = n * sides + 1;
  verts.set(P[0], c0 * 3);
  verts.set(P[n - 1], c1 * 3);
  const tris: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < sides; k++) {
      const a = i * sides + k, b = i * sides + ((k + 1) % sides);
      const c = a + sides, d = b + sides;
      tris.push(a, c, b, b, c, d);
    }
  }
  for (let k = 0; k < sides; k++) {
    const a = k, b = (k + 1) % sides;
    tris.push(c0, a, b);
    const e = (n - 1) * sides;
    tris.push(c1, e + b, e + a);
  }
  // the winding above faces out when (U, W, T) is right-handed, which it is; check with the volume anyway
  let m = new M(new Mesh({ numProp: 3, vertProperties: verts, triVerts: new Uint32Array(tris) }));
  if (m.volume() < 0) {
    m.delete();
    for (let i = 0; i < tris.length; i += 3) { const x = tris[i + 1]; tris[i + 1] = tris[i + 2]; tris[i + 2] = x; }
    m = new M(new Mesh({ numProp: 3, vertProperties: verts, triVerts: new Uint32Array(tris) }));
  }
  return m;
}

// ---------------------------------------------------------------------------
// Evaluation with caching
// ---------------------------------------------------------------------------

export interface EvalResult {
  /** Solid for each top-level body in its own local frame. */
  bodies: Map<string, Manifold>;
  /** Cache key per top-level body's local solid (changes when its shape changes). */
  keys: Map<string, string>;
  /** Problems per node id. */
  errors: Map<string, string>;
}

function partKey(n: PartNode): string {
  return `part:${n.shape}:${JSON.stringify(n.params)}`;
}

/** The pieces of a body that matter: not the specks and slivers beside them. */
function mainPieces(m: Manifold, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const parts = m.decompose().map((q) => keep(q));
  if (parts.length < 2) return m.translate(0, 0, 0);
  const size = parts.map((q) => ({ q, v: q.volume(), thick: (2 * q.volume()) / Math.max(1e-9, q.surfaceArea()) }));
  const big = size.reduce((a, b) => (b.v > a.v ? b : a));
  const kept = size.filter((x) => x.v >= 0.004 * big.v && x.thick >= 0.25 * big.thick).map((x) => x.q);
  return kernel().Manifold.compose(kept);
}

/** Puts corners within a few thousandths of a millimetre of a plane through the origin on it: what turning and rounding leave. */
function ontoPlane(s: Manifold, k: 0 | 1 | 2, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const b = s.boundingBox(), near = (v: number) => v !== 0 && Math.abs(v) < ON_PLANE;
  return near(b.min[k]) || near(b.max[k]) ? keep(s.warp((v) => { if (Math.abs(v[k]) < ON_PLANE) v[k] = 0; })) : s;
}
const ON_PLANE = 0.005;

/** The copies of a surface pattern: each sized, leaned, bent round the surface it lies on and put in its place. */
function laidCopies(base: Manifold, places: number[][], loose: boolean, keep: <U extends { delete(): void }>(o: U) => U): Manifold {
  const { Manifold: M } = kernel();
  // flat parts in as few pieces as they need, and many copies of a very fine shape a little coarser: no one copy is seen that large
  let one = base;
  const b = base.boundingBox(), size = Math.max(...[0, 1, 2].map((k) => b.max[k] - b.min[k]));
  const plenty = loose ? 30000 : 90000;
  for (const share of [0.0008, 0.002, 0.004, 0.007, 0.012]) { one = keep(base.simplify(share * size)); if (one.numTri() * places.length <= plenty) break; }
  // what is bent needs corners to bend at, closer together the more it is bent
  const cut = new Map<number, Manifold>();
  const fineFor = (q: number[]) => {
    const need = 0.24 / Math.max(Math.abs(q[11] ?? 0) * (q[6] ?? 1), Math.abs(q[12] ?? 0) * (q[7] ?? 1));
    if (need >= size) return one;
    const step = Math.max(-4, Math.round(Math.log2(need / size)));
    if (!cut.has(step)) cut.set(step, keep(one.refineToLength(size * 2 ** step)));
    return cut.get(step)!;
  };
  const copies = places.map((q) => {
    const p = placeOf(q), [kx, ky] = p.bend;
    if (!kx && !ky) return keep(one.transform(toMat4(p.to.multiply(p.own))));
    const own = keep(fineFor(q).transform(toMat4(p.own)));
    const bent = keep(own.warp((v) => {
      if (kx) { const a = kx * v[0], r = 1 / kx + v[2]; v[0] = r * Math.sin(a); v[2] = r * Math.cos(a) - 1 / kx; }
      if (ky) { const a = ky * v[1], r = 1 / ky + v[2]; v[1] = r * Math.sin(a); v[2] = r * Math.cos(a) - 1 / ky; }
    }));
    return keep(bent.transform(toMat4(p.to)));
  });
  return loose ? M.compose(copies) : M.union(copies);
}

/**
 * Evaluates the feature tree. Solids are cached by a structural key, so moving a
 * top-level body or renaming anything never recomputes geometry, and changing
 * one leaf only recomputes its ancestors.
 */
export class GeometryEngine {
  private cache = new Map<string, Manifold | null>();
  private cacheErr = new Map<string, string>();
  private used = new Set<string>();

  innerKey(doc: Doc, id: string, memo = new Map<string, string>()): string {
    const hit = memo.get(id);
    if (hit) return hit;
    const n = getNode(doc, id);
    let key: string;
    if (n.kind === 'part') key = partKey(n);
    else {
      const kids = n.children.map((c) => `${this.innerKey(doc, c, memo)}@${JSON.stringify([getNode(doc, c).position, getNode(doc, c).rotation])}`);
      key = n.kind === 'combine' ? `combine:${n.op}${n.tidy ? ',tidy' : ''}(${kids.join('|')})` : `pattern:${JSON.stringify(n.pattern)}(${kids.join('|')})`;
    }
    if (n.edges?.length) key += `|edges:${JSON.stringify(n.edges)}`;
    memo.set(id, key);
    return key;
  }

  /** Solid of a node in its own local frame, or null if it failed or is empty. Owned by the cache. */
  private inner(doc: Doc, n: DocNode, memo: Map<string, string>, errors: Map<string, string>): Manifold | null {
    const key = this.innerKey(doc, n.id, memo);
    this.used.add(key);
    if (this.cache.has(key)) {
      const err = this.cacheErr.get(key);
      if (err) errors.set(n.id, err);
      return this.cache.get(key)!;
    }
    let result: Manifold | null = null;
    let error: string | undefined;
    try {
      result = this.compute(doc, n, memo, errors);
      if (result && !result.isEmpty() && n.edges?.length) {
        const r = applyEdgeMods(result, n.edges);
        result.delete();
        result = r.solid;
        if (r.missing.length) {
          error = r.missing.length === 1
            ? 'One of the rounded edges is no longer there after the last change. Remove it under Edges in Properties.'
            : `${r.missing.length} of the rounded edges are no longer there after the last change. Remove them under Edges in Properties.`;
        }
      }
      if (result && result.isEmpty()) {
        error = n.kind === 'combine'
          ? (n.op === 'intersect' ? 'The bodies do not overlap, so the intersection is empty.' : 'The result is empty.')
          : 'The result is empty.';
        result.delete();
        result = null;
      } else if (result && result.status() !== 'NoError') {
        error = `Geometry error: ${result.status()}`;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      result = null;
    }
    if (error) {
      errors.set(n.id, error);
      this.cacheErr.set(key, error);
    }
    this.cache.set(key, result);
    return result;
  }

  private compute(doc: Doc, n: DocNode, memo: Map<string, string>, errors: Map<string, string>): Manifold | null {
    const { Manifold: M } = kernel();
    if (n.kind === 'part') return buildPart(n);
    return scratch((keep) => {
      const placed: (Manifold | null)[] = n.children.map((c) => {
        const child = getNode(doc, c);
        const solid = this.inner(doc, child, memo, errors);
        return solid ? keep(solid.transform(toMat4(localMatrix(child)))) : null;
      });
      if (n.kind === 'combine') {
        const [target, ...tools] = placed;
        if (!target) throw new Error('The target body (first input) has no geometry.');
        const validTools = tools.filter((t): t is Manifold => !!t);
        if (validTools.length === 0) return target.translate(0, 0, 0);
        if (n.op === 'union') return M.union([target, ...validTools]);
        if (n.op === 'subtract') return n.tidy ? mainPieces(keep(M.difference([target, ...validTools])), keep) : M.difference([target, ...validTools]);
        return M.intersection([target, ...validTools]);
      }
      const solids = placed.filter((p): p is Manifold => !!p);
      if (solids.length === 0) throw new Error('Nothing to pattern.');
      let base = solids.length === 1 ? solids[0] : keep(M.union(solids));
      // a face meant to lie in the mirror's plane lies in it exactly, so the halves become one with no gap or film between
      if (n.pattern.type === 'mirror') base = ontoPlane(base, n.pattern.plane === 'yz' ? 0 : n.pattern.plane === 'xz' ? 1 : 2, keep);
      if (n.pattern.type === 'places') return laidCopies(base, n.pattern.places, !!n.pattern.loose, keep);
      const copies = patternInstances(n.pattern).map((m) => keep(base.transform(toMat4(m))));
      return M.union(copies);
    });
  }

  evaluate(doc: Doc): EvalResult {
    const memo = new Map<string, string>();
    const errors = new Map<string, string>();
    const bodies = new Map<string, Manifold>();
    const keys = new Map<string, string>();
    this.used.clear();
    for (const id of doc.order) {
      const n = doc.nodes[id];
      if (!n) continue;
      const m = this.inner(doc, n, memo, errors);
      keys.set(id, this.innerKey(doc, id, memo));
      if (m) bodies.set(id, m);
    }
    // Keep nested results so editing inside a group stays fast, but drop anything
    // no longer referenced by the document.
    for (const id of Object.keys(doc.nodes)) this.used.add(this.innerKey(doc, id, memo));
    for (const [key, m] of this.cache) {
      if (!this.used.has(key)) {
        m?.delete();
        this.cache.delete(key);
        this.cacheErr.delete(key);
      }
    }
    return { bodies, keys, errors };
  }

  /** Solid for any node in its own local frame. Owned by the cache: do not delete. */
  localSolid(doc: Doc, id: string): Manifold | null {
    return this.inner(doc, getNode(doc, id), new Map(), new Map());
  }

  /** Solid for any node (nested or not), placed in world space. Caller must delete. */
  worldSolid(doc: Doc, id: string): Manifold | null {
    const m = this.localSolid(doc, id);
    if (!m) return null;
    return m.transform(toMat4(worldMatrix(doc, id)));
  }

  /** A plain round bar about its own Z, its middle at the origin of `at`. Caller must delete. */
  cylinder(radius: number, long: number, at: Matrix4): Manifold {
    const c = kernel().Manifold.cylinder(long, radius, radius, 48, true), out = c.transform(toMat4(at));
    c.delete();
    return out;
  }

  /**
   * The bounding box of a node's solid measured in another frame: `toFrame` takes world
   * coordinates into it. Null when the node has no solid.
   */
  boxIn(doc: Doc, id: string, toFrame: Matrix4): { min: Vec3; max: Vec3 } | null {
    const m = this.localSolid(doc, id);
    if (!m) return null;
    const t = m.transform(toMat4(toFrame.clone().multiply(worldMatrix(doc, id))));
    const b = t.boundingBox();
    t.delete();
    if (!(b.max[0] >= b.min[0])) return null;
    return { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
  }

  dispose(): void {
    for (const m of this.cache.values()) m?.delete();
    this.cache.clear();
    this.cacheErr.clear();
  }
}
