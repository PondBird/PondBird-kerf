/**
 * Runs circuits: the code on their boards, a slice of time at a time, and
 * between slices the voltages and currents everywhere. All the circuits given
 * share the same air, so a remote control in one can talk to a robot in another.
 */
import type { Board } from '../twin/board';
import type { DeviceUse, Firmware, PinReport, SliceInput, SliceOutput } from '../twin/protocol';
import { pinNumber, profileOf, type BoardProfile } from '../twin/profiles';
import { CONTROLS, makeDevice, Reg, type Device, type PartLive } from './devices';
import { netsOf, type Nets } from './model';
import { findPin, optsOf, partDef, pinsOf } from './parts';
import { Solver } from './solver';
import type { Circuit, CircuitPart, Program } from './types';
import { parseValue, si } from './values';

export interface SimProblem { key: string; ref: string; circuit: string; text: string; serious: boolean }
export interface BoardStatus { key: string; ref: string; circuit: string; state: 'no code' | 'no power' | 'running' | 'stopped'; error?: { message: string; line?: number }; errors?: { message: string; line: number }[]; /** Simulated time since it started, ms. */ time: number }

/** One slice of time, ms: how quickly parts answer each other. */
export const SLICE = 10;
const PWM_CYCLES = 4;

/** Something that sets a node high or low: a board's pin. */
interface Drive { node: number; hi: number; lo: number; ohms: number; mode: 'z' | 'out' | 'up' | 'down'; level: 0 | 1; duty?: number; events: [number, 0 | 1][]; amps: number; servo?: number; tone?: number }

export const firmwareOf = (p: Program, board: string): Firmware => (p.language === 'hex' ? { kind: 'hex', hex: p.code } : p.language === 'python' ? { kind: 'python', code: p.code, board } : p.language === 'verilog' ? { kind: 'verilog', code: p.code, board } : { kind: 'sketch', code: p.code, board });

/** How each kind of board gets its power: the pins, what USB feeds, its regulators, and its own appetite. */
const BOARD_POWER: Record<string, { usb: string; usbAmps: number; core: string; regs: [string, string, number, number, number, number][]; amps: number; low: number; good: number; limits: [string, number][] }> = {
  uno: { usb: '5V', usbAmps: 0.6, core: '5V', regs: [['VIN', '5V', 5, 1.1, 1, 0], ['5V', '3V3', 3.3, 0.3, 0.15, 0]], amps: 0.045, low: 3.4, good: 3.8, limits: [['5V', 6], ['3V3', 4], ['VIN', 20]] },
  nano: { usb: '5V', usbAmps: 0.6, core: '5V', regs: [['VIN', '5V', 5, 1.1, 0.6, 0], ['5V', '3V3', 3.3, 0.3, 0.05, 0]], amps: 0.025, low: 3.4, good: 3.8, limits: [['5V', 6], ['3V3', 4], ['VIN', 20]] },
  esp32: { usb: 'VIN', usbAmps: 0.9, core: '3V3', regs: [['VIN', '3V3', 3.3, 1.0, 0.8, 0]], amps: 0.09, low: 2.8, good: 3.0, limits: [['VIN', 12.5], ['3V3', 3.8]] },
  pico: { usb: 'VBUS', usbAmps: 0.9, core: '3V3', regs: [['VBUS', 'VSYS', 4.8, 0.3, 2, 0], ['VSYS', '3V3', 3.3, 0.1, 0.8, 0.88]], amps: 0.04, low: 2.4, good: 2.7, limits: [['VBUS', 5.8], ['VSYS', 5.8], ['3V3', 3.8]] },
  pi: { usb: '5V', usbAmps: 3, core: '5V', regs: [['5V', '3V3', 3.3, 0.3, 0.8, 0]], amps: 0.7, low: 4.4, good: 4.65, limits: [['5V', 5.8], ['3V3', 3.8]] },
  fpga: { usb: '5V', usbAmps: 0.9, core: '3V3', regs: [['5V', '3V3', 3.3, 0.3, 0.4, 0]], amps: 0.03, low: 2.7, good: 3.0, limits: [['5V', 5.8], ['3V3', 3.8]] },
};
/** The library devices code can talk to: the parts they are, and which of the part's pins each of the code's is for. */
const LIBS: Record<string, { sims: string[]; pins: Record<string, string>; name: string }> = {
  lcd: { sims: ['lcd'], pins: { rs: 'RS', e: 'E', d4: 'D4', d5: 'D5', d6: 'D6', d7: 'D7' }, name: 'a 16 × 2 LCD' },
  'lcd-i2c': { sims: ['lcd-i2c'], pins: { sda: 'SDA', scl: 'SCL' }, name: 'an I²C LCD' }, oled: { sims: ['oled'], pins: { sda: 'SDA', scl: 'SCL' }, name: 'an OLED display' },
  pixels: { sims: ['neopixel'], pins: { din: 'DIN' }, name: 'a NeoPixel strip' }, dht: { sims: ['dht'], pins: { data: 'DATA' }, name: 'a DHT sensor' },
  imu: { sims: ['imu'], pins: { sda: 'SDA', scl: 'SCL' }, name: 'an MPU-6050' }, tof: { sims: ['tof'], pins: { sda: 'SDA', scl: 'SCL' }, name: 'a VL53L0X' },
  radio: { sims: ['nrf24'], pins: { ce: 'CE', csn: 'CSN', sck: 'SCK', mosi: 'MOSI', miso: 'MISO' }, name: 'an nRF24L01 radio' }, ir: { sims: ['ir'], pins: { data: 'OUT' }, name: 'an infrared receiver' },
};
const I2C_ADDR: Record<string, number> = { 'lcd-i2c': 0x27, oled: 0x3c, imu: 0x68, tof: 0x29 };

class Unit {
  readonly s: Solver;
  readonly nets: Nets;
  readonly parts: { key: string; part: CircuitPart; sim: string; dev: Device; live: PartLive; ctl: Record<string, number>; gnd: number }[] = [];
  readonly boards: BoardSim[] = [];
  readonly nodes = new Map<string, number>();
  /** Nodes a signal on this one reaches through resistors. */
  private readonly steppers: { motor: PartLive; driver: PartLive; sign: number }[] = [];
  private readonly nearTo = new Map<number, Set<number>>();
  /** Average volts over the last slice, by node. */
  readonly mean: Float64Array;
  readonly fine: boolean;
  constructor(readonly circuit: Circuit, readonly sim: CircuitSim) {
    this.nets = netsOf(circuit);
    let count = 0;
    const forced = new Set<string>();
    for (const p of circuit.parts) if (partDef(p.type).runs) for (const q of pinsOf(p)) if (q.type === 'power' || q.type === 'ground') forced.add(`${p.ref}.${q.id}`);
    for (const net of this.nets.list) if (net.pins.length > 1 || net.pins.some((e) => forced.has(`${e.part}.${e.pin}`))) this.nodes.set(net.name, count++);
    this.s = new Solver(count);
    this.mean = new Float64Array(count);
    for (const p of circuit.parts) if (p.type === 'resistor' && parseValue(optsOf(p).value) <= 47e3) {
      const a = this.node(p, '1'), b = this.node(p, '2');
      if (a < 0 || b < 0) continue;
      (this.nearTo.get(a) ?? this.nearTo.set(a, new Set()).get(a)!).add(b); (this.nearTo.get(b) ?? this.nearTo.set(b, new Set()).get(b)!).add(a);
    }
    for (const p of circuit.parts) {
      const def = partDef(p.type), key = `${circuit.id}/${p.ref}`;
      if (def.runs) { this.boards.push(new BoardSim(this, p, key, def.runs)); continue; }
      const ctl = (sim.controls[key] ??= Object.fromEntries((CONTROLS[def.sim] ?? []).map((d) => [d.key, d.default]))), live: PartLive = {};
      sim.live.set(key, live);
      const dev = makeDevice(def.sim, { ref: p.ref, o: optsOf(p), n: (pin) => this.node(p, pin), ctl, live, warn: (text, serious) => sim.warn(this, p.ref, text, serious), signal: (n) => this.signal(n), get world() { return sim.world.get(key); } });
      if (dev) this.parts.push({ key, part: p, sim: def.sim, dev, live, ctl, gnd: findPin(p, 'GND') ? this.node(p, 'GND') : -1 });
    }
    // a stepper on a driver chip turns as the chip counts, when each of its coils is on one of the chip's
    for (const m of this.parts) if (m.sim === 'stepper') for (const d of this.parts) if (d.sim === 'a4988') {
      const at = (p: CircuitPart, pin: string) => this.node(p, pin), pair = (x: string, y: string, u: string, v: string) => { const [a, b, p, q] = [at(m.part, x), at(m.part, y), at(d.part, u), at(d.part, v)]; return a < 0 || b < 0 ? 0 : a === p && b === q ? 1 : a === q && b === p ? -1 : 0; };
      const straight = pair('1A', '1B', '1A', '1B') * pair('2A', '2B', '2A', '2B'), crossed = pair('1A', '1B', '2A', '2B') * pair('2A', '2B', '1A', '1B');
      const any = ['1A', '1B', '2A', '2B'].some((x) => ['1A', '1B', '2A', '2B'].some((y) => at(m.part, x) >= 0 && at(m.part, x) === at(d.part, y)));
      if (straight || crossed) this.steppers.push({ motor: m.live, driver: d.live, sign: straight || -crossed });
      else if (any) sim.warn(this, m.part.ref, `${m.part.ref} will only shake: each of its coils (1A with 1B, 2A with 2B) must go to one pair of ${d.part.ref}'s outputs.`);
    }
    this.fine = this.parts.some((p) => p.sim === 'timer555' || p.sim === 'opamp');
  }
  node(p: CircuitPart, pin: string): number {
    const q = findPin(p, pin), net = q && this.nets.of.get(`${p.ref}.${q.id}`);
    return net ? this.nodes.get(net.name) ?? -1 : -1;
  }
  near(node: number): Set<number> { const s = new Set<number>([node]); if (node >= 0) for (const x of this.nearTo.get(node) ?? []) s.add(x); return s; }
  reaches(a: number, b: number) { return a >= 0 && b >= 0 && (a === b || this.near(a).has(b)); }
  signal(node: number): { servo?: number; tone?: number } | null {
    if (node < 0) return null;
    const on = this.near(node);
    for (const b of this.boards) for (const d of b.drives.values()) if ((d.servo !== undefined || d.tone !== undefined) && on.has(d.node)) return d;
    return null;
  }
  /** Which board pins are joined through closed contacts, so a key can be read as soon as its row is driven. */
  joined(): Map<number, number> {
    const root = new Map<number, number>(), find = (x: number): number => { const r = root.get(x) ?? x; return r === x ? x : find(r); };
    for (const p of this.parts) for (const [a, b] of p.dev.links?.() ?? []) if (a >= 0 && b >= 0) { const x = find(a), y = find(b); if (x !== y) root.set(y, x); }
    return new Map([...this.nodes.values()].map((n) => [n, find(n)]));
  }

  /** The voltages over one slice, in pieces wherever a pin changed. */
  electricity(T: number) {
    const { s } = this, drives = this.boards.flatMap((b) => [...b.drives.values()]), P = T / PWM_CYCLES;
    // the chips that count pulses follow every edge
    const watchers = new Map<number, Device[]>();
    for (const p of this.parts) for (const n of p.dev.watch ?? []) if (n >= 0) (watchers.get(n) ?? watchers.set(n, []).get(n)!).push(p.dev);
    if (watchers.size) {
      const edges = drives.flatMap((d) => d.events.map(([t, l]) => ({ t, node: d.node, l }))).sort((a, b) => a.t - b.t);
      for (const e of edges) {
        let wave = [{ node: e.node, l: e.l }];
        for (let hop = 0; wave.length && hop < 12; hop++) {
          const next: { node: number; l: 0 | 1 }[] = [];
          for (const w of wave) for (const dev of watchers.get(w.node) ?? []) dev.edge!(e.t, w.node, w.l, (node, l) => { if (node >= 0) next.push({ node, l }); });
          wave = next;
        }
      }
    }
    const cuts = [0, T], changes = drives.reduce((n, d) => n + d.events.length, 0);
    if (changes > 80) for (let k = 1; k < 24; k++) cuts.push((k * T) / 24);
    for (const d of drives) {
      if (d.duty !== undefined && d.duty > 0.002 && d.duty < 0.998) for (let k = 0; k < PWM_CYCLES; k++) cuts.push(k * P, (k + d.duty) * P);
      else if (changes <= 80) for (const [t] of d.events) cuts.push(Math.min(T, Math.max(0, t)));
    }
    if (this.fine) for (let k = 1; k < 20; k++) cuts.push((k * T) / 20);
    cuts.sort((a, b) => a - b);
    const times = [0];
    for (const t of cuts) if (t - times[times.length - 1] > T / 200 && T - t > T / 200) times.push(t);
    times.push(T);
    this.mean.fill(0);
    for (const d of drives) d.amps = 0;
    const at = new Map<Drive, 0 | 1>();
    for (let k = 0; k + 1 < times.length; k++) {
      const mid = (times[k] + times[k + 1]) / 2;
      s.dt = times[k + 1] - times[k];
      for (const d of drives) {
        let l: 0 | 1 = d.level;
        if (d.duty !== undefined) l = mid % P < d.duty * P ? 1 : 0;
        else if (d.events.length) { l = (1 - d.events[0][1]) as 0 | 1; for (const [t, x] of d.events) { if (t > mid) break; l = x; } }
        at.set(d, l);
      }
      const stamp = () => {
        for (const b of this.boards) b.stamp(s);
        for (const d of drives) { if (d.mode === 'out') s.g(at.get(d) ? d.hi : d.lo, d.node, 1 / d.ohms); else { if (d.mode === 'up') s.g(d.hi, d.node, 1 / 35e3); else if (d.mode === 'down') s.g(d.node, d.lo, 1 / 45e3); s.source(d.node, d.lo, 0.42 * Math.max(0, s.d(d.hi, d.lo)), 1e8); } }
        for (const p of this.parts) p.dev.stamp(s);
      };
      let ok = s.solve(stamp);
      for (let go = 0; go < 8; go++) {
        let changed = false;
        for (const p of this.parts) if (p.dev.logic?.(s)) changed = true;
        if (!changed) break;
        ok = s.solve(stamp);
      }
      if (!ok) this.sim.unsettled++;
      for (const d of drives) if (d.mode === 'out') d.amps += (Math.abs(s.d(at.get(d) ? d.hi : d.lo, d.node)) / d.ohms) * s.dt;
      for (const p of this.parts) p.dev.done?.(s);
      for (let n = 0; n < s.n; n++) this.mean[n] += (s.v[n] * s.dt) / T;
    }
    for (const b of this.boards) b.end(T, s);
    for (const p of this.parts) p.dev.end?.(T, s);
    for (const m of this.steppers) { const w = m.sign * (m.driver.shaft ?? 0), was = m.motor.turned ?? 0; m.motor.rpm = (((w - was) / T) * 30) / Math.PI; m.motor.shaft = m.motor.turned = w; }
  }
}

class BoardSim {
  readonly profile: BoardProfile;
  private readonly power: (typeof BOARD_POWER)[string];
  private readonly regs: Reg[];
  readonly drives = new Map<number, Drive>();
  readonly gnd: number;
  readonly core: number;
  private readonly usb: number;
  private readonly plugged: boolean;
  runtime: Board | null = null;
  loaded = false; on = false; dead = false; private busy = false;
  output: SliceOutput | null = null;
  start = 0;
  serialIn = ''; serialOut = '';
  uses = new Map<number, DeviceUse>();
  data: Record<number, Record<string, unknown>> = {};
  readonly status: BoardStatus;
  readonly live: PartLive = {};
  private levels: Record<number, 0 | 1> = {};
  constructor(readonly unit: Unit, readonly part: CircuitPart, readonly key: string, runs: string) {
    this.profile = profileOf(runs);
    this.power = BOARD_POWER[runs];
    const n = (p: string) => unit.node(part, p);
    this.gnd = n('GND'); this.core = n(this.power.core); this.usb = n(this.power.usb);
    this.plugged = optsOf(part).usb !== 'Not plugged in' && !unit.sim.untethered(unit.circuit);
    this.regs = this.power.regs.map(([a, b, v, drop, max, eff]) => new Reg(n(a), this.gnd, n(b), v, drop, max, eff));
    for (const q of pinsOf(part)) {
      const num = pinNumber(this.profile, [q.id, ...(q.also ?? [])]), node = unit.node(part, q.id);
      if (num !== null && node >= 0 && q.type !== 'power' && q.type !== 'ground') this.drives.set(num, { node, hi: n(this.profile.logic === 5 ? '5V' : '3V3'), lo: this.gnd, ohms: this.profile.pinOhms, mode: 'z', level: 0, events: [], amps: 0 });
    }
    unit.sim.live.set(key, this.live);
    this.status = { key, ref: part.ref, circuit: unit.circuit.id, state: 'no code', time: 0 };
  }
  /** The board pin at a node, or reached from it through a resistor. */
  pinAt(node: number): number | null { for (const [num, d] of this.drives) if (this.unit.reaches(node, d.node)) return num; return null; }
  node(num: number) { return this.drives.get(num)?.node ?? -1; }

  stamp(s: Solver) {
    if (this.plugged) { const v = s.d(this.usb, this.gnd), i = (5.05 - v) / 0.15; if (i > this.power.usbAmps) s.source(this.usb, this.gnd, 5.05, (5.05 - v) / this.power.usbAmps); else if (i > 0) s.source(this.usb, this.gnd, 5.05, 0.15); else s.g(this.usb, this.gnd, 1e-6); }
    for (const r of this.regs) r.stamp(s);
    s.g(this.core, this.gnd, this.power.amps / (this.power.core === '5V' ? 5 : 3.3) + 1e-6);
  }
  end(T: number, s: Solver) {
    const v = s.d(this.core, this.gnd), n = (p: string) => this.unit.node(this.part, p), { ref } = this.part;
    for (const [pin, max] of this.power.limits) { const x = n(pin) < 0 ? 0 : s.d(n(pin), this.gnd); if (!this.dead && x > max) { this.dead = true; this.live.burnt = `${x.toFixed(1)} V on ${pin}.`; this.unit.sim.warn(this.unit, ref, `${ref} is destroyed: ${x.toFixed(1)} V on its ${pin} pin, which takes ${max} V at most.`, true); } }
    const was = this.on;
    this.on = !this.dead && v >= (this.on ? this.power.low : this.power.good);
    if (this.on && !was) this.start = this.unit.sim.time + T * 1000;
    this.live.on = this.on; this.live.volts = v;
    this.live.glow = { ...(this.live.glow ?? {}), on: { c: '#5cff8a', a: this.on ? 1 : 0 } };
    if (was && !this.on && !this.dead) { this.unit.sim.warn(this.unit, ref, `${ref} lost power (${v.toFixed(1)} V) and started again. Something it feeds takes more than it can give: motors need their own supply.`, true); this.restart(); }
    if (this.plugged && s.d(this.usb, this.gnd) < 4.3) this.unit.sim.warn(this.unit, ref, `USB cannot give ${ref} enough current: it is limited to ${this.power.usbAmps * 1000} mA.`);
    if (!this.on) this.unit.sim.quietly(() => { if (!this.dead && this.loaded && this.unit.sim.time > 300) this.unit.sim.warn(this.unit, ref, v > 1 ? `${ref} has only ${v.toFixed(1)} V, too little to run.` : `${ref} has no power. Plug its USB cable in, or wire a battery to ${this.power.regs[0][0]} and GND.`); });
    for (const [num, d] of this.drives) {
      const i = d.amps / T, name = this.profile.pins[num];
      if (d.mode === 'out' && i > this.profile.pinAmps * 1.15) this.unit.sim.warn(this.unit, ref, `${ref} ${name} gives ${si(i, 'A')}, more than the ${this.profile.pinAmps * 1000} mA a pin can. ${i > 0.1 ? 'It is short-circuited, or drives something that needs a transistor or a motor driver.' : 'Use a larger resistor, or a transistor.'}`, i > 0.1);
      const x = s.d(d.node, this.gnd);
      if (this.profile.logic < 4 && x > 3.9 && d.mode !== 'out' && s.tied[d.node] > 1e-4) this.unit.sim.warn(this.unit, ref, `${x.toFixed(1)} V reaches ${ref} ${name}, and this board's pins take 3.3 V at most. Use a voltage divider or a level shifter.`, true);
      if (x < -0.8 && s.tied[d.node] > 1e-4) this.unit.sim.warn(this.unit, ref, `${ref} ${name} is pulled ${(-x).toFixed(1)} V below ground.`, true);
    }
  }

  async load(program: Program | undefined, make: () => Board) {
    if (!program?.code.trim()) return;
    this.runtime = make();
    const r = await this.runtime.load(firmwareOf(program, this.profile.id));
    this.loaded = r.ok;
    this.status.state = r.ok ? 'no power' : 'stopped';
    if (!r.ok) { this.status.errors = r.errors; this.status.error = r.errors[0]; }
    for (const w of r.warnings) this.unit.sim.warn(this.unit, this.part.ref, `${this.part.ref}, line ${w.line}: ${w.message}`);
    this.make = make; this.program = program;
  }
  private make: (() => Board) | null = null;
  private program: Program | undefined;
  private restart() {
    for (const d of this.drives.values()) { d.mode = 'z'; d.events = []; d.duty = d.servo = d.tone = undefined; }
    this.output = null; this.uses.clear(); this.data = {};
    if (!this.make || !this.program || !this.loaded) return;
    this.loaded = false; this.runtime?.dispose();
    void this.load(this.program, this.make);
  }

  /** Runs the code for a slice, with the pins as they were at the end of the last one. */
  async run(T: number, joined: Map<number, number>) {
    if (!this.loaded || !this.on || this.busy || !this.runtime) {
      if (this.loaded) this.status.state = 'no power';
      if (!this.on) for (const d of this.drives.values()) { d.mode = 'z'; d.events = []; d.duty = d.servo = d.tone = undefined; }
      return;
    }
    const { s } = this.unit, p = this.profile, g = s.V(this.gnd), vcc = Math.max(0.1, s.d(this.core, this.gnd)), logic = p.logic === 5 ? vcc : 3.3;
    const input: SliceInput = { until: this.unit.sim.time - this.start + T, drive: {}, volts: {}, echo: {}, data: this.data };
    for (const [num, d] of this.drives) {
      if (d.mode === 'out') continue;
      if (s.tied[d.node] < (d.mode === 'up' ? 1 / 35e3 + 1.5e-7 : 1.5e-7)) continue;
      const v = s.V(d.node) - g;
      this.levels[num] = v > logic * 0.6 ? 1 : v < logic * 0.3 ? 0 : this.levels[num] ?? 0;
      input.drive[num] = this.levels[num];
      if (p.analog.includes(num)) input.volts[num] = this.unit.mean[d.node] - g;
    }
    const groups = new Map<number, number[]>();
    for (const [num, d] of this.drives) { const r = joined.get(d.node) ?? d.node; (groups.get(r) ?? groups.set(r, []).get(r)!).push(num); }
    const multi = [...groups.values()].filter((x) => x.length > 1);
    if (multi.length) input.joined = multi;
    for (const part of this.unit.parts) if (part.sim === 'ultrasonic' && part.live.on && part.gnd === this.gnd) {
      const trig = this.pinAt(this.unit.node(part.part, 'TRIG')), echo = this.pinAt(this.unit.node(part.part, 'ECHO'));
      if (trig !== null && echo !== null) input.echo[echo] = { trig, mm: part.ctl.cm >= 400 ? null : part.ctl.cm * 10 };
    }
    if (this.serialIn) { input.serial = this.serialIn; this.serialIn = ''; }
    const from = this.unit.sim.time - this.start;
    this.busy = true;
    const out = await this.runtime.slice(input);
    this.busy = false;
    this.data = {};
    this.output = out;
    this.status.time = out.now;
    this.status.state = out.stopped ? 'stopped' : 'running';
    if (out.error) this.status.error = out.error;
    for (const w of out.warnings) this.unit.sim.warn(this.unit, this.part.ref, `${this.part.ref}: ${w}`);
    const drawn = new Set((out.edges ?? []).map((e) => e[1]));
    for (const [num, d] of this.drives) {
      const r: PinReport | undefined = out.pins[num];
      d.events = [];
      if (!r) { d.mode = 'z'; continue; }
      d.mode = r.mode === 'output' ? 'out' : r.mode === 'pullup' ? 'up' : r.pull === 'down' ? 'down' : 'z';
      d.servo = r.servo; d.tone = r.tone;
      d.level = r.level;
      d.duty = r.pwm !== undefined ? r.avg : drawn.has(num) ? undefined : r.servo !== undefined ? 0 : r.tone !== undefined ? 0.5 : undefined;
    }
    for (const [t, num, l] of out.edges ?? []) this.drives.get(num)?.events.push([Math.max(0, (t - from) / 1000), l]);
    const led = out.pins[p.led];
    const rgb = p.id === 'fpga' ? [41, 39, 40].map((q) => (out.pins[q]?.mode === 'output' ? 1 - out.pins[q].avg : 0)) : null;
    if (rgb) { const top = Math.max(...rgb); this.live.glow = { ...this.live.glow, rgb: { c: `#${rgb.map((v) => Math.round((top ? v / top : 0) * 255).toString(16).padStart(2, '0')).join('')}`, a: Math.sqrt(top) } }; }
    else if (led) this.live.glow = { ...this.live.glow, led: { c: p.id === 'esp32' ? '#5b9dff' : p.id === 'pico' ? '#5cff8a' : '#ffb400', a: led.mode === 'output' ? Math.sqrt(led.avg) : 0 } };
    if (out.serial) { this.serialOut = (this.serialOut + out.serial).slice(-40_000); this.unit.sim.onSerial?.(this.key, out.serial); }
    for (const u of out.devices ?? []) this.uses.set(u.id, u);
  }
}

export interface SimOptions {
  makeBoard: () => Board;
  /** Set for circuits in a design being tested: nobody holds a USB cable to it. */
  untethered?: (c: Circuit) => boolean;
  controls?: Record<string, Record<string, number>>;
}

export class CircuitSim {
  /** Simulated time, ms. */
  time = 0;
  readonly units: Unit[] = [];
  readonly live = new Map<string, PartLive>();
  /** What the world does to each part, by 'circuit/part'. */
  readonly controls: Record<string, Record<string, number>>;
  /** Motors that turn something outside: the speed it turns at, and the torque they give. */
  readonly world = new Map<string, { speed: number | null; amps: number; tied: number }>();
  readonly problems: SimProblem[] = [];
  unsettled = 0;
  /** What reached a phone paired by Bluetooth, by the module's key. */
  readonly phone = new Map<string, string>();
  onSerial: ((key: string, text: string) => void) | null = null;
  private said = new Set<string>();
  private air: { packets: { from: string; to: string; ch: number; bytes: number[] }[] } = { packets: [] };

  constructor(readonly circuits: Circuit[], private readonly opts: SimOptions) {
    this.controls = opts.controls ?? {};
    for (const c of circuits) this.units.push(new Unit(c, this));
  }
  untethered(c: Circuit) { return !!this.opts.untethered?.(c); }
  async load() {
    await Promise.all(this.boards.map((b) => b.load(b.unit.circuit.code[b.part.ref], this.opts.makeBoard)));
  }
  get boards(): BoardSim[] { return this.units.flatMap((u) => u.boards); }
  dispose() { for (const b of this.boards) b.runtime?.dispose(); }

  warn(u: Unit, ref: string, text: string, serious = false) {
    const id = `${u.circuit.id}|${text.replace(/[\d.]+/g, '#')}`;
    if (this.said.has(id)) return;
    this.said.add(id);
    this.problems.push({ key: `${u.circuit.id}/${ref}`, ref, circuit: u.circuit.id, text, serious });
  }
  quietly(f: () => void) { f(); }

  setControl(key: string, name: string, value: number) { const c = this.controls[key]; if (c) c[name] = value; }
  type(key: string, text: string) { const b = this.boards.find((x) => x.key === key); if (b) b.serialIn += text; }
  phoneSend(key: string, text: string) {
    for (const u of this.units) for (const p of u.parts) if (p.key === key && p.live.on) this.text(u, u.node(p.part, 'TXD'), text, 9600);
    for (const b of this.boards) if (b.key === key) for (const x of b.uses.values()) if (x.lib === 'bt') this.give(b, x.id, 'text', text);
  }
  /** A net's voltage against the circuit's ground, averaged over the last slice. */
  volts(u: Unit, net: string): number | null {
    const n = u.nodes.get(net); if (n === undefined) return null;
    const zero = u.nets.list.filter((q) => q.kind === 'ground').sort((a, b) => b.pins.length - a.pins.length)[0], g = zero && u.nodes.get(zero.name);
    return u.mean[n] - (g === undefined ? 0 : u.mean[g]);
  }

  /** Runs `ms` more, in slices. */
  async step(ms = SLICE) {
    // equal pieces: a motor's current is its average over a whole one
    const pieces = Math.max(1, Math.round(ms / SLICE)), T = ms / pieces;
    for (let k = 0; k < pieces; k++) {
      await Promise.all(this.units.flatMap((u) => { const j = u.joined(); return u.boards.map((b) => b.run(T, j)); }));
      for (const u of this.units) u.electricity(T / 1000);
      this.time += T;
      this.talk();
    }
  }

  private give(b: BoardSim, id: number, key: string, value: unknown) {
    const d = (b.data[id] ??= {});
    if (key === 'text') d.text = String(d.text ?? '') + String(value);
    else if (key === 'packets') d.packets = [...((d.packets as unknown[]) ?? []), value];
    else d[key] = value;
  }

  /** Passes on what the boards said to their displays, sensors and radios, and what those answer. */
  private talk() {
    const radios: { b: BoardSim; u: DeviceUse; conf: { ch: number; rate: number; listen: boolean; pipes: string[] } }[] = [], esps: { b: BoardSim; u: DeviceUse }[] = [], bts: { b: BoardSim; u: DeviceUse }[] = [];
    for (const u of this.units) for (const b of u.boards) {
      if (!b.on) continue;
      if (b.output?.serial && b.profile.id !== 'pi') this.text(u, b.node(b.profile.id === 'esp32' ? 1 : b.profile.id === 'pico' ? -1 : 1), b.output.serial, 0, b);
      for (const use of b.uses.values()) {
        const fresh = b.output?.devices?.includes(use) ? use.sent ?? [] : [];
        if (use.lib === 'espnow') { esps.push({ b, u: use }); continue; }
        if (use.lib === 'bt') { bts.push({ b, u: use }); continue; }
        if (use.lib === 'uart') { for (const t of fresh) this.text(u, b.node(use.pins.tx), String(t), Number((use.show as { baud?: number })?.baud ?? 0), b); continue; }
        if (use.lib === 'i2c') { this.give(b, use.id, 'found', this.onBus(u, b, use).map((p) => I2C_ADDR[p.sim])); for (const p of this.onBus(u, b, use)) if (p.sim === 'imu') this.give(b, use.id, 'imu', imuOf(p.ctl)); continue; }
        const part = this.find(u, b, use);
        if (!part) continue;
        const show = use.show as Record<string, unknown> | undefined;
        if (use.lib === 'lcd' || use.lib === 'lcd-i2c') {
          part.live.text = ((show?.lines as string[]) ?? []).join('\n');
          const contrast = use.lib === 'lcd' && u.node(part.part, 'V0') < 0, back = use.lib === 'lcd' ? u.node(part.part, 'A') >= 0 : show?.back !== false;
          if (contrast) this.warn(u, part.part.ref, `${part.part.ref}: V0 is not connected, so the characters cannot be seen. Join it to GND, or to the middle of a potentiometer.`);
          part.live.glow = { back: { c: use.lib === 'lcd' ? '#9fd136' : '#4f8dff', a: back ? 0.55 : 0.12 } };
          if (use.lib === 'lcd' && u.node(part.part, 'RW') < 0) this.warn(u, part.part.ref, `${part.part.ref}: RW must be joined to GND.`);
        } else if (use.lib === 'oled') part.live.bitmap = String(show?.bitmap ?? '');
        else if (use.lib === 'pixels') { const c = (show?.colors as number[]) ?? []; part.live.glow = Object.fromEntries(c.map((v, i) => [`px${i}`, { c: `#${v.toString(16).padStart(6, '0')}`, a: v ? 1 : 0 }])); part.live.amps = c.reduce((n, v) => n + (((v >> 16) & 255) + ((v >> 8) & 255) + (v & 255)) * (0.02 / 255), 0); }
        else if (use.lib === 'dht') this.give(b, use.id, 'reading', { t: part.ctl.temp, h: part.ctl.humidity });
        else if (use.lib === 'imu') this.give(b, use.id, 'reading', imuOf(part.ctl));
        else if (use.lib === 'tof') this.give(b, use.id, 'reading', { mm: part.ctl.cm >= 200 ? 8190 : part.ctl.cm * 10 });
        else if (use.lib === 'ir') { const k = Math.round(part.ctl.key); this.give(b, use.id, 'key', k); }
        else if (use.lib === 'radio') { const conf = show as never as { ch: number; rate: number; listen: boolean; pipes: string[] }; radios.push({ b, u: use, conf }); this.give(b, use.id, 'found', true); for (const m of fresh as { to: string; bytes: number[] }[]) this.air.packets.push({ from: `${b.key}#${use.id}`, to: m.to, ch: conf.ch * 10 + conf.rate, bytes: m.bytes }); }
        if (['dht', 'imu', 'tof', 'ir', 'lcd-i2c', 'oled'].includes(use.lib)) this.give(b, use.id, 'found', true);
      }
    }
    for (const r of radios) {
      const heard = this.air.packets.filter((m) => m.from !== `${r.b.key}#${r.u.id}` && r.conf.listen && m.ch === r.conf.ch * 10 + r.conf.rate && r.conf.pipes.includes(m.to));
      for (const m of heard) this.give(r.b, r.u.id, 'packets', { pipe: r.conf.pipes.indexOf(m.to), bytes: m.bytes });
      this.give(r.b, r.u.id, 'peers', radios.filter((q) => q !== r && q.conf.listen && q.conf.ch === r.conf.ch && q.conf.rate === r.conf.rate).flatMap((q) => q.conf.pipes));
    }
    this.air.packets = [];
    for (const e of esps) {
      const mine = macOf(this.boards.indexOf(e.b));
      this.give(e.b, e.u.id, 'mac', mine);
      this.give(e.b, e.u.id, 'peers', esps.filter((q) => q.b !== e.b).map((q) => macOf(this.boards.indexOf(q.b))));
      if (e.b.output?.devices?.includes(e.u)) for (const m of (e.u.sent ?? []) as { to: string; bytes: number[] }[]) for (const q of esps) if (q.b !== e.b && (m.to === 'FF:FF:FF:FF:FF:FF' || m.to === macOf(this.boards.indexOf(q.b)))) this.give(q.b, q.u.id, 'packets', { from: mine, bytes: m.bytes });
    }
    for (const x of bts) {
      const conf = x.u.show as { name: string; to?: string }, other = bts.find((q) => q !== x && ((q.u.show as { name: string }).name === conf.to || (q.u.show as { to?: string }).to === conf.name));
      this.give(x.b, x.u.id, 'linked', !!other || !conf.to);
      if (x.b.output?.devices?.includes(x.u)) for (const t of (x.u.sent ?? []) as string[]) { if (other) this.give(other.b, other.u.id, 'text', t); else this.phone.set(x.b.key, ((this.phone.get(x.b.key) ?? '') + t).slice(-20_000)); }
    }
  }

  /** A serial line on a node: to whatever listens there, by wire or by a radio module. */
  private text(u: Unit, node: number, text: string, baud: number, from?: BoardSim) {
    if (node < 0 || !text) return;
    for (const b of u.boards) {
      if (b === from || !b.on) continue;
      if (u.reaches(node, b.node(b.profile.id === 'esp32' ? 3 : 0)) && b.profile.id !== 'pi' && b.profile.id !== 'pico') { b.serialIn += text; continue; }
      for (const use of b.uses.values()) if (use.lib === 'uart' && u.reaches(node, b.node(use.pins.rx))) this.give(b, use.id, 'text', text);
    }
    for (const p of u.parts) {
      if ((p.sim !== 'hc05' && p.sim !== 'hc12') || !p.live.on || !u.reaches(node, u.node(p.part, 'RXD'))) continue;
      if (baud && baud !== 9600) { this.warn(u, p.part.ref, `${p.part.ref} talks at 9600 baud, and the code uses ${baud}, so nothing gets through. Use begin(9600).`); continue; }
      const ch = optsOf(p.part).channel;
      if (p.sim === 'hc05' && ch === 'Phone') { this.phone.set(p.key, ((this.phone.get(p.key) ?? '') + text).slice(-20_000)); continue; }
      for (const v of this.units) for (const q of v.parts) if (q !== p && q.sim === p.sim && q.live.on && optsOf(q.part).channel === ch) this.text(v, v.node(q.part, 'TXD'), text, 9600);
    }
  }

  private onBus(u: Unit, b: BoardSim, use: DeviceUse) { return u.parts.filter((p) => p.sim in I2C_ADDR && p.live.on && u.reaches(b.node(use.pins.sda), u.node(p.part, 'SDA')) && u.reaches(b.node(use.pins.scl), u.node(p.part, 'SCL'))); }

  /** The part a library's device is, if it is wired as the code says; otherwise it says what is wrong. */
  private find(u: Unit, b: BoardSim, use: DeviceUse) {
    const lib = LIBS[use.lib];
    if (!lib) return null;
    const all = u.parts.filter((p) => lib.sims.includes(p.sim)), name = (num: number) => b.profile.pins[num] ?? String(num);
    if (!all.length) { this.warn(u, b.part.ref, `The code of ${b.part.ref} uses ${lib.name}, and there is none in the circuit.`); return null; }
    let best: { p: (typeof all)[number]; wrong: string[] } | null = null;
    for (const p of all) {
      const wrong = Object.entries(lib.pins).filter(([k, pin]) => use.pins[k] !== undefined && !u.reaches(b.node(use.pins[k]), u.node(p.part, pin))).map(([k, pin]) => { const at = u.node(p.part, pin), on = at < 0 ? null : b.pinAt(at); return `${pin} should go to ${name(use.pins[k])}${on !== null ? ` and goes to ${name(on)}` : at < 0 ? ' and is not connected' : ''}`; });
      if (!best || wrong.length < best.wrong.length) best = { p, wrong };
    }
    const { p, wrong } = best!;
    if (wrong.length) { this.warn(u, p.part.ref, `${p.part.ref} is not wired as the code of ${b.part.ref} says: ${wrong.join('; ')}.`); return null; }
    if (!p.live.on) { if (this.time > 200 && !p.live.burnt) this.warn(u, p.part.ref, `${p.part.ref} does not answer: it has no power.`); return null; }
    const gnd = u.node(p.part, p.sim === 'lcd' ? 'VSS' : 'GND');
    if (gnd !== b.gnd) { this.warn(u, p.part.ref, `${p.part.ref} and ${b.part.ref} do not share a ground, so they cannot understand each other. Join their GND pins.`); return null; }
    if (use.addr !== undefined && I2C_ADDR[p.sim] !== undefined && use.addr !== I2C_ADDR[p.sim]) { this.warn(u, p.part.ref, `${p.part.ref} answers at address 0x${I2C_ADDR[p.sim].toString(16).toUpperCase()}, and the code uses 0x${use.addr.toString(16).toUpperCase()}.`); return null; }
    return p;
  }
}
export const macOf = (i: number) => `24:6F:28:00:00:${(i + 1).toString(16).toUpperCase().padStart(2, '0')}`;
/** What a motion sensor reads at an angle: g on each axis, and °/s. */
export function imuOf(c: Record<string, number>) {
  const p = (c.pitch * Math.PI) / 180, r = (c.roll * Math.PI) / 180;
  return { ax: -Math.sin(p) + (c.ax ?? 0), ay: Math.sin(r) * Math.cos(p) + (c.ay ?? 0), az: Math.cos(r) * Math.cos(p) + (c.az ?? 0), gx: c.gx ?? 0, gy: c.gy ?? 0, gz: c.spin ?? 0, t: 25 };
}
