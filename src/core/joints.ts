/**
 * Joints: which parts of a design move on which, and how. A wheel turns on a
 * car, a piston slides in a cylinder, a mirror is fixed to a door.
 *
 * Simulate reads them first, and only guesses (pins in holes, parts that touch)
 * for parts no joint mentions. `makeJoints` turns the short form the assistant
 * writes into joints: it works out axes and centres from round parts, gives
 * every copy of a repeated part its own joint, and fixes everything else to
 * what carries it, so nothing falls off.
 */
import { Vector3 } from 'three';
import type { Doc, Joint, JointDrive, JointSpec, Vec3 } from './types';
import { engineAt, turningLine } from './components';
import { topLevelOf, worldMatrix } from './doc';
import type { GeometryEngine } from './kernel';
import { addIntegrals, aboutAxis, massFrom, meshIntegrals, principal, type V3 } from '../physics/mass';

/** A joint whose parts are all there, in world space. */
export interface LiveJoint {
  joint: Joint;
  /** Top-level bodies. */
  parts: string[];
  on: string | null;
  at: Vector3;
  axis: Vector3;
}

/** Drops parts that are gone, and joints left with nothing to move or nothing to move on. */
export function pruneJoints(doc: Doc): void {
  // ids are used again, so what was set for a part that is gone must not pass to a new one
  if (doc.physics && Object.keys(doc.physics.bodies ?? {}).some((id) => !doc.nodes[id])) doc.physics = { ...doc.physics, bodies: Object.fromEntries(Object.entries(doc.physics.bodies).filter(([id]) => doc.nodes[id])) };
  if (doc.links) {
    doc.links = doc.links.filter((l) => l.parts.every((p) => doc.nodes[p]));
    if (!doc.links.length) delete doc.links;
  }
  if (!doc.joints) return;
  const names = new Set<string>();
  doc.joints = doc.joints.flatMap((j) => {
    // the first part holds the joint's place, so without it there is no joint
    if (!j.parts.length || (j.kind !== 'fixed' && !doc.nodes[j.parts[0]])) return [];
    if (j.on !== null && !doc.nodes[j.on]) return [];
    const parts = j.parts.filter((p) => doc.nodes[p]);
    if (!parts.length) return [];
    names.add(j.id);
    return [parts.length === j.parts.length ? j : { ...j, parts }];
  });
  doc.joints = doc.joints.map((j) => (j.follows && !names.has(j.follows.joint) ? { ...j, follows: undefined } : j));
  if (!doc.joints.length) delete doc.joints;
}

/** The joints between bodies that are shown, in world space. */
export function liveJoints(doc: Doc): LiveJoint[] {
  const out: LiveJoint[] = [];
  const top = (id: string) => {
    if (!doc.nodes[id]) return null;
    const t = topLevelOf(doc, id);
    return doc.nodes[t].visible ? t : null;
  };
  for (const joint of doc.joints ?? []) {
    const parts = [...new Set(joint.parts.map(top).filter((p): p is string => !!p))];
    const on = joint.on === null ? null : top(joint.on);
    if (!parts.length || (joint.on !== null && !on)) continue;
    const first = doc.nodes[joint.parts[0]];
    if (!first) continue;
    const m = worldMatrix(doc, first.id);
    out.push({ joint, parts, on, at: new Vector3(...joint.at).applyMatrix4(m), axis: new Vector3(...joint.axis).transformDirection(m).normalize() });
  }
  return out;
}

/** Bodies joints hold together, and which of those sets move. */
export interface RigidSets {
  /** The set each body named in a joint is in. */
  of: Map<string, number>;
  /** Sets that turn or slide on something. */
  moving: Set<number>;
  /** Sets held to the ground. */
  ground: Set<number>;
  /** Joints that can move: what moves and what it moves on are not one piece. */
  free: LiveJoint[];
  notes: string[];
}

export function rigidSets(doc: Doc, live = liveJoints(doc)): RigidSets {
  const up = new Map<string, string>();
  const find = (a: string): string => {
    const p = up.get(a);
    if (p === undefined) { up.set(a, a); return a; }
    if (p === a) return a;
    const r = find(p);
    up.set(a, r);
    return r;
  };
  const GROUND = '\0ground';
  for (const j of live) {
    for (const p of j.parts) up.set(find(p), find(j.parts[0]));
    if (j.on) find(j.on);
    if (j.joint.kind === 'fixed') up.set(find(j.parts[0]), find(j.on ?? GROUND));
  }
  const index = new Map<string, number>();
  const of = new Map<string, number>();
  const id = (a: string) => { const r = find(a); if (!index.has(r)) index.set(r, index.size); return index.get(r)!; };
  for (const a of up.keys()) if (a !== GROUND) of.set(a, id(a));
  const ground = new Set<number>(up.has(GROUND) ? [id(GROUND)] : []);
  const moving = new Set<number>(), free: LiveJoint[] = [], notes: string[] = [];
  for (const j of live) {
    if (j.joint.kind === 'fixed') continue;
    const a = of.get(j.parts[0])!;
    if (j.on ? a === of.get(j.on) : ground.has(a)) {
      notes.push(`${j.joint.name} cannot move: ${doc.nodes[j.parts[0]].name} and ${j.on ? doc.nodes[j.on].name : 'the ground'} are one piece${j.on && j.parts.includes(j.on) ? ' (they are joined into one body)' : ' (another joint fixes them together)'}.`);
      continue;
    }
    moving.add(a);
    free.push(j);
  }
  return { of, moving, ground, free, notes };
}

// ---------------------------------------------------------------- from the short form

const UNIT: Record<string, Vec3> = {
  x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], '+x': [1, 0, 0], '+y': [0, 1, 0], '+z': [0, 0, 1], '-x': [-1, 0, 0], '-y': [0, -1, 0], '-z': [0, 0, -1],
};

function direction(v: unknown, what: string): Vector3 {
  if (typeof v === 'string' && UNIT[v.trim().toLowerCase()]) return new Vector3(...UNIT[v.trim().toLowerCase()]);
  if (Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === 'number') && Math.hypot(...(v as number[])) > 1e-9) return new Vector3(...(v as Vec3)).normalize();
  throw new Error(`${what} must be x, y, z (or -x, -y, -z), or a direction [x, y, z]`);
}

/** Where a set of bodies has its middle, and the axis it is round about, if it is. */
function roundness(doc: Doc, engine: GeometryEngine, ids: string[]) {
  let I = new Array(10).fill(0);
  let ref: V3 | null = null;
  for (const id of ids) {
    const s = engine.worldSolid(doc, id);
    if (!s) continue;
    const m = s.getMesh();
    const n = m.numProp, P = m.vertProperties;
    const pos = new Float32Array((P.length / n) * 3);
    for (let i = 0, j = 0; i < P.length; i += n, j += 3) { pos[j] = P[i]; pos[j + 1] = P[i + 1]; pos[j + 2] = P[i + 2]; }
    const b = s.boundingBox();
    ref ??= [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    I = addIntegrals(I, meshIntegrals(pos, m.triVerts, 1, ref));
    s.delete();
  }
  if (!ref || !(I[0] > 0)) return null;
  const mp = massFrom(I, ref);
  const { moments, axes } = principal(mp.inertia);
  // round about an axis: it spins as easily about any line across it
  let best = -1, off = 0.04;
  for (let k = 0; k < 3; k++) {
    const [a, b] = [moments[(k + 1) % 3], moments[(k + 2) % 3]];
    const apart = Math.abs(moments[k] - (a + b) / 2) / Math.max(a, b);
    if (Math.abs(a - b) / Math.max(a, b) < off && apart > 0.06) { best = k; off = Math.abs(a - b) / Math.max(a, b); }
  }
  const centre = new Vector3(...mp.com);
  /** Whether it is round about a direction through its middle. */
  const about = (d: Vector3) => {
    const u = new Vector3(Math.abs(d.x) < 0.9 ? 1 : 0, Math.abs(d.x) < 0.9 ? 0 : 1, 0).cross(d).normalize(), v = d.clone().cross(u);
    const w = u.clone().add(v).normalize();
    const [a, b, c] = [u, v, w].map((q) => aboutAxis(mp.inertia, [q.x, q.y, q.z]));
    return Math.max(a, b, c) - Math.min(a, b, c) < 0.04 * Math.max(a, b, c);
  };
  if (best < 0) return { centre, axis: null, about };
  const axis = new Vector3(axes[best], axes[3 + best], axes[6 + best]).normalize();
  // pointing along +x, +y or +z, whichever is nearest
  const main = [axis.x, axis.y, axis.z].reduce((m, c) => (Math.abs(c) > Math.abs(m) ? c : m), 0);
  return { centre, axis: main < 0 ? axis.negate() : axis, about };
}

const KNOWN = new Set(['ref', 'name', 'part', 'parts', 'turns_on', 'slides_on', 'fixed_to', 'at', 'axis', 'range', 'rpm', 'mm_s', 'swing', 'to', 'torque', 'force', 'steer', 'toward', 'keys', 'follows', 'ratio', 'loose', 'copy', 'motor', 'pedal', 'brakes']);
const ON = { turns_on: 'turn', slides_on: 'slide', fixed_to: 'fixed' } as const;

/** Finds the bodies a name stands for: one list for each copy of a repeated part. Throws when there are none. */
export type FindBodies = (name: string) => string[][];

export interface MadeJoints {
  joints: Joint[];
  notes: string[];
  /** Joints that could not be made, and why. */
  errors: string[];
  /** Bodies said to be loose. */
  loose: string[];
  /** Joints that roll somewhere, with no speed given: whatever is linked to them may be what drives them. */
  guessed: Set<string>;
  /** Which spec each joint is from: -1 for what is fixed because nothing said otherwise. */
  specOf: number[];
}

/**
 * Joints from the short form. `rest`: bodies to fix to what carries the others,
 * unless a joint already says where they go.
 */
export function makeJoints(doc: Doc, engine: GeometryEngine, specs: JointSpec[], find: FindBodies, o: { rest?: string[]; model?: string; taken?: Joint[]; laid?: Map<string, string> } = {}): MadeJoints {
  const joints: Joint[] = [], notes: string[] = [], errors: string[] = [], loose: string[] = [], specOf: number[] = [], guessed = new Set<string>();
  const refs = new Map<string, string[]>();
  const brakes: { label: string; joint: Joint; names: string[] }[] = [];
  // the way the machine goes, for which way a pedal is pressed
  const front = (() => { for (const s of specs) if (s.toward !== undefined) { try { return direction(s.toward, 'toward'); } catch { /* said where it is used */ } } return new Vector3(0, -1, 0); })();
  const ids = new Set((o.taken ?? []).map((j) => j.id));
  const newId = (base: string) => { let id = base; for (let n = 2; ids.has(id); n++) id = `${base}_${n}`; ids.add(id); return id; };
  const named = (id: string) => doc.nodes[id]?.name ?? id;
  // a belt or chain runs round by itself: it is held by the frame, not carried by what it touches
  const isBelt = (id: string) => { const n = doc.nodes[id]; return n?.kind === 'part' && n.shape === 'belt'; };
  const num = (v: unknown, what: string): number => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${what} must be a number`); return v; };
  specs.forEach((s, at) => {
    const label = String(s.ref ?? s.name ?? (Array.isArray(s.part ?? s.parts) ? (s.part ?? s.parts as string[] as any)[0] : s.part ?? s.parts) ?? `joint ${at + 1}`);
    try {
      for (const k of Object.keys(s)) if (!KNOWN.has(k)) throw new Error(`unknown setting "${k}" (it takes ${[...KNOWN].filter((x) => x !== 'parts' && x !== 'copy').join(', ')})`);
      if (s.loose) {
        const raw = s.part ?? s.parts;
        loose.push(...(Array.isArray(raw) ? raw : [raw]).flatMap((p) => find(String(p)).flat()));
        return;
      }
      const how = (Object.keys(ON) as (keyof typeof ON)[]).filter((k) => s[k] !== undefined);
      if (how.length !== 1) throw new Error('say what it moves on with one of turns_on, slides_on or fixed_to');
      const kind = ON[how[0]];
      const raw = s.part ?? s.parts;
      const list = (Array.isArray(raw) ? raw : [raw]).map(String);
      if (raw === undefined || !list.length) throw new Error('needs "part": what moves');
      // one joint of a repeat takes its own copy of each part
      const pick = (g: string[][], what: string) => {
        if (s.copy === undefined || g.length < 2) return g;
        const k = s.copy as number;
        if (!g[k]) throw new Error(`the joint repeats more often than ${what}, which has ${g.length} copies`);
        return [g[k]];
      };
      const all = list.map((n) => pick(find(n), n));
      const groups = all.filter((g) => !g.flat().every(isBelt));
      if (!groups.length) { notes.push(`${named(all.flat(2)[0])} runs round by itself with what it goes round: it needs no joint.`); return; }
      const most = Math.max(...groups.map((g) => g.length));
      if (kind !== 'fixed' && groups.some((g) => g.length !== most)) throw new Error(`the parts listed have different numbers of copies (${groups.map((g, i) => `${list[i]} ${g.length}`).join(', ')}): give each its own joint`);
      // fixed things need no pairing: they are all held by the same part
      const copies = kind === 'fixed' ? [groups.flat(2)] : Array.from({ length: most }, (_, i) => groups.flatMap((g) => g[i]));
      const target = String(s[how[0]]);
      const grounded = /^(the )?(ground|world|floor|wall|bench)$/i.test(target.trim());
      const carriers = grounded ? [] : pick(find(target), target);
      const at0 = s.at as number[] | undefined;
      if (at0 !== undefined && !(Array.isArray(at0) && at0.length === 3 && at0.every((c) => typeof c === 'number'))) throw new Error('"at" must be a point [x, y, z]');
      if (copies.length > 1 && at0) throw new Error(`there are ${copies.length} copies of ${list[0]}, each needing its own centre: leave "at" out (each one's own middle is used), or give the joint the same "repeat" and write "at" with i`);
      const made: string[] = [];
      copies.forEach((parts, i) => {
        parts = [...new Set(parts)];
        const on = grounded ? null : (carriers.length === copies.length ? carriers[i] : carriers[0])[0];
        if (kind === 'fixed') {
          parts = parts.filter((p) => p !== on);
          if (!parts.length) return;
        } else if (on && parts.includes(on)) throw new Error(`${named(on)} cannot move on itself`);
        const body = kind === 'fixed' ? null : roundness(doc, engine, parts);
        if (kind !== 'fixed' && !body) throw new Error(`${named(parts[0])} has no solid shape`);
        let axis = s.axis !== undefined ? direction(s.axis, 'axis') : null;
        // a ready-made shaft, sprocket or wheel says itself what it turns about
        const line = kind === 'turn' && !at0 && body ? turningLine(doc, parts) : null;
        if (line && (!axis || Math.abs(line.dir.dot(axis)) > 0.999)) {
          if (!axis) axis = Math.max(line.dir.x, line.dir.y, line.dir.z) > -Math.min(line.dir.x, line.dir.y, line.dir.z) ? line.dir.clone() : line.dir.clone().negate();
          body!.centre.copy(line.at.clone().addScaledVector(line.dir, body!.centre.clone().sub(line.at).dot(line.dir)));
          body!.about = () => true;
        }
        if (!axis && kind === 'slide') throw new Error('a slide needs its "axis": the way it goes');
        if (!axis && kind === 'turn') {
          axis = body!.axis;
          if (!axis) throw new Error(`${named(parts[0])} is not round, so its axis is not known: give "axis" (x, y, z or a direction) and "at", a point the hinge line passes through`);
        }
        axis ??= new Vector3(0, 0, 1);
        if (kind === 'turn' && !at0 && !body!.about(axis)) throw new Error(`${named(parts[0])} is not round about that axis, so its hinge could be anywhere: give "at", a point the hinge line passes through`);
        const p = at0 ? new Vector3(...(at0 as Vec3)) : body?.centre ?? new Vector3();
        const many = copies.length > 1;
        // a wheel of several bodies is called after its ref, not after its first body
        const called = !doc.nodes[list[0]] && (parts.length > 1 || many) && list.length === 1 && !Object.values(doc.nodes).some((n) => n.name === list[0])
          ? `${list[0].charAt(0).toUpperCase()}${list[0].slice(1).replace(/_+/g, ' ').trim()}` : null;
        const j: Joint = {
          id: newId([o.model, s.ref ?? label].filter(Boolean).join(':') + (many ? `:${i + 1}` : s.copy !== undefined ? `:${(s.copy as number) + 1}` : '')),
          name: String(s.name ?? (kind === 'fixed' ? `${named(parts[0])}${parts.length > 1 ? ` and ${parts.length - 1} more` : ''} fixed to ${on ? named(on) : 'the ground'}` : called ?? named(parts[0]))) + ((s.name || (called && kind !== 'fixed')) && many ? ` ${i + 1}` : (s.name || (called && kind !== 'fixed')) && s.copy !== undefined ? ` ${(s.copy as number) + 1}` : ''),
          kind, parts, on, at: [0, 0, 0], axis: [0, 0, 1],
        };
        const inv = worldMatrix(doc, parts[0]).invert();
        const q = p.clone().applyMatrix4(inv), d = axis.clone().transformDirection(inv);
        j.at = [q.x, q.y, q.z]; j.axis = [d.x, d.y, d.z];
        const unit = kind === 'slide' ? 'mm' : 'degrees';
        if (s.range !== undefined && kind !== 'fixed') {
          const g = typeof s.range === 'number' ? [-Math.abs(s.range), Math.abs(s.range)] : s.range as number[];
          if (!Array.isArray(g) || g.length !== 2 || !g.every((c) => typeof c === 'number')) throw new Error(`range must be [from, to] in ${unit} from where it is drawn`);
          j.range = [Math.min(...g), Math.max(...g)];
          if (kind === 'turn' && (j.range[0] < -175 || j.range[1] > 175)) { j.range = [Math.max(-175, j.range[0]), Math.min(175, j.range[1])]; notes.push(`${j.name}: a hinge's range goes to 175° each way; leave range out for one that goes all the way round.`); }
        }
        if (s.steer !== undefined && s.steer !== false) {
          if (kind !== 'turn') throw new Error('only a part that turns, a wheel or the knuckle it sits on, can steer');
          j.steer = Math.min(60, Math.abs(num(s.steer, 'steer')));
          // a knuckle: it turns about an upright pivot itself, and the wheel turns on it
          if (Math.abs(axis.z) > 0.7) j.range ??= [-j.steer, j.steer];
        }
        if (s.brakes !== undefined && s.pedal !== 'brake') throw new Error('"brakes" goes with "pedal": "brake"');
        if (s.pedal !== undefined) {
          if (s.pedal !== 'throttle' && s.pedal !== 'brake') throw new Error('pedal is "throttle" or "brake"');
          if (kind !== 'turn') throw new Error('a pedal turns on its pivot: give it turns_on, with "axis" and "at" on the line it hinges about');
          if (s.rpm !== undefined || s.swing || s.to !== undefined || s.keys !== undefined || s.steer !== undefined || s.toward !== undefined) throw new Error('a pedal is pressed by whoever drives, so it takes no rpm, swing, to, keys, toward or steer');
          // pressed, it tips toward the front
          const tips = axis.clone().cross(body!.centre.clone().sub(p)).dot(front);
          j.range ??= tips < 0 ? [-18, 0] : [0, 18];
          j.pedal = { does: s.pedal, ...(s.pedal === 'brake' && s.torque !== undefined ? { torque: Math.abs(num(s.torque, 'torque')) } : {}) };
          if (s.brakes !== undefined) brakes.push({ label, joint: j, names: [s.brakes].flat().map(String) });
        }
        // on the shaft of a ready-made engine or motor, it is turned by what that engine gives
        const engineHere = kind === 'turn' && s.motor !== false ? engineAt(doc, p, axis) : null;
        if (s.motor === true && !engineHere) throw new Error('there is no engine or motor component whose shaft it sits on: put it on the shaft\'s line, or write what the motor gives, {"torque": 2, "rpm": 3000}');
        const free = s.rpm === undefined && !s.swing && s.to === undefined && s.keys === undefined && s.toward === undefined && s.follows === undefined;
        const told = s.motor !== undefined && s.motor !== null && typeof s.motor !== 'boolean' ? motorOf(s.motor) : null;
        if (told && engineHere && Math.abs(told.torque - engineHere.power.torque) > 0.2 * engineHere.power.torque) notes.push(`${j.name}: ${engineHere.name} really gives ${engineHere.power.torque} N·m, not ${told.torque}. Leave "motor" out to use what it gives.`);
        const motor = told ?? (engineHere && (s.motor === true || free) ? { torque: engineHere.power.torque, rpm: engineHere.power.rpm * engineHere.sign, power: engineHere.power.watts, droop: engineHere.power.droop } : null);
        if (motor) {
          if (kind !== 'turn') throw new Error('a motor turns things: give the part it turns "turns_on", and use a rack or screw to make it slide');
          if (s.swing || s.to !== undefined || s.keys !== undefined) { s = { ...s, torque: s.torque ?? motor.torque, rpm: s.rpm ?? Math.min(60, motor.rpm) }; }
          else s = { ...s, rpm: motor.rpm };
        }
        const speed = kind === 'slide' ? s.mm_s : s.rpm;
        if (kind === 'slide' && s.rpm !== undefined) throw new Error('a slide goes at "mm_s", not rpm');
        if (kind === 'turn' && s.mm_s !== undefined) throw new Error('a part that turns goes at "rpm", not mm_s');
        const wantsDrive = !j.pedal && speed !== undefined || s.swing || s.to !== undefined || s.keys !== undefined || s.toward !== undefined;
        if (wantsDrive && kind !== 'fixed') {
          const drive: JointDrive = { mode: s.keys !== undefined ? 'keys' : s.swing ? 'swing' : s.to !== undefined ? 'to' : 'run', speed: speed === undefined ? (kind === 'slide' ? 50 : s.toward !== undefined ? 120 : 20) : num(speed, kind === 'slide' ? 'mm_s' : 'rpm') };
          const push = s.torque ?? s.force;
          if (push !== undefined) drive.force = Math.abs(num(push, 'torque'));
          if (motor && drive.mode === 'run') drive.motor = { torque: motor.torque, ...(motor.power ? { power: motor.power } : {}), ...(motor.droop ? { droop: motor.droop } : {}) };
          if (drive.mode === 'swing') {
            if (!j.range) throw new Error(`swing goes back and forth over "range": give it, [from, to] in ${unit}`);
          }
          if (drive.mode === 'to') drive.to = num(s.to, 'to');
          if (drive.mode === 'keys') {
            const k = (Array.isArray(s.keys) ? s.keys : String(s.keys).split(/[ ,/]+/)).map((x) => String(x).toLowerCase());
            if (k.length !== 2 || !k.every((x) => /^[a-z0-9]$/.test(x)) || k[0] === k[1]) throw new Error('keys must be two letters, ["q", "a"]: one for each way');
            drive.keys = [k[0], k[1]];
          }
          if (s.toward !== undefined) {
            if (kind !== 'turn') throw new Error('toward is for wheels');
            const way = direction(s.toward, 'toward');
            // rolling without slip, a wheel turning about its axle goes along axle × up
            const goes = axis.clone().cross(new Vector3(0, 0, 1)).dot(way);
            if (Math.abs(goes) < 0.2) throw new Error('its axle points the way it should roll: a wheel rolls square to its axle, so check "axis" and "toward"');
            drive.speed = Math.abs(drive.speed) * Math.sign(goes) * (speed !== undefined && (speed as number) < 0 ? -1 : 1);
            drive.rolls = true;
            j.way = Math.sign(goes) as 1 | -1;
            if (speed === undefined) guessed.add(j.id);
          }
          if (!drive.speed) throw new Error('its speed is 0');
          j.drive = drive;
        }
        if (s.follows !== undefined) {
          if (kind !== 'turn') throw new Error('only a part that turns can follow another');
          const who = refs.get(String(s.follows)) ?? (o.taken ?? []).filter((t) => t.id === s.follows || t.name === s.follows).map((t) => t.id);
          if (!who.length) throw new Error(`follows: there is no joint "${s.follows}" listed before it`);
          j.follows = { joint: who[Math.min(i, who.length - 1)], ratio: s.ratio === undefined ? 1 : num(s.ratio, 'ratio') };
          if (!j.follows.ratio) throw new Error('ratio must not be 0');
        }
        joints.push(j);
        specOf.push(at);
        made.push(j.id);
      });
      for (const r of new Set([String(s.ref ?? s.name ?? list[0]), list[0]])) refs.set(r, [...(s.copy ? refs.get(r) ?? [] : []), ...made]);
    } catch (e) {
      errors.push(`joint ${label}: ${(e as Error).message}`);
    }
  });
  // what a brake pedal stops, once every joint is there: the joint named, or the one a part named turns by
  for (const b of brakes) {
    const all = [...(o.taken ?? []), ...joints];
    const turnsBy = (id: string, n = 0): string | null => {
      const j = all.find((x) => x.parts.includes(id));
      return !j || n > 20 ? null : j.kind === 'turn' ? j.id : j.kind === 'fixed' && j.on ? turnsBy(j.on, n + 1) : null;
    };
    const on = b.names.flatMap((n) => {
      const j = refs.get(n)?.filter((id) => all.some((x) => x.id === id && x.kind === 'turn'));
      if (j?.length) return j;
      try { return find(n).flat().flatMap((id) => turnsBy(id) ?? []); } catch { return []; }
    });
    if (on.length) b.joint.pedal!.on = [...new Set(on)];
    else errors.push(`joint ${b.label}: brakes: ${b.names.join(', ')} does not turn on any joint. Name what it stops: the axle or the wheels`);
  }
  // everything else goes with what carries the moving parts
  const spoken = new Set([...(o.taken ?? []), ...joints].flatMap((j) => j.parts));
  // (what stands on the ground, if a joint says something does)
  const grounded = o.rest?.length ? joints.find((j) => j.kind === 'fixed' && j.on === null)?.parts[0] : undefined;
  const base = grounded ?? joints.find((j) => j.kind !== 'fixed' && j.on && !spoken.has(j.on))?.on ?? joints.find((j) => j.kind !== 'fixed' && j.on)?.on;
  let rest = (o.rest ?? []).filter((id) => id !== base && !spoken.has(id) && !loose.includes(id));
  // a skin goes with the part it is laid on, and what touches only a moving part goes with that
  const moving = joints.filter((j) => j.kind !== 'fixed');
  if (rest.length && moving.length) {
    const carrier = new Map<string, Joint>();
    for (const j of moving) for (const p of j.parts) carrier.set(p, j);
    const still = [base, ...rest].filter((id): id is string => !!id);
    const touch = toucher(doc, engine);
    try {
      for (let again = true; again;) {
        again = false;
        for (const id of rest) {
          if (carrier.has(id) || isBelt(id)) continue;
          const laid = o.laid?.get(id);
          const by = laid ? (carrier.has(laid) ? laid : undefined)
            : still.some((s) => s !== id && !carrier.has(s) && touch(id, s)) ? undefined : [...carrier.keys()].find((c) => touch(id, c));
          if (!by) continue;
          const j = carrier.get(by)!;
          j.parts.push(id);
          carrier.set(id, j);
          if (!laid) notes.push(`${named(id)} touches only ${named(by)}, so it moves with it.`);
          again = true;
        }
      }
    } finally { touch.done(); }
    rest = rest.filter((id) => !carrier.has(id));
  }
  if (base && rest.length) {
    joints.push({ id: newId([o.model, 'rest'].filter(Boolean).join(':')), name: `Everything else fixed to ${named(base)}`, kind: 'fixed', parts: rest, on: base, at: [0, 0, 0], axis: [0, 0, 1] });
    specOf.push(-1);
  }
  return { joints, notes, errors, loose, guessed, specOf };
}

/** A motor as it is written: how hard it pulls (N·m), how fast it turns with no load (rpm), and its power. */
function motorOf(v: unknown): { torque: number; rpm: number; power?: number; droop?: number } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('motor is an object: {"torque": 2, "rpm": 3000}, with "watts" for one of limited power');
  const m = v as Record<string, unknown>;
  const odd = Object.keys(m).find((k) => !['torque', 'nm', 'rpm', 'watts', 'power', 'kw', 'hp'].includes(k));
  if (odd) throw new Error(`motor has no "${odd}": it takes torque (N·m), rpm and watts`);
  const get = (k: string) => { const x = m[k]; if (x === undefined || x === null) return undefined; if (typeof x !== 'number' || !Number.isFinite(x)) throw new Error(`motor.${k} must be a number`); return x; };
  const rpm = get('rpm');
  const kw = get('kw'), hp = get('hp');
  const power = get('watts') ?? get('power') ?? (kw !== undefined ? kw * 1000 : hp !== undefined ? hp * 746 : undefined);
  const torque = get('torque') ?? get('nm') ?? (power && rpm ? (3 * power) / (Math.abs(rpm) * Math.PI / 30) : undefined);
  if (!rpm) throw new Error('motor needs "rpm": how fast it turns with nothing to move');
  if (!torque) throw new Error('motor needs "torque" (N·m, the most it pulls with), or "watts"');
  return { torque: Math.abs(torque), rpm, ...(power ? { power: Math.abs(power) } : {}) };
}

/** Whether two bodies touch, their solids kept while it is asked. */
function toucher(doc: Doc, engine: GeometryEngine) {
  const solids = new Map<string, { s: NonNullable<ReturnType<GeometryEngine['worldSolid']>>; min: readonly number[]; max: readonly number[] } | null>();
  const get = (id: string) => {
    if (!solids.has(id)) {
      const s = engine.worldSolid(doc, id);
      const b = s?.boundingBox();
      solids.set(id, s && b ? { s, min: [...b.min], max: [...b.max] } : null);
    }
    return solids.get(id);
  };
  const near = (a: string, b: string) => {
    const A = get(a), B = get(b);
    if (!A || !B || [0, 1, 2].some((k) => A.min[k] > B.max[k] + 0.2 || B.min[k] > A.max[k] + 0.2)) return false;
    return A.s.minGap(B.s, 0.21) <= 0.2;
  };
  return Object.assign(near, { done: () => { for (const x of solids.values()) x?.s.delete(); } });
}

/** A joint in a few words: "turns on Body at 300 rpm". */
export function sayJoint(doc: Doc, j: Joint): string {
  const on = j.on ? doc.nodes[j.on]?.name ?? 'a part that is gone' : 'the ground';
  if (j.kind === 'fixed') return `fixed to ${on}`;
  const u = j.kind === 'slide' ? ' mm' : '°', v = j.kind === 'slide' ? 'mm/s' : 'rpm';
  const n = (x: number) => String(Number(x.toFixed(1)));
  const d = j.drive;
  const drive = !d ? '' : d.motor ? `, turned by a motor: ${n(d.motor.torque)} N·m, ${Math.round(Math.abs(d.speed)).toLocaleString('en')} rpm${d.motor.power ? `, ${Math.round(d.motor.power).toLocaleString('en')} W` : ''}` : d.mode === 'swing' ? `, back and forth at ${n(Math.abs(d.speed))} ${v}` : d.mode === 'to' ? `, goes to ${n(d.to ?? 0)}${u}` : d.mode === 'keys' ? `, moved with ${d.keys!.map((k) => k.toUpperCase()).join(' and ')}` : `, driven at ${n(Math.abs(d.speed))} ${v}`;
  return `${j.kind === 'turn' ? 'turns' : 'slides'} on ${on}${drive}${j.pedal ? `, the ${j.pedal.does} pedal` : ''}${j.steer ? `, steers ${n(j.steer)}° each way` : ''}${j.range ? `, from ${n(j.range[0])} to ${n(j.range[1])}${u}` : ''}`;
}
