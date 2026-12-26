/**
 * Physics mode, step 1: reads a design into rigid bodies, joints, motors and
 * gear couplings for the physics engine (src/physics/world.ts).
 *
 * - What turns together in Run mode (a gear, its shaft, a motor's rotor) is one
 *   body, hinged to what holds it: the motor it sits on, or the part its pin turns in.
 * - Pins that turn freely in holes are hinges; pins in slots slide and turn.
 * - Other parts that touch are joined, as if glued or bolted, unless set loose.
 * - Each part weighs what its material and real shape weigh, and spins as its
 *   shape spins (a rim-heavy wheel keeps going longer).
 * - Rubber, silicone, TPU and foam parts that are long and thin bend: they are
 *   split into short pieces joined by springs as stiff as the material.
 * - A coil spring squashes between what its two ends touch, and pushes back as
 *   hard as its wire and coils say.
 * - A belt is held with what holds its rollers, keeps its rollers turning
 *   together (like gears in mesh) and carries what sits on it at its rollers' speed.
 *
 * Lengths are mm, masses kg, times s. Everything here is in world space as the
 * design is drawn.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Manifold } from 'manifold-3d';
import type { Doc, DocNode, PhysicsBodySetting, PhysicsSettings, Vec3 } from '../core/types';
import type { GeometryEngine } from '../core/kernel';
import { getMaterial, SOFT_E, surfaceOf } from '../core/materials';
import { componentOf, CONVEYOR_TOP, knownKg } from '../core/components';
import { topLevelOf, worldMatrix } from '../core/doc';
import { dcModel, stepperTorque, withoutRotors, TOUCH, type DcModel } from '../core/mechanism';
import { whatWorks, wiredMotors, type Lack, type Working } from '../core/powered';
import { elecHulls } from '../circuit/electronics';
import { pinPairs } from '../core/linkage';
import { pressed } from '../core/jointmotion';
import { rigidSets } from '../core/joints';
import { AIR, buildEnvironment, type Environment } from './environments';
import { springFacts, type CoilSpec } from '../core/helix';
import { aboutAxis, addDisc, addIntegrals, centreOf, massFrom, meshIntegrals, principal, type M3, type MassProps, type V3 } from './mass';

export const DEFAULT_PHYSICS: PhysicsSettings = { gravity: 9.81, floor: true, bodies: {}, speed: 1 };
export const EARTH_G = 9.81;

/** The conveyor belt component: its belt surface moves things along. */
export const CONVEYOR_ID = 'conveyor-belt';
export const DEFAULT_BELT_SPEED = 100;

export function physicsSettings(doc: Doc): PhysicsSettings {
  const p = doc.physics;
  return { ...DEFAULT_PHYSICS, ...p, bodies: p?.bodies ?? {} };
}

export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
}

/** Something drawn: a whole body, a motor without its turning parts, or one of those parts. */
export interface PhysPiece {
  /** The top-level body it belongs to. */
  id: string;
  role: 'body' | 'still' | 'rotor';
  /** The node drawn: the body itself, or a rotor part inside a motor. */
  node: string;
  /** World mm, where the physics starts. */
  mesh: MeshData;
  /** False when the shape has hollows a single convex hull would fill (a plate with a hole, a U bracket). */
  convex: boolean;
  /** Weighs but does not collide: a belt, whose moving runs do the touching. */
  ghost?: boolean;
  /** The plain shapes it knocks against, by their corners, when those are known without working them out. */
  hulls?: Float32Array[];
  /** How much it grips what it slides on, when that is less than its material would. */
  slip?: number;
}

/** A coil spring: it squashes between its two ends, each held by the body it touches. */
export interface CoilRun {
  spec: CoilSpec;
  /** From its own frame (axis Z, middle at the origin) to the design's. */
  frame: Matrix4;
  /** N/mm along it, and how far it squashes before its coils touch, mm. */
  rate: number;
  travel: number;
  /** N·mm for each radian it is bent and twisted. */
  bend: number;
  twist: number;
  /** The body each end is held by, -Z end first; -1 where it is free. */
  ends: [number, number];
}

/** A long soft part, split into pieces along its length that bend at springy joints. */
export interface SoftSpec {
  coil?: CoilRun;
  /** Unit, along its length. */
  axis: V3;
  /** On the centre line. */
  origin: V3;
  /** Where it starts and ends along `axis`, from `origin`. */
  t0: number;
  t1: number;
  segments: number;
  /** Young's and shear modulus, Pa. */
  E: number;
  G: number;
  density: number;
  /** The pieces, end to end along `axis`: each one's shape and mass (kg/mm³ density applied). */
  pieces: { mesh: MeshData; mass: MassProps }[];
}

export interface PhysBody {
  index: number;
  name: string;
  /** Top-level bodies it moves. */
  bodies: string[];
  pieces: PhysPiece[];
  fixed: boolean;
  mass: MassProps;
  friction: number;
  restitution: number;
  /** Spin at the start: a unit axis and rad/s. */
  /** A motor spins it fast: a propeller, a pulley on a shaft. */
  whirls?: boolean;
  spin?: { axis: V3; omega: number };
  /** mm/s at the start. */
  velocity?: V3;
  soft?: SoftSpec;
  /** Gear teeth: kept from colliding with the gears they mesh with (the coupling turns them). */
  gears: boolean;
  /** From the design's pose to where the physics starts (gears turned so their teeth sit in gaps). */
  start: Matrix4;
  /** Round about its axle: a stack of smooth discs, so it rolls without bumps. `t` is along `axis` from `at`. */
  round?: { at: V3; axis: V3; discs: { t0: number; t1: number; r: number }[] };
  /** mm to raise it at the start: a loose assembly drawn partly below the grid starts standing on it. */
  lift?: number;
}

/** What moves a joint, in the engine's terms: radians or mm, and kg·mm²/s² or kg·mm/s². */
export interface PhysDrive {
  mode: 'run' | 'swing' | 'to' | 'keys';
  speed: number;
  to: number;
  force: number;
  /** Moves the machine it is on along the ground: the arrow keys work it. */
  rolls: boolean;
  keys?: [string, string];
  /** A motor with only so much pull: N·m at most, and W where its power is limited. `speed` is what it reaches with no load. */
  motor?: { torque: number; power?: number; droop?: number };
}

export interface PhysJoint {
  /** hinge: turns about `axis` at `at`. slide: goes along it. slot: turns, and slides along `slide.dir` between lo and hi. weld: held together. */
  kind: 'hinge' | 'slide' | 'slot' | 'weld';
  a: number;
  b: number;
  at: V3;
  axis: V3;
  slide?: { dir: V3; lo: number; hi: number };
  /** The design's joint it is, when a joint says so rather than the shapes. */
  id?: string;
  name?: string;
  /** How far it goes from where it starts, rad or mm. */
  limits?: [number, number];
  drive?: PhysDrive;
  /** Turns about the upright through it too, this far each way (rad), as the front wheels of a car. */
  steer?: number;
  /** Rad: a knuckle that turns this far each way about its own upright axis when steered. */
  knuckle?: number;
  /** A wheel on the ground: which way it turns about its axis when its machine goes forward. */
  way?: 1 | -1;
  /** A pedal: what it does, how far it goes when pressed right down (rad, signed), and for a brake how hard it holds in all (N·m) and what (joints by id; none named: every wheel on the ground). */
  pedal?: { does: 'throttle' | 'brake'; to: number; torque: number; on?: string[] };
}

/** What a brake holds with when nothing says, N·m: a kart's disc on its axle. */
export const BRAKE_TORQUE = 200;

export interface PhysMotor {
  driver: string;
  name: string;
  kind: 'dc' | 'stepper' | 'servo' | 'fan' | 'engine';
  rotor: number;
  housing: number;
  /** World, at the start; it turns with the housing. */
  axis: V3;
  at: V3;
  /** Volts at its terminals, signed for direction (DC motors and fans). 0: unpowered. */
  volts: number;
  dc?: DcModel & { /** A fan's blades push air: N·m per (rad/s)². */ air?: number };
  /** Engines, and motors that bring their own power: what they pull with, and how fast (rad/s, signed). */
  engine?: PhysDrive;
  /** Steppers: speed asked for (rad/s, signed) and the torque it has there (N·m). */
  stepper?: { omega: number; torque: number };
  /** Servos: angle to head for from the start (rad), whether it sweeps 0 to 180°, and its torque (N·m). */
  servo?: { target: number; sweep: boolean; torque: number; omega: number };
  /** It drives wheels on the ground: which way it turns to go forward. */
  way?: 1 | -1;
  /** A fan: how hard the air it moves pushes it along its axis, kg·mm/s² per (rad/s)². */
  wind?: number;
  /** Worked by a circuit in the design: which part it is there, and the volts it is made for. */
  wired?: { circuit: string; ref: string; volts: number };
}

export interface PhysGear {
  a: number;
  b: number;
  /** Speed of b about axisB per unit speed of a about axisA, each relative to what holds it. */
  ratio: number;
  axisA: V3;
  axisB: V3;
  /** Points on the two axes, world. */
  atA: V3;
  atB: V3;
  /** The bodies the two gears turn in (their hinge partners), or -1. */
  supportA: number;
  supportB: number;
}

/** One of the shafts (or slides) a link ties together. */
export interface PhysTerm {
  body: number;
  /** What it turns or slides in, or -1. */
  support: number;
  axis: V3;
  at: V3;
  /** Its share: the link keeps the sum of every share × speed at 0, each speed being about (or along) its axis against its support. */
  c: number;
  slides?: boolean;
}

/** Gears, a chain or belt, a differential, a rack or a screw: speeds that have to add up to nothing. */
export interface PhysLink {
  id?: string;
  name?: string;
  terms: PhysTerm[];
}

/** A gear pair as a link. */
export const gearLink = (g: PhysGear): PhysLink => ({ terms: [
  { body: g.a, support: g.supportA, axis: g.axisA, at: g.atA, c: -g.ratio },
  { body: g.b, support: g.supportB, axis: g.axisB, at: g.atB, c: 1 },
] });

/** A straight run of a belt that things ride on: a box just proud of it, moving along `dir` as the belt goes forward. */
export interface PhysBeltRun {
  dir: V3;
  centre: V3;
  half: V3;
  rotation: [number, number, number, number];
}

/** A belt (a belt part, or a conveyor's): where things ride on it, and how fast it goes. */
export interface PhysBelt {
  /** The belt part or conveyor. */
  id: string;
  name: string;
  /** The model body it moves with. */
  body: number;
  /** Its runs that face up, world where the design draws them. */
  runs: PhysBeltRun[];
  /** mm/s along each run when no roller drives it. */
  speed: number;
  /** The roller that sets its speed: (its spin − its support's) about `axis` (world as drawn, turning with the belt's body) × `radius`. */
  drive?: { body: number; support: number; axis: V3; radius: number };
  /** Bodies it passes through: the rollers it goes round. */
  through: number[];
}

export interface PhysicsModel {
  bodies: PhysBody[];
  joints: PhysJoint[];
  motors: PhysMotor[];
  gears: PhysGear[];
  /** The design's own links between shafts. */
  links: PhysLink[];
  belts: PhysBelt[];
  /** Bodies that joints make one machine: what already touches or overlaps in it does not push itself apart. */
  machines: number[][];
  /** The main body of the machine that drives about, for the camera to go along with. */
  driven: number | null;
  /** Height of the floor's top (the grid, 0; the bed, in water), or null for no floor. */
  floor: number | null;
  /** Where it is tried out: the ground, what stands on it, the water and the air. */
  env: Environment;
  /** The design's size, mm (the diagonal of its bounding box). */
  size: number;
  /** Fastest expected turning, rad/s: sets how finely time is stepped. */
  maxOmega: number;
  gravity: number;
  notes: string[];
  /** The design it was read from, with only what can really move it. */
  doc: Doc;
  /** What does not move, for want of a motor, a battery or something to steer it. */
  lacks: Lack[];
  /** A flight controller is aboard (or nobody asks for one): without it nothing keeps a drone level. */
  brain: boolean;
}

const DIRS: Record<NonNullable<PhysicsBodySetting['launch']>['dir'], V3> = {
  '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1],
};
const RPM = Math.PI / 30;
const isCutter = (n: DocNode) => n.kind === 'part' && n.shape === 'hole';
const v3 = (v: Vector3): V3 => [v.x, v.y, v.z];

/** Components are not solid plastic: motors are mostly copper and steel, cells mostly metal. g/cm³. */
function densityOf(doc: Doc, id: string, n: DocNode): number {
  const kind = componentOf(doc, id)?.behaviour?.kind;
  if (kind === 'dc' || kind === 'stepper' || kind === 'servo') return 3.2;
  if (kind === 'fan') return 0.6;
  if (kind === 'battery') return 2.6;
  return getMaterial(n.material).density;
}

function meshOf(solid: Manifold, transform?: Matrix4): MeshData {
  const m = solid.getMesh();
  const n = m.numProp, P = m.vertProperties;
  const positions = new Float32Array((P.length / n) * 3);
  const v = new Vector3();
  for (let i = 0, j = 0; i < P.length; i += n, j += 3) {
    v.set(P[i], P[i + 1], P[i + 2]);
    if (transform) v.applyMatrix4(transform);
    positions[j] = v.x;
    positions[j + 1] = v.y;
    positions[j + 2] = v.z;
  }
  return { positions, indices: new Uint32Array(m.triVerts) };
}

function isConvex(solid: Manifold): boolean {
  const hull = solid.hull();
  try {
    const hv = hull.volume();
    return hv <= 0 || solid.volume() / hv > 0.9;
  } finally {
    hull.delete();
  }
}

class UnionFind {
  parent: number[] = [];
  add(): number {
    this.parent.push(this.parent.length);
    return this.parent.length - 1;
  }
  find(i: number): number {
    while (this.parent[i] !== i) i = this.parent[i] = this.parent[this.parent[i]];
    return i;
  }
  union(a: number, b: number) {
    this.parent[this.find(a)] = this.find(b);
  }
}

/** Reads the design into the physics model. */
export function buildPhysicsModel(design: Doc, engine: GeometryEngine, works: Working = whatWorks(design, engine)): PhysicsModel {
  // only what has something real to move it
  const { doc, mech, state } = works;
  const settings = physicsSettings(doc);
  const notes: string[] = [];
  const sets = rigidSets(doc);
  notes.push(...sets.notes);
  const set = (id: string): PhysicsBodySetting => settings.bodies[id] ?? {};

  // the bodies that take part: visible, solid, not wires
  const tops = doc.order.filter((id) => {
    const n = doc.nodes[id];
    return n && n.visible && !isCutter(n) && !n.route;
  });
  const solids = new Map<string, Manifold>();
  const boxes = new Map<string, { min: V3; max: V3 }>();
  const disposables: Manifold[] = [];
  try {
    for (const id of tops) {
      const s = engine.worldSolid(doc, id);
      if (!s || s.isEmpty()) {
        s?.delete();
        continue;
      }
      solids.set(id, s);
      const b = s.boundingBox();
      boxes.set(id, { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] });
    }
    const present = tops.filter((id) => solids.has(id));
    // coil springs: held by what their ends touch, never one piece with it
    const coils = new Map<string, CoilRun>();
    for (const id of present) {
      const run = set(id).hold === 'fixed' ? null : coilRun(doc, id);
      if (run) coils.set(id, run);
    }
    const touching = (a: string, b: string, within = TOUCH) => {
      const A = boxes.get(a), B = boxes.get(b);
      const sa = solids.get(a), sb = solids.get(b);
      if (!A || !B || !sa || !sb) return false;
      for (let k = 0; k < 3; k++) if (A.min[k] - within > B.max[k] || B.min[k] - within > A.max[k]) return false;
      return sa.minGap(sb, within + 0.01) <= within;
    };

    // ---------------------------------------------------------------- units
    // one per turning group (its bodies and its motors' rotors), one per other body
    const uf = new UnionFind();
    const unitOf = new Map<string, number>();
    const groupUnit = new Map<number, number>();
    const unitGroup = new Map<number, number>();
    for (const g of mech.groups) {
      const bodies = g.bodies.filter((b) => solids.has(b));
      const rotors = g.drivers.some((d) => mech.drivers.find((x) => x.id === d)?.rotors.length);
      if (!bodies.length && !rotors) continue;
      const u = uf.add();
      groupUnit.set(g.index, u);
      unitGroup.set(u, g.index);
      // what joints say is on the shaft comes before what only touches it, such as its bearings
      const own = [...new Set(bodies.map((b) => sets.of.get(b)).filter((s) => s !== undefined))];
      const geared = g.gears.map((x) => sets.of.get(x.body));
      const main = own.find((s) => sets.moving.has(s) && geared.includes(s)) ?? own.find((s) => sets.moving.has(s)) ?? own.find((s) => !sets.ground.has(s) && !mech.drivers.some((d) => sets.of.get(d.id) === s));
      for (const b of bodies) { if (coils.has(b)) continue; const s = sets.of.get(b); if (s === undefined || s === main) unitOf.set(b, u); }
    }
    for (const id of present) if (!unitOf.has(id)) unitOf.set(id, uf.add());
    const isGroup = (u: number) => unitGroup.has(u);
    // joints say outright what is one piece: that comes before anything guessed from the shapes
    const setOf = (id: string) => (coils.has(id) ? undefined : sets.of.get(id));
    const firstOf = new Map<number, number>();
    for (const id of present) {
      const s = setOf(id);
      if (s === undefined) continue;
      if (firstOf.has(s)) uf.union(unitOf.get(id)!, firstOf.get(s)!);
      else firstOf.set(s, unitOf.get(id)!);
    }
    let ground = -1;
    if (sets.ground.size || sets.free.some((j) => j.on === null)) {
      ground = uf.add();
      for (const s of sets.ground) if (firstOf.has(s)) uf.union(ground, firstOf.get(s)!);
    }
    /** Both in joints, but not one piece: only their joints hold them. */
    const toldApart = (a: string, b: string) => setOf(a) !== undefined && setOf(b) !== undefined && setOf(a) !== setOf(b);

    // ---------------------------------------------------------------- joints
    type RawJoint = Omit<PhysJoint, 'a' | 'b'> & { ua: number; ub: number };
    const raw: RawJoint[] = [];
    const hinged = new Set<string>();
    const pairKey = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const welds: [number, number][] = [];
    for (const j of sets.free) {
      const ua = unitOf.get(j.parts[0]), ub = j.on === null ? ground : unitOf.get(j.on);
      if (ua === undefined || ub === undefined) continue;
      const turn = j.joint.kind === 'turn', unit = turn ? Math.PI / 180 : 1;
      const d = j.joint.drive;
      raw.push({
        kind: turn ? 'hinge' : 'slide', ua, ub, at: v3(j.at), axis: v3(j.axis), id: j.joint.id, name: j.joint.name,
        ...(j.joint.range ? { limits: [j.joint.range[0] * unit, j.joint.range[1] * unit] as [number, number] } : {}),
        ...(j.joint.steer ? { [Math.abs(j.axis.z) > 0.7 ? 'knuckle' : 'steer']: (j.joint.steer * Math.PI) / 180 } : {}),
        ...(j.joint.pedal ? { pedal: { does: j.joint.pedal.does, to: pressed(j.joint) * (Math.PI / 180), torque: j.joint.pedal.torque ?? BRAKE_TORQUE, on: j.joint.pedal.on } } : {}),
        // the force is in N·m or N; 0 until it is worked out from the machine's weight
        ...(j.joint.way || d?.rolls ? { way: j.joint.way ?? (Math.sign(d!.speed) as 1 | -1) } : {}),
        ...(d ? { drive: { mode: d.mode, speed: d.speed * (turn ? RPM : 1), to: (d.to ?? 0) * unit, force: (d.motor?.torque ?? d.force ?? 0) * (turn ? 1e6 : 1e3), rolls: !!d.rolls, keys: d.keys, ...(d.motor ? { motor: d.motor } : {}) } } : {}),
      });
      hinged.add(pairKey(ua, ub));
    }
    // motors: the rotor's group turns in the housing
    const motorJoint = new Map<string, { group: number; housing: number }>();
    for (const d of mech.drivers) {
      const housing = unitOf.get(d.id);
      const gu = groupUnit.get(d.group);
      if (housing === undefined || gu === undefined) continue;
      raw.push({ kind: 'hinge', ua: gu, ub: housing, at: v3(d.axis.origin), axis: v3(d.axis.dir) });
      hinged.add(pairKey(gu, housing));
      motorJoint.set(d.id, { group: gu, housing });
    }
    // pins in holes and slots
    const { pairs } = pinPairs(doc);
    for (const p of pairs) {
      // a motor's shaft through a clearance hole: the motor is held by its mounting, not by its own shaft
      if (mech.drivers.some((d) => d.id === p.pinBody)) continue;
      const ua = unitOf.get(p.pinBody), ub = unitOf.get(p.holeBody);
      if (ua === undefined || ub === undefined || ua === ub || uf.find(ua) === uf.find(ub) || toldApart(p.pinBody, p.holeBody)) continue;
      if (p.fit === 'grip') {
        if (!(isGroup(ua) && isGroup(ub))) welds.push([ua, ub]);
        continue;
      }
      const slide = p.hole.kind === 'slot' && p.hole.slide ? p.hole.slide : null;
      if (slide) {
        const dir = new Vector3(...slide.dir).normalize();
        const centre = new Vector3(...p.hole.origin);
        const t = p.at.clone().sub(centre).dot(dir);
        raw.push({ kind: 'slot', ua, ub, at: v3(p.at), axis: v3(p.dir), slide: { dir: v3(dir), lo: -slide.half - t, hi: slide.half - t } });
      } else {
        raw.push({ kind: 'hinge', ua, ub, at: v3(p.at), axis: v3(p.dir) });
      }
      hinged.add(pairKey(ua, ub));
    }
    // a turning group held by nothing else turns on whatever it touches, as Run mode shows it
    for (const g of mech.groups) {
      const gu = groupUnit.get(g.index);
      if (gu === undefined || raw.some((j) => uf.find(j.ua) === uf.find(gu) || uf.find(j.ub) === uf.find(gu)) || g.bodies.some((b) => setOf(b) !== undefined && !sets.moving.has(setOf(b)!))) continue;
      const support = present.find((id) => {
        const u = unitOf.get(id)!;
        return u !== gu && uf.find(u) !== uf.find(gu) && !isGroup(u) && g.bodies.some((b) => !toldApart(b, id) && touching(b, id));
      });
      if (!support) continue;
      const su = unitOf.get(support)!;
      raw.push({ kind: 'hinge', ua: gu, ub: su, at: v3(g.axis.origin), axis: v3(g.axis.dir) });
      hinged.add(pairKey(gu, su));
    }

    // ---------------------------------------------------------------- soft parts
    const isBeltPart = (id: string) => doc.nodes[id]?.kind === 'part' && doc.nodes[id].shape === 'belt';
    const softOf = new Map<string, SoftSpec>();
    for (const id of present) {
      const n = doc.nodes[id];
      const m = getMaterial(n.material);
      const coil = coils.get(id);
      if (coil) { softOf.set(id, coilSpec(coil, meshOf(solids.get(id)!), m.density * 1e-6)); continue; }
      if (m.E >= SOFT_E || n.component || isBeltPart(id) || set(id).hold === 'fixed' || setOf(id) !== undefined || isGroup(unitOf.get(id)!)) continue;
      if (raw.some((j) => j.kind !== 'weld' && (j.ua === unitOf.get(id) || j.ub === unitOf.get(id)))) continue;
      const solid = solids.get(id)!;
      const spec = softSpec(meshOf(solid), m.E * 1e9, m.nu, m.density * 1e-6);
      if (spec) {
        spec.pieces = softPieces(solid, spec);
        if (spec.pieces.length === spec.segments) softOf.set(id, spec);
      }
    }

    // ---------------------------------------------------------------- parts that are joined
    // pins held tight first: a crank pin pressed into a gear turns with the gear
    const stillRoots = () => new Set([...sets.of].filter(([, s]) => !sets.moving.has(s)).flatMap(([id]) => (unitOf.has(id) ? [uf.find(unitOf.get(id)!)] : [])));
    const groupRoots = () => { const still = stillRoots(); return new Set([...unitGroup.keys()].map((u) => uf.find(u)).filter((r) => !still.has(r))); };
    const hingedRoots = (ra: number, rb: number) => raw.some((j) => j.kind !== 'weld' && pairKey(uf.find(j.ua), uf.find(j.ub)) === pairKey(ra, rb));
    for (const [a, b] of welds) {
      const ra = uf.find(a), rb = uf.find(b);
      const groupsNow = groupRoots();
      if (ra === rb || hingedRoots(ra, rb) || (groupsNow.has(ra) && groupsNow.has(rb))) continue;
      uf.union(a, b);
    }
    // a belt is held by what holds its rollers (a motor's case, a frame), or stays where it is drawn
    const beltFixed = new Set<string>();
    for (const id of present) {
      if (!isBeltPart(id) || sets.of.has(id)) continue;
      const bu = unitOf.get(id)!;
      const drive = mech.belts.find((b) => b.id === id);
      let held = -1;
      for (const p of drive?.pulleys ?? []) {
        const gu = groupUnit.get(p.group);
        if (gu === undefined || held >= 0) continue;
        for (const j of raw) {
          if (j.kind !== 'hinge' || (j.ua !== gu && j.ub !== gu)) continue;
          const o = j.ua === gu ? j.ub : j.ua;
          if (uf.find(o) === uf.find(bu) || groupRoots().has(uf.find(o))) continue;
          held = o;
          break;
        }
      }
      if (held >= 0) uf.union(bu, held);
      else beltFixed.add(id);
    }
    // a motor that turns a conveyor's roller is mounted on the conveyor
    for (const b of mech.belts) {
      if (b.kind !== 'conveyor' || !unitOf.has(b.id)) continue;
      for (const p of b.pulleys) {
        for (const d of p.group >= 0 ? mech.groups[p.group].drivers : []) {
          const hu = unitOf.get(d);
          if (hu === undefined || set(d).hold === 'loose') continue;
          const ra = uf.find(hu), rb = uf.find(unitOf.get(b.id)!);
          if (ra !== rb && !hingedRoots(ra, rb) && !groupRoots().has(ra)) uf.union(hu, unitOf.get(b.id)!);
        }
      }
    }
    // then parts that touch, as if glued or bolted, unless set loose. Never into something that turns.
    const isConveyor = (id: string) => componentOf(doc, id)?.def.id === CONVEYOR_ID;
    // set loose, set spinning or thrown, on a conveyor or a belt: free to move on its own
    const loose = (id: string) => set(id).hold === 'loose' || !!set(id).spin || !!set(id).launch?.speed || isConveyor(id) || isBeltPart(id);
    // What joints mention is held by them alone; other parts go first to what stands still, then to what moves.
    const movingRoots = () => new Set([...sets.of].filter(([, s]) => sets.moving.has(s)).flatMap(([id]) => (unitOf.has(id) ? [uf.find(unitOf.get(id)!)] : [])));
    for (const pass of sets.moving.size ? [1, 2] : [2]) for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        const a = present[i], b = present[j];
        if (coils.has(a) || coils.has(b)) continue;
        if (setOf(a) !== undefined && setOf(b) !== undefined) continue;
        const ua = unitOf.get(a)!, ub = unitOf.get(b)!;
        const ra = uf.find(ua), rb = uf.find(ub);
        const groupsNow = groupRoots();
        if (ra === rb || groupsNow.has(ra) || groupsNow.has(rb) || hingedRoots(ra, rb)) continue;
        if (loose(a) || loose(b)) continue;
        if (sets.moving.size) {
          const m = movingRoots();
          if (pass === 1 ? m.has(ra) || m.has(rb) : m.has(ra) && m.has(rb)) continue;
        }
        if (!touching(a, b)) continue;
        if (softOf.has(a) || softOf.has(b)) {
          // a soft strip is held where it touches, and bends from there
          const at = overlapCentre(boxes.get(a)!, boxes.get(b)!);
          raw.push({ kind: 'weld', ua, ub, at, axis: [0, 0, 1] });
          continue;
        }
        uf.union(ua, ub);
      }
    }

    // ---------------------------------------------------------------- bodies
    const rootIndex = new Map<number, number>();
    const members = new Map<number, string[]>();
    for (const id of present) {
      const r = uf.find(unitOf.get(id)!);
      if (!members.has(r)) members.set(r, []);
      members.get(r)!.push(id);
    }
    // groups made only of motor rotors have no members yet
    for (const u of groupUnit.values()) {
      const r = uf.find(u);
      if (!members.has(r)) members.set(r, []);
    }
    const bodies: PhysBody[] = [];
    const groupOfRoot = new Map<number, number>();
    for (const [u, g] of unitGroup) groupOfRoot.set(uf.find(u), g);
    for (const [root, ids] of members) {
      const g = groupOfRoot.get(root);
      const group = g !== undefined ? mech.groups[g] : null;
      const start = new Matrix4();
      if (group && group.phase) {
        const o = group.axis.origin;
        start.makeTranslation(o.x, o.y, o.z)
          .multiply(new Matrix4().makeRotationAxis(group.axis.dir, group.phase))
          .multiply(new Matrix4().makeTranslation(-o.x, -o.y, -o.z));
      }
      const moved = group && group.phase ? start : undefined;
      const pieces: PhysPiece[] = [];
      let I = new Array(10).fill(0);
      const ref = centreOfBoxes(ids.map((id) => boxes.get(id)!));
      let friction = 0, restitution = 0, weight = 0;
      const addPiece = (piece: PhysPiece, density: number, material: string) => {
        pieces.push(piece);
        const part = meshIntegrals(piece.mesh.positions, piece.mesh.indices, density * 1e-6, ref);
        I = addIntegrals(I, part);
        const s = surfaceOf(getMaterial(material));
        friction += s.friction * part[0];
        restitution += s.restitution * part[0];
        weight += part[0];
      };
      for (const id of ids) {
        const n = doc.nodes[id];
        const driver = mech.drivers.find((d) => d.id === id);
        if (driver?.rotors.length) {
          const still = engine.worldSolid(withoutRotors(doc, id, driver.rotors), id);
          if (still) {
            disposables.push(still);
            const kg = driver.spec.kind === 'engine' ? set(id).mass ?? knownKg(doc, id) : null;
            addPiece({ id, role: 'still', node: id, mesh: meshOf(still), convex: isConvex(still) }, kg ? (kg / Math.max(1e-9, still.volume())) * 1e6 : densityOf(doc, id, n), n.material);
            continue;
          }
        }
        const solid = solids.get(id)!;
        const piece: PhysPiece = { id, role: 'body', node: id, mesh: meshOf(solid, moved), convex: isBeltPart(id) || isConvex(solid) };
        if (isBeltPart(id)) piece.ghost = true;
        if (n.kind === 'part' && n.shape === 'electronics') piece.hulls = elecHulls(n.params, moved ? moved.clone().multiply(worldMatrix(doc, id)) : worldMatrix(doc, id));
        // its ball turns every way in its cup, so it slides over the ground
        if (n.component?.id === 'ball-caster') piece.slip = 0.03;
        const real = set(id).mass ?? knownKg(doc, id);
        const density = real ? (real / Math.max(1e-9, solid.volume())) * 1e6 : densityOf(doc, id, n);
        addPiece(piece, density, n.material);
      }
      // the turning parts of motors this group's shaft is
      if (group) {
        for (const did of group.drivers) {
          const d = mech.drivers.find((x) => x.id === did)!;
          for (const r of d.rotors) {
            const s = engine.worldSolid(doc, r);
            if (!s) continue;
            disposables.push(s);
            const rn = doc.nodes[r];
            addPiece({ id: did, role: 'rotor', node: r, mesh: meshOf(s, moved), convex: isConvex(s) }, getMaterial(rn.material).density, rn.material);
          }
        }
      }
      if (!pieces.length) continue;
      const mass = massFrom(I, ref);
      const index = bodies.length;
      for (const [u] of unitGroup) if (uf.find(u) === root) rootIndex.set(u, index);
      for (const id of ids) rootIndex.set(unitOf.get(id)!, index);
      const fixed = ids.some((id) => set(id).hold === 'fixed' || componentOf(doc, id)?.def.id === CONVEYOR_ID || beltFixed.has(id)) || (ground >= 0 && uf.find(ground) === root);
      const body: PhysBody = {
        index, name: ids.length ? doc.nodes[ids[0]].name + (ids.length > 1 ? ` and ${ids.length - 1} more` : '') : group ? `${mech.drivers.find((d) => d.id === group.drivers[0])?.name ?? 'Motor'} shaft` : 'Part',
        bodies: ids, pieces, fixed, mass,
        friction: weight > 0 ? friction / weight : 0.5, restitution: weight > 0 ? restitution / weight : 0.4,
        gears: !!group?.gears.length, start,
      };
      if (ids.length === 1 && softOf.has(ids[0]) && !fixed) body.soft = softOf.get(ids[0]);
      // spin and launch at the start
      for (const id of ids) {
        const s = set(id);
        if (s.spin && !body.spin) {
          const local = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[s.spinAxis ?? 'z'] as V3;
          const q = new Quaternion();
          worldMatrix(doc, id).decompose(new Vector3(), q, new Vector3());
          body.spin = { axis: v3(new Vector3(...local).applyQuaternion(q).normalize()), omega: s.spin * RPM };
        }
        if (s.launch?.speed && !body.velocity) body.velocity = DIRS[s.launch.dir].map((c) => c * s.launch!.speed) as V3;
      }
      bodies.push(body);
    }

    if (ground >= 0) {
      const root = uf.find(ground);
      let index = [...rootIndex].find(([u]) => uf.find(u) === root)?.[1];
      if (index === undefined) {
        index = bodies.length;
        bodies.push({
          index, name: 'The ground', bodies: [], pieces: [], fixed: true, mass: { mass: 0, com: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] },
          friction: 0.6, restitution: 0.3, gears: false, start: new Matrix4(),
        });
      }
      rootIndex.set(ground, index);
      rootIndex.set(root, index);
    }

    // ---------------------------------------------------------------- what each spring's ends are held by
    for (const [id, coil] of coils) {
      if (loose(id)) continue;
      const solid = solids.get(id)!, z = new Vector3(0, 0, 1).transformDirection(coil.frame), reach = coil.spec.wire * 0.9;
      const at = [-1, 1].map((k) => new Vector3(0, 0, (k * coil.spec.length) / 2).applyMatrix4(coil.frame));
      const found = [-1, 1].map((k, e) => {
        const inward = z.clone().multiplyScalar(-k);
        // only the end coil: a rod up the middle or a wall beside it holds nothing
        const rest = solid.trimByPlane(v3(inward.clone().negate()), -at[e].dot(inward) - reach);
        try {
          const b = rest.boundingBox(), on: { body: number; size: number }[] = [];
          for (const o of present) {
            if (coils.has(o) || loose(o) || rest.isEmpty()) continue;
            const B = boxes.get(o)!, body = rootIndex.get(unitOf.get(o)!);
            if (body === undefined || [0, 1, 2].some((c) => b.min[c] - TOUCH > B.max[c] || B.min[c] - TOUCH > b.max[c])) continue;
            const seat = solids.get(o)!;
            if (rest.minGap(seat, TOUCH + 0.01) <= TOUCH && !on.some((x) => x.body === body)) on.push({ body, size: seat.volume() });
          }
          return on.sort((p, q) => q.size - p.size).map((x) => x.body);
        } finally { rest.delete(); }
      });
      const a = found[0].find((x) => found[1].some((y) => y !== x)) ?? found[0][0] ?? -1;
      coil.ends = [a, found[1].find((x) => x !== a) ?? found[1][0] ?? -1];
    }

    // ---------------------------------------------------------------- joints between bodies
    const joints: PhysJoint[] = [];
    const jointKey = new Set<string>();
    for (const j of raw) {
      const a = rootIndex.get(uf.find(j.ua)) ?? rootIndex.get(j.ua), b = rootIndex.get(uf.find(j.ub)) ?? rootIndex.get(j.ub);
      if (a === undefined || b === undefined || a === b) continue;
      const key = `${j.kind}|${pairKey(a, b)}|${j.at.map((x) => x.toFixed(1))}`;
      if (jointKey.has(key)) continue;
      // a motor's shaft in a wheel that already turns there: one hinge is enough
      if (j.kind === 'hinge' && !j.id && joints.some((k) => k.id && k.kind === 'hinge' && pairKey(k.a, k.b) === pairKey(a, b) && Math.abs(dot3(k.axis, j.axis)) > 0.999)) continue;
      jointKey.add(key);
      const { ua: _a, ub: _b, ...what } = j;
      joints.push({ ...what, a, b });
    }
    const bodyOfGroup = (g: number) => {
      const u = groupUnit.get(g);
      return u === undefined ? undefined : rootIndex.get(uf.find(u)) ?? rootIndex.get(u);
    };
    // what each turning group turns in: the other end of its hinge
    const supportOf = (body: number) => {
      const j = joints.find((x) => x.kind === 'hinge' && (x.a === body || x.b === body));
      return j ? (j.a === body ? j.b : j.a) : -1;
    };

    // ---------------------------------------------------------------- motors
    const motors: PhysMotor[] = [], wired = wiredMotors(design);
    let maxOmega = 0;
    /** How fast each motor may turn something. */
    const fast = new Map<PhysMotor, number>();
    const upTo = (m: PhysMotor, w: number) => fast.set(m, Math.max(fast.get(m) ?? 0, w));
    for (const d of mech.drivers) {
      const mj = motorJoint.get(d.id);
      const rotor = bodyOfGroup(d.group);
      const housing = rootIndex.get(uf.find(unitOf.get(d.id) ?? -1)) ?? (unitOf.has(d.id) ? rootIndex.get(unitOf.get(d.id)!) : undefined);
      if (!mj || rotor === undefined || housing === undefined || rotor === housing) continue;
      const st = state.drivers.get(d.id);
      const drive = doc.run?.drives[d.id] ?? {};
      const powered = !!st && st.status !== 'off' && st.volts > 0;
      const volts = powered ? st.volts * (drive.reverse ? -1 : 1) : 0;
      const m: PhysMotor = { driver: d.id, name: d.name, kind: d.spec.kind, rotor, housing, axis: v3(d.axis.dir), at: v3(d.axis.origin), volts };
      const spec = d.spec, own = wired.get(d.id);
      if (own) m.wired = { ...own, volts: spec.volts ?? 0 };
      if (spec.kind === 'engine') {
        if (design.run?.drives[d.id]?.power === 'off') notes.push(`${d.name} is switched off in Run, so it turns nothing.`);
        // a joint on its shaft has what it gives already
        const told = joints.filter((j) => j.a === rotor && j.drive?.motor);
        for (const j of told) if (!powered) j.drive = { ...j.drive!, motor: { ...j.drive!.motor!, torque: 0 } };
        if (told.length) continue;
        m.volts = powered ? 1 : 0;
        m.engine = { mode: 'run', speed: spec.rpm * RPM * (drive.reverse && !spec.petrol ? -1 : 1), to: 0, force: spec.torque * 1e6, rolls: false, motor: { torque: spec.torque, ...(spec.watts ? { power: spec.watts } : {}), ...(spec.droop ? { droop: spec.droop } : {}) } };
        upTo(m, spec.rpm * RPM);
      } else if (spec.kind === 'dc') {
        m.dc = dcModel(spec);
        upTo(m, own ? spec.rpm * RPM * 1.4 : spec.rpm * RPM * Math.abs(volts) / spec.volts);
      } else if (spec.kind === 'fan') {
        // a fan's speed follows the supply: a stiff motor with the fan's rated speed and current
        const w0 = spec.rpm * RPM, k = (spec.volts * 0.75) / w0;
        m.dc = { R: spec.volts / (spec.amps * 4), ke: k, kt: k, friction: 0, air: (k * spec.amps) / w0 ** 2 };
        // ρQ²/A, through a round opening nearly as wide as its frame
        const b = bodies[rotor].pieces.filter((p) => p.role === 'rotor').flatMap((p) => [...p.mesh.positions]), Q = spec.airflow / 3600;
        let R = 0;
        for (let i = 0; i < b.length; i += 3) { const r = new Vector3(b[i], b[i + 1], b[i + 2]).sub(new Vector3(...m.at)), a = new Vector3(...m.axis); R = Math.max(R, r.addScaledVector(a, -r.dot(a)).length()); }
        if (R > 1) m.wind = (1000 * AIR * Q * Q) / (Math.PI * (R / 1000) ** 2) / w0 ** 2;
        upTo(m, w0);
      } else if (spec.kind === 'stepper') {
        const rpm = powered ? drive.rpm ?? 60 : 0;
        m.stepper = { omega: rpm * RPM, torque: own ? 0.85 * spec.holdingTorque : stepperTorque(spec, Math.abs(rpm), st?.volts ?? 0) };
        upTo(m, own ? 30 : Math.abs(rpm) * RPM);
      } else if (spec.kind === 'servo') {
        const target = ((drive.angle ?? 90) - 90) * (Math.PI / 180);
        m.servo = { target, sweep: !!drive.sweep, torque: powered || own ? spec.stallTorque : 0, omega: spec.rpm * RPM };
      }
      motors.push(m);
    }

    // ---------------------------------------------------------------- gears in mesh
    const gears: PhysGear[] = [];
    for (const g of mech.meshes) {
      const a = bodyOfGroup(g.a), b = bodyOfGroup(g.b);
      if (a === undefined || b === undefined || a === b) continue;
      gears.push({
        a, b, ratio: g.ratio, axisA: v3(mech.groups[g.a].axis.dir), axisB: v3(mech.groups[g.b].axis.dir),
        atA: v3(mech.groups[g.a].axis.origin), atB: v3(mech.groups[g.b].axis.origin),
        supportA: supportOf(a), supportB: supportOf(b),
      });
    }

    // joints said to turn together, as if geared
    for (const j of sets.free) {
      const f = j.joint.follows;
      if (!f) continue;
      const mine = joints.find((x) => x.id === j.joint.id), lead = joints.find((x) => x.id === f.joint);
      if (!mine || !lead || mine.a === lead.a || mine.kind !== 'hinge' || lead.kind !== 'hinge') continue;
      gears.push({ a: lead.a, b: mine.a, ratio: f.ratio, axisA: lead.axis, axisB: mine.axis, atA: lead.at, atB: mine.at, supportA: lead.b, supportB: mine.b });
    }

    // ---------------------------------------------------------------- the design's links: gears, chains, differentials, racks, screws
    const links: PhysLink[] = [];
    const bodyWith = (id: string) => rootIndex.get(uf.find(unitOf.get(topLevelOf(doc, id)) ?? -1)) ?? (unitOf.has(topLevelOf(doc, id)) ? rootIndex.get(unitOf.get(topLevelOf(doc, id))!) : undefined);
    for (const l of doc.links ?? []) {
      const on = l.parts.map((p): Omit<PhysTerm, 'c'> | null => {
        const body = bodyWith(p);
        if (body === undefined) return null;
        const j = joints.find((x) => x.a === body && x.id && (x.kind === 'hinge' || x.kind === 'slide'));
        if (j) return { body, support: j.b, axis: j.axis, at: j.at, ...(j.kind === 'slide' ? { slides: true } : {}) };
        const g = mech.groups.find((x) => x.bodies.includes(topLevelOf(doc, p)));
        return g ? { body, support: supportOf(body), axis: v3(g.axis.dir), at: v3(g.axis.origin) } : null;
      });
      if (on.some((t) => !t) || new Set(on.map((t) => t!.body)).size < on.length) continue;
      const r = l.kind === 'rack' || l.kind === 'screw' ? l.ratio / (2 * Math.PI) : l.ratio;
      const c = l.kind === 'differential' ? [-2 * r, 1, 1] : [-r, 1];
      links.push({ id: l.id, name: l.name, terms: on.map((t, i) => ({ ...t!, c: c[i] })) });
    }
    // gears whose shapes are in mesh as well are linked once
    const told = links.length;
    const tied = (a: number, b: number) => told > 0 && trainSpeeds(links, a, [0, 0, 1]).has(b);
    for (let i = gears.length - 1; i >= 0; i--) if (tied(gears[i].a, gears[i].b)) gears.splice(i, 1);

    // ---------------------------------------------------------------- belts
    // the rollers a belt goes round turn together, like gears in mesh but the same way round;
    // what sits on it rides along at the speed of the roller that drives it
    const belts: PhysBelt[] = [];
    const bodyOf = (id: string) => rootIndex.get(uf.find(unitOf.get(id) ?? -1)) ?? (unitOf.has(id) ? rootIndex.get(unitOf.get(id)!) : undefined);
    for (const b of mech.belts) {
      const body = bodyOf(b.id);
      if (body === undefined) continue;
      const on = b.pulleys.filter((p) => p.group >= 0 && bodyOfGroup(p.group) !== undefined);
      const axisOf = (g: number) => v3(mech.groups[g].axis.dir);
      for (const p of on.slice(1)) {
        const a = bodyOfGroup(on[0].group)!, c = bodyOfGroup(p.group)!;
        if (a === c || tied(a, c)) continue;
        const sa = Math.sign(mech.groups[on[0].group].axis.dir.dot(b.axis)), sb = Math.sign(mech.groups[p.group].axis.dir.dot(b.axis));
        gears.push({
          a, b: c, ratio: (on[0].radius / p.radius) * sa * sb, axisA: axisOf(on[0].group), axisB: axisOf(p.group),
          atA: v3(mech.groups[on[0].group].axis.origin), atB: v3(mech.groups[p.group].axis.origin), supportA: supportOf(a), supportB: supportOf(c),
        });
      }
      // the roller with a motor on it, else any
      const lead = on.find((p) => mech.groups[p.group].drivers.length) ?? on[0];
      const stuck = b.kind === 'belt' && on.length < b.pulleys.length;
      const n = doc.nodes[b.id];
      const runs = b.kind === 'conveyor'
        ? [conveyorRun(componentOf(doc, b.id)!.frame, Number(n.component?.options.length ?? 300), Number(n.component?.options.width ?? 60))]
        : n.kind === 'part' ? beltRuns(worldMatrix(doc, b.id), n.params.pulleys ?? [], n.params.thickness ?? 2, n.params.width ?? 40) : [];
      const belt: PhysBelt = {
        id: b.id, name: b.name, body, runs, speed: stuck ? 0 : set(b.id).beltSpeed ?? (b.kind === 'conveyor' ? DEFAULT_BELT_SPEED : 0),
        through: [...new Set(on.map((p) => bodyOfGroup(p.group)!))].filter((x) => x !== body),
      };
      if (lead && !stuck) {
        const db = bodyOfGroup(lead.group)!;
        belt.drive = { body: db, support: supportOf(db), axis: v3(b.axis), radius: lead.radius };
      }
      belts.push(belt);
    }
    // a conveyor nothing drives still runs at the speed set for it
    for (const id of present) {
      if (!isConveyor(id) || !doc.physics?.pretend || mech.belts.some((b) => b.id === id)) continue;
      const body = bodyOf(id);
      const c = componentOf(doc, id)!;
      if (body === undefined) continue;
      const n = doc.nodes[id];
      belts.push({
        id, name: n.name, body, runs: [conveyorRun(c.frame, Number(n.component?.options.length ?? 300), Number(n.component?.options.width ?? 60))],
        speed: set(id).beltSpeed ?? DEFAULT_BELT_SPEED, through: [],
      });
    }

    // gear trains speed up or slow down what the motors turn
    for (const m of motors) {
      const d = mech.drivers.find((x) => x.id === m.driver)!;
      const g = mech.groups[d.group];
      const t = g && mech.trains[g.train];
      if (!t) continue;
      const w = m.engine ? Math.abs(m.engine.speed) : m.dc ? (m.wired ? 1.4 * m.wired.volts : Math.abs(m.volts)) / Math.max(m.dc.ke, 1e-9) : m.stepper ? Math.abs(m.stepper.omega) : m.servo ? m.servo.omega : 0;
      for (const gi of t.groups) upTo(m, w * Math.abs(mech.groups[gi].ratio / (g.ratio || 1)));
    }
    for (const b of bodies) if (b.spin) maxOmega = Math.max(maxOmega, Math.abs(b.spin.omega));
    // round parts are smooth discs, and teeth in mesh do not touch in the engine, so what drives along needs no finer steps than this
    const machines = finishJoints(bodies, joints, physicsSettings(doc).gravity, motors, [...links, ...gears.map(gearLink)], (m) => design.run?.drives[m.driver]?.reverse !== undefined);
    for (const [m, w] of fast) maxOmega = Math.max(maxOmega, m.way || m.engine ? Math.max(Math.min(40, w) / 4, w * WHIRL) : w);
    for (const j of joints) if (j.kind === 'hinge' && j.drive) maxOmega = Math.max(maxOmega, Math.min(40, Math.abs(j.drive.speed)) / (bodies[j.a].round || j.drive.motor ? 4 : 1));
    // the engine turns nothing by more than an eighth of a turn a step
    const every = [...links, ...gears.map(gearLink)];
    for (const j of joints) if (j.drive?.motor) for (const s of trainSpeeds(every, j.a, j.axis).values()) maxOmega = Math.max(maxOmega, Math.abs(j.drive.speed * s.speed) * WHIRL);
    for (const m of motors) {
      const told = sets.of.size && !bodies[m.housing].bodies.some((id) => sets.of.has(id)) && bodies[m.housing].bodies.length === 1 && !bodies[m.housing].fixed;
      if (told && !joints.some((j) => j.kind !== 'weld' && (j.a === m.housing || j.b === m.housing) && j.a !== m.rotor && j.b !== m.rotor)) notes.push(`${m.name} is held by nothing, so it would turn itself instead of what is on its shaft. Fix it to the frame with a joint.`);
    }

    // ---------------------------------------------------------------- the grid is the floor
    // A loose assembly drawn partly below the grid starts standing on it, all its parts raised together
    // (the floor would only push it up slowly). Anything held fixed stays where it is drawn.
    let lo = Infinity;
    const all = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const b of boxes.values()) {
      lo = Math.min(lo, b.min[2]);
      all.min(new Vector3(...b.min));
      hi.max(new Vector3(...b.max));
    }
    const size = Number.isFinite(lo) ? hi.clone().sub(all).length() : 100;
    const wheel = joints.find((j) => j.way && Math.abs(j.axis[2]) < 0.5);
    const env = buildEnvironment(settings, { lo: v3(all), hi: v3(hi), size, ...(wheel ? { front: [wheel.way! * wheel.axis[1], -wheel.way! * wheel.axis[0], 0] as V3 } : {}) });
    const floor = env.ground.level;
    if (floor !== null) {
      const link = bodies.map((_, i) => i);
      const top = (i: number): number => (link[i] === i ? i : (link[i] = top(link[i])));
      const tie = (a: number, b: number) => { if (a >= 0 && b >= 0) link[top(a)] = top(b); };
      for (const j of joints) tie(j.a, j.b);
      for (const m of motors) tie(m.rotor, m.housing);
      for (const g of [...links, ...gears.map(gearLink)]) for (const t of g.terms) { tie(t.body, t.support); tie(t.body, g.terms[0].body); }
      for (const b of belts) for (const t of b.through) tie(b.body, t);
      const lowest = new Map<number, number>(), held = new Set<number>();
      bodies.forEach((b, i) => {
        const r = top(i);
        if (b.fixed) held.add(r);
        let lo = lowest.get(r) ?? Infinity;
        for (const piece of b.pieces) {
          const P = piece.mesh.positions;
          for (let k = 2; k < P.length; k += 3) if (P[k] < lo) lo = P[k];
        }
        lowest.set(r, lo);
      });
      const sunk = new Map<number, string[]>();
      bodies.forEach((b, i) => {
        const r = top(i), lo = lowest.get(r)!;
        if (held.has(r) || !(lo < floor - 0.01)) return;
        b.lift = floor - lo;
        if (!sunk.has(r)) sunk.set(r, []);
        sunk.get(r)!.push(b.name);
      });
      for (const names of sunk.values()) {
        const what = names.length > 2 ? `${names[0]} and the parts joined to it` : names.join(' and ');
        notes.push(`${what} ${names.length > 1 ? 'are' : 'is'} drawn below the grid, so ${names.length > 1 ? 'they start' : 'it starts'} standing on it.`);
      }
    }

    // motors have a spinning armature inside: without it a bare shaft would spin up in an instant
    for (const m of motors) {
      const body = bodies[m.rotor];
      const tau = m.dc ? Math.abs(m.dc.kt * m.dc.ke / m.dc.R) : 0;
      const J = m.engine ? (SPIN_UP * m.engine.motor!.torque * 1e6) / Math.max(Math.abs(m.engine.speed), 1) : Math.max(tau * 0.02 * 1e6, 1e-3 * body.mass.mass * 25);
      body.mass = { ...body.mass, inertia: addDisc(body.mass.inertia, m.axis, J) };
    }
    for (const j of joints) {
      const m = j.drive?.motor;
      if (!m || bodies[j.a].fixed) continue;
      // with nothing to turn it reaches its speed in a hundredth of a second or so, as motors do
      const J = (SPIN_UP * m.torque * 1e6) / Math.max(Math.abs(j.drive!.speed), 1);
      bodies[j.a].mass = { ...bodies[j.a].mass, inertia: addDisc(bodies[j.a].mass.inertia, j.axis, J) };
    }

    // what spins fast is as heavy all round, so its turning comes out the same however far it goes in a step
    const spun = [...motors.filter((m) => m.engine || m.dc).map((m) => ({ body: m.rotor, at: m.at, axis: m.axis })), ...joints.filter((j) => j.kind === 'hinge' && j.drive?.mode === 'run' && !j.drive.rolls && Math.abs(j.drive.speed) > 60).map((j) => ({ body: j.a, at: j.at, axis: j.axis }))];
    for (const s of spun) {
      const b = bodies[s.body];
      if (b.fixed || b.soft || b.gears) continue;
      b.whirls = true;
      const a = new Vector3(...s.axis).normalize(), u = v3(a), I = b.mass.inertia, along = aboutAxis(I, u), side = (I[0] + I[4] + I[8] - along) / 2;
      const r = new Vector3(...b.mass.com).sub(new Vector3(...s.at)), off = r.clone().addScaledVector(a, -r.dot(a));
      b.mass = {
        ...b.mass, inertia: I.map((_, k) => { const i = Math.floor(k / 3), j = k % 3; return along * u[i] * u[j] + side * ((i === j ? 1 : 0) - u[i] * u[j]); }) as M3,
        com: off.length() < 0.5 ? v3(new Vector3(...b.mass.com).sub(off)) : b.mass.com,
      };
    }

    // ---------------------------------------------------------------- notes
    const gravity = Math.max(0, settings.gravity);
    if (gravity > 0 && !bodies.some((b) => b.fixed) && floor === null) notes.push('Nothing holds the design and there is no floor, so it falls. Turn the floor on, or select a part and choose Fixed in place.');
    for (const t of mech.trains) if (t.jammed) notes.push(t.jammed);
    for (const m of motors) if (m.volts === 0 && !m.wired && (m.kind === 'dc' || m.kind === 'fan') && design.run?.drives[m.driver]?.power !== undefined) notes.push(`${m.name} has no power. Wire it in Run.`);

    const rolls = joints.find((j) => j.drive?.rolls || j.steer)?.a ?? motors.find((m) => m.way)?.rotor;
    const goes = rolls !== undefined ? machines.find((m) => m.includes(rolls)) : undefined;
    const driven = goes ? mainOf(bodies, joints, goes) : null;
    return { bodies, joints, motors, gears, links, belts, machines, driven, floor, env, size, maxOmega, gravity, notes, doc, lacks: works.lacks, brain: !!doc.physics?.pretend || Object.values(doc.nodes).some((n) => n.visible && n.component?.id === 'flight-controller') };
  } finally {
    for (const s of solids.values()) s.delete();
    for (const s of disposables) s.delete();
  }
}

const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** What a machine is told by: its heaviest body that is not a wheel. */
export function mainOf(bodies: PhysBody[], joints: PhysJoint[], machine: number[]): number {
  const wheels = new Set(joints.filter((j) => j.kind === 'hinge' && (j.way || j.steer || bodies[j.a].round)).map((j) => j.a));
  return [...machine].sort((a, b) => Number(wheels.has(a)) - Number(wheels.has(b)) || bodies[b].mass.mass - bodies[a].mass.mass)[0];
}

/** How much of a shaft's speed counts toward the size of a step (see PhysicsWorld's dt: 0.05 / maxOmega), so it turns by no more than 0.7 rad in one. */
const WHIRL = 0.05 / 0.7;
/** Seconds a motor with nothing on its shaft takes to get going: a few steps, so its pull is even. */
const SPIN_UP = 0.012;

/**
 * How fast every body a train of links ties together turns, for one that turns
 * at 1 about `axis`: told as what each does about its own axis. Two outputs of a
 * differential count as turning together, as they do going straight.
 */
export function trainSpeeds(links: PhysLink[], body: number, axis: V3): Map<number, { axis: V3; speed: number }> {
  const out = new Map<number, { axis: V3; speed: number }>([[body, { axis, speed: 1 }]]);
  const about = (t: PhysTerm) => { const s = out.get(t.body); return s && s.speed * (t.slides ? 1 : Math.sign(dot3(s.axis, t.axis)) || 1); };
  for (let grew = true; grew;) {
    grew = false;
    for (const l of links) {
      const known = l.terms.filter((t) => out.has(t.body));
      if (!known.length || known.length === l.terms.length) continue;
      // everything on the far side of the first (a differential's two wheels) goes at one speed
      const [first, ...rest] = l.terms, share = rest.reduce((s, t) => s + t.c, 0);
      const w = out.has(first.body) ? (-first.c * about(first)!) / share : about(known[0])!;
      if (!out.has(first.body)) out.set(first.body, { axis: first.axis, speed: (-share * w) / first.c });
      for (const t of rest) if (!out.has(t.body)) out.set(t.body, { axis: t.axis, speed: w });
      grew = true;
    }
  }
  return out;
}

/** How fast a machine gathers speed when nothing says how hard its wheels push, mm/s². */
const PICK_UP = 2500;

/**
 * Works out what joints need once every body is known: which bodies are one
 * machine, which are round about their axle, and how hard a drive has to push
 * to move what it carries when the design does not say.
 */
function finishJoints(bodies: PhysBody[], joints: PhysJoint[], gravity: number, motors: PhysMotor[], links: PhysLink[], settled: (m: PhysMotor) => boolean): number[][] {
  // machines: what joints tie together
  const link = bodies.map((_, i) => i);
  const top = (i: number): number => (link[i] === i ? i : (link[i] = top(link[i])));
  for (const j of joints) if (!bodies[j.a].fixed && !bodies[j.b].fixed) link[top(j.a)] = top(j.b);
  for (const b of bodies) for (const e of b.soft?.coil?.ends ?? []) if (e >= 0 && !bodies[e].fixed) link[top(e)] = top(b.index);
  for (const l of links) for (const t of l.terms) if (!bodies[t.body].fixed && !bodies[l.terms[0].body].fixed) link[top(t.body)] = top(l.terms[0].body);
  const members = new Map<number, number[]>();
  bodies.forEach((_, i) => members.set(top(i), [...(members.get(top(i)) ?? []), i]));
  const g = Math.max(1000, gravity * 1000);
  const lowest = (b: PhysBody) => {
    let lo = Infinity;
    for (const p of b.pieces) for (let k = 2; k < p.mesh.positions.length; k += 3) lo = Math.min(lo, p.mesh.positions[k]);
    return lo;
  };
  for (const j of joints) {
    if (j.kind !== 'hinge') continue;
    const b = bodies[j.a];
    if (b.round || (b.gears && !j.id) || b.soft || b.fixed) continue;
    const discs = roundDiscs(b, j.at, j.axis);
    const own = members.get(top(j.a))!;
    if (discs && !bodies.some((o, i) => i !== j.a && i !== j.b && !own.includes(i) && inDiscs(o, j.at, j.axis, discs))) b.round = { at: j.at, axis: j.axis, discs };
  }
  // a rudder at the back turns the other way from a front wheel: its trailing edge goes the way it steers
  for (const j of joints) {
    if (!j.knuckle || joints.some((k) => k !== j && (k.b === j.a || k.a === j.a))) continue;
    const own = members.get(top(j.a))!, mass = own.reduce((s, i) => s + bodies[i].mass.mass, 0), mid = own.reduce((s, i) => s + bodies[i].mass.mass * bodies[i].mass.com[1], 0) / mass;
    if (j.at[1] > mid) j.knuckle = -j.knuckle;
  }
  // ---- what the motors drive along the ground
  const trains = new Map<number, Map<number, { axis: V3; speed: number }>>();
  const trainOf = (j: PhysJoint) => { if (!trains.has(j.a)) trains.set(j.a, trainSpeeds(links, j.a, j.axis)); return trains.get(j.a)!; };
  const turnedBy = (j: PhysJoint) => {
    const t = trainOf(j);
    return joints.some((k) => k.kind === 'hinge' && k.drive?.motor && !k.drive.keys && t.has(k.a)) || motors.some((m) => (m.dc || m.stepper || m.engine) && m.kind !== 'fan' && t.has(m.rotor));
  };
  // a wheel nobody gave a direction: one a motor turns, standing on the ground with its axle level, goes toward the front
  for (const j of joints) {
    if (j.kind !== 'hinge' || j.way || j.limits || bodies[j.b].fixed || bodies[j.a].fixed || !bodies[j.a].round || Math.abs(j.axis[2]) > 0.3 || !turnedBy(j)) continue;
    const own = members.get(top(j.a))!;
    if (own.some((i) => bodies[i].fixed)) continue;
    const R = j.at[2] - lowest(bodies[j.a]), ground = Math.min(...own.map((i) => (bodies[i].pieces.length ? lowest(bodies[i]) : Infinity)));
    if (lowest(bodies[j.a]) > ground + 0.1 * R) continue;
    // rolling, a wheel goes along its axle × up: the front is at −y, or at −x for one that rolls that way
    j.way = (Math.abs(j.axis[0]) >= Math.abs(j.axis[1]) ? Math.sign(j.axis[0]) : -Math.sign(j.axis[1])) as 1 | -1;
  }
  for (const j of joints) {
    if (!j.way) continue;
    const t = trainOf(j);
    const forward = (body: number, axis: V3) => { const s = t.get(body)!; return (Math.sign(s.speed * j.way! * (dot3(s.axis, axis) || 1)) || 1) as 1 | -1; };
    for (const k of joints) {
      if (k.kind !== 'hinge' || !t.has(k.a) || !k.drive || k.drive.mode !== 'run' || k.drive.rolls) continue;
      k.drive = { ...k.drive, rolls: true, speed: Math.abs(k.drive.speed) * forward(k.a, k.axis) * Math.sign(k.drive.speed) };
    }
    for (const m of motors) if (!m.way && (m.dc || m.stepper || m.engine) && m.kind !== 'fan' && t.has(m.rotor)) m.way = forward(m.rotor, m.axis);
  }
  // motors back to back turn opposite ways: left to run, those that would fight the rest go along with them
  const goes = (m: PhysMotor) => Math.sign(m.volts || m.stepper?.omega || m.engine?.speed || 0) * (m.way ?? 0);
  if (motors.some((m) => goes(m) > 0)) for (const m of motors) if (goes(m) < 0 && !settled(m)) {
    m.volts *= -1;
    if (m.stepper) m.stepper = { ...m.stepper, omega: -m.stepper.omega };
    if (m.engine) m.engine = { ...m.engine, speed: -m.engine.speed };
  }
  for (const j of joints) {
    const d = j.drive;
    if (!d || d.force > 0) continue;
    const all = members.get(top(j.a))!;
    if (d.rolls) {
      const mass = all.reduce((s, i) => s + bodies[i].mass.mass, 0);
      // through gears, what it feels is the wheel's radius over the ratio
      const wheel = j.way ? j : joints.find((k) => k.way && trainOf(k).has(j.a));
      const R = Math.max(1, wheel ? wheel.at[2] - lowest(bodies[wheel.a]) : 1) / (wheel && wheel !== j ? Math.abs(trainOf(wheel).get(j.a)!.speed) || 1 : 1);
      const wheels = joints.filter((k) => k.drive?.rolls && !k.drive.motor && top(k.a) === top(j.a)).length;
      d.force = Math.max((mass * PICK_UP * R) / Math.max(1, wheels), 100);
      continue;
    }
    // everything carried by what moves: reached from it without going back through this joint
    const carried = new Set<number>([j.a]);
    for (let grew = true; grew;) {
      grew = false;
      for (const k of joints) {
        if (k === j) continue;
        for (const [p, q] of [[k.a, k.b], [k.b, k.a]]) if (carried.has(p) && !carried.has(q) && q !== j.b && !bodies[q].fixed) { carried.add(q); grew = true; }
      }
    }
    const axis = new Vector3(...j.axis);
    let need = 0;
    const speed = Math.abs(d.speed);
    for (const i of carried) {
      const b = bodies[i], m = b.mass.mass;
      if (j.kind === 'slide') need += m * (g * Math.abs(axis.z) + g * 0.3 + speed / 0.2);
      else {
        const r = new Vector3(...b.mass.com).sub(new Vector3(...j.at));
        const off = r.addScaledVector(axis, -r.dot(axis)).length();
        need += m * g * off * Math.hypot(axis.x, axis.y) + (aboutAxis(b.mass.inertia, v3(axis)) + m * off * off) * (speed / 0.2);
      }
    }
    d.force = Math.max(2.5 * need, 100);
  }
  return [...members.values()].filter((m) => m.length > 1 && joints.some((j) => j.id && m.includes(j.a)));
}

/** How far each vertex and edge of a body is from a line, in slices along it: null unless it is round about the line. */
function roundDiscs(b: PhysBody, at: V3, axis: V3): { t0: number; t1: number; r: number }[] | null {
  const a = new Vector3(...axis).normalize();
  const u = new Vector3(Math.abs(a.x) < 0.9 ? 1 : 0, Math.abs(a.x) < 0.9 ? 0 : 1, 0).cross(a).normalize(), v = a.clone().cross(u);
  const o = new Vector3(...at);
  let lo = Infinity, hi = -Infinity, R = 0;
  const flat: Float32Array[] = [];
  for (const piece of b.pieces) {
    if (piece.ghost) continue;
    const P = piece.mesh.positions, q = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i] - o.x, y = P[i + 1] - o.y, z = P[i + 2] - o.z;
      const t = x * a.x + y * a.y + z * a.z, p = x * u.x + y * u.y + z * u.z, w = x * v.x + y * v.y + z * v.z;
      q[i] = t; q[i + 1] = p; q[i + 2] = w;
      lo = Math.min(lo, t); hi = Math.max(hi, t); R = Math.max(R, Math.hypot(p, w));
    }
    flat.push(q);
  }
  if (!(R > 0) || !(hi > lo)) return null;
  // round: it reaches its full width all the way about
  const sector = new Float32Array(24);
  for (const q of flat) for (let i = 0; i < q.length; i += 3) {
    const k = Math.floor(((Math.atan2(q[i + 2], q[i + 1]) + Math.PI) / (2 * Math.PI)) * 24) % 24;
    sector[k] = Math.max(sector[k], Math.hypot(q[i + 1], q[i + 2]));
  }
  if (sector.some((r) => r < 0.97 * R)) return null;
  const N = 24, step = (hi - lo) / N, r = new Float32Array(N);
  const edge = (q: Float32Array, i: number, j: number) => {
    if (q[i] > q[j]) [i, j] = [j, i];
    const t0 = q[i], t1 = q[j], span = t1 - t0;
    const k0 = Math.max(0, Math.min(N - 1, Math.floor((t0 - lo) / step + 1e-4))), k1 = Math.max(k0, Math.min(N - 1, Math.ceil((t1 - lo) / step - 1e-4) - 1));
    for (let k = k0; k <= k1; k++) for (const end of [Math.max(t0, lo + k * step), Math.min(t1, lo + (k + 1) * step)]) {
      const f = span > 1e-6 ? (end - t0) / span : 0;
      r[k] = Math.max(r[k], Math.hypot(q[i + 1] + (q[j + 1] - q[i + 1]) * f, q[i + 2] + (q[j + 2] - q[i + 2]) * f));
    }
  };
  b.pieces.filter((p) => !p.ghost).forEach((piece, n) => {
    const I = piece.mesh.indices, q = flat[n];
    for (let i = 0; i < I.length; i += 3) for (const [x, y] of [[0, 1], [1, 2], [2, 0]]) edge(q, I[i + x] * 3, I[i + y] * 3);
  });
  const discs: { t0: number; t1: number; r: number }[] = [];
  for (let k = 0; k < N; k++) {
    if (r[k] <= 0) continue;
    const last = discs[discs.length - 1];
    if (last && Math.abs(last.r - r[k]) < 0.03 * R && last.t1 > lo + k * step - 1e-6) { last.t1 = lo + (k + 1) * step; last.r = Math.max(last.r, r[k]); }
    else discs.push({ t0: lo + k * step, t1: lo + (k + 1) * step, r: r[k] });
  }
  return discs;
}

/** Whether a body is, even partly, inside a stack of discs: what is in a drum must not be pushed out of it. */
function inDiscs(b: PhysBody, at: V3, axis: V3, discs: { t0: number; t1: number; r: number }[]): boolean {
  const a = new Vector3(...axis).normalize(), p = new Vector3(), o = new Vector3(...at);
  for (const piece of b.pieces) {
    const P = piece.mesh.positions, every = Math.max(1, Math.floor(P.length / 3 / 400)) * 3;
    for (let i = 0; i < P.length; i += every) {
      p.set(P[i], P[i + 1], P[i + 2]).sub(o);
      const t = p.dot(a), r = Math.sqrt(Math.max(0, p.lengthSq() - t * t));
      if (discs.some((d) => t > d.t0 && t < d.t1 && r < 0.98 * d.r)) return true;
    }
  }
  return false;
}

function centreOfBoxes(list: { min: V3; max: V3 }[]): V3 {
  if (!list.length) return [0, 0, 0];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of list) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], b.min[k]);
    hi[k] = Math.max(hi[k], b.max[k]);
  }
  return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
}

function overlapCentre(a: { min: V3; max: V3 }, b: { min: V3; max: V3 }): V3 {
  const out: V3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const lo = Math.max(a.min[k], b.min[k]), hi = Math.min(a.max[k], b.max[k]);
    out[k] = lo <= hi ? (lo + hi) / 2 : (Math.max(a.min[k], b.min[k]) + Math.min(a.max[k], b.max[k])) / 2;
  }
  return out;
}

/**
 * How a soft part bends: along its longest direction, when it is at least
 * 2.5 times longer than it is wide. Short, chunky soft parts (a rubber ball,
 * a foot) stay in one piece and only bounce and grip like rubber.
 */
export function softSpec(mesh: MeshData, E: number, nu: number, density: number): SoftSpec | null {
  const mp = massFrom(meshIntegrals(mesh.positions, mesh.indices, 1, centreOf(mesh.positions)), centreOf(mesh.positions));
  if (!(mp.mass > 0)) return null;
  const { moments, axes } = principal(mp.inertia);
  // the long direction spins most easily
  const k = moments.indexOf(Math.min(...moments));
  const axisAt = (c: number): V3 => [axes[c], axes[3 + c], axes[6 + c]];
  const extent = (a: V3) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const t = (mesh.positions[i] - mp.com[0]) * a[0] + (mesh.positions[i + 1] - mp.com[1]) * a[1] + (mesh.positions[i + 2] - mp.com[2]) * a[2];
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
    return [lo, hi];
  };
  const axis = axisAt(k);
  const [t0, t1] = extent(axis);
  const widths = [0, 1, 2].filter((c) => c !== k).map((c) => {
    const [a, b] = extent(axisAt(c));
    return b - a;
  });
  const L = t1 - t0, W = Math.max(...widths);
  if (L < 2.5 * W || L < 10) return null;
  const segments = Math.max(3, Math.min(10, Math.round(L / (1.5 * W))));
  return { axis, origin: mp.com, t0, t1, segments, E, G: E / (2 * (1 + nu)), density, pieces: [] };
}

/** The spring a top-level body is, and how stiff its wire and coils make it. */
function coilRun(doc: Doc, id: string): CoilRun | null {
  const n = doc.nodes[id];
  if (n?.kind !== 'part' || n.shape !== 'spring') return null;
  const p = n.params, m = getMaterial(n.material), E = m.E * 1000, G = E / (2 * (1 + m.nu));
  const spec: CoilSpec = { outer: p.outer_diameter!, wire: p.wire_diameter!, length: p.length!, turns: p.turns! };
  const f = springFacts(spec, G), I = (Math.PI * spec.wire ** 4) / 64, wound = Math.PI * (spec.outer - spec.wire) * (spec.turns - 2);
  // bent, its wire both bends and twists; twisted, it only bends
  return { spec, frame: worldMatrix(doc, id), rate: f.rate, travel: f.travel, bend: 2 / (wound * (1 / (E * I) + 1 / (2 * G * I))), twist: (E * I) / wound, ends: [-1, -1] };
}

/** A spring as a soft part of two pieces: the closed coil at each end, half its weight on each. */
function coilSpec(coil: CoilRun, mesh: MeshData, density: number): SoftSpec {
  const { outer, wire, length } = coil.spec;
  const origin = new Vector3().applyMatrix4(coil.frame), axis = new Vector3(0, 0, 1).transformDirection(coil.frame);
  const whole = massFrom(meshIntegrals(mesh.positions, mesh.indices, density, v3(origin)), v3(origin));
  const m = whole.mass / 2, r = (outer - wire) / 2;
  const pieces = [-1, 1].map((k) => {
    // a ring: m r² about its axis, half that across it
    const a = v3(axis), across = (m * r * r) / 2 + (m * wire * wire) / 12, more = m * r * r - across;
    const inertia = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => (i === j ? across : 0) + more * a[i] * a[j])) as M3;
    return { mesh, mass: { mass: m, com: v3(origin.clone().addScaledVector(axis, k * (length / 2 - wire))), inertia } };
  });
  return { coil, axis: v3(axis), origin: v3(origin), t0: -length / 2, t1: length / 2, segments: 2, E: 0, G: 0, density, pieces };
}

/** Cuts a soft part into its pieces, square to its length. */
function softPieces(solid: Manifold, spec: SoftSpec): SoftSpec['pieces'] {
  const out: SoftSpec['pieces'] = [];
  const o = spec.origin[0] * spec.axis[0] + spec.origin[1] * spec.axis[1] + spec.origin[2] * spec.axis[2];
  const step = (spec.t1 - spec.t0) / spec.segments;
  const back = spec.axis.map((c) => -c) as V3;
  for (let i = 0; i < spec.segments; i++) {
    const a = i === 0 ? -Infinity : o + spec.t0 + i * step;
    const b = i === spec.segments - 1 ? Infinity : o + spec.t0 + (i + 1) * step;
    let piece = solid.trimByPlane(spec.axis, Number.isFinite(a) ? a : -1e9);
    const cut = piece.trimByPlane(back, Number.isFinite(b) ? -b : -1e9);
    piece.delete();
    piece = cut;
    try {
      if (piece.isEmpty()) return [];
      const mesh = meshOf(piece);
      const ref = centreOf(mesh.positions);
      out.push({ mesh, mass: massFrom(meshIntegrals(mesh.positions, mesh.indices, spec.density, ref), ref) });
    } finally {
      piece.delete();
    }
  }
  return out;
}

/** A conveyor's moving surface, from its frame: the belt runs along its X, its top CONVEYOR_TOP up. */
function conveyorRun(frame: Matrix4, length: number, width: number): PhysBeltRun {
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  frame.decompose(p, q, s);
  // a box 2 mm deep whose top is 0.3 mm above the belt, over the straight top run
  const centre = new Vector3(0, 0, CONVEYOR_TOP - 0.7).applyMatrix4(frame);
  const dir = new Vector3(1, 0, 0).applyQuaternion(q).normalize();
  return { dir: v3(dir), centre: v3(centre), half: [length / 2, width / 2, 1], rotation: [q.x, q.y, q.z, q.w] };
}

/**
 * The straight runs of a belt part that face up, as boxes just proud of its outside.
 * Its pulleys are [x, y, radius] in its own plane, in order anticlockwise about its Z,
 * so each run goes from one pulley to the next with the outside on its right.
 */
export function beltRuns(m: Matrix4, pulleys: Vec3[], thickness: number, width: number): PhysBeltRun[] {
  const runs: PhysBeltRun[] = [];
  const q = new Quaternion();
  m.decompose(new Vector3(), q, new Vector3());
  for (let i = 0; i < pulleys.length; i++) {
    const [x1, y1, r1] = pulleys[i], [x2, y2, r2] = pulleys[(i + 1) % pulleys.length];
    const L = Math.hypot(x2 - x1, y2 - y1);
    if (L <= Math.abs(r1 - r2)) continue;
    const d = new Vector3((x2 - x1) / L, (y2 - y1) / L, 0);
    const right = new Vector3(d.y, -d.x, 0);
    // the outer tangent: its normal leans toward the smaller pulley
    const s = (r1 - r2) / L;
    const n = right.clone().multiplyScalar(Math.sqrt(1 - s * s)).addScaledVector(d, s);
    const p1 = new Vector3(x1, y1, 0).addScaledVector(n, r1), p2 = new Vector3(x2, y2, 0).addScaledVector(n, r2);
    const along = p2.clone().sub(p1);
    const len = along.length();
    if (len < 1) continue;
    const dir = along.divideScalar(len);
    const nWorld = n.clone().applyQuaternion(q);
    if (nWorld.z < 0.5) continue;
    // 2 mm deep, its top 0.3 mm above the belt's outside
    const centre = p1.clone().add(p2).multiplyScalar(0.5).addScaledVector(n, thickness + 0.3 - 1).applyMatrix4(m);
    // the box's X along the run, Y out of the belt, Z across it
    const frame = new Matrix4().makeBasis(dir, n, new Vector3(0, 0, 1));
    const rq = new Quaternion().setFromRotationMatrix(frame).premultiply(q);
    runs.push({ dir: v3(dir.clone().applyQuaternion(q).normalize()), centre: v3(centre), half: [len / 2, 1, width / 2], rotation: [rq.x, rq.y, rq.z, rq.w] });
  }
  return runs;
}

export type { M3 };
