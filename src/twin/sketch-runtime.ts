/**
 * Runs a translated Arduino sketch in simulated time, with the Arduino API on
 * the pins of an Uno. Time only moves when the sketch waits (delay), does I/O
 * (each call costs about what it does on the board) or goes round a loop.
 *
 * The scheduler works a slice at a time: it resumes the sketch, and the sketch
 * parks itself when its clock reaches the end of the slice. Inputs are fixed
 * for the slice, so a slice of a few milliseconds is the twin's reaction time.
 */
import { translateSketch, type Translation } from './translate';
import {
  INTERRUPT_PINS, LED_BUILTIN, PWM_PINS, UNO_PINS, pinName,
  type BoardRuntime, type LoadResult, type PinMode, type PinReport, type SliceInput, type SliceOutput,
} from './protocol';

/** Time each call takes on a 16 MHz Uno, ms. */
const COST = { digitalWrite: 0.004, digitalRead: 0.004, analogRead: 0.112, analogWrite: 0.008, loop: 0.004, tick: 0.001, call: 0.002 };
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

/** The ARDUINO API names given to every sketch. */
const API = [
  'HIGH', 'LOW', 'INPUT', 'OUTPUT', 'INPUT_PULLUP', 'LED_BUILTIN', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5',
  'CHANGE', 'RISING', 'FALLING', 'DEC', 'HEX', 'OCT', 'BIN', 'PI', 'HALF_PI', 'TWO_PI', 'DEG_TO_RAD', 'RAD_TO_DEG', 'EULER',
  'pinMode', 'digitalWrite', 'digitalRead', 'analogRead', 'analogWrite', 'analogReference', 'DEFAULT', 'EXTERNAL', 'INTERNAL',
  'millis', 'micros', 'delay', 'delayMicroseconds', 'pulseIn', 'pulseInLong', 'tone', 'noTone',
  'attachInterrupt', 'detachInterrupt', 'digitalPinToInterrupt', 'interrupts', 'noInterrupts',
  'map', 'constrain', 'min', 'max', 'abs', 'sq', 'sqrt', 'pow', 'sin', 'cos', 'tan', 'atan', 'atan2', 'exp', 'log', 'floor', 'ceil', 'round', 'fabs', 'fmod',
  'random', 'randomSeed', 'bit', 'bitRead', 'highByte', 'lowByte', 'isDigit', 'isAlpha', 'isAlphaNumeric', 'isSpace', 'isUpperCase', 'isLowerCase',
  'Serial', 'Servo', 'String', 'F', 'yield',
  '__w8', '__wu8', '__w16', '__wu16', '__w32', '__wu32', '__arr', '__sizeof', '__t', '__y', '__fl', '__ch',
];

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
function compile(js: string): (...api: unknown[]) => Sketch {
  const body = `${HEAD}${js}\n;return [typeof setup === 'function' ? setup : null, typeof loop === 'function' ? loop : null];\n}`;
  return new Function(...API, body) as never;
}

/** Finds the line offset with a function laid out the same way that makes an error on its line 1. */
function findLineOffset() {
  if (lineOffset !== null) return;
  try {
    const make = new Function(...API, `${HEAD.replace('async ', '')}return new Error('probe');\n}`) as (...a: unknown[]) => () => Error;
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
function makeArray(dims: number[], fill: unknown): unknown[] {
  const [n, ...rest] = dims;
  return Array.from({ length: Math.max(0, Math.trunc(Number(n)) || 0) }, () =>
    rest.length ? makeArray(rest, fill) : typeof fill === 'function' ? (fill as () => unknown)() : fill);
}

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
  private pins: Pin[] = Array.from({ length: UNO_PINS }, () => ({ mode: 'input' as PinMode, out: 0, since: 0, acc: 0, rises: 0 }));
  private input: SliceInput = { until: 0, drive: {}, volts: {}, echo: {} };
  private serialOut = '';
  private serialIn = '';
  private baud = 0;
  private txFree = 0;
  private serialTimeout = 1000;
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
  /** Pins the sketch has called pinMode on. */
  private configured = new Set<number>();

  constructor(private readonly code: string) {}

  load(): LoadResult {
    findLineOffset();
    const t = translateSketch(this.code);
    this.translation = t;
    if (t.errors.length) return { ok: false, errors: t.errors, warnings: t.warnings };
    try {
      compile(t.js);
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
    if (input.serial) this.serialIn += input.serial;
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
      const acc = p.acc + p.out * (this.now - Math.max(p.since, this.sliceStart));
      pins[i] = {
        mode: p.mode, level: this.level(i), avg: Math.min(1, Math.max(0, acc / span)), rises: p.rises,
        ...(p.pwm !== undefined ? { pwm: p.pwm } : {}),
        ...(p.servo !== undefined ? { servo: p.servo } : {}),
        ...(p.tone !== undefined ? { tone: p.tone } : {}),
      };
    });
    const out: SliceOutput = { now: this.now, pins, serial: this.serialOut, warnings: this.newWarnings, ...(this.error ? { error: this.error } : {}), ...(this.stopped ? { stopped: true } : {}) };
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
      const make = compile(t.js);
      const sketch = make(...API.map((name) => this.api[name]));
      const [setup, loop] = await sketch();
      await setup?.();
      if (!loop) { this.stopped = true; return; }
      for (;;) {
        await loop();
        this.now += COST.loop;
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
    for (const pin of INTERRUPT_PINS) {
      const isr = this.interrupts.get(pin);
      if (!isr) continue;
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

  // ---------------------------------------------------------------- pins

  private warn(text: string) {
    if (this.warnings.has(text)) return;
    this.warnings.add(text);
    this.newWarnings.push(text);
  }

  private checkPin(p: unknown, what: string): number {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n >= UNO_PINS) throw new Error(`${what}(${String(p)}): an Uno has pins 0 to 13 and A0 to A5.`);
    return n;
  }

  private setOut(i: number, v: number) {
    const p = this.pins[i];
    p.acc += p.out * (this.now - Math.max(p.since, this.sliceStart));
    p.since = this.now;
    if (v >= 0.5 && p.out < 0.5) p.rises++;
    p.out = v;
  }

  private level(i: number): 0 | 1 {
    const p = this.pins[i];
    if (p.mode === 'output') return p.out >= 0.5 ? 1 : 0;
    const echo = this.input.echo[i];
    if (echo) return 0;
    const driven = this.input.drive[i];
    if (driven !== undefined) return driven;
    if (i >= 14 && this.input.volts[i] !== undefined) return this.input.volts[i] > 2.5 ? 1 : 0;
    if (p.mode === 'pullup') return 1;
    return 0;
  }

  private serialWrite(text: string) {
    if (!this.baud) {
      this.warn('Serial.print was called before Serial.begin(), so nothing was sent.');
      return;
    }
    // the transmit buffer holds 64 characters; past that, print waits for the line
    const charMs = 10000 / this.baud;
    this.txFree = Math.max(this.txFree, this.now) + text.length * charMs;
    const wait = this.txFree - this.now - 64 * charMs;
    if (wait > 0) this.now += wait;
    this.serialOut += text;
  }

  // ---------------------------------------------------------------- the Arduino API

  private readonly api: Record<string, unknown> = (() => {
    const rt = this;
    const pinModeOf = (m: unknown): PinMode => (m === 2 ? 'pullup' : m === 1 ? 'output' : 'input');
    const rand = () => {
      // xorshift, so runs repeat exactly
      let x = rt.seed || 1;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      rt.seed = x >>> 0;
      return rt.seed / 4294967296;
    };
    const readSerialUntil = async (stop: (s: string) => boolean): Promise<string> => {
      const end = rt.now + rt.serialTimeout;
      for (;;) {
        if (stop(rt.serialIn)) break;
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
    const serial = {
      begin(baud: number) { rt.baud = Number(baud) || 9600; },
      end() { rt.baud = 0; },
      print(v: unknown, fmt?: number) { const s = printable(v, fmt); rt.serialWrite(s); return s.length; },
      println(v: unknown = '', fmt?: number) { const s = `${printable(v, fmt)}\r\n`; rt.serialWrite(s); return s.length; },
      write(v: unknown) {
        const s = typeof v === 'number' ? String.fromCharCode(v & 0xff) : printable(v);
        rt.serialWrite(s);
        return s.length;
      },
      available() { return rt.serialIn.length; },
      availableForWrite() { return 64; },
      read() {
        if (!rt.serialIn.length) return -1;
        const c = rt.serialIn.charCodeAt(0);
        rt.serialIn = rt.serialIn.slice(1);
        return c;
      },
      peek() { return rt.serialIn.length ? rt.serialIn.charCodeAt(0) : -1; },
      setTimeout(ms: number) { rt.serialTimeout = Number(ms); },
      async flush() {
        if (rt.txFree > rt.now) await rt.sleepUntil(rt.txFree);
      },
      async readString() {
        await readSerialUntil(() => false);
        const s = rt.serialIn;
        rt.serialIn = '';
        return s;
      },
      async readStringUntil(stop: number | string) {
        const ch = typeof stop === 'number' ? String.fromCharCode(stop) : String(stop);
        await readSerialUntil((s) => s.includes(ch));
        const at = rt.serialIn.indexOf(ch);
        const s = at >= 0 ? rt.serialIn.slice(0, at) : rt.serialIn;
        rt.serialIn = at >= 0 ? rt.serialIn.slice(at + 1) : '';
        return s;
      },
      async parseInt() {
        await readSerialUntil((s) => /-?\d+\D/.test(s));
        const m = /^\D*?(-?\d+)/.exec(rt.serialIn);
        if (!m) { rt.serialIn = rt.serialIn.replace(/^\D+/, ''); return 0; }
        rt.serialIn = rt.serialIn.slice(m.index + m[0].length);
        return Number(m[1]);
      },
      async readBytes(buf: unknown[], n: number) {
        await readSerialUntil((s) => s.length >= n);
        const s = rt.serialIn.slice(0, n);
        rt.serialIn = rt.serialIn.slice(s.length);
        for (let j = 0; j < s.length && j < buf.length; j++) buf[j] = s.charCodeAt(j);
        return s.length;
      },
      async readBytesUntil(stop: number | string, buf: unknown[], n: number) {
        const ch = typeof stop === 'number' ? String.fromCharCode(stop) : String(stop);
        await readSerialUntil((s) => s.includes(ch) || s.length >= n);
        const at = rt.serialIn.indexOf(ch);
        const s = rt.serialIn.slice(0, at >= 0 ? Math.min(at, n) : n);
        rt.serialIn = rt.serialIn.slice(s.length + (at === s.length ? 1 : 0));
        for (let j = 0; j < s.length && j < buf.length; j++) buf[j] = s.charCodeAt(j);
        return s.length;
      },
      async find(target: string) {
        const t = String(target);
        await readSerialUntil((s) => s.includes(t));
        const at = rt.serialIn.indexOf(t);
        rt.serialIn = at >= 0 ? rt.serialIn.slice(at + t.length) : '';
        return at >= 0;
      },
      async findUntil(target: string, term: string) {
        const t = String(target), e = String(term);
        await readSerialUntil((s) => s.includes(t) || s.includes(e));
        const at = rt.serialIn.indexOf(t), end = rt.serialIn.indexOf(e);
        const found = at >= 0 && (end < 0 || at < end);
        rt.serialIn = found ? rt.serialIn.slice(at + t.length) : end >= 0 ? rt.serialIn.slice(end + e.length) : '';
        return found;
      },
      async parseFloat() {
        await readSerialUntil((s) => /-?\d+(\.\d+)?[^\d.]/.test(s));
        const m = /^[^\d-]*?(-?\d+(?:\.\d+)?)/.exec(rt.serialIn);
        if (!m) return 0;
        rt.serialIn = rt.serialIn.slice(m.index + m[0].length);
        return Number(m[1]);
      },
    };
    const api: Record<string, unknown> = {
      HIGH: 1, LOW: 0, INPUT: 0, OUTPUT: 1, INPUT_PULLUP: 2, LED_BUILTIN,
      A0: 14, A1: 15, A2: 16, A3: 17, A4: 18, A5: 19,
      CHANGE: 1, FALLING: 2, RISING: 3, DEC: 10, HEX: 16, OCT: 8, BIN: 2,
      PI: Math.PI, HALF_PI: Math.PI / 2, TWO_PI: Math.PI * 2, DEG_TO_RAD: Math.PI / 180, RAD_TO_DEG: 180 / Math.PI, EULER: Math.E,
      DEFAULT: 1, EXTERNAL: 0, INTERNAL: 3,
      pinMode(pin: number, mode: number) {
        const i = rt.checkPin(pin, 'pinMode');
        rt.configured.add(i);
        rt.pins[i].mode = pinModeOf(mode);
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
            rt.warn(`digitalWrite(${pinName(i)}, HIGH) before pinMode(${i}, OUTPUT) only turns the pin's pull-up on, so an LED on it glows dimly and a motor driver may not switch.`);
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
          rt.warn(`${pinName(i)} is an input with no pull-up and nothing driving it, so it reads at random on a real board. For a switch to ground, use pinMode(${i}, INPUT_PULLUP).`);
        }
        return rt.level(i);
      },
      analogRead(pin: number) {
        let ch = Number(pin);
        if (ch >= 14) ch -= 14;
        if (!Number.isInteger(ch) || ch < 0 || ch > 5) throw new Error(`analogRead(${String(pin)}): an Uno has analog inputs A0 to A5.`);
        rt.now += COST.analogRead;
        const v = rt.input.volts[14 + ch];
        if (v === undefined) {
          rt.warn(`A${ch} has nothing connected, so analogRead gives noise.`);
          return Math.round(300 + rand() * 400);
        }
        return Math.max(0, Math.min(1023, Math.round((v / 5) * 1023)));
      },
      analogWrite(pin: number, value: number) {
        const i = rt.checkPin(pin, 'analogWrite');
        const v = Math.max(0, Math.min(255, Math.trunc(Number(value))));
        const p = rt.pins[i];
        p.mode = 'output';
        p.tone = undefined;
        rt.now += COST.analogWrite;
        const timer1 = (i === 9 || i === 10) && rt.servos.size > 0;
        if (!PWM_PINS.includes(i) || timer1) {
          rt.warn(timer1
            ? `analogWrite(${pinName(i)}): the Servo library uses Timer1 on an Uno, so pins 9 and 10 lose PWM and are only on or off.`
            : `analogWrite(${pinName(i)}): an Uno only has PWM on pins 3, 5, 6, 9, 10 and 11, so this pin is just on (128 and up) or off.`);
          p.pwm = undefined;
          rt.setOut(i, v >= 128 ? 1 : 0);
          return;
        }
        p.pwm = v;
        rt.setOut(i, v / 255);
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
        const pin = INTERRUPT_PINS[Number(n)];
        if (pin === undefined) throw new Error(`attachInterrupt(${String(n)}): an Uno has interrupts 0 (pin 2) and 1 (pin 3). Use digitalPinToInterrupt(pin).`);
        rt.interrupts.set(pin, { fn, mode: Number(mode) });
      },
      detachInterrupt(n: number) { rt.interrupts.delete(INTERRUPT_PINS[Number(n)]); },
      digitalPinToInterrupt: (p: number) => INTERRUPT_PINS.indexOf(Number(p)),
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
      __arr: makeArray,
      __sizeof: (v: unknown) => (Array.isArray(v) ? v.length : typeof v === 'string' ? v.length + 1 : 1),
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
  })();
}
