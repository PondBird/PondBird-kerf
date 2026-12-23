/**
 * Mount: fastens a library component to a flat face of a plate. Kerf places the
 * component square on the face, measures how thick the plate is under each
 * screw, cuts the clearance holes, openings and pockets, picks stock screw
 * lengths for the thread depth, and adds the screws, washers, nuts and
 * standoffs. It also suggests gearboxes, couplings and gear stages that fit.
 */
import { Matrix4, Vector3 } from 'three';
import type { Manifold } from 'manifold-3d';
import type { Doc, DocNode, HardwareTag, ShapeParams, ShapeType, Vec2, Vec3 } from './types';
import { isGroup } from './types';
import {
  COUPLING_BORES, NUTS, PITCH, SCREW_LENGTHS, SHCS, WASHERS, componentOf, componentOptions, couplingLength, coversOf, getComponent,
  insertComponent, nominal, placeComponent, type ComponentDef, type MountSpec, type StepperSpec,
} from './components';
import { addPart, combine, composeMatrix, decompose, deleteNodes, descendants, getNode, ungroup } from './doc';
import { holeSpec } from './holes';
import type { GeometryEngine } from './kernel';

const r2 = (v: number) => Math.round(v * 100) / 100;
const mm = (v: number) => `${Number(v.toFixed(2))} mm`;

// ---------------------------------------------------------------------------
// What a component needs
// ---------------------------------------------------------------------------

/** The mounting description of a component body in the design, or null if it has none. */
export function mountSpecOf(doc: Doc, id: string): { def: ComponentDef; spec: MountSpec; options: Record<string, string> } | null {
  const tag = doc.nodes[id]?.component;
  const def = tag && getComponent(tag.id);
  if (!tag || !def?.mount) return null;
  try {
    const options = componentOptions(def, tag.options);
    return { def, spec: def.mount(options), options };
  } catch {
    return null;
  }
}

/** The mounting description of a library component before it is inserted. */
export function mountSpecFor(componentId: string, options: Record<string, unknown> = {}): MountSpec | null {
  const def = getComponent(componentId);
  if (!def?.mount) return null;
  return def.mount(componentOptions(def, options));
}

const standoffHeight = (spec: MountSpec) => (spec.screws?.kind === 'standoff' ? spec.screws.depth : 0);

/**
 * Where the component's own frame goes so its mounting face rests on a plate
 * face at `point`, whose outward normal is `normal`, turned `spin` degrees about
 * the normal. Without a turn, the component's X axis follows world X (or world Y
 * on faces that look along X).
 */
export function mountFrame(spec: MountSpec, point: Vec3, normal: Vec3, spin = 0): Matrix4 {
  const N = new Vector3(...normal).normalize();
  const Z = N.clone().multiplyScalar(-spec.into);
  const ref = Math.abs(N.x) > 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const X = ref.addScaledVector(N, -ref.dot(N)).normalize().applyAxisAngle(N, (spin * Math.PI) / 180);
  const Y = new Vector3().crossVectors(Z, X);
  const T = new Vector3(...point).addScaledVector(N, standoffHeight(spec)).addScaledVector(Z, -spec.face);
  return new Matrix4().makeBasis(X, Y, Z).setPosition(T);
}

// ---------------------------------------------------------------------------
// Screw lengths
// ---------------------------------------------------------------------------

export interface TappedChoice {
  length: number;
  /** A washer under the head. */
  washer: boolean;
  /** Depth of a counterbore for the head, when the plate is too thick for a stock screw. */
  counterbore: number;
  /** Length of thread the screw takes up in the part. */
  engagement: number;
}

/**
 * A stock socket head screw through a plate into threads `thread` deep: it must
 * take up at least 0.8 × its diameter (or 4 threads) and must not bottom out.
 * Prefers a washer, then no washer, then a counterbore for the head.
 */
export function chooseTapped(size: string, plate: number, thread: number, washer = true): TappedChoice | null {
  const d = nominal(size);
  const w = WASHERS[size][2];
  const head = SHCS[size][1];
  const eMin = Math.min(thread, Math.max(0.8 * d, 4 * PITCH[size]));
  const eps = 1e-6;
  const longest = (grip: number) => [...SCREW_LENGTHS].reverse().find((L) => L >= grip + eMin - eps && L <= grip + thread + eps);
  if (washer) {
    const L = longest(plate + w);
    if (L !== undefined) return { length: L, washer: true, counterbore: 0, engagement: r2(L - plate - w) };
  }
  const L = longest(plate);
  if (L !== undefined) return { length: L, washer: false, counterbore: 0, engagement: r2(L - plate) };
  // between two stock lengths, or thicker than the longest: sink the heads
  const floor = Math.max(1, 0.5 * d);
  for (const Lc of [...SCREW_LENGTHS].reverse()) {
    if (Lc > plate + thread) continue;
    const lo = Math.max(plate + eMin - Lc, head + 0.3);
    const hi = Math.min(plate + thread - Lc, plate - floor);
    if (lo > hi + eps) continue;
    const c = Math.ceil(((lo + hi) / 2) * 10) / 10;
    const cb = c > hi + eps ? Math.ceil(lo * 10) / 10 : c;
    return { length: Lc, washer: false, counterbore: cb, engagement: r2(Lc - plate + cb) };
  }
  return null;
}

export interface ThroughChoice {
  length: number;
  /** How far the screw sticks out past the nut. */
  spare: number;
}

/** A stock screw through a flange and a plate, with a washer under the head and the nut, and two threads past the nut. */
export function chooseThrough(size: string, flange: number, plate: number): ThroughChoice | null {
  const stack = flange + plate + 2 * WASHERS[size][2] + NUTS[size][1];
  const L = SCREW_LENGTHS.find((x) => x >= stack + 2 * PITCH[size] - 1e-6);
  return L === undefined ? null : { length: L, spare: r2(L - stack) };
}

// ---------------------------------------------------------------------------
// Plate thickness, by casting a ray through the plate's mesh
// ---------------------------------------------------------------------------

export interface PlateMesh {
  pos: Float32Array;
  tri: Uint32Array;
  stride: number;
}

export function plateMesh(solid: Manifold): PlateMesh {
  const m = solid.getMesh();
  return { pos: m.vertProperties, tri: m.triVerts, stride: m.numProp };
}

/** Distances along the ray where it crosses the mesh, in order. */
function rayHits(mesh: PlateMesh, o: Vector3, d: Vector3): number[] {
  const { pos: P, tri: T, stride: s } = mesh;
  const hits: number[] = [];
  const e1 = new Vector3(), e2 = new Vector3(), p = new Vector3(), q = new Vector3(), t0 = new Vector3();
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < T.length; i += 3) {
    a.fromArray(P, T[i] * s);
    b.fromArray(P, T[i + 1] * s);
    c.fromArray(P, T[i + 2] * s);
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    p.crossVectors(d, e2);
    const det = e1.dot(p);
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    t0.subVectors(o, a);
    const u = t0.dot(p) * inv;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    q.crossVectors(t0, e1);
    const v = d.dot(q) * inv;
    if (v < -1e-9 || u + v > 1 + 1e-9) continue;
    const t = e2.dot(q) * inv;
    if (t > 0) hits.push(t);
  }
  hits.sort((x, y) => x - y);
  // a ray through a shared edge hits both triangles
  return hits.filter((t, i) => i === 0 || t - hits[i - 1] > 1e-4);
}

/**
 * How thick the plate is straight in from `point` (on its face, outward normal
 * `normal`), or null when there is no material just under the point.
 */
export function thicknessAt(mesh: PlateMesh, point: Vector3, normal: Vector3): number | null {
  const n = normal.clone().normalize();
  const hits = rayHits(mesh, point.clone().addScaledVector(n, 0.05), n.clone().negate());
  if (hits.length < 2 || hits[0] > 0.35) return null;
  return r2(hits[1] - hits[0]);
}

// ---------------------------------------------------------------------------
// Mount and unmount
// ---------------------------------------------------------------------------

export interface MountTarget {
  /** Top-level body to fasten to. */
  body: string;
  /** A point on one of its flat faces, world coordinates. */
  point: Vec3;
  /** The face's outward normal, world. */
  normal: Vec3;
  /** Turn about the normal, degrees. */
  spin?: number;
}

export interface MountReport {
  component: string;
  plate: string;
  thickness: number;
  hardware: HardwareTag[];
  /** What was cut, in words. */
  holes: string[];
  warnings: string[];
  summary: string;
}

const HARDWARE_COMPONENT: Record<HardwareTag['kind'], string> = { screw: 'socket-head-screw', washer: 'washer', nut: 'hex-nut', standoff: 'standoff' };
const HARDWARE_WORD: Record<HardwareTag['kind'], [string, string]> = {
  screw: ['socket head screw', 'socket head screws'], washer: ['washer', 'washers'], nut: ['nut', 'nuts'], standoff: ['standoff', 'standoffs'],
};

export function describeHardware(h: HardwareTag): string {
  const word = HARDWARE_WORD[h.kind][h.count === 1 ? 0 : 1];
  return `${h.count} × ${h.size}${h.length ? ` × ${h.length}` : ''} ${word}`;
}

/** Places a part along the plate normal: centred at (x, y) in the component's frame, `s` mm in from the plate's near face. */
function plateTool(doc: Doc, F: Matrix4, N: Vector3, zNear: number, shape: ShapeType, name: string, params: ShapeParams, x: number, y: number, s: number): string {
  const c = new Vector3(x, y, zNear).applyMatrix4(F).addScaledVector(N, -s);
  const t = decompose(new Matrix4().extractRotation(F).setPosition(c));
  return addPart(doc, { shape, name, params, position: t.position, rotation: t.rotation });
}

/** Adds the holes to the plate: into its existing cut, or by turning it into a cut body. */
function cutPlate(doc: Doc, plateId: string, toolId: string): { plate: string; wrapped: boolean } {
  const p = getNode(doc, plateId);
  if (p.kind === 'combine' && p.op === 'subtract') {
    const tool = getNode(doc, toolId);
    const groupWorld = composeMatrix(p.position, p.rotation);
    const local = decompose(groupWorld.invert().multiply(composeMatrix(tool.position, tool.rotation)));
    doc.order = doc.order.filter((o) => o !== toolId);
    tool.parent = plateId;
    tool.position = local.position;
    tool.rotation = local.rotation;
    p.children.push(toolId);
    return { plate: plateId, wrapped: false };
  }
  const sim = doc.sim;
  const name = p.name;
  const turned = p.rotation.some((r) => Math.abs(r) > 1e-9);
  p.name = `${name} blank`;
  const cut = combine(doc, 'subtract', plateId, [toolId], name);
  // the stress test still applies when the body's frame is the same
  if (sim?.body === plateId && !turned) doc.sim = { ...sim, body: cut };
  if (doc.run?.loads[plateId] !== undefined) {
    doc.run.loads[cut] = doc.run.loads[plateId];
    delete doc.run.loads[plateId];
  }
  return { plate: cut, wrapped: true };
}

/**
 * Fastens a component (a top-level library body) to a face of another body.
 * Mutates the doc; returns what was done. Throws when it cannot be mounted.
 */
export function mountComponent(doc: Doc, engine: GeometryEngine, id: string, target: MountTarget): MountReport {
  const n = getNode(doc, id);
  if (!doc.order.includes(id)) throw new Error(`${n.name} is part of another body. Mount the whole component.`);
  const found = mountSpecOf(doc, id);
  if (!found) {
    throw new Error(n.component ? `${n.name} has no mounting face or holes, so it cannot be mounted. Place it with move instead.` : `${n.name} is not a library component. Only components can be mounted.`);
  }
  const { def, spec } = found;
  let body = target.body;
  if (n.mount) body = remountTarget(doc, id, body);
  if (body === id) throw new Error('A component cannot be mounted on itself.');
  if (!doc.nodes[body] || !doc.order.includes(body)) throw new Error(`No top-level body with id "${target.body}" to mount on.`);
  const plateName = getNode(doc, body).name;

  const N = new Vector3(...target.normal);
  if (N.lengthSq() < 1e-12) throw new Error('normal must be a direction, for example [0, 0, 1]');
  N.normalize();
  const spin = target.spin ?? 0;
  const F = mountFrame(spec, target.point, [N.x, N.y, N.z], spin);
  const into = spec.into;
  const zNear = spec.face + into * standoffHeight(spec);

  const solid = engine.worldSolid(doc, body);
  if (!solid) throw new Error(`${plateName} has no solid shape to mount on.`);
  let mesh: PlateMesh;
  try {
    mesh = plateMesh(solid);
  } finally {
    solid.delete();
  }
  const toWorld = (x: number, y: number) => new Vector3(x, y, zNear).applyMatrix4(F);
  const thick = (x: number, y: number) => thicknessAt(mesh, toWorld(x, y), N);

  const screwT = (spec.screws?.at ?? []).map(([x, y]) => thick(x, y));
  const known = screwT.filter((t): t is number => t !== null).sort((a, b) => a - b);
  const t0 = thick(0, 0) ?? known[Math.floor(known.length / 2)] ?? null;
  if (t0 === null) {
    throw new Error(`There is no material of ${plateName} under that point. Pick a point on one of its flat faces, away from holes and edges.`);
  }

  // place the component
  const tag = n.component!;
  const placed = decompose(F.clone().multiply(composeMatrix(tag.origin.position, tag.origin.rotation).invert()));
  n.position = placed.position;
  n.rotation = placed.rotation;

  const warnings: string[] = [];
  const holes: string[] = [];
  const tools: string[] = [];
  const tool = (shape: ShapeType, name: string, params: ShapeParams, x: number, y: number, s: number) =>
    tools.push(plateTool(doc, F, N, zNear, shape, name, params, x, y, s));

  for (const p of spec.pass ?? []) {
    const t = thick(p.at[0], p.at[1]) ?? t0;
    if ('d' in p) {
      tool('cylinder', `Ø${p.d} opening`, { diameter: p.d, height: t + 2 }, p.at[0], p.at[1], t / 2);
      holes.push(`a Ø${mm(p.d)} opening`);
    } else {
      tool('box', `${p.w} × ${p.h} cut-out`, { width: p.w, depth: p.h, height: t + 2, corner_radius: p.r ?? 0 }, p.at[0], p.at[1], t / 2);
      holes.push(`a ${p.w} × ${mm(p.h)} cut-out`);
    }
  }

  if (spec.pocket) {
    const { d, depth, through } = spec.pocket;
    const pd = Math.min(depth, t0);
    tool('cylinder', `Ø${d} bearing pocket`, { diameter: d, height: pd + 1 }, 0, 0, (pd - 1) / 2);
    holes.push(`a Ø${mm(d)} pocket ${mm(pd)} deep`);
    if (t0 > depth + 0.2) {
      tool('cylinder', `Ø${through} shaft hole`, { diameter: through, height: t0 - pd + 2 }, 0, 0, (pd + t0) / 2);
      holes.push(`a Ø${mm(through)} hole through the rest for the shaft`);
    } else if (t0 < depth - 0.05) {
      warnings.push(`${plateName} is ${mm(t0)} thick, less than the ${mm(depth)} wide bearing, so it sticks out ${mm(depth - t0)}. Use a plate at least ${mm(depth + 1)} thick so the bearing is held all round with a shoulder behind it.`);
    }
  }

  // fasteners, as [kind, size, length, matrix in the component frame]
  const hw: { kind: HardwareTag['kind']; size: string; length?: number; M: Matrix4 }[] = [];
  const S = spec.screws;
  if (S) {
    const hs = holeSpec(S.size)!;
    const w = WASHERS[S.size][2];
    const m = NUTS[S.size][1];
    const at = (x: number, y: number, z: number, flip = false) => {
      const M = new Matrix4().makeTranslation(x, y, z);
      return flip ? M.multiply(new Matrix4().makeRotationX(Math.PI)) : M;
    };
    /** A screw whose head sits at z with its shank toward +Z (dir 1) or -Z (dir -1). */
    const screw = (x: number, y: number, z: number, dir: number, length: number) =>
      hw.push({ kind: 'screw', size: S.size, length, M: at(x, y, z, dir > 0) });
    const lengths = new Set<number>();
    let cbores = 0;
    S.at.forEach(([x, y], i) => {
      const t = screwT[i];
      if (t === null) {
        warnings.push(`Screw hole ${i + 1} of ${S.at.length} is off the edge of ${plateName} or over another hole, so it was left out. Move the ${def.name} or make the plate bigger.`);
        return;
      }
      tool('hole', `${S.size} clearance hole ${i + 1}`, { size: S.size, fit: 'normal', depth: t + 2 }, x, y, t / 2);
      const zFar = zNear + into * t;
      // screws from the far side into threads (the component's, or a standoff's)
      const fromFar = (thread: number) => {
        const c = chooseTapped(S.size, t, thread);
        if (!c) {
          warnings.push(`No stock ${S.size} screw suits a ${mm(t)} plate here. Use a thinner plate or threaded rod.`);
          return;
        }
        if (c.counterbore > 0) {
          tool('cylinder', `${S.size} counterbore ${i + 1}`, { diameter: hs.cboreDiameter, height: c.counterbore + 1 }, x, y, t + (1 - c.counterbore) / 2);
          cbores++;
        }
        let z = zFar - into * c.counterbore;
        if (c.washer) {
          hw.push({ kind: 'washer', size: S.size, M: at(x, y, z + (into * w) / 2) });
          z += into * w;
        }
        screw(x, y, z, -into, c.length);
        lengths.add(c.length);
      };
      if (S.kind === 'tapped') fromFar(S.depth);
      else if (S.kind === 'through') {
        const c = chooseThrough(S.size, S.depth, t);
        if (!c) {
          warnings.push(`No stock ${S.size} screw is long enough for the ${mm(S.depth)} flange and the ${mm(t)} plate. Use threaded rod and two nuts.`);
          return;
        }
        const zHead = spec.face - into * S.depth;
        hw.push({ kind: 'washer', size: S.size, M: at(x, y, zHead - (into * w) / 2) });
        screw(x, y, zHead - into * w, into, c.length);
        hw.push({ kind: 'washer', size: S.size, M: at(x, y, zFar + (into * w) / 2) });
        hw.push({ kind: 'nut', size: S.size, M: at(x, y, zFar + into * (w + m / 2)) });
        lengths.add(c.length);
      } else {
        const h = S.depth;
        const board = S.board ?? 1.6;
        hw.push({ kind: 'standoff', size: S.size, length: h, M: at(x, y, spec.face + (into * h) / 2) });
        const top = chooseTapped(S.size, board, h / 2, false);
        if (top) {
          screw(x, y, spec.face - into * board, into, top.length);
          lengths.add(top.length);
        }
        fromFar(h / 2);
      }
    });
    const used = screwT.filter((t) => t !== null).length;
    if (used) {
      holes.push(`${used} ${S.size} clearance hole${used === 1 ? '' : 's'} (Ø${mm(hs.normal)})${cbores ? `, ${cbores} counterbored so the heads sit below the surface` : ''}`);
    }
  }

  if (!tools.length) throw new Error(`${def.name} needs nothing cut to mount it.`);
  const toolId = tools.length > 1 ? combine(doc, 'union', tools[0], tools.slice(1), `${n.name} mounting holes`) : tools[0];
  getNode(doc, toolId).name = `${n.name} mounting holes`;
  const { plate, wrapped } = cutPlate(doc, body, toolId);

  // the fasteners, one body per kind and size
  const groups = new Map<string, typeof hw>();
  for (const h of hw) {
    const key = `${h.kind}|${h.size}|${h.length ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), h]);
  }
  const hardware: string[] = [];
  const tags: HardwareTag[] = [];
  for (const list of groups.values()) {
    const { kind, size, length } = list[0];
    const options: Record<string, string> = { size };
    if (length !== undefined) options.length = String(length);
    const ids = list.map((h) => insertComponent(doc, HARDWARE_COMPONENT[kind], options, decompose(F.clone().multiply(h.M))));
    const tag: HardwareTag = { kind, size, ...(length !== undefined ? { length } : {}), count: ids.length };
    const name = ids.length > 1 ? `${size}${length ? ` × ${length}` : ''} ${HARDWARE_WORD[kind][1]} (${ids.length})` : getNode(doc, ids[0]).name;
    const gid = ids.length > 1 ? combine(doc, 'union', ids[0], ids.slice(1), name) : ids[0];
    getNode(doc, gid).hardware = tag;
    hardware.push(gid);
    tags.push(tag);
  }

  n.mount = { plate, cut: toolId, hardware, wrapped, point: [...target.point], normal: [N.x, N.y, N.z], spin, thickness: t0 };

  if (S?.kind === 'tapped' && screwT.some((t) => t !== null)) {
    const engaged = tags.find((t) => t.kind === 'screw');
    if (engaged && S.depth < nominal(S.size)) warnings.push(`The ${def.name} has only ${mm(S.depth)} of thread, so do not overtighten the screws.`);
  }
  if (spec.note) warnings.push(spec.note);

  const parts = tags.map(describeHardware);
  const how = S?.kind === 'tapped' ? ' into its tapped holes' : S?.kind === 'through' ? ' through its flange, with nuts on the far side' : S?.kind === 'standoff' ? ` on ${mm(S.depth)} standoffs` : '';
  const summary = `Mounted ${n.name} on ${plateName} (${mm(t0)} thick)`
    + (parts.length ? ` with ${listText(parts)}${how}` : '')
    + `. Cut ${listText(holes)}.`;
  return { component: id, plate, thickness: t0, hardware: tags, holes, warnings, summary };
}

/** "a" or "an" before a word or number, as it is said. */
function article(word: string): string {
  return /^(8|11|18|[aeio])/i.test(word) ? 'an' : 'a';
}

function listText(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Unmounts first when the component is already mounted, and says which body the target is now. */
function remountTarget(doc: Doc, id: string, body: string): string {
  const old = getNode(doc, id).mount!;
  const plate = unmountComponent(doc, id);
  return body === old.plate && plate ? plate : body;
}

/**
 * Takes a mount back off: deletes the fasteners and the holes (turning the plate
 * back into the plain body it was, when Mount made it a cut body). The
 * component stays where it is. Returns the plate's id afterwards.
 */
export function unmountComponent(doc: Doc, id: string): string | null {
  const n = doc.nodes[id];
  const m = n?.mount;
  if (!m) return null;
  delete n.mount;
  deleteNodes(doc, m.hardware.filter((h) => doc.nodes[h]));
  let plate: string | null = doc.nodes[m.plate] ? m.plate : null;
  if (plate && doc.nodes[m.cut]?.parent === plate) {
    deleteNodes(doc, [m.cut]);
    const p = doc.nodes[plate];
    if (m.wrapped && p?.kind === 'combine' && p.children.length === 1 && doc.order.includes(plate)) {
      const sim = doc.sim;
      const name = p.name;
      const [inner] = ungroup(doc, plate);
      getNode(doc, inner).name = name;
      if (sim?.body === plate) doc.sim = { ...sim, body: inner };
      plate = inner;
    }
  }
  return plate;
}

// ---------------------------------------------------------------------------
// Changing a component where it is
// ---------------------------------------------------------------------------

/**
 * Rebuilds a component with different options (size, gearbox...) in the same
 * place, keeping its id so drives and loads still apply. A mounted component is
 * mounted again with screws to suit.
 */
export function rebuildComponent(doc: Doc, engine: GeometryEngine, id: string, options: Record<string, unknown>): MountReport | null {
  const n = getNode(doc, id);
  const tag = n.component;
  const def = tag && getComponent(tag.id);
  if (!tag || !def) throw new Error(`${n.name} is not a library component.`);
  if (!doc.order.includes(id)) throw new Error(`${n.name} is part of another body.`);
  const opts = componentOptions(def, { ...tag.options, ...options });
  const frame = componentOf(doc, id)!.frame;
  // an engine drawn as several bodies is drawn again as several, each in the place of the old one
  const covers = coversOf(doc, id);
  if (covers.length) {
    const was = def.power?.(componentOptions(def, tag.options)), now = def.power?.(opts);
    const fresh = placeComponent(doc, def.id, opts, frame, { apart: true });
    [id, ...covers].forEach((old, i) => {
      const { visible, color, name } = getNode(doc, old), f = getNode(doc, fresh[i]);
      for (const d of descendants(doc, old)) delete doc.nodes[d];
      doc.nodes[old] = { ...f, id: old, visible, color, ...(i ? { name } : {}) } as DocNode;
      if (isGroup(f)) for (const c of f.children) getNode(doc, c).parent = old;
      delete doc.nodes[fresh[i]];
    });
    doc.order = doc.order.filter((o) => !fresh.includes(o));
    // what it turns is turned by what the new one gives
    if (was && now) for (const j of doc.joints ?? []) if (j.on === id && j.drive?.motor && j.drive.motor.torque === was.torque) {
      j.drive.motor = { torque: now.torque, ...(now.watts ? { power: now.watts } : {}), ...(now.droop ? { droop: now.droop } : {}) };
      j.drive.speed = Math.sign(j.drive.speed) * now.rpm;
    }
    return null;
  }
  const mount = n.mount;
  const plate = mount ? unmountComponent(doc, id) : null;
  const fresh = insertComponent(doc, def.id, opts, decompose(frame));
  for (const d of descendants(doc, id)) delete doc.nodes[d];
  const f = getNode(doc, fresh);
  doc.nodes[id] = { ...f, id, parent: n.parent, visible: n.visible } as DocNode;
  if (isGroup(f)) for (const c of f.children) getNode(doc, c).parent = id;
  delete doc.nodes[fresh];
  doc.order = doc.order.filter((o) => o !== fresh);
  if (mount && plate) return mountComponent(doc, engine, id, { body: plate, point: mount.point, normal: mount.normal, spin: mount.spin });
  return null;
}

// ---------------------------------------------------------------------------
// Suggestions: gearboxes, couplings, gear stages
// ---------------------------------------------------------------------------

export type SuggestionAction =
  | { kind: 'option'; key: string; value: string }
  | { kind: 'coupling'; bore1: string; bore2: string }
  | { kind: 'gears'; pinion: number; wheel: number; module: number };

export interface Suggestion {
  id: string;
  title: string;
  detail: string;
  action: SuggestionAction;
}

const fmtNm = (t: number) => (t < 0.1 ? `${Number((t * 1000).toPrecision(3))} mN·m` : `${Number(t.toPrecision(3))} N·m`);
const fmtRpm = (r: number) => `${Math.round(r).toLocaleString('en')} rpm`;
const boreText = (b: string) => b;

/** Gearboxes, couplings and gear stages that fit a component, best first. */
export function suggestionsFor(doc: Doc, id: string): Suggestion[] {
  const n = doc.nodes[id];
  const tag = n?.component;
  const def = tag && getComponent(tag.id);
  if (!tag || !def) return [];
  let opts: Record<string, string>;
  try {
    opts = componentOptions(def, tag.options);
  } catch {
    return [];
  }
  const spec = def.mount?.(opts);
  const b = def.behaviour?.(opts);
  const out: Suggestion[] = [];

  const gearbox = def.options?.find((o) => o.key === 'gearbox');
  if (gearbox && b?.kind === 'stepper') {
    for (const v of gearbox.values) {
      if (v === opts.gearbox) continue;
      const s = def.behaviour!({ ...opts, gearbox: v }) as StepperSpec;
      out.push({
        id: `gearbox-${v}`,
        title: v === 'None' ? 'No gearbox' : `${v} planetary gearbox`,
        detail: `Holds up to ${fmtNm(s.holdingTorque)}; full torque up to about ${fmtRpm(s.cornerRpmPerVolt * s.volts)} on ${s.volts} V.`,
        action: { kind: 'option', key: 'gearbox', value: v },
      });
    }
  }

  const speed = def.options?.find((o) => o.key === 'speed');
  if (speed && b?.kind === 'dc') {
    const i = speed.values.indexOf(opts.speed);
    for (const v of [speed.values[i - 1], speed.values[i + 1]]) {
      if (!v) continue;
      const s = def.behaviour!({ ...opts, speed: v });
      if (s.kind !== 'dc') continue;
      out.push({
        id: `speed-${v}`,
        title: `${v} rpm gearbox`,
        detail: `${Number(v) < Number(opts.speed) ? 'Slower and stronger' : 'Faster and weaker'}: ${fmtRpm(Number(v))} with no load on ${s.volts} V; stalls at ${fmtNm(s.stallTorque ?? 0)}.`,
        action: { kind: 'option', key: 'speed', value: v },
      });
    }
  }

  if (b?.kind === 'dc' && !speed && spec?.shaft) {
    const m = spec.shaft.d <= 2 ? 0.5 : 1;
    for (const [z1, z2] of [[12, 36], [12, 60]] as const) {
      const ratio = z2 / z1;
      out.push({
        id: `gears-${z1}-${z2}`,
        title: `${ratio}:1 gear stage`,
        detail: `A ${z1}-tooth pinion on the shaft drives a ${z2}-tooth gear (module ${m}) on an axle: about ${fmtRpm(b.rpm / ratio)} with no load and ${ratio} × the torque.`,
        action: { kind: 'gears', pinion: z1, wheel: z2, module: m },
      });
    }
  }

  if (spec?.shaft) {
    const d = spec.shaft.d;
    const bore1 = COUPLING_BORES.find((x) => Math.abs(Number(x) - d) < 1e-6);
    if (bore1) {
      const bigger = d >= 5 && d < 8 ? '8' : COUPLING_BORES.find((x) => Number(x) > d + 0.5);
      for (const bore2 of [...new Set([bore1, bigger].filter((x): x is string => !!x))]) {
        const L = couplingLength(Number(bore1), Number(bore2));
        const what = bore2 === '8' && d >= 5 && d < 8 ? 'an 8 mm leadscrew (T8) or shaft' : `a Ø${bore2} mm shaft`;
        out.push({
          id: `coupling-${bore1}-${bore2}`,
          title: `${boreText(bore1)} × ${boreText(bore2)} mm coupling`,
          detail: `Joins this Ø${bore1} mm shaft to ${what}. ${L} mm long; half of it goes over this shaft.`,
          action: { kind: 'coupling', bore1, bore2 },
        });
      }
    }
  }
  return out;
}

export interface SuggestionResult {
  summary: string;
  added: string[];
  warnings: string[];
}

/** Applies one of `suggestionsFor`'s suggestions. Mutates the doc. */
export function applySuggestion(doc: Doc, engine: GeometryEngine, id: string, suggestionId: string): SuggestionResult {
  const s = suggestionsFor(doc, id).find((x) => x.id === suggestionId);
  const n = getNode(doc, id);
  if (!s) {
    const ids = suggestionsFor(doc, id).map((x) => x.id);
    throw new Error(`No suggestion "${suggestionId}" for ${n.name}.${ids.length ? ` Use one of: ${ids.join(', ')}` : ''}`);
  }
  const a = s.action;
  if (a.kind === 'option') {
    const report = rebuildComponent(doc, engine, id, { [a.key]: a.value });
    return {
      summary: `Changed ${n.name} to ${getNode(doc, id).name}.${report ? ` ${report.summary}` : ''}`,
      added: [],
      warnings: report?.warnings ?? [],
    };
  }
  const found = mountSpecOf(doc, id);
  const c = componentOf(doc, id);
  if (!found?.spec.shaft || !c) throw new Error(`${n.name} has no output shaft.`);
  const { spec } = found;
  const shaft = spec.shaft!;
  const F = c.frame;
  const warnings: string[] = [];
  // where the plate ends along the shaft, when the shaft goes through it
  const mount = n.mount;
  const clear = mount && spec.into > 0 ? spec.face + mount.thickness + 0.5 : -Infinity;
  const place = (x: number, y: number, z: number, turn = 0) => decompose(F.clone().multiply(composeMatrix([x, y, z], [0, 0, turn])));

  if (a.kind === 'coupling') {
    const L = couplingLength(Number(a.bore1), Number(a.bore2));
    const z0 = Math.max(shaft.tip - L / 2, clear);
    const inside = shaft.tip - z0;
    if (inside < L / 3) warnings.push(`Only ${mm(inside)} of the shaft reaches into the coupling. A longer shaft, or a thinner plate, would grip better.`);
    const cid = insertComponent(doc, 'shaft-coupling', { bore1: a.bore1, bore2: a.bore2 }, place(shaft.at[0], shaft.at[1], r2(z0)));
    return { summary: `Added ${article(s.title)} ${s.title} on the shaft of ${n.name}.`, added: [cid], warnings };
  }

  // a gear stage: pinion on the shaft, a gear beside it on an axle
  const { pinion: z1, wheel: z2, module: m } = a;
  const t = Math.max(3, 4 * m);
  const zg = Math.max(shaft.tip - t / 2 - 0.5, clear + t / 2);
  if (zg + t / 2 > shaft.tip + 1e-6) warnings.push(`The shaft ends ${mm(zg + t / 2 - shaft.tip)} short of the pinion's far face. Move the pinion down or use a thinner plate.`);
  const centres = (m * (z1 + z2)) / 2;
  const wheelBore = Math.max(3, 4 * m);
  // put the gear where the plate is under it, so its axle has something to stand on
  let dir: Vec2 = [1, 0];
  if (mount && doc.nodes[mount.plate]) {
    const solid = engine.worldSolid(doc, mount.plate);
    if (solid) {
      try {
        const mesh = plateMesh(solid);
        const zNear = spec.face + spec.into * standoffHeight(spec);
        const N = new Vector3(...mount.normal);
        const ok = ([dx, dy]: Vec2) => thicknessAt(mesh, new Vector3(shaft.at[0] + dx * centres, shaft.at[1] + dy * centres, zNear).applyMatrix4(F), N) !== null;
        dir = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as Vec2[]).find(ok) ?? dir;
      } finally {
        solid.delete();
      }
    }
  }
  const [wx, wy] = [shaft.at[0] + dir[0] * centres, shaft.at[1] + dir[1] * centres];
  const gear = (name: string, teeth: number, bore: number, x: number, y: number, turn: number) => {
    const p = place(x, y, r2(zg), turn);
    return addPart(doc, {
      shape: 'gear', name, params: { module: m, teeth, thickness: t, bore_diameter: bore },
      position: p.position, rotation: p.rotation, material: 'acetal_pom',
    });
  };
  // turn the gear half a tooth so a gap faces the pinion's tooth
  const pointing = (Math.atan2(dir[1], dir[0]) * 180) / Math.PI;
  const half = z2 % 2 === 0 ? 180 / z2 : 0;
  const pinionId = gear(`Pinion (${z1} teeth)`, z1, shaft.d, shaft.at[0], shaft.at[1], pointing);
  const wheelId = gear(`Gear (${z2} teeth)`, z2, wheelBore, wx, wy, pointing + half);
  const base = Number.isFinite(clear) ? clear - 0.5 : zg - t / 2 - 8;
  const top = zg + t / 2 + 1;
  const p = place(wx, wy, r2((base + top) / 2));
  const axle = addPart(doc, {
    shape: 'cylinder', name: 'Gear axle', params: { diameter: wheelBore, height: r2(top - base) },
    position: p.position, rotation: p.rotation, material: 'steel_1018',
  });
  return {
    summary: `Added ${article(s.title)} ${s.title}: a ${z1}-tooth pinion on the shaft of ${n.name} and a ${z2}-tooth gear on an axle ${mm(centres)} away. Open Run to see it turn.`,
    added: [pinionId, wheelId, axle],
    warnings,
  };
}
