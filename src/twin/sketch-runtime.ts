/**
 * Runs a translated Arduino sketch in simulated time, with the Arduino API on
 * the pins of its board. Time only moves when the sketch waits (delay), does I/O
 * (each call costs about what it does on the board) or goes round a loop.
 *
 * The scheduler works a slice at a time: it resumes the sketch, and the sketch
 * parks itself when its clock reaches the end of the slice. Inputs are fixed
 * for the slice, so a slice of a few milliseconds is the twin's reaction time.
 */
import { translateSketch, type Translation } from './translate';
import type { BoardRuntime, DeviceUse, LoadResult, PinMode, PinReport, SliceInput, SliceOutput } from './protocol';
import { profileOf, type BoardProfile } from './profiles';
import { Ref, format, fromBytes, sizeOfValue, textOf, toBytes, typed, type Field, type Struct } from './bytes';
import { SerialPort, sketchLibs, type LibHost } from './sketch-libs';

/** Time each call takes on a 16 MHz Uno, ms. */
const COST_16MHZ = { digitalWrite: 0.004, digitalRead: 0.004, analogRead: 0.112, analogWrite: 0.008, loop: 0.004, tick: 0.001, call: 0.002 };
/** Servo pulse limits of the Arduino Servo library, µs. */
const SERVO_MIN = 544, SERVO_MAX = 2400;

/** A float or a char on its way to print(), which prints them differently from an int. */
class FloatBox {
  constructor(readonly v: number) {}
  toString() { return this.v.toFixed(2); }
  valueOf() { return this.v; }
}
class CharBox {
  constructor(readonly v: number) {}
  toString() { return String.fromCharCode(this.v & 0xff); }
}

interface Pin {
  mode: PinMode;
  /** Output value, 0 to 1 (PWM as a fraction). */
  out: number;
  /** Simulated time of the last change, and the integral of out since the slice started. */
  since: number;
  acc: number;
  rises: number;
  pwm?: number;
  servo?: number;
  tone?: number;
}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => (...a: unknown[]) => Promise<unknown>;

/** Where line 1 of the sketch is in the generated function's stack traces. */
let lineOffset: number | null = null;

/** The line of the innermost generated-code frame in a stack: V8 says <anonymous>:L:C, Firefox and Safari say Function:L:C. */
function generatedLine(stack: string): number | null {
  const m = /<anonymous>:(\d+):\d+/.exec(stack) ?? /> (?:Function|eval):(\d+):\d+/.exec(stack) ?? /\bFunction:(\d+):\d+/.exec(stack);
  return m ? Number(m[1]) : null;
}

function stackLine(e: unknown): number | undefined {
  const at = generatedLine(e instanceof Error ? e.stack ?? '' : '');
  if (at === null || lineOffset === null) return undefined;
  const line = at - lineOffset;
  return line >= 1 ? line : undefined;
}

const HEAD = 'return async function __sketch() {\n';
type Routine = () => Promise<void>;
type Sketch = () => Promise<[Routine | null, Routine | null]>;
function compile(js: string, names: string[]): (...api: unknown[]) => Sketch {
  const body = `${HEAD}${js}\n;return [typeof setup === 'function' ? setup : null, typeof loop === 'function' ? loop : null];\n}`;
  return new Function(...names, body) as never;
}

/** Finds the line offset with a function laid out the same way that makes an error on its line 1. */
function findLineOffset() {
  if (lineOffset !== null) return;
  try {
    const make = new Function(`${HEAD.replace('async ', '')}return new Error('probe');\n}`) as (...a: unknown[]) => () => Error;
    const at = generatedLine(make()().stack ?? '');
    lineOffset = at === null ? 0 : at - 1;
  } catch {
    lineOffset = 0;
  }
}

/** Arduino's String(value, base) and String(float, decimals). */
function arduinoString(v: unknown = '', fmt?: number): string {
  if (typeof v === 'number' && fmt !== undefined) {
    if (Number.isInteger(v) && [2, 8, 16].includes(fmt)) return (v >>> 0).toString(fmt).toUpperCase();
    if (!Number.isInteger(v) || fmt < 10) return v.toFixed(fmt);
  }
  if (v instanceof FloatBox) return v.v.toFixed(2);
  if (v instanceof CharBox) return String.fromCharCode(v.v);
  if (Array.isArray(v) || v instanceof Ref) return textOf(v);
  return String(v);
}

function printable(v: unknown, fmt?: number): string {
  if (v instanceof FloatBox) return v.v.toFixed(fmt ?? 2);
  if (v instanceof CharBox) return String.fromCharCode(v.v & 0xff);
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') {
    if (fmt === 16 || fmt === 8 || fmt === 2) return (Math.trunc(v) >>> 0).toString(fmt).toUpperCase();
    if (Number.isInteger(v)) return String(v);
    if (!Number.isFinite(v)) return Number.isNaN(v) ? 'nan' : 'inf';
    return v.toFixed(fmt === undefined || fmt === 10 ? 2 : fmt);
  }
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) {
    // a char array prints up to its terminating 0
    const end = v.findIndex((c) => !c);
    return (end < 0 ? v : v.slice(0, end)).map((c) => String.fromCharCode(Number(c) & 0xff)).join('');
  }
  return String(v);
}

/** int a[3][2] = {} → nested arrays filled with a value, or with a new object each (Servo s[2]). */
function makeArray(dims: number[], fill: unknown, store?: string): unknown[] {
  const [n, ...rest] = dims;
  const a = Array.from({ length: Math.max(0, Math.trunc(Number(n)) || 0) }, () =>
    rest.length ? makeArray(rest, fill, store) : typeof fill === 'function' ? (fill as () => unknown)() : fill);
  return store ? typed(a, store) : a;
}

/** A struct: a class whose fields start at zero, or at the values given in order. */
function makeStruct(fields: Field[], classes: Record<string, new () => unknown>, starts: Record<string, () => unknown>) {
  return class {
    [k: string]: unknown;
    constructor(values?: unknown[]) {
      Object.defineProperty(this, '__fields', { value: fields, enumerable: false });
      fields.forEach(([name, store, dims, cls], i) => {
        const zero = () => (cls ? new classes[cls]() : store === 'string' ? '' : store === 'bool' ? false : 0);
        let v = starts[name] ? starts[name]() : dims?.length ? makeArray(dims, zero, store) : zero();
        const given = values?.[i];
        if (given !== undefined) {
          if (cls && Array.isArray(given) && !dims?.length) v = new (classes[cls] as new (x: unknown[]) => unknown)(given);
          else if (Array.isArray(v) && (typeof given === 'string' || Array.isArray(given))) { const g = typeof given === 'string' ? toBytes(given) : given; for (let k = 0; k < (v as unknown[]).length && k < g.length; k++) (v as unknown[])[k] = g[k]; }
          else v = given;
        }
        this[name] = v;
      });
    }
  };
}
const copyOf = (v: unknown): unknown => {
  if (Array.isArray(v)) { const s = (v as { __s?: string }).__s, a = v.map(copyOf); return s ? typed(a, s) : a; }
  if (v && typeof v === 'object' && !(v instanceof Ref) && !(v instanceof FloatBox) && !(v instanceof CharBox)) { const o = Object.create(Object.getPrototypeOf(v)); if ('__fields' in v) Object.defineProperty(o, '__fields', { value: (v as Struct).__fields, enumerable: false }); for (const [k, x] of Object.entries(v)) o[k] = copyOf(x); return o; }
  return v;
};

/**
 * Arduino String methods that JavaScript strings lack. Patched onto
 * String.prototype, so only call this in a realm that runs nothing else: the
 * board worker, or a test.
 */
export function installStringMethods(proto: Record<string, unknown> = String.prototype as never) {
  const methods: Record<string, (this: string, ...a: never[]) => unknown> = {
    toInt() { const m = /^\s*[+-]?\d+/.exec(this); return m ? wrapInt(32, true)(Number(m[0])) : 0; },
    toFloat() { const n = parseFloat(this); return Number.isFinite(n) ? n : 0; },
    toDouble() { const n = parseFloat(this); return Number.isFinite(n) ? n : 0; },
    equals(o: string) { return this === String(o); },
    equalsIgnoreCase(o: string) { return this.toLowerCase() === String(o).toLowerCase(); },
    compareTo(o: string) { return this < String(o) ? -1 : this > String(o) ? 1 : 0; },
    // the translator renames charAt and concat, which mean something else on a JavaScript string
    __charAt(i: number) { return this.charCodeAt(i) || 0; },
    // `if (s[0] == 'x')` compares codes, so a letter of a string is asked for by its code
    __concat(o: unknown) { return String(this) + printable(o); },
    setCharAt(i: number, c: number | string) {
      const ch = typeof c === 'number' ? String.fromCharCode(c) : String(c)[0] ?? '';
      return i < 0 || i >= this.length ? String(this) : this.slice(0, i) + ch + this.slice(i + 1);
    },
    remove(i: number, n?: number) { return this.slice(0, i) + (n === undefined ? '' : this.slice(i + n)); },
    c_str() { return String(this); },
  };
  for (const [name, fn] of Object.entries(methods)) {
    Object.defineProperty(proto, name, { value: fn, configurable: true, writable: true, enumerable: false });
  }
}

const wrapInt = (bits: number, signed: boolean) => (v: unknown): number => {
  let n = typeof v === 'boolean' ? (v ? 1 : 0) : Number(v instanceof FloatBox ? v.v : v instanceof CharBox ? v.v : v);
  if (!Number.isFinite(n)) n = 0;
  n = Math.trunc(n);
  const span = 2 ** bits;
  n = ((n % span) + span) % span;
  return signed && n >= span / 2 ? n - span : n;
};

export class SketchRuntime implements BoardRuntime {
  private translation: Translation | null = null;
  private now = 0;
  private sliceStart = 0;
  private sliceEnd = 0;
  private readonly profile: BoardProfile;
  private pins: Pin[];
  private readonly cost: typeof COST_16MHZ;
  private edges: [number, number, 0 | 1][] = [];
  private devices: DeviceUse[] = [];
  private boxes = new Map<number, Record<string, unknown>>();
  private ports: SerialPort[] = [];
  private groups = new Map<number, number[]>();
  private calls: (() => unknown)[] = [];
  private input: SliceInput = { until: 0, drive: {}, volts: {}, echo: {} };
  private serialOut = '';
  private readonly usb = new SerialPort('Serial', (t) => { this.serialOut += t; });
  private warnings = new Set<string>();
  private newWarnings: string[] = [];
  private error: SliceOutput['error'];
  private stopped = false;
  private started = false;
  private wake: (() => void) | null = null;
  private parkedSignal: (() => void) | null = null;
  private ticks = 0;
  private seed = 1;
  /** When each trigger pin last finished a pulse, for the ultrasonic echo. */
  private trigAt = new Map<number, number>();
  private interrupts = new Map<number, { fn: () => unknown; mode: number }>();
  private interruptsOn = true;
  private lastLevels: Array<0 | 1> = [];
  private servos = new Set<number>();
  private inIsr = false;
  private adcBits = 10;
  private pwmBits = 8;
  /** Pins the sketch has called pinMode on. */
  private configured = new Set<number>();

  constructor(private readonly code: string, board = 'uno') {
    const p = profileOf(board);
    this.profile = { ...p };
    this.pins = Array.from({ length: Math.max(...Object.keys(p.pins).map(Number)) + 1 }, () => ({ mode: 'input' as PinMode, out: 0, since: 0, acc: 0, rises: 0 }));
    this.cost = Object.fromEntries(Object.entries(COST_16MHZ).map(([k, v]) => [k, v / p.speed])) as typeof COST_16MHZ;
    this.adcBits = Math.round(Math.log2(p.adcMax + 1)) || 10;
    this.api = this.makeApi();
    this.names = Object.keys(this.api).filter((n) => n !== '__deliver');
  }
  private readonly names: string[];

  load(): LoadResult {
    findLineOffset();
    const t = translateSketch(this.code, { int32: this.profile.int32, board: this.profile.id });
    this.translation = t;
    if (t.errors.length) return { ok: false, errors: t.errors, warnings: t.warnings };
    try {
      compile(t.js, this.names);
    } catch (e) {
      return { ok: false, errors: [this.syntaxError(t, e)], warnings: t.warnings };
    }
    return { ok: true, errors: [], warnings: t.warnings };
  }

  /** Finds which function a syntax error is in by compiling each one alone. */
  private syntaxError(t: Translation, e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    const lines = t.js.split('\n');
    for (const f of t.functions) {
      try {
        new AsyncFunction(lines.slice(f.from - 1, f.to).join('\n'));
      } catch {
        return { line: f.from, message: `${message} (in ${f.name}(), lines ${f.from} to ${f.to})` };
      }
    }
    return { line: 1, message };
  }

  // ---------------------------------------------------------------- the scheduler

  async slice(input: SliceInput): Promise<SliceOutput> {
    this.input = input;
    if (input.serial) this.usb.inp += input.serial;
    for (const [id, d] of Object.entries(input.data ?? {})) {
      const box = this.inbox(Number(id));
      for (const [k, v] of Object.entries(d as Record<string, unknown>)) box[k] = k === 'text' ? String(box.text ?? '') + String(v) : k === 'packets' ? [...((box.packets as unknown[]) ?? []), ...(v as unknown[])].slice(-32) : v;
    }
    for (const p of this.ports) p.pull();
    this.groups = new Map((input.joined ?? []).flatMap((g) => g.map((n) => [n, g] as const)));
    this.edges = [];
    for (const d of this.devices) d.sent = undefined;
    this.sliceStart = this.now;
    this.sliceEnd = Math.max(input.until, this.now);
    for (const p of this.pins) {
      p.acc = 0;
      p.rises = 0;
      p.since = this.now;
    }
    this.newWarnings = [];
    if (!this.stopped && this.translation && !this.translation.errors.length) {
      const parked = new Promise<void>((r) => { this.parkedSignal = r; });
      if (!this.started) {
        this.started = true;
        this.main().finally(() => this.parkedSignal?.());
        await parked;
      } else {
        await this.runInterrupts();
        await this.runCallbacks();
        const w = this.wake;
        this.wake = null;
        if (w && !this.stopped) {
          w();
          await parked;
        }
      }
    }
    if (this.now < this.sliceEnd) this.now = this.sliceEnd;
    // the levels the next slice's interrupts compare against
    this.lastLevels = this.pins.map((_, i) => this.level(i));
    const span = Math.max(1e-9, this.now - this.sliceStart);
    const pins: Record<number, PinReport> = {};
    this.pins.forEach((p, i) => {
      if (!(i in this.profile.pins)) return;
      const acc = p.acc + p.out * (this.now - Math.max(p.since, this.sliceStart));
      pins[i] = {
        mode: p.mode, level: this.level(i), avg: Math.min(1, Math.max(0, acc / span)), rises: p.rises,
        ...(p.pwm !== undefined ? { pwm: p.pwm } : {}),
        ...(p.servo !== undefined ? { servo: p.servo } : {}),
        ...(p.tone !== undefined ? { tone: p.tone } : {}),
      };
    });
    const out: SliceOutput = { now: this.now, pins, serial: this.serialOut, warnings: this.newWarnings, ...(this.error ? { error: this.error } : {}), ...(this.stopped ? { stopped: true } : {}), ...(this.edges.length ? { edges: this.edges } : {}), ...(this.devices.length ? { devices: this.devices.map((d) => ({ ...d })) } : {}) };
    this.serialOut = '';
    return out;
  }

  /** Stops the sketch until the next slice. */
  private park(): Promise<void> {
    return new Promise((resolve) => {
      this.wake = resolve;
      const s = this.parkedSignal;
      this.parkedSignal = null;
      s?.();
    });
  }

  private async sleepUntil(t: number) {
    if (this.inIsr) {
      // an interrupt handler runs to the end before the sketch carries on
      this.now = Math.max(this.now, t);
      return;
    }
    while (t > this.sliceEnd) {
      this.now = Math.max(this.now, this.sliceEnd);
      await this.park();
    }
    this.now = Math.max(this.now, t);
  }

  private async main() {
    const t = this.translation!;
    try {
      const make = compile(t.js, this.names);
      const sketch = make(...this.names.map((name) => this.api[name]));
      const [setup, loop] = await sketch();
      await setup?.();
      if (!loop) { this.stopped = true; return; }
      for (;;) {
        await loop();
        this.now += this.cost.loop;
        if (this.now >= this.sliceEnd) await this.park();
      }
    } catch (e) {
      this.error = { message: e instanceof Error ? e.message : String(e), line: stackLine(e) };
      this.stopped = true;
    }
  }

  /** Runs the handlers of interrupts whose pin changed between slices (or, for LOW, is low). */
  private async runInterrupts() {
    if (!this.interrupts.size || !this.interruptsOn) return;
    for (const [pin, isr] of this.interrupts) {
      const was = this.lastLevels[pin] ?? this.level(pin);
      const now = this.level(pin);
      const fire = isr.mode === 0 ? now === 0
        : was !== now && (isr.mode === 1 || (isr.mode === 3 && now === 1) || (isr.mode === 2 && now === 0));
      if (!fire) continue;
      this.inIsr = true;
      try {
        await isr.fn();
      } catch (e) {
        this.error = { message: e instanceof Error ? e.message : String(e), line: stackLine(e) };
        this.stopped = true;
      } finally {
        this.inIsr = false;
      }
    }
  }

  /** Runs what a library's news calls: messages that came by ESP-NOW, and whether one was heard. */
  private async runCallbacks() {
    (this.api.__deliver as () => void)();
    while (this.calls.length && !this.stopped) {
      this.inIsr = true;
      try { await this.calls.shift()!(); } catch (e) { this.error = { message: e instanceof Error ? e.message : String(e), line: stackLine(e) }; this.stopped = true; } finally { this.inIsr = false; }
    }
  }
  private inbox(id: number) { let b = this.boxes.get(id); if (!b) this.boxes.set(id, (b = {})); return b; }

  // ---------------------------------------------------------------- pins
  private name(i: number) { return this.profile.pins[i] ?? String(i); }

  private warn(text: string) {
    if (this.warnings.has(text)) return;
    this.warnings.add(text);
    this.newWarnings.push(text);
  }

  private checkPin(p: unknown, what: string): number {
    const n = Number(p);
    if (!Number.isInteger(n) || !(n in this.profile.pins)) throw new Error(`${what}(${String(p)}): ${this.profile.id === 'uno' ? 'an Uno has pins 0 to 13 and A0 to A5' : `${this.profile.name} has no such pin. It has ${Object.values(this.profile.pins).join(', ')}`}.`);
    return n;
  }

  private setOut(i: number, v: number) {
    const p = this.pins[i];
    p.acc += p.out * (this.now - Math.max(p.since, this.sliceStart));
    p.since = this.now;
    if (v >= 0.5 && p.out < 0.5) p.rises++;
    if (p.pwm === undefined && p.tone === undefined && p.servo === undefined && p.mode === 'output' && (v >= 0.5) !== (p.out >= 0.5) && this.edges.length < 6000) this.edges.push([this.now, i, v >= 0.5 ? 1 : 0]);
    p.out = v;
  }

  private level(i: number): 0 | 1 {
    const p = this.pins[i];
    if (p.mode === 'output') return p.out >= 0.5 ? 1 : 0;
    // joined to a pin this board is driving itself, through a wire or a key
    for (const j of this.groups.get(i) ?? []) if (j !== i && this.pins[j]?.mode === 'output' && this.pins[j].pwm === undefined) return this.pins[j].out >= 0.5 ? 1 : 0;
    const echo = this.input.echo[i];
    if (echo) return 0;
    const driven = this.input.drive[i];
    if (driven !== undefined) return driven;
    if (this.input.volts[i] !== undefined) return this.input.volts[i] > this.profile.logic / 2 ? 1 : 0;
    if (p.mode === 'pullup') return 1;
    return 0;
  }

  private serialWrite(port: SerialPort, text: string) {
    if (!port.baud) {
      this.warn(`${port.name}.print was called before ${port.name}.begin(), so nothing was sent.`);
      return;
    }
    // the transmit buffer holds 64 characters; past that, print waits for the line
    const charMs = 10000 / port.baud;
    port.free = Math.max(port.free, this.now) + text.length * charMs;
    const wait = port.free - this.now - 64 * charMs;
    if (wait > 0) this.now += wait;
    port.send(text);
  }

  // ---------------------------------------------------------------- the Arduino API

  private readonly api: Record<string, unknown>;
  private makeApi(): Record<string, unknown> {
    const rt = this, COST = this.cost, INTERRUPT_PINS = this.profile.interrupts === 'all' ? null : this.profile.interrupts;
    const pinModeOf = (m: unknown): PinMode => (m === 2 ? 'pullup' : m === 1 ? 'output' : 'input');
    const rand = () => {
      // xorshift, so runs repeat exactly
      let x = rt.seed || 1;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      rt.seed = x >>> 0;
      return rt.seed / 4294967296;
    };
    const readSerialUntil = async (port: SerialPort, stop: (s: string) => boolean): Promise<string> => {
      const end = rt.now + port.timeout;
      for (;;) {
        if (stop(port.inp)) break;
        if (rt.now >= end) break;
        await rt.sleepUntil(Math.min(end, rt.sliceEnd + 1e-6));
      }
      return '';
    };
    class Servo {
      private pin = -1;
      private angle = 90;
      private min = SERVO_MIN;
      private max = SERVO_MAX;
      attach(pin: number, min = SERVO_MIN, max = SERVO_MAX) {
        this.pin = rt.checkPin(pin, 'Servo.attach');
        this.min = min;
        this.max = max;
        rt.servos.add(this.pin);
        rt.pins[this.pin].mode = 'output';
        return 1;
      }
      detach() {
        if (this.pin < 0) return;
        rt.pins[this.pin].servo = undefined;
        rt.servos.delete(this.pin);
        rt.setOut(this.pin, 0);
        this.pin = -1;
      }
      attached() { return this.pin >= 0; }
      write(v: number) {
        const n = Number(v);
        if (n >= SERVO_MIN) return this.writeMicroseconds(n);
        this.angle = Math.min(180, Math.max(0, Math.trunc(n)));
        this.out();
      }
      writeMicroseconds(us: number) {
        const u = Math.min(this.max, Math.max(this.min, Number(us)));
        this.angle = ((u - this.min) / (this.max - this.min)) * 180;
        this.out();
      }
      read() { return Math.round(this.angle); }
      readMicroseconds() { return Math.round(this.min + (this.angle / 180) * (this.max - this.min)); }
      private out() {
        if (this.pin < 0) { rt.warn('Servo.write was called before attach(), so the servo did not move.'); return; }
        rt.now += COST.call;
        const p = rt.pins[this.pin];
        p.servo = this.angle;
        rt.setOut(this.pin, this.readMicroseconds() / 20000);
      }
    }
    const serialCalls = (port: SerialPort) => ({
      begin(baud: number) { port.baud = Number(baud) || 9600; },
      end() { port.baud = 0; },
      print(v: unknown, fmt?: number) { const s = printable(v, fmt); rt.serialWrite(port, s); return s.length; },
      println(v: unknown = '', fmt?: number) { const s = `${printable(v, fmt)}\r\n`; rt.serialWrite(port, s); return s.length; },
      write(v: unknown) {
        const s = typeof v === 'number' ? String.fromCharCode(v & 0xff) : printable(v);
        rt.serialWrite(port, s);
        return s.length;
      },
      available() { return port.inp.length; },
      availableForWrite() { return 64; },
      read() {
        if (!port.inp.length) return -1;
        const c = port.inp.charCodeAt(0);
        port.inp = port.inp.slice(1);
        return c;
      },
      peek() { return port.inp.length ? port.inp.charCodeAt(0) : -1; },
      setTimeout(ms: number) { port.timeout = Number(ms); },
      async flush() {
        if (port.free > rt.now) await rt.sleepUntil(port.free);
      },
      async readString() {
        await readSerialUntil(port, () => false);
        const s = port.inp;
        port.inp = '';
        return s;
      },
      async readStringUntil(stop: number | string) {
        const ch = typeof stop === 'number' ? String.fromCharCode(stop) : String(stop);
        await readSerialUntil(port, (s) => s.includes(ch));
        const at = port.inp.indexOf(ch);
        const s = at >= 0 ? port.inp.slice(0, at) : port.inp;
        port.inp = at >= 0 ? port.inp.slice(at + 1) : '';
        return s;
      },
      async parseInt() {
        await readSerialUntil(port, (s) => /-?\d+\D/.test(s));
        const m = /^\D*?(-?\d+)/.exec(port.inp);
        if (!m) { port.inp = port.inp.replace(/^\D+/, ''); return 0; }
        port.inp = port.inp.slice(m.index + m[0].length);
        return Number(m[1]);
      },
      async readBytes(buf: unknown[], n: number) {
        await readSerialUntil(port, (s) => s.length >= n);
        const s = port.inp.slice(0, n);
        port.inp = port.inp.slice(s.length);
        for (let j = 0; j < s.length && j < buf.length; j++) buf[j] = s.charCodeAt(j);
        return s.length;
      },
      async readBytesUntil(stop: number | string, buf: unknown[], n: number) {
        const ch = typeof stop === 'number' ? String.fromCharCode(stop) : String(stop);
        await readSerialUntil(port, (s) => s.includes(ch) || s.length >= n);
        const at = port.inp.indexOf(ch);
        const s = port.inp.slice(0, at >= 0 ? Math.min(at, n) : n);
        port.inp = port.inp.slice(s.length + (at === s.length ? 1 : 0));
        for (let j = 0; j < s.length && j < buf.length; j++) buf[j] = s.charCodeAt(j);
        return s.length;
      },
      async find(target: string) {
        const t = String(target);
        await readSerialUntil(port, (s) => s.includes(t));
        const at = port.inp.indexOf(t);
        port.inp = at >= 0 ? port.inp.slice(at + t.length) : '';
        return at >= 0;
      },
      async findUntil(target: string, term: string) {
        const t = String(target), e = String(term);
        await readSerialUntil(port, (s) => s.includes(t) || s.includes(e));
        const at = port.inp.indexOf(t), end = port.inp.indexOf(e);
        const found = at >= 0 && (end < 0 || at < end);
        port.inp = found ? port.inp.slice(at + t.length) : end >= 0 ? port.inp.slice(end + e.length) : '';
        return found;
      },
      async parseFloat() {
        await readSerialUntil(port, (s) => /-?\d+(\.\d+)?[^\d.]/.test(s));
        const m = /^[^\d-]*?(-?\d+(?:\.\d+)?)/.exec(port.inp);
        if (!m) return 0;
        port.inp = port.inp.slice(m.index + m[0].length);
        return Number(m[1]);
      },
          printf(f: string, ...a: unknown[]) { const s = format(textOf(f), a); rt.serialWrite(port, s); return s.length; },
      setDebugOutput() {}, setRxBufferSize() {},
    });
    const serial = serialCalls(this.usb);
    const host: LibHost = {
      profile: rt.profile, now: () => rt.now, wait: (t) => rt.sleepUntil(t), turn: () => rt.sleepUntil(rt.sliceEnd + 1e-6), pin: (p, what) => rt.checkPin(p, what), warn: (t) => rt.warn(t),
      use(lib, pins, addr) { const u: DeviceUse = { id: rt.devices.length + 1, lib, pins, ...(addr !== undefined ? { addr } : {}) }; rt.devices.push(u); return u; },
      inbox: (id) => rt.inbox(id), show: (v, f) => printable(v, f),
      set(i, l) { rt.pins[i].mode = 'output'; rt.pins[i].pwm = undefined; rt.now += COST.digitalWrite; rt.setOut(i, l); }, read: (i) => rt.level(i), mode(i, m) { rt.configured.add(i); rt.pins[i].mode = m; },
      ping(trig, echo) { const e = rt.input.echo[echo]; return e && e.trig === trig ? e.mm : null; },
      serial(port) { rt.ports.push(port); return serialCalls(port); }, callback(fn, ...a) { rt.calls.push(() => fn(...a)); },
    };
    const api: Record<string, unknown> = {
      HIGH: 1, LOW: 0, INPUT: 0, OUTPUT: 1, INPUT_PULLUP: 2, INPUT_PULLDOWN: 0, LED_BUILTIN: rt.profile.led, MSBFIRST: 1, LSBFIRST: 0,
      ...Object.fromEntries(rt.profile.a.map((n, i) => [`A${i}`, n])), ...(rt.profile.id === 'esp32' ? { T0: 4 } : { SDA: rt.profile.i2c[0], SCL: rt.profile.i2c[1] }),
      ...(rt.profile.int32 ? {} : { D0: 0, D1: 1 }),
      CHANGE: 1, FALLING: 2, RISING: 3, DEC: 10, HEX: 16, OCT: 8, BIN: 2,
      PI: Math.PI, HALF_PI: Math.PI / 2, TWO_PI: Math.PI * 2, DEG_TO_RAD: Math.PI / 180, RAD_TO_DEG: 180 / Math.PI, EULER: Math.E,
      DEFAULT: 1, EXTERNAL: 0, INTERNAL: 3,
      pinMode(pin: number, mode: number) {
        const i = rt.checkPin(pin, 'pinMode');
        rt.configured.add(i);
        rt.pins[i].mode = pinModeOf(mode);
        if (rt.pins[i].mode === 'output' && rt.profile.inputOnly?.includes(i)) { rt.warn(`${rt.name(i)} can only be an input on ${rt.profile.name}.`); rt.pins[i].mode = 'input'; }
        if (rt.pins[i].mode !== 'output') rt.setOut(i, 0);
        rt.now += COST.call;
      },
      digitalWrite(pin: number, v: unknown) {
        const i = rt.checkPin(pin, 'digitalWrite');
        const on = Number(v) ? 1 : 0;
        const p = rt.pins[i];
        rt.now += COST.digitalWrite;
        if (p.mode !== 'output') {
          // on an input, digitalWrite turns the pull-up on or off
          p.mode = on ? 'pullup' : 'input';
          if (on && !rt.configured.has(i)) {
            rt.warn(`digitalWrite(${rt.name(i)}, HIGH) before pinMode(${i}, OUTPUT) only turns the pin's pull-up on, so an LED on it glows dimly and a motor driver may not switch.`);
          }
          return;
        }
        p.pwm = undefined;
        p.tone = undefined;
        // a falling edge ends a trigger pulse, for an ultrasonic sensor
        if (on === 0 && p.out >= 0.5) rt.trigAt.set(i, rt.now);
        rt.setOut(i, on);
      },
      digitalRead(pin: number) {
        const i = rt.checkPin(pin, 'digitalRead');
        rt.now += COST.digitalRead;
        const p = rt.pins[i];
        if (p.mode === 'input' && rt.input.drive[i] === undefined && rt.input.volts[i] === undefined && !rt.input.echo[i]) {
          rt.warn(`${rt.name(i)} is an input with no pull-up and nothing driving it, so it reads at random on a real board. For a switch to ground, use pinMode(${i}, INPUT_PULLUP).`);
        }
        return rt.level(i);
      },
      analogRead(pin: number) {
        const pr = rt.profile, n = Number(pin), ch = !pr.int32 && n < 14 ? n + 14 : n, top = 2 ** rt.adcBits - 1;
        if (!pr.analog.includes(ch)) throw new Error(`analogRead(${String(pin)}): ${pr.id === 'uno' ? 'an Uno has analog inputs A0 to A5' : `${pr.name} can only measure on ${pr.analog.map((x) => pr.pins[x]).join(', ')}`}.`);
        rt.now += COST.analogRead;
        const v = rt.input.volts[ch];
        if (v === undefined) {
          rt.warn(`${rt.name(ch)} has nothing connected, so analogRead gives noise.`);
          return Math.round((300 + rand() * 400) * (top / 1023));
        }
        return Math.max(0, Math.min(top, Math.round((v / pr.vref) * top)));
      },
      analogWrite(pin: number, value: number) {
        const i = rt.checkPin(pin, 'analogWrite');
        const v = Math.max(0, Math.min(2 ** rt.pwmBits - 1, Math.trunc(Number(value))));
        const p = rt.pins[i];
        p.mode = 'output';
        p.tone = undefined;
        rt.now += COST.analogWrite;
        const pwm = rt.profile.pwm, timer1 = pwm !== 'all' && (i === 9 || i === 10) && rt.servos.size > 0;
        if ((pwm !== 'all' && !pwm.includes(i)) || timer1) {
          rt.warn(timer1
            ? `analogWrite(${rt.name(i)}): the Servo library uses Timer1 on an Uno, so pins 9 and 10 lose PWM and are only on or off.`
            : `analogWrite(${rt.name(i)}): an Uno only has PWM on pins 3, 5, 6, 9, 10 and 11, so this pin is just on (128 and up) or off.`);
          p.pwm = undefined;
          rt.setOut(i, v >= 128 ? 1 : 0);
          return;
        }
        p.pwm = v;
        rt.setOut(i, v / (2 ** rt.pwmBits - 1));
      },
      analogReference() { /* the default 5 V reference is assumed */ },
      millis: () => Math.floor(rt.now) >>> 0,
      micros() { const us = Math.floor(rt.now * 1000) >>> 0; return us - (us % 4); },
      async delay(ms: number) {
        const t = Number(ms);
        if (!(t > 0)) return;
        if (rt.inIsr) {
          rt.warn("delay() inside an interrupt handler hangs a real Uno, because millis() stops counting while a handler runs. Set a flag in the handler and act on it in loop().");
          return;
        }
        await rt.sleepUntil(rt.now + t);
      },
      async delayMicroseconds(us: number) {
        const t = Number(us);
        if (!(t > 0)) return;
        await rt.sleepUntil(rt.now + t / 1000);
      },
      async pulseIn(pin: number, state: number, timeout = 1_000_000) {
        const i = rt.checkPin(pin, 'pulseIn');
        const echo = rt.input.echo[i];
        if (echo) {
          const fired = rt.trigAt.get(echo.trig);
          if (fired === undefined || rt.now - fired > 2) {
            await rt.sleepUntil(rt.now + Number(timeout) / 1000);
            return 0;
          }
          rt.trigAt.delete(echo.trig);
          // the module sends its burst, then holds Echo high for the round trip (about 38 ms when nothing answers)
          const us = echo.mm === null ? 38000 : echo.mm * 2 / 0.343;
          if (us + 450 > Number(timeout)) {
            await rt.sleepUntil(rt.now + Number(timeout) / 1000);
            return 0;
          }
          await rt.sleepUntil(rt.now + (450 + us) / 1000);
          return Number(state) ? Math.round(us) : 0;
        }
        await rt.sleepUntil(rt.now + Number(timeout) / 1000);
        return 0;
      },
      tone(pin: number, freq: number) {
        const i = rt.checkPin(pin, 'tone');
        rt.pins[i].mode = 'output';
        rt.pins[i].tone = Number(freq);
        rt.setOut(i, 0.5);
      },
      noTone(pin: number) {
        const i = rt.checkPin(pin, 'noTone');
        rt.pins[i].tone = undefined;
        rt.setOut(i, 0);
      },
      attachInterrupt(n: number, fn: () => unknown, mode: number) {
        const pin = INTERRUPT_PINS ? INTERRUPT_PINS[Number(n)] : Number(n) in rt.profile.pins ? Number(n) : undefined;
        if (pin === undefined) throw new Error(`attachInterrupt(${String(n)}): ${INTERRUPT_PINS ? 'an Uno has interrupts 0 (pin 2) and 1 (pin 3)' : `${rt.profile.name} has no such pin`}. Use digitalPinToInterrupt(pin).`);
        rt.interrupts.set(pin, { fn, mode: Number(mode) });
      },
      detachInterrupt(n: number) { rt.interrupts.delete(INTERRUPT_PINS ? INTERRUPT_PINS[Number(n)] : Number(n)); },
      digitalPinToInterrupt: (p: number) => (INTERRUPT_PINS ? INTERRUPT_PINS.indexOf(Number(p)) : Number(p)),
      portENTER_CRITICAL() {}, portEXIT_CRITICAL() {}, IRAM_ATTR: 0,
      interrupts() { rt.interruptsOn = true; },
      noInterrupts() { rt.interruptsOn = false; },
      map(x: number, a: number, b: number, c: number, d: number) {
        return b === a ? c : Math.trunc(((x - a) * (d - c)) / (b - a)) + c;
      },
      constrain: (x: number, a: number, b: number) => Math.min(Math.max(x, a), b),
      min: Math.min, max: Math.max, abs: Math.abs, sq: (x: number) => x * x, sqrt: Math.sqrt, pow: Math.pow,
      sin: Math.sin, cos: Math.cos, tan: Math.tan, atan: Math.atan, atan2: Math.atan2, exp: Math.exp, log: Math.log,
      floor: Math.floor, ceil: Math.ceil, round: Math.round, fabs: Math.abs, fmod: (a: number, b: number) => a % b,
      random(a: number, b?: number) {
        const [lo, hi] = b === undefined ? [0, Number(a)] : [Number(a), Number(b)];
        if (hi <= lo) return lo;
        return lo + Math.floor(rand() * (hi - lo));
      },
      randomSeed(s: number) { rt.seed = (Number(s) >>> 0) || 1; },
      bit: (b: number) => 1 << b,
      asin: Math.asin, acos: Math.acos, log10: Math.log10, isnan: (v: unknown) => Number.isNaN(Number(v)), isinf: (v: unknown) => Math.abs(Number(v)) === Infinity, NAN: NaN, INFINITY: Infinity,
      radians: (d: number) => (d * Math.PI) / 180, degrees: (r: number) => (r * 180) / Math.PI, lround: Math.round, trunc: Math.trunc,
      analogReadResolution(b: number) { rt.adcBits = Number(b); }, analogWriteResolution(b: number) { rt.pwmBits = Number(b); }, analogWriteFreq() {}, analogWriteFrequency() {}, analogSetAttenuation() {}, analogSetPinAttenuation() {}, ADC_11db: 3,
      // the ESP32's own PWM calls: channels in the older core, pins in the newer
      ledcSetup(ch: number, f: number, bits: number) { rt.ledc.set(-1 - Number(ch), Number(bits)); return Number(f); },
      ledcAttachPin(pin: number, ch: number) { rt.ledcPins.set(Number(ch), rt.checkPin(pin, 'ledcAttachPin')); },
      ledcAttach(pin: number, _f: number, bits: number) { rt.ledc.set(rt.checkPin(pin, 'ledcAttach'), Number(bits)); return true; }, ledcDetach() {},
      ledcWrite(at: number, duty: number) { const pin = rt.ledcPins.get(Number(at)) ?? Number(at), bits = rt.ledc.get(rt.ledcPins.has(Number(at)) ? -1 - Number(at) : Number(at)) ?? 8, i = rt.checkPin(pin, 'ledcWrite'), p = rt.pins[i]; p.mode = 'output'; p.tone = undefined; p.pwm = Number(duty); rt.setOut(i, Math.max(0, Math.min(1, Number(duty) / (2 ** bits - 1)))); rt.now += COST.analogWrite; },
      shiftOut(data: number, clock: number, order: number, value: number) { for (let k = 0; k < 8; k++) { (api.digitalWrite as (p: number, v: number) => void)(data, (Number(value) >> (Number(order) ? 7 - k : k)) & 1); (api.digitalWrite as (p: number, v: number) => void)(clock, 1); (api.digitalWrite as (p: number, v: number) => void)(clock, 0); } },
      memcpy(a: unknown, b: unknown, n?: number) { fromBytes(a, toBytes(b).slice(0, n)); return a; }, memset(a: unknown, v: number, n: number) { fromBytes(a, Array(Number(n)).fill(Number(v))); return a; },
      strlen: (v: unknown) => textOf(v).length, strcmp: (a: unknown, b: unknown) => (textOf(a) < textOf(b) ? -1 : textOf(a) > textOf(b) ? 1 : 0), strncmp: (a: unknown, b: unknown, n: number) => (textOf(a).slice(0, n) === textOf(b).slice(0, n) ? 0 : 1),
      strcpy(a: unknown, b: unknown) { fromBytes(a, [...toBytes(textOf(b))]); return a; }, strncpy(a: unknown, b: unknown, n: number) { fromBytes(a, toBytes(textOf(b)).slice(0, n)); return a; }, strcat(a: unknown, b: unknown) { fromBytes(a, toBytes(textOf(a) + textOf(b))); return a; }, strstr: (a: unknown, b: unknown) => (textOf(a).includes(textOf(b)) ? textOf(a).slice(textOf(a).indexOf(textOf(b))) : null), strtok: () => null,
      atoi: (v: unknown) => parseInt(textOf(v), 10) || 0, atol: (v: unknown) => parseInt(textOf(v), 10) || 0, atof: (v: unknown) => parseFloat(textOf(v)) || 0,
      sprintf(a: unknown, f: unknown, ...r: unknown[]) { const t = format(textOf(f), r); fromBytes(a, toBytes(t)); return t.length; }, snprintf(a: unknown, n: number, f: unknown, ...r: unknown[]) { const t = format(textOf(f), r).slice(0, Math.max(0, Number(n) - 1)); fromBytes(a, toBytes(t)); return t.length; },
      dtostrf(v: number, w: number, p: number, a: unknown) { fromBytes(a, toBytes(Number(v).toFixed(p).padStart(w))); return a; }, itoa(v: number, a: unknown, b = 10) { fromBytes(a, toBytes(Math.trunc(Number(v)).toString(b))); return a; },
      bitSet: (v: number, b: number) => v | (1 << b), bitClear: (v: number, b: number) => v & ~(1 << b), bitWrite: (v: number, b: number, x: number) => (x ? v | (1 << b) : v & ~(1 << b)), word: (a: number, b?: number) => (b === undefined ? a : (a << 8) | b),
      ...sketchLibs(host),
      bitRead: (v: number, b: number) => (v >> b) & 1,
      highByte: (v: number) => (v >> 8) & 0xff,
      lowByte: (v: number) => v & 0xff,
      isDigit: (c: number) => c >= 48 && c <= 57,
      isAlpha: (c: number) => /[A-Za-z]/.test(String.fromCharCode(c)),
      isAlphaNumeric: (c: number) => /[A-Za-z0-9]/.test(String.fromCharCode(c)),
      isSpace: (c: number) => /\s/.test(String.fromCharCode(c)),
      isUpperCase: (c: number) => c >= 65 && c <= 90,
      isLowerCase: (c: number) => c >= 97 && c <= 122,
      Serial: serial,
      Servo,
      String: arduinoString,
      F: (s: string) => s,
      yield: () => undefined,
      __w8: wrapInt(8, true), __wu8: wrapInt(8, false), __w16: wrapInt(16, true), __wu16: wrapInt(16, false),
      __w32: wrapInt(32, true), __wu32: wrapInt(32, false),
      __arr: makeArray, __typed(a: unknown[], st: string, n?: number) { while (n !== undefined && a.length < n) a.push(Array.isArray(a[0]) ? (a[0] as unknown[]).map(() => 0) : st === 'string' ? '' : 0); return typed(a, st); },
      __view(C: new () => unknown, from: unknown) { if (from instanceof C) return from; const o = new C(); fromBytes(o, toBytes(from)); return o; },
      __chars: (text: unknown, n: number, st = 'i8') => { const b = toBytes(textOf(text)); return typed(Array.from({ length: Number(n) }, (_, i) => b[i] ?? 0), st); },
      __struct: makeStruct, __copy: copyOf, __ref: (get: () => unknown, set: (v: unknown) => void, st: string) => new Ref(get, set, st),
      __new: (C: new (v?: unknown) => unknown, list: unknown[]) => list.map((v) => new C(v)),
      __sizeof: sizeOfValue,
      __t() {
        rt.now += COST.tick;
        return rt.now >= rt.sliceEnd || (++rt.ticks & 4095) === 0;
      },
      async __y() {
        if (rt.now >= rt.sliceEnd) await rt.park();
      },
      __fl: (v: number) => new FloatBox(Number(v)),
      __ch: (v: unknown) => (Array.isArray(v) || typeof v === 'string' ? v : new CharBox(Number(v))),
    };
    return api;
  }
  private readonly ledc = new Map<number, number>();
  private readonly ledcPins = new Map<number, number>();
}
