/**
 * Mirror: the other half of anything, across any flat plane. Half a cylinder
 * mirrored across its flat face is a full cylinder, in one piece.
 *
 * A body that reaches the plane becomes one body with its mirror image. One
 * that stands clear of it gets a second body on the other side. A bought part
 * gets a second real one facing the other way, since nobody sells a left-handed
 * screw; so does any body that looks the same turned over.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { GeometryEngine } from './kernel';
import type { Doc, Vec3 } from './types';
import { componentInfo, coversOf, knownKg } from './components';
import { createPattern, decompose, duplicate, getNode, parentWorldMatrix, uniqueName, updateNode, worldMatrix } from './doc';

/** A plane in world space. */
export interface MirrorPlane { at: Vec3; normal: Vec3 }

/** `join`: one body with its mirror image where they meet. `copy`: always a body of its own. */
export type MirrorWay = 'join' | 'copy';

export const SIDES = ['left', 'right', 'front', 'back', 'bottom', 'top'] as const;
export type Side = (typeof SIDES)[number];

export interface MirrorResult {
  /** What there is now for each body mirrored: the joined body, or the original and its copy. */
  ids: string[];
  message: string;
  warning?: string;
}

/** How far a body may stand from the plane and still count as reaching it, mm. */
const REACH = 0.05;

const V = (v: Vec3) => new Vector3(v[0], v[1], v[2]);

/** The mirror image across a plane. */
export function reflection(p: MirrorPlane): Matrix4 {
  const n = V(p.normal).normalize(), d = n.dot(V(p.at));
  return new Matrix4().set(
    1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, 2 * d * n.x,
    -2 * n.x * n.y, 1 - 2 * n.y * n.y, -2 * n.y * n.z, 2 * d * n.y,
    -2 * n.x * n.z, -2 * n.y * n.z, 1 - 2 * n.z * n.z, 2 * d * n.z,
    0, 0, 0, 1,
  );
}

/** The plane that touches one side of a body, or of several together: across it, their other half lies beyond. */
export function sidePlane(doc: Doc, engine: GeometryEngine, ids: string[], side: Side): MirrorPlane | null {
  const k = side === 'left' || side === 'right' ? 0 : side === 'front' || side === 'back' ? 1 : 2;
  const up = side === 'right' || side === 'back' || side === 'top';
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const id of ids) {
    const b = engine.boxIn(doc, id, new Matrix4());
    if (b) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], b.min[i]); hi[i] = Math.max(hi[i], b.max[i]); }
  }
  if (!(hi[0] >= lo[0])) return null;
  const at = lo.map((v, i) => (v + hi[i]) / 2) as Vec3, normal: Vec3 = [0, 0, 0];
  at[k] = up ? hi[k] : lo[k];
  normal[k] = up ? 1 : -1;
  return { at, normal };
}

/** From how far below a plane to how far above it a body reaches, and the middle of the body over it. */
function reach(doc: Doc, engine: GeometryEngine, id: string, p: MirrorPlane): { lo: number; hi: number; foot: Vector3 } {
  const n = V(p.normal).normalize();
  const frame = new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), n)).setPosition(V(p.at));
  const b = engine.boxIn(doc, id, frame.clone().invert());
  if (!b) throw new Error(`${getNode(doc, id).name} has no shape to mirror`);
  return { lo: b.min[2], hi: b.max[2], foot: new Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, 0).applyMatrix4(frame) };
}

/** Which plane of its own frame a pattern mirrors across, and how that frame is turned in the parent's, for a plane in the world. */
function patternPlane(doc: Doc, id: string, normal: Vector3): { plane: 'yz' | 'xz' | 'xy'; rotation: Vec3 } {
  const n = normal.clone().transformDirection(parentWorldMatrix(doc, id).invert()).normalize();
  const k = [0, 1, 2].find((i) => 1 - Math.abs(n.getComponent(i)) < 1e-9);
  if (k !== undefined) return { plane: (['yz', 'xz', 'xy'] as const)[k], rotation: [0, 0, 0] };
  const q = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0), n);
  return { plane: 'yz', rotation: decompose(new Matrix4().makeRotationFromQuaternion(q)).rotation };
}

/** A mirror image of itself that leaves a body as it is, in its own frame: a cylinder's, a gear's or a plate's. Null for one that has none. */
function ownMirror(doc: Doc, engine: GeometryEngine, id: string): Matrix4 | null {
  const s = engine.localSolid(doc, id);
  if (!s || s.numTri() > 12000) return null;
  const b = s.boundingBox(), volume = s.volume();
  for (const k of [1, 0, 2]) {
    const flip = new Matrix4().makeScale(k === 0 ? -1 : 1, k === 1 ? -1 : 1, k === 2 ? -1 : 1);
    flip.setPosition(new Vector3().setComponent(k, b.min[k] + b.max[k]));
    const over = s.transform([...flip.elements] as never), left = s.subtract(over);
    const same = left.volume() < 1e-5 * volume;
    over.delete(); left.delete();
    if (same) return flip;
  }
  return null;
}

/** Mirrors bodies, or parts inside a body, across a plane. */
export function mirrorBodies(doc: Doc, engine: GeometryEngine, ids: string[], plane: MirrorPlane, way: MirrorWay = 'join'): MirrorResult {
  if (![...plane.at, ...plane.normal].every(Number.isFinite) || !(V(plane.normal).length() > 1e-9)) throw new Error('The mirror plane needs a point and a direction');
  // a cover of a bought part is mirrored with the part it came with
  const whole = (id: string) => (doc.nodes[id].cover && doc.order.find((x) => doc.nodes[x].component?.id === doc.nodes[id].cover && coversOf(doc, x).includes(id))) || id;
  const list = [...new Set(ids.filter((id) => doc.nodes[id]).map(whole))];
  if (!list.length) throw new Error('Pick at least one body to mirror');
  // a wire or a hose goes where its ends are, and what is inside something mirrored goes with it
  const cables = list.filter((id) => doc.nodes[id].route), inside = (id: string) => { for (let p = doc.nodes[id].parent; p; p = doc.nodes[p].parent) if (list.includes(p)) return true; return false; };
  const todo = list.filter((id) => !doc.nodes[id].route && !inside(id));
  if (!todo.length) throw new Error('A cable cannot be mirrored: route another one between the ends it should join');
  const n = V(plane.normal).normalize(), out: string[] = [], one: string[] = [], both: string[] = [], two: string[] = [], bought: string[] = [];
  const done = new Set<string>();
  for (const id of todo) {
    if (done.has(id)) continue;
    const node = getNode(doc, id), name = node.name, top = node.parent === null;
    const R = reflection(plane);

    // a bought part, with any covers it came with: a second one, turned over so it is the same thing
    const comp = top ? componentInfo(doc, id) : null;
    if (comp) {
      const go = R.clone().multiply(comp.frame).multiply(new Matrix4().makeScale(1, -1, 1)).multiply(comp.frame.clone().invert());
      const all = [id, ...coversOf(doc, id)];
      out.push(id);
      for (const x of all) {
        done.add(x);
        const t = decompose(go.clone().multiply(worldMatrix(doc, x))), copy = duplicate(doc, x);
        updateNode(doc, copy, t);
        out.push(copy);
      }
      bought.push(name);
      continue;
    }

    const r = reach(doc, engine, id, plane);
    // a face a hair off the plane is meant to be on it
    const off = Math.abs(r.lo) <= REACH ? r.lo : Math.abs(r.hi) <= REACH ? r.hi : 0;
    const at = r.foot.addScaledVector(n, off), clear = r.lo > REACH || r.hi < -REACH;
    const { plane: k, rotation } = patternPlane(doc, id, n), origin: Vec3 = [at.x, at.y, at.z];
    const kg = knownKg(doc, id);

    // a part inside a body stays part of it, both halves
    if (!top || (way === 'join' && !clear)) {
      const made = createPattern(doc, [id], { type: 'mirror', plane: k }, origin, undefined, rotation), m = getNode(doc, made);
      m.name = name;
      if (kg !== null) m.kg = 2 * kg;
      if (node.make) m.make = structuredClone(node.make);
      const set = doc.physics?.bodies?.[id];
      if (set) { doc.physics!.bodies![made] = set; delete doc.physics!.bodies![id]; }
      out.push(made);
      (r.lo < -REACH && r.hi > REACH ? both : one).push(name);
      continue;
    }

    out.push(id);
    const same = ownMirror(doc, engine, id), copy = duplicate(doc, id);
    if (same) {
      const t = decompose(reflection({ at: origin, normal: plane.normal }).multiply(worldMatrix(doc, id)).multiply(same));
      updateNode(doc, copy, t);
      out.push(copy);
    } else {
      const made = createPattern(doc, [copy], { type: 'mirror', plane: k, alone: true }, origin, undefined, rotation), m = getNode(doc, made);
      m.name = uniqueName(doc, name);
      if (kg !== null) m.kg = kg;
      if (node.make) m.make = structuredClone(node.make);
      out.push(made);
    }
    two.push(name);
  }

  const say = (names: string[]) => (names.length > 3 ? `${names.length} bodies` : names.join(', ').replace(/, ([^,]*)$/, ' and $1'));
  const parts = [
    one.length ? `Mirrored ${say(one)}: both halves are one body now.` : '',
    both.length ? `Mirrored ${say(both)}. The plane goes through ${both.length === 1 ? 'it' : 'them'}, so what was on either side is now on both.` : '',
    two.length ? `Mirrored ${say(two)}: there is a second body on the other side${way === 'join' ? `, because ${two.length === 1 ? 'it does' : 'they do'} not reach the plane` : ''}.` : '',
    bought.length ? `Put a second ${say(bought)} on the other side, facing the other way: a bought part comes one way round.` : '',
  ].filter(Boolean);
  return { ids: out, message: parts.join(' '), ...(cables.length ? { warning: `${cables.length === 1 ? 'A cable was' : `${cables.length} cables were`} left as ${cables.length === 1 ? 'it is' : 'they are'}: route another between the ends it should join.` } : {}) };
}

/** A plane's four corners, a little bigger than what is mirrored, to show it with. */
export function planeCorners(doc: Doc, engine: GeometryEngine, ids: string[], p: MirrorPlane): Vector3[] {
  const n = V(p.normal).normalize();
  const frame = new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), n)).setPosition(V(p.at));
  const inv = frame.clone().invert();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const id of ids) {
    const b = engine.boxIn(doc, id, inv);
    if (b) { x0 = Math.min(x0, b.min[0]); x1 = Math.max(x1, b.max[0]); y0 = Math.min(y0, b.min[1]); y1 = Math.max(y1, b.max[1]); }
  }
  if (!(x1 >= x0)) return [];
  const pad = 0.12 * Math.max(x1 - x0, y1 - y0, 1);
  return [[x0 - pad, y0 - pad], [x1 + pad, y0 - pad], [x1 + pad, y1 + pad], [x0 - pad, y1 + pad]].map(([x, y]) => new Vector3(x, y, 0).applyMatrix4(frame));
}
