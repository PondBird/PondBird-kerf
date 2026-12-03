/**
 * Push/pull: drag a flat face along its normal.
 *
 * When the face is the end of a simple shape (a box side, the top of a cylinder,
 * a gear face, the floor of a pocket cut by a box...), the drag changes that
 * shape's length and moves it so the opposite face stays put. Any other flat face
 * is extruded: a new prism with the face's outline is joined on (pulling out) or
 * cut away (pushing in).
 */
import { Matrix4, Vector3, Euler, MathUtils } from 'three';
import type { GeometryEngine } from './kernel';
import type { Doc, ShapeParams, ShapeType, Vec2, Vec3 } from './types';
import { addPart, combine, getNode, localMatrix, patternInstances, updateNode, worldMatrix } from './doc';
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
    if (r) return r;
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

/** Changes `doc` to show the face moved by `distance` mm along its outward normal. */
export function applyPushPull(doc: Doc, pp: PushPull, distance: number): void {
  if (pp.kind === 'resize') {
    const value = Math.max(MIN_SIZE, pp.start + pp.sign * distance);
    const grow = value - pp.start;
    const n = getNode(doc, pp.partId);
    updateNode(doc, pp.partId, { params: { [pp.param]: round(value) } });
    n.position = pp.startPos.map((v, i) => round(v + pp.shift[i] * grow / 2)) as Vec3;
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

/** Short text for the drag label, such as "Height 46 mm"; with `done`, a sentence for the status bar. */
export function pushPullLabel(pp: PushPull, distance: number, done = false): string {
  if (pp.kind === 'resize') {
    const size = `${fmt(Math.max(MIN_SIZE, pp.start + pp.sign * distance))} mm`;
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
