import type { CrossSection, Manifold, ManifoldToplevel, Mat4, Vec2 as MVec2 } from 'manifold-3d';
import Module from 'manifold-3d';
import { Matrix4 } from 'three';
import type { Doc, DocNode, PartNode, Vec2 } from './types';
import { getNode, localMatrix, patternInstances, worldMatrix } from './doc';
import { holeGeometry } from './holes';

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

export function buildPart(node: PartNode): Manifold {
  const { Manifold: M, CrossSection: CS } = kernel();
  const p = node.params;
  return scratch((keep) => {
    switch (node.shape) {
      case 'box': {
        const w = p.width!, d = p.depth!, h = p.height!;
        const er = p.edge_radius ?? 0;
        const cr = p.corner_radius ?? 0;
        if (er > 0) {
          const pts: [number, number, number][] = [];
          for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
            pts.push([sx * (w / 2 - er), sy * (d / 2 - er), sz * (h / 2 - er)]);
          }
          const spheres = pts.map((c) => keep(keep(M.sphere(er)).translate(c)));
          return M.hull(spheres);
        }
        if (cr > 0) {
          const sq = keep(CS.square([w - 2 * cr, d - 2 * cr], true));
          const rounded = keep(sq.offset(cr, 'Round'));
          return rounded.extrude(h, 0, 0, [1, 1], true);
        }
        return M.cube([w, d, h], true);
      }
      case 'cylinder':
        return M.cylinder(p.height!, p.diameter! / 2, p.diameter! / 2, undefined, true);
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
        const g = holeGeometry(p.size, p.fit, p.head);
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
        const cs = keep(new CS(contours, 'EvenOdd'));
        if (cs.area() <= 1e-9) throw new Error('The profile has no area. Check that points trace a closed outline without crossing itself.');
        return cs.extrude(p.height!, 0, 0, [1, 1], true);
      }
      case 'revolve': {
        const cs = keep(new CS([p.points! as MVec2[]], 'EvenOdd'));
        if (cs.area() <= 1e-9) throw new Error('The profile has no area. Use [radius, z] points that trace a closed outline.');
        return cs.revolve(undefined, p.angle ?? 360);
      }
    }
  });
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
      key = n.kind === 'combine' ? `combine:${n.op}(${kids.join('|')})` : `pattern:${JSON.stringify(n.pattern)}(${kids.join('|')})`;
    }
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
        if (n.op === 'subtract') return M.difference([target, ...validTools]);
        return M.intersection([target, ...validTools]);
      }
      const solids = placed.filter((p): p is Manifold => !!p);
      if (solids.length === 0) throw new Error('Nothing to pattern.');
      const base = solids.length === 1 ? solids[0] : keep(M.union(solids));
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

  dispose(): void {
    for (const m of this.cache.values()) m?.delete();
    this.cache.clear();
    this.cacheErr.clear();
  }
}
