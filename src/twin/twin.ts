/**
 * The digital twin: a board's firmware driving the design. Each slice of
 * simulated time it reads the sensors from where the parts are now (a ray
 * cast for the ultrasonic sensor, a distance check at a limit switch's lever),
 * runs the firmware for the slice, turns what the pins did into motor speeds,
 * servo angles and stepper rates, solves the mechanism and moves it on.
 */
import { Matrix4, Vector3 } from 'three';
import type { GeometryEngine } from '../core/kernel';
import { componentOf, type IoSpec, type StepperSpec } from '../core/components';
import { worldMatrix } from '../core/doc';
import { TriangleBVH } from '../core/bvh';
import { solveMechanism, type Mechanism, type RunState } from '../core/mechanism';
import { Motion } from '../core/motion';
import type { BoardSetting, Doc, DriveSetting, RunSettings, Vec3 } from '../core/types';
import type { Board } from './board';
import { pinName, type Firmware, type LoadResult, type PinReport, type SliceInput, type SliceOutput } from './protocol';
import { ROLES, deviceKind, ioOf, type DeviceKind } from './wiring';

/** Simulated time per slice, ms: how quickly the firmware sees the world change. */
export const SLICE_MS = 10;
/** Serial output kept, characters. */
const SERIAL_KEEP = 20000;

export interface TwinDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  pins: Record<string, number>;
  io: IoSpec | null;
  /** Full steps per output turn, for a stepper. */
  steps: number;
}

/** What a device is doing now, for the panel, the 3D view and the assistant. */
export interface DeviceReading {
  /** LED brightness, a motor's duty, 0 to 1. */
  level?: number;
  /** Motors and steppers: rpm at the output, signed. */
  rpm?: number;
  /** Servos: the angle they were told, degrees. */
  angle?: number;
  /** Switches and buttons: closed. */
  closed?: boolean;
  /** Ultrasonic sensors: the distance they measure, mm (null: nothing in range). */
  mm?: number | null;
  /** Potentiometers: the wiper voltage. */
  volts?: number;
}

interface Obstacle {
  id: string;
  bvh: TriangleBVH;
  base: Matrix4;
  group: number | null;
}

export class Twin {
  readonly motion: Motion;
  readonly devices: TwinDevice[] = [];
  state: RunState;
  /** Simulated time, ms. */
  now = 0;
  serial = '';
  warnings: string[] = [];
  error: { message: string; line?: number } | null = null;
  stopped = false;
  /** Buttons held down in the panel. */
  readonly pressed = new Set<string>();
  /** Knob positions, 0 to 1, by potentiometer id. */
  readonly knobs = new Map<string, number>();
  readonly readings = new Map<string, DeviceReading>();
  /** The last pin reports, for the pin table. */
  pins: Record<number, PinReport> = {};
  /** Called after slices that changed something worth showing. */
  onChange: (() => void) | null = null;

  private serialIn = '';
  private budget = 0;
  private looping = false;
  private obstacles: Obstacle[] | null = null;
  private solvedKey = '';
  private stepRates = new Map<string, number[]>();
  private servoAngles = new Map<string, number>();
  private readonly base: RunSettings;

  constructor(
    private readonly doc: Doc,
    private readonly engine: GeometryEngine,
    readonly mech: Mechanism,
    readonly boardId: string,
    private readonly board: Board,
    motion?: Motion,
  ) {
    this.base = structuredClone(doc.run ?? { drives: {}, loads: {} });
    const setting: BoardSetting = doc.run?.boards?.[boardId] ?? { links: {} };
    for (const [id, pins] of Object.entries(setting.links)) {
      const kind = deviceKind(doc, id);
      if (!kind || !doc.nodes[id] || !Object.keys(pins).length) continue;
      const b = componentOf(doc, id)?.behaviour;
      const steps = b?.kind === 'stepper' ? (b as StepperSpec).stepsPerRev ?? 200 : 200;
      this.devices.push({ id, name: doc.nodes[id].name, kind, pins, io: ioOf(doc, id), steps });
      if (kind === 'pot') this.knobs.set(id, 0.5);
    }
    this.motion = motion ?? new Motion(mech);
    this.state = solveMechanism(mech, this.base);
    this.motion.setState(this.state);
  }

  /** Loads the firmware onto the board. */
  async start(fw: Firmware): Promise<LoadResult> {
    const r = await this.board.load(fw);
    if (!r.ok) {
      this.stopped = true;
      this.error = r.errors[0] ?? { message: 'The firmware did not load.' };
    }
    for (const w of r.warnings) this.warnings.push(w.line ? `Line ${w.line}: ${w.message}` : w.message);
    this.solve(true);
    return r;
  }

  stop() {
    this.stopped = true;
    this.board.dispose();
  }

  /** Text typed into the serial monitor. */
  send(text: string) {
    this.serialIn += text;
  }

  /** Adds simulated time to run, from the 3D view's clock (s). Runs behind if the board cannot keep up. */
  feed(seconds: number) {
    if (this.stopped) return;
    this.budget = Math.min(this.budget + seconds * 1000, 250);
    if (!this.looping) void this.loop();
  }

  private async loop() {
    this.looping = true;
    try {
      while (!this.stopped && this.budget >= SLICE_MS) {
        this.budget -= SLICE_MS;
        await this.step(SLICE_MS);
        this.onChange?.();
      }
    } finally {
      this.looping = false;
    }
  }

  /** Runs for a stretch of simulated time, slice by slice (headless). */
  async run(ms: number, each?: (twin: Twin) => void) {
    const end = this.now + ms;
    while (!this.stopped && this.now < end - 1e-9) {
      await this.step(Math.min(SLICE_MS, end - this.now));
      each?.(this);
    }
  }

  /** One slice: sense, run the firmware, drive, move. */
  async step(ms: number): Promise<SliceOutput> {
    const input: SliceInput = { until: this.now + ms, ...this.sense() };
    if (this.serialIn) {
      input.serial = this.serialIn;
      this.serialIn = '';
    }
    const out = await this.board.slice(input);
    const dt = Math.max(0, out.now - this.now) / 1000;
    this.now = out.now;
    this.pins = out.pins;
    if (out.serial) {
      this.serial += out.serial;
      if (this.serial.length > SERIAL_KEEP) this.serial = this.serial.slice(-SERIAL_KEEP);
    }
    for (const w of out.warnings) if (!this.warnings.includes(w)) this.warnings.push(w);
    if (out.error) this.error = out.error;
    if (out.stopped) this.stopped = true;
    this.drive(out.pins, dt);
    this.solve(false);
    this.motion.tick(dt);
    return out;
  }

  // ---------------------------------------------------------------- outputs

  private avg(pins: Record<number, PinReport>, pin: number | undefined): number {
    if (pin === undefined) return 0;
    const p = pins[pin];
    return p && p.mode === 'output' ? p.avg : 0;
  }

  /** What the pins did, as drive settings on top of the design's own. */
  private overrides = new Map<string, Partial<DriveSetting>>();

  private drive(pins: Record<number, PinReport>, dt: number) {
    for (const d of this.devices) {
      const P = d.pins;
      const r: DeviceReading = this.readings.get(d.id) ?? {};
      switch (d.kind) {
        case 'dc': {
          const e = P.en !== undefined ? this.avg(pins, P.en) : 1;
          const dir = P.in1 !== undefined || P.in2 !== undefined ? this.avg(pins, P.in1) - this.avg(pins, P.in2) : 1;
          const net = e * dir;
          r.level = Math.abs(net);
          this.overrides.set(d.id, { duty: Math.abs(net), reverse: (net < 0) !== !!this.base.drives[d.id]?.reverse });
          break;
        }
        case 'fan': {
          r.level = this.avg(pins, P.pwm);
          this.overrides.set(d.id, { duty: r.level });
          break;
        }
        case 'servo': {
          const a = P.signal !== undefined ? pins[P.signal]?.servo : undefined;
          if (a !== undefined) this.servoAngles.set(d.id, a);
          const angle = this.servoAngles.get(d.id);
          if (angle !== undefined) {
            r.angle = angle;
            this.overrides.set(d.id, { angle: Math.round(angle * 2) / 2, sweep: false });
          }
          break;
        }
        case 'stepper': {
          const rises = P.step !== undefined ? pins[P.step]?.rises ?? 0 : 0;
          // average the step rate over the last 50 ms, so the speed does not flicker between slices
          const hist = this.stepRates.get(d.id) ?? [];
          hist.push(rises, dt);
          while (hist.length > 10) hist.splice(0, 2);
          this.stepRates.set(d.id, hist);
          let steps = 0, time = 0;
          for (let k = 0; k < hist.length; k += 2) { steps += hist[k]; time += hist[k + 1]; }
          const dirHigh = P.dir === undefined || (pins[P.dir]?.level ?? 0) === 1;
          const rpm = time > 0 ? (steps / time / d.steps) * 60 * (dirHigh ? 1 : -1) : 0;
          r.rpm = rpm;
          this.overrides.set(d.id, { rpm: Math.round(rpm * 10) / 10 });
          break;
        }
        case 'led':
          r.level = this.avg(pins, P.pin);
          break;
        default:
          break;
      }
      this.readings.set(d.id, r);
    }
  }

  private solve(force: boolean) {
    const key = JSON.stringify([...this.overrides].map(([id, o]) => [id, o.duty !== undefined ? Math.round(o.duty * 50) / 50 : null, o.reverse, o.angle, o.rpm]));
    if (!force && key === this.solvedKey) return;
    this.solvedKey = key;
    const drives: Record<string, DriveSetting> = { ...this.base.drives };
    for (const [id, o] of this.overrides) {
      const q = { ...o };
      if (q.duty !== undefined) q.duty = Math.round(q.duty * 50) / 50;
      drives[id] = { ...drives[id], ...q };
    }
    this.state = solveMechanism(this.mech, { ...this.base, drives });
    this.motion.setState(this.state);
    for (const d of this.devices) {
      if (d.kind !== 'dc' && d.kind !== 'fan') continue;
      const s = this.state.drivers.get(d.id);
      const r = this.readings.get(d.id) ?? {};
      if (s) r.rpm = s.rpm;
      this.readings.set(d.id, r);
    }
  }

  // ---------------------------------------------------------------- inputs

  /** Where a top-level body is now: its design position, turned with its group. */
  private posed(base: Matrix4, group: number | null, out = new Matrix4()): Matrix4 {
    if (group === null) return out.copy(base);
    return this.motion.rotation(group, out).multiply(base);
  }

  private obstaclesNow(): Obstacle[] {
    if (this.obstacles) return this.obstacles;
    const doc = this.doc;
    const list: Obstacle[] = [];
    for (const id of doc.order) {
      const n = doc.nodes[id];
      if (!n.visible || n.route || n.clip || (n.kind === 'part' && n.shape === 'hole')) continue;
      const solid = this.engine.localSolid(doc, id);
      if (!solid) continue;
      try {
        list.push({ id, bvh: TriangleBVH.fromSolid(solid), base: worldMatrix(doc, id), group: this.motion.groupOf(id) });
      } catch {
        // a body that cannot be meshed is not seen by sensors
      }
    }
    this.obstacles = list;
    return list;
  }

  /** A point and direction in a device's own frame, in world space as the device is posed now. */
  private devicePoint(id: string, at: Vec3, dir?: Vec3): { p: Vector3; d: Vector3 | null } {
    const c = componentOf(this.doc, id);
    const frame = c ? c.frame : worldMatrix(this.doc, id);
    const group = this.motion.groupOf(id);
    const m = group === null ? frame : this.motion.rotation(group, new Matrix4()).multiply(frame);
    const p = new Vector3(...at).applyMatrix4(m);
    const d = dir ? new Vector3(...dir).transformDirection(m) : null;
    return { p, d };
  }

  /** Distance to the nearest surface along a ray, mm, among bodies other than `self`. */
  private castRay(self: string, o: Vector3, d: Vector3, max: number): number | null {
    let best: number | null = null;
    const inv = new Matrix4(), pose = new Matrix4();
    const lo = new Vector3(), ld = new Vector3(), far = new Vector3();
    for (const ob of this.obstaclesNow()) {
      if (ob.id === self) continue;
      inv.copy(this.posed(ob.base, ob.group, pose)).invert();
      lo.copy(o).applyMatrix4(inv);
      far.copy(o).addScaledVector(d, 1).applyMatrix4(inv);
      ld.copy(far).sub(lo);
      const scale = ld.length();
      if (scale < 1e-9) continue;
      ld.divideScalar(scale);
      const hit = ob.bvh.raycast([lo.x, lo.y, lo.z], [ld.x, ld.y, ld.z], 1e-6, (best ?? max) * scale);
      if (hit) best = hit.t / scale;
    }
    return best;
  }

  /** Whether a point is within `reach` of any body other than `self`. */
  private touching(self: string, p: Vector3, reach: number): boolean {
    const inv = new Matrix4(), pose = new Matrix4(), lp = new Vector3();
    for (const ob of this.obstaclesNow()) {
      if (ob.id === self) continue;
      inv.copy(this.posed(ob.base, ob.group, pose)).invert();
      lp.copy(p).applyMatrix4(inv);
      const q: Vec3 = [lp.x, lp.y, lp.z];
      if (ob.bvh.nearest(q, reach + 0.01) <= reach || ob.bvh.inside(q)) return true;
    }
    return false;
  }

  /** What the world does to the board's pins now. */
  sense(): Omit<SliceInput, 'until'> {
    const drive: Record<number, 0 | 1> = {};
    const volts: Record<number, number> = {};
    const echo: SliceInput['echo'] = {};
    for (const d of this.devices) {
      const r: DeviceReading = this.readings.get(d.id) ?? {};
      const io = d.io;
      if (d.kind === 'button') {
        r.closed = this.pressed.has(d.id);
        if (r.closed && d.pins.pin !== undefined) drive[d.pins.pin] = 0;
      } else if (d.kind === 'switch' && io?.kind === 'switch') {
        r.closed = this.touching(d.id, this.devicePoint(d.id, io.tip).p, io.travel);
        if (r.closed && d.pins.pin !== undefined) drive[d.pins.pin] = 0;
      } else if (d.kind === 'pot') {
        r.volts = 5 * (this.knobs.get(d.id) ?? 0.5);
        if (d.pins.wiper !== undefined) volts[d.pins.wiper] = r.volts;
      } else if (d.kind === 'ultrasonic' && io?.kind === 'ultrasonic') {
        r.mm = this.measure(d.id, io);
        if (d.pins.echo !== undefined && d.pins.trig !== undefined) echo[d.pins.echo] = { trig: d.pins.trig, mm: r.mm };
      }
      this.readings.set(d.id, r);
    }
    return { drive, volts, echo };
  }

  /** The nearest surface in the sensor's cone: a ray down the middle and a ring of six at half the beam angle. */
  private measure(id: string, io: Extract<IoSpec, { kind: 'ultrasonic' }>): number | null {
    const { p, d } = this.devicePoint(id, io.at, io.dir);
    if (!d) return null;
    const half = (io.beam / 2) * Math.PI / 180;
    const side = Math.abs(d.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    const u = side.clone().cross(d).normalize(), v = d.clone().cross(u).normalize();
    let best = this.castRay(id, p, d, io.max);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      const ray = d.clone().multiplyScalar(Math.cos(half))
        .addScaledVector(u, Math.sin(half) * Math.cos(a)).addScaledVector(v, Math.sin(half) * Math.sin(a)).normalize();
      const t = this.castRay(id, p, ray, best ?? io.max);
      if (t !== null && (best === null || t < best)) best = t;
    }
    if (best === null || best > io.max) return null;
    return Math.max(io.min, best);
  }

  /** Where a servo's output is now, degrees. */
  servoAt(id: string): number | null {
    const drv = this.mech.drivers.find((x) => x.id === id);
    if (!drv) return null;
    return this.motion.servo.get(this.mech.groups[drv.group].train)?.angle ?? null;
  }

  /** One line per device for the assistant and the tests. */
  describe(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const d of this.devices) {
      const r = this.readings.get(d.id) ?? {};
      const pins = Object.entries(d.pins).map(([role, p]) => `${role} ${pinName(p)}`).join(', ');
      let what = '';
      switch (d.kind) {
        case 'dc': case 'fan': what = `${Math.round((r.level ?? 0) * 100)}% power, ${Math.round(r.rpm ?? 0)} rpm`; break;
        case 'stepper': what = `${Math.round(r.rpm ?? 0)} rpm`; break;
        case 'servo': {
          const at = this.servoAt(d.id);
          what = `${r.angle === undefined ? 'no signal yet' : `told ${Math.round(r.angle)}°`}${at === null ? '' : `, at ${Math.round(at)}°`}`;
          break;
        }
        case 'led': what = `${Math.round((r.level ?? 0) * 100)}% bright`; break;
        case 'button': case 'switch': what = r.closed ? 'closed' : 'open'; break;
        case 'pot': what = `${(r.volts ?? 0).toFixed(2)} V`; break;
        case 'ultrasonic': what = r.mm === null || r.mm === undefined ? 'nothing in range' : `${Math.round(r.mm)} mm`; break;
      }
      out[d.name] = `${what} (${pins})`;
    }
    return out;
  }
}

export { ROLES };
