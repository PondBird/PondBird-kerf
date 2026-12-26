/**
 * The circuits of a design while it is simulated: the physics tells the motors how fast they turn and the
 * sensors what is in front of them, the circuits run their code on that, and the motors pull with the
 * current they are given. Ten milliseconds of one, then ten of the other.
 */
import { Matrix4, Vector3 } from 'three';
import type { Doc } from '../core/types';
import { topLevelOf } from '../core/doc';
import type { PhysicsModel } from '../physics/model';
import type { PhysicsWorld } from '../physics/world';
import type { Board } from '../twin/board';
import { elecPieces } from './electronics';
import { sizeOf, partDef } from './parts';
import { elecNode, isPlaced, partFrame } from './placed';
import { CircuitSim, type SimProblem } from './sim';
import type { Circuit } from './types';

/** Milliseconds the circuits and the physics each go on by themselves. */
export const RIG_SLICE = 10;

type Sense = (ctl: Record<string, number>, ms: number) => void;
/** Which of a sensor's controls the world sets, by what it does. */
export const SENSED: Record<string, string[]> = { ultrasonic: ['cm'], tof: ['cm'], obstacle: ['cm'], imu: ['pitch', 'roll', 'spin'], limit: ['pressed'] };

export class CircuitRig {
  readonly sim: CircuitSim;
  readonly controls: Record<string, Record<string, number>>;
  private senses: { key: string; sense: Sense }[] = [];
  private motors: { index: number; key: string; kind: string; shaft: number }[] = [];
  /** The stick the arrow keys move: 'circuit/part'. */
  readonly stick: string | null = null;
  private pushed: [number, number] = [0, 0];
  disposed = false;
  loaded = false;
  /** Called after each slice, to see what the circuits did in it. */
  after: (() => void) | null = null;

  constructor(readonly doc: Doc, private model: PhysicsModel, private world: PhysicsWorld, o: { makeBoard: () => Board; controls?: Record<string, Record<string, number>>; onSerial?: (key: string, text: string) => void }) {
    this.controls = o.controls ?? {};
    const list = doc.circuits ?? [], roams = new Set(list.filter((c) => this.roams(c)).map((c) => c.id));
    this.sim = new CircuitSim(list, { makeBoard: o.makeBoard, controls: this.controls, untethered: (c) => roams.has(c.id) });
    this.sim.onSerial = o.onSerial ?? null;
    model.motors.forEach((m, index) => {
      if (!m.wired) return;
      const key = `${m.wired.circuit}/${m.wired.ref}`;
      this.motors.push({ index, key, kind: m.kind, shaft: 0 });
      if (m.kind === 'dc') this.sim.world.set(key, { speed: 0, amps: 0, tied: 0 });
    });
    for (const c of list) for (const p of c.parts) {
      const sim = partDef(p.type).sim, key = `${c.id}/${p.ref}`;
      if (sim === 'joystick') this.stick ??= key;
      const s = isPlaced(doc, c) ? this.senseOf(c, p.ref, sim) : null;
      if (s) this.senses.push({ key, sense: s });
    }
  }

  /** Whether a circuit is on something that drives about, so that no cable goes to it. */
  private roams(c: Circuit): boolean {
    if (!isPlaced(this.doc, c)) return false;
    const m = this.model, on = new Set(c.parts.flatMap((p) => { const i = this.bodyOf(p.body); return i < 0 ? [] : [i]; }));
    const wheels = [...m.joints.filter((j) => j.way).map((j) => j.a), ...m.motors.filter((x) => x.way).map((x) => x.rotor)];
    return m.machines.some((g) => g.some((i) => on.has(i)) && g.some((i) => wheels.includes(i)));
  }
  private bodyOf(id: string | undefined): number {
    if (!id || !this.doc.nodes[id]) return -1;
    const top = topLevelOf(this.doc, id);
    return this.model.bodies.findIndex((b) => b.bodies.includes(top) || b.bodies.includes(id));
  }

  /** How a sensor sees the world the physics has, if it can. */
  private senseOf(c: Circuit, ref: string, sim: string): Sense | null {
    if (!(sim in SENSED)) return null;
    const at = partFrame(this.doc, c, ref), body = at ? this.bodyOf(at.body) : -1, p = c.parts.find((q) => q.ref === ref)!;
    if (!at || body < 0 || this.model.bodies[body].soft) return null;
    // how high the part's own things are, for where it looks from
    const e = elecNode(this.doc, at.body), solids = e ? elecPieces({ ...e.params, board: undefined }).find((q) => q.part.ref === ref)?.solids ?? [] : [], [, d] = sizeOf(p);
    const eyes = solids.filter((s) => s.k === 'c' && s.ax === 'y'), eye = eyes.length ? eyes.reduce((v, s) => v + s.at[2], 0) / eyes.length : 10;
    const world = this.world, F = at.frame, point = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(F), way = (x: number, y: number, z: number) => new Vector3(x, y, z).transformDirection(F);
    /** The nearest thing in a cone, cm. */
    const cone = (from: Vector3, dir: Vector3, half: number, far: number, graze: number) => {
      const side = new Vector3(0, 0, 1).transformDirection(F); if (Math.abs(side.dot(dir)) > 0.9) side.copy(way(1, 0, 0));
      const u = side.clone().addScaledVector(dir, -side.dot(dir)).normalize(), v = dir.clone().cross(u), rays: Vector3[] = [dir];
      const t = Math.tan((half * Math.PI) / 180);
      if (half) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.5, 0.5], [-0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]]) rays.push(dir.clone().addScaledVector(u, a * t).addScaledVector(v, b * t).normalize());
      return () => { let best = Infinity; for (const r of rays) { const hit = world.look(body, from, r, far, graze); if (hit !== null && hit < best) best = hit; } return best / 10; };
    };
    if (sim === 'ultrasonic') { const see = cone(point(0, -d / 2 - 1, eye), way(0, -1, 0), 10, 4500, 0.4); return (ctl) => { ctl.cm = Math.min(450, Math.max(2, see())); }; }
    if (sim === 'obstacle') { const see = cone(point(0, d / 2 + 1, eye), way(0, 1, 0), 6, 1000, 0.15); return (ctl) => { ctl.cm = Math.min(100, Math.max(1, see())); }; }
    if (sim === 'tof') { const see = cone(point(0, 0, 8), way(0, 0, 1), 6, 2200, 0.1); return (ctl) => { ctl.cm = Math.min(220, Math.max(3, see())); }; }
    if (sim === 'limit') { const tip = point(6, 0, 13); return (ctl) => { ctl.pressed = world.near(body, tip, 3.5) ? 1 : 0; }; }
    // a motion sensor: gravity in its own axes, what speeds it up, and how fast it turns
    let was: Vector3 | null = null; const shake = new Vector3(), M = new Matrix4(), g = 9810;
    return (ctl, ms) => {
      M.copy(world.moved(body)).multiply(F); const inv = M.clone().transpose(), turn = (x: Vector3) => { const e2 = inv.elements; return new Vector3(e2[0] * x.x + e2[4] * x.y + e2[8] * x.z, e2[1] * x.x + e2[5] * x.y + e2[9] * x.z, e2[2] * x.x + e2[6] * x.y + e2[10] * x.z); };
      const up = turn(new Vector3(0, 0, 1)), { v, w } = world.motion(body), spin = turn(w).multiplyScalar(180 / Math.PI);
      if (was) shake.lerp(turn(v.clone().sub(was)).multiplyScalar(1000 / ms / g), 0.3);
      was = v;
      ctl.pitch = (-Math.asin(Math.max(-1, Math.min(1, up.x))) * 180) / Math.PI; ctl.roll = (Math.atan2(up.y, up.z) * 180) / Math.PI;
      ctl.spin = spin.z; ctl.gx = spin.x; ctl.gy = spin.y; ctl.ax = shake.x; ctl.ay = shake.y; ctl.az = shake.z;
    };
  }

  async load() { await this.sim.load(); this.loaded = true; }

  /** What the circuits do in `ms` of time, with the world as it is now. */
  async slice(ms = RIG_SLICE) {
    if (this.disposed) return;
    const { sim, world } = this;
    for (const s of this.senses) s.sense((this.controls[s.key] ??= {}), ms);
    for (const m of this.motors) { const x = sim.world.get(m.key); if (x) x.speed = world.motorSpeed(m.index); }
    await sim.step(ms);
    if (this.disposed) return;
    this.after?.();
    for (const m of this.motors) {
      const live = sim.live.get(m.key), x = sim.world.get(m.key);
      if (!live) continue;
      if (x) world.feeds.set(m.index, { amps: x.amps, tied: x.tied, at: x.speed ?? 0 });
      else if (m.kind === 'fan') world.feeds.set(m.index, { volts: live.volts ?? 0 });
      else if (m.kind === 'servo') world.feeds.set(m.index, { on: !!live.on, shaft: (((live.angle ?? 90) - 90) * Math.PI) / 180 });
      else { const shaft = live.shaft ?? 0; world.feeds.set(m.index, { on: live.on ?? true, shaft, speed: ((shaft - m.shaft) / ms) * 1000 }); m.shaft = shaft; }
    }
  }

  /** The arrow keys move the stick of a controller: right and left, up and down, -1 to 1. */
  push(x: number, y: number) {
    if (!this.stick) return false;
    // only a change moves it, so a stick held on screen or by the assistant stays where it was put
    if (x !== this.pushed[0]) this.sim.setControl(this.stick, 'x', 100 * x);
    if (y !== this.pushed[1]) this.sim.setControl(this.stick, 'y', 100 * y);
    this.pushed = [x, y];
    return true;
  }

  get problems(): SimProblem[] { return this.sim.problems; }
  dispose() { if (this.disposed) return; this.disposed = true; this.world.feeds.clear(); this.sim.dispose(); }
}

/** Whether there is anything for circuits to do when a design is simulated. */
export const hasCircuits = (doc: Doc) => !!doc.circuits?.some((c) => isPlaced(doc, c));
