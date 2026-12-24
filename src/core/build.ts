/**
 * One-step building operations behind the beginner tools: drill a hole into a
 * face, raise or cut a drawn outline, round a body's edges by a simple rule
 * ("every edge", "the top edges"), add a gear that meshes with another, and
 * connect two bodies by the round features that suit each other best.
 *
 * Each runs inside an edit: it changes the document it is given.
 */
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Raycaster, Vector3 } from 'three';
import type { Doc, EdgeMod, HoleFit, HoleHead, PartNode, SheetSide, Vec2, Vec3 } from './types';
import { bentSheet, cleanLine } from './bends';
import { addPart, combine, cutInto, decompose, deleteNodes, duplicate, getNode, setWorldTransform, topLevelOf, worldMatrix } from './doc';
import type { GeometryEngine } from './kernel';
import { curvedAnchor, curvedTooBig, findEdges, sharpTooBig } from './edges';
import { CHAINS, chainPulleys, chainWidth, layChain, type ChainWheel } from './chain';
import { sprocketOf } from './components';
import { CUSTOM_HOLE, holeGeometry } from './holes';
import { axisRoom, connect, isRotor, radialDistance, roundFeatures, type BoxSource, type ConnectResult, type Fit, type RoundFeature } from './features';

const V = (v: Vec3) => new Vector3(v[0], v[1], v[2]);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** A matrix whose +Z is `n`, with +X along `x` (or any direction at right angles to n). */
export function frameFor(origin: Vector3, n: Vector3, x?: Vector3): Matrix4 {
  const Z = n.clone().normalize();
  let X = x ? x.clone().addScaledVector(Z, -x.dot(Z)) : new Vector3();
  if (X.lengthSq() < 1e-9) {
    const ref = Math.abs(Z.x) > 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    X = ref.addScaledVector(Z, -ref.dot(Z));
  }
  X.normalize();
  const Y = new Vector3().crossVectors(Z, X);
  return new Matrix4().makeBasis(X, Y, Z).setPosition(origin);
}

/** Places a new top-level node at a world frame. */
function place(doc: Doc, id: string, m: Matrix4) {
  const t = decompose(m);
  setWorldTransform(doc, id, t.position.map(r4) as Vec3, t.rotation);
}

export { cutInto } from './doc';

/** The triangles of a solid, for ray casts. */
function meshOf(engine: GeometryEngine, doc: Doc, id: string): Mesh | null {
  const m = engine.worldSolid(doc, id);
  if (!m) return null;
  try {
    const mesh = m.getMesh();
    const pos: number[] = [];
    for (let i = 0; i < mesh.triVerts.length; i++) {
      const v = mesh.triVerts[i] * mesh.numProp;
      pos.push(mesh.vertProperties[v], mesh.vertProperties[v + 1], mesh.vertProperties[v + 2]);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return new Mesh(g, new MeshBasicMaterial({ side: DoubleSide }));
  } finally {
    m.delete();
  }
}

/**
 * How thick a body is under a point on its surface, going straight in
 * (against the outward normal) to where the ray comes out again.
 */
export function thicknessAt(engine: GeometryEngine, doc: Doc, body: string, point: Vec3, normal: Vec3): number | null {
  const mesh = meshOf(engine, doc, body);
  if (!mesh) return null;
  try {
    const n = V(normal).normalize();
    const start = V(point).addScaledVector(n, 0.02);
    const dir = n.clone().negate();
    const hits = new Raycaster(start, dir).intersectObject(mesh, false);
    // the first place the ray leaves the material, past the surface it went in at
    for (const h of hits) {
      if (h.distance < 0.1 || !h.face) continue;
      const fn = h.face.normal.clone();
      if (fn.dot(dir) > 0.05) return h.distance - 0.02;
    }
    return null;
  } finally {
    mesh.geometry.dispose();
    (mesh.material as MeshBasicMaterial).dispose();
  }
}

export interface DrillSpec {
  body: string;
  /** Where on the surface, and the surface's outward normal, in world space. */
  point: Vec3;
  normal: Vec3;
  /** A metric size (M3, M4…) or CUSTOM with `diameter`. */
  size: string;
  diameter?: number;
  fit?: HoleFit;
  head?: HoleHead;
  /** A depth in mm, or 'through' to come out the other side. */
  depth: number | 'through';
}

export interface DrillResult {
  hole: string;
  body: string;
  depth: number;
  message: string;
}

/** Drills a hole into a body's face and cuts it, in one step. */
export function drillHole(doc: Doc, engine: GeometryEngine, spec: DrillSpec): DrillResult {
  const body = topLevelOf(doc, spec.body);
  const fit = spec.fit ?? 'normal';
  const head = spec.head ?? 'none';
  const g = holeGeometry(spec.size, fit, head, spec.diameter);
  const n = V(spec.normal).normalize();
  let depth: number;
  if (spec.depth === 'through') {
    const t = thicknessAt(engine, doc, body, spec.point, spec.normal);
    if (t === null) throw new Error('Could not find the other side of the part there. Give the hole a depth instead.');
    depth = t;
  } else {
    if (!(spec.depth > 0)) throw new Error('The hole needs a depth greater than 0.');
    depth = spec.depth;
  }
  if (g.headDepth >= depth - 0.2 && head !== 'none') throw new Error(`The part is only ${fmt(depth)} mm thick there: too thin for a ${head}. Choose no head, or a smaller screw.`);
  // a plain hole pokes out a little at both ends so no skin is left; a counterbore or
  // countersink starts at the surface so its depth is right
  const over = head === 'none' ? 0.5 : 0;
  const under = spec.depth === 'through' ? 0.5 : 0;
  const top = V(spec.point).addScaledVector(n, over);
  const length = over + depth + under;
  const centre = top.clone().addScaledVector(n, -length / 2);
  const params = { size: spec.size, fit, head, depth: r4(length), ...(spec.size === CUSTOM_HOLE ? { diameter: spec.diameter } : {}) };
  const hole = addPart(doc, { shape: 'hole', params });
  place(doc, hole, frameFor(centre, n));
  const result = cutInto(doc, body, [hole]);
  const what = spec.size === CUSTOM_HOLE ? `Ø${fmt(g.diameter)} mm hole` : `${spec.size} hole (Ø${fmt(g.diameter)} mm)`;
  const how = spec.depth === 'through' ? `through ${fmt(depth)} mm` : `${fmt(depth)} mm deep`;
  return { hole, body: result, depth, message: `Drilled a ${what} ${how} into ${getNode(doc, result).name}.` };
}

export interface OutlineSpec {
  /** The sketch plane: a point on it, its normal (the way a raised outline grows) and the drawing's X direction. */
  origin: Vec3;
  normal: Vec3;
  xAxis: Vec3;
  /** The outline in plane coordinates, mm. */
  points: Vec2[];
  height: number;
  /** Raise it as a new body, or cut it into `body`. */
  mode: 'add' | 'cut';
  body?: string;
  corner_radius?: number;
  name?: string;
  /** A drawn rectangle or circle becomes a box or cylinder, so its sizes stay editable. */
  as?: 'rect' | 'circle';
}

/** Turns a drawn outline into a solid: raised from the plane, or cut into the body it was drawn on. */
export function buildOutline(doc: Doc, spec: OutlineSpec): { id: string; body: string | null } {
  if (spec.points.length < 3) throw new Error('An outline needs at least 3 points.');
  if (!(spec.height > 0)) throw new Error('The height must be greater than 0.');
  // the part's origin at the middle of the outline, so its sizes read naturally
  const xs = spec.points.map((p) => p[0]), ys = spec.points.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const points = spec.points.map(([x, y]) => [r4(x - cx), r4(y - cy)] as Vec2);
  const frame = frameFor(V(spec.origin), V(spec.normal), V(spec.xAxis));
  const X = new Vector3().setFromMatrixColumn(frame, 0), Y = new Vector3().setFromMatrixColumn(frame, 1), Z = new Vector3().setFromMatrixColumn(frame, 2);
  const cut = spec.mode === 'cut';
  if (cut && !spec.body) throw new Error('Draw on a part to cut the outline into it.');
  const height = cut ? spec.height + 0.5 : spec.height;
  // raised: from the plane up; cut: from just above the surface down into the part
  const mid = cut ? (0.5 - spec.height) / 2 : spec.height / 2;
  const origin = V(spec.origin).addScaledVector(X, cx).addScaledVector(Y, cy).addScaledVector(Z, mid);
  frame.setPosition(origin);
  const w = r4(Math.max(...xs) - Math.min(...xs)), d = r4(Math.max(...ys) - Math.min(...ys));
  const name = spec.name ?? (cut ? 'Pocket' : 'Drawn shape');
  const id = spec.as === 'rect'
    ? addPart(doc, { shape: 'box', name, params: { width: w, depth: d, height: r4(height), corner_radius: Math.max(0, Math.min(spec.corner_radius ?? 0, Math.min(w, d) / 2 - 0.01)) } })
    : spec.as === 'circle'
      ? addPart(doc, { shape: 'cylinder', name, params: { diameter: r4((w + d) / 2), height: r4(height) } })
      : addPart(doc, {
        shape: 'extrude', name,
        params: { points, holes: [], height: r4(height), corner_radius: spec.corner_radius ?? 0, wall: 0, open_top: false },
      });
  place(doc, id, frame);
  if (cut) return { id, body: cutInto(doc, topLevelOf(doc, spec.body!), [id]) };
  return { id, body: null };
}

export interface SheetSpec {
  /** The sketch plane: a point on it, its normal (the way the sheet's width goes) and the drawing's X direction. */
  origin: Vec3;
  normal: Vec3;
  xAxis: Vec3;
  /** The line it follows, seen from its edge, in plane coordinates, mm. */
  line: Vec2[];
  thickness: number;
  width: number;
  side: SheetSide;
  /** The inside radius of the bend at each point between the ends. */
  radii: number[];
  mode: 'add' | 'cut';
  body?: string;
  name?: string;
}

/** A drawn line as a sheet of metal bent along it, or the same shape cut into the body it was drawn on. */
export function buildSheet(doc: Doc, spec: SheetSpec): { id: string; body: string | null } {
  if (spec.line.length < 2) throw new Error('A bent sheet needs a line with at least 2 points.');
  if (!(spec.width > 0)) throw new Error('The width must be greater than 0.');
  const { line, radii } = cleanLine(spec.line, spec.radii);
  const s = bentSheet(line, spec.thickness, spec.side, radii);
  if (s.problem) throw new Error(s.problem);
  // the part's origin in the middle of it
  const xs = s.outline.map((p) => p[0]), ys = s.outline.map((p) => p[1]);
  const cx = r4((Math.min(...xs) + Math.max(...xs)) / 2), cy = r4((Math.min(...ys) + Math.max(...ys)) / 2);
  const frame = frameFor(V(spec.origin), V(spec.normal), V(spec.xAxis));
  const X = new Vector3().setFromMatrixColumn(frame, 0), Y = new Vector3().setFromMatrixColumn(frame, 1), Z = new Vector3().setFromMatrixColumn(frame, 2);
  const cut = spec.mode === 'cut';
  if (cut && !spec.body) throw new Error('Draw on a part to cut the line into it.');
  frame.setPosition(V(spec.origin).addScaledVector(X, cx).addScaledVector(Y, cy).addScaledVector(Z, cut ? (0.5 - spec.width) / 2 : spec.width / 2));
  const id = addPart(doc, {
    shape: 'sheet', name: spec.name ?? (cut ? 'Bent slot' : 'Bent sheet'),
    params: {
      line: line.map(([x, y]) => [r4(x - cx), r4(y - cy)] as Vec2), thickness: spec.thickness, side: spec.side,
      width: r4(cut ? spec.width + 0.5 : spec.width), bend_radius: radii[0] ?? 0, bend_radii: radii,
    },
  });
  place(doc, id, frame);
  return { id, body: cut ? cutInto(doc, topLevelOf(doc, spec.body!), [id]) : null };
}

export interface SliceSpec {
  /** The sketch plane: a point on it, its normal and the drawing's X direction. */
  origin: Vec3;
  normal: Vec3;
  xAxis: Vec3;
  /** In plane coordinates, mm: a line or curve (open), or an outline, rectangle or circle (closed). */
  points: Vec2[];
  closed: boolean;
  /** The bodies to slice first. If it crosses none of them, any visible body it crosses is sliced. */
  bodies?: string[];
}

export interface SliceResult {
  /** Each body that was cut, by name, and its two pieces. */
  sliced: { name: string; pieces: [string, string] }[];
}

/** Bodies that can be sliced: shown, top-level, and not a hole cutter or a cable. */
function sliceable(doc: Doc): string[] {
  return doc.order.filter((id) => {
    const n = doc.nodes[id];
    if (!n || n.visible === false || n.route) return false;
    return !(n.kind === 'part' && n.shape === 'hole');
  });
}

/**
 * Cuts bodies in two along a drawn line or shape, straight through them at right
 * angles to the plane it was drawn on. An open line or curve is carried straight
 * on past its ends, so it splits everything it crosses into the part on one side
 * and the part on the other. A closed outline, rectangle or circle cuts out what
 * is inside it from what is outside. Each piece is a body of its own, made from
 * the original and a cutter, so its sizes stay editable.
 */
export function sliceBodies(doc: Doc, engine: GeometryEngine, spec: SliceSpec): SliceResult {
  const pts = spec.points.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-6);
  if (spec.closed ? pts.length < 3 : pts.length < 2) throw new Error(spec.closed ? 'A slice shape needs at least 3 points.' : 'A slice line needs at least 2 points.');
  const frame = frameFor(V(spec.origin), V(spec.normal), V(spec.xAxis));
  const O = V(spec.origin);
  const X = new Vector3().setFromMatrixColumn(frame, 0), Y = new Vector3().setFromMatrixColumn(frame, 1), Z = new Vector3().setFromMatrixColumn(frame, 2);

  // where each body is, in the drawing's terms
  type Box = { u: [number, number]; v: [number, number]; w: [number, number] };
  const boxes = new Map<string, Box>();
  const boxOf = (id: string): Box | null => {
    if (boxes.has(id)) return boxes.get(id)!;
    const s = engine.worldSolid(doc, id);
    if (!s) return null;
    try {
      if (s.isEmpty()) return null;
      const b = s.boundingBox();
      const box: Box = { u: [Infinity, -Infinity], v: [Infinity, -Infinity], w: [Infinity, -Infinity] };
      for (let k = 0; k < 8; k++) {
        const c = new Vector3(k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]).sub(O);
        for (const [ax, A] of [['u', X], ['v', Y], ['w', Z]] as const) {
          const t = c.dot(A);
          box[ax][0] = Math.min(box[ax][0], t);
          box[ax][1] = Math.max(box[ax][1], t);
        }
      }
      boxes.set(id, box);
      return box;
    } finally {
      s.delete();
    }
  };

  const preferred = [...new Set((spec.bodies ?? []).filter((b) => doc.nodes[b]).map((b) => topLevelOf(doc, b)))];
  const all = sliceable(doc);
  const tryOn = (ids: string[]): SliceResult | null => {
    const found = ids.filter((id) => boxOf(id));
    if (!found.length) return null;
    // the cutter reaches right through all of them, and well past their sides
    const span = { u: [Infinity, -Infinity], v: [Infinity, -Infinity], w: [Infinity, -Infinity] };
    for (const id of found) {
      const b = boxOf(id)!;
      for (const ax of ['u', 'v', 'w'] as const) { span[ax][0] = Math.min(span[ax][0], b[ax][0]); span[ax][1] = Math.max(span[ax][1], b[ax][1]); }
    }
    for (const p of pts) { span.u[0] = Math.min(span.u[0], p[0]); span.u[1] = Math.max(span.u[1], p[0]); span.v[0] = Math.min(span.v[0], p[1]); span.v[1] = Math.max(span.v[1], p[1]); }
    const reach = 2 * Math.hypot(span.u[1] - span.u[0], span.v[1] - span.v[0]) + 20;
    const region = spec.closed ? pts.map((p) => new Vector3(p[0], p[1], 0)) : sideOf(pts, reach);
    const xs = region.map((p) => p.x), ys = region.map((p) => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const height = span.w[1] - span.w[0] + 2;
    const tool = addPart(doc, {
      shape: 'extrude', name: 'Slice',
      params: { points: region.map((p) => [r4(p.x - cx), r4(p.y - cy)] as Vec2), holes: [], height: r4(height), corner_radius: 0, wall: 0, open_top: false },
    });
    place(doc, tool, frameFor(O.clone().addScaledVector(X, cx).addScaledVector(Y, cy).addScaledVector(Z, (span.w[0] + span.w[1]) / 2), Z, X));
    const cutter = engine.worldSolid(doc, tool);
    const out: SliceResult = { sliced: [] };
    try {
      if (!cutter || cutter.isEmpty()) throw new Error('That line makes no shape to slice with. Draw across the part.');
      for (const id of found) {
        const s = engine.worldSolid(doc, id);
        if (!s) continue;
        let inside = 0, outside = 0, whole = 0;
        try {
          whole = s.volume();
          const a = s.intersect(cutter), b = s.subtract(cutter);
          inside = a.volume();
          outside = b.volume();
          a.delete();
          b.delete();
        } finally {
          s.delete();
        }
        const tiny = Math.max(1e-3, whole * 1e-5);
        if (inside < tiny || outside < tiny) continue;
        const name = getNode(doc, id).name;
        // a piece cut again goes on numbering: Plate (piece 3), Plate (piece 4)
        const base = name.replace(/ \(piece \d+\)$/, '');
        const names = new Set(Object.values(doc.nodes).map((n) => n.name));
        const next = () => { let k = 1; while (names.has(`${base} (piece ${k})`)) k++; names.add(`${base} (piece ${k})`); return `${base} (piece ${k})`; };
        const copy = duplicate(doc, id);
        const t1 = duplicate(doc, tool), t2 = duplicate(doc, tool);
        const p1 = combine(doc, 'intersect', id, [t1], next());
        const p2 = combine(doc, 'subtract', copy, [t2], next());
        out.sliced.push({ name, pieces: [p1, p2] });
      }
    } finally {
      cutter?.delete();
      deleteNodes(doc, [tool]);
    }
    return out.sliced.length ? out : null;
  };
  const res = (preferred.length ? tryOn(preferred) : null) ?? tryOn(all.filter((id) => !preferred.includes(id)));
  if (!res) {
    throw new Error(spec.closed
      ? 'The shape does not cut through any part: draw it so that it crosses a part, or lies inside it.'
      : 'The line does not cross any part: draw it right across the part you want to cut in two.');
  }
  return res;
}

/**
 * Everything on one side of an open line, as an outline: the line is carried
 * straight on from both ends by `reach`, and the outline closes round the
 * left of the line joining those two far ends.
 */
function sideOf(pts: Vec2[], reach: number): Vector3[] {
  const P = pts.map((p) => new Vector3(p[0], p[1], 0));
  const n = P.length;
  const d0 = P[0].clone().sub(P[1]).normalize(), dn = P[n - 1].clone().sub(P[n - 2]).normalize();
  const E0 = P[0].clone().addScaledVector(d0, reach), En = P[n - 1].clone().addScaledVector(dn, reach);
  const chord = En.clone().sub(E0);
  if (chord.lengthSq() < 1e-9) chord.copy(d0).negate();
  chord.normalize();
  const left = new Vector3(-chord.y, chord.x, 0);
  const ring = [E0, ...P, En, En.clone().addScaledVector(left, 2 * reach), E0.clone().addScaledVector(left, 2 * reach)];
  return ring;
}

export interface SpinSpec {
  /** The sketch plane: a point on it, its normal and the drawing's X direction. */
  origin: Vec3;
  normal: Vec3;
  xAxis: Vec3;
  /** Half a side view, in plane coordinates, mm, with the axis it turns about on its left. */
  points: Vec2[];
  name?: string;
}

/**
 * Spins a drawn side view into a round part, like turning it on a lathe. Drawn on
 * a level surface (the ground, the top of a part) it stands up from where it was
 * drawn: the drawing's Y becomes the height and it turns about the upright line
 * through its left-most point. Drawn on an upright plane (a front or side view, the
 * side of a part) it turns about the line along the drawing's Y through its
 * left-most point and rests against the plane rather than half inside it.
 */
export function buildSpun(doc: Doc, spec: SpinSpec): { id: string } {
  if (spec.points.length < 3) throw new Error('A side view needs at least 3 points.');
  const us = spec.points.map((p) => p[0]), vs = spec.points.map((p) => p[1]);
  const axis = Math.min(...us), base = Math.min(...vs);
  const radius = Math.max(...us) - axis;
  if (!(radius > 0.05)) throw new Error('Draw the side view to the right of where it turns: it has no width to spin.');
  const N = V(spec.normal).normalize();
  const X = V(spec.xAxis).addScaledVector(N, -V(spec.xAxis).dot(N)).normalize();
  const Y = new Vector3().crossVectors(N, X);
  const level = Math.abs(N.z) > 0.9;
  // the part's own Z is the axis it turns about, its X the drawing's X
  const origin = V(spec.origin).addScaledVector(X, axis).addScaledVector(level ? new Vector3() : Y, base).addScaledVector(N, level ? 0 : radius);
  const id = addPart(doc, {
    shape: 'revolve',
    name: spec.name ?? 'Spun shape',
    params: { points: spec.points.map(([u, v]) => [r4(Math.max(0, u - axis)), r4(v - base)] as Vec2), angle: 360 },
  });
  place(doc, id, frameFor(level ? origin.addScaledVector(Y, base) : origin, level ? N : Y, X));
  return { id };
}

// ---------------------------------------------------------------------------
// Belts
// ---------------------------------------------------------------------------

export interface BeltSpec {
  /** The bodies it goes round: rollers, pulleys, wheels, a motor's shaft. */
  bodies: string[];
  /** Across the belt, mm. Default: the stretch the rollers share along their axles. */
  width?: number;
  thickness?: number;
  name?: string;
  material?: string;
}

/** How far out a belt sits on a round feature: a shaft's radius, a gear's tooth tips. */
function runRadius(f: RoundFeature): number {
  return f.kind === 'gear' ? f.radius + (f.gear?.module ?? 0) : f.radius;
}

/**
 * The round surface of a body a belt runs on: its biggest roller, pulley, wheel
 * or gear, or for a motor its shaft.
 */
export function pulleyOf(doc: Doc, body: string): RoundFeature | null {
  const s = sprocketOf(doc, body);
  if (s) {
    const t = CHAINS[s.chain].tooth / 2, z = new Vector3(0, 0, 1).transformDirection(s.frame), o = new Vector3().setFromMatrixPosition(s.frame);
    return { node: body, body: topLevelOf(doc, body), origin: [o.x, o.y, o.z], dir: [z.x, z.y, z.z], kind: 'gear', t0: -t, t1: t, radius: s.r, gear: { module: 0, teeth: s.teeth }, label: `${s.teeth}-tooth ${s.chain} sprocket ${doc.nodes[body]?.name ?? ''}` };
  }
  const all = roundFeatures(doc, body).filter((f) => f.kind === 'shaft' || f.kind === 'gear');
  const turning = all.filter((f) => isRotor(doc, f.node));
  const pick = turning.length ? turning : all;
  return pick.sort((a, b) => runRadius(b) - runRadius(a))[0] ?? null;
}

/** The circles on the outside of a group of circles, in order anticlockwise. */
function hullOrder<T extends { x: number; y: number; r: number }>(circles: T[]): T[] {
  const pts: { x: number; y: number; c: number }[] = [];
  circles.forEach((c, i) => {
    for (let k = 0; k < 90; k++) {
      const a = (k / 90) * Math.PI * 2;
      pts.push({ x: c.x + c.r * Math.cos(a), y: c.y + c.r * Math.sin(a), c: i });
    }
  });
  pts.sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: typeof pts[0], a: typeof pts[0], b: typeof pts[0]) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: typeof pts = [], upper: typeof pts = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  const order: number[] = [];
  for (const p of hull) if (order[order.length - 1] !== p.c) order.push(p.c);
  while (order.length > 1 && order[0] === order[order.length - 1]) order.pop();
  // a circle met twice round the hull (it cannot be, for circles that do not overlap) is kept once
  return [...new Set(order)].map((i) => circles[i]);
}

/**
 * Wraps a belt round two or more round parts whose axles are parallel: a
 * rubber band whose inside rests on each of them, as wide as the stretch they
 * share along their axles. Run and Simulate then turn them together, and the
 * belt carries what sits on it. Parts inside the loop are left out (the belt
 * does not touch them); their ids come back in `left`.
 */
export function buildBelt(doc: Doc, spec: BeltSpec): { id: string; left: string[]; notes: string[] } {
  const ids = [...new Set(spec.bodies.filter((b) => doc.nodes[b]).map((b) => topLevelOf(doc, b)))];
  if (ids.length < 2) throw new Error('Select two or more round parts for the belt to go round: rollers, pulleys, wheels or a motor.');
  const name = (id: string) => doc.nodes[id]?.name ?? id;
  const ps = ids.map((id) => {
    const f = pulleyOf(doc, id);
    if (!f) throw new Error(`${name(id)} has nothing round for a belt to run on. Use rollers, pulleys, wheels or a motor's shaft.`);
    return { id, f, r: runRadius(f) };
  });
  // sprockets take a roller chain, and only one that fits their teeth
  const teeth = ps.map((p) => sprocketOf(doc, p.id)), chain = teeth.find((s) => s)?.chain;
  if (chain) {
    const odd = teeth.findIndex((s) => s?.chain !== chain);
    if (odd >= 0) {
      const of = ps[teeth.findIndex((s) => s?.chain === chain)];
      throw new Error(teeth[odd] ? `${name(of.id)} is for ${chain} chain and ${name(ps[odd].id)} for ${teeth[odd]!.chain}: one chain cannot run on both. Give them the same chain.`
        : `${name(of.id)} is a sprocket for ${chain} chain, but ${name(ps[odd].id)} is not a sprocket, so the chain cannot run on it. Use the sprocket component for every wheel the chain goes round.`);
    }
  }
  const Z = V(ps[0].f.dir).normalize();
  for (const p of ps.slice(1)) {
    if (Math.abs(V(p.f.dir).dot(Z)) < 0.999) throw new Error(`${name(p.id)} turns about a different direction from ${name(ps[0].id)}, so one belt cannot go round both. Turn them so their axles are parallel.`);
  }
  const O = V(ps[0].f.origin);
  // along the axles: the stretch every roller covers
  let lo = -Infinity, hi = Infinity;
  for (const p of ps) {
    const o = V(p.f.origin).sub(O).dot(Z), s = V(p.f.dir).dot(Z);
    const a = o + p.f.t0 * s, b = o + p.f.t1 * s;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  if (chain) {
    const at = ps.map((p) => V(p.f.origin).sub(O).dot(Z)), off = Math.max(...at) - Math.min(...at);
    if (off > 1.5) throw new Error(`The sprockets are ${fmt(off)} mm out of line along their shafts, so the chain would run off. Put the middle of their teeth in one plane.`);
  }
  if (hi - lo < 1) throw new Error('The rollers are not side by side along their axles, so a belt cannot sit on all of them. Move them into line first (Align can centre them).');
  const width = spec.width ?? r4(hi - lo);
  // across: each roller's centre in the belt's plane
  const flat = (p: Vector3) => { const v = p.clone().sub(O); return v.addScaledVector(Z, -v.dot(Z)); };
  const toward = ps.slice(1).map((p) => flat(V(p.f.origin))).find((v) => v.length() > 1e-6);
  if (!toward) throw new Error('The rollers are on the same axle. A belt needs rollers side by side, apart from each other.');
  const X = toward.normalize();
  const Y = new Vector3().crossVectors(Z, X);
  const circles = ps.map((p) => { const v = flat(V(p.f.origin)); return { id: p.id, x: v.dot(X), y: v.dot(Y), r: p.r }; });
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const [a, b] = [circles[i], circles[j]];
      if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + 0.5) throw new Error(`${name(a.id)} and ${name(b.id)} touch or overlap. Move them apart so a belt can run between them.`);
    }
  }
  const loop = hullOrder(circles);
  const left = circles.filter((c) => !loop.includes(c)).map((c) => c.id);
  if (chain) {
    const c = CHAINS[chain];
    const wheels: ChainWheel[] = loop.map((p) => {
      const s = teeth[ps.findIndex((q) => q.id === p.id)]!, x = new Vector3(1, 0, 0).transformDirection(s.frame);
      return { x: p.x, y: p.y, teeth: s.teeth, gap: Math.atan2(x.dot(Y), x.dot(X)) };
    });
    const laid = layChain(chain, wheels), links = laid.rollers.length;
    const id = addPart(doc, {
      shape: 'belt',
      name: spec.name ?? 'Chain',
      params: { pulleys: chainPulleys(chain, wheels), width: chainWidth(c), thickness: c.plate, chain, rollers: laid.rollers },
      material: spec.material ?? 'steel_1018',
    }, true);
    place(doc, id, frameFor(O.clone().addScaledVector(Z, (lo + hi) / 2), Z, X));
    const by = laid.wants === undefined ? 0 : laid.wants - laid.apart!;
    const notes = [`${doc.nodes[id].name}: ${links} links of ${chain} roller chain, ${Math.round(links * c.pitch)} mm long.${laid.wants === undefined ? '' : ` Its sprockets are ${fmt(laid.apart!)} mm apart; that many links run at the right tension with them ${fmt(laid.wants)} mm apart${Math.abs(by) < 0.5 ? ', as drawn' : `, so let the motor slide ${fmt(Math.abs(by))} mm ${by > 0 ? 'further away' : 'closer'} in slotted holes`}.`}`];
    return { id, left, notes };
  }
  const id = addPart(doc, {
    shape: 'belt',
    name: spec.name ?? 'Belt',
    params: { pulleys: loop.map((c) => [r4(c.x), r4(c.y), r4(c.r)] as Vec3), width, thickness: spec.thickness ?? 2 },
    material: spec.material ?? 'rubber',
  }, true);
  place(doc, id, frameFor(O.clone().addScaledVector(Z, (lo + hi) / 2), Z, X));
  return { id, left, notes: [] };
}

/** Which edges "Round all" and its friends pick. Up and down are the world's, wherever the body is turned. */
export type EdgeRule = 'all' | 'top' | 'bottom' | 'upright' | 'outside';

/** Edge modifiers for a rule, in the body's own frame. */
export function edgesByRule(doc: Doc, engine: GeometryEngine, body: string, rule: EdgeRule, kind: EdgeMod['kind'], size: number): EdgeMod[] {
  const solid = engine.localSolid(doc, body);
  if (!solid) return [];
  // the world's up, in the body's frame
  const up = new Vector3(0, 0, 1).applyQuaternion(new Quaternion().setFromRotationMatrix(worldMatrix(doc, body)).invert());
  const dotUp = (n: Vec3) => n[0] * up.x + n[1] * up.y + n[2] * up.z;
  const out: EdgeMod[] = [];
  const { sharp, curved } = findEdges(solid);
  // curved edges: a flat face meeting a round side, like the rim of a cylinder or the edge of a hole
  for (const e of curved) {
    if (curvedTooBig(e, kind, size * 1.05)) continue;
    const ok =
      rule === 'all' ? true
      : rule === 'outside' ? e.convex
      : rule === 'top' ? dotUp(e.n1) > 0.98
      : rule === 'bottom' ? dotUp(e.n1) < -0.98
      : false;
    if (!ok) continue;
    const { at, n2 } = curvedAnchor(e);
    out.push({ kind, size, n1: e.n1, n2, at, curve: true });
  }
  for (const e of sharp) {
    // an edge too short for the size, or a face beside it too narrow, would break the shape around it
    if (e.length < size * 0.9 || sharpTooBig(e, kind, size * 1.05)) continue;
    const dir = V(e.b).sub(V(e.a)).normalize();
    const ok =
      rule === 'all' ? true
      : rule === 'outside' ? e.convex
      : rule === 'top' ? Math.max(dotUp(e.n1), dotUp(e.n2)) > 0.98
      : rule === 'bottom' ? Math.min(dotUp(e.n1), dotUp(e.n2)) < -0.98
      : Math.abs(dir.dot(up)) > 0.98;
    if (!ok) continue;
    const at = V(e.a).add(V(e.b)).multiplyScalar(0.5);
    out.push({ kind, size, n1: e.n1, n2: e.n2, at: [r4(at.x), r4(at.y), r4(at.z)] });
  }
  return out;
}

/** Adds edge modifiers to a body, replacing any already on the same edges. Returns how many were added. */
export function addEdges(doc: Doc, body: string, mods: EdgeMod[]): number {
  const n = getNode(doc, body);
  const same = (a: EdgeMod, b: EdgeMod) =>
    Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 0.5 &&
    ((Math.abs(a.n1[0] - b.n1[0]) + Math.abs(a.n1[1] - b.n1[1]) + Math.abs(a.n1[2] - b.n1[2]) < 0.05 &&
      Math.abs(a.n2[0] - b.n2[0]) + Math.abs(a.n2[1] - b.n2[1]) + Math.abs(a.n2[2] - b.n2[2]) < 0.05) ||
     (Math.abs(a.n1[0] - b.n2[0]) + Math.abs(a.n1[1] - b.n2[1]) + Math.abs(a.n1[2] - b.n2[2]) < 0.05 &&
      Math.abs(a.n2[0] - b.n1[0]) + Math.abs(a.n2[1] - b.n1[1]) + Math.abs(a.n2[2] - b.n1[2]) < 0.05));
  const kept = (n.edges ?? []).filter((old) => !mods.some((m) => same(old, m)));
  n.edges = [...kept, ...mods];
  return mods.length;
}

/**
 * Rounds or bevels edges of a body by a rule. A plain box or cylinder gets
 * its own all-edges setting (which rounds the corners as well); anything else
 * gets an edge modifier for each edge.
 */
export function roundEdges(doc: Doc, engine: GeometryEngine, body: string, rule: EdgeRule, kind: EdgeMod['kind'], size: number): string {
  if (!(size > 0)) throw new Error('The size must be greater than 0.');
  const n = getNode(doc, body);
  if (rule === 'all' && n.kind === 'part' && !n.edges?.length && (n.shape === 'box' || n.shape === 'cylinder')) {
    const p = n.params;
    const smallest = n.shape === 'box' ? Math.min(p.width!, p.depth!, p.height!) : Math.min(p.diameter!, p.height!);
    if (size * 2 > smallest - 0.01) throw new Error(`That is too big for this ${n.shape}: at most ${fmt((smallest - 0.02) / 2)} mm.`);
    n.params = kind === 'round'
      ? { ...p, edge_radius: size, chamfer: 0, ...(n.shape === 'box' ? { corner_radius: 0 } : {}) }
      : { ...p, chamfer: size, edge_radius: 0 };
    return `${kind === 'round' ? 'Rounded' : 'Bevelled'} every edge of ${n.name} by ${fmt(size)} mm.`;
  }
  const mods = edgesByRule(doc, engine, body, rule, kind, size);
  if (!mods.length) throw new Error(rule === 'all' ? `${n.name} has no edges to ${kind === 'round' ? 'round' : 'bevel'} by that much.` : `${n.name} has no ${rule === 'upright' ? 'upright' : rule} edges long enough for that size.`);
  addEdges(doc, body, mods);
  const which = rule === 'all' ? '' : rule === 'outside' ? ' outside' : rule === 'upright' ? ' upright' : ` ${rule}`;
  return `${kind === 'round' ? 'Rounded' : 'Bevelled'} ${mods.length}${which} edge${mods.length === 1 ? '' : 's'} of ${n.name} by ${fmt(size)} mm.`;
}

/**
 * Adds a gear that meshes with a gear in the design: the same module and
 * thickness, set at the right distance on the side away from the other parts.
 */
export function addMeshingGear(doc: Doc, gearBody: string, teeth: number, opts: { side?: Vec3 } = {}): { id: string; result: ConnectResult } {
  const g = roundFeatures(doc, gearBody).find((f) => f.kind === 'gear');
  if (!g) throw new Error('Select a gear first.');
  if (!Number.isInteger(teeth) || teeth < 6 || teeth > 300) throw new Error('A gear needs a whole number of teeth from 6 to 300.');
  const part = getNode(doc, g.node) as PartNode;
  const m = g.gear!.module;
  const a = (m * (g.gear!.teeth + teeth)) / 2;
  const id = addPart(doc, {
    shape: 'gear',
    name: `Gear z${teeth}`,
    params: { module: m, teeth, thickness: part.params.thickness, pressure_angle: part.params.pressure_angle, bore_diameter: Math.min(part.params.bore_diameter ?? 0, m * teeth * 0.6) },
    material: part.material,
  });
  // start it roughly in place, then let Connect set the distance and the phase
  const d = V(g.dir).normalize();
  let side = opts.side ? V(opts.side) : new Vector3(1, 0, 0);
  side.addScaledVector(d, -side.dot(d));
  if (side.lengthSq() < 1e-6) side = new Vector3().setFromMatrixColumn(frameFor(new Vector3(), d), 0);
  side.normalize();
  const centre = V(g.origin).addScaledVector(side, a);
  place(doc, id, frameFor(centre, d));
  const mine = roundFeatures(doc, id).find((f) => f.kind === 'gear')!;
  return { id, result: connect(doc, mine, g) };
}

/**
 * Puts a new part with a bore (a gear, a pulley) on the line of a shaft, just past the
 * shaft's free end and square to it, ready to attach. Runs inside an edit.
 */
export function placeOffTip(doc: Doc, part: string, shaft: RoundFeature, boxes?: BoxSource, gap = 2) {
  const bore = roundFeatures(doc, part).find((f) => f.kind === 'bore' || f.kind === 'gear');
  if (!bore || doc.nodes[part]?.kind !== 'part') return;
  const room = axisRoom(doc, shaft, boxes);
  const free = (t: number) => room.clear.some(([c0, c1]) => Math.abs(c0 - t) < 1e-3 || Math.abs(c1 - t) < 1e-3);
  const out = free(shaft.t1) || !free(shaft.t0) ? 1 : -1;
  const d = V(shaft.dir).normalize();
  const half = (bore.t1 - bore.t0) / 2;
  const centre = V(shaft.origin).addScaledVector(d, (out > 0 ? shaft.t1 : shaft.t0) + out * (gap + half));
  place(doc, part, frameFor(centre, d));
}

/** How well two features go together: lower is better, Infinity when they do not. */
function pairScore(a: RoundFeature, b: RoundFeature): number {
  if (a.kind === 'gear' && b.kind === 'gear') return a.gear!.module === b.gear!.module ? 0 : Infinity;
  const kinds = new Set([a.kind, b.kind]);
  // a pin into a slot, or through the end of a bar
  if (kinds.has('shaft') && kinds.has('slot')) return 1.2;
  if (kinds.has('shaft') && kinds.has('end')) return 1.6;
  if (kinds.has('shaft') && (kinds.has('bore') || kinds.has('gear'))) {
    const shaft = a.kind === 'shaft' ? a : b;
    const other = a.kind === 'shaft' ? b : a;
    // a gear goes on by its bore; any bore is a fair match, the closer in size the better
    const r = other.kind === 'gear' ? 0 : other.radius;
    return 1 + Math.abs(r - shaft.radius) / Math.max(shaft.radius, 0.5);
  }
  return Infinity;
}

/**
 * Connects two bodies by the features that suit each other best: a gear's
 * bore onto a motor's shaft, a pin into a hole, two gears of the same module
 * into mesh. `mover` is the body that moves.
 */
export function autoConnect(doc: Doc, mover: string, target: string, fit?: Fit, boxes?: BoxSource): ConnectResult {
  const A = roundFeatures(doc, topLevelOf(doc, mover));
  const B = roundFeatures(doc, topLevelOf(doc, target));
  let best: [RoundFeature, RoundFeature] | null = null;
  let bestScore = Infinity;
  for (const a of A) for (const b of B) {
    let s = pairScore(a, b);
    // a motor's own shaft, not a boss on its housing
    if ((a.kind === 'shaft' && /shaft/i.test(a.label)) || (b.kind === 'shaft' && /shaft/i.test(b.label))) s -= 2;
    if (s < bestScore) { bestScore = s; best = [a, b]; }
  }
  if (!best) {
    const names = (fs: RoundFeature[]) => fs.length ? fs.map((f) => f.kind).join(', ') : 'no round features';
    throw new Error(`Nothing to connect: ${getNode(doc, mover).name} has ${names(A)} and ${getNode(doc, target).name} has ${names(B)}. Connect joins a shaft to a hole or bore, or two gears of the same size of tooth.`);
  }
  // a gear going onto a shaft is moved by its bore
  let [ma, tb] = best;
  if (ma.kind === 'gear' && tb.kind === 'shaft') ma = A.find((f) => f.kind === 'bore' && f.node === ma.node) ?? ma;
  if (tb.kind === 'gear' && ma.kind === 'shaft') tb = B.find((f) => f.kind === 'bore' && f.node === tb.node) ?? tb;
  return connect(doc, ma, tb, fit, boxes);
}

// ---------------------------------------------------------------------------
// Snapping parts together when they are dropped close
// ---------------------------------------------------------------------------

export interface Snap {
  mover: RoundFeature;
  target: RoundFeature;
  kind: 'mesh' | 'shaft';
}

const centreOf = (f: RoundFeature) => {
  const d = new Vector3(...f.dir).normalize();
  return new Vector3(...f.origin).addScaledVector(d, (f.t0 + f.t1) / 2);
};

/** How two features sit: how parallel, how far apart sideways, and how much they overlap along the axis. */
function relation(a: RoundFeature, b: RoundFeature) {
  const da = new Vector3(...a.dir).normalize(), db = new Vector3(...b.dir).normalize();
  const parallel = Math.abs(da.dot(db));
  const off = centreOf(a).sub(centreOf(b));
  const sideways = off.clone().addScaledVector(db, -off.dot(db)).length();
  const ob = new Vector3(...b.origin);
  const ends = [a.t0, a.t1].map((t) => new Vector3(...a.origin).addScaledVector(da, t).sub(ob).dot(db));
  const overlap = Math.min(Math.max(...ends), Math.max(b.t0, b.t1)) - Math.max(Math.min(...ends), Math.min(b.t0, b.t1));
  return { parallel, sideways, overlap };
}

/**
 * Whether a shaft and a bore are near enough in size to belong together, so going
 * together would not change either much: a thin rod lying in a wide tube does not
 * go in the tube. A gear's bore is made to fit its shaft, while the gear has room.
 */
export function sizesSuit(doc: Doc, shaft: RoundFeature, bore: RoundFeature): boolean {
  const sd = 2 * shaft.radius, bd = 2 * bore.radius;
  const n = doc.nodes[bore.node];
  if (bore.resize === 'bore_diameter' && n?.kind === 'part') {
    const pitch = (n.params.module ?? 0) * (n.params.teeth ?? 0);
    return !pitch || sd <= 0.6 * pitch;
  }
  return bd <= 1.5 * sd + 1 && sd <= 1.5 * bd + 1;
}

/** A bore that already has a shaft of its own body in it, such as a gear joined onto its axle. */
function filled(all: RoundFeature[], bore: RoundFeature): boolean {
  const d = V(bore.dir).normalize();
  return all.some((f) => f.body === bore.body && f.kind === 'shaft' && f.node !== bore.node
    && Math.abs(V(f.dir).normalize().dot(d)) > 0.999 && radialDistance(bore, centreOf(f)) < Math.max(0.05, 0.2 * bore.radius)
    && relation(f, bore).overlap > 0.05);
}

/**
 * The connection a body was dropped close to, if any: a gear near another gear
 * of the same module, roughly the right distance apart, or a bore, gear or pin
 * near a shaft or hole it could go on. Returns null when nothing is close or
 * the body is already exactly connected to something (it is being fine-tuned).
 */
export function nearSnap(doc: Doc, body: string): Snap | null {
  const top = topLevelOf(doc, body);
  if (doc.nodes[top]?.parent) return null;
  const all = roundFeatures(doc).filter((f) => doc.nodes[f.body]?.visible !== false);
  const mine = all.filter((f) => f.body === top);
  if (!mine.length) return null;
  const others = all.filter((f) => f.body !== top);
  const COS = Math.cos((20 * Math.PI) / 180);
  let best: Snap | null = null;
  let bestScore = Infinity;
  for (const a of mine) {
    for (const b of others) {
      const rel = relation(a, b);
      if (rel.parallel < COS) continue;
      const exact = rel.parallel > 1 - 1e-6;
      if (a.kind === 'gear' && b.kind === 'gear') {
        if (Math.abs(a.gear!.module - b.gear!.module) > 1e-6 || rel.overlap < -2) continue;
        const ideal = (a.gear!.module * (a.gear!.teeth + b.gear!.teeth)) / 2;
        const err = Math.abs(rel.sideways - ideal);
        if (exact && err < 0.01) return null;
        if (err > Math.max(3 * a.gear!.module, 0.25 * ideal)) continue;
        const score = err / ideal;
        if (score < bestScore) { bestScore = score; best = { mover: a, target: b, kind: 'mesh' }; }
        continue;
      }
      // a bore (or a gear's bore) on a shaft, or a shaft into a bore
      const shaft = a.kind === 'shaft' ? a : b.kind === 'shaft' ? b : null;
      const other = shaft === a ? b : a;
      // (a pin near the end of a bar or a slot is left for Connect or Attach: joining on a drop would surprise)
      if (!shaft || other.kind !== 'bore') continue;
      // already on it: lined up exactly, and in it or on it
      if (exact && rel.sideways < 0.01 && rel.overlap > 0.1 && Math.abs(other.radius - shaft.radius) < 0.6) return null;
      // not a rod lying inside a wide tube, nor a bore that already has its own shaft in it
      if (!sizesSuit(doc, shaft, other) || filled(all, other)) continue;
      const isShaft = /shaft/i.test(shaft.label);
      const reach = Math.max(3, 1.5 * other.radius);
      // a real shaft may be a little short of the part; any other cylinder has to go into it
      if (rel.sideways > reach || rel.overlap < (isShaft ? -3 : 0.5)) continue;
      // the closer and the nearer in size the better; a motor's own shaft before a boss on its housing
      const size = Math.abs(other.radius - shaft.radius) / Math.max(other.radius, shaft.radius, 0.5);
      const score = rel.sideways / reach + 0.5 * size + (isShaft ? 0 : 0.5) + 0.2;
      if (score < bestScore) { bestScore = score; best = { mover: a, target: b, kind: 'shaft' }; }
    }
  }
  return best;
}

/** How a snap goes together: a motor's own shaft grips what goes on it; anything else takes Connect's usual fit. */
export function snapFit(snap: Snap): Fit | undefined {
  return snap.kind === 'shaft' && /shaft/i.test((snap.mover.kind === 'shaft' ? snap.mover : snap.target).label) ? 'grip' : undefined;
}

/** Connects a body to what it is close to (see nearSnap). Returns null if nothing is close. */
export function snapDropped(doc: Doc, body: string, boxes?: BoxSource): (ConnectResult & { snap: Snap }) | null {
  const snap = nearSnap(doc, body);
  if (!snap) return null;
  return { ...connect(doc, snap.mover, snap.target, snapFit(snap), boxes), snap };
}

// ---------------------------------------------------------------------------
// Attach: connect everything that is roughly in place, in one go
// ---------------------------------------------------------------------------

export interface AttachResult {
  /** What was connected, one line each. */
  made: string[];
  warnings: string[];
  /** The bodies that moved or were joined, by their ids afterwards. */
  bodies: string[];
  /** Connections that were already exact. */
  already: number;
}

interface Candidate {
  a: RoundFeature;
  b: RoundFeature;
  /** Lower goes first. */
  score: number;
  /** Already lined up exactly: nothing to do. */
  exact: boolean;
}

/** The end of a bar that has a hole through it already: the pin goes in the hole, not into the bar. */
function endHasHole(all: RoundFeature[], f: RoundFeature): boolean {
  if (f.kind !== 'end') return false;
  const d = V(f.dir).normalize();
  return all.some((b) => b.body === f.body && b.kind === 'bore' && Math.abs(V(b.dir).normalize().dot(d)) > 0.999
    && radialDistance(b, V(f.origin)) < Math.max(0.5, 0.5 * f.radius));
}

/** Pairs of features, on different bodies, that look as if they are meant to go together. */
function attachCandidates(doc: Doc, scope: Set<string> | null): Candidate[] {
  const all = roundFeatures(doc).filter((f) => doc.nodes[f.body]?.visible !== false);
  const mine = scope ? all.filter((f) => scope.has(f.body)) : all;
  const COS = Math.cos((20 * Math.PI) / 180);
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const a of mine) {
    for (const b of all) {
      if (a.body === b.body) continue;
      const key = a.node < b.node || (a.node === b.node && a.kind < b.kind) ? `${a.node}:${a.kind}|${b.node}:${b.kind}:${b.origin}` : `${b.node}:${b.kind}|${a.node}:${a.kind}:${a.origin}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const rel = relation(a, b);
      if (rel.parallel < COS) continue;
      const square = rel.parallel > 1 - 1e-6;
      if (a.kind === 'gear' && b.kind === 'gear') {
        if (Math.abs(a.gear!.module - b.gear!.module) > 1e-6 || rel.overlap < -2) continue;
        const ideal = (a.gear!.module * (a.gear!.teeth + b.gear!.teeth)) / 2;
        const err = Math.abs(rel.sideways - ideal);
        if (err > Math.max(3 * a.gear!.module, 0.25 * ideal)) continue;
        out.push({ a, b, score: 1 + err / ideal, exact: square && err < 0.01 });
        continue;
      }
      const shaft = a.kind === 'shaft' ? a : b.kind === 'shaft' ? b : null;
      const other = shaft === a ? b : a;
      if (!shaft || other.kind === 'shaft' || other.kind === 'gear') continue;
      const shaftMid = centreOf(shaft);
      const off = radialDistance(other, shaftMid);
      if (other.kind === 'end') {
        // a pin through the end of a bar: it has to be in the bar already, roughly at the end
        if (endHasHole(all, other) || rel.overlap < 0.2 || off > Math.max(1, 0.8 * other.radius)) continue;
        out.push({ a: shaft, b: other, score: off / other.radius, exact: false });
        continue;
      }
      // a pin in or over a hole or slot, a gear's bore on a shaft; not a rod lying in a wide tube
      if (other.kind === 'bore' && (!sizesSuit(doc, shaft, other) || filled(all, other))) continue;
      const reach = Math.max(2, 1.5 * other.radius);
      if (off > reach || rel.overlap < -Math.max(2, 0.5 * (shaft.t1 - shaft.t0))) continue;
      const size = Math.abs(other.radius - shaft.radius) / Math.max(other.radius, shaft.radius, 0.5);
      out.push({ a: shaft, b: other, score: 2 + off / reach + 0.3 * size, exact: square && off < 0.01 && rel.overlap > 0 && other.radius >= shaft.radius - 0.01 });
    }
  }
  return out.sort((x, y) => x.score - y.score);
}

/** How a pin goes into what it is attached to: as it is when it already fits, else turning freely; a motor shaft grips. */
function attachFit(doc: Doc, c: Candidate): Fit | undefined {
  const shaft = c.a.kind === 'shaft' ? c.a : c.b.kind === 'shaft' ? c.b : null;
  if (!shaft) return undefined;
  const other = shaft === c.a ? c.b : c.a;
  if (other.kind === 'end') return 'grip';
  if (isRotor(doc, shaft.node) || (doc.nodes[shaft.body]?.component && /shaft/i.test(shaft.label))) return 'grip';
  const clearance = 2 * (other.radius - shaft.radius);
  return clearance >= -0.02 && clearance <= 1 ? 'keep' : 'free';
}

/**
 * Connects every pair of parts that is roughly in place: a pin over or in a hole
 * or slot goes into it, a pin through the end of a bar is joined to it, a gear's
 * bore near a shaft goes onto it, and gears about the right distance apart mesh.
 * Within `scope` only, when given (and anything those bodies go with). Each part
 * moves at most once, and a part already connected stays where it is.
 */
export function attachAll(doc: Doc, engine: GeometryEngine, scope?: string[]): AttachResult {
  const res: AttachResult = { made: [], warnings: [], bodies: [], already: 0 };
  let within = scope?.length ? new Set(scope.map((id) => topLevelOf(doc, id))) : null;
  const settled = new Set<string>();
  const first = attachCandidates(doc, within);
  for (const c of first) {
    if (!c.exact) continue;
    res.already++;
    settled.add(c.a.body);
    settled.add(c.b.body);
  }
  const volume = (id: string) => {
    const s = engine.worldSolid(doc, id);
    if (!s) return 0;
    try {
      const b = s.boundingBox();
      return (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
    } finally {
      s.delete();
    }
  };
  const tried = new Set<string>();
  for (let round = 0; round < 60; round++) {
    const next = attachCandidates(doc, within).filter((c) => !c.exact && !tried.has(`${c.a.body}|${c.b.body}|${c.a.node}|${c.b.node}`));
    let pick: { c: Candidate; mover: RoundFeature; target: RoundFeature } | null = null;
    for (const c of next) {
      const A = c.a.body, B = c.b.body;
      const sa = settled.has(A), sb = settled.has(B);
      if (sa && sb) continue;
      const compA = !!doc.nodes[A]?.component, compB = !!doc.nodes[B]?.component;
      let moveA: boolean;
      if (sa !== sb) moveA = sb;
      else if (compA !== compB) moveA = compB;
      // a pin goes into a bar, not the bar onto the pin
      else if (c.b.kind === 'end') moveA = true;
      else moveA = volume(A) <= volume(B);
      pick = moveA ? { c, mover: c.a, target: c.b } : { c, mover: c.b, target: c.a };
      break;
    }
    if (!pick) break;
    const { c, mover, target } = pick;
    tried.add(`${c.a.body}|${c.b.body}|${c.a.node}|${c.b.node}`);
    const before = new Set(doc.order);
    let r: ConnectResult;
    try {
      r = connect(doc, mover, target, attachFit(doc, c), engine);
    } catch (e) {
      res.warnings.push(`${getNode(doc, mover.body).name} and ${getNode(doc, target.body).name}: ${(e as Error).message}`);
      continue;
    }
    res.made.push(r.message);
    if (r.warning) res.warnings.push(r.warning);
    // a join or a cut makes new bodies: carry what we know over to them
    const gone = [...before].filter((id) => !doc.nodes[id] || !doc.order.includes(id));
    const fresh = doc.order.filter((id) => !before.has(id));
    const joined = r.body && gone.includes(target.body) && gone.includes(mover.body);
    for (const id of fresh) {
      if (within && gone.some((g) => within!.has(g))) within.add(id);
      if (!joined && gone.some((g) => settled.has(g))) settled.add(id);
    }
    if (within) within = new Set([...within].filter((id) => doc.nodes[id]));
    if (!joined) {
      settled.add(r.body ?? mover.body);
      settled.add(target.body);
    } else if (settled.has(mover.body) || settled.has(target.body)) {
      settled.add(r.body!);
    }
    res.bodies = [...new Set([...res.bodies.filter((id) => doc.nodes[id]), r.body ?? mover.body])];
  }
  return res;
}
