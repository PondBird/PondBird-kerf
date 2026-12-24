/**
 * Push/pull: drag a face along its normal.
 *
 * When the face is the end of a simple shape (a box side, the top of a cylinder,
 * a gear face, the floor of a pocket cut by a box...), the drag changes that
 * shape's length and moves it so the opposite face stays put. Any other flat face
 * is extruded: a new prism with the face's outline is joined on (pulling out) or
 * cut away (pushing in).
 *
 * Round faces work too: the wall of a hole, the side of a cylinder, tube, cone or
 * ball, the bore of a gear and the round end of a slot. Dragging one changes the
 * diameter (or, for a slot end, the length) of the part it belongs to.
 *
 * A cut that comes out through the face being dragged moves with it, so it stays
 * open: a hole drilled through stays through, a pocket stays open at the top,
 * and a part sliced in two keeps its sliced shape however far its face is pulled.
 */
import { Matrix4, Vector3, Euler, MathUtils } from 'three';
import type { GeometryEngine } from './kernel';
import type { Doc, HoleFit, HoleHead, PartNode, ShapeParams, ShapeType, Vec2, Vec3 } from './types';
import { addPart, combine, getNode, localMatrix, patternInstances, updateNode, worldMatrix } from './doc';
import { CUSTOM_HOLE, HOLE_TABLE, holeGeometry } from './holes';
import type { PlanarFace } from '../sim/faces';

type Axis = 0 | 1 | 2;

/** Which parameter sets the size along each local axis, for shapes whose end faces are flat. */
const AXIS_PARAM: Partial<Record<ShapeType, Partial<Record<Axis, keyof ShapeParams>>>> = {
  box: { 0: 'width', 1: 'depth', 2: 'height' },
  cylinder: { 2: 'height' },
  tube: { 2: 'height' },
  cone: { 2: 'height' },
  slot: { 1: 'width', 2: 'height' },
  hole: { 2: 'depth' },
  gear: { 2: 'thickness' },
  extrude: { 2: 'height' },
  sheet: { 2: 'width' },
};

const PARAM_LABEL: Partial<Record<keyof ShapeParams, string>> = {
  width: 'Width', depth: 'Depth', height: 'Height', thickness: 'Thickness',
};

/** Smallest size a drag can leave, in mm. */
export const MIN_SIZE = 0.1;
/** Extrusions overlap the body by this much so the boolean has no coplanar faces. */
const OVERLAP = 0.01;
const PLANE_TOL = 0.02;

export type PushPull =
  | {
    kind: 'resize';
    bodyId: string;
    partId: string;
    partName: string;
    param: keyof ShapeParams;
    label: string;
    start: number;
    /** +1 when pulling the face outward makes the part longer (it adds material); -1 for a cutting tool. */
    sign: 1 | -1;
    startPos: Vec3;
    /** Unit vector in the part's parent frame along which its centre moves. */
    shift: Vec3;
    /** How much the parameter changes per mm the face moves: 2 for a diameter, -2 for an inner diameter. Unset: 1. */
    rate?: number;
    /** Other parameters that change with it, such as a cone's top diameter. */
    linked?: { param: keyof ShapeParams; start: number; rate: number }[];
    /**
     * A hole's wall. A plain hole takes any diameter; one with a counterbore or
     * countersink steps through screw sizes, matching its bore or its head.
     */
    hole?: { mode: 'custom' | 'screw' | 'head'; fit: HoleFit; head: HoleHead; depth: number };
    /** World direction the face moves in, when it is not the flat face's normal (a round face moves along its radius). */
    axis?: Vec3;
    /** A round face: its triangles in the body's frame, to highlight it, and a key that names it. */
    round?: { key: string; tris: number[] };
    /** Cutters that come out through the face: their ends move with it, so the cuts stay open. */
    follow?: Follow[];
  }
  | {
    kind: 'extrude';
    bodyId: string;
    bodyName: string;
    points: Vec2[];
    holes: Vec2[][];
    /** World frame of the face: origin on the face, Z along its outward normal. */
    origin: Vec3;
    rotation: Vec3;
    normal: Vec3;
    material: string;
  };

/**
 * Works out what dragging this face does. `face` is in the body's local frame
 * (as planarFaces returns it); `hit` is the world point under the pointer.
 * With `extrude`, always adds a new extrusion instead of resizing.
 */
export function findPushPull(doc: Doc, engine: GeometryEngine, bodyId: string, face: PlanarFace, hit: Vector3, opts: { extrude?: boolean } = {}): PushPull | null {
  const body = doc.nodes[bodyId];
  if (!body) return null;
  const B = worldMatrix(doc, bodyId);
  const normalW = face.normal.clone().transformDirection(B);
  if (!opts.extrude) {
    const r = findResize(doc, engine, bodyId, normalW, hit);
    if (r) {
      if (r.sign > 0) {
        const follow = followers(doc, engine, r.partId, normalW, hit);
        if (follow.length) r.follow = follow;
      }
      return r;
    }
  }
  const hitLocal = hit.clone().applyMatrix4(B.clone().invert());
  const outline = faceOutline(face.tris, face.normal, hitLocal);
  if (!outline) return null;
  const frameLocal = new Matrix4().makeBasis(outline.u, outline.v, face.normal).setPosition(outline.origin);
  const frameW = B.clone().multiply(frameLocal);
  const pos = new Vector3().setFromMatrixPosition(frameW);
  const e = new Euler().setFromRotationMatrix(new Matrix4().extractRotation(frameW), 'XYZ');
  const c = (v: number, d = 6) => { const x = Number(v.toFixed(d)); return Object.is(x, -0) ? 0 : x; };
  return {
    kind: 'extrude',
    bodyId,
    bodyName: body.name,
    points: outline.outer,
    holes: outline.holes,
    origin: [c(pos.x), c(pos.y), c(pos.z)],
    rotation: [c(e.x * MathUtils.RAD2DEG, 4), c(e.y * MathUtils.RAD2DEG, 4), c(e.z * MathUtils.RAD2DEG, 4)],
    normal: [normalW.x, normalW.y, normalW.z],
    material: body.material,
  };
}

/** The simple part whose end face lies on the body's face at `hit` (world), and which parameter sets its size there. */
export function findResize(doc: Doc, engine: GeometryEngine, bodyId: string, normalW: Vector3, hit: Vector3): (PushPull & { kind: 'resize' }) | null {
  // every placement of every simple part in the body, including each copy in a pattern
  const placements: { id: string; M: Matrix4 }[] = [];
  const walk = (id: string, parent: Matrix4) => {
    const n = doc.nodes[id];
    if (!n || placements.length > 4000) return;
    const M = parent.clone().multiply(localMatrix(n));
    if (n.kind === 'part') { if (AXIS_PARAM[n.shape]) placements.push({ id, M }); return; }
    if (n.kind === 'combine') { for (const c of n.children) walk(c, M); return; }
    if (n.pattern.type === 'places') return; // each is sized and bent on its own
    for (const inst of patternInstances(n.pattern)) for (const c of n.children) walk(c, M.clone().multiply(inst));
  };
  walk(bodyId, new Matrix4());

  let best: (PushPull & { kind: 'resize' }) | null = null;
  for (const { id, M } of placements) {
    const n = getNode(doc, id);
    if (n.kind !== 'part') continue;
    const solid = engine.localSolid(doc, id);
    if (!solid) continue;
    const bb = solid.boundingBox();
    const inv = M.clone().invert();
    const p = hit.clone().applyMatrix4(inv);
    const nl = normalW.clone().transformDirection(inv);
    const pa = [p.x, p.y, p.z], na = [nl.x, nl.y, nl.z];
    for (const [k, param] of Object.entries(AXIS_PARAM[n.shape]!) as [string, keyof ShapeParams][]) {
      const ax = Number(k) as Axis;
      if (Math.abs(na[ax]) < 0.999) continue;
      const inside = [0, 1, 2].every((j) => j === ax || (pa[j] >= bb.min[j] - PLANE_TOL && pa[j] <= bb.max[j] + PLANE_TOL));
      if (!inside) continue;
      for (const side of [1, -1] as const) {
        const plane = side > 0 ? bb.max[ax] : bb.min[ax];
        if (Math.abs(pa[ax] - plane) > PLANE_TOL) continue;
        // the part's face points along side·axis; the body's face along na
        const sign: 1 | -1 = side * Math.sign(na[ax]) > 0 ? 1 : -1;
        const start = n.params[param] as number | undefined;
        if (typeof start !== 'number') continue;
        const dir = new Vector3(ax === 0 ? side : 0, ax === 1 ? side : 0, ax === 2 ? side : 0)
          .applyMatrix4(new Matrix4().extractRotation(localMatrix(n)));
        const cand: PushPull & { kind: 'resize' } = {
          kind: 'resize', bodyId, partId: id, partName: n.name, param,
          label: n.shape === 'hole' && param === 'depth' ? 'Hole depth' : PARAM_LABEL[param] ?? param,
          start, sign, startPos: [...n.position], shift: [dir.x, dir.y, dir.z],
        };
        // a face that adds material wins over a cutting tool's face on the same plane
        if (!best || (best.sign < 0 && sign > 0)) best = cand;
      }
    }
  }
  return best;
}

/** A cutter whose end moves with the dragged face: the parameter that sets its length along the drag. */
export interface Follow {
  partId: string;
  param: keyof ShapeParams;
  start: number;
  startPos: Vec3;
  /** Unit vector in the part's parent frame, along the drag. */
  shift: Vec3;
}

/** Cones change their taper when they get longer, so they do not follow. */
const FOLLOWS = new Set<ShapeType>(['box', 'cylinder', 'tube', 'slot', 'hole', 'gear', 'extrude']);

/**
 * The cutters that come out through the plane of the face at `hit` (world),
 * normal `dir`: the tools cut from the body that `partId` is in (and, for an
 * Intersect, the other bodies it is kept inside), lying along the drag. When the
 * face moves, so do their ends, or what they cut away would come back as the part grows.
 */
export function followers(doc: Doc, engine: GeometryEngine, partId: string, dir: Vector3, hit: Vector3): Follow[] {
  const out: Follow[] = [];
  const D = dir.clone().normalize();
  const plane = hit.dot(D);
  const collect = (id: string) => {
    const n = doc.nodes[id];
    if (!n) return;
    if (n.kind !== 'part') {
      if (n.kind === 'pattern' || n.op === 'union') for (const c of n.children) collect(c);
      else if (n.children[0]) collect(n.children[0]);
      return;
    }
    if (!FOLLOWS.has(n.shape)) return;
    const M = worldMatrix(doc, id);
    const local = D.clone().transformDirection(M.clone().invert());
    const la = [local.x, local.y, local.z];
    const entry = Object.entries(AXIS_PARAM[n.shape] ?? {}).find(([k]) => Math.abs(la[Number(k)]) > 0.999);
    if (!entry) return;
    const ax = Number(entry[0]) as Axis, param = entry[1] as keyof ShapeParams;
    const start = n.params[param];
    if (typeof start !== 'number') return;
    const solid = engine.localSolid(doc, id);
    if (!solid) return;
    const bb = solid.boundingBox();
    const side = Math.sign(la[ax]) as 1 | -1;
    const at = (end: number) => {
      const p = [0, 1, 2].map((j) => (j === ax ? end : (bb.min[j] + bb.max[j]) / 2));
      return new Vector3(p[0], p[1], p[2]).applyMatrix4(M).dot(D);
    };
    const near = at(side > 0 ? bb.max[ax] : bb.min[ax]), far = at(side > 0 ? bb.min[ax] : bb.max[ax]);
    // it comes out through the face (or ends flush with it), from inside the body
    if (near < plane - PLANE_TOL || far >= plane - PLANE_TOL) return;
    const s = new Vector3(ax === 0 ? side : 0, ax === 1 ? side : 0, ax === 2 ? side : 0)
      .applyMatrix4(new Matrix4().extractRotation(localMatrix(n)));
    out.push({ partId: id, param, start, startPos: [...n.position], shift: [s.x, s.y, s.z] });
  };
  // up through the bodies it is part of: the cutters of each, while it is on the side that is kept
  let child = partId;
  let parent = doc.nodes[partId]?.parent ?? null;
  while (parent) {
    const g = doc.nodes[parent];
    if (!g || g.kind !== 'combine') break;
    if (g.op === 'subtract') {
      if (g.children[0] !== child) break;
      for (const c of g.children.slice(1)) collect(c);
    } else if (g.op === 'intersect') {
      for (const c of g.children) if (c !== child) collect(c);
    }
    child = parent;
    parent = g.parent;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Round faces
// ---------------------------------------------------------------------------

/** Shapes with round faces that a drag can resize. */
const ROUND_SHAPES = new Set<ShapeType>(['cylinder', 'tube', 'cone', 'sphere', 'torus', 'slot', 'hole', 'gear']);

type Resize = PushPull & { kind: 'resize' };

/** A round face of one part, in the part's own frame. */
interface RoundFace {
  param: keyof ShapeParams;
  label: string;
  start: number;
  rate: number;
  /** Out of the part's material, at the point picked. */
  normal: Vector3;
  /** The way the face moves, out of the part's material. Unset: along the normal. */
  axis?: Vector3;
  /** The way the part's centre moves as it grows (a slot end), so the far end stays put. */
  shift?: Vector3;
  linked?: Resize['linked'];
  hole?: Resize['hole'];
  /** How far the point is from the true surface, in mm. */
  miss: number;
  name: string;
  /** The face as a surface turned about a line along Z through `centre`; `profile(e)` is its [radius, z] outline grown by e mm. */
  surface: { centre: Vec2; theta: [number, number]; profile: (e: number) => Vec2[] };
}

const near = (x: number, a: number, b: number, t = 0.05) => x >= Math.min(a, b) - t && x <= Math.max(a, b) + t;

/** The round face of `n` that the point `p` lies on, with the body's normal there `nl` (both in the part's frame). */
function roundFaceAt(n: PartNode, p: Vector3, nl: Vector3): RoundFace | null {
  const P = n.params;
  const rho = Math.hypot(p.x, p.y);
  const radial = rho > 1e-9 ? new Vector3(p.x / rho, p.y / rho, 0) : null;
  const found: RoundFace[] = [];
  const add = (f: RoundFace) => { if (Math.abs(nl.dot(f.normal)) > 0.95) found.push(f); };
  /**
   * A wall turned about Z whose radius runs from r0 at z0 to r1 at z1. `inward`: the
   * part's material is inside the radius (a tube's bore), so its outward normal points at the axis.
   */
  const wall = (r0: number, z0: number, r1: number, z1: number, inward: boolean, f: Omit<RoundFace, 'normal' | 'miss' | 'surface' | 'rate'> & { rate: number }) => {
    if (!radial || !near(p.z, z0, z1)) return;
    const k = (r1 - r0) / (z1 - z0);
    const g = Math.hypot(1, k);
    const r = r0 + k * (p.z - z0);
    const miss = Math.abs(rho - r) / g;
    if (miss > Math.max(0.05, Math.max(r0, r1) * 0.02)) return;
    const out = radial.clone().addScaledVector(new Vector3(0, 0, 1), -k).normalize();
    if (inward) out.negate();
    const grow = inward ? -g : g;
    add({
      ...f, normal: out, miss,
      surface: { centre: [0, 0], theta: [0, 360], profile: (e) => [[r0 + grow * e, z0], [r1 + grow * e, z1]] },
    });
  };
  switch (n.shape) {
    case 'cylinder': {
      const d = P.diameter!, h = P.height!, w = P.wall ?? 0;
      wall(d / 2, -h / 2, d / 2, h / 2, false, { name: 'side', param: 'diameter', label: 'Diameter', start: d, rate: 2 });
      if (w > 0) {
        const ih = P.open_top ? h - w + 1 : h - 2 * w;
        const zc = P.open_top ? (w + 1) / 2 : 0;
        const lo = Math.max(-h / 2, zc - ih / 2), hi = Math.min(h / 2, zc + ih / 2);
        wall(d / 2 - w, lo, d / 2 - w, hi, true, { name: 'inside', param: 'wall', label: 'Wall', start: w, rate: 1 });
      }
      break;
    }
    case 'tube': {
      const h = P.height!, D = P.outer_diameter!, d = P.inner_diameter!;
      wall(D / 2, -h / 2, D / 2, h / 2, false, { name: 'outside', param: 'outer_diameter', label: 'Outer diameter', start: D, rate: 2 });
      wall(d / 2, -h / 2, d / 2, h / 2, true, { name: 'inside', param: 'inner_diameter', label: 'Inner diameter', start: d, rate: -2 });
      break;
    }
    case 'gear': {
      const b = P.bore_diameter ?? 0, t = P.thickness!;
      if (b > 0) wall(b / 2, -t / 2, b / 2, t / 2, true, { name: 'bore', param: 'bore_diameter', label: 'Bore', start: b, rate: -2 });
      break;
    }
    case 'cone': {
      const h = P.height!, rb = P.bottom_diameter! / 2, rt = P.top_diameter! / 2;
      // growing the side by e widens it by e·g at every height; a pointed end stays pointed
      const g = Math.hypot(1, (rt - rb) / h);
      const main: keyof ShapeParams = rb > 0 ? 'bottom_diameter' : 'top_diameter';
      const other: keyof ShapeParams = main === 'bottom_diameter' ? 'top_diameter' : 'bottom_diameter';
      const otherStart = (other === 'top_diameter' ? rt : rb) * 2;
      wall(rb, -h / 2, rt, h / 2, false, {
        name: 'side', param: main, label: main === 'bottom_diameter' ? 'Bottom diameter' : 'Top diameter',
        start: (main === 'bottom_diameter' ? rb : rt) * 2, rate: 2 * g,
        linked: otherStart > 0 ? [{ param: other, start: otherStart, rate: 2 * g }] : undefined,
      });
      break;
    }
    case 'hole': {
      let g;
      try { g = holeGeometry(P.size, P.fit, P.head, P.diameter); } catch { return null; }
      const depth = P.depth!, top = depth / 2, bot = -depth / 2, step = top - g.headDepth;
      const hole = { fit: P.fit ?? 'normal', head: g.head, depth } as const;
      wall(g.diameter / 2, bot, g.diameter / 2, step, false, {
        name: 'wall', param: 'diameter', label: 'Hole diameter', start: g.diameter, rate: 2,
        hole: { ...hole, mode: g.head === 'none' ? 'custom' : 'screw' },
      });
      if (g.head === 'counterbore') {
        wall(g.headDiameter / 2, step, g.headDiameter / 2, top, false, {
          name: 'head', param: 'diameter', label: 'Counterbore', start: g.headDiameter, rate: 2, hole: { ...hole, mode: 'head' },
        });
      } else if (g.head === 'countersink') {
        wall(g.diameter / 2, step, g.headDiameter / 2, top, false, {
          name: 'head', param: 'diameter', label: 'Countersink', start: g.headDiameter, rate: 2 * Math.SQRT2, hole: { ...hole, mode: 'head' },
        });
      }
      break;
    }
    case 'sphere': {
      const r = P.diameter! / 2, d = p.length();
      if (d < 1e-9 || Math.abs(d - r) > Math.max(0.05, r * 0.02)) break;
      add({
        name: 'surface', param: 'diameter', label: 'Diameter', start: r * 2, rate: 2,
        normal: p.clone().divideScalar(d), miss: Math.abs(d - r),
        surface: { centre: [0, 0], theta: [0, 360], profile: (e) => arc(0, 0, r + e, -90, 90) },
      });
      break;
    }
    case 'torus': {
      const R = P.major_diameter! / 2, rm = P.minor_diameter! / 2;
      if (!radial) break;
      const qx = rho - R, qz = p.z, q = Math.hypot(qx, qz);
      if (q < 1e-9 || Math.abs(q - rm) > Math.max(0.05, rm * 0.02)) break;
      add({
        name: 'surface', param: 'minor_diameter', label: 'Thickness', start: rm * 2, rate: 2,
        normal: radial.clone().multiplyScalar(qx / q).add(new Vector3(0, 0, qz / q)), miss: Math.abs(q - rm),
        surface: { centre: [0, 0], theta: [0, 360], profile: (e) => arc(R, 0, rm + e, 0, 360) },
      });
      break;
    }
    case 'slot': {
      const w = P.width!, L = P.length!, h = P.height!, r = w / 2, off = (L - w) / 2;
      if (!near(p.z, -h / 2, h / 2)) break;
      for (const side of [1, -1]) {
        const dx = p.x - side * off;
        if (dx * side < -0.05) continue;
        const q = Math.hypot(dx, p.y);
        if (q < 1e-9 || Math.abs(q - r) > Math.max(0.05, r * 0.02)) continue;
        const dir = new Vector3(side, 0, 0);
        add({
          name: side > 0 ? 'end +x' : 'end -x', param: 'length', label: 'Length', start: L, rate: 1,
          normal: new Vector3(dx / q, p.y / q, 0), axis: dir, shift: dir, miss: Math.abs(q - r),
          surface: { centre: [side * off, 0], theta: side > 0 ? [-90, 90] : [90, 270], profile: (e) => [[r + e, -h / 2], [r + e, h / 2]] },
        });
      }
      break;
    }
  }
  found.sort((a, b) => a.miss - b.miss);
  return found[0] ?? null;
}

/** Points on a circle in the [radius, z] plane, from angle a0 to a1 in degrees. */
function arc(cx: number, cz: number, r: number, a0: number, a1: number): Vec2[] {
  const n = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 6));
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = MathUtils.degToRad(a0 + ((a1 - a0) * i) / n);
    return [cx + r * Math.cos(a), cz + r * Math.sin(a)] as Vec2;
  });
}

/**
 * The round face of a simple part under the pointer: `hit` is the world point, `normalW`
 * the body's outward normal there. Dragging it changes the part's diameter (a slot end: its length).
 */
export function findRound(doc: Doc, engine: GeometryEngine, bodyId: string, hit: Vector3, normalW: Vector3): Resize | null {
  const body = doc.nodes[bodyId];
  if (!body) return null;
  const bodyW = worldMatrix(doc, bodyId);
  const toBody = bodyW.clone().invert();
  const placements: { id: string; M: Matrix4 }[] = [];
  const walk = (id: string, parent: Matrix4) => {
    const n = doc.nodes[id];
    if (!n || placements.length > 4000) return;
    const M = parent.clone().multiply(localMatrix(n));
    if (n.kind === 'part') { if (ROUND_SHAPES.has(n.shape)) placements.push({ id, M }); return; }
    if (n.kind === 'combine') { for (const c of n.children) walk(c, M); return; }
    if (n.pattern.type === 'places') return;
    for (const inst of patternInstances(n.pattern)) for (const c of n.children) walk(c, M.clone().multiply(inst));
  };
  walk(bodyId, bodyW.clone().multiply(localMatrix(body).invert()));

  let best: (Resize & { miss: number }) | null = null;
  for (const { id, M } of placements) {
    const n = getNode(doc, id);
    if (n.kind !== 'part') continue;
    const inv = M.clone().invert();
    const f = roundFaceAt(n, hit.clone().applyMatrix4(inv), normalW.clone().transformDirection(inv));
    if (!f) continue;
    const sign: 1 | -1 = normalW.clone().transformDirection(inv).dot(f.normal) > 0 ? 1 : -1;
    // the drag runs out of the body's material, whichever way the part's material lies
    const axis = (f.axis ?? f.normal).clone().transformDirection(M).multiplyScalar(sign);
    const shift = f.shift ? f.shift.clone().applyMatrix4(new Matrix4().extractRotation(localMatrix(n))) : new Vector3();
    if (best && (best.sign > sign || (best.sign === sign && best.miss <= f.miss))) continue;
    best = {
      kind: 'resize', bodyId, partId: id, partName: n.name, param: f.param, label: f.label,
      start: f.start, sign, rate: f.rate, linked: f.linked, hole: f.hole,
      startPos: [...n.position], shift: [shift.x, shift.y, shift.z],
      axis: [axis.x, axis.y, axis.z],
      round: { key: `${id}:${f.name}:${M.elements.map((v) => v.toFixed(3)).join(',')}`, tris: surfaceTris(f, sign, toBody.clone().multiply(M), engine.localSolid(doc, bodyId)?.boundingBox(), M, bodyW) },
      miss: f.miss,
    };
  }
  if (!best) return null;
  const { miss: _miss, ...pp } = best;
  void _miss;
  return pp;
}

/**
 * Triangles of a round face in the body's frame, lifted a hair off the surface on the
 * body's outside so the highlight is not hidden by the facets. Clipped to the body's
 * height range, so a cutter that pokes out of a plate is not drawn in the air.
 */
function surfaceTris(f: RoundFace, sign: 1 | -1, toBodyFrame: Matrix4, bodyBox: { min: ArrayLike<number>; max: ArrayLike<number> } | undefined, M: Matrix4, bodyW: Matrix4): number[] {
  const radius = Math.max(...f.surface.profile(0).map(([r]) => Math.abs(r)), 1);
  const lift = sign * Math.max(0.03, radius * 0.004);
  let zmin = -Infinity, zmax = Infinity;
  if (bodyBox) {
    // the body's box corners, in the part's frame
    const toPart = M.clone().invert().multiply(bodyW);
    const zs: number[] = [];
    for (const x of [bodyBox.min[0], bodyBox.max[0]]) for (const y of [bodyBox.min[1], bodyBox.max[1]]) for (const z of [bodyBox.min[2], bodyBox.max[2]]) {
      zs.push(new Vector3(x, y, z).applyMatrix4(toPart).z);
    }
    zmin = Math.min(...zs);
    zmax = Math.max(...zs);
  }
  const prof = f.surface.profile(lift);
  const [t0, t1] = f.surface.theta;
  const steps = Math.max(8, Math.ceil(Math.abs(t1 - t0) / 5));
  const [cx, cy] = f.surface.centre;
  const at = (r: number, z: number, i: number) => {
    const a = MathUtils.degToRad(t0 + ((t1 - t0) * i) / steps);
    return new Vector3(cx + r * Math.cos(a), cy + r * Math.sin(a), z).applyMatrix4(toBodyFrame);
  };
  const out: number[] = [];
  for (let k = 0; k + 1 < prof.length; k++) {
    let [ra, za] = prof[k], [rb, zb] = prof[k + 1];
    // clip the profile piece to the body's height range
    const lo = Math.max(zmin, Math.min(za, zb)), hi = Math.min(zmax, Math.max(za, zb));
    if (hi < lo) continue;
    if (Math.abs(zb - za) > 1e-9) {
      const lerp = (z: number) => ra + ((rb - ra) * (z - za)) / (zb - za);
      const [ca, cb] = za < zb ? [lo, hi] : [hi, lo];
      [ra, rb] = [lerp(ca), lerp(cb)];
      [za, zb] = [ca, cb];
    }
    for (let i = 0; i < steps; i++) {
      const a0 = at(ra, za, i), a1 = at(ra, za, i + 1), b0 = at(rb, zb, i), b1 = at(rb, zb, i + 1);
      for (const v of [a0, a1, b1, a0, b1, b0]) out.push(v.x, v.y, v.z);
    }
  }
  return out;
}

/** The size a resize drag of `distance` mm leaves, before any screw-size step. */
function resized(pp: PushPull & { kind: 'resize' }, distance: number): number {
  return Math.max(MIN_SIZE, pp.start + pp.sign * (pp.rate ?? 1) * distance);
}

/**
 * Snaps a drag so the size it leaves is a whole number of `step` mm (a 46.5 mm part
 * steps to 47, 48...), and returns the distance that gives it. Holes that step
 * through screw sizes are not snapped.
 */
export function snapPushPull(pp: PushPull, raw: number, step: number): number {
  const r = (v: number) => Number(v.toFixed(4));
  if (pp.kind !== 'resize') return r(Math.round(raw / step) * step);
  if (pp.hole && pp.hole.mode !== 'custom') return r(raw);
  const k = pp.sign * (pp.rate ?? 1);
  const size = Math.round((pp.start + k * raw) / step) * step;
  return r((size - pp.start) / k);
}

/** Changes `doc` to show the face moved by `distance` mm along its outward normal. */
export function applyPushPull(doc: Doc, pp: PushPull, distance: number): void {
  if (pp.kind === 'resize') {
    const value = resized(pp, distance);
    const n = getNode(doc, pp.partId);
    if (pp.hole) {
      const screw = pp.hole.mode === 'custom' ? null : nearestScrew(pp.hole, value);
      updateNode(doc, pp.partId, {
        params: screw ? { size: screw.size } : { size: CUSTOM_HOLE, diameter: round(value) },
        name: holeName(n.name, screw ? screw.size : null, screw ? screw.diameter : round(value)),
      });
      return;
    }
    const grow = value - pp.start;
    const params: Partial<ShapeParams> = { [pp.param]: round(value) };
    for (const l of pp.linked ?? []) params[l.param] = round(Math.max(MIN_SIZE, l.start + pp.sign * l.rate * distance)) as never;
    updateNode(doc, pp.partId, { params });
    n.position = pp.startPos.map((v, i) => round(v + pp.shift[i] * grow / 2)) as Vec3;
    // the cuts that come out through the face move with it
    for (const f of pp.follow ?? []) {
      const c = doc.nodes[f.partId];
      if (!c || c.kind !== 'part') continue;
      const v = Math.max(MIN_SIZE, f.start + pp.sign * grow);
      updateNode(doc, f.partId, { params: { [f.param]: round(v) } });
      c.position = f.startPos.map((x, i) => round(x + f.shift[i] * (v - f.start) / 2)) as Vec3;
    }
    return;
  }
  if (Math.abs(distance) < MIN_SIZE / 2) return;
  const out = distance > 0;
  const height = Math.abs(distance) + OVERLAP;
  // the prism runs from just inside the face to the dragged position
  const mid = out ? (distance - OVERLAP) / 2 : (distance + OVERLAP) / 2;
  const centre = pp.origin.map((v, i) => round(v + pp.normal[i] * mid)) as Vec3;
  const part = addPart(doc, {
    shape: 'extrude', name: out ? 'Extrusion' : 'Pocket', material: pp.material,
    params: { points: pp.points, holes: pp.holes.length ? pp.holes : undefined, height: round(height) },
    position: centre, rotation: pp.rotation,
  });
  combine(doc, out ? 'union' : 'subtract', pp.bodyId, [part], `${pp.bodyName} ${out ? 'extruded' : 'pocketed'}`);
}

/**
 * A hole's name after its size changes. Names Kerf made ("Ø30 mm hole", "M5 clearance
 * hole", "M5 hole (Ø5.5 mm)") follow the new size; a name someone typed is kept.
 */
export function holeName(name: string, size: string | null, diameter: number): string {
  const tail = / \d+$/.exec(name)?.[0] ?? '';
  const base = name.slice(0, name.length - tail.length);
  if (/^Ø[\d.]+ mm hole$/.test(base) || (!size && /^M[\d.]+ (clearance |tapped )?hole\b/.test(base))) {
    return size ? `${size} hole (Ø${fmt(diameter)} mm)${tail}` : `Ø${fmt(diameter)} mm hole${tail}`;
  }
  if (size && /^M[\d.]+ /.test(base)) return base.replace(/^M[\d.]+/, size).replace(/\(Ø[\d.]+ mm\)/, `(Ø${fmt(diameter)} mm)`) + tail;
  return name;
}

/** The screw size whose bore (or, for `head`, whose counterbore or countersink) is nearest `target` mm across. */
function nearestScrew(h: NonNullable<(PushPull & { kind: 'resize' })['hole']>, target: number): { size: string; diameter: number } {
  let best = { size: '', diameter: 0 }, bestD = Infinity;
  for (const spec of HOLE_TABLE) {
    let g;
    try { g = holeGeometry(spec.size, h.fit, h.head); } catch { continue; }
    if (g.headDepth >= h.depth) continue;
    const d = h.mode === 'head' ? g.headDiameter : g.diameter;
    if (Math.abs(d - target) < bestD - 1e-9) { bestD = Math.abs(d - target); best = { size: spec.size, diameter: d }; }
  }
  return best;
}

/** Short text for the drag label, such as "Height 46 mm"; with `done`, a sentence for the status bar. */
export function pushPullLabel(pp: PushPull, distance: number, done = false): string {
  if (pp.kind === 'resize') {
    if (pp.hole && pp.hole.mode !== 'custom') {
      const s = nearestScrew(pp.hole, resized(pp, distance));
      const what = pp.hole.mode === 'head' ? `${pp.hole.head} ${fmt(s.diameter)} mm` : `${fmt(s.diameter)} mm`;
      return done ? `${pp.partName}: now a hole for ${s.size} (${what})` : `Hole for ${s.size} (${what})`;
    }
    const size = `${fmt(resized(pp, distance))} mm`;
    return done ? `${pp.partName}: ${pp.label.toLowerCase()} is now ${size}` : `${pp.label} ${size}`;
  }
  if (Math.abs(distance) < MIN_SIZE / 2) return 'Drag to extrude';
  if (done) return distance > 0 ? `Extruded the face by ${fmt(distance)} mm` : `Cut a pocket ${fmt(-distance)} mm deep`;
  return distance > 0 ? `Extrude ${fmt(distance)} mm` : `Pocket ${fmt(-distance)} mm deep`;
}

/** Makes `draft` a copy of `start` again (used to redraw a drag from where it began). */
export function resetDoc(draft: Doc, start: Doc): void {
  const fresh = structuredClone(start);
  for (const k of Object.keys(draft)) if (!(k in fresh)) delete (draft as unknown as Record<string, unknown>)[k];
  Object.assign(draft, fresh);
}

const round = (v: number) => {
  const x = Number(v.toFixed(4));
  return Object.is(x, -0) ? 0 : x;
};
const fmt = (v: number) => String(Number(v.toFixed(2)));

// ---------------------------------------------------------------------------
// Face outline
// ---------------------------------------------------------------------------

/**
 * The outline of the connected part of a flat face that contains `at`, as 2D
 * loops in a frame on the face: the outer boundary and any holes.
 */
export function faceOutline(tris: number[], normal: Vector3, at: Vector3): { origin: Vector3; u: Vector3; v: Vector3; outer: Vec2[]; holes: Vec2[][] } | null {
  const n = normal.clone().normalize();
  const ref = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
  const u = ref.sub(n.clone().multiplyScalar(n.dot(ref))).normalize();
  const v = new Vector3().crossVectors(n, u);

  // shared corners, merged by position
  const index = new Map<string, number>();
  const pts: Vector3[] = [];
  const tri: [number, number, number][] = [];
  const key = (x: number, y: number, z: number) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  for (let i = 0; i < tris.length; i += 9) {
    const ids = [0, 1, 2].map((c) => {
      const x = tris[i + c * 3], y = tris[i + c * 3 + 1], z = tris[i + c * 3 + 2];
      const k = key(x, y, z);
      let id = index.get(k);
      if (id === undefined) { id = pts.length; pts.push(new Vector3(x, y, z)); index.set(k, id); }
      return id;
    }) as [number, number, number];
    if (ids[0] !== ids[1] && ids[1] !== ids[2] && ids[0] !== ids[2]) tri.push(ids);
  }
  if (!tri.length) return null;
  const uv = pts.map((p) => [p.dot(u), p.dot(v)] as Vec2);

  // connected pieces: triangles sharing an edge
  const parent = tri.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const edgeOwner = new Map<string, number>();
  const ek = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  tri.forEach((t, i) => {
    for (let e = 0; e < 3; e++) {
      const k = ek(t[e], t[(e + 1) % 3]);
      const o = edgeOwner.get(k);
      if (o === undefined) edgeOwner.set(k, i);
      else parent[find(o)] = find(i);
    }
  });
  const q: Vec2 = [at.dot(u), at.dot(v)];
  const hitTri = tri.findIndex(([a, b, c]) => inTriangle(q, uv[a], uv[b], uv[c]));
  const piece = find(hitTri >= 0 ? hitTri : nearestTriangle(q, tri, uv));
  const mine = tri.filter((_, i) => find(i) === piece);

  // boundary: edges used by one triangle only, kept in the triangles' winding
  const count = new Map<string, number>();
  for (const t of mine) for (let e = 0; e < 3; e++) { const k = ek(t[e], t[(e + 1) % 3]); count.set(k, (count.get(k) ?? 0) + 1); }
  const next = new Map<number, number[]>();
  for (const t of mine) {
    for (let e = 0; e < 3; e++) {
      const a = t[e], b = t[(e + 1) % 3];
      if (count.get(ek(a, b)) !== 1) continue;
      if (!next.has(a)) next.set(a, []);
      next.get(a)!.push(b);
    }
  }
  const loops: Vec2[][] = [];
  for (const startV of [...next.keys()]) {
    while (next.get(startV)?.length) {
      const loop: number[] = [startV];
      let cur = next.get(startV)!.pop()!;
      let guard = 0;
      while (cur !== startV && guard++ < 100000) {
        loop.push(cur);
        const outs = next.get(cur);
        if (!outs?.length) break;
        cur = outs.pop()!;
      }
      if (cur === startV && loop.length >= 3) loops.push(simplify(loop.map((i) => uv[i])));
    }
  }
  const real = loops.filter((l) => l.length >= 3 && Math.abs(area(l)) > 1e-6);
  if (!real.length) return null;

  // centre the outline on the face so the part's origin sits in the middle of it
  real.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  const outer = real[0];
  const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length;
  const cy = outer.reduce((s, p) => s + p[1], 0) / outer.length;
  const plane = n.dot(pts[mine[0][0]]);
  const origin = u.clone().multiplyScalar(cx).addScaledVector(v, cy).addScaledVector(n, plane);
  const shift = (l: Vec2[]) => l.map(([x, y]) => [round(x - cx), round(y - cy)] as Vec2);
  return { origin, u, v, outer: shift(outer), holes: real.slice(1).map(shift) };
}

function area(l: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < l.length; i++) {
    const [x1, y1] = l[i], [x2, y2] = l[(i + 1) % l.length];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

/** Drops corners that lie on a straight edge. */
function simplify(l: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < l.length; i++) {
    const a = l[(i - 1 + l.length) % l.length], b = l[i], c = l[(i + 1) % l.length];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (len > 0 && Math.abs(cross) / len < 1e-6) continue;
    out.push(b);
  }
  return out;
}

function inTriangle(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const s = (p1: Vec2, p2: Vec2, p3: Vec2) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const d1 = s(p, a, b), d2 = s(p, b, c), d3 = s(p, c, a);
  const neg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9;
  const pos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
  return !(neg && pos);
}

function nearestTriangle(p: Vec2, tri: [number, number, number][], uv: Vec2[]): number {
  let best = 0, bestD = Infinity;
  tri.forEach(([a, b, c], i) => {
    const cx = (uv[a][0] + uv[b][0] + uv[c][0]) / 3, cy = (uv[a][1] + uv[b][1] + uv[c][1]) / 3;
    const d = Math.hypot(cx - p[0], cy - p[1]);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}
