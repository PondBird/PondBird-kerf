/**
 * Route: runs a wire, air tube or hydraulic hose between two points, around
 * the parts in the way, and clips it down.
 *
 * 1. The space around the design is cut into a grid of small cubes. Each cube
 *    gets a "slack": how far its centre is from the nearest part, less the gap
 *    the cable has to keep from that part. Hot parts (motors) get a bigger gap,
 *    and parts that turn in Run keep the cable out of the whole cylinder they
 *    sweep. Negative slack is blocked.
 * 2. A* finds the cheapest chain of free cubes. Running along a surface, where
 *    clips can hold the cable, costs less than crossing open air, and running
 *    beside another cable costs less again, so wires bundle.
 * 3. The chain is pulled straight where it can be, each corner is rounded to
 *    the cable's bend radius where there is room, and the curve is nudged back
 *    out of any part the rounding cut into.
 * 4. Clips go where the cable lies beside a flat face, no further apart than
 *    the cable's support spacing.
 *
 * Near its two ends a cable may pass through the bodies it connects to (a wire
 * leaving a motor's terminal under the can), but never through anything else.
 */
import { Euler, Matrix4, Vector3 } from 'three';
import type { Manifold } from 'manifold-3d';
import type { Doc, PartNode, RouteEnd, RouteTag, Vec2, Vec3 } from './types';
import { getNode, newId, uniqueName, worldMatrix } from './doc';
import type { GeometryEngine } from './kernel';
import { TriangleBVH } from './bvh';
import { analyzeMechanism, type Axis, type Mechanism } from './mechanism';
import { componentOf, getComponent } from './components';

// ---------------------------------------------------------------------------
// Cable catalogue
// ---------------------------------------------------------------------------

export interface CableType {
  id: string;
  name: string;
  kind: 'wire' | 'tube' | 'hose';
  /** Outside diameter, mm. */
  od: number;
  /** Bore, mm (tubes and hoses). */
  bore?: number;
  /** Minimum bend radius of the centre line, mm. */
  bend: number;
  /** Wires: current for chassis wiring (A) and resistance (ohms per metre). */
  amps?: number;
  ohmsPerM?: number;
  /** Tubes and hoses: working pressure, bar. */
  bar?: number;
  /** Longest run between supports, mm. */
  span: number;
  /** Mass per metre, g. */
  gPerM: number;
  color: string;
}

export const CABLES: CableType[] = [
  { id: 'wire-26', name: '26 AWG wire', kind: 'wire', od: 1.3, bend: 4, amps: 2.2, ohmsPerM: 0.134, span: 60, gPerM: 2.8, color: '#d63a2f' },
  { id: 'wire-22', name: '22 AWG wire', kind: 'wire', od: 1.6, bend: 5, amps: 7, ohmsPerM: 0.053, span: 80, gPerM: 5.2, color: '#d63a2f' },
  { id: 'wire-18', name: '18 AWG wire', kind: 'wire', od: 2.3, bend: 7, amps: 16, ohmsPerM: 0.021, span: 100, gPerM: 12, color: '#d63a2f' },
  { id: 'wire-14', name: '14 AWG wire', kind: 'wire', od: 3.4, bend: 10, amps: 32, ohmsPerM: 0.0083, span: 120, gPerM: 28, color: '#d63a2f' },
  { id: 'pu-4', name: '4 mm air tube', kind: 'tube', od: 4, bore: 2.5, bend: 10, bar: 8, span: 100, gPerM: 9, color: '#2f7dd1' },
  { id: 'pu-6', name: '6 mm air tube', kind: 'tube', od: 6, bore: 4, bend: 15, bar: 8, span: 120, gPerM: 19, color: '#2f7dd1' },
  { id: 'pu-8', name: '8 mm air tube', kind: 'tube', od: 8, bore: 5, bend: 20, bar: 8, span: 150, gPerM: 37, color: '#2f7dd1' },
  { id: 'hose-4', name: '1/4" hydraulic hose', kind: 'hose', od: 15, bore: 6.4, bend: 100, bar: 400, span: 300, gPerM: 340, color: '#24272b' },
  { id: 'hose-6', name: '3/8" hydraulic hose', kind: 'hose', od: 19, bore: 9.5, bend: 130, bar: 330, span: 300, gPerM: 530, color: '#24272b' },
];

export const DEFAULT_CABLE = 'wire-22';

export function cableType(id: string): CableType {
  const c = CABLES.find((x) => x.id === id);
  if (!c) throw new Error(`Unknown cable "${id}". Use one of ${CABLES.map((x) => x.id).join(', ')}.`);
  return c;
}

/** One line about a cable type, for the assistant and the panel. */
export function describeCable(c: CableType): string {
  const fmt = (v: number) => Number(v.toFixed(3));
  const base = `${c.name}: ${fmt(c.od)} mm across, bends no tighter than ${c.bend} mm radius`;
  if (c.kind === 'wire') return `${base}, carries up to ${c.amps} A, ${fmt(c.ohmsPerM! * 1000)} mΩ per metre`;
  return `${base}, ${fmt(c.bore!)} mm bore, ${c.bar} bar working pressure`;
}

/** Gaps kept between the outside of the cable and parts, mm. */
export const GAP = { part: 1, hot: 10, moving: 5 } as const;

// ---------------------------------------------------------------------------
// Small vector helpers on plain arrays
// ---------------------------------------------------------------------------

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const v3 = (v: Vector3): Vec3 => [v.x, v.y, v.z];
const fmt = (v: number, d = 1) => Number(v.toFixed(d));

// ---------------------------------------------------------------------------
// What is in the way
// ---------------------------------------------------------------------------

type Keep = 'part' | 'hot' | 'moving' | 'cable';

interface SceneBody {
  id: string;
  name: string;
  bvh: TriangleBVH;
  keep: Keep;
  /** A clip can be stuck to it: a plain part or a frame, not a motor, battery, screw or cable. */
  clipOk: boolean;
}

/** The cylinder a turning part sweeps: about `o + d·t` for t0 ≤ t ≤ t1. */
interface Swept {
  id: string;
  name: string;
  o: Vec3;
  d: Vec3;
  t0: number;
  t1: number;
  r: number;
}

export interface RouteScene {
  bodies: SceneBody[];
  swept: Swept[];
  mech: Mechanism | null;
}

function sweptOf(solid: Manifold, axis: Axis, id: string, name: string): Swept {
  const m = solid.getMesh();
  const P = m.vertProperties, s = m.numProp;
  const o = v3(axis.origin), d = v3(axis.dir);
  let t0 = Infinity, t1 = -Infinity, r = 0;
  for (let i = 0; i < P.length; i += s) {
    const v: Vec3 = [P[i] - o[0], P[i + 1] - o[1], P[i + 2] - o[2]];
    const t = dot(v, d);
    t0 = Math.min(t0, t);
    t1 = Math.max(t1, t);
    r = Math.max(r, len(sub(v, mul(d, t))));
  }
  return { id, name, o, d, t0, t1, r };
}

/** Distance from p to a solid cylinder (0 inside). */
function sweptDist(c: Swept, p: Vec3): number {
  const v = sub(p, c.o);
  const t = dot(v, c.d);
  const radial = len(sub(v, mul(c.d, t)));
  const dr = Math.max(0, radial - c.r);
  const dt = Math.max(0, c.t0 - t, t - c.t1);
  return Math.hypot(dr, dt);
}

/** Motors that warm up when they run. */
function runsHot(doc: Doc, id: string): boolean {
  const b = componentOf(doc, id)?.behaviour;
  return !!b && (b.kind === 'dc' || b.kind === 'stepper');
}

/** Reads the design: every visible body as an obstacle, with turning parts as the cylinders they sweep. */
export function routeScene(doc: Doc, engine: GeometryEngine, skip: Set<string> = new Set()): RouteScene {
  let mech: Mechanism | null = null;
  try {
    mech = analyzeMechanism(doc, engine);
  } catch {
    mech = null;
  }
  const turning = new Map<string, Axis>();
  for (const g of mech?.groups ?? []) for (const b of g.bodies) turning.set(b, g.axis);
  const bodies: SceneBody[] = [];
  const swept: Swept[] = [];
  for (const id of doc.order) {
    const n = doc.nodes[id];
    if (!n || !n.visible || skip.has(id)) continue;
    if (n.kind === 'part' && n.shape === 'hole') continue;
    const solid = engine.worldSolid(doc, id);
    if (!solid) continue;
    try {
      const axis = turning.get(id);
      if (axis && n.keepClear !== 'none') {
        swept.push(sweptOf(solid, axis, id, n.name));
        continue;
      }
      const comp = n.component ? getComponent(n.component.id) : undefined;
      const keep: Keep = n.keepClear === 'hot' ? 'hot' : n.keepClear === 'moving' ? 'moving' : n.keepClear === 'none' ? 'part'
        : n.route || n.clip ? 'cable' : runsHot(doc, id) ? 'hot' : 'part';
      const clipOk = keep === 'part' && !n.hardware && (!comp || comp.category === 'Frame');
      bodies.push({ id, name: n.name, bvh: TriangleBVH.fromSolid(solid), keep, clipOk });
    } finally {
      solid.delete();
    }
  }
  // the turning pieces inside motors: shafts, fan blades, servo outputs
  for (const d of mech?.drivers ?? []) {
    if (skip.has(d.id)) continue;
    for (const r of d.rotors) {
      const s = engine.worldSolid(doc, r);
      if (!s) continue;
      try {
        swept.push(sweptOf(s, d.axis, d.id, `the shaft of ${d.name}`));
      } finally {
        s.delete();
      }
    }
  }
  return { bodies, swept, mech };
}

/** Adds a body made after the scene was read (the first wire of a pair). */
function addToScene(scene: RouteScene, doc: Doc, engine: GeometryEngine, id: string) {
  const s = engine.worldSolid(doc, id);
  if (!s) return;
  try {
    scene.bodies.push({ id, name: doc.nodes[id].name, bvh: TriangleBVH.fromSolid(s), keep: 'cable', clipOk: false });
  } finally {
    s.delete();
  }
}

// ---------------------------------------------------------------------------
// The clearance grid
// ---------------------------------------------------------------------------

const MAX_CELLS = 280_000;

class Field {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly o: Vec3;
  /** Distance to the nearest part less the gap it needs. Blocked below 0. */
  readonly slack: Float32Array;
  /** The same, leaving out the two bodies the cable connects. */
  readonly other: Float32Array;
  /** Next to another cable. */
  readonly bundle: Uint8Array;

  constructor(min: Vec3, max: Vec3, readonly h: number) {
    this.o = min;
    this.nx = Math.max(1, Math.ceil((max[0] - min[0]) / h));
    this.ny = Math.max(1, Math.ceil((max[1] - min[1]) / h));
    this.nz = Math.max(1, Math.ceil((max[2] - min[2]) / h));
    const n = this.nx * this.ny * this.nz;
    this.slack = new Float32Array(n).fill(1e4);
    this.other = new Float32Array(n).fill(1e4);
    this.bundle = new Uint8Array(n);
  }

  get size() { return this.nx * this.ny * this.nz; }
  index(i: number, j: number, k: number) { return i + this.nx * (j + this.ny * k); }
  centre(c: number): Vec3 {
    const i = c % this.nx, j = Math.floor(c / this.nx) % this.ny, k = Math.floor(c / (this.nx * this.ny));
    return [this.o[0] + (i + 0.5) * this.h, this.o[1] + (j + 0.5) * this.h, this.o[2] + (k + 0.5) * this.h];
  }
  /** The cell a point is in, or -1 outside the grid. */
  cellOf(p: Vec3): number {
    const i = Math.floor((p[0] - this.o[0]) / this.h), j = Math.floor((p[1] - this.o[1]) / this.h), k = Math.floor((p[2] - this.o[2]) / this.h);
    if (i < 0 || j < 0 || k < 0 || i >= this.nx || j >= this.ny || k >= this.nz) return -1;
    return this.index(i, j, k);
  }
  /** Cell index ranges covering a box. */
  range(lo: Vec3, hi: Vec3): [number, number, number, number, number, number] {
    const c = (v: number, a: number, n: number) => Math.min(n - 1, Math.max(0, Math.floor((v - this.o[a]) / this.h)));
    return [c(lo[0], 0, this.nx), c(hi[0], 0, this.nx), c(lo[1], 1, this.ny), c(hi[1], 1, this.ny), c(lo[2], 2, this.nz), c(hi[2], 2, this.nz)];
  }
  /** Trilinear sample of a field. Outside the grid counts as open. */
  sample(a: Float32Array, p: Vec3): number {
    const x = (p[0] - this.o[0]) / this.h - 0.5, y = (p[1] - this.o[1]) / this.h - 0.5, z = (p[2] - this.o[2]) / this.h - 0.5;
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const fx = x - i, fy = y - j, fz = z - k;
    let s = 0;
    for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
      const ii = Math.min(this.nx - 1, Math.max(0, i + di)), jj = Math.min(this.ny - 1, Math.max(0, j + dj)), kk = Math.min(this.nz - 1, Math.max(0, k + dk));
      const w = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy) * (dk ? fz : 1 - fz);
      s += w * Math.min(a[this.index(ii, jj, kk)], 50);
    }
    return s;
  }
}

/** Marks the cells near one body. `own` bodies (the cable's two ends) only go into `slack`. */
function stampBody(f: Field, b: SceneBody, req: number, own: boolean) {
  const reach = req + 2 * f.h;
  const [i0, i1, j0, j1, k0, k1] = f.range(sub(b.bvh.min, [reach, reach, reach]), add(b.bvh.max, [reach, reach, reach]));
  const h = f.h, o = f.o;
  const p: Vec3 = [0, 0, 0];
  for (let k = k0; k <= k1; k++) {
    p[2] = o[2] + (k + 0.5) * h;
    for (let j = j0; j <= j1; j++) {
      p[1] = o[1] + (j + 0.5) * h;
      for (let i = i0; i <= i1; i++) {
        p[0] = o[0] + (i + 0.5) * h;
        const d = b.bvh.nearest(p, reach);
        if (d >= reach) continue;
        const c = f.index(i, j, k);
        const s = d - req;
        if (s < f.slack[c]) f.slack[c] = s;
        if (!own && s < f.other[c]) f.other[c] = s;
        if (b.keep === 'cable' && s < 1.5 * h) f.bundle[c] = 1;
      }
    }
  }
  // cells deep inside the body are further than `reach` from its surface: find them along rows
  const [a0, a1, b0, b1, c0, c1] = f.range(b.bvh.min, b.bvh.max);
  void a0; void a1;
  for (let k = c0; k <= c1; k++) {
    for (let j = b0; j <= b1; j++) {
      const start: Vec3 = [o[0], o[1] + (j + 0.5) * h + 1.3e-3, o[2] + (k + 0.5) * h + 0.7e-3];
      for (const [s0, s1] of b.bvh.insideRanges(start, [1, 0, 0], 0, f.nx * h)) {
        for (let i = Math.max(0, Math.ceil(s0 / h - 0.5)); i <= Math.min(f.nx - 1, Math.floor(s1 / h - 0.5)); i++) {
          const c = f.index(i, j, k);
          if (-req < f.slack[c]) f.slack[c] = -req;
          if (!own && -req < f.other[c]) f.other[c] = -req;
        }
      }
    }
  }
}

function stampSwept(f: Field, s: Swept, req: number) {
  const reach = req + 2 * f.h;
  const a = add(s.o, mul(s.d, s.t0)), b = add(s.o, mul(s.d, s.t1));
  const pad = s.r + reach;
  const lo: Vec3 = [Math.min(a[0], b[0]) - pad, Math.min(a[1], b[1]) - pad, Math.min(a[2], b[2]) - pad];
  const hi: Vec3 = [Math.max(a[0], b[0]) + pad, Math.max(a[1], b[1]) + pad, Math.max(a[2], b[2]) + pad];
  const [i0, i1, j0, j1, k0, k1] = f.range(lo, hi);
  for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const c = f.index(i, j, k);
    const d = sweptDist(s, f.centre(c));
    if (d >= reach) continue;
    const v = d - req;
    if (v < f.slack[c]) f.slack[c] = v;
    if (v < f.other[c]) f.other[c] = v;
  }
}

// ---------------------------------------------------------------------------
// Path search
// ---------------------------------------------------------------------------

const NEIGHBOURS: [number, number, number, number][] = [];
for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
  if (di || dj || dk) NEIGHBOURS.push([di, dj, dk, Math.hypot(di, dj, dk)]);
}

/** Where a cell can be crossed, and at what cost per unit length. Infinity: not at all. */
interface Costs {
  weight(c: number): number;
}

const AIR = 1.6;

type CostModel = Costs & {
  extra: number;
  /** Clear of every part by the gap it needs, plus `extra`. */
  open(c: number): boolean;
  /** The cell can be crossed at all. */
  free(c: number): boolean;
  /** Inside one of the two bodies the cable connects (allowed only to get out from a buried terminal). */
  deep(c: number): boolean;
};

/**
 * `extra`: more room kept from parts while searching (not when checking), so
 * that rounding a corner to the bend radius does not cut into a part's gap.
 */
function makeCosts(f: Field, ends: Vec3[], zone: number, r: number, extra: number): CostModel {
  const near = (c: number) => {
    const p = f.centre(c);
    return ends.some((e) => dist(p, e) < zone);
  };
  const open = (c: number) => f.slack[c] >= extra;
  const free = (c: number) => open(c) || (near(c) && f.other[c] >= -(GAP.part + r / 2));
  const deep = (c: number) => f.slack[c] <= -(r + GAP.part) + 1e-4 && f.other[c] > -(r + GAP.part) + 1e-4;
  return {
    extra,
    open,
    free,
    deep,
    weight(c) {
      const s = f.slack[c];
      if (s >= extra) return f.bundle[c] ? 0.8 : s < extra + 1.5 * f.h ? 1 : AIR;
      if (!free(c)) return Infinity;
      return deep(c) ? 12 : 3;
    },
  };
}

class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p];
      i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop(): number {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const m = r < n && k[r] < k[l] ? r : l;
        if (k[m] >= lk) break;
        k[i] = k[m]; v[i] = v[m];
        i = m;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

function astar(f: Field, costs: Costs, start: number, goal: number): number[] | null {
  const n = f.size;
  const g = new Float32Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const goalP = f.centre(goal);
  const hFn = (c: number) => 0.8 * dist(f.centre(c), goalP) / f.h;
  const heap = new Heap();
  g[start] = 0;
  heap.push(hFn(start), start);
  const nx = f.nx, ny = f.ny, nz = f.nz;
  while (heap.size) {
    const c = heap.pop();
    if (closed[c]) continue;
    if (c === goal) break;
    closed[c] = 1;
    const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    const wc = costs.weight(c);
    for (const [di, dj, dk, l] of NEIGHBOURS) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
      const d = ii + nx * (jj + ny * kk);
      if (closed[d]) continue;
      const wd = d === goal ? 1 : costs.weight(d);
      if (wd === Infinity) continue;
      const ng = g[c] + l * (Math.min(wc, 3) + wd) / 2;
      if (ng < g[d]) {
        g[d] = ng;
        from[d] = c;
        heap.push(ng + hFn(d), d);
      }
    }
  }
  if (from[goal] < 0 && goal !== start) return null;
  const out: number[] = [];
  for (let c = goal; c >= 0; c = from[c]) {
    out.push(c);
    if (c === start) break;
  }
  return out.reverse();
}

// ---------------------------------------------------------------------------
// Smoothing
// ---------------------------------------------------------------------------

/**
 * Pulls the chain straight where a straight line stays clear and does not
 * leave the surface it was hugging. Cells blocked only by the bodies the cable
 * connects may be crossed within `escape` mm of their ends.
 */
function pullStraight(f: Field, costs: CostModel, pts: Vec3[], ends: Vec3[], escape: [number, number]): Vec3[] {
  const air = (p: Vec3) => {
    const c = f.cellOf(p);
    return c >= 0 && f.slack[c] >= costs.extra + 1.5 * f.h && !f.bundle[c];
  };
  const ok = (p: Vec3, c: number) => {
    if (costs.open(c)) return true;
    if (!costs.free(c)) return false;
    const inEscape = dist(p, ends[0]) < escape[0] || dist(p, ends[1]) < escape[1];
    return inEscape;
  };
  const clear = (a: Vec3, b: Vec3): number => {
    const steps = Math.max(1, Math.ceil(dist(a, b) / (f.h / 2)));
    let airLen = 0;
    for (let s = 1; s < steps; s++) {
      const p = lerp(a, b, s / steps);
      const c = f.cellOf(p);
      if (c < 0 || !ok(p, c)) return -1;
      if (air(p)) airLen += dist(a, b) / steps;
    }
    return airLen;
  };
  const out = [pts[0]];
  let a = 0;
  while (a < pts.length - 1) {
    let best = a + 1;
    let fails = 0;
    let airOrig = 0;
    for (let c = a + 2; c < pts.length; c++) {
      if (air(pts[c - 1]) && air(pts[c])) airOrig += dist(pts[c - 1], pts[c]);
      const airNew = clear(pts[a], pts[c]);
      if (airNew >= 0 && airNew <= airOrig + f.h) {
        best = c;
        fails = 0;
      } else if (++fails > 6) break;
    }
    out.push(pts[best]);
    a = best;
  }
  return out;
}

/**
 * Where two corners are too close together for both to be rounded to the
 * radius, replaces them with one corner where the straight runs either side
 * meet, if the new runs are clear. The search's staircase round an edge
 * becomes one bend that can be rounded properly.
 */
function mergeCorners(V: Vec3[], radius: number, clear: (a: Vec3, b: Vec3) => boolean, keep0: number, keep1: number): Vec3[] {
  const P = V.slice();
  const stuck = new Set<string>();
  for (let guard = 0; guard < 200; guard++) {
    const m = P.length - 1;
    if (m < 3) break;
    const t = P.map((p, i) => {
      if (i === 0 || i === m) return 0;
      const a = unit(sub(p, P[i - 1])), b = unit(sub(P[i + 1], p));
      const th = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
      return radius * Math.tan(Math.min(th, 2.8) / 2);
    });
    let worst = -1, ratio = 1;
    for (let j = 1; j + 1 < m; j++) {
      const L = dist(P[j], P[j + 1]);
      const r = (t[j] + t[j + 1]) / Math.max(L, 1e-9);
      const key = `${P[j].join()}|${P[j + 1].join()}`;
      if (r > ratio && !stuck.has(key)) { ratio = r; worst = j; }
    }
    if (worst < 0) break;
    const j = worst;
    const key = `${P[j].join()}|${P[j + 1].join()}`;
    // where the run into corner j and the run out of corner j+1 come closest
    const p1 = P[j - 1], d1 = unit(sub(P[j], P[j - 1]));
    const p2 = P[j + 2], d2 = unit(sub(P[j + 1], P[j + 2]));
    const w = sub(p1, p2);
    const b = dot(d1, d2), d = dot(d1, w), e = dot(d2, w);
    const den = 1 - b * b;
    if (den < 1e-6) { stuck.add(key); continue; }
    const s1 = (b * e - d) / den, s2 = (e - b * d) / den;
    const q1 = add(p1, mul(d1, s1)), q2 = add(p2, mul(d2, s2));
    // a fitting's straight run stays on its line: the merged corner goes there when the runs do not quite meet
    const first = j - 1 === 0 && keep0 > 0, last = j + 2 === m && keep1 > 0;
    const M = first && !last ? q1 : last && !first ? q2 : mul(add(q1, q2), 0.5);
    // the corner may slide back along a fitting's straight run, as long as the run stays long enough
    const ok = (s1 >= dist(p1, P[j]) - 1e-6 || first && s1 >= keep0) && (s2 >= dist(p2, P[j + 1]) - 1e-6 || last && s2 >= keep1)
      && dist(q1, q2) < Math.max(dist(P[j], P[j + 1]), 1)
      && (j - 1 > 0 || dist(P[0], M) >= keep0) && (j + 2 < m || dist(P[m], M) >= keep1)
      && clear(p1, M) && clear(M, p2);
    if (!ok) { stuck.add(key); continue; }
    P.splice(j, 2, M);
  }
  return P;
}

/**
 * Rounds each corner of a polyline with an arc, as large as `radius` where the
 * straight runs either side leave room, and returns points about `step` apart.
 * `keep0` and `keep1`: lengths at the two ends that must stay straight.
 */
function filletPath(V: Vec3[], radius: number, step: number, keep0: number, keep1: number): Vec3[] {
  const m = V.length - 1;
  if (m < 2) return resample(V, step);
  const L = V.slice(0, -1).map((p, j) => dist(p, V[j + 1]));
  const tanHalf: number[] = [0];
  for (let i = 1; i < m; i++) {
    const a = unit(sub(V[i], V[i - 1])), b = unit(sub(V[i + 1], V[i]));
    const th = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
    tanHalf.push(th < 1e-3 ? 0 : Math.tan(Math.min(th, Math.PI * 0.97) / 2));
  }
  tanHalf.push(0);
  const t = tanHalf.map((x) => radius * x);
  for (let pass = 0; pass < 3; pass++) {
    for (let j = 0; j < m; j++) {
      const avail = Math.max(0, L[j] - (j === 0 ? keep0 : 0) - (j === m - 1 ? keep1 : 0));
      const need = t[j] + t[j + 1];
      if (need > avail && need > 0) {
        const s = avail / need;
        t[j] *= s;
        t[j + 1] *= s;
      }
    }
  }
  const out: Vec3[] = [V[0]];
  const line = (a: Vec3, b: Vec3) => {
    const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let s = 1; s <= n; s++) out.push(lerp(a, b, s / n));
  };
  for (let i = 1; i < m; i++) {
    const a = unit(sub(V[i], V[i - 1])), b = unit(sub(V[i + 1], V[i]));
    if (tanHalf[i] === 0 || t[i] < 1e-6) {
      line(out[out.length - 1], V[i]);
      continue;
    }
    const R = t[i] / tanHalf[i];
    const T1 = sub(V[i], mul(a, t[i]));
    line(out[out.length - 1], T1);
    const th = 2 * Math.atan(tanHalf[i]);
    // radial direction at T1, from the arc's centre
    const inward = unit(sub(b, mul(a, dot(a, b))));
    const centre = add(T1, mul(inward, R));
    const e1 = mul(inward, -1);
    const n = Math.max(2, Math.ceil((R * th) / step));
    for (let s = 1; s <= n; s++) {
      const phi = (th * s) / n;
      out.push(add(centre, add(mul(e1, R * Math.cos(phi)), mul(a, R * Math.sin(phi)))));
    }
  }
  line(out[out.length - 1], V[m]);
  return out;
}

/** Points along a polyline about `step` apart, keeping the ends. */
function resample(P: Vec3[], step: number): Vec3[] {
  const total = pathLength(P);
  const n = Math.max(1, Math.round(total / step));
  const out: Vec3[] = [P[0]];
  let j = 0, acc = 0;
  for (let s = 1; s < n; s++) {
    const want = (total * s) / n;
    while (j < P.length - 2 && acc + dist(P[j], P[j + 1]) < want) { acc += dist(P[j], P[j + 1]); j++; }
    const seg = dist(P[j], P[j + 1]);
    out.push(lerp(P[j], P[j + 1], seg > 0 ? Math.min(1, (want - acc) / seg) : 0));
  }
  out.push(P[P.length - 1]);
  return out;
}

export function pathLength(P: Vec3[]): number {
  let s = 0;
  for (let i = 1; i < P.length; i++) s += dist(P[i - 1], P[i]);
  return s;
}

/** Curvature (1/mm) at each point: the turn angle over the mean of the two segments. */
function curvatures(P: Vec3[]): number[] {
  return P.map((p, i) => {
    if (i === 0 || i === P.length - 1) return 0;
    const a = sub(p, P[i - 1]), b = sub(P[i + 1], p);
    const la = len(a), lb = len(b);
    if (la < 1e-9 || lb < 1e-9) return 0;
    const th = Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (la * lb))));
    return th / ((la + lb) / 2);
  });
}

/**
 * Nudges points out of parts (along the slack gradient) and opens up bends
 * that are tighter than allowed. Bends are eased with a stiffness step (the
 * fourth difference along the curve), which moves a sharp corner's neighbours
 * outward as well as the corner inward, so a cable wrapped round an edge lifts
 * off the faces either side instead of kinking. The first and last `fixed` mm
 * do not move. Within `escape` mm of an end the bodies it connects to are not
 * pushed against (it may be leaving a buried terminal).
 */
function relax(f: Field, P: Vec3[], minR: number, fixed0: number, fixed1: number, escape: [number, number]): Vec3[] {
  const total = pathLength(P);
  const s: number[] = [0];
  for (let i = 1; i < P.length; i++) s.push(s[i - 1] + dist(P[i - 1], P[i]));
  const movable = s.map((x) => x > fixed0 + 1e-6 && x < total - fixed1 - 1e-6);
  const fields = s.map((x) => (x < escape[0] || x > total - escape[1] ? f.other : f.slack));
  const kMax = 1 / minR;
  const e = f.h * 0.5;
  const n = P.length;
  const push = (): number => {
    let worst = 0;
    for (let i = 1; i < n - 1; i++) {
      if (!movable[i]) continue;
      const a = fields[i];
      const v = f.sample(a, P[i]);
      if (v >= 0.05) continue;
      const g: Vec3 = [
        f.sample(a, [P[i][0] + e, P[i][1], P[i][2]]) - f.sample(a, [P[i][0] - e, P[i][1], P[i][2]]),
        f.sample(a, [P[i][0], P[i][1] + e, P[i][2]]) - f.sample(a, [P[i][0], P[i][1] - e, P[i][2]]),
        f.sample(a, [P[i][0], P[i][1], P[i][2] + e]) - f.sample(a, [P[i][0], P[i][1], P[i][2] - e]),
      ];
      const gl = len(g);
      if (gl < 1e-6) continue;
      P[i] = add(P[i], mul(g, Math.min(f.h * 0.5, 0.05 - v) / gl));
      worst = Math.max(worst, 0.05 - v);
    }
    return worst;
  };
  for (let it = 0; it < 1200; it++) {
    const k = curvatures(P);
    let tight = 0;
    const near = new Uint8Array(n);
    for (let i = 1; i < n - 1; i++) {
      if (!movable[i] || k[i] <= kMax) continue;
      tight = Math.max(tight, k[i] / kMax - 1);
      for (let j = Math.max(2, i - 8); j <= Math.min(n - 3, i + 8); j++) near[j] = 1;
    }
    if (tight > 0.02) {
      const Q = P.map((p) => [...p] as Vec3);
      for (let i = 2; i < n - 2; i++) {
        if (!near[i] || !movable[i]) continue;
        for (let c = 0; c < 3; c++) {
          const b4 = P[i - 2][c] - 4 * P[i - 1][c] + 6 * P[i][c] - 4 * P[i + 1][c] + P[i + 2][c];
          Q[i][c] = P[i][c] - 0.11 * b4;
        }
      }
      // second differences too, near points that cannot use the stencil above
      for (const i of [1, n - 2]) {
        if (i < 1 || i > n - 2 || !movable[i] || k[i] <= kMax) continue;
        Q[i] = lerp(P[i], mul(add(P[i - 1], P[i + 1]), 0.5), 0.3);
      }
      for (let i = 0; i < n; i++) P[i] = Q[i];
    }
    const worst = push();
    if (worst < 0.02 && tight < 0.02) break;
  }
  return P;
}

/** Drops points that lie on a straight line between their neighbours (within `tol`). */
function simplify(P: Vec3[], tol: number): Vec3[] {
  const keep = new Uint8Array(P.length);
  keep[0] = keep[P.length - 1] = 1;
  const stack: [number, number][] = [[0, P.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    if (b <= a + 1) continue;
    const ab = sub(P[b], P[a]);
    const l2 = dot(ab, ab);
    let far = -1, fd = tol;
    for (let i = a + 1; i < b; i++) {
      const ap = sub(P[i], P[a]);
      const t = l2 > 0 ? Math.max(0, Math.min(1, dot(ap, ab) / l2)) : 0;
      const d = len(sub(ap, mul(ab, t)));
      if (d > fd) { fd = d; far = i; }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return P.filter((_, i) => keep[i]);
}

// ---------------------------------------------------------------------------
// Planning one cable
// ---------------------------------------------------------------------------

export interface EndPoint {
  body: string;
  /** World point and the way the cable leaves (outward from the body). */
  point: Vec3;
  dir: Vec3;
  terminal?: '+' | '-';
}

export interface Plan {
  /** World points along the centre line, closely spaced. */
  path: Vec3[];
  length: number;
  /** Tightest bend radius (0: straight). */
  minBend: number;
  /** How far from each end it runs through or under the bodies it connects. */
  escape: [number, number];
  notes: string[];
}

export class RouteError extends Error {}

export function planCable(scene: RouteScene, cable: CableType, a: EndPoint, b: EndPoint): Plan {
  const r = cable.od / 2;
  const own = new Set([a.body, b.body]);
  // the grid: everything, plus room around it, but not below the lowest part (the design stands on something)
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  const grow = (p: Vec3) => { for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } };
  for (const s of scene.bodies) { grow(s.bvh.min); grow(s.bvh.max); }
  for (const s of scene.swept) for (const t of [s.t0, s.t1]) {
    const c = add(s.o, mul(s.d, t));
    grow(sub(c, [s.r, s.r, s.r]));
    grow(add(c, [s.r, s.r, s.r]));
  }
  const floor = lo[2];
  grow(a.point);
  grow(b.point);
  const margin = Math.min(150, Math.max(12, r + GAP.hot + 4, 3 * cable.od, 0.6 * cable.bend));
  const min: Vec3 = [lo[0] - margin, lo[1] - margin, Math.min(a.point[2], b.point[2]) < floor + cable.od + GAP.part ? lo[2] - margin : floor];
  const max: Vec3 = [hi[0] + margin, hi[1] + margin, hi[2] + margin];
  const vol = (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);
  const h = Math.max(Math.min(Math.max(r, 0.6), 2), Math.cbrt(vol / MAX_CELLS));
  const f = new Field(min, max, h);

  for (const s of scene.bodies) {
    const isOwn = own.has(s.id);
    // cables may lie against each other, so wires bundle
    const gap = s.keep === 'cable' ? 0.2 : isOwn || s.keep === 'part' ? GAP.part : s.keep === 'hot' ? GAP.hot : GAP.moving;
    stampBody(f, s, r + gap, isOwn);
  }
  for (const s of scene.swept) stampSwept(f, s, r + GAP.moving);
  if (min[2] < floor) {
    // an end down at the floor: room under it to leave, but the cable may not run along under the floor
    const reach = Math.max(3 * cable.od, r + GAP.part + 2 * h, 6);
    const low = [a.point, b.point].filter((p) => p[2] < floor + cable.od + GAP.part);
    for (let c = 0; c < f.size; c++) {
      const q = f.centre(c);
      if (q[2] >= floor) continue;
      if (low.some((p) => Math.hypot(q[0] - p[0], q[1] - p[1]) <= reach)) continue;
      f.slack[c] = -1e4;
      f.other[c] = -1e4;
    }
  }

  const zone = Math.max(30, 3 * cable.od);
  const ends = [a.point, b.point];
  const radius0 = 1.2 * cable.bend;
  let costs = makeCosts(f, ends, zone, r, Math.min(0.3 * Math.max(0, radius0 - r - GAP.part), 3 * cable.od, 20));
  const radius = 1.2 * cable.bend;
  // tubes and hoses leave their fittings straight; a wire can bend at its terminal
  const straight = cable.kind === 'hose' ? 2 * cable.od : cable.kind === 'tube' ? cable.od : 0;

  /** How far the end can run straight out along its direction, up to `want`. */
  const room = (e: EndPoint, want: number): number => {
    let got = 0;
    for (let t = h / 2; t <= want + 1e-9; t += h / 2) {
      const c = f.cellOf(add(e.point, mul(e.dir, t)));
      if (c < 0 || !costs.free(c) || costs.deep(c)) break;
      got = t;
    }
    return got;
  };
  const leadFor = (e: EndPoint, want: number): { p: Vec3; len: number } => {
    if (!straight) return { p: e.point, len: 0 };
    const got = room(e, want);
    return got < straight ? { p: e.point, len: 0 } : { p: add(e.point, mul(e.dir, got)), len: got };
  };
  const search = (la: { p: Vec3; len: number }, lb: { p: Vec3; len: number }): Vec3[] => {
    const start = f.cellOf(la.p), goal = f.cellOf(lb.p);
    if (start < 0 || goal < 0) throw new RouteError('One end is outside the space Kerf searched.');
    let cells = astar(f, costs, start, goal);
    if (!cells && costs.extra > 0) {
      // too tight to keep the extra room: search again with just the gaps
      costs = makeCosts(f, ends, zone, r, 0);
      cells = astar(f, costs, start, goal);
    }
    if (!cells) {
      throw new RouteError(`There is no clear way for a ${cable.name} from ${scene.bodies.find((x) => x.id === a.body)?.name ?? 'the start'} to ${scene.bodies.find((x) => x.id === b.body)?.name ?? 'the end'}. Move parts apart, or pick a thinner cable.`);
    }
    // how far each end had to go through blocked cells to get clear
    const reach = (list: number[], from: Vec3) => {
      let e = 0;
      for (const c of list) {
        if (f.slack[c] >= 0) break;
        e = Math.max(e, dist(from, f.centre(c)));
      }
      return e + f.h + r;
    };
    // an end that leaves along a clear straight run had nothing to get out from under
    escape = [la.len ? 0 : reach(cells, a.point), lb.len ? 0 : reach([...cells].reverse(), b.point)];
    return pullStraight(f, costs, [la.p, ...cells.slice(1, -1).map((c) => f.centre(c)), lb.p], ends, escape);
  };
  let escape: [number, number] = [0, 0];
  let la = leadFor(a, straight + h), lb = leadFor(b, straight + h);
  let chain = search(la, lb);
  // a fitting's straight run must be long enough to start the first bend at the full radius
  for (let pass = 0; pass < 2 && straight; pass++) {
    const need = (e: EndPoint, l: { len: number }, next: Vec3, from: Vec3) => {
      if (!l.len) return 0;
      const th = Math.acos(Math.max(-1, Math.min(1, dot(e.dir, unit(sub(next, from))))));
      return straight + radius * Math.tan(Math.min(th, 2.8) / 2) + h;
    };
    const na = chain.length > 1 ? need(a, la, chain[1], chain[0]) : 0;
    const nb = chain.length > 1 ? need(b, lb, chain[chain.length - 2], chain[chain.length - 1]) : 0;
    const growA = na > la.len + h, growB = nb > lb.len + h;
    if (!growA && !growB) break;
    const la2 = growA ? leadFor(a, Math.min(na, 4 * radius + straight)) : la;
    const lb2 = growB ? leadFor(b, Math.min(nb, 4 * radius + straight)) : lb;
    if (la2.len <= la.len + 1e-6 && lb2.len <= lb.len + 1e-6) break;
    la = la2;
    lb = lb2;
    chain = search(la, lb);
  }
  const poly: Vec3[] = [a.point, ...chain, b.point];
  const V = poly.filter((p, i) => i === 0 || dist(p, poly[i - 1]) > 1e-6);
  const step = Math.max(0.4, Math.min(h / 2, radius / 4, 3));
  // a straight run is clear when it keeps the plain gaps (the extra search room is not needed here)
  const clear = (p: Vec3, q: Vec3) => {
    const n = Math.max(1, Math.ceil(dist(p, q) / (h / 2)));
    for (let i = 1; i < n; i++) {
      const x = lerp(p, q, i / n);
      const c = f.cellOf(x);
      if (c < 0) return false;
      if (f.slack[c] >= 0) continue;
      // near an end, the way out (or a fitting's straight run) may pass close to its own part
      if (!costs.free(c) || !(dist(x, a.point) < Math.max(escape[0], la.len) || dist(x, b.point) < Math.max(escape[1], lb.len))) return false;
    }
    return true;
  };
  const W = mergeCorners(V, radius, clear, la.len ? straight : 0, lb.len ? straight : 0);
  let P = filletPath(W, radius, step, la.len ? straight : 0, lb.len ? straight : 0);
  P = resample(P, step);
  P = relax(f, P, cable.bend, la.len ? straight : 0, lb.len ? straight : 0, escape);
  P = resample(P, step);

  // bends right at a wire's solder joint, or where it gets out from under a part it connects to, do not count
  const skipEnds = cable.kind === 'wire' ? Math.max(3, 3 * cable.od) : 0;
  const skip0 = Math.max(skipEnds, escape[0]), skip1 = Math.max(skipEnds, escape[1]);
  const k = curvatures(P);
  let kMax = 0;
  let tightAt = 0;
  let sAcc = 0;
  const total = pathLength(P);
  for (let i = 0; i < k.length; i++) {
    if (i) sAcc += dist(P[i - 1], P[i]);
    if (sAcc < skip0 || sAcc > total - skip1) continue;
    if (k[i] > kMax) { kMax = k[i]; tightAt = i; }
  }
  const minBend = kMax < 1 / (200 * cable.bend) ? 0 : 1 / kMax;
  return { path: P, length: total, minBend, escape, notes: checkPath(scene, cable, P, own, minBend, tightAt, ends, escape) };
}

/** Measures how close the finished centre line comes to parts, against the real geometry. */
function checkPath(scene: RouteScene, cable: CableType, P: Vec3[], own: Set<string>, minBend: number, tightAt: number, ends: Vec3[], escape: [number, number]): string[] {
  // `escape`: how far from each end a cable may pass through the bodies it connects
  const r = cable.od / 2;
  const notes: string[] = [];
  if (minBend > 0 && minBend < cable.bend * 0.95) {
    const near = nearestBody(scene, P[tightAt], own);
    const fix = cable.kind === 'wire' ? 'or use a thinner wire' : 'or use an elbow fitting';
    notes.push(`The tightest bend is ${fmt(minBend)} mm radius${near ? ` near ${near}` : ''}. A ${cable.name} should bend no tighter than ${cable.bend} mm: leave more room there ${fix}.`);
  }
  for (const b of scene.bodies) {
    if (b.keep === 'cable') continue;
    const isOwn = own.has(b.id);
    const reach = b.keep === 'hot' && !isOwn ? r + GAP.hot : r + GAP.part;
    let closest = Infinity;
    let cut = 0;
    for (const p of P) {
      if (p[0] < b.bvh.min[0] - reach || p[1] < b.bvh.min[1] - reach || p[2] < b.bvh.min[2] - reach) continue;
      if (p[0] > b.bvh.max[0] + reach || p[1] > b.bvh.max[1] + reach || p[2] > b.bvh.max[2] + reach) continue;
      // where it leaves a terminal it may touch what the terminal sits against
      if (ends.some((e, i) => dist(p, e) < (isOwn ? Math.max(escape[i], r) + 1 : 2 * r + 1))) continue;
      const d = b.bvh.nearest(p, reach);
      if (d >= reach) continue;
      const inside = d < r && b.bvh.inside(p);
      const gap = inside ? -d - r : d - r;
      closest = Math.min(closest, gap);
      if (gap < -0.3) cut = Math.max(cut, -gap);
    }
    if (cut > 0) notes.push(`It cuts ${fmt(cut)} mm into ${b.name}.`);
    else if (b.keep === 'hot' && !isOwn && closest < GAP.hot - 0.5) {
      notes.push(`It runs ${fmt(Math.max(0, closest))} mm from ${b.name}, which gets hot. Keep it ${GAP.hot} mm away.`);
    }
  }
  for (const s of scene.swept) {
    let closest = Infinity;
    for (const p of P) closest = Math.min(closest, sweptDist(s, p) - r);
    if (closest < 0) notes.push(`It crosses the path of ${s.name} as it turns.`);
    else if (closest < GAP.moving - 0.5) notes.push(`It comes within ${fmt(closest)} mm of ${s.name} as it turns. Keep it ${GAP.moving} mm clear.`);
  }
  return notes;
}

function nearestBody(scene: RouteScene, p: Vec3, skip: Set<string>): string | null {
  let best = 30, name: string | null = null;
  for (const b of scene.bodies) {
    if (skip.has(b.id) || b.keep === 'cable') continue;
    const d = b.bvh.nearest(p, best);
    if (d < best) { best = d; name = b.name; }
  }
  return name;
}

// ---------------------------------------------------------------------------
// Clips
// ---------------------------------------------------------------------------

interface ClipSpot {
  /** Arc length along the cable. */
  s: number;
  /** Where the clip's hole is centred, the face's outward normal, the cable's direction along the face. */
  at: Vec3;
  n: Vec3;
  t: Vec3;
  /** Distance from `at` to the face. */
  d: number;
  /** Radius of the clip's hole. */
  hold: number;
  /** How far the foot reaches out each side of the loop. */
  tab: number;
  body: string;
}

const clipWall = (c: CableType) => Math.min(3, Math.max(0.8, 0.25 * c.od + 0.4));
const clipWidth = (c: CableType) => Math.min(25, Math.max(5, 1.6 * c.od + 3));
const clipTab = (c: CableType) => Math.min(12, Math.max(3, c.od));
/** A shorter foot for a clip on a narrow face. */
const SHORT_TAB = 3;

/** Places where a clip can hold the cable against a flat face, every couple of millimetres along it. */
function clipSpots(scene: RouteScene, cable: CableType, plan: Plan, skip: Set<string>): ClipSpot[] {
  const P = plan.path;
  const from = plan.escape[0] + 2, to = plan.length - plan.escape[1] - 2;
  const r = cable.od / 2;
  const hold = r + 0.15;
  const ro = hold + clipWall(cable);
  const w = clipWidth(cable);
  const tabs = [...new Set([clipTab(cable), SHORT_TAB])];
  const out: ClipSpot[] = [];
  let s = 0;
  let next = 0;
  const stride = Math.max(1, cable.od);
  for (let i = 1; i < P.length - 1; i++) {
    s += dist(P[i - 1], P[i]);
    if (s < next || s < from || s > to) continue;
    next = s + stride;
    const p = P[i];
    const tan = unit(sub(P[i + 1], P[i - 1]));
    let best: ClipSpot | null = null;
    for (const b of scene.bodies) {
      if (!b.clipOk) continue;
      const reach = hold + 6;
      if (p[0] < b.bvh.min[0] - reach || p[1] < b.bvh.min[1] - reach || p[2] < b.bvh.min[2] - reach) continue;
      if (p[0] > b.bvh.max[0] + reach || p[1] > b.bvh.max[1] + reach || p[2] > b.bvh.max[2] + reach) continue;
      const c = b.bvh.closest(p, reach);
      if (!c || c.dist < hold + 0.35) continue;
      if (best && c.dist >= best.d) continue;
      const n = unit(sub(p, c.point));
      const tn: Vec3 = [b.bvh.normal[c.tri * 3], b.bvh.normal[c.tri * 3 + 1], b.bvh.normal[c.tri * 3 + 2]];
      if (dot(n, tn) < 0.97 || Math.abs(dot(n, tan)) > 0.2) continue;
      const t = unit(sub(tan, mul(n, dot(n, tan))));
      const x = cross(n, t);
      // the foot must sit on the face, not hang over an edge (a narrow face gets a shorter foot),
      // and the clip must not hit anything else
      const tab = tabs.find((tb) => {
        const fw = 2 * (ro + tb);
        for (const sx of [-1, 1]) for (const st of [-1, 1]) {
          const q = add(c.point, add(mul(x, (sx * fw) / 2), mul(t, (st * w) / 2)));
          if (b.bvh.nearest(q, 0.5) > 0.3) return false;
        }
        const probes = [add(p, mul(n, ro)), add(p, mul(x, ro)), add(p, mul(x, -ro)), add(c.point, add(mul(n, 0.6), mul(x, fw / 2))), add(c.point, add(mul(n, 0.6), mul(x, -fw / 2)))];
        return !scene.bodies.some((o) => o.id !== b.id && !skip.has(o.id) && probes.some((q) => o.bvh.nearest(q, 0.4) < 0.4 || o.bvh.inside(q)));
      });
      if (tab === undefined) continue;
      best = { s, at: p, n, t, d: c.dist, hold, tab, body: b.id };
    }
    if (best) out.push(best);
  }
  return out;
}

/**
 * Picks clips so that no stretch between supports is longer than the cable's
 * span. `have` are arc lengths already held (shared clips).
 */
function chooseClips(spots: ClipSpot[], total: number, span: number, have: number[] = []): { chosen: ClipSpot[]; gaps: number[] } {
  const supports = [0, ...have, total].sort((a, b) => a - b);
  const chosen: ClipSpot[] = [];
  const gaps: number[] = [];
  for (let k = 0; k + 1 < supports.length; k++) {
    let last = supports[k];
    const end = supports[k + 1];
    while (end - last > span) {
      const inWindow = spots.filter((c) => c.s > last + 0.4 * span && c.s <= last + span && c.s < end);
      let pick = inWindow.length ? inWindow[inWindow.length - 1] : spots.find((c) => c.s > last + span && c.s < end);
      if (!pick) {
        gaps.push(end - last);
        break;
      }
      if (pick.s - last > span * 1.05) gaps.push(pick.s - last);
      chosen.push(pick);
      last = pick.s;
    }
  }
  return { chosen, gaps };
}

/** A clip: a ring round the cable on a stem, with a flat foot on the face, as one extrusion along the cable. */
function clipNode(doc: Doc, cable: CableType, spot: ClipSpot, holds: number, route: string): string {
  const hold = spot.hold;
  const ro = hold + clipWall(cable);
  const w = clipWidth(cable) + (holds > 1 ? 0 : 0);
  const fw = 2 * (ro + spot.tab);
  const d = spot.d;
  const ft = Math.min(Math.max(1.2, clipWall(cable)), d - hold * 0.5);
  const yb = -d, yt = -d + ft;
  const r3 = (v: number) => Number(v.toFixed(3));
  const pts: Vec2[] = [[-fw / 2, yb], [fw / 2, yb], [fw / 2, yt], [ro, Math.min(yt, -0.01)], [ro, 0]];
  const arc = 16;
  for (let i = 1; i < arc; i++) {
    const a = (Math.PI * i) / arc;
    pts.push([ro * Math.cos(a), ro * Math.sin(a)]);
  }
  pts.push([-ro, 0], [-ro, Math.min(yt, -0.01)], [-fw / 2, yt]);
  const hole: Vec2[] = [];
  for (let i = 0; i < 24; i++) {
    const a = (2 * Math.PI * i) / 24;
    hole.push([hold * Math.cos(a), hold * Math.sin(a)]);
  }
  const X = cross(spot.n, spot.t);
  const m = new Matrix4().makeBasis(new Vector3(...X), new Vector3(...spot.n), new Vector3(...spot.t));
  const e = new Euler().setFromRotationMatrix(m, 'XYZ');
  const deg = (v: number) => r3((v * 180) / Math.PI);
  const id = newId(doc, 'extrude');
  const node: PartNode = {
    id, kind: 'part', shape: 'extrude',
    params: { points: pts.map(([x, y]) => [r3(x), r3(y)]), holes: [hole.map(([x, y]) => [r3(x), r3(y)] as Vec2)], height: r3(w) },
    name: uniqueName(doc, holds > 1 ? `Cable clip for ${holds} wires` : `Clip for ${cable.name.replace(/ wire$/, '')}`),
    parent: null,
    position: [r3(spot.at[0]), r3(spot.at[1]), r3(spot.at[2])],
    rotation: [deg(e.x), deg(e.y), deg(e.z)],
    visible: true,
    material: 'nylon_pa12',
    color: '#f1efe8',
    clip: { route, size: cable.name },
  };
  doc.nodes[id] = node;
  doc.order.push(id);
  return id;
}

// ---------------------------------------------------------------------------
// Ends
// ---------------------------------------------------------------------------

/** The outward direction of a body's surface nearest a point. */
function outward(scene: RouteScene, body: string, p: Vec3): Vec3 {
  const b = scene.bodies.find((x) => x.id === body);
  const c = b?.bvh.closest(p, 50);
  if (!b || !c) return [0, 0, 1];
  return unit([b.bvh.normal[c.tri * 3], b.bvh.normal[c.tri * 3 + 1], b.bvh.normal[c.tri * 3 + 2]]);
}

/** The point of a body's surface nearest to p. */
function onSurface(scene: RouteScene, body: string, p: Vec3): Vec3 {
  const c = scene.bodies.find((x) => x.id === body)?.bvh.closest(p, Infinity);
  return c ? c.point : p;
}

function centreOf(scene: RouteScene, body: string): Vec3 {
  const b = scene.bodies.find((x) => x.id === body);
  if (b) return mul(add(b.bvh.min, b.bvh.max), 0.5);
  const s = scene.swept.find((x) => x.id === body);
  return s ? add(s.o, mul(s.d, (s.t0 + s.t1) / 2)) : [0, 0, 0];
}

/** Wire terminals of a battery (its whole pack) or of a motor, fan or servo, in world space. */
function terminalsOf(scene: RouteScene, doc: Doc, id: string): { kind: 'battery' | 'driver'; plus: EndPoint; minus: EndPoint } | null {
  const m = scene.mech;
  if (!m) return null;
  const bat = m.batteries.find((b) => b.id === id);
  if (bat) {
    const pack = m.packs[bat.pack];
    const top = pack.batteries[pack.batteries.length - 1], bottom = pack.batteries[0];
    const plus = v3(pack.plus), minus = v3(pack.minus);
    return {
      kind: 'battery',
      plus: { body: top, point: plus, dir: outward(scene, top, plus), terminal: '+' },
      minus: { body: bottom, point: minus, dir: outward(scene, bottom, minus), terminal: '-' },
    };
  }
  const d = m.drivers.find((x) => x.id === id);
  if (d?.terminals) {
    const plus = v3(d.terminals[0]), minus = v3(d.terminals[1]);
    return {
      kind: 'driver',
      plus: { body: id, point: plus, dir: outward(scene, id, plus), terminal: '+' },
      minus: { body: id, point: minus, dir: outward(scene, id, minus), terminal: '-' },
    };
  }
  void doc;
  return null;
}

/** A wire Run draws from a battery pack to a motor it powers. */
export interface RunLink { driver: string; battery: string; plus: boolean; minus: boolean }

/**
 * The way Run draws the wires from battery packs to the motors they power,
 * when the design has no routed wires for them: around the parts in between,
 * as a 22 AWG wire would go. A path is null when no way round was found.
 */
export function runWirePaths(doc: Doc, engine: GeometryEngine, links: RunLink[]): { plus: Vec3[] | null; minus: Vec3[] | null }[] {
  if (!links.length) return [];
  const scene = routeScene(doc, engine);
  const cable = cableType(DEFAULT_CABLE);
  const plan = (a: EndPoint | undefined, b: EndPoint | undefined) => {
    if (!a || !b) return null;
    try {
      return planCable(scene, cable, a, b).path;
    } catch {
      return null;
    }
  };
  return links.map((l) => {
    const bat = terminalsOf(scene, doc, l.battery);
    const drv = terminalsOf(scene, doc, l.driver);
    return {
      plus: l.plus ? plan(bat?.plus, drv?.plus) : null,
      minus: l.minus ? plan(bat?.minus, drv?.minus) : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Making routes in the document
// ---------------------------------------------------------------------------

export interface RouteRequest {
  from: string;
  to: string;
  /** Cable type id. Default: 22 AWG wire. */
  cable?: string;
  /** World points on the two bodies (snapped to their surfaces), and optionally the way the cable leaves. */
  fromPoint?: Vec3;
  toPoint?: Vec3;
  fromDir?: Vec3;
  toDir?: Vec3;
}

export interface RouteSummary {
  id: string;
  name: string;
  from: string;
  to: string;
  length: number;
  minBend: number;
  clips: number;
  notes: string[];
}

export interface RouteReport {
  routes: RouteSummary[];
  clips: string[];
  /** Set when a battery's wires now reach a motor: Run powers it from that battery. */
  connected?: { driver: string; battery: string };
}

const toLocal = (doc: Doc, body: string, p: Vec3, isDir = false): Vec3 => {
  const inv = worldMatrix(doc, body).invert();
  const v = new Vector3(...p);
  if (isDir) v.transformDirection(inv);
  else v.applyMatrix4(inv);
  return [Number(v.x.toFixed(4)), Number(v.y.toFixed(4)), Number(v.z.toFixed(4))];
};

export const toWorld = (doc: Doc, e: RouteEnd): { point: Vec3; dir: Vec3 } => {
  const m = worldMatrix(doc, e.body);
  return { point: v3(new Vector3(...e.at).applyMatrix4(m)), dir: v3(new Vector3(...e.dir).transformDirection(m)) };
};

/** Adds the cable body for a plan, its clips, and its tag. Returns its id. */
function addCable(doc: Doc, cable: CableType, plan: Plan, a: EndPoint, b: EndPoint, name: string, color: string, clips: ClipSpot[], shared: string[] = []): { id: string; clips: string[] } {
  const simple = simplify(plan.path, Math.min(0.05, cable.od * 0.03));
  const o = simple[0];
  const r3 = (v: number) => Number(v.toFixed(3));
  const id = newId(doc, 'sweep');
  const tag: RouteTag = {
    cable: cable.id,
    from: { body: a.body, at: toLocal(doc, a.body, a.point), dir: toLocal(doc, a.body, a.dir, true), ...(a.terminal ? { terminal: a.terminal } : {}) },
    to: { body: b.body, at: toLocal(doc, b.body, b.point), dir: toLocal(doc, b.body, b.dir, true), ...(b.terminal ? { terminal: b.terminal } : {}) },
    clips: [],
    length: fmt(plan.length, 1),
    minBend: fmt(plan.minBend, 1),
    notes: plan.notes,
  };
  const node: PartNode = {
    id, kind: 'part', shape: 'sweep',
    params: { diameter: cable.od, path: simple.map((p) => [r3(p[0] - o[0]), r3(p[1] - o[1]), r3(p[2] - o[2])] as Vec3) },
    name: uniqueName(doc, name),
    parent: null,
    position: [r3(o[0]), r3(o[1]), r3(o[2])],
    rotation: [0, 0, 0],
    visible: true,
    material: cable.kind === 'wire' ? 'copper_c110' : 'nylon_pa12',
    color,
    route: tag,
  };
  doc.nodes[id] = node;
  doc.order.push(id);
  const made = clips.map((c) => clipNode(doc, cable, c, 1, id));
  tag.clips = [...shared, ...made];
  return { id, clips: made };
}

/** Notes about supports, once the clips are chosen. */
function supportNotes(cable: CableType, gaps: number[]): string[] {
  const worst = Math.max(0, ...gaps);
  if (worst <= cable.span * 1.05) return [];
  return [`${fmt(worst, 0)} mm of it has nothing flat nearby to clip to (a ${cable.name} wants support every ${cable.span} mm). Add a bracket or a tie point there.`];
}

function endName(doc: Doc, e: EndPoint): string {
  const n = doc.nodes[e.body]?.name ?? 'a deleted body';
  return e.terminal ? `${n} (${e.terminal})` : n;
}

/** Routes one cable, or a red and black pair from a battery to a motor. */
export function routeCable(doc: Doc, engine: GeometryEngine, req: RouteRequest, skip: Set<string> = new Set()): RouteReport {
  const cable = cableType(req.cable ?? DEFAULT_CABLE);
  for (const id of [req.from, req.to]) {
    const n = getNode(doc, id);
    if (n.parent) throw new Error(`${n.name} is inside another body. Route to its top-level body.`);
  }
  if (req.from === req.to) throw new Error('Pick two different bodies to run a cable between.');
  const scene = routeScene(doc, engine, skip);
  // a cable cannot be fixed to a part that turns: wires go to its motor
  for (const k of ['from', 'to'] as const) {
    const e = stillEnd(scene.mech, doc, req[k], cable);
    if (e.body !== req[k]) {
      req = { ...req, [k]: e.body };
      if (k === 'from') { delete req.fromPoint; delete req.fromDir; } else { delete req.toPoint; delete req.toDir; }
    }
  }
  if (req.from === req.to) throw new Error('Both ends are on the same motor. Pick two different bodies to run a cable between.');
  const ta = cable.kind === 'wire' && !req.fromPoint ? terminalsOf(scene, doc, req.from) : null;
  const tb = cable.kind === 'wire' && !req.toPoint ? terminalsOf(scene, doc, req.to) : null;

  if (ta && tb && ta.kind !== tb.kind) {
    // a battery pack to a motor: + to +, - to -
    const [bat, drv] = ta.kind === 'battery' ? [ta, tb] : [tb, ta];
    const batteryId = ta.kind === 'battery' ? req.from : req.to;
    const driverId = ta.kind === 'battery' ? req.to : req.from;
    const red = planCable(scene, cable, bat.plus, drv.plus);
    const redSpots = clipSpots(scene, cable, red, new Set());
    const redClips = chooseClips(redSpots, red.length, cable.span);
    red.notes.push(...supportNotes(cable, redClips.gaps));
    const short = cable.name.replace(/ wire$/, '');
    const redMade = addCable(doc, cable, red, bat.plus, drv.plus, `Red wire (${short})`, '#d63a2f', redClips.chosen);
    addToScene(scene, doc, engine, redMade.id);
    const black = planCable(scene, cable, bat.minus, drv.minus);
    for (const c of redMade.clips) addToScene(scene, doc, engine, c);
    // clips of the red wire that the black one runs beside hold both
    const shared: string[] = [];
    const sharedAt: number[] = [];
    for (let i = 0; i < redClips.chosen.length; i++) {
      const spot = redClips.chosen[i];
      let best = Infinity, at = 0, sAcc = 0, bestP: Vec3 = black.path[0];
      for (let j = 0; j < black.path.length; j++) {
        if (j) sAcc += dist(black.path[j - 1], black.path[j]);
        const d = dist(black.path[j], spot.at);
        if (d < best) { best = d; at = sAcc; bestP = black.path[j]; }
      }
      if (best > 2 * cable.od + 3 || Math.abs(dot(sub(bestP, spot.at), spot.n)) > cable.od * 0.6) continue;
      const id = redMade.clips[i];
      const mid = mul(add(spot.at, bestP), 0.5);
      const both: ClipSpot = { ...spot, at: mid, d: spot.d + dot(sub(mid, spot.at), spot.n), hold: best / 2 + cable.od / 2 + 0.15 };
      deleteClip(doc, id);
      const nid = clipNode(doc, cable, both, 2, redMade.id);
      redMade.clips[i] = nid;
      const redTag = doc.nodes[redMade.id].route!;
      redTag.clips = redTag.clips.map((c) => (c === id ? nid : c));
      shared.push(nid);
      sharedAt.push(at);
    }
    const blackSpots = clipSpots(scene, cable, black, new Set([redMade.id, ...redMade.clips]));
    const blackClips = chooseClips(blackSpots, black.length, cable.span, sharedAt);
    black.notes.push(...supportNotes(cable, blackClips.gaps));
    const blackMade = addCable(doc, cable, black, bat.minus, drv.minus, `Black wire (${short})`, '#26292e', blackClips.chosen, shared);
    doc.nodes[redMade.id].route!.pair = blackMade.id;
    doc.nodes[blackMade.id].route!.pair = redMade.id;
    // Run now powers the motor from this battery
    doc.run ??= { drives: {}, loads: {} };
    doc.run.drives[driverId] = { ...(doc.run.drives[driverId] ?? {}), power: batteryId };
    const summary = (id: string, p: Plan, a: EndPoint, b: EndPoint): RouteSummary => ({
      id, name: doc.nodes[id].name, from: endName(doc, a), to: endName(doc, b), length: fmt(p.length), minBend: fmt(p.minBend), clips: doc.nodes[id].route!.clips.length, notes: p.notes,
    });
    return {
      routes: [summary(redMade.id, red, bat.plus, drv.plus), summary(blackMade.id, black, bat.minus, drv.minus)],
      clips: [...new Set([...redMade.clips, ...blackMade.clips])],
      connected: { driver: driverId, battery: batteryId },
    };
  }

  // one cable between two points
  const end = (body: string, point: Vec3 | undefined, dir: Vec3 | undefined, other: string, t: ReturnType<typeof terminalsOf>): EndPoint => {
    if (t) {
      // a single wire from a battery or motor: from its nearest terminal
      const toward = centreOf(scene, other);
      return dist(t.plus.point, toward) <= dist(t.minus.point, toward) ? t.plus : t.minus;
    }
    const p = point ? onSurface(scene, body, point) : onSurface(scene, body, centreOf(scene, other));
    return { body, point: p, dir: dir ? unit(dir) : outward(scene, body, p) };
  };
  const a = end(req.from, req.fromPoint, req.fromDir, req.to, ta);
  const b = end(req.to, req.toPoint, req.toDir, req.from, tb);
  const plan = planCable(scene, cable, a, b);
  const spots = clipSpots(scene, cable, plan, new Set());
  const picked = chooseClips(spots, plan.length, cable.span);
  plan.notes.push(...supportNotes(cable, picked.gaps));
  const name = cable.kind === 'wire' ? `Wire (${cable.name.replace(/ wire$/, '')})` : capital(cable.name);
  const made = addCable(doc, cable, plan, a, b, name, cable.kind === 'wire' ? '#d63a2f' : cable.color, picked.chosen);
  return {
    routes: [{ id: made.id, name: doc.nodes[made.id].name, from: endName(doc, a), to: endName(doc, b), length: fmt(plan.length), minBend: fmt(plan.minBend), clips: made.clips.length, notes: plan.notes }],
    clips: made.clips,
  };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function deleteClip(doc: Doc, id: string) {
  delete doc.nodes[id];
  doc.order = doc.order.filter((o) => o !== id);
}

/**
 * Where a cable end clicked on a body really goes. A part that turns cannot
 * hold a cable: a wire goes to the motor that drives it instead, and anything
 * else is refused.
 */
function stillEnd(mech: Mechanism | null, doc: Doc, id: string, cable: CableType): { body: string; note?: string } {
  const g = mech?.groups.find((x) => x.bodies.includes(id));
  if (!mech || !g) return { body: id };
  const name = doc.nodes[id]?.name ?? id;
  const driver = cable.kind === 'wire' ? g.drivers[0] ?? mech.groups.find((x) => x.train === g.train && x.drivers.length)?.drivers[0] : undefined;
  if (driver && doc.nodes[driver]) return { body: driver, note: `${name} turns, so the wire goes to ${doc.nodes[driver].name}, which drives it.` };
  throw new RouteError(`${name} turns, so a ${cable.name} cannot be fixed to it. Pick a part that stays still${cable.kind === 'wire' ? ', such as the motor' : ''}.`);
}

/** The body a cable clicked on `id` attaches to, and why it changed if it did. Throws for a turning part. */
export function cableEnd(doc: Doc, engine: GeometryEngine, id: string, cable: string): { body: string; note?: string } {
  let mech: Mechanism | null;
  try {
    mech = analyzeMechanism(doc, engine);
  } catch {
    return { body: id };
  }
  return stillEnd(mech, doc, id, cableType(cable));
}

/** A battery, motor, fan or servo: something with wire terminals. */
export function componentIsElectric(doc: Doc, id: string): boolean {
  return !!componentOf(doc, id)?.behaviour;
}

/** The cables routed between a battery's pack and a motor, by polarity. */
export function routedWires(doc: Doc, driver: string, batteries: string[]): { plus: boolean; minus: boolean } {
  const out = { plus: false, minus: false };
  for (const id of doc.order) {
    const t = doc.nodes[id]?.route;
    if (!t || !doc.nodes[id].visible) continue;
    for (const [x, y] of [[t.from, t.to], [t.to, t.from]] as const) {
      if (x.body === driver && x.terminal && batteries.includes(y.body) && y.terminal === x.terminal) {
        if (x.terminal === '+') out.plus = true;
        else out.minus = true;
      }
    }
  }
  return out;
}

/** True when either end of a route has moved since it was routed. */
export function routeIsStale(doc: Doc, id: string): boolean {
  const n = doc.nodes[id];
  const t = n?.route;
  if (!n || n.kind !== 'part' || n.shape !== 'sweep' || !t) return false;
  if (!doc.nodes[t.from.body] || !doc.nodes[t.to.body]) return true;
  const path = n.params.path ?? [];
  if (path.length < 2) return true;
  const m = worldMatrix(doc, id);
  const first = v3(new Vector3(...path[0]).applyMatrix4(m));
  const last = v3(new Vector3(...path[path.length - 1]).applyMatrix4(m));
  return dist(first, toWorld(doc, t.from).point) > 0.5 || dist(last, toWorld(doc, t.to).point) > 0.5;
}

/**
 * Routes a cable again, after parts moved or to change its type: the cable and
 * its clips are replaced (and the other wire of a pair, so the two stay together).
 */
export function rerouteCable(doc: Doc, engine: GeometryEngine, id: string, cable?: string): RouteReport {
  const n = getNode(doc, id);
  const t = n.route;
  if (!t) throw new Error(`${n.name} was not made by Route.`);
  const pair = t.pair && doc.nodes[t.pair]?.route ? t.pair : null;
  const ids = pair ? [id, pair] : [id];
  for (const x of ids) {
    const tag = doc.nodes[x].route!;
    if (!doc.nodes[tag.from.body] || !doc.nodes[tag.to.body]) throw new Error(`One end of ${doc.nodes[x].name} has been deleted, so it cannot be routed again.`);
  }
  const type = cable ?? t.cable;
  const remove = new Set<string>();
  for (const x of ids) {
    remove.add(x);
    for (const c of doc.nodes[x].route!.clips) remove.add(c);
  }
  const tag = structuredClone(t);
  const name = n.name;
  for (const x of remove) deleteClip(doc, x);
  let report: RouteReport;
  if (pair && tag.from.terminal && tag.to.terminal) {
    const battery = isBattery(doc, tag.from.body) ? tag.from.body : tag.to.body;
    const driver = battery === tag.from.body ? tag.to.body : tag.from.body;
    report = routeCable(doc, engine, { from: battery, to: driver, cable: type });
  } else {
    const a = toWorld(doc, tag.from), b = toWorld(doc, tag.to);
    report = routeCable(doc, engine, {
      from: tag.from.body, to: tag.to.body, cable: type,
      ...(tag.from.terminal ? {} : { fromPoint: a.point, fromDir: a.dir }),
      ...(tag.to.terminal ? {} : { toPoint: b.point, toDir: b.dir }),
    });
    // keep the name it was given
    const first = report.routes[0];
    if (first && !/^(Wire|Red wire|Black wire) \(/.test(name) && !CABLES.some((c) => capital(c.name) === name.replace(/ \d+$/, ''))) {
      doc.nodes[first.id].name = name;
      first.name = name;
    }
  }
  return report;
}

function isBattery(doc: Doc, id: string): boolean {
  return componentOf(doc, id)?.behaviour?.kind === 'battery';
}

/** One or two sentences about what Route did. */
export function routeSummary(doc: Doc, report: RouteReport): string {
  const rs = report.routes;
  if (!rs.length) return 'Nothing was routed.';
  const cable = cableType(doc.nodes[rs[0].id]?.route?.cable ?? DEFAULT_CABLE);
  const mm = (v: number) => `${Math.round(v)} mm`;
  const bends = rs.map((r) => r.minBend).filter((b) => b > 0);
  const tight = bends.length ? Math.min(...bends) : 0;
  const clips = report.clips.length;
  const what = rs.length === 2 ? `the red and black wires (${cable.name.replace(/ wire$/, '')}) from ${rs[0].from.replace(/ \(\+\)$/, '')} to ${rs[0].to.replace(/ \(\+\)$/, '')}`
    : `a ${cable.name} from ${rs[0].from} to ${rs[0].to}`;
  const lengths = rs.length === 2 ? `${mm(rs[0].length)} and ${mm(rs[1].length)} long` : `${mm(rs[0].length)} long`;
  const bend = tight ? `tightest bend ${fmt(tight)} mm radius (it allows ${cable.bend} mm)` : 'no bends';
  const unheld = rs.some((r) => r.notes.some((n) => /nothing flat nearby/.test(n)));
  const clipText = clips ? `${clips} clip${clips > 1 ? 's' : ''}` : unheld ? 'no clips' : 'no clips needed';
  let out = `Routed ${what}: ${lengths}, ${bend}, ${clipText}.`;
  if (report.connected) {
    const d = doc.nodes[report.connected.driver]?.name, b = doc.nodes[report.connected.battery]?.name;
    out += ` Run now powers ${d} from ${b}.`;
  }
  const notes = rs.reduce((n, r) => n + r.notes.length, 0);
  if (notes) out += ` ${notes === 1 ? 'One thing needs' : `${notes} things need`} a look.`;
  return out;
}
