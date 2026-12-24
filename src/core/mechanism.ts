/**
 * Run mode: how the motors, fans and servos in a design move what is attached
 * to them, and what they draw from their batteries.
 *
 * `analyzeMechanism` reads the geometry: which bodies sit on which motor shaft,
 * which gears mesh, which batteries touch to form a pack. `solveMechanism`
 * then works out speeds, torques and currents from the run settings (power,
 * set speeds and angles, loads). The models are the usual first-order ones:
 * a DC motor is a resistance and a back-EMF, a battery is a voltage behind a
 * resistance, gears multiply torque and divide speed by their tooth ratio.
 */
import { Box3, Matrix4, Vector3 } from 'three';
import type { Manifold } from 'manifold-3d';
import type { Doc, DocNode, DriveSetting, RunSettings } from './types';
import { CHAINS } from './chain';
import { componentInfo, componentOf, CONVEYOR_ROLLER, getComponent, sprocketOf, type BatterySpec, type DcSpec, type DriverSpec, type ServoSpec, type StepperSpec } from './components';
import { descendants, getNode, worldMatrix } from './doc';
import type { GeometryEngine } from './kernel';
import { jointSpeeds, planJoints, type JointPlan, type JointSpeed } from './jointmotion';
import { rigidSets } from './joints';
import { findLinkages, pinPairs, type Linkage } from './linkage';

/** Bodies this close count as touching, as a gear bore on a shaft does (mm). */
export const TOUCH = 0.2;
/** Batteries this close form one pack, wired in series as in a battery holder (mm). */
export const PACK_GAP = 1;

export interface Axis {
  origin: Vector3;
  /** Unit vector. Positive speeds turn anticlockwise seen from its tip, looking back along it. */
  dir: Vector3;
}

/** An engine, or a motor sold with its own battery pack or controller: it pulls with a set torque up to its power, and needs no wiring in Run. */
export interface EngineSpec {
  kind: 'engine';
  /** Speed with nothing to turn (its governor's, for an engine), and the most it pulls with (N·m). */
  rpm: number;
  torque: number;
  watts?: number;
  droop?: number;
  /** Electric: the battery it is made for. */
  volts?: number;
  /** Burns fuel, so it only turns one way. */
  petrol: boolean;
}

export interface Driver {
  id: string;
  name: string;
  spec: DriverSpec | EngineSpec;
  axis: Axis;
  /** Nested pieces that turn: the shaft, the blades, the servo output. */
  rotors: string[];
  /** + and - wire connections. None on an engine. */
  terminals: [Vector3, Vector3] | null;
  group: number;
}

export interface GearInfo {
  body: string;
  node: string;
  name: string;
  teeth: number;
  module: number;
  centre: Vector3;
  axis: Vector3;
  /** Where tooth 0 points (the gear's own X axis), square to `axis`. */
  x: Vector3;
  thickness: number;
}

export interface TurningGroup {
  index: number;
  axis: Axis;
  /** Top-level bodies that turn together (motor bodies are not listed: only their rotors turn). */
  bodies: string[];
  drivers: string[];
  gears: GearInfo[];
  train: number;
  /** Speed relative to the train's first group. */
  ratio: number;
  /**
   * Turn (rad, about the axis) added to where the design draws the group, so each
   * of its gears starts with a tooth in a gap of the gear that drives it. Gears
   * placed by hand at the right distance but with tooth on tooth would otherwise
   * turn through each other.
   */
  phase: number;
}

export interface GearMesh {
  a: number;
  b: number;
  gearA: GearInfo;
  gearB: GearInfo;
  /** Speed of b about its axis per unit speed of a about its axis. */
  ratio: number;
}

/**
 * A belt round pulleys on parallel axles, or a conveyor component driven by a
 * motor on one of its rollers. The pulleys turn the same way, their rims at the
 * belt's speed, so a small pulley turns faster than a big one.
 */
export interface BeltDrive {
  /** The belt part, or the conveyor component. */
  id: string;
  name: string;
  kind: 'belt' | 'conveyor';
  /** The belt's own axis (world): it goes round anticlockwise seen from its tip at positive speeds. */
  axis: Vector3;
  /**
   * Each pulley in order round the loop: the turning group it is (-1 when nothing turns there:
   * a conveyor's own roller), its centre, and the radius to the middle of the belt.
   */
  pulleys: { group: number; centre: Vector3; radius: number }[];
  /** A roller chain: roller to roller, mm. */
  pitch?: number;
  /** Its train, or -1 when nothing turns it. */
  train: number;
  /** Belt speed (mm/s, anticlockwise about `axis`) per rad/s of its train's first group. */
  speedPerOmega: number;
}

export interface Train {
  index: number;
  groups: number[];
  drivers: string[];
  /** Why it cannot turn, when the gears lock up. */
  jammed?: string;
}

export interface Battery {
  id: string;
  name: string;
  type: string;
  spec: BatterySpec;
  terminals: [Vector3, Vector3];
  pack: number;
}

export interface Pack {
  index: number;
  /** In series order, from the - end to the + end. */
  batteries: string[];
  name: string;
  volts: number;
  ohms: number;
  mah: number;
  maxAmps: number;
  plus: Vector3;
  minus: Vector3;
}

/** A wire Route laid between a motor's terminal and a battery's, and whether it still touches both. */
export interface RoutedWire {
  id: string;
  driver: string;
  battery: string;
  terminal: '+' | '-';
  /** False once either part moved away from the wire's end. */
  attached: boolean;
}

export interface Mechanism {
  /** Wires laid with Route between these motors and batteries. */
  wires: RoutedWire[];
  /** Links that gears drive through pins turning freely in holes or sliding in slots, and the pins between them. */
  linkages: Linkage[];
  drivers: Driver[];
  groups: TurningGroup[];
  meshes: GearMesh[];
  /** Belts, and conveyors driven by a motor: they link the pulleys they go round like gears do, without reversing. */
  belts: BeltDrive[];
  trains: Train[];
  batteries: Battery[];
  packs: Pack[];
  /** What moves on the design's joints, and what it moves with. */
  joints: JointPlan;
  /** Things in the geometry that keep parts from working: gears that nearly mesh, and so on. */
  notes: string[];
}

// ---------------------------------------------------------------------------
// Reading the geometry
// ---------------------------------------------------------------------------

const isCutter = (n: DocNode) => n.kind === 'part' && n.shape === 'hole';

/** Distance from a point to a line. */
function offAxis(p: Vector3, axis: Axis): number {
  const v = p.clone().sub(axis.origin);
  return v.sub(axis.dir.clone().multiplyScalar(v.dot(axis.dir))).length();
}

const fmtMm = (v: number) => `${Number(v.toFixed(2))} mm`;

/** Gear parts that shape a body (not ones used to cut it), outside any pattern. */
function gearsIn(doc: Doc, body: string): GearInfo[] {
  const out: GearInfo[] = [];
  const walk = (id: string) => {
    const n = getNode(doc, id);
    if (n.kind === 'part') {
      if (n.shape !== 'gear') return;
      const m = worldMatrix(doc, id);
      const e = m.elements;
      out.push({
        body, node: id, name: n.name,
        teeth: n.params.teeth ?? 20, module: n.params.module ?? 1, thickness: n.params.thickness ?? 5,
        centre: new Vector3().setFromMatrixPosition(m),
        axis: new Vector3(e[8], e[9], e[10]).normalize(),
        x: new Vector3(e[0], e[1], e[2]).normalize(),
      });
    } else if (n.kind === 'combine') {
      for (const c of n.op === 'union' ? n.children : n.children.slice(0, 1)) walk(c);
    }
  };
  walk(body);
  return out;
}

class Solids {
  private cache = new Map<string, { solid: Manifold | null; box: Box3 }>();
  constructor(private doc: Doc, private engine: GeometryEngine) {}

  get(id: string) {
    let e = this.cache.get(id);
    if (!e) {
      const solid = this.engine.worldSolid(this.doc, id);
      const box = new Box3();
      if (solid) {
        const b = solid.boundingBox();
        box.min.set(b.min[0], b.min[1], b.min[2]);
        box.max.set(b.max[0], b.max[1], b.max[2]);
      }
      e = { solid, box };
      this.cache.set(id, e);
    }
    return e;
  }

  /** Gap between two solids, or Infinity when it is more than `within`. */
  static gap(a: { solid: Manifold | null; box: Box3 }, b: { solid: Manifold | null; box: Box3 }, within: number): number {
    if (!a.solid || !b.solid) return Infinity;
    if (!a.box.clone().expandByScalar(within).intersectsBox(b.box)) return Infinity;
    const g = a.solid.minGap(b.solid, within + 0.01);
    return g <= within ? g : Infinity;
  }

  dispose() {
    for (const e of this.cache.values()) e.solid?.delete();
    this.cache.clear();
  }
}

/** The pieces of a component that turn, joined, in world space. Caller deletes. */
function rotorSolid(doc: Doc, engine: GeometryEngine, rotors: string[]): { solid: Manifold | null; box: Box3 } {
  let solid: Manifold | null = null;
  for (const r of rotors) {
    const s = engine.worldSolid(doc, r);
    if (!s) continue;
    if (!solid) solid = s;
    else {
      const u: Manifold = solid.add(s);
      solid.delete();
      s.delete();
      solid = u;
    }
  }
  const box = new Box3();
  if (solid) {
    const b = solid.boundingBox();
    box.min.set(b.min[0], b.min[1], b.min[2]);
    box.max.set(b.max[0], b.max[1], b.max[2]);
  }
  return { solid, box };
}

/** Finds what turns what. Reads geometry, so it is worth caching while the design does not change. */
export function analyzeMechanism(doc: Doc, engine: GeometryEngine): Mechanism {
  const notes: string[] = [];
  const drivers: Driver[] = [];
  const batteries: Battery[] = [];
  const candidates: string[] = [];

  for (const id of doc.order) {
    const n = doc.nodes[id];
    if (!n || !n.visible || isCutter(n)) continue;
    const c = componentOf(doc, id);
    const b = c?.behaviour;
    const engineIs = b ? null : engineOf(doc, id);
    if (engineIs) {
      drivers.push({ ...engineIs, group: -1 });
      continue;
    }
    if (c && b) {
      const at = (p: number[]) => new Vector3(p[0], p[1], p[2]).applyMatrix4(c.frame);
      if (b.kind === 'battery') {
        batteries.push({ id, name: n.name, type: c.def.id === 'battery' ? (n.component!.options.type ?? '') : c.def.name, spec: b, terminals: [at(b.terminals[0]), at(b.terminals[1])], pack: -1 });
      } else {
        const origin = at(b.axis.at);
        const dir = at([b.axis.at[0] + b.axis.dir[0], b.axis.at[1] + b.axis.dir[1], b.axis.at[2] + b.axis.dir[2]]).sub(origin).normalize();
        drivers.push({
          id, name: n.name, spec: b, axis: { origin, dir }, terminals: [at(b.terminals[0]), at(b.terminals[1])],
          rotors: descendants(doc, id).filter((d) => doc.nodes[d]?.rotor && !doc.nodes[d]?.parent?.startsWith('pat') && !hasRotorAncestor(doc, d, id)),
          group: -1,
        });
      }
      continue;
    }
    candidates.push(id);
  }
  // components joined into other bodies cannot move on their own
  for (const n of Object.values(doc.nodes)) {
    if (n.component && n.parent && componentOf(doc, n.id)?.behaviour) {
      let top = n;
      while (top.parent) top = getNode(doc, top.parent);
      notes.push(`${n.name} is joined into ${top.name}, so it cannot run. Ungroup ${top.name} to free it.`);
    }
  }

  // pins in holes: a free fit lets a part turn on a shaft or pin it touches, a tight one holds it
  const { pairs, near } = pinPairs(doc);
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const gripped = new Set<string>();
  const loose = new Set<string>();
  for (const p of pairs) (p.fit === 'grip' ? gripped : loose).add(pairKey(p.pinBody, p.holeBody));
  // joints say outright what is one piece and what moves on what
  const sets = rigidSets(doc);
  const setOf = (id: string) => sets.of.get(id);
  const sameSet = (a: string, b: string) => setOf(a) !== undefined && setOf(a) === setOf(b);
  const apart = (a: string, b: string) => setOf(a) !== undefined && setOf(b) !== undefined && setOf(a) !== setOf(b);
  /** Whether joints say how two parts go together. */
  const settled = (a: string, b: string) => setOf(a) !== undefined && setOf(b) !== undefined;
  /** On a motor's own shaft, as a joint says: it turns with the shaft, unless the joint has a drive of its own. */
  const onShaft = (id: string, d: Driver) => sets.free.some((j) => j.joint.kind === 'turn' && setOf(j.parts[0]) === setOf(id)
    && (j.on === d.id || (j.on !== null && sameSet(j.on, d.id)) || (j.on === null && sets.ground.has(setOf(d.id) ?? -1)))
    && (!j.joint.drive || !!j.joint.drive.motor) && sameAxis({ origin: j.at, dir: j.axis }, d.axis));
  /** Turning freely on it: touching it does not make one turn the other. */
  const freeOn = (a: string, b: string) => apart(a, b) || (!sameSet(a, b) && loose.has(pairKey(a, b)) && !gripped.has(pairKey(a, b)));

  const solids = new Solids(doc, engine);
  const groups: TurningGroup[] = [];
  const owner = new Map<string, number>();
  const belts: BeltDrive[] = [];
  const isBelt = (id: string) => { const n = doc.nodes[id]; return n?.kind === 'part' && n.shape === 'belt'; };
  const isConveyor = (id: string) => componentOf(doc, id)?.def.id === 'conveyor-belt';
  // a belt goes round its pulleys and a conveyor's frame stays put: neither turns with what it touches
  const turnsOn = new Set(sets.free.filter((j) => j.joint.kind === 'turn').map((j) => sets.of.get(j.parts[0])));
  const noTurn = new Set(candidates.filter((id) => isBelt(id) || isConveyor(id) || (setOf(id) !== undefined && !turnsOn.has(setOf(id)))));
  const rotorSolids: { solid: Manifold | null; box: Box3 }[] = [];
  const boxes = new Map<string, Box3>();
  try {
    // 1. each motor's output starts a turning group; bodies touching its shaft join it
    for (const d of drivers) {
      const rotor = d.rotors.length || d.spec.kind !== 'engine' ? rotorSolid(doc, engine, d.rotors) : shaftSolid(doc, engine, d.id);
      rotorSolids.push(rotor);
      let g = groups.find((x) => x.drivers.some((o) => sameAxis(drivers.find((k) => k.id === o)!.axis, d.axis)) && x.bodies.some((b) => Solids.gap(solids.get(b), rotor, TOUCH) < Infinity));
      if (!g) {
        g = { index: groups.length, axis: d.axis, bodies: [], drivers: [], gears: [], train: -1, ratio: 1, phase: 0 };
        groups.push(g);
      }
      g.drivers.push(d.id);
      d.group = g.index;
      if (!rotor.solid) continue;
      for (const id of candidates) {
        if (noTurn.has(id) || (freeOn(id, d.id) && !onShaft(id, d)) || Solids.gap(solids.get(id), rotor, TOUCH) === Infinity) continue;
        const had = owner.get(id);
        if (had === undefined) {
          owner.set(id, g.index);
          g.bodies.push(id);
        } else if (had !== g.index) {
          notes.push(`${doc.nodes[id].name} touches the shafts of two motors that do not line up, so it stays with the first.`);
        }
      }
    }
    // 2. bodies centred on a group's axis and touching it turn with it: an axle, a wheel on that axle.
    //    A pin held tight in a hole turns with it wherever it is, a crank pin pressed into a gear.
    const grow = (g: TurningGroup) => {
      for (let changed = true; changed;) {
        changed = false;
        for (const id of candidates) {
          if (owner.has(id) || noTurn.has(id)) continue;
          const s = solids.get(id);
          if (!s.solid) continue;
          const held = g.bodies.some((b) => sameSet(id, b) || (gripped.has(pairKey(id, b)) && !apart(id, b)));
          if (!held) {
            const centre = s.box.getCenter(new Vector3());
            const size = s.box.getSize(new Vector3()).length();
            if (offAxis(centre, g.axis) > Math.max(0.5, 0.02 * size)) continue;
            if (!g.bodies.some((b) => !freeOn(id, b) && Solids.gap(solids.get(b), s, TOUCH) < Infinity)) continue;
          }
          owner.set(id, g.index);
          g.bodies.push(id);
          changed = true;
        }
      }
    };
    groups.forEach(grow);
    // 3. other gears turn on their own axes, with whatever is centred on them
    for (const id of candidates) {
      if (owner.has(id) || noTurn.has(id)) continue;
      const gears = gearsIn(doc, id);
      if (!gears.length) continue;
      const g: TurningGroup = {
        index: groups.length, axis: { origin: gears[0].centre.clone(), dir: gears[0].axis.clone() },
        bodies: [id], drivers: [], gears: [], train: -1, ratio: 1, phase: 0,
      };
      owner.set(id, g.index);
      groups.push(g);
      grow(g);
    }
    // 3b. belts: whatever a belt goes round turns, with what is centred on it; a motor on a conveyor's roller drives its belt
    const touchesGroup = (g: TurningGroup, s: { solid: Manifold | null; box: Box3 }) =>
      g.bodies.some((b) => Solids.gap(solids.get(b), s, TOUCH) < Infinity)
      || g.drivers.some((id) => Solids.gap(rotorSolids[drivers.findIndex((d) => d.id === id)], s, TOUCH) < Infinity);
    const groupOn = (line: Axis, s: { solid: Manifold | null; box: Box3 }) =>
      groups.find((q) => Math.abs(q.axis.dir.dot(line.dir)) > 0.999 && offAxis(line.origin, q.axis) < 0.5 && touchesGroup(q, s));
    for (const id of candidates) {
      const n = doc.nodes[id];
      if (n.kind !== 'part' || n.shape !== 'belt') continue;
      const m = worldMatrix(doc, id);
      const axis = new Vector3(0, 0, 1).transformDirection(m).normalize();
      const t = n.params.thickness ?? 2;
      const belt = solids.get(id);
      const pulleys = (n.params.pulleys ?? []).map(([x, y, r]) => {
        const line: Axis = { origin: new Vector3(x, y, 0).applyMatrix4(m), dir: axis };
        let g = groupOn(line, belt);
        if (!g) {
          // a roller nothing turns yet, an idler: it turns now, about the belt's axis through its centre
          const on = candidates.find((c) => {
            if (owner.has(c) || noTurn.has(c)) return false;
            const s = solids.get(c);
            if (!s.solid) return false;
            const size = s.box.getSize(new Vector3()).length();
            return offAxis(s.box.getCenter(new Vector3()), line) <= Math.max(0.5, 0.02 * size) && Solids.gap(s, belt, TOUCH) < Infinity;
          });
          if (on) {
            g = { index: groups.length, axis: line, bodies: [on], drivers: [], gears: [], train: -1, ratio: 1, phase: 0 };
            owner.set(on, g.index);
            groups.push(g);
            grow(g);
          }
        }
        // a chain moves on by one roller for each tooth
        const pitch = n.params.chain ? CHAINS[n.params.chain].pitch : 0;
        const sprocket = pitch ? g?.bodies.map((q) => sprocketOf(doc, q)).find((s) => s && s.chain === n.params.chain && Math.abs(new Vector3().setFromMatrixPosition(s.frame).sub(line.origin).dot(axis)) < 3) : null;
        return { group: g ? g.index : -1, centre: line.origin, radius: sprocket ? (sprocket.teeth * pitch) / (2 * Math.PI) : r + t / 2 };
      });
      belts.push({ id, name: n.name, kind: 'belt', axis, pulleys, train: -1, speedPerOmega: 0, ...(n.params.chain ? { pitch: CHAINS[n.params.chain].pitch } : {}) });
    }
    for (const id of candidates) {
      const c = componentOf(doc, id);
      if (!c || !isConveyor(id)) continue;
      const L = Number(doc.nodes[id].component?.options.length ?? 300);
      const axis = new Vector3(0, 1, 0).transformDirection(c.frame).normalize();
      const conveyor = solids.get(id);
      const pulleys = [-L / 2, L / 2].map((x) => {
        const line: Axis = { origin: new Vector3(x, 0, CONVEYOR_ROLLER.z).applyMatrix4(c.frame), dir: axis };
        const g = groupOn(line, conveyor);
        return { group: g ? g.index : -1, centre: line.origin, radius: CONVEYOR_ROLLER.diameter / 2 + CONVEYOR_ROLLER.belt / 2 };
      });
      if (pulleys.some((p) => p.group >= 0)) belts.push({ id, name: doc.nodes[id].name, kind: 'conveyor', axis, pulleys, train: -1, speedPerOmega: 0 });
    }
    for (const id of candidates) if (!owner.has(id)) boxes.set(id, solids.get(id).box.clone());
  } finally {
    for (const r of rotorSolids) r.solid?.delete();
    solids.dispose();
  }

  // gears of each group that can drive others: parallel to and centred on its axis
  for (const g of groups) {
    for (const b of g.bodies) {
      for (const gear of gearsIn(doc, b)) {
        if (Math.abs(gear.axis.dot(g.axis.dir)) < 0.999 || offAxis(gear.centre, g.axis) > 0.5) {
          notes.push(`${gear.name} is not square to the shaft it sits on, so it cannot drive other gears.`);
          continue;
        }
        g.gears.push(gear);
      }
    }
  }

  // 4. meshing gears, and gears whose teeth would run into each other
  const meshes: GearMesh[] = [];
  const clashes: { a: number; b: number; why: string }[] = [];
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      for (const ga of groups[i].gears) {
        for (const gb of groups[j].gears) {
          const m = meshOf(ga, gb, groups[i].axis.dir, groups[j].axis.dir, notes, (why) => clashes.push({ a: i, b: j, why }));
          if (m !== null) meshes.push({ a: i, b: j, gearA: ga, gearB: gb, ratio: m });
        }
      }
    }
  }

  // 5. gear trains: groups linked by meshes and belts
  const groupName = (g: TurningGroup) => doc.nodes[g.bodies[0] ?? '']?.name ?? 'a shaft';
  const links: { a: number; b: number; ratio: number; jam: (o: TurningGroup) => string }[] = meshes.map((m) => ({
    a: m.a, b: m.b, ratio: m.ratio,
    jam: (o) => `The gears lock up: ${m.gearA.name} and ${m.gearB.name} close a loop that would make ${groupName(o)} turn at two speeds at once.`,
  }));
  for (const b of belts) {
    const on = b.pulleys.filter((p) => p.group >= 0);
    for (const p of on.slice(1)) {
      if (p.group === on[0].group) continue;
      // the rims go at the belt's speed: about the belt's axis, ω·r is the same for every pulley
      const sa = Math.sign(groups[on[0].group].axis.dir.dot(b.axis)), sb = Math.sign(groups[p.group].axis.dir.dot(b.axis));
      links.push({ a: on[0].group, b: p.group, ratio: (on[0].radius / p.radius) * sa * sb, jam: (o) => `${b.name} locks up: the belt and the gears would make ${groupName(o)} turn at two speeds at once.` });
    }
  }
  const trains: Train[] = [];
  for (const g of groups) {
    if (g.train >= 0) continue;
    const t: Train = { index: trains.length, groups: [], drivers: [] };
    trains.push(t);
    g.train = t.index;
    g.ratio = 1;
    const queue = [g.index];
    while (queue.length) {
      const cur = groups[queue.shift()!];
      t.groups.push(cur.index);
      for (const m of links) {
        const other = m.a === cur.index ? m.b : m.b === cur.index ? m.a : -1;
        if (other < 0) continue;
        const r = m.a === cur.index ? m.ratio : 1 / m.ratio;
        const want = cur.ratio * r;
        const o = groups[other];
        if (o.train < 0) {
          o.train = t.index;
          o.ratio = want;
          queue.push(other);
        } else if (Math.abs(o.ratio - want) > 1e-6 * Math.max(1, Math.abs(want)) && !t.jammed) {
          t.jammed = m.jam(o);
        }
      }
    }
    t.drivers = t.groups.flatMap((i) => groups[i].drivers);
  }
  // teeth that overlap without meshing stop both trains, as they would in the real thing
  for (const c of clashes) {
    for (const g of [c.a, c.b]) {
      const t = trains[groups[g].train];
      if (t && !t.jammed) t.jammed = c.why;
    }
  }
  setPhases(groups, meshes, trains);
  // each belt's speed per unit speed of its train, and belts that go round something that cannot turn
  for (const b of belts) {
    const on = b.pulleys.filter((p) => p.group >= 0);
    if (!on.length) {
      notes.push(`${b.name} goes round nothing that can turn. Put rollers or pulleys on axles where it bends round.`);
      continue;
    }
    const g = groups[on[0].group];
    b.train = g.train;
    b.speedPerOmega = g.ratio * Math.sign(g.axis.dir.dot(b.axis)) * on[0].radius;
    if (b.kind === 'belt' && on.length < b.pulleys.length) {
      const t = trains[g.train];
      if (t && !t.jammed) t.jammed = `${b.name} cannot move: where it bends round at one end there is no roller that turns. Put a roller on an axle there.`;
    }
  }

  // 6. linkages: links that gears carry round by pins turning freely in their holes
  const servoTrains = new Set(trains.filter((t) => t.drivers.some((id) => drivers.find((d) => d.id === id)?.spec.kind === 'servo')).map((t) => t.index));
  const touchSolids = new Solids(doc, engine);
  let found: ReturnType<typeof findLinkages>;
  try {
    found = findLinkages({
      // joints say how these move on each other
      pairs: pairs.filter((p) => !apart(p.pinBody, p.holeBody)), groups, owner, loose: new Set(boxes.keys()), boxes, servoTrains, names: (id) => doc.nodes[id]?.name ?? id,
      still: new Set([...boxes.keys(), ...drivers.map((d) => d.id), ...batteries.map((b) => b.id)]),
      touching: (a, b) => Solids.gap(touchSolids.get(a), touchSolids.get(b), TOUCH) < Infinity,
    });
  } finally {
    touchSolids.dispose();
  }
  notes.push(...found.notes);
  for (const L of found.linkages) {
    if (!L.jammed) continue;
    for (const t of L.trains) if (!trains[t].jammed) trains[t].jammed = L.jammed;
  }
  // a pin partly in a hole of a turning part, but off its axis, catches on it
  for (const n of near) {
    const moving = owner.has(n.pin.body) || owner.has(n.hole.body);
    if (!moving || owner.get(n.pin.body) === owner.get(n.hole.body)) continue;
    // a joint says how they go together, or it is far too big to be meant for that hole
    if (settled(n.pin.body, n.hole.body) || n.pin.radius > 1.5 * n.hole.radius) continue;
    notes.push(`${doc.nodes[n.pin.body]?.name} is ${fmtMm(n.off)} off the middle of the ${n.hole.label}, so it is not in it and will not follow it round. Use Attach to line them up.`);
  }
  for (const p of pairs) {
    if (p.clearance >= -0.02 || p.hole.kind === 'end') continue;
    if (!owner.has(p.pinBody) && !owner.has(p.holeBody)) continue;
    if (settled(p.pinBody, p.holeBody)) continue;
    notes.push(`${doc.nodes[p.pinBody]?.name} (Ø${Number((2 * p.pin.radius).toFixed(2))} mm) is wider than the ${p.hole.label}, so it would not go in. Connect them to size the hole.`);
  }

  // 7. battery packs: batteries that touch, in series
  const packs = packBatteries(doc, engine, batteries);
  const isDriver = new Set(drivers.map((d) => d.id));
  const isBattery = new Set(batteries.map((b) => b.id));
  const wires = laidWires(doc).filter((w) => isDriver.has(w.driver) && isBattery.has(w.battery));
  const joints = planJoints(doc, sets, groups);
  return { wires, linkages: found.linkages, drivers, groups, meshes, belts, trains, batteries, packs, joints, notes: [...new Set(notes)] };
}

/** An engine, or a motor that brings its own power: its shaft, and what it pulls with. */
function engineOf(doc: Doc, id: string): Omit<Driver, 'group'> | null {
  const c = componentInfo(doc, id), power = c?.def.power?.(c.options);
  if (!c || !power) return null;
  const x = c.def.along === 'x', turns = power.turns ?? 1;
  const dir = new Vector3(x ? turns : 0, 0, x ? 0 : turns).transformDirection(c.frame).normalize();
  // (designs saved before its shaft was marked as turning still have it by name)
  const rotors = descendants(doc, id).filter((d) => (doc.nodes[d]?.rotor || /^(keyed )?shaft$/i.test(doc.nodes[d]?.name ?? '')) && !hasRotorAncestor(doc, d, id));
  const top = rotors.filter((r) => !rotors.includes(doc.nodes[r].parent ?? ''));
  return {
    id, name: doc.nodes[id].name, axis: { origin: new Vector3().setFromMatrixPosition(c.frame), dir }, rotors: top, terminals: null,
    spec: { kind: 'engine', rpm: power.rpm, torque: power.torque, ...(power.watts ? { watts: power.watts } : {}), ...(power.droop ? { droop: power.droop } : {}), ...(power.volts ? { volts: power.volts } : {}), petrol: !!power.needsClutch },
  };
}

/** Where an engine's shaft is, for one whose own shaft is not a piece of it. Caller deletes. */
function shaftSolid(doc: Doc, engine: GeometryEngine, id: string): { solid: Manifold | null; box: Box3 } {
  const c = componentInfo(doc, id), fit = c?.def.fit?.(c.options), box = new Box3();
  if (!c || !fit?.shaft) return { solid: null, box };
  const long = fit.to - fit.from, at = (fit.from + fit.to) / 2, x = c.def.along === 'x';
  const m = c.frame.clone().multiply(new Matrix4().makeTranslation(x ? at : 0, 0, x ? 0 : at));
  if (x) m.multiply(new Matrix4().makeRotationY(Math.PI / 2));
  const solid = engine.cylinder(fit.shaft / 2, long, m), b = solid.boundingBox();
  box.min.set(b.min[0], b.min[1], b.min[2]);
  box.max.set(b.max[0], b.max[1], b.max[2]);
  return { solid, box };
}

/** Bodies that turn without a joint: gears, and what sits on a motor's shaft. */
export function turnsAlready(doc: Doc, engine: GeometryEngine, jointed: Set<string> = new Set()): Set<string> {
  const any = Object.values(doc.nodes).some((n) => (n.kind === 'part' && (n.shape === 'gear' || n.shape === 'belt')) || (n.parent === null && n.component && (componentOf(doc, n.id)?.behaviour || getComponent(n.component.id)?.power)));
  if (!any) return new Set();
  const mech = analyzeMechanism(doc, engine);
  // only what a motor turns: and where a joint says what turns there, what it does not name does not
  return new Set(mech.groups.filter((g) => mech.trains[g.train]?.drivers.length && !g.bodies.some((b) => jointed.has(b))).flatMap((g) => g.bodies));
}

function hasRotorAncestor(doc: Doc, id: string, top: string): boolean {
  let p = doc.nodes[id]?.parent;
  while (p && p !== top) {
    if (doc.nodes[p]?.rotor) return true;
    p = doc.nodes[p]?.parent ?? null;
  }
  return false;
}

function sameAxis(a: Axis, b: Axis): boolean {
  return Math.abs(a.dir.dot(b.dir)) > 0.999 && offAxis(b.origin, a) < 0.5;
}

/** Signed angle from a to b about the unit axis n. */
function angleAbout(a: Vector3, b: Vector3, n: Vector3): number {
  return Math.atan2(new Vector3().crossVectors(a, b).dot(n), a.dot(b));
}

/** Wraps an angle into [−period/2, period/2). */
function wrapAngle(a: number, period: number): number {
  return a - period * Math.floor(a / period + 0.5);
}

/**
 * The turn (about gb's group axis) that puts a tooth of gb in a gap of ga, given
 * that ga's group is already turned by `phaseA` about its own axis.
 */
export function meshPhase(ga: GearInfo, axisA: Vector3, phaseA: number, gb: GearInfo, axisB: Vector3): number {
  const d = ga.axis.clone().normalize();
  const u = gb.centre.clone().sub(ga.centre);
  u.addScaledVector(d, -u.dot(d));
  if (u.lengthSq() < 1e-12) return 0;
  u.normalize();
  const x1 = ga.x.clone().applyAxisAngle(axisA, phaseA);
  const p1 = (2 * Math.PI) / ga.teeth, p2 = (2 * Math.PI) / gb.teeth;
  // a tooth of one gear meets a gap of the other: z1·β1 + z2·β2 = π, β measured from the nearest tooth to the line of centres
  const b1 = wrapAngle(angleAbout(x1, u, d), p1);
  const b2 = wrapAngle((Math.PI - ga.teeth * b1) / gb.teeth, p2);
  const tooth = u.clone().negate().applyAxisAngle(d, -b2);
  // the smallest turn that brings one of gb's teeth there (they repeat every p2)
  const s = wrapAngle(angleAbout(gb.x, tooth, d), p2);
  return Math.abs(s) < 1e-9 ? 0 : s * Math.sign(axisB.dot(d) || 1);
}

/** Sets each group's phase, working out from the first group of each train along its meshes. */
function setPhases(groups: TurningGroup[], meshes: GearMesh[], trains: Train[]) {
  for (const g of groups) g.phase = 0;
  for (const t of trains) {
    const done = new Set<number>([t.groups[0]]);
    const queue = [t.groups[0]];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const m of meshes) {
        const other = m.a === cur ? m.b : m.b === cur ? m.a : -1;
        if (other < 0 || done.has(other)) continue;
        const [mine, theirs] = m.a === cur ? [m.gearA, m.gearB] : [m.gearB, m.gearA];
        groups[other].phase = meshPhase(mine, groups[cur].axis.dir, groups[cur].phase, theirs, groups[other].axis.dir);
        done.add(other);
        queue.push(other);
      }
    }
  }
}

/** Speed ratio if two gears mesh (b per a, about their groups' axes), else null. `clash` hears of teeth that would run into each other. */
function meshOf(ga: GearInfo, gb: GearInfo, axisA: Vector3, axisB: Vector3, notes: string[], clash: (why: string) => void = () => {}): number | null {
  const u = ga.axis;
  if (Math.abs(u.dot(gb.axis)) < 0.999) return null;
  const d = gb.centre.clone().sub(ga.centre);
  const along = d.dot(u);
  // their faces must overlap along the axis
  if (Math.abs(along) >= (ga.thickness + gb.thickness) / 2 - 1e-6) return null;
  const across = d.sub(u.clone().multiplyScalar(along)).length();
  const tips = (ga.module * (ga.teeth + 2) + gb.module * (gb.teeth + 2)) / 2;
  if (across >= tips + 0.5) return null; // too far apart to touch
  const want = (ga.module * ga.teeth + gb.module * gb.teeth) / 2;
  // the teeth reach into each other's path
  const overlap = across < tips - 0.05;
  if (Math.abs(ga.module - gb.module) > 1e-3) {
    notes.push(`${ga.name} and ${gb.name} touch but cannot mesh: their modules differ (${ga.module} and ${gb.module}). Meshing gears need the same module.`);
    if (overlap) clash(`${ga.name} and ${gb.name} jam: their teeth overlap but cannot mesh, because their modules differ.`);
    return null;
  }
  const tol = Math.max(0.1, 0.15 * ga.module);
  if (Math.abs(across - want) > tol) {
    notes.push(across < want
      ? `${ga.name} and ${gb.name} are too close: their centres are ${fmtMm(across)} apart and need to be ${fmtMm(want)} for the teeth to mesh. They would jam.`
      : `${ga.name} and ${gb.name} nearly mesh: their centres are ${fmtMm(across)} apart and need to be ${fmtMm(want)}.`);
    if (across < want) clash(`${ga.name} and ${gb.name} jam: their teeth overlap because their centres are ${fmtMm(across)} apart, not ${fmtMm(want)}. Use Attach or Connect to mesh them.`);
    return null;
  }
  // external gears turn opposite ways; convert to each group's own axis direction
  return -(ga.teeth / gb.teeth) * Math.sign(axisA.dot(u)) * Math.sign(axisB.dot(u));
}

function packBatteries(doc: Doc, engine: GeometryEngine, batteries: Battery[]): Pack[] {
  const n = batteries.length;
  const link: number[][] = batteries.map(() => []);
  if (n > 1) {
    const solids = new Solids(doc, engine);
    try {
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          if (Solids.gap(solids.get(batteries[i].id), solids.get(batteries[j].id), PACK_GAP) < Infinity) {
            link[i].push(j);
            link[j].push(i);
          }
        }
      }
    } finally {
      solids.dispose();
    }
  }
  const packs: Pack[] = [];
  for (let i = 0; i < n; i++) {
    if (batteries[i].pack >= 0) continue;
    // collect the cluster, then order it as a chain starting from an end
    const cluster: number[] = [];
    const stack = [i];
    batteries[i].pack = packs.length;
    while (stack.length) {
      const k = stack.pop()!;
      cluster.push(k);
      for (const o of link[k]) if (batteries[o].pack < 0) { batteries[o].pack = packs.length; stack.push(o); }
    }
    const start = cluster.find((k) => link[k].length <= 1) ?? cluster[0];
    const order: number[] = [];
    const seen = new Set<number>();
    let cur: number | undefined = start;
    while (cur !== undefined) {
      order.push(cur);
      seen.add(cur);
      cur = link[cur].find((o) => !seen.has(o));
      if (cur === undefined) cur = cluster.find((o) => !seen.has(o));
    }
    const cells = order.map((k) => batteries[k]);
    const counts = new Map<string, number>();
    for (const c of cells) counts.set(c.type, (counts.get(c.type) ?? 0) + 1);
    const name = [...counts].map(([t, c]) => (c > 1 ? `${c} × ${t}` : t)).join(' + ');
    packs.push({
      index: packs.length,
      batteries: cells.map((c) => c.id),
      name,
      volts: cells.reduce((s, c) => s + c.spec.volts, 0),
      ohms: cells.reduce((s, c) => s + c.spec.ohms, 0),
      mah: Math.min(...cells.map((c) => c.spec.mah)),
      maxAmps: Math.min(...cells.map((c) => c.spec.maxAmps)),
      plus: cells[cells.length - 1].terminals[0].clone(),
      minus: cells[0].terminals[1].clone(),
    });
  }
  return packs;
}

// ---------------------------------------------------------------------------
// Motor models
// ---------------------------------------------------------------------------

const RPM = 60 / (2 * Math.PI);

/**
 * What a motor or engine pulls with at a speed (rad/s) about the way it turns,
 * N·m. One of limited power pulls as hard as that allows; a plain electric one
 * less and less up to its top speed.
 */
export function motorPull(d: { torque: number; watts?: number; droop?: number }, w: number, top: number, want = top): number {
  if (!d.watts) return Math.max(-d.torque, Math.min(d.torque, (d.torque * (want - w)) / top));
  const most = Math.min(d.torque, d.watts / Math.max(Math.abs(w), 1e-3));
  return most * Math.max(-1, Math.min(1, (want - w) / ((d.droop ?? 0.2) * top)));
}

/** A DC motor as resistance, back-EMF constant, torque constant and friction, at its output. */
export interface DcModel {
  R: number;
  ke: number;
  kt: number;
  /** Friction torque at the output (what the no-load current overcomes). */
  friction: number;
}

export function dcModel(s: Pick<DcSpec, 'volts' | 'rpm' | 'noLoadAmps' | 'stallAmps' | 'stallTorque'>): DcModel {
  const R = s.volts / s.stallAmps;
  const w0 = s.rpm / RPM;
  const ke = (s.volts - s.noLoadAmps * R) / w0;
  const kt = s.stallTorque ? s.stallTorque / (s.stallAmps - s.noLoadAmps) : ke;
  return { R, ke, kt, friction: kt * s.noLoadAmps };
}

/** A servo's internal motor, scaled from its 4.8 V figures. */
function servoModel(s: ServoSpec): DcModel {
  return dcModel({ volts: s.volts, rpm: s.rpm, noLoadAmps: s.noLoadAmps, stallAmps: s.stallAmps, stallTorque: s.stallTorque });
}

/** Torque a stepper can give at a speed, on a supply voltage. */
export function stepperTorque(s: StepperSpec, rpm: number, volts: number): number {
  if (volts <= 0) return 0;
  const strength = Math.min(1, volts / (2 * s.amps * s.ohms));
  if (rpm === 0) return s.holdingTorque * strength;
  const corner = s.cornerRpmPerVolt * volts;
  return (0.8 * s.holdingTorque * strength) / Math.sqrt(1 + (rpm / corner) ** 2);
}

/** How far a wire's end may be from where it was laid before it counts as pulled off (mm). */
const WIRE_SLACK = 1;

/**
 * Wires laid with Route from one body's terminal to another's, with whether each end is
 * still where the wire was laid. A wire does not follow a part that is moved, so moving
 * the battery or the motor afterwards leaves it hanging, and it no longer connects.
 */
export function laidWires(doc: Doc): RoutedWire[] {
  const out: RoutedWire[] = [];
  for (const id of doc.order) {
    const n = doc.nodes[id];
    const t = n?.route;
    if (!n || !t || !n.visible || n.kind !== 'part') continue;
    const attached = wireAttached(doc, id);
    for (const [x, y] of [[t.from, t.to], [t.to, t.from]] as const) {
      if (x.terminal && y.terminal === x.terminal) out.push({ id, driver: x.body, battery: y.body, terminal: x.terminal, attached });
    }
  }
  return out;
}

function wireAttached(doc: Doc, id: string): boolean {
  const n = doc.nodes[id];
  const t = n.route!;
  if (n.kind !== 'part' || !doc.nodes[t.from.body] || !doc.nodes[t.to.body]) return false;
  const path = (n.params as { path?: number[][] }).path ?? [];
  if (path.length < 2) return true;
  const m = worldMatrix(doc, id);
  const endAt = (p: number[]) => new Vector3(p[0], p[1], p[2]).applyMatrix4(m);
  const laidAt = (e: { body: string; at: number[] }) => new Vector3(e.at[0], e.at[1], e.at[2]).applyMatrix4(worldMatrix(doc, e.body));
  return endAt(path[0]).distanceTo(laidAt(t.from)) <= WIRE_SLACK && endAt(path[path.length - 1]).distanceTo(laidAt(t.to)) <= WIRE_SLACK;
}

// ---------------------------------------------------------------------------
// Solving
// ---------------------------------------------------------------------------

export type DriverStatus = 'running' | 'stalled' | 'off' | 'low-voltage' | 'jammed' | 'servo';

export interface DriverState {
  id: string;
  status: DriverStatus;
  /** Where its power comes from, in words. */
  source: string;
  pack: number | null;
  /** At its terminals. */
  volts: number;
  amps: number;
  /** Engines: what it gives now, W. */
  watts?: number;
  /** Output speed, signed about its axis. */
  rpm: number;
  /** Torque it delivers now, N·m. */
  torque: number;
  /** Most torque it could give at this speed and voltage (stall torque for a DC motor), N·m. */
  maxTorque: number;
  /** Fans: air flow, m³/h. */
  airflow?: number;
  /** Servos: speed while moving, and current while moving and while holding. */
  servo?: { rpm: number; moveAmps: number; holdAmps: number; target: number; sweep: boolean; canMove: boolean };
  message?: string;
  warning?: string;
  /** Laid wires that no longer reach its terminals, so it is not powered. */
  looseWires?: string[];
}

export interface GroupState {
  index: number;
  /** Signed about the group's axis. For a servo's gears, the speed while it moves. */
  rpm: number;
  /** Resisting torque set on its bodies, N·m. */
  load: number;
  /** Most load this group could carry before its motors stall, N·m (null when not known). */
  maxLoad: number | null;
}

export interface PackState {
  index: number;
  volts: number;
  amps: number;
  /** Hours until flat at this current (rough). */
  hours: number | null;
  warning?: string;
}

/** How each train moves: a steady speed, or a servo turning toward an angle. */
export interface TrainMotion {
  index: number;
  /** rad/s of the train's first group. */
  omega: number;
  /** Turned by a joint's own drive, not by a motor on one of its shafts. */
  byJoint?: boolean;
  servo?: { driver: string; group: number; rate: number; target: number; sweep: boolean };
}

export interface RunState {
  drivers: Map<string, DriverState>;
  groups: GroupState[];
  packs: PackState[];
  trains: TrainMotion[];
  /** How fast each thing on a joint goes, in the plan's order. */
  joints: JointSpeed[];
}

interface Supply {
  pack: number | null;
  volts: number | null;
  source: string;
  problem?: string;
  /** Laid wires that no longer reach a terminal. */
  loose?: string[];
}

function supplyOf(m: Mechanism, d: Driver, s: DriveSetting): Supply {
  const p = s.power ?? 'supply';
  if (d.spec.kind === 'engine') {
    const pack = m.batteries.find((x) => x.id === p)?.pack;
    return { pack: null, volts: p === 'off' ? null : 1, source: p === 'off' ? (d.spec.petrol ? 'Switched off' : 'Not connected') : d.spec.petrol ? 'Petrol, full throttle' : pack !== undefined && pack >= 0 ? `${m.packs[pack].name}, full throttle` : 'Bench supply, full throttle' };
  }
  if (p === 'off') return { pack: null, volts: null, source: 'Not connected' };
  if (s.duty !== undefined && s.duty <= 0) return { pack: null, volts: null, source: 'Switched off by the board' };
  if (p === 'supply') return { pack: null, volts: d.spec.volts, source: `Bench supply, ${d.spec.volts} V` };
  const b = m.batteries.find((x) => x.id === p);
  if (!b) return { pack: null, volts: null, source: 'Not connected', problem: 'The battery it was wired to is gone.' };
  // Wires laid with Route have to touch both terminals. A terminal with no laid wire is
  // wired by Run, which draws that wire itself.
  const pack = m.packs[b.pack];
  const mine = (m.wires ?? []).filter((w) => w.driver === d.id && pack.batteries.includes(w.battery));
  const off = (['+', '-'] as const).filter((term) => {
    const laid = mine.filter((w) => w.terminal === term);
    return laid.length > 0 && !laid.some((w) => w.attached);
  });
  if (off.length) {
    const which = off.length === 2 ? 'Its wires no longer reach' : off[0] === '+' ? 'Its red (+) wire no longer reaches' : 'Its black (−) wire no longer reaches';
    return {
      pack: null, volts: null, source: 'Not connected',
      problem: `${which} the terminals: the battery or the motor moved after the wires were laid. Route the wires again, or move it back.`,
      loose: [...new Set(mine.filter((w) => off.includes(w.terminal) && !w.attached).map((w) => w.id))],
    };
  }
  return { pack: b.pack, volts: null, source: pack.name };
}

/** Speeds, torques and currents for the run settings. */
export function solveMechanism(m: Mechanism, settings: RunSettings | undefined): RunState {
  const drives = settings?.drives ?? {};
  const loads = settings?.loads ?? {};
  const supplies = new Map(m.drivers.map((d) => [d.id, supplyOf(m, d, drives[d.id] ?? {})]));
  const groupLoad = m.groups.map((g) => g.bodies.reduce((s, b) => s + Math.abs(loads[b] ?? 0), 0));

  // pack terminal voltages: each pack's current depends on its voltage and the voltage on the current
  const packV = m.packs.map((p) => p.volts);
  const evaluate = () => evaluateAll(m, drives, supplies, groupLoad, packV);
  if (m.packs.length) {
    for (let outer = 0; outer < 20; outer++) {
      let moved = 0;
      for (const p of m.packs) {
        const before = packV[p.index];
        // V + R·I(V) - E rises with V: bisect for the root between 0 and E
        let lo = 0, hi = p.volts;
        for (let k = 0; k < 60; k++) {
          const mid = (lo + hi) / 2;
          packV[p.index] = mid;
          const amps = evaluate().packAmps[p.index];
          if (mid + p.ohms * amps > p.volts) hi = mid; else lo = mid;
        }
        packV[p.index] = (lo + hi) / 2;
        moved = Math.max(moved, Math.abs(packV[p.index] - before));
      }
      if (moved < 1e-6) break;
    }
  }
  const r = evaluate();
  const packs: PackState[] = m.packs.map((p) => {
    const amps = r.packAmps[p.index];
    const hours = amps > 1e-6 ? p.mah / 1000 / amps : null;
    let warning: string | undefined;
    if (amps > p.maxAmps) {
      warning = p.maxAmps < 0.01
        ? `A ${p.name} coin cell only gives a few milliamps; motors need far more. Use AA cells or a bench supply.`
        : `Draws ${fmtAmps(amps)}, more than ${p.name} can give for long (about ${fmtAmps(p.maxAmps)}). The voltage sags and the cells run down fast. Try 18650 cells or more cells in parallel.`;
    }
    return { index: p.index, volts: packV[p.index], amps, hours, warning };
  });
  // trains no motor turns, but a joint's own drive does
  const joints = jointSpeeds(m, r.trains, r.groups);
  return { drivers: r.drivers, groups: r.groups, packs, trains: r.trains, joints };
}

/** How fast a belt runs, mm/s (positive anticlockwise about its axis), in a solved state. */
export function beltSpeed(b: BeltDrive, s: RunState): number {
  return b.train >= 0 ? (s.trains[b.train]?.omega ?? 0) * b.speedPerOmega : 0;
}

/** A belt or conveyor speed for people: mm/s, or m/s from 1 m/s up. */
export function fmtBeltSpeed(v: number): string {
  const a = Math.abs(v);
  return a >= 1000 ? `${(a / 1000).toFixed(2)} m/s` : `${a >= 100 ? Math.round(a) : Number(a.toFixed(1))} mm/s`;
}

export function fmtAmps(a: number): string {
  return a < 1 ? `${Math.round(a * 1000)} mA` : `${Number(a.toFixed(2))} A`;
}

/** "1.2 of 3 mN·m": a torque out of a maximum, both in the maximum's unit. */
export function fmtTorqueOf(t: number, max: number): string {
  const milli = Math.abs(max) < 0.1;
  const v = (x: number) => (Math.abs(x) < 1e-9 ? '0' : String(Number((milli ? x * 1000 : x).toPrecision(3))));
  return `${v(t)} of ${v(max)} ${milli ? 'mN·m' : 'N·m'}`;
}

export function fmtTorque(t: number): string {
  const a = Math.abs(t);
  if (a < 1e-9) return '0 N·m';
  if (a < 0.1) return `${Number((t * 1000).toPrecision(3))} mN·m`;
  return `${Number(t.toPrecision(3))} N·m`;
}

function evaluateAll(m: Mechanism, drives: Record<string, DriveSetting>, supplies: Map<string, Supply>, groupLoad: number[], packV: number[]) {
  const drivers = new Map<string, DriverState>();
  const groups: GroupState[] = m.groups.map((g) => ({ index: g.index, rpm: 0, load: groupLoad[g.index], maxLoad: null }));
  const trains: TrainMotion[] = [];
  const packAmps = m.packs.map(() => 0);
  // PWM from a board: the motor sees the average voltage, and the supply gives that fraction of its current
  const dutyOf = (d: Driver) => Math.min(1, Math.max(0, drives[d.id]?.duty ?? 1));
  const voltsOf = (d: Driver) => {
    const s = supplies.get(d.id)!;
    const v = s.pack !== null ? packV[s.pack] : s.volts;
    return v === null ? null : v * dutyOf(d);
  };

  for (const t of m.trains) {
    const motion: TrainMotion = { index: t.index, omega: 0 };
    trains.push(motion);
    if (!t.drivers.length) continue;
    const ds = t.drivers.map((id) => m.drivers.find((d) => d.id === id)!);
    const k = (d: Driver) => m.groups[d.group].ratio;
    // resisting torque from loads, reflected to the train's first group
    const loadRef = t.groups.reduce((s, g) => s + Math.abs(m.groups[g].ratio) * groupLoad[g], 0);
    const powered = ds.filter((d) => voltsOf(d) !== null);
    const engines = powered.filter((d): d is Driver & { spec: EngineSpec } => d.spec.kind === 'engine');
    const controlled = powered.filter((d) => d.spec.kind !== 'dc' && d.spec.kind !== 'engine');
    const base = (d: Driver, extra: Partial<DriverState>): DriverState => {
      const sup = supplies.get(d.id)!;
      return {
        id: d.id, status: 'off', source: sup.source, pack: sup.pack, volts: voltsOf(d) ?? 0, amps: 0, rpm: 0, torque: 0, maxTorque: 0,
        message: sup.problem, ...(sup.loose?.length ? { looseWires: sup.loose } : {}), ...extra,
      };
    };
    // unpowered DC motors in the train still need their friction overcome
    const idleFriction = ds.filter((d) => d.spec.kind === 'dc' && voltsOf(d) === null)
      .reduce((s, d) => s + Math.abs(k(d)) * dcModel(d.spec as DcSpec).friction, 0);
    const fighting = controlled.length > 1 || (controlled.length === 1 && powered.length > 1);
    const jammed = t.jammed ?? (fighting ? `${powered.map((d) => d.name).join(' and ')} drive the same gears and fight each other. Turn all but one off.` : undefined);

    if (jammed) {
      for (const d of ds) {
        const V = voltsOf(d);
        let amps = 0;
        if (V !== null) {
          if (d.spec.kind === 'dc') amps = V / dcModel(d.spec).R;
          else if (d.spec.kind === 'stepper') amps = Math.min(d.spec.amps, V / (2 * d.spec.ohms)) ** 2 * d.spec.ohms / (0.85 * V);
          else if (d.spec.kind === 'servo') amps = d.spec.stallAmps * Math.min(1, V / d.spec.volts);
          else if (d.spec.kind === 'fan') amps = d.spec.amps * (V / d.spec.volts) ** 1.5;
        }
        drivers.set(d.id, base(d, { status: V === null ? 'off' : 'jammed', amps, message: V === null ? supplies.get(d.id)!.problem : jammed }));
        const sup = supplies.get(d.id)!;
        if (sup.pack !== null) packAmps[sup.pack] += amps * dutyOf(d);
      }
      continue;
    }

    if (controlled.length === 1) {
      const d = controlled[0];
      const V = voltsOf(d)!;
      const kd = k(d);
      const need = (loadRef + idleFriction) / Math.abs(kd); // torque needed at this driver's output
      const sup = supplies.get(d.id)!;
      let st: DriverState;
      if (d.spec.kind === 'stepper') {
        const set = drives[d.id]?.rpm ?? 60;
        const avail = stepperTorque(d.spec, Math.abs(set), V);
        const phase = Math.min(d.spec.amps, V / (2 * d.spec.ohms));
        const copper = phase * phase * d.spec.ohms;
        if (V < 2) {
          st = base(d, { status: 'low-voltage', amps: 0, message: `${fmtV(V)} is too low for a stepper driver. Steppers usually run on 12 to 24 V.` });
        } else if (need > avail) {
          st = base(d, {
            status: 'stalled', amps: copper / (0.85 * V), torque: avail, maxTorque: avail,
            message: `Skips steps: the load needs ${fmtTorque(need)} but at ${Math.abs(set)} rpm on ${fmtV(V)} it gives ${fmtTorque(avail)}. Slow it down or raise the voltage.`,
          });
        } else {
          const w = set / RPM;
          motion.omega = w / kd;
          st = base(d, { status: 'running', rpm: set, torque: need, maxTorque: avail, amps: (copper + need * Math.abs(w)) / (0.85 * V) });
        }
      } else if (d.spec.kind === 'fan') {
        const start = 0.35 * d.spec.volts;
        if (V < start) {
          st = base(d, { status: 'low-voltage', amps: 0.05 * d.spec.amps, message: `${fmtV(V)} is too low to start a ${d.spec.volts} V fan (it needs about ${fmtV(start)}).` });
        } else {
          const rpm = d.spec.rpm * Math.min(1.3, (V - start) / (d.spec.volts - start));
          motion.omega = rpm / RPM / kd;
          st = base(d, {
            status: 'running', rpm, amps: d.spec.amps * (V / d.spec.volts) ** 1.5, airflow: d.spec.airflow * rpm / d.spec.rpm,
            torque: (d.spec.amps * V * 0.4) / Math.max(1, rpm / RPM), maxTorque: 0,
          });
        }
        if (V > 1.25 * d.spec.volts) st.warning = `${fmtV(V)} is well above its ${d.spec.volts} V rating. It will run hot and may burn out.`;
      } else {
        // servo: turns toward its angle like a DC motor, then holds
        const s = d.spec as ServoSpec;
        const mdl = servoModel(s);
        const set = drives[d.id] ?? {};
        const target = Math.min(180, Math.max(0, set.angle ?? 90));
        const stall = mdl.kt * (V / mdl.R) - mdl.friction;
        const w = Math.max(0, (mdl.kt * V / mdl.R - mdl.friction - need) / (mdl.kt * mdl.ke / mdl.R));
        const moveAmps = (V - mdl.ke * w) / mdl.R;
        const holdAmps = s.idleAmps + need / mdl.kt;
        if (V < s.minVolts) {
          st = base(d, { status: 'low-voltage', amps: s.idleAmps, message: `${fmtV(V)} is too low: its electronics need at least ${s.minVolts} V.` });
        } else {
          const canMove = w > 0.01;
          motion.servo = { driver: d.id, group: d.group, rate: w, target, sweep: !!set.sweep };
          st = base(d, {
            status: 'servo', rpm: w * RPM, torque: need, maxTorque: stall,
            amps: set.sweep ? moveAmps : Math.min(holdAmps, s.stallAmps), servo: { rpm: w * RPM, moveAmps, holdAmps: Math.min(holdAmps, s.stallAmps), target, sweep: !!set.sweep, canMove },
            message: canMove ? undefined : `Too weak for the load: it needs ${fmtTorque(need)} and gives at most ${fmtTorque(stall)} on ${fmtV(V)}.`,
          });
          if (V > s.maxVolts) st.warning = `${fmtV(V)} is above its ${s.maxVolts} V maximum and can burn out its electronics.`;
        }
      }
      drivers.set(d.id, st);
      if (sup.pack !== null) packAmps[sup.pack] += st.amps * dutyOf(d);
      for (const o of ds) if (!drivers.has(o.id)) drivers.set(o.id, base(o, { rpm: (motion.omega * k(o)) * RPM }));
      const ref = motion.servo ? motion.servo.rate / kd : motion.omega;
      for (const g of t.groups) {
        groups[g].rpm = ref * m.groups[g].ratio * RPM;
        if (st.maxTorque > 0) groups[g].maxLoad = Math.max(0, (st.maxTorque * Math.abs(kd) - (loadRef - Math.abs(m.groups[g].ratio) * groupLoad[g]) - idleFriction) / Math.abs(m.groups[g].ratio));
      }
      continue;
    }

    // DC motors and engines only: A - B·ω - C·sign(ω) = 0 at the first group
    let A = 0, B = 0, C = loadRef + idleFriction;
    const models = new Map<string, DcModel>();
    const turns = (d: Driver) => (drives[d.id]?.reverse && !(d.spec.kind === 'engine' && d.spec.petrol) ? -1 : 1);
    /** What the engines give the first group at a speed of it. */
    const pulls = (w: number) => engines.reduce((s, d) => { const kd = k(d) * turns(d); return s + kd * motorPull(d.spec, w * kd, d.spec.rpm / RPM); }, 0);
    for (const d of powered) {
      if (d.spec.kind === 'engine') continue;
      const mdl = dcModel(d.spec as DcSpec);
      models.set(d.id, mdl);
      const s = drives[d.id]?.reverse ? -1 : 1;
      const kd = k(d);
      A += kd * mdl.kt * s * voltsOf(d)! / mdl.R;
      B += kd * kd * mdl.kt * mdl.ke / mdl.R;
      C += Math.abs(kd) * mdl.friction;
    }
    const start = A + pulls(0);
    const stalled = powered.length > 0 && Math.abs(start) <= C;
    let omega = !powered.length || stalled ? 0 : (A - C * Math.sign(A)) / B;
    if (engines.length && !stalled) {
      // the faster it goes the less they pull: where that is all taken up by the load
      const way = Math.sign(start);
      let lo = 0, hi = Math.max(...powered.map((d) => (1.5 * (d.spec as DcSpec | EngineSpec).rpm) / RPM / Math.abs(k(d))));
      for (let n = 0; n < 60; n++) { const mid = (lo + hi) / 2, w = way * mid; if (way * (A - B * w + pulls(w)) > C) lo = mid; else hi = mid; }
      omega = way * (lo + hi) / 2;
    }
    motion.omega = omega;
    for (const d of ds) {
      const V = voltsOf(d);
      const sup = supplies.get(d.id)!;
      const w = omega * k(d);
      if (V === null) {
        drivers.set(d.id, base(d, { rpm: w * RPM }));
        continue;
      }
      if (d.spec.kind === 'engine') {
        const kd = turns(d), torque = stalled ? d.spec.torque : Math.max(0, motorPull(d.spec, w * kd, d.spec.rpm / RPM));
        drivers.set(d.id, base(d, {
          status: stalled ? 'stalled' : 'running', rpm: w * RPM, torque, maxTorque: d.spec.torque, watts: torque * Math.abs(w),
          message: stalled ? 'Stalled: the load is more than it can turn. Gear it down, or take some load off.' : undefined,
        }));
        continue;
      }
      const mdl = models.get(d.id)!;
      const s = drives[d.id]?.reverse ? -1 : 1;
      const amps = (s * V - mdl.ke * w) / mdl.R;
      const torque = mdl.kt * amps - (w !== 0 ? Math.sign(w) : 0) * mdl.friction;
      const maxTorque = Math.max(0, mdl.kt * V / mdl.R - mdl.friction);
      const st = base(d, {
        // held still, it pushes with all it has
        status: stalled ? 'stalled' : 'running', rpm: w * RPM, amps: Math.abs(amps), torque: stalled ? maxTorque : Math.abs(torque), maxTorque,
        message: stalled
          ? (V < 0.05 * d.spec.volts ? `There is almost no voltage left (${fmtV(V)}).` : `Stalled: the load is more than it can turn on ${fmtV(V)}. It draws its full stall current and will overheat.`)
          : undefined,
      });
      if (V > 1.5 * d.spec.volts) st.warning = `${fmtV(V)} is far above its ${d.spec.volts} V rating. It will run hot and wear out fast.`;
      drivers.set(d.id, st);
      if (sup.pack !== null) packAmps[sup.pack] += Math.abs(amps) * dutyOf(d);
    }
    for (const g of t.groups) {
      groups[g].rpm = omega * m.groups[g].ratio * RPM;
      if (powered.length) {
        const kg = Math.abs(m.groups[g].ratio);
        groups[g].maxLoad = Math.max(0, (Math.abs(start) - (C - kg * groupLoad[g])) / kg);
      }
    }
  }
  return { drivers, groups, trains, packAmps };
}

const fmtV = (v: number) => `${Number(v.toFixed(2))} V`;

/**
 * A copy of the design where a component body has its turning pieces taken
 * out, to draw the part that stays still while the rotor spins.
 */
export function withoutRotors(doc: Doc, id: string, rotors?: string[]): Doc {
  const copy = structuredClone(doc);
  for (const d of descendants(copy, id)) {
    const n = copy.nodes[d];
    if (!n?.parent || !(rotors ? rotors.includes(d) : n.rotor)) continue;
    const p = copy.nodes[n.parent];
    if (p.kind !== 'combine' || p.children.length < 2) continue;
    // a cut or intersection needs its first input; a join can lose any of them
    if (p.op !== 'union' && p.children[0] === d) continue;
    p.children = p.children.filter((c) => c !== d);
  }
  return copy;
}

const PLAYBACK_STEPS = [1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];

/** How much to slow the motion down so the fastest part turns about once a second, or twice when others go much slower. */
export function playbackRate(setting: RunSettings['playback'], state: RunState | null): number {
  if (typeof setting === 'number' && setting > 0) return setting;
  const all = [...(state?.groups ?? []), ...(state?.drivers.values() ?? [])].map((x) => Math.abs(x.rpm))
    .concat((state?.joints ?? []).filter((j) => !j.slides).map((j) => Math.abs(j.speed))).filter((v) => v > 0);
  const fastest = Math.max(0, ...all), most = Math.min(...all) < fastest / 3 ? 120 : 60;
  return PLAYBACK_STEPS.find((f) => fastest * f <= most) ?? PLAYBACK_STEPS[PLAYBACK_STEPS.length - 1];
}
