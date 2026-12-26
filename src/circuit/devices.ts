/** What each circuit part does with electricity, and what it shows for it. */
import type { Solver } from './solver';
import { diodeModel } from './solver';
import { LIGHT, PACKS } from './parts-basic';
import { DC_MOTORS } from './parts-modules';
import { parseValue, si } from './values';

/** How a part looks and what it is doing, for the views. */
export interface PartLive {
  /** Named pieces that light up: colour and brightness, 0 to 1. */
  glow?: Record<string, { c: string; a: number }>;
  /** Shaft angle in radians, and its speed. */
  shaft?: number;
  /** Where a driver chip has turned it to, radians. */
  turned?: number;
  rpm?: number;
  /** A servo's angle, degrees. */
  angle?: number;
  text?: string;
  /** A 128 x 64 screen, one bit a dot, as rows of hex. */
  bitmap?: string;
  /** Current through it and volts across it. */
  amps?: number;
  volts?: number;
  /** A tone it is sounding, Hz. */
  tone?: number;
  on?: boolean;
  /** Why it no longer works. */
  burnt?: string;
  note?: string;
}

/** Something in the world around a part that you set: a knob, a distance, the light. */
export interface ControlDef { key: string; label: string; min: number; max: number; step: number; default: number; unit?: string; kind?: 'press' | 'toggle' | 'keys' }
const press = (key = 'pressed', label = 'Pressed'): ControlDef => ({ key, label, min: 0, max: 1, step: 1, default: 0, kind: 'press' });
const toggle = (key: string, label: string): ControlDef => ({ key, label, min: 0, max: 1, step: 1, default: 0, kind: 'toggle' });
const slider = (key: string, label: string, min: number, max: number, def: number, unit = '', step = 1): ControlDef => ({ key, label, min, max, step, default: def, unit });
const TEMP = slider('temp', 'Temperature', -20, 80, 22, '°C', 0.5);
export const CONTROLS: Record<string, ControlDef[]> = {
  button: [press()], spdt: [toggle('to', 'Switched to B')], limit: [press()], pot: [slider('turn', 'Turned to', 0, 100, 50, '%')],
  joystick: [slider('x', 'Left and right', -100, 100, 0, '%'), slider('y', 'Down and up', -100, 100, 0, '%'), press('sw', 'Stick pressed')],
  encoder: [slider('turn', 'Turned', -200, 200, 0, 'clicks'), press()], keypad: [{ key: 'key', label: 'Key', min: -1, max: 15, step: 1, default: -1, kind: 'keys' }],
  ultrasonic: [slider('cm', 'Distance', 2, 450, 60, 'cm')], tof: [slider('cm', 'Distance', 3, 220, 60, 'cm')], obstacle: [slider('cm', 'Distance', 1, 100, 60, 'cm')],
  line: [slider('dark', 'Darkness below', 0, 100, 10, '%')], imu: [slider('pitch', 'Pitch', -90, 90, 0, '°'), slider('roll', 'Roll', -180, 180, 0, '°'), slider('spin', 'Turning', -250, 250, 0, '°/s')],
  dht: [TEMP, slider('humidity', 'Humidity', 0, 100, 45, '%')], tmp36: [TEMP], thermistor: [TEMP], ldr: [slider('light', 'Light', 0, 100, 60, '%')], pir: [toggle('moving', 'Someone moving')],
  soil: [slider('wet', 'Moisture', 0, 100, 30, '%')], sound: [slider('loud', 'Loudness', 0, 100, 5, '%')], hall: [toggle('magnet', 'Magnet near')], ir: [{ key: 'key', label: 'Remote key', min: -1, max: 16, step: 1, default: -1, kind: 'keys' }],
  hc05: [], motor: [slider('load', 'Load on the shaft', 0, 100, 0, '%')], servo: [], stepper: [],
};
export const KEYPAD_KEYS = [...'123A456B789C*0#D'];
export const REMOTE_KEYS: [string, number][] = [['0', 0x16], ['1', 0x0c], ['2', 0x18], ['3', 0x5e], ['4', 0x08], ['5', 0x1c], ['6', 0x5a], ['7', 0x42], ['8', 0x52], ['9', 0x4a], ['Up', 0x46], ['Down', 0x15], ['Left', 0x44], ['Right', 0x43], ['OK', 0x40], ['*', 0x19], ['#', 0x0d]];

export interface Ctx {
  ref: string;
  o: Record<string, string>;
  /** The node a pin is on; -1 with nothing on it. */
  n: (pin: string) => number;
  ctl: Record<string, number>;
  live: PartLive;
  warn: (text: string, serious?: boolean) => void;
  /** The tone or servo signal a board puts on a node, seen through small resistors. */
  signal: (node: number) => { servo?: number; tone?: number } | null;
  /** Speed an outside world gives this part's shaft, rad/s, and what it is given back: the current, and the share of the time its coil was joined to something. */
  world?: { speed: number | null; amps: number; tied: number };
}
export interface Device {
  stamp(s: Solver): void;
  /** Settles a chip's outputs after the voltages were found; true when they changed. */
  logic?(s: Solver): boolean;
  /** After each step of time, s.dt. */
  done?(s: Solver): void;
  /** At the end of a slice of `t` seconds. */
  end?(t: number, s: Solver): void;
  /** Keeps things changing: not to be skipped when nothing else happens. */
  moving?(): boolean;
  /** Pairs of nodes its closed contacts join. */
  links?(): [number, number][];
  /** A digital input changed at a moment within the slice. */
  watch?: number[];
  edge?(t: number, node: number, level: 0 | 1, emit: (node: number, level: 0 | 1) => void): void;
}

export const OPEN = 1e-10, CLOSED = 20;
const RECT: Record<string, (v: number) => [number, number]> = { '1N4007': diodeModel(0.95, 1, 0.05), '1N5819 Schottky': diodeModel(0.45, 1, 0.06, 0.028), '1N4148': diodeModel(0.72, 0.01, 0.8) };
const LED_DROP: Record<string, number> = { Red: 1.95, Orange: 2.0, Yellow: 2.1, Green: 2.2, Blue: 3.1, White: 3.1 };
const ledModel = new Map(Object.entries(LED_DROP).map(([c, v]) => [c, diodeModel(v, 0.02, 6)]));
const bodyDiode = diodeModel(0.9, 1, 0.02);

/** A motor's own numbers, from its data sheet ones. */
export function motorModel(m: { volts: number; rpm: number; stallAmps: number; noLoadAmps: number }) {
  const R = m.volts / m.stallAmps, w0 = (m.rpm * Math.PI) / 30, Ke = (m.volts - m.noLoadAmps * R) / w0;
  return { R, Ke, L: R * 0.4e-3, friction: Ke * m.noLoadAmps, w0 };
}

/** An LED between two nodes: burns out when it takes too much for long. */
class Led {
  amps = 0; private heat = 0; burnt = false; private sum = 0;
  constructor(readonly a: number, readonly k: number, readonly color: string, private c: Ctx, private name = '') {}
  stamp(s: Solver) {
    if (this.burnt) return;
    const [i, g] = ledModel.get(this.color)!(s.d(this.a, this.k));
    s.curve(this.a, this.k, i, g);
  }
  done(s: Solver) { const i = this.burnt ? 0 : Math.max(0, ledModel.get(this.color)!(s.d(this.a, this.k))[0]); this.sum += i * s.dt; }
  end(t: number) {
    this.amps = this.sum / t; this.sum = 0;
    this.heat = Math.max(0, this.heat + (this.amps > 0.04 ? this.amps / 0.04 - 1 : -0.5) * t);
    if (!this.burnt && this.heat > 0.4) { this.burnt = true; this.c.live.burnt = 'It took too much current.'; this.c.warn(`${this.c.ref}${this.name ? ` (${this.name})` : ''} has burnt out: ${si(this.amps, 'A')} went through it, and an LED takes about 20 mA. Put a resistor in series, 220 Ω for 5 V.`, true); }
    else if (!this.burnt && this.amps > 0.025 && this.amps <= 0.04) this.c.warn(`${this.c.ref} takes ${si(this.amps, 'A')}: bright, but more than the 20 mA an LED is made for. A larger resistor would make it last.`);
  }
  /** Brightness as the eye sees it. */
  get glow() { return Math.min(1, Math.sqrt(this.amps / 0.018)); }
}

/** One half of a motor driver: joins its output to the supply, to ground, or to neither. */
class Half {
  state: 0 | 1 | 2 = 2; amps = 0;
  constructor(readonly out: number, readonly vs: number, readonly gnd: number, private r: number, private drop: number) {}
  private band(v: number): [number, number] { const g = 1 / this.r, d = this.drop; return v > d ? [g * (v - d) + d * 1e-2, g] : v < -d ? [g * (v + d) - d * 1e-2, g] : [v * 1e-2, 1e-2]; }
  stamp(s: Solver) {
    if (this.state === 1) { const [i, g] = this.band(s.d(this.vs, this.out)); s.curve(this.vs, this.out, i, g); }
    else if (this.state === 0) { const [i, g] = this.band(s.d(this.out, this.gnd)); s.curve(this.out, this.gnd, i, g); }
    // the diodes that let a coil's current carry on
    for (const [a, b] of [[this.out, this.vs], [this.gnd, this.out]]) { const [i, g] = bodyDiode(s.d(a, b)); s.curve(a, b, i, g); }
  }
  now(s: Solver) { return this.state === 1 ? this.band(s.d(this.vs, this.out))[0] : this.state === 0 ? -this.band(s.d(this.out, this.gnd))[0] : 0; }
}

/** Keeps a level through the middle of its range, as a logic input does. */
class Input {
  level: 0 | 1 = 0;
  constructor(readonly node: number, private idle: 0 | 1 = 0) { this.level = idle; }
  read(s: Solver, vcc: number, gnd: number, lo = 0.3, hi = 0.6): 0 | 1 {
    if (this.node < 0 || s.tied[this.node] < 1e-7) return (this.level = this.idle);
    const v = s.V(this.node) - gnd, top = Math.max(1, vcc);
    // boards at 3.3 V must work inputs of 5 V parts, as most of those allow
    if (v > Math.min(top * hi, 2.6)) this.level = 1; else if (v < Math.min(top * lo, 1.2)) this.level = 0;
    return this.level;
  }
}
/** A chip's output. */
class Output {
  level: 0 | 1 | 2 = 2;
  constructor(readonly node: number, readonly vcc: number, readonly gnd: number, private r = 40) {}
  stamp(s: Solver) { if (this.level === 1) s.g(this.vcc, this.node, 1 / this.r); else if (this.level === 0) s.g(this.node, this.gnd, 1 / this.r); }
  set(l: 0 | 1 | 2) { const c = l !== this.level; this.level = l; return c; }
}

/** What a module needs on its supply pins to work, volts and amps. */
const NEEDS: Record<string, { min: number; max: number; amps: number; vcc?: string; gnd?: string }> = {
  ultrasonic: { min: 4.2, max: 5.6, amps: 0.015 }, line: { min: 3, max: 5.6, amps: 0.02 }, obstacle: { min: 3, max: 5.6, amps: 0.02 }, tof: { min: 2.6, max: 5.6, amps: 0.019, vcc: 'VIN' }, imu: { min: 3, max: 5.6, amps: 0.004 },
  dht: { min: 3, max: 6, amps: 0.0015 }, tmp36: { min: 2.7, max: 5.6, amps: 0.0001 }, pir: { min: 4.5, max: 20, amps: 0.0005 }, soil: { min: 3, max: 5.6, amps: 0.005 }, sound: { min: 3, max: 5.6, amps: 0.004 }, hall: { min: 4.2, max: 24, amps: 0.004 }, ir: { min: 2.6, max: 5.6, amps: 0.001 },
  nrf24: { min: 1.9, max: 3.7, amps: 0.013 }, hc05: { min: 3.6, max: 6.1, amps: 0.03 }, hc12: { min: 3.2, max: 5.6, amps: 0.016 }, lcd: { min: 4.4, max: 5.6, amps: 0.002, vcc: 'VDD', gnd: 'VSS' }, 'lcd-i2c': { min: 4.4, max: 5.6, amps: 0.025 }, oled: { min: 2.8, max: 5.6, amps: 0.02 }, neopixel: { min: 3.4, max: 5.6, amps: 0.001, vcc: '5V' },
  relay: { min: 4.4, max: 5.8, amps: 0.004 }, joystick: { min: 1, max: 6, amps: 0, vcc: '5V' },
};
export const needsOf = (sim: string) => NEEDS[sim] ?? null;

/** A module's supply: whether it is on, and what ruins it. */
export class Supply {
  on = false; dead = false; extra = 0; private low = 0;
  readonly vcc: number; readonly gnd: number;
  constructor(private c: Ctx, private need: { min: number; max: number; amps: number; vcc?: string; gnd?: string }) { this.vcc = c.n(need.vcc ?? 'VCC'); this.gnd = c.n(need.gnd ?? 'GND'); }
  stamp(s: Solver) { if (!this.dead) s.g(this.vcc, this.gnd, (this.need.amps + this.extra) / this.need.min + 1e-6); }
  volts(s: Solver) { return this.vcc < 0 || this.gnd < 0 ? 0 : s.d(this.vcc, this.gnd); }
  end(t: number, s: Solver) {
    const v = this.volts(s);
    if (!this.dead && v > this.need.max + 0.4) { this.dead = true; this.c.live.burnt = `${v.toFixed(1)} V is too much for it.`; this.c.warn(`${this.c.ref} is destroyed: it has ${v.toFixed(1)} V on ${this.need.vcc ?? 'VCC'}, and takes ${this.need.max.toFixed(1)} V at most.`, true); }
    if (!this.dead && v < -0.7) { this.dead = true; this.c.live.burnt = 'Its supply is the wrong way round.'; this.c.warn(`${this.c.ref} is destroyed: + and - are the wrong way round.`, true); }
    this.on = !this.dead && v >= this.need.min;
    this.low = this.on || v < 0.5 ? 0 : this.low + t;
    if (this.low > 0.5) this.c.warn(`${this.c.ref} has only ${v.toFixed(1)} V, and needs ${this.need.min} V to work.`);
    this.c.live.on = this.on;
  }
}

/** A switch's contact. */
const contact = (s: Solver, a: number, b: number, closed: boolean) => s.g(a, b, closed ? CLOSED : OPEN);
const resistorPower = 0.25;

/** Makes the device of a part; null for parts that do nothing by themselves (breadboards, net names, boards). */
export function makeDevice(sim: string, c: Ctx): Device | null {
  const { n, o, live, ctl } = c;
  const [kind, sub] = sim.split(':');
  switch (kind) {
    case 'resistor': case 'ldr': case 'thermistor': {
      const a = n('1'), b = n('2'); let heat = 0, sum = 0, burnt = false;
      const ohms = () => (kind === 'resistor' ? Math.max(0.01, parseValue(o.value, 220)) : kind === 'ldr' ? 1e6 * Math.pow(10, -(ctl.light / 100) * 3.6) + 80 : 1e4 * Math.exp(3950 * (1 / (ctl.temp + 273.15) - 1 / 298.15)));
      return {
        stamp: (s) => { if (!burnt) s.g(a, b, 1 / ohms()); },
        done: (s) => { sum += (s.d(a, b) ** 2 / ohms()) * s.dt; live.volts = s.d(a, b); live.amps = burnt ? 0 : s.d(a, b) / ohms(); },
        end: (t) => {
          const w = sum / t; sum = 0; heat = Math.max(0, heat + (w / resistorPower - 1.6) * t);
          if (!burnt && w > resistorPower * 1.2) c.warn(`${c.ref} gives off ${w.toFixed(2)} W as heat, and an ordinary resistor takes ${resistorPower} W.`);
          if (!burnt && heat > 4) { burnt = true; live.burnt = 'It got too hot.'; c.warn(`${c.ref} has burnt out from the heat (${w.toFixed(1)} W).`, true); }
        },
      };
    }
    case 'capacitor': case 'electrolytic': {
      const [a, b] = kind === 'capacitor' ? [n('1'), n('2')] : [n('+'), n('-')], C = Math.max(1e-13, parseValue(o.value, 1e-7)); let v = 0, last = 0, burnt = false;
      return {
        // a little resistance of its own keeps the current finite when it is switched straight onto a supply
        stamp: (s) => { if (!burnt) { const r = s.dt / C + 0.05; s.g(a, b, 1 / r); s.i(b, a, v / r); } },
        done: (s) => { const i = (s.d(a, b) - v) / (s.dt / C + 0.05), was = v; v += (i * s.dt) / C; last = Math.abs(v - was); live.volts = v; live.amps = i; },
        end: () => {
          if (kind !== 'electrolytic' || burnt) return;
          const max = Number(o.volts) || 16;
          if (v < -1.2 || v > max * 1.3) { burnt = true; live.burnt = v < 0 ? 'It is the wrong way round.' : 'Too many volts.'; c.warn(v < 0 ? `${c.ref} has burst: an electrolytic capacitor must have its + side to the higher voltage.` : `${c.ref} has burst: ${v.toFixed(0)} V on a capacitor rated for ${max} V.`, true); }
        },
        moving: () => last > 1e-4,
      };
    }
    case 'inductor': case 'solenoid': {
      const [a, b] = kind === 'inductor' ? [n('1'), n('2')] : [n('+'), n('-')], [L, R] = kind === 'inductor' ? [parseValue(o.value, 1e-4), 0.3] : [0.02, 10]; let i = 0;
      return { stamp: (s) => { const z = R + L / s.dt; s.g(a, b, 1 / z); s.i(a, b, ((L / s.dt) * i) / z); }, done: (s) => { i = (s.d(a, b) + (L / s.dt) * i) / (R + L / s.dt); live.amps = i; }, end: () => { if (kind === 'solenoid') live.on = Math.abs(i) > 0.3; }, moving: () => Math.abs(i) > 1e-4 };
    }
    case 'diode': case 'zener': {
      const a = n('A'), k = n('K'), f = kind === 'zener' ? RECT['1N4148'] : RECT[o.type] ?? RECT['1N4007'], vz = kind === 'zener' ? Number(o.value) || 5.1 : o.type === '1N4148' ? 100 : o.type === '1N4007' ? 1000 : 40, max = o.type === '1N4148' ? 0.3 : 1; let sum = 0, hot = 0;
      const at = (v: number): [number, number] => (v < -vz ? [(v + vz) / 4 - 1e-8, 0.25] : f(v));
      return { stamp: (s) => s.curve(a, k, ...at(s.d(a, k))), done: (s) => { live.amps = at(s.d(a, k))[0]; sum += live.amps * s.dt; }, end: (t) => { const i = sum / t; sum = 0; hot = Math.abs(i) > max * 1.5 ? hot + t : 0; if (hot > 0.5) c.warn(`${c.ref} carries ${si(i, 'A')}, more than the ${si(max, 'A')} it is made for.`); } };
    }
    case 'npn': case 'pnp': {
      const sg = kind === 'npn' ? 1 : -1, C = n('C'), B = n('B'), E = n('E'), beta = 150, be = diodeModel(0.72, 0.005, 1.5, 0.027); let hot = 0, sum = 0;
      return {
        stamp: (s) => {
          const vbe = sg * s.d(B, E), vce = sg * s.d(C, E), [ib, gb] = be(vbe), sat = 0.06;
          if (sg > 0) s.curve(B, E, ib, gb); else s.curve(E, B, ib, gb);
          const e = vce > 0 ? Math.exp(-vce / sat) : 1, f = vce > 0 ? 1 - e : vce / sat, ic = beta * ib * f + vce * 1e-9, gce = (beta * ib * e) / sat + 1e-9, gmb = beta * gb * f;
          const [x, y] = sg > 0 ? [C, E] : [E, C];
          s.g(C, E, gce);
          if (sg > 0) s.gm(C, E, B, E, gmb); else s.gm(E, C, E, B, gmb);
          s.i(x, y, ic - gce * vce - gmb * vbe);
          const over = vce - 45; // it gives way to a coil's kick
          if (over > 0) s.curve(x, y, over * 0.5, 0.5);
        },
        done: (s) => { const vbe = sg * s.d(B, E), vce = sg * s.d(C, E), f = vce > 0 ? 1 - Math.exp(-vce / 0.06) : 0; live.amps = beta * be(vbe)[0] * f; sum += live.amps * s.dt; if (vce > 42) c.warn(`${c.ref} is hit by a spike of more than 40 V each time it switches a coil off. Put a diode across the motor or coil, stripe to +.`); },
        end: (t) => { const i = sum / t; sum = 0; hot = i > 0.65 ? hot + t : 0; live.on = i > 1e-3; if (hot > 0.3) c.warn(`${c.ref} carries ${si(i, 'A')}, and a transistor this small takes 600 mA at most. Use a MOSFET.`); },
      };
    }
    case 'nmos': case 'pmos': {
      const sg = kind === 'nmos' ? 1 : -1, G = n('G'), D = n('D'), S = n('S'), vt = kind === 'nmos' ? 1.8 : 3.2, K = kind === 'nmos' ? 13 : 4; let sum = 0;
      const at = (vgs: number, vds: number): [number, number, number] => {
        const ov = vgs - vt, x = Math.max(0, vds);
        if (ov <= 0) return [vds * 1e-9, 1e-9, 0];
        if (x < ov) return [K * (ov * x - (x * x) / 2) + 1e-9 * vds + (vds < 0 ? K * ov * vds : 0), K * (ov - x) + 1e-9, K * x];
        return [(K / 2) * ov * ov * (1 + 0.01 * (x - ov)), (K / 2) * ov * ov * 0.01 + 1e-9, K * ov];
      };
      return {
        stamp: (s) => {
          const vgs = sg * s.d(G, S), vds = sg * s.d(D, S), [i, gds, gm] = at(vgs, vds), [x, y] = sg > 0 ? [D, S] : [S, D];
          s.g(D, S, gds);
          if (sg > 0) s.gm(D, S, G, S, gm); else s.gm(S, D, S, G, gm);
          s.i(x, y, i - gds * vds - gm * vgs);
          const [ib, gb] = bodyDiode(-vds); s.curve(y, x, ib, gb);
          if (vds > 55) s.curve(x, y, (vds - 55) * 2, 2);
          s.g(G, S, 1e-8);
        },
        done: (s) => { const vds = sg * s.d(D, S); live.amps = at(sg * s.d(G, S), vds)[0]; sum += live.amps * vds * s.dt; if (vds > 54) c.warn(`${c.ref} is hit by a spike of 55 V each time it switches a coil off. Put a diode across the motor or coil, stripe to +.`); },
        end: (t, s) => { const w = sum / t; sum = 0; const v = sg * s.d(G, S); live.on = v > vt; if (w > 2.5) c.warn(`${c.ref} gives off ${w.toFixed(1)} W and needs a heatsink${v > vt && v < vt + 1.5 ? `: ${v.toFixed(1)} V on its gate only half turns it on` : ''}.`); if (G >= 0 && s.tied[G] < 1e-6) c.warn(`The gate of ${c.ref} is not driven by anything, so it may turn itself on. Add a 10 kΩ resistor from G to S.`); },
      };
    }
    case 'fuse': {
      const a = n('1'), b = n('2'), max = parseValue(o.value, 0.5); let heat = 0, open = false, sum = 0;
      return { stamp: (s) => s.g(a, b, open ? 2e-4 : 5), done: (s) => { live.amps = s.d(a, b) * (open ? 2e-4 : 5); sum += Math.abs(live.amps) * s.dt; }, end: (t) => { const i = sum / t; sum = 0; heat = Math.max(0, heat + (i / max - 1.2) * t); if (!open && heat > 0.5) { open = true; c.warn(`${c.ref} has cut off: ${si(i, 'A')} went through it.`); } if (open && i < 1e-4) { open = false; heat = 0; } live.on = !open; } };
    }
    case 'battery': case 'supply': case 'usb': {
      const pack = PACKS[o.type], p = n('+'), m = n('-'), full = kind === 'battery' ? pack.v : kind === 'usb' ? 5.1 : parseValue(o.volts, 5), r = kind === 'battery' ? pack.r : 0.04, max = kind === 'battery' ? pack.a : kind === 'usb' ? 2 : parseValue(o.amps, 3); let used = 0, sum = 0, hot = 0;
      const volts = () => (kind === 'battery' ? full * (1.04 - 0.22 * Math.min(1, used / pack.mah) ** 1.5) : full);
      const at = (v: number): [number, number] => { const i = (volts() - v) / r; return kind !== 'battery' && i > max ? [max + (volts() - v) * 1e-3, 1e-3] : [i, 1 / r]; };
      return {
        stamp: (s) => { const v = s.d(p, m), [i, g] = at(v); s.g(p, m, g); s.i(m, p, i + g * v); },
        done: (s) => { const i = at(s.d(p, m))[0]; live.amps = i; sum += i * s.dt; used += (Math.max(0, i) * s.dt) / 3.6; },
        end: (t, s) => {
          const i = sum / t; sum = 0; live.volts = s.d(p, m); live.amps = i; live.text = kind === 'supply' ? `${(live.volts ?? 0).toFixed(1)} V ${i.toFixed(2)} A` : undefined; hot = i > max * 1.05 ? hot + t : 0; if (kind === 'battery') live.note = `${Math.max(0, Math.round(100 - (used / pack.mah) * 100))} % left`;
          if (p >= 0 && p === m) c.warn(`${c.ref} is short-circuited: its + and - are joined.`, true);
          else if (kind !== 'battery' && live.volts < full * 0.6 && i > max * 0.98) c.warn(`${c.ref} is at its limit of ${si(max, 'A')} and its voltage has fallen to ${live.volts.toFixed(1)} V: too much is connected, or something is shorted.`, true);
          else if (hot > 0.2) c.warn(i > max * 4 && live.volts < full * 0.5 ? `${c.ref} is short-circuited: ${i.toFixed(1)} A. A real one would overheat.` : `${c.ref} is giving ${si(i, 'A')}, more than the ${si(max, 'A')} it is good for.`, i > max * 4);
        },
      };
    }
    case 'regulator': case 'buck': {
      const [vin, gnd, out] = kind === 'buck' ? [n('IN+'), n('IN-'), n('OUT+')] : [n('IN'), n('GND'), n('OUT')], gout = kind === 'buck' ? n('OUT-') : gnd;
      const vset = kind === 'buck' ? parseValue(o.volts, 5) : /3\.3/.test(o.type) ? 3.3 : /9 V/.test(o.type) ? 9 : /12 V/.test(o.type) ? 12 : 5, reg = new Reg(vin, gnd, out, vset, kind === 'buck' ? 0.9 : /3\.3/.test(o.type) ? 1.1 : 1.9, kind === 'buck' ? 3 : 1.2, kind === 'buck' ? 0.87 : 0, 0.005); let heat = 0, sum = 0;
      return {
        stamp: (s) => { reg.stamp(s); if (gout !== gnd) s.g(gout, gnd, 50); }, done: (s) => { live.amps = reg.amps(s); sum += live.amps * (kind === 'buck' ? 0.13 * s.d(out, gnd) : s.d(vin, out)) * s.dt; },
        end: (t, s) => { const w = sum / t; sum = 0; live.volts = s.d(out, gnd); heat = w > (kind === 'buck' ? 4 : 2) ? heat + t : 0; if (heat > 0.5) c.warn(`${c.ref} turns ${w.toFixed(1)} W into heat and needs a heatsink${kind === 'buck' ? '' : ', or use a buck converter'}.`); if (s.d(vin, gnd) > 1 && live.volts < vset - 0.4 && (live.amps ?? 0) > 0.001) c.warn(`${c.ref} cannot hold ${vset} V: ${s.d(vin, gnd).toFixed(1)} V goes in.`); },
      };
    }
    case 'button': { const a = n('1'), b = n('2'); return { links: () => (ctl.pressed > 0 ? [[a, b]] : []), stamp: (s) => contact(s, a, b, ctl.pressed > 0), end: () => { live.on = ctl.pressed > 0; } }; }
    case 'spdt': case 'limit': {
      const [com, x, y] = kind === 'spdt' ? [n('C'), n('A'), n('B')] : [n('COM'), n('NC'), n('NO')], on = () => (kind === 'spdt' ? ctl.to : ctl.pressed) > 0;
      return { links: () => [[com, on() ? y : x]], stamp: (s) => { contact(s, com, x, !on()); contact(s, com, y, on()); }, end: () => { live.on = on(); } };
    }
    case 'pot': { const a = n('A'), w = n('W'), b = n('B'), R = parseValue(o.value, 1e4); return { stamp: (s) => { const k = Math.min(0.9995, Math.max(0.0005, ctl.turn / 100)); s.g(a, w, 1 / (R * k)); s.g(w, b, 1 / (R * (1 - k))); }, end: (_t, s) => { live.angle = ctl.turn * 2.7 - 135; live.volts = s.V(w) - Math.min(s.V(a), s.V(b)); } }; }
    case 'joystick': { const v = n('5V'), g = n('GND'), x = n('VRX'), y = n('VRY'), sw = n('SW'); const half = (s: Solver, w: number, p: number) => { const k = Math.min(0.999, Math.max(0.001, 0.5 + p / 200)); s.g(v, w, 1 / (1e4 * (1 - k))); s.g(w, g, 1 / (1e4 * k)); }; return { stamp: (s) => { half(s, x, ctl.x); half(s, y, ctl.y); contact(s, sw, g, ctl.sw > 0); }, links: () => (ctl.sw > 0 ? [[sw, g]] : []), end: () => { live.on = ctl.sw > 0; } }; }
    case 'encoder': {
      const A = n('A'), B = n('B'), C = n('C'); let at = 0;
      // each click runs through the four steps of the two contacts, one a slice, so a program can follow
      return { stamp: (s) => { const q = ((at % 4) + 4) % 4; contact(s, A, C, q === 1 || q === 2); contact(s, B, C, q === 2 || q === 3); }, end: () => { const to = Math.round(ctl.turn) * 4; if (at !== to) at += Math.sign(to - at); live.angle = (at / 4) * 18; }, moving: () => at !== Math.round(ctl.turn) * 4 };
    }
    case 'keypad': { const r = [1, 2, 3, 4].map((i) => n(`R${i}`)), col = [1, 2, 3, 4].map((i) => n(`C${i}`)); return { links: () => { const k = Math.round(ctl.key); return k >= 0 ? [[r[Math.floor(k / 4)], col[k % 4]]] : []; }, stamp: (s) => { const k = Math.round(ctl.key); if (k >= 0) s.g(r[Math.floor(k / 4)], col[k % 4], 1); }, end: () => { const k = Math.round(ctl.key); live.glow = k >= 0 ? { [`key${KEYPAD_KEYS[k]}`]: { c: '#ffffff', a: 0.6 } } : {}; } }; }
    case 'led': { const l = new Led(n('A'), n('K'), o.color in LED_DROP ? o.color : 'Red', c); return { stamp: (s) => l.stamp(s), done: (s) => l.done(s), end: (t, s) => { l.end(t); live.amps = l.amps; live.volts = s.d(l.a, l.k); live.glow = { lens: { c: LIGHT[l.color], a: l.burnt ? 0 : l.glow } }; if (s.d(l.a, l.k) < -5.5) c.warn(`${c.ref} is the wrong way round, with more volts across it than it can stand backwards. A goes to the + side.`); } }; }
    case 'rgb': {
      const k = n('K'), ls = [new Led(n('R'), k, 'Red', c, 'red'), new Led(n('G'), k, 'Green', c, 'green'), new Led(n('B'), k, 'Blue', c, 'blue')];
      return { stamp: (s) => ls.forEach((l) => l.stamp(s)), done: (s) => ls.forEach((l) => l.done(s)), end: (t) => { ls.forEach((l) => l.end(t)); const g = ls.map((l) => (l.burnt ? 0 : l.glow)), top = Math.max(...g); live.glow = { lens: { c: top > 0.01 ? `#${g.map((v) => Math.round((v / top) * 255).toString(16).padStart(2, '0')).join('')}` : '#eef1f3', a: top } }; } };
    }
    case 'seven': { const k = n('COM'), names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'DP'], ls = names.map((p) => new Led(n(p), k, 'Red', c, `segment ${p}`)); return { stamp: (s) => ls.forEach((l) => l.stamp(s)), done: (s) => ls.forEach((l) => l.done(s)), end: (t) => { ls.forEach((l) => l.end(t)); live.glow = Object.fromEntries(ls.map((l, i) => [`seg-${names[i]}`, { c: '#ff3b30', a: l.burnt ? 0 : l.glow }])); } }; }
    case 'buzzer': { const a = n('+'), b = n('-'), active = o.type === 'Active'; let vv = 0; return { stamp: (s) => s.g(a, b, active ? 1 / 200 : 1 / 3000), done: (s) => { vv += Math.abs(s.d(a, b)) * s.dt; }, end: (t) => { const v = vv / t; vv = 0; const sig = c.signal(a) ?? c.signal(b); live.tone = active ? (v > 2 ? 2300 : undefined) : sig?.tone && v > 0.4 ? sig.tone : undefined; live.on = !!live.tone; } }; }
    case 'motor': {
      const a = n('1'), b = n('2'), spec = DC_MOTORS[o.type] ?? Object.values(DC_MOTORS)[0], m = motorModel(spec); let i = 0, w = 0, turn = 0, sum = 0, hot = 0, joined = 0, was = 0;
      const load = () => (ctl.load / 100) * spec.stallTorque * 0.8;
      const coef = (dt: number) => {
        const out = c.world?.speed;
        if (out !== undefined && out !== null) return { z: m.R + m.L / dt, e: m.Ke * out };
        // the shaft's own speeding up is worked into the step, so a light rotor cannot make it unstable
        const J = spec.inertia, slow = ((m.friction + load()) * dt) / J;
        return { z: m.R + m.L / dt + (m.Ke * m.Ke * dt) / J, e: m.Ke * (w - Math.max(-slow, Math.min(slow, w))) };
      };
      return {
        stamp: (s) => { const { z, e } = coef(s.dt); s.g(a, b, 1 / z); s.i(b, a, (e - (m.L / s.dt) * i) / z); },
        done: (s) => {
          const { z, e } = coef(s.dt); i = a < 0 || b < 0 ? 0 : (s.d(a, b) - e + (m.L / s.dt) * i) / z;
          const out = c.world?.speed;
          if (out !== undefined && out !== null) w = out;
          else {
            // friction only ever slows it: what is left once it has stopped holds it against the coil's pull
            const slow = ((m.friction + load()) * s.dt) / spec.inertia, took = Math.max(-slow, Math.min(slow, w)), left = slow - Math.abs(took), push = (m.Ke * i * s.dt) / spec.inertia;
            w = w - took + Math.sign(push) * Math.max(0, Math.abs(push) - left); if (Math.abs(w) > m.w0 * 6) w = Math.sign(w) * m.w0 * 6;
          }
          turn += w * s.dt; sum += i * s.dt; if (Math.abs(i) > 0.004 * spec.stallAmps || Math.abs(s.d(a, b) - m.Ke * w) > 0.05) joined += s.dt;
        },
        end: (t, s) => {
          const avg = sum / t; sum = 0; live.amps = avg; live.volts = s.d(a, b); live.shaft = turn; live.rpm = (((turn - was) / t) * 30) / Math.PI; was = turn; live.on = Math.abs(live.rpm) > 5; if (c.world) { c.world.amps = avg; c.world.tied = joined / t; } joined = 0;
          hot = Math.abs(avg) > spec.stallAmps * 1.6 ? hot + t : Math.max(0, hot - t); if (hot > 2) c.warn(`${c.ref} takes ${si(avg, 'A')}: far more volts than this motor is made for (${spec.volts} V).`);
        },
        moving: () => Math.abs(w) > 1e-3 || Math.abs(i) > 1e-4,
      };
    }
    case 'fan': { const a = n('+'), b = n('-'), V = Number(o.volts) || 5; let turn = 0, w = 0; return { stamp: (s) => { const v = s.d(a, b); if (v > V * 0.5) s.g(a, b, 0.16 / V); else s.g(a, b, 1e-6); }, end: (t, s) => { const v = s.d(a, b), to = v > V * 0.5 ? (v / V) * 380 : 0; w += (to - w) * Math.min(1, t * 2); turn += w * t; live.shaft = turn; live.rpm = (w * 30) / Math.PI; live.on = w > 5; live.volts = v; if (v > V * 1.6) c.warn(`${c.ref} is a ${V} V fan with ${v.toFixed(0)} V on it.`); if (v < -1) c.warn(`${c.ref} is the wrong way round, so it does not turn.`); }, moving: () => w > 1 }; }
    case 'servo': {
      const vp = n('V+'), g = n('GND'), sig = n('SIG'), strong = /^MG/.test(o.type); let at = 90, to: number | null = null, going = false;
      return {
        stamp: (s) => { const v = s.d(vp, g); s.g(vp, g, v > 3 ? (going ? (strong ? 0.9 : 0.24) : 0.008) / 5 : 1e-5); },
        end: (t, s) => {
          const v = s.d(vp, g), x = c.signal(sig); live.volts = v; live.on = v > 3.8; if (x?.servo !== undefined) to = x.servo; else to = null;
          going = live.on && to !== null && Math.abs(to - at) > 0.6;
          if (going) at += Math.sign(to! - at) * Math.min(Math.abs(to! - at), (60 / (strong ? 0.17 : 0.12)) * (v / 5) * t);
          live.angle = at; live.amps = going ? (strong ? 0.9 : 0.24) : 0.008;
          if (to !== null && v < 3.8) c.warn(v < 0.5 ? `${c.ref} is told to move but has no power on V+.` : `${c.ref} has only ${v.toFixed(1)} V and cannot move: a servo needs about 5 V and its own supply when there are several.`);
          if (v > 7) c.warn(`${c.ref} has ${v.toFixed(1)} V on V+, and a servo takes 6 V at most.`, true);
        }, moving: () => going,
      };
    }
    case 'stepper': {
      // driven coil by coil from an H-bridge: the way the two coils' fields point is where the rotor goes
      const [a, b, p, q] = [n('1A'), n('1B'), n('2A'), n('2B')]; let last = -1, steps = 0;
      const way = (v: number) => (v > 1.5 ? 1 : v < -1.5 ? -1 : 0);
      return {
        stamp: (s) => { s.g(a, b, 0.4); s.g(p, q, 0.4); },
        done: (s) => { const x = way(s.d(a, b)), y = way(s.d(p, q)); if (!x && !y) return; const k = (Math.round(Math.atan2(y, x) / (Math.PI / 4)) + 8) % 8; if (last >= 0) { let d = (k - last + 8) % 8; if (d > 4) d -= 8; if (Math.abs(d) < 4) steps += d / 2; } last = k; },
        end: (t) => { const w = steps * ((1.8 * Math.PI) / 180); live.rpm = (((w - (live.shaft ?? 0)) / t) * 30) / Math.PI; live.shaft = w; },
      };
    }
    case 'stepper5': {
      const p = [1, 2, 3, 4].map((i) => n(String(i))), com = n('COM'), lv = [1, 1, 1, 1]; let step = 0, last = -1;
      const SEQ = [8, 12, 4, 6, 2, 3, 1, 9];
      const look = () => { const code = lv.reduce((m, l, i) => m | (l ? 0 : 8 >> i), 0), k = SEQ.indexOf(code); if (k < 0) return; if (last >= 0) { let d = (k - last + 8) % 8; if (d > 4) d -= 8; if (Math.abs(d) < 4) step += d; } last = k; };
      return { stamp: (s) => p.forEach((x) => s.g(com, x, 1 / 50)), watch: p, edge: (_t, node, l) => { p.forEach((x, i) => { if (x === node) lv[i] = l; }); look(); }, end: (t) => { const w = (step / 4096) * Math.PI * 2; live.rpm = (((w - (live.shaft ?? 0)) / t) * 30) / Math.PI; live.shaft = w; } };
    }
    case 'l298n': {
      const vs = n('VS'), g = n('GND'), v5 = n('5V'), always = /^On/.test(o.jumpers), hs = [1, 2, 3, 4].map((i) => new Half(n(`OUT${i}`), vs, g, 0.75, 0.55)), ins = [1, 2, 3, 4].map((i) => new Input(n(`IN${i}`))), en = ['ENA', 'ENB'].map((p) => new Input(n(p))), reg = new Reg(vs, g, v5, 5, 1.6, 0.5, 0, 0.02);
      return halfBridge(c, hs, vs, g, 2.2, (s) => { const on = s.d(vs, g) > 4.6 && (v5 < 0 ? s.d(vs, g) > 6.5 : s.d(v5, g) > 3.8); return hs.map((_, i) => (on && (always || en[i >> 1].read(s, 5, s.V(g))) ? ins[i].read(s, 5, s.V(g)) : (ins[i].read(s, 5, s.V(g)), 2))); }, (s) => { if (s.d(vs, g) > 6.5) reg.stamp(s); else s.g(v5, g, 0.004); }, (s) => { if (!always && (en[0].node < 0 || en[1].node < 0) && s.d(vs, g) > 5 && ins.some((x) => x.level)) c.warn(`${c.ref}: ${en[0].node < 0 ? 'ENA' : 'ENB'} is not connected, so that motor stays off. Wire it to a PWM pin, or set the jumpers to On.`); });
    }
    case 'tb6612': {
      const vm = n('VM'), g = n('GND'), vcc = n('VCC'), hs = ['AO1', 'AO2', 'BO1', 'BO2'].map((p) => new Half(n(p), vm, g, 0.3, 0.02)), I = Object.fromEntries(['AIN1', 'AIN2', 'BIN1', 'BIN2', 'PWMA', 'PWMB', 'STBY'].map((p) => [p, new Input(n(p))]));
      const pair = (a: 0 | 1, b: 0 | 1, pwm: 0 | 1): (0 | 1 | 2)[] => (a && b ? [0, 0] : !a && !b ? [2, 2] : pwm ? [a, b] : [0, 0]);
      return halfBridge(c, hs, vm, g, 1.3, (s) => { const v = s.d(vcc, g), r = (p: string) => I[p].read(s, v, s.V(g)), on = v > 2.6 && s.d(vm, g) > 2.4 && r('STBY'); return on ? [...pair(r('AIN1'), r('AIN2'), r('PWMA')), ...pair(r('BIN1'), r('BIN2'), r('PWMB'))] : [2, 2, 2, 2]; }, (s) => s.g(vcc, g, 0.001 / 5), (s) => { if (s.d(vcc, g) > 2.6 && (I.AIN1.level || I.AIN2.level || I.BIN1.level || I.BIN2.level) && !I.STBY.level) c.warn(`${c.ref}: STBY is low or not connected, so both motors stay off. Join it to VCC.`); });
    }
    case 'uln2003': {
      const g = n('GND'), com = n('COM'), vcc = n('VCC'), ins = [1, 2, 3, 4].map((i) => new Input(n(`IN${i}`))), outs = [1, 2, 3, 4].map((i) => n(`OUT${i}`)), st = [0, 0, 0, 0];
      return {
        stamp: (s) => { outs.forEach((x, i) => { if (st[i]) { const v = s.d(x, g), k = v > 0.7 ? [(v - 0.7) * 3 + 0.01, 3] : [v * 0.014, 0.014]; s.curve(x, g, k[0], k[1]); } const [a, b] = bodyDiode(s.d(x, com)); s.curve(x, com, a, b); }); s.g(com, vcc, 20); },
        logic: (s) => { let ch = false; ins.forEach((x, i) => { const l = x.read(s, 5, s.V(g)); if (l !== st[i]) { st[i] = l; ch = true; } }); return ch; }, watch: ins.map((x) => x.node), edge: (_t, node, l, emit) => ins.forEach((x, i) => { if (x.node === node) emit(outs[i], l ? 0 : 1); }),
        end: () => { live.glow = Object.fromEntries(st.map((v, i) => [`in${i + 1}`, { c: '#ff5b4d', a: v }])); },
      };
    }
    case 'a4988': {
      const sup = new Supply(c, { min: 3, max: 5.6, amps: 0.005, vcc: 'VDD' }), vm = n('VMOT'), g = n('GND'), I = Object.fromEntries(([['ENABLE', 0], ['MS1', 0], ['MS2', 0], ['MS3', 0], ['RESET', 1], ['SLEEP', 1], ['STEP', 0], ['DIR', 0]] as [string, 0 | 1][]).map(([p, i]) => [p, new Input(n(p), i)])), lv = new Map<number, 0 | 1>(); let steps = 0, on = false;
      const micro = () => ({ 0: 1, 1: 2, 2: 4, 3: 8, 7: 16 })[I.MS1.level | (I.MS2.level << 1) | (I.MS3.level << 2)] ?? 1;
      const read = (s: Solver) => { for (const x of Object.values(I)) x.read(s, s.d(sup.vcc, g), s.V(g)); };
      return {
        stamp: (s) => { sup.stamp(s); if (on) s.g(vm, g, 0.45 / 12); }, watch: [I.STEP.node, I.DIR.node],
        edge: (_t, node, l) => { const was = lv.get(I.STEP.node) ?? I.STEP.level; lv.set(node, l); if (node === I.STEP.node && l && !was && on) steps += ((lv.get(I.DIR.node) ?? I.DIR.level) ? 1 : -1) / micro(); },
        end: (t, s) => {
          sup.end(t, s); read(s); const v = s.d(vm, g), ready = sup.on && !I.ENABLE.level && I.SLEEP.level && I.RESET.level; on = !!ready && v >= 7.5; live.on = on; live.shaft = steps * ((1.8 * Math.PI) / 180);
          if (sup.on && I.RESET.node < 0) c.warn(`${c.ref}: RESET is not connected, so the driver may not start. Join RESET to SLEEP.`);
          if (ready && v < 7.5) c.warn(`${c.ref} needs 8 V or more on VMOT for the motor, and has ${v.toFixed(1)} V.`); if (v > 37) c.warn(`${c.ref} is destroyed: ${v.toFixed(0)} V on VMOT, and it takes 35 V.`, true);
        },
      };
    }
    case 'relay': {
      const sup = new Supply(c, NEEDS.relay), inp = new Input(n('IN'), 1), com = n('COM'), no = n('NO'), nc = n('NC'); let on = false;
      return { stamp: (s) => { sup.stamp(s); if (on) s.g(sup.vcc, sup.gnd, 0.072 / 5); contact(s, com, no, on); contact(s, com, nc, !on); s.g(sup.vcc, inp.node, 1 / 2000); }, logic: (s) => { const l = sup.volts(s) > 4 && !sup.dead && inp.node >= 0 && s.tied[inp.node] > 1e-3 && !inp.read(s, 5, s.V(sup.gnd)); const ch = l !== on; on = l; return ch; }, end: (t, s) => { sup.end(t, s); live.on = on; live.glow = { on: { c: '#ff5b4d', a: on ? 1 : 0 } }; } };
    }
    case 'gates': {
      const v = n('VCC'), g = n('GND'), count = sub === 'not' ? 6 : 4, ins: Input[][] = [], outs: Output[] = [];
      for (let i = 1; i <= count; i++) { ins.push((sub === 'not' ? ['A'] : ['A', 'B']).map((p) => new Input(n(`${i}${p}`)))); outs.push(new Output(n(`${i}Y`), v, g)); }
      const f = (a: number, b: number) => (sub === 'and' ? a & b : sub === 'or' ? a | b : sub === 'nand' ? 1 - (a & b) : sub === 'xor' ? a ^ b : 1 - a) as 0 | 1;
      return { stamp: (s) => { outs.forEach((x) => x.stamp(s)); s.g(v, g, 1e-5); }, logic: (s) => { const vv = s.d(v, g), on = vv > 1.9; let ch = false; outs.forEach((x, i) => { const l = ins[i].map((q) => q.read(s, vv, s.V(g))); if (x.set(on ? f(l[0], l[1] ?? 0) : 2)) ch = true; }); return ch; }, end: (_t, s) => { live.on = s.d(v, g) > 1.9; if (s.d(v, g) > 7) { live.burnt = 'Too many volts.'; c.warn(`${c.ref} is destroyed: a 74HC chip takes 6 V at most.`, true); } if (!live.on && ins.some((q) => q.some((x) => x.node >= 0 && s.tied[x.node] > 1e-7))) c.warn(`${c.ref} has no power: VCC and GND must be connected.`); } };
    }
    case 'hc595': {
      const v = n('VCC'), g = n('GND'), I = { ser: new Input(n('SER')), clk: new Input(n('SRCLK')), lat: new Input(n('RCLK')), clr: new Input(n('SRCLR'), 1), oe: new Input(n('OE')) }, outs = ['QA', 'QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH'].map((p) => new Output(n(p), v, g)), qhs = new Output(n('QHS'), v, g), lv = new Map<number, 0 | 1>(); let reg = 0, shown = 0;
      const now = (x: Input) => lv.get(x.node) ?? x.level;
      return {
        stamp: (s) => { outs.forEach((x) => x.stamp(s)); qhs.stamp(s); s.g(v, g, 1e-5); }, watch: [I.ser.node, I.clk.node, I.lat.node],
        edge: (_t, node, l, emit) => {
          const was = { clk: now(I.clk), lat: now(I.lat) }, data = now(I.ser);
          lv.set(node, l);
          if (node === I.clk.node && l && !was.clk && I.clr.level) { reg = ((reg << 1) | data) & 0xff; emit(qhs.node, (reg >> 7) as 0 | 1); }
          if (node === I.lat.node && l && !was.lat) { if (shown !== reg) outs.forEach((x, i) => { const b = ((reg >> i) & 1) as 0 | 1; if (b !== ((shown >> i) & 1)) emit(x.node, b); }); shown = reg; }
        },
        logic: (s) => { const vv = s.d(v, g), on = vv > 1.9; for (const x of [I.clr, I.oe]) x.read(s, vv, s.V(g)); if (!I.clr.level) reg = 0; let ch = false; outs.forEach((x, i) => { if (x.set(on && !I.oe.level ? (((shown >> i) & 1) as 0 | 1) : 2)) ch = true; }); if (qhs.set(on ? ((reg >> 7) as 0 | 1) : 2)) ch = true; return ch; },
        end: (_t, s) => { for (const x of [I.ser, I.clk, I.lat]) lv.set(x.node, x.read(s, s.d(v, g), s.V(g))); live.on = s.d(v, g) > 1.9; if (!live.on && s.tied[Math.max(0, I.clk.node)] > 1e-6 && I.clk.node >= 0) c.warn(`${c.ref} has no power: VCC and GND must be connected.`); if (live.on && I.clr.node < 0) c.warn(`${c.ref}: SRCLR is not connected. Join it to VCC, or the register may clear itself.`); if (live.on && I.oe.node < 0) c.warn(`${c.ref}: OE is not connected. Join it to GND, or its outputs may stay off.`); },
      };
    }
    case 'timer555': {
      const v = n('VCC'), g = n('GND'), trig = n('TRIG'), thr = n('THR'), dis = n('DIS'), rst = n('RESET'), out = new Output(n('OUT'), v, g, 12); let q = 0;
      return { stamp: (s) => { out.stamp(s); s.g(v, g, 0.004 / 5); s.g(dis, g, q ? 1e-9 : 0.1); }, logic: (s) => { const vv = s.d(v, g), on = vv > 4, was = q; if (!on) return out.set(2); if (trig >= 0 && s.d(trig, g) < vv / 3) q = 1; else if (thr >= 0 && s.d(thr, g) > (vv * 2) / 3) q = 0; if (rst >= 0 && s.tied[rst] > 1e-7 && s.d(rst, g) < 0.7) q = 0; return out.set(q as 0 | 1) || was !== q; }, end: (_t, s) => { live.on = s.d(v, g) > 4; }, moving: () => true };
    }
    case 'opamp': {
      const v = n('VCC'), g = n('GND'), amps = [1, 2].map((i) => ({ p: n(`${i}IN+`), m: n(`${i}IN-`), o: n(`${i}OUT`), t: 0 }));
      // the output heads for its target a part of the way each go, which keeps the loop through its feedback steady
      return { stamp: (s) => { s.g(v, g, 1e-4); for (const a of amps) { if (a.o < 0 || a.p < 0 || a.m < 0) continue; const top = s.V(v) - 1.3, low = s.V(g) + 0.02, gain = 2e4, x = gain * (s.V(a.p) - s.V(a.m)) + (top + low) / 2; if (x > top) s.source(a.o, g, top - s.V(g), 60); else if (x < low) s.source(a.o, g, 0.02, 60); else { s.g(a.o, g, 1 / 60); s.gm(g, a.o, a.p, a.m, gain / 60); s.i(g, a.o, ((top + low) / 2 - s.V(g)) / 60); } } }, end: (_t, s) => { live.on = s.d(v, g) > 2.8; } };
    }
    // sensors with plain outputs
    case 'line': case 'obstacle': case 'pir': case 'soil': case 'sound': case 'tmp36': case 'hall': {
      const sup = new Supply(c, NEEDS[kind]), dq = new Output(n(kind === 'line' || kind === 'soil' || kind === 'sound' ? 'DO' : 'OUT'), sup.vcc, sup.gnd, 300), aq = kind === 'tmp36' ? n('OUT') : ['line', 'soil', 'sound'].includes(kind) ? n('AO') : -1; let hold = 0;
      const part = () => (kind === 'line' ? ctl.dark / 100 : kind === 'soil' ? 1 - 0.75 * (ctl.wet / 100) : ctl.loud / 100);
      const dig = (): 0 | 1 | 2 => (kind === 'line' ? (ctl.dark > 50 ? 1 : 0) : kind === 'obstacle' ? (ctl.cm <= 20 ? 0 : 1) : kind === 'pir' ? (hold > 0 ? 1 : 0) : kind === 'soil' ? (ctl.wet > 50 ? 0 : 1) : kind === 'sound' ? (ctl.loud > 60 ? 1 : 0) : ctl.magnet ? 0 : 2);
      return {
        stamp: (s) => { sup.stamp(s); if (kind !== 'tmp36') dq.stamp(s); if (aq >= 0 && sup.on) s.source(aq, sup.gnd, kind === 'tmp36' ? 0.5 + ctl.temp * 0.01 : sup.volts(s) * Math.min(0.98, Math.max(0.02, part())), 500); },
        logic: () => (kind === 'tmp36' ? false : dq.set(sup.on ? dig() : 2)),
        end: (t, s) => { sup.end(t, s); hold = ctl.moving ? 3 : Math.max(0, hold - t); if (kind === 'line' || kind === 'obstacle') live.glow = { on: { c: '#5cff8a', a: sup.on && (kind === 'line' ? ctl.dark <= 50 : ctl.cm <= 20) ? 1 : 0 } }; }, moving: () => hold > 0,
      };
    }
    // modules that talk to a program: their supply here, the rest by message (see sim)
    case 'ultrasonic': case 'tof': case 'imu': case 'dht': case 'ir': case 'nrf24': case 'hc05': case 'hc12': case 'lcd': case 'lcd-i2c': case 'oled': case 'neopixel': {
      const sup = new Supply(c, NEEDS[kind]), idle = kind === 'ir' ? n('OUT') : kind === 'dht' ? n('DATA') : kind === 'hc05' || kind === 'hc12' ? n('TXD') : -1, echo = kind === 'ultrasonic' ? n('ECHO') : -1, sda = [n('SDA'), n('SCL')];
      return {
        stamp: (s) => { sup.extra = live.amps ?? 0; sup.stamp(s); if (idle >= 0 && sup.on) s.g(idle, sup.vcc, 1 / 1e4); if (echo >= 0) s.g(echo, sup.gnd, 1 / 100); if (sup.on && ['tof', 'imu', 'lcd-i2c', 'oled'].includes(kind)) for (const x of sda) s.g(x, sup.vcc, 1 / 4700); },
        end: (t, s) => { sup.end(t, s); if (!sup.on) { live.text = undefined; live.bitmap = undefined; live.glow = {}; } else if (kind === 'lcd' || kind === 'lcd-i2c' || kind === 'nrf24' || kind === 'hc05' || kind === 'imu') live.glow = { ...live.glow, on: { c: kind === 'hc05' ? '#ff5b4d' : '#5cff8a', a: 1 }, ...(kind.startsWith('lcd') ? { back: { c: kind === 'lcd' ? '#9fd136' : '#4f8dff', a: 0.55 } } : {}) }; },
      };
    }
  }
  return null;
}

/** The common part of the two motor drivers: four half bridges, too much current, and flat batteries. */
function halfBridge(c: Ctx, hs: Half[], vs: number, g: number, max: number, want: (s: Solver) => (0 | 1 | 2)[], rest: (s: Solver) => void, end: (s: Solver) => void): Device {
  const sum = [0, 0, 0, 0]; let hot = 0;
  return {
    stamp: (s) => { hs.forEach((h) => h.stamp(s)); s.g(vs, g, 1e-4); rest(s); },
    logic: (s) => { let ch = false; want(s).forEach((w, i) => { if (hs[i].state !== w) { hs[i].state = w; ch = true; } }); return ch; },
    done: (s) => hs.forEach((h, i) => { sum[i] += Math.abs(h.now(s)) * s.dt; }),
    end: (t, s) => {
      const i = Math.max(...sum) / t; sum.fill(0); c.live.amps = i; c.live.on = hs.some((h) => h.state !== 2); hot = i > max ? hot + t : 0;
      if (hot > 0.5) c.warn(`${c.ref} drives a motor with ${si(i, 'A')}, more than the ${si(max, 'A')} it can give. The motor is stalled or too big for it.`);
      end(s);
    },
  };
}

/** A regulator: holds `vset` out while there is enough in; `eff` above 0 makes it a switching one, which takes less current than it gives. */
export class Reg {
  constructor(private vin: number, private gnd: number, private out: number, private vset: number, private drop: number, private max: number, private eff = 0, private idle = 0) {}
  /** The current it gives, whether it can hold its voltage, and the slope: past its limit, the slope that gives just the limit. */
  private at(s: Solver): { i: number; reg: boolean; g: number } {
    const vi = s.d(this.vin, this.gnd), vo = s.d(this.out, this.gnd), reg = vi - this.drop >= this.vset, over = (reg ? this.vset : vi - this.drop) - vo, i = over / 0.05;
    return i <= 0 ? { i: 0, reg, g: 0 } : i > this.max ? { i: this.max, reg, g: this.max / over } : { i, reg, g: 1 / 0.05 };
  }
  stamp(s: Solver) {
    const { vin, gnd, out } = this, { i, reg, g } = this.at(s), vi = s.d(vin, gnd);
    if (vi > 0.5) s.g(vin, gnd, this.idle / vi);
    s.g(out, gnd, 1e-6);
    if (!g) return;
    if (this.eff > 0 && reg) {
      s.source(out, gnd, this.vset, 1 / g);
      if (vi > 1) s.i(vin, gnd, (i * Math.max(0, s.d(out, gnd))) / (this.eff * vi));
    } else if (reg) { s.gm(vin, out, gnd, out, g); s.i(vin, out, g * this.vset); }
    else { s.g(vin, out, g); s.i(vin, out, -g * this.drop); }
  }
  amps(s: Solver) { return this.at(s).i; }
}
export { Input, Output };
