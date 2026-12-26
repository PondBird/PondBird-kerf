/**
 * What a design really has to move it. A joint can be told to turn by itself,
 * which shows how something would move; but a machine only moves if there is a
 * motor or an engine to turn it, a battery to run that motor, and something to
 * steer it with. Here what has nothing real behind it is taken out before Run
 * and Simulate work out the motion, and what is missing is put in words.
 *
 * `doc.physics.pretend` leaves all of it in: the movement without the parts.
 */
import { Vector3 } from 'three';
import type { Doc, DriveSetting, Joint, JointDrive, RunSettings } from './types';
import { componentInfo, componentOf, isConveyor } from './components';
import type { GeometryEngine } from './kernel';
import { analyzeMechanism, solveMechanism, type Driver, type Mechanism, type RunState } from './mechanism';
import { worldMatrix } from './doc';

/** Something that cannot move, and what it needs. */
export interface Lack {
  kind: 'motor' | 'battery' | 'steering' | 'controller';
  /** The bodies it is about, to point them out. */
  bodies: string[];
  text: string;
}

export interface Working {
  /** The design with only what can really move it. */
  doc: Doc;
  mech: Mechanism;
  state: RunState;
  lacks: Lack[];
  /** Motors that move a joint to a place or by its keys, and that joint's name. */
  held: Map<string, string>;
}

/** The motors of a design that a circuit in it works, by body: what they are in which circuit. */
export function wiredMotors(doc: Doc): Map<string, { circuit: string; ref: string }> {
  const out = new Map<string, { circuit: string; ref: string }>();
  for (const c of doc.circuits ?? []) if (c.placed) for (const p of c.parts) if (p.body && doc.nodes[p.body]?.component) out.set(p.body, { circuit: c.id, ref: p.ref });
  return out;
}

/** Whether a design moves without the parts that would move it. */
export const pretends = (doc: Doc) => !!doc.physics?.pretend;

/** A motor's shaft, and what it gives there with what it is made to run on. */
interface Shaft { id: string; name: string; at: Vector3; dir: Vector3; kind: Driver['spec']['kind']; torque: number; rpm: number; watts?: number; droop?: number; reach: number }

function shafts(doc: Doc): Shaft[] {
  const out: Shaft[] = [];
  for (const id of doc.order) {
    if (!doc.nodes[id]?.visible) continue;
    const c = componentOf(doc, id), info = c && componentInfo(doc, id), name = doc.nodes[id].name;
    if (!c || !info) continue;
    const power = info.def.power?.(info.options), b = c.behaviour;
    if (power) {
      const x = info.def.along === 'x', fit = info.def.fit?.(info.options);
      out.push({ id, name, kind: 'engine', at: new Vector3().setFromMatrixPosition(c.frame), dir: new Vector3(x ? 1 : 0, 0, x ? 0 : 1).transformDirection(c.frame), torque: power.torque, rpm: power.rpm, watts: power.watts, droop: power.droop, reach: (fit?.to ?? 60) + 60 });
    } else if (b && (b.kind === 'dc' || b.kind === 'stepper' || b.kind === 'servo')) {
      const at = new Vector3(...b.axis.at).applyMatrix4(c.frame), dir = new Vector3(...b.axis.dir).transformDirection(c.frame);
      const torque = b.kind === 'stepper' ? b.holdingTorque : b.stallTorque ?? (b.volts * b.stallAmps * 9.55) / b.rpm;
      out.push({ id, name, kind: b.kind, at, dir, torque, rpm: b.kind === 'stepper' ? 300 : b.rpm, reach: 90 });
    }
  }
  return out;
}

/** Whether a design has something a person or a radio steers with. */
function steersWith(doc: Doc): 'servo' | 'hand' | null {
  let hand = false;
  for (const n of Object.values(doc.nodes)) {
    if (!n.visible) continue;
    if (n.component && /servo/.test(n.component.id)) return 'servo';
    if (n.component?.id === 'steering-wheel' || /\b(steering ?wheel|handle ?bars?|tiller|yoke)\b/i.test(n.name)) hand = true;
  }
  return hand ? 'hand' : null;
}

const list = (names: string[]) => { const u = [...new Set(names)]; return u.length < 2 ? u[0] ?? '' : `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`; };

/** The motion of a design by what is really in it. `known`: what an earlier call read from the same geometry and joints. */
export function whatWorks(doc: Doc, engine: GeometryEngine, known?: Mechanism | null): Working {
  if (pretends(doc)) {
    const mech = known ?? analyzeMechanism(doc, engine), run = forwards(doc, mech, { drives: {}, loads: {}, ...doc.run }, doc.run);
    return { doc: { ...doc, run }, mech, state: solveMechanism(mech, run), lacks: [], held: new Map() };
  }
  const { doc: bare, dropped, still, drives, moved, flat } = strip(doc);
  const read = known ?? analyzeMechanism(bare, engine);
  const { run, lacks, share } = powers(bare, read, drives);
  // a motor on a weaker battery than it is made for turns slower and pulls less
  const mech: Mechanism = share.size ? { ...read, drivers: read.drivers.map((d) => { const k = share.get(d.id); return k && d.spec.kind === 'engine' ? { ...d, spec: { ...d.spec, ...weaker(d.spec, k) } } : d; }) } : read;
  const held = new Map<string, string>();
  const joints = bare.joints?.map((j): Joint => {
    const motor = moved.get(j.id);
    if (!motor) return j;
    if (!j.drive) { held.set(motor, j.name); return j; }
    if (run.drives[motor]?.power === 'off') { const { drive: _, ...rest } = j; return rest; }
    const k = share.get(motor);
    if (j.drive.motor) return k ? { ...j, drive: { ...j.drive, speed: j.drive.speed * k.volts, motor: { ...j.drive.motor, ...weaker({ rpm: 1, torque: j.drive.motor.torque, watts: j.drive.motor.power }, k, true) } } } : j;
    held.set(motor, j.name);
    return j;
  });
  for (const id of held.keys()) run.drives[id] = { ...run.drives[id], power: 'off' };
  const wired = forwards(bare, mech, run, doc.run), real: Doc = { ...bare, run: wired, ...(joints ? { joints } : {}) };
  const state = solveMechanism(mech, wired);

  // ---- joints that were to turn by themselves: fine if a motor is linked to them
  const turns: Joint[] = [], slides: Joint[] = [];
  for (const j of dropped) {
    const i = mech.joints.pieces.findIndex((p) => p.joint === j.id), step = i >= 0 ? mech.joints.steps[mech.joints.pieces[i].step] : undefined;
    if (state.joints[i]?.by === 'carried' || state.joints[i]?.by === 'drive' || step?.trains.some((t) => mech.trains[t.train]?.drivers.length)) continue;
    (j.kind === 'slide' ? slides : turns).push(j);
  }
  const has = (js: Joint[]) => (new Set(js.map((j) => j.name)).size > 1 ? 'have' : 'has');
  if (turns.length) lacks.unshift({ kind: 'motor', bodies: turns.flatMap((j) => j.parts), text: `${list(turns.map((j) => j.name))} ${has(turns)} nothing to turn ${has(turns) === 'have' ? 'them' : 'it'}. Put a motor or an engine on the shaft, or link it to one with gears, a chain or a belt.` });
  if (slides.length) lacks.unshift({ kind: 'motor', bodies: slides.flatMap((j) => j.parts), text: `${list(slides.map((j) => j.name))} ${has(slides)} nothing to push ${has(slides) === 'have' ? 'them' : 'it'}. Drive it with a motor, through a rack and gear or a lead screw.` });
  if (flat.length) lacks.push({ kind: 'battery', bodies: flat, text: `${list(flat.map((id) => doc.nodes[id].name))} ${new Set(flat).size > 1 ? 'have' : 'has'} no battery. Add one.` });
  if (still.length) lacks.push({ kind: 'steering', bodies: still.flatMap((j) => j.parts), text: `Nothing steers ${list(still.map((j) => j.name))}. Add a servo, or a steering wheel if someone sits in it.` });
  const belts = bare.order.filter((id) => bare.nodes[id]?.visible && isConveyor(bare, id) && !mech.belts.some((b) => b.id === id && b.train >= 0 && mech.trains[b.train].drivers.length));
  if (belts.length) lacks.push({ kind: 'motor', bodies: belts, text: `${list(belts.map((id) => bare.nodes[id].name))} ${belts.length > 1 ? 'have' : 'has'} no motor. Put a motor's shaft on the end of one of the rollers.` });
  return { doc: real, mech, state, lacks, held };
}

/**
 * A motor or engine the catalogue does not have, drawn as a body of its own
 * with the pull of a real one given: the joint its shaft turns in says so.
 */
function drawnMotor(doc: Doc, j: Joint): { id: string; petrol: boolean } | null {
  if (!j.drive?.motor) return null;
  for (const id of [j.on, ...j.parts]) {
    const n = id ? doc.nodes[id] : undefined;
    if (!n?.visible || n.component) continue;
    if (/\b(engine|turbine)\b/i.test(n.name) && !/\b(mount|plate|cover|bracket|bay|hood)\b/i.test(n.name)) return { id: n.id, petrol: !/\belectric\b/i.test(n.name) };
    if (/motor\b/i.test(n.name) && !/\b(mount|plate|cover|bracket|bay)\b/i.test(n.name)) return { id: n.id, petrol: false };
  }
  return null;
}

/** Whether there is anything in a design that an electric motor could run from. */
const hasBattery = (doc: Doc) => Object.values(doc.nodes).some((n) => n.visible && (n.component ? componentOf(doc, n.id)?.behaviour?.kind === 'battery' : /\b(batter(y|ies)|power ?pack|fuel cell)\b/i.test(n.name)));

/** Takes out of a design's joints the drives and the steering that nothing in it could give. */
export function strip(doc: Doc): { doc: Doc; dropped: Joint[]; still: Joint[]; drives: Record<string, DriveSetting>; moved: Map<string, string>; /** Drawn motors with no battery. */ flat: string[] } {
  const dropped: Joint[] = [], still: Joint[] = [], drives: Record<string, DriveSetting> = {}, moved = new Map<string, string>(), flat: string[] = [];
  if (pretends(doc) || !doc.joints?.some((j) => j.drive || j.steer)) return { doc, dropped, still, drives, moved, flat };
  const all = shafts(doc), hand = steersWith(doc), wired = wiredMotors(doc);
  const joints = doc.joints.map((j): Joint => {
    let out = j;
    if (j.steer && !hand) {
      still.push(j);
      const upright = Math.abs(worldLine(doc, j).dir.z) > 0.7;
      const { steer: _, ...rest } = j;
      out = upright ? { ...rest, kind: 'fixed' } : rest;
    }
    const line = worldLine(doc, j);
    const onLine = j.kind === 'turn' ? all.filter((s) => Math.abs(s.dir.dot(line.dir)) > 0.98 && !j.parts.includes(s.id) && offLine(line.at, s) < 3 && Math.abs(line.at.clone().sub(s.at).dot(s.dir)) < s.reach)
      .sort((a, b) => a.at.distanceTo(line.at) - b.at.distanceTo(line.at)) : [];
    // a servo on what it steers turns it as the wheel is turned, not to and fro by itself
    const servo = out.steer ? onLine.find((s) => s.kind === 'servo') : undefined;
    // what a circuit works turns its joint as its code says
    if (onLine[0] && wired.has(onLine[0].id)) { const { drive: d, steer: _, ...rest } = out, way = j.way ?? (d?.rolls ? (Math.sign(d.speed) as 1 | -1) : undefined); return { ...rest, ...(way ? { way } : {}) }; }
    if (servo) moved.set(j.id, servo.id);
    const d = out.drive;
    if (!d) return out;
    const way = j.way ?? (d.rolls ? (Math.sign(d.speed) as 1 | -1) : undefined);
    const { drive: _, ...rest } = out, bare: Joint = { ...rest, ...(way ? { way } : {}) };
    const on = onLine[0];
    if (!on) {
      const made = drawnMotor(doc, j);
      if (made && (made.petrol || hasBattery(doc))) return out;
      if (made) flat.push(made.id); else dropped.push(j);
      return bare;
    }
    const own = { torque: on.torque, ...(on.watts ? { power: on.watts } : {}), ...(on.droop ? { droop: on.droop } : {}) };
    if (d.mode === 'run') {
      // it turns as fast and pulls as hard as the motor there does
      if (on.kind === 'engine') { moved.set(j.id, on.id); return { ...bare, drive: { ...d, speed: Math.sign(d.speed) * on.rpm, motor: own } }; }
      dropped.push(j);
      if (on.kind === 'dc' && doc.run?.drives[on.id]?.reverse === undefined && !d.rolls && Math.sign(d.speed) * Math.sign(on.dir.dot(line.dir)) < 0) drives[on.id] = { reverse: true };
      return bare;
    }
    // to a place, or by its keys: the motor there does it, no faster or harder than it can
    moved.set(j.id, on.id);
    const drive: JointDrive = { ...d, speed: Math.sign(d.speed) * Math.min(Math.abs(d.speed), on.rpm), force: Math.min(d.force ?? Infinity, on.torque) };
    return { ...bare, drive };
  });
  return { doc: { ...doc, joints }, dropped, still, drives, moved, flat };
}

/** The run settings with each motor wired so the wheels it turns roll forward: one on each side, back to back, turn opposite ways. */
function forwards(doc: Doc, mech: Mechanism, run: RunSettings, set: RunSettings | undefined): RunSettings {
  const ways = new Map((doc.joints ?? []).flatMap((j) => { const w = j.way ?? (j.drive?.rolls ? Math.sign(j.drive.speed) : 0); return w && !j.drive ? [[j.id, w] as const] : []; }));
  if (!ways.size || !mech.drivers.length) return run;
  const { joints } = solveMechanism(mech, run), drives = { ...run.drives }, done = new Set<string>();
  mech.joints.pieces.forEach((p, i) => {
    const way = ways.get(p.joint);
    if (!way || joints[i]?.by !== 'motor' || joints[i].speed * way >= 0) return;
    for (const t of mech.joints.steps[p.step].trains) for (const id of mech.trains[t.train]?.drivers ?? []) {
      if (done.has(id) || set?.drives[id]?.reverse !== undefined) continue;
      done.add(id);
      drives[id] = { ...drives[id], reverse: !drives[id]?.reverse };
    }
  });
  return done.size ? { ...run, drives } : run;
}

function worldLine(doc: Doc, j: Joint): { at: Vector3; dir: Vector3 } {
  const f = worldMatrix(doc, j.parts[0]);
  return { at: new Vector3(...j.at).applyMatrix4(f), dir: new Vector3(...j.axis).transformDirection(f) };
}

function offLine(p: Vector3, s: Shaft): number {
  const v = p.clone().sub(s.at);
  return v.addScaledVector(s.dir, -v.dot(s.dir)).length();
}

/** How a battery compares with what a motor is made for: its volts, and the most power it can give it (W). */
interface Share { volts: number; watts: number }

/** What a motor of its own controller gives on such a battery. */
function weaker(m: { rpm: number; torque: number; watts?: number }, k: Share, joint = false): Record<string, number> {
  const watts = Math.min(m.watts !== undefined ? m.watts * k.volts ** 2 : Infinity, k.watts), torque = m.torque * Math.min(1, k.volts);
  return { ...(joint ? {} : { rpm: m.rpm * k.volts }), torque, ...(Number.isFinite(watts) ? { [joint ? 'power' : 'watts']: watts } : {}) };
}

/** Which battery runs each motor, where nobody said, and the motors that have none. */
function powers(doc: Doc, mech: Mechanism, more: Record<string, DriveSetting>): { run: RunSettings; lacks: Lack[]; share: Map<string, Share> } {
  const run: RunSettings = { ...(doc.run ?? {}), drives: { ...(doc.run?.drives ?? {}) }, loads: doc.run?.loads ?? {} };
  const flat: Driver[] = [], share = new Map<string, Share>(), wired = wiredMotors(doc);
  const needs = (d: Driver) => d.spec.volts ?? 0, electric = (d: Driver) => !(d.spec.kind === 'engine' && d.spec.petrol);
  for (const d of mech.drivers) {
    const s = { ...(run.drives[d.id] ?? {}), ...(more[d.id] ?? {}) };
    if (wired.has(d.id)) s.power = 'off';
    else if (s.power === undefined && electric(d)) {
      // a pack of about the volts it is made for, if there is one
      const far = (v: number) => Math.abs(Math.log(v / (needs(d) || v)));
      const pack = [...mech.packs].sort((a, b) => far(a.volts) - far(b.volts))[0];
      // a servo runs on the 5 V its controller makes from whatever pack there is
      s.power = !pack ? 'off' : d.spec.kind === 'servo' && pack.volts > 6 ? 'supply' : pack.batteries[0];
      if (!pack) flat.push(d);
    }
    run.drives[d.id] = s;
  }
  for (const d of mech.drivers) {
    if (d.spec.kind !== 'engine' || d.spec.petrol || !needs(d)) continue;
    const packOf = (x: Driver) => mech.packs.find((p) => p.batteries.includes(run.drives[x.id].power ?? '')), pack = packOf(d);
    if (!pack) continue;
    const on = mech.drivers.filter((x) => electric(x) && packOf(x) === pack).length;
    // it sags under load, and a full pack is a little over what is written on it
    share.set(d.id, { volts: Math.min(1.15, pack.volts / needs(d)), watts: (1.3 * pack.maxAmps * pack.volts) / on });
  }
  const lacks: Lack[] = [];
  if (flat.length) {
    const need = [...new Set(flat.map(needs).filter((v) => v))].sort((a, b) => a - b), many = flat.length > 1;
    lacks.push({ kind: 'battery', bodies: flat.map((d) => d.id), text: `${list(flat.map((d) => d.name))} ${many ? 'have' : 'has'} no battery. Add one${need.length ? ` of about ${need.join(' or ')} V` : ''}, or choose Bench supply for ${many ? 'them' : 'it'} in Run.` });
  }
  return { run, lacks, share };
}
