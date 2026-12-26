/** The modules a board's Python can import: MicroPython's for the Pico and the ESP32, the usual packages for the Raspberry Pi. */
import type { DeviceUse } from '../protocol';
import { Screen, TextLcd } from '../screen';
import { spiPins } from '../sketch-libs';
import type { PyHost } from './runtime';
import { Bytes, bytesOf, buffer, Dict, err, F, fl, int, isNum, iter, type Kw, Module, Native, NType, num, PyClass, PyObj, repr, str, textOf, tuple, Tuple } from './values';
import { gpio, gpiozero } from './modules-pi';

type Ctor = { new (...a: never[]): object; pyName?: string; pyNames?: Record<string, string[]>; statics?: Record<string, unknown> };
/** Makes a class of Kerf's callable from Python, with its names for keyword arguments. */
export const klass = (name: string, C: Ctor, names: string[] = [], made?: (o: object) => unknown): NType => {
  C.pyName = name;
  return new NType(name, (a, kw) => { const v = [...a]; for (const [k, x] of Object.entries(kw)) { const i = names.indexOf(k); if (i < 0) throw err('TypeError', `${name}() got an unexpected keyword argument '${k}'${names.length ? `. It takes ${names.join(', ')}` : ''}`); v[i] = x; } const o = new C(...(v as never[])); return made ? Promise.resolve(made(o)).then(() => o) : o; }, (v) => v instanceof C, C.statics ?? {});
};
export const fun = (name: string, f: (...a: never[]) => unknown, names: string[] = []) => new Native(name, f as never, names);
export const same = (v: Record<string, unknown>) => () => v;
const none = () => null;

/** Waits for a device to answer: undefined when it does not within a tenth of a second. */
export async function reply(h: PyHost, u: DeviceUse, key: string, ms = 100): Promise<unknown> { const end = h.now() + ms; while (h.inbox(u.id)[key] === undefined) { if (h.now() >= end) return undefined; await h.turn(); } return h.inbox(u.id)[key]; }
export interface Imu { ax: number; ay: number; az: number; gx: number; gy: number; gz: number; t: number }
const word = (v: number) => { const q = Math.max(-32768, Math.min(32767, Math.round(v))) & 0xffff; return [q >> 8, q & 255]; };
/** The registers of an MPU-6050 at rest or in motion. */
export function imuRegs(m: Imu | undefined): number[] { const r: number[] = Array(256).fill(0); r[0x75] = 0x68; if (m) [m.ax * 16384, m.ay * 16384, m.az * 16384, (m.t - 36.53) * 340, m.gx * 131, m.gy * 131, m.gz * 131].forEach((v, i) => { [r[0x3b + i * 2], r[0x3c + i * 2]] = word(v); }); return r; }

/** An I²C bus, by its pins. */
export class Bus {
  static pyNames: Record<string, string[]> = { readfrom_mem: ['addr', 'memaddr', 'nbytes'], writeto_mem: ['addr', 'memaddr', 'buf'] };
  private u: DeviceUse; private at = 0;
  constructor(private readonly h: PyHost, readonly _sda: number, readonly _scl: number) { this.u = h.use('i2c', { sda: _sda, scl: _scl }); }
  get _pins() { return { sda: this._sda, scl: this._scl }; }
  async scan() { return [...(((await reply(this.h, this.u, 'found', 30)) as number[]) ?? [])].sort((a, b) => a - b); }
  private async need(a: unknown) { if (!(await this.scan()).includes(num(a))) throw err('OSError', 5); }
  async readfrom_mem(a: unknown, reg: unknown, n: unknown) { await this.need(a); const r = imuRegs(this.h.inbox(this.u.id).imu as Imu | undefined); return new Bytes(r.slice(num(reg), num(reg) + num(n))); }
  async readfrom_mem_into(a: unknown, reg: unknown, b: Bytes) { const v = (await this.readfrom_mem(a, reg, b.a.length)) as Bytes; b.a.splice(0, b.a.length, ...v.a); return null; }
  async writeto_mem(a: unknown, _r: unknown, _b: unknown) { await this.need(a); return null; }
  async writeto(a: unknown, b: unknown) { await this.need(a); this.at = buffer(b)[0] ?? 0; return buffer(b).length; }
  async readfrom(a: unknown, n: unknown) { return this.readfrom_mem(a, this.at, n); }
  init() { return null; } deinit() { return null; }
}
/** Text drawn on an OLED, whose module any of its drivers are. */
export class Oled {
  static pyNames: Record<string, string[]> = { text: ['s', 'x', 'y', 'c'] };
  private s: Screen; private u: DeviceUse; width: number; height: number;
  constructor(private readonly h: PyHost, w: unknown, hh: unknown, bus: unknown, addr: unknown = 0x3c) { if (!(bus instanceof Bus)) throw err('TypeError', 'the display needs the I2C bus it is on'); this.width = num(w); this.height = num(hh); this.s = new Screen(this.width, this.height); this.u = h.use('oled', bus._pins, num(addr)); }
  async _start() { if ((await reply(this.h, this.u, 'found')) === undefined) throw err('OSError', 19); }
  show() { this.u.show = { bitmap: this.s.hex() }; return null; }
  fill(c: unknown) { this.s.clear(num(c)); return null; } text(t: unknown, x: unknown = 0, y: unknown = 0, c: unknown = 1) { let at = num(x); for (const ch of str(t)) { this.s.letter(ch.charCodeAt(0), at + 1, num(y), num(c)); at += 8; } return null; }
  pixel(x: unknown, y: unknown, c?: unknown) { if (c === undefined) return this.s.dots[num(y) * this.s.w + num(x)] ?? 0; this.s.dot(num(x), num(y), num(c)); return null; }
  hline(x: unknown, y: unknown, w: unknown, c: unknown) { this.s.box(num(x), num(y), num(w), 1, num(c), true); return null; } vline(x: unknown, y: unknown, k: unknown, c: unknown) { this.s.box(num(x), num(y), 1, num(k), num(c), true); return null; }
  line(a: unknown, b: unknown, c: unknown, d: unknown, k: unknown) { this.s.line(num(a), num(b), num(c), num(d), num(k)); return null; } rect(x: unknown, y: unknown, w: unknown, k: unknown, c: unknown, f: unknown = false) { this.s.box(num(x), num(y), num(w), num(k), num(c), !!f); return null; } fill_rect(x: unknown, y: unknown, w: unknown, k: unknown, c: unknown) { this.s.box(num(x), num(y), num(w), num(k), num(c), true); return null; }
  ellipse(x: unknown, y: unknown, r: unknown, _r2: unknown, c: unknown, f: unknown = false) { this.s.circle(num(x), num(y), num(r), num(c), !!f); return null; }
  scroll() { return null; } contrast() { return null; } invert(v: unknown) { this.s.inverted = !!num(v); return this.show(); } poweroff() { return null; } poweron() { return null; }
}
export class I2cLcd {
  static pyNames: Record<string, string[]> = {};
  private l: TextLcd; private u: DeviceUse; private lit = true;
  constructor(private readonly h: PyHost, pins: Record<string, number>, addr: unknown = 0x27, rows: unknown = 2, cols: unknown = 16) { this.l = new TextLcd(num(cols), num(rows)); this.u = h.use('lcd-i2c', pins, num(addr)); this.push(); }
  private push() { this.u.show = { lines: this.l.text(), back: this.lit }; return null; }
  async _start() { if ((await reply(this.h, this.u, 'found')) === undefined) throw err('OSError', 5); }
  putstr(t: unknown) { for (const line of str(t).split(/(\n)/)) if (line === '\n') { this.l.y = Math.min(this.l.lines - 1, this.l.y + 1); this.l.x = 0; } else for (const c of line) { if (this.l.x >= this.l.cols) { this.l.x = 0; this.l.y = (this.l.y + 1) % this.l.lines; } this.l.put(c); } return this.push(); }
  write_string(t: unknown) { return this.putstr(str(t).replace(/\r/g, '')); } putchar(t: unknown) { return this.putstr(t); }
  move_to(x: unknown, y: unknown) { this.l.x = num(x); this.l.y = Math.min(this.l.lines - 1, num(y)); return null; } get cursor_pos() { return tuple([this.l.y, this.l.x]); } set cursor_pos(v: unknown) { const [r, c] = v as unknown[]; this.move_to(c, r); }
  clear() { this.l.clear(); return this.push(); } home() { this.l.x = this.l.y = 0; return null; } backlight_on() { this.lit = true; return this.push(); } backlight_off() { this.lit = false; return this.push(); } display_on() { this.l.on = true; return this.push(); } display_off() { this.l.on = false; return this.push(); } show_cursor() { return null; } hide_cursor() { return null; } blink_cursor_on() { return null; } blink_cursor_off() { return null; } crlf() { return this.putstr('\n'); } close() { return null; }
}
/** A serial port on two pins. */
export class Port {
  static pyNames: Record<string, string[]> = { init: ['baudrate', 'bits', 'parity', 'stop'] };
  private u: DeviceUse; private got: number[] = [];
  constructor(private readonly h: PyHost, baud: unknown, tx: number, rx: number, private wait: number | null = null) { this.u = h.use('uart', { tx, rx }); this.u.show = { baud: num(baud) }; h.bank.mode(rx, 'pullup'); h.bank.mode(tx, 'output'); h.bank.set(tx, 1); }
  private pull() { const b = this.h.inbox(this.u.id); if (b.text) { this.got.push(...[...String(b.text)].map((c) => c.charCodeAt(0) & 255)); b.text = ''; } return this.got.length; }
  init(baud: unknown = 9600) { this.u.show = { baud: num(baud) }; return null; }
  write(v: unknown) { const b = buffer(v); (this.u.sent ??= []).push(String.fromCharCode(...b)); return b.length; } any() { return this.pull(); } get in_waiting() { return this.pull(); } inWaiting() { return this.pull(); }
  read(n?: unknown) { this.pull(); if (!this.got.length) return this.wait === null ? null : new Bytes([]); return new Bytes(this.got.splice(0, n === undefined ? this.got.length : num(n))); }
  async readline() { const end = this.h.now() + (this.wait ?? 0); for (;;) { this.pull(); const k = this.got.indexOf(10); if (k >= 0) return new Bytes(this.got.splice(0, k + 1)); if (this.h.now() >= end) return this.wait === null ? (this.got.length ? new Bytes(this.got.splice(0)) : null) : new Bytes(this.got.splice(0)); await this.h.turn(); } }
  readinto(b: Bytes) { this.pull(); const v = this.got.splice(0, b.a.length); b.a.splice(0, v.length, ...v); return v.length; } flush() { return null; } reset_input_buffer() { this.pull(); this.got = []; return null; } deinit() { return null; } close() { return null; }
}

function structs() {
  const size: Record<string, number> = { b: 1, B: 1, '?': 1, h: 2, H: 2, i: 4, I: 4, l: 4, L: 4, q: 8, Q: 8, f: 4, d: 8, x: 1 };
  const read = (f: string) => { const little = f[0] !== '>' && f[0] !== '!', aligned = !/^[<>=!]/.test(f), out: { t: string; n: number }[] = []; for (const [, n, t] of f.replace(/^[<>=!@]/, '').matchAll(/(\d*)([a-zA-Z?])/g)) { if (t !== 's' && !size[t]) throw err('ValueError', `bad char '${t}' in struct format`); if (t === 's') out.push({ t, n: n === '' ? 1 : Number(n) }); else for (let k = 0; k < (n === '' ? 1 : Number(n)); k++) out.push({ t, n: size[t] }); } return { little, aligned, out }; };
  const walk = (f: string, each: (t: string, n: number, at: number, little: boolean) => void) => { const { little, aligned, out } = read(f); let at = 0; for (const x of out) { if (aligned && x.t !== 's') at = Math.ceil(at / x.n) * x.n; each(x.t, x.n, at, little); at += x.n; } return at; };
  const pack = (f: unknown, ...a: unknown[]) => { const fs = str(f), total = walk(fs, none), b = new DataView(new ArrayBuffer(total)); let k = 0; walk(fs, (t, n, at, le) => { if (t === 'x') return; if (k >= a.length) throw err('ValueError', 'not enough values to pack'); const v = a[k++]; if (t === 's') { buffer(v).slice(0, n).forEach((x, i) => b.setUint8(at + i, x)); return; } const x = num(v); if (t === 'f') b.setFloat32(at, x, le); else if (t === 'd') b.setFloat64(at, x, le); else if (n === 1) b.setInt8(at, x); else if (n === 2) b.setInt16(at, x, le); else if (n === 4) b.setInt32(at, x, le); else b.setBigInt64(at, BigInt(Math.trunc(x)), le); }); return new Bytes([...new Uint8Array(b.buffer)]); };
  const unpack = (f: unknown, d: unknown, from: unknown = 0) => { const fs = str(f), raw = buffer(d).slice(num(from)), total = walk(fs, none); if (raw.length < total) throw err('ValueError', 'buffer too small'); const b = new DataView(new Uint8Array(raw).buffer), out: unknown[] = []; walk(fs, (t, n, at, le) => { if (t === 'x') return; if (t === 's') { out.push(new Bytes(raw.slice(at, at + n))); return; } out.push(t === 'f' ? fl(b.getFloat32(at, le)) : t === 'd' ? fl(b.getFloat64(at, le)) : t === '?' ? b.getUint8(at) !== 0 : t === 'b' ? b.getInt8(at) : t === 'B' ? b.getUint8(at) : t === 'h' ? b.getInt16(at, le) : t === 'H' ? b.getUint16(at, le) : t === 'i' || t === 'l' ? b.getInt32(at, le) : t === 'I' || t === 'L' ? b.getUint32(at, le) : Number(b.getBigInt64(at, le))); }); return tuple(out); };
  return { pack: fun('pack', pack), unpack: fun('unpack', unpack), unpack_from: fun('unpack_from', unpack, ['fmt', 'data', 'offset']), calcsize: fun('calcsize', (f: unknown) => walk(str(f), none)) };
}
function json() {
  const out = (v: unknown): string => (v === null || typeof v === 'boolean' ? (v === null ? 'null' : String(v)) : isNum(v) ? str(v) : typeof v === 'string' ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(out).join(', ')}]` : v instanceof Dict ? `{${v.items().map(([k, x]) => `${JSON.stringify(str(k))}: ${out(x)}`).join(', ')}}` : (() => { throw err('TypeError', `${repr(v)} cannot be written as JSON`); })());
  const back = (v: unknown): unknown => (Array.isArray(v) ? v.map(back) : v && typeof v === 'object' ? new Dict(Object.entries(v).map(([k, x]) => [k, back(x)])) : v);
  return { dumps: fun('dumps', out), loads: fun('loads', (s: unknown) => { try { return back(JSON.parse(s instanceof Bytes ? textOf(s) : str(s))); } catch { throw err('ValueError', 'syntax error in JSON'); } }) };
}
const maths = () => ({ pi: Math.PI, e: Math.E, inf: Infinity, nan: NaN, tau: Math.PI * 2, ...Object.fromEntries((['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'exp', 'log2', 'log10', 'sqrt'] as const).map((n) => [n, fun(n, (v: unknown) => { const r = Math[n](num(v)); if (Number.isNaN(r) && !Number.isNaN(num(v))) throw err('ValueError', 'math domain error'); return fl(r); })])), atan2: fun('atan2', (a: unknown, b: unknown) => fl(Math.atan2(num(a), num(b)))), pow: fun('pow', (a: unknown, b: unknown) => fl(num(a) ** num(b))), log: fun('log', (a: unknown, b?: unknown) => { if (num(a) <= 0) throw err('ValueError', 'math domain error'); return fl(b === undefined ? Math.log(num(a)) : Math.log(num(a)) / Math.log(num(b))); }), hypot: fun('hypot', (...a: unknown[]) => fl(Math.hypot(...a.map((x) => num(x))))), floor: fun('floor', (a: unknown) => Math.floor(num(a))), ceil: fun('ceil', (a: unknown) => Math.ceil(num(a))), trunc: fun('trunc', (a: unknown) => Math.trunc(num(a))), fabs: fun('fabs', (a: unknown) => fl(Math.abs(num(a)))), fmod: fun('fmod', (a: unknown, b: unknown) => fl(num(a) % num(b))), radians: fun('radians', (a: unknown) => fl((num(a) * Math.PI) / 180)), degrees: fun('degrees', (a: unknown) => fl((num(a) * 180) / Math.PI)), copysign: fun('copysign', (a: unknown, b: unknown) => fl(Math.abs(num(a)) * (num(b) < 0 ? -1 : 1))), isnan: fun('isnan', (a: unknown) => Number.isNaN(num(a))), isinf: fun('isinf', (a: unknown) => Math.abs(num(a)) === Infinity) });

export function modulesFor(h: PyHost): Record<string, () => Record<string, unknown>> {
  const id = h.profile.id, bank = h.bank, esp = id === 'esp32';
  const N = fun, list = (v: unknown) => [...(iter(v) as Iterable<unknown>)];
  const time = () => ({
    sleep: N('sleep', async (s: unknown) => { if (num(s) < 0) throw err('ValueError', 'sleep length must be non-negative'); await h.sleep(num(s) * 1000); return null; }), sleep_ms: N('sleep_ms', async (s: unknown) => { await h.sleep(num(s)); return null; }), sleep_us: N('sleep_us', async (s: unknown) => { await h.sleep(num(s) / 1000); return null; }),
    ticks_ms: N('ticks_ms', () => Math.floor(h.now())), ticks_us: N('ticks_us', () => Math.floor(h.now() * 1000)), ticks_cpu: N('ticks_cpu', () => Math.floor(h.now() * 1000)), ticks_diff: N('ticks_diff', (a: unknown, b: unknown) => num(a) - num(b)), ticks_add: N('ticks_add', (a: unknown, b: unknown) => num(a) + num(b)),
    time: N('time', () => (id === 'pi' ? fl(1.76e9 + h.now() / 1000) : Math.floor(h.now() / 1000))), monotonic: N('monotonic', () => fl(h.now() / 1000)), perf_counter: N('perf_counter', () => fl(h.now() / 1000)), time_ns: N('time_ns', () => Math.floor(h.now() * 1e6)),
  });
  const random = () => ({ random: N('random', () => fl(h.rand())), randint: N('randint', (a: unknown, b: unknown) => int(a) + Math.floor(h.rand() * (int(b) - int(a) + 1))), randrange: N('randrange', (a: unknown, b?: unknown, c: unknown = 1) => { const [lo, hi] = b === undefined ? [0, int(a)] : [int(a), int(b)]; return lo + Math.floor(h.rand() * Math.ceil((hi - lo) / int(c))) * int(c); }), uniform: N('uniform', (a: unknown, b: unknown) => fl(num(a) + h.rand() * (num(b) - num(a)))), choice: N('choice', (l: unknown) => { const a = list(l); if (!a.length) throw err('IndexError', 'empty sequence'); return a[Math.floor(h.rand() * a.length)]; }), shuffle: N('shuffle', (l: unknown[]) => { for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(h.rand() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return null; }), getrandbits: N('getrandbits', (n: unknown) => Math.floor(h.rand() * 2 ** int(n))), seed: N('seed', none), sample: N('sample', (l: unknown, k: unknown) => { const a = list(l); return Array.from({ length: int(k) }, () => a.splice(Math.floor(h.rand() * a.length), 1)[0]); }) });
  class Deque { private a: unknown[]; private max: number; constructor(v: unknown = [], max: unknown = null) { this.a = list(v); this.max = max === null ? Infinity : num(max); } get length() { return this.a.length; } append(x: unknown) { this.a.push(x); if (this.a.length > this.max) this.a.shift(); return null; } appendleft(x: unknown) { this.a.unshift(x); return null; } pop() { if (!this.a.length) throw err('IndexError', 'empty'); return this.a.pop(); } popleft() { if (!this.a.length) throw err('IndexError', 'empty'); return this.a.shift(); } clear() { this.a = []; return null; } getItem(i: unknown) { return this.a[num(i) < 0 ? this.a.length + num(i) : num(i)]; } [Symbol.iterator]() { return this.a[Symbol.iterator](); } }
  const common: Record<string, () => Record<string, unknown>> = {
    time, math: maths, random, struct: structs, json, gc: same({ collect: N('collect', () => 0), mem_free: N('mem_free', () => 180000), mem_alloc: N('mem_alloc', () => 40000), enable: N('enable', none), disable: N('disable', none) }),
    sys: () => ({ platform: id === 'pi' ? 'linux' : esp ? 'esp32' : 'rp2', version: '3.4.0', argv: ['main.py'], exit: N('exit', () => { throw err('SystemExit'); }), print_exception: N('print_exception', (e: PyObj) => { h.print(`${e.cls.name}: ${str(e)}\r\n`); return null; }) }),
    os: () => ({ uname: N('uname', () => tuple([id, id, '1.0', '1.0', h.profile.name])), listdir: N('listdir', () => ['main.py']), urandom: N('urandom', (n: unknown) => new Bytes(Array.from({ length: num(n) }, () => Math.floor(h.rand() * 256)))) }),
    collections: () => ({ deque: klass('deque', Deque, ['iterable', 'maxlen']), OrderedDict: new NType('OrderedDict', () => new Dict(), (v) => v instanceof Dict), namedtuple: N('namedtuple', (name: unknown, fields: unknown) => { const f = typeof fields === 'string' ? fields.split(/[\s,]+/) : list(fields).map(str), c = new PyClass(str(name), [], new Map()); return N(str(name), (...a: unknown[]) => { const o = new PyObj(c); f.forEach((k, i) => o.dict.set(k, a[i])); return o; }, f); }) }),
  };
  if (id === 'pi') {
    const gz = gpiozero(h);
    class SMBus extends Bus { constructor(_n?: unknown) { super(h, 2, 3); } async read_byte_data(a: unknown, r: unknown) { return ((await this.readfrom_mem(a, r, 1)) as Bytes).a[0]; } async read_i2c_block_data(a: unknown, r: unknown, n: unknown) { return ((await this.readfrom_mem(a, r, n)) as Bytes).a; } async read_word_data(a: unknown, r: unknown) { const [x, y] = ((await this.readfrom_mem(a, r, 2)) as Bytes).a; return y * 256 + x; } async write_byte_data(a: unknown, r: unknown, v: unknown) { return this.writeto_mem(a, r, v); } async write_byte(a: unknown, v: unknown) { return this.writeto(a, v); } async read_byte(a: unknown) { return ((await this.readfrom(a, 1)) as Bytes).a[0]; } close() { return null; } }
    class Mpu { static pyNames = {}; private u: DeviceUse; constructor(addr: unknown = 0x68) { this.u = h.use('imu', { sda: 2, scl: 3 }, num(addr)); } private async all() { const r = (await reply(h, this.u, 'reading')) as Imu | undefined; if (!r) throw err('OSError', 'the MPU-6050 does not answer'); return r; } async get_accel_data(g: unknown = false) { const r = await this.all(), k = g ? 1 : 9.80665; return new Dict([['x', fl(r.ax * k)], ['y', fl(r.ay * k)], ['z', fl(r.az * k)]]); } async get_gyro_data() { const r = await this.all(); return new Dict([['x', fl(r.gx)], ['y', fl(r.gy)], ['z', fl(r.gz)]]); } async get_temp() { return fl((await this.all()).t); } }
    class Lcd extends I2cLcd { constructor(_e: unknown, a: unknown = 0x27, _p?: unknown, c: unknown = 16, r: unknown = 2) { super(h, { sda: 2, scl: 3 }, a, r, c); } }
    class Serial extends Port { constructor(_p: unknown, b: unknown = 9600, t: unknown = null) { super(h, b, 14, 15, t === null ? 1e9 : num(t) * 1000); } }
    const start = (o: object) => (o as { _start: () => unknown })._start();
    const smbus = () => ({ SMBus: klass('SMBus', SMBus, ['bus']) }), lcd = () => ({ CharLCD: klass('CharLCD', Lcd, ['i2c_expander', 'address', 'port', 'cols', 'rows'], start) });
    class DhtPi { static pyNames = {}; private u: DeviceUse; constructor(pin: unknown) { this.u = h.use('dht', { data: h.pin(pin) }); bank.mode(h.pin(pin), 'pullup'); } private async r() { const r = (await reply(h, this.u, 'reading')) as { t: number; h: number } | undefined; if (!r) throw err('RuntimeError', 'DHT sensor not found, check wiring'); return r; } get temperature() { return this.r().then((r) => fl(Math.round(r.t * 10) / 10)); } get humidity() { return this.r().then((r) => fl(Math.round(r.h * 10) / 10)); } exit() { return null; } }
    const boardPins = Object.fromEntries(Array.from({ length: 28 }, (_, i) => [`D${i}`, i]));
    return { ...common, signal: same({ pause: N('pause', async () => { for (;;) await h.sleep(1000); }), SIGINT: 2, signal: N('signal', none) }), gpiozero: () => gz, 'RPi.GPIO': () => gpio(h), RPi: () => ({ GPIO: new Module('RPi.GPIO', gpio(h)) }), smbus, smbus2: smbus, mpu6050: () => ({ mpu6050: klass('mpu6050', Mpu, ['address']) }), 'RPLCD.i2c': lcd, serial: () => ({ Serial: klass('Serial', Serial, ['port', 'baudrate', 'timeout']) }), adafruit_dht: () => ({ DHT22: klass('DHT22', DhtPi, ['pin', 'use_pulseio']), DHT11: klass('DHT11', DhtPi, ['pin', 'use_pulseio']) }), board: same(boardPins) };
  }

  // ---------------------------------------------------------------- MicroPython
  class Pin {
    static pyNames = { init: ['mode', 'pull', 'value'], irq: ['handler', 'trigger'] };
    static statics: Record<string, unknown> = { IN: 0, OUT: 1, OPEN_DRAIN: 2, PULL_UP: 1, PULL_DOWN: 2, IRQ_RISING: 8, IRQ_FALLING: 4, IRQ_LOW_LEVEL: 1, IRQ_HIGH_LEVEL: 2 };
    readonly _n: number; private open = false; private up = false;
    constructor(n: unknown, mode?: unknown, pull?: unknown, value?: unknown) { this._n = n instanceof Pin ? n._n : h.pin(n); if (mode !== undefined || pull !== undefined || value !== undefined) this.init(mode, pull, value); }
    init(mode: unknown = 0, pull: unknown = null, value?: unknown) { const m = mode === null ? 0 : num(mode); this.open = m === 2; this.up = pull === 1; if (m === 1 && h.profile.inputOnly?.includes(this._n)) throw err('ValueError', `pin can only be input: ${h.profile.pins[this._n]}`); if (m === 1) { bank.mode(this._n, 'output'); if (value !== undefined) bank.set(this._n, num(value) ? 1 : 0); else bank.set(this._n, bank.pins.get(this._n)!.out >= 0.5 ? 1 : 0); } else { bank.mode(this._n, pull === 1 ? 'pullup' : 'input', pull === 2); if (m === 2 && value !== undefined) this.value(value); } return null; }
    value(v?: unknown) {
      if (v === undefined) { if (bank.pins.get(this._n)!.mode === 'input' && !bank.pins.get(this._n)!.down && bank.input.drive[this._n] === undefined && !bank.input.echo[this._n] && !bank.input.joined?.some((g) => g.includes(this._n))) h.warn(`${h.profile.pins[this._n]} is an input with nothing driving it and no pull-up, so it reads at random. Use Pin.PULL_UP or Pin.PULL_DOWN.`); return bank.read(this._n); }
      const on = v === true || (v !== false && v !== null && num(v) !== 0);
      if (this.open) { if (on) bank.mode(this._n, this.up ? 'pullup' : 'input'); else { bank.mode(this._n, 'output'); bank.set(this._n, 0); } } else bank.set(this._n, on ? 1 : 0);
      return null;
    }
    onCall(v?: unknown) { return this.value(v); } on() { return this.value(1); } off() { return this.value(0); } high() { return this.value(1); } low() { return this.value(0); } toggle() { return this.value(bank.read(this._n) ? 0 : 1); } mode() { return bank.pins.get(this._n)!.mode === 'output' ? 1 : 0; }
    irq(f: unknown = null, trigger: unknown = 12) { const t = num(trigger); h.onPin(this._n, f === null ? null : (l) => ((l ? t & 8 : t & 4) ? h.call(f, [this]) : null)); return null; }
    toPy() { return `Pin(${this._n})`; }
  }
  const pinOf = (p: unknown): number => (p instanceof Pin ? p._n : h.pin(p));
  class PWM {
    static pyNames = { init: ['freq', 'duty_u16', 'duty_ns'] };
    private readonly n: number; private hz = 1000; private d = 0;
    constructor(p: unknown, f?: unknown, u?: unknown, ns?: unknown, ten?: unknown) { this.n = pinOf(p); if (esp && f === undefined) this.hz = 5000; this.init(f, u, ns); if (ten !== undefined) this.duty(ten); }
    private go() { bank.pwm(this.n, this.hz, this.d); return null; }
    init(f?: unknown, u?: unknown, ns?: unknown) { if (f !== undefined) this.freq(f); if (u !== undefined) this.d = num(u) / 65535; if (ns !== undefined) this.d = (num(ns) * this.hz) / 1e9; return this.go(); }
    freq(f?: unknown) { if (f === undefined) return Math.round(this.hz); if (num(f) < (esp ? 1 : 8)) throw err('ValueError', 'freq too small'); const ns = this.d / this.hz; this.hz = num(f); void ns; return this.go(); }
    duty_u16(v?: unknown) { if (v === undefined) return Math.round(this.d * 65535); if (num(v) < 0 || num(v) > 65535) throw err('ValueError', 'duty_u16 must be from 0 to 65535'); this.d = int(v) / 65535; return this.go(); }
    duty_ns(v?: unknown) { if (v === undefined) return Math.round((this.d / this.hz) * 1e9); this.d = (num(v) * this.hz) / 1e9; return this.go(); }
    duty(v?: unknown) { if (!esp) throw err('AttributeError', "'PWM' object has no attribute 'duty'. On a Pico it is duty_u16()"); if (v === undefined) return Math.round(this.d * 1023); this.d = num(v) / 1023; return this.go(); }
    deinit() { bank.mode(this.n, 'input'); return null; }
  }
  class ADC {
    static pyNames = {}; static statics: Record<string, unknown> = { ATTN_0DB: 0, ATTN_2_5DB: 1, ATTN_6DB: 2, ATTN_11DB: 3, WIDTH_12BIT: 3, WIDTH_10BIT: 1, WIDTH_9BIT: 0, CORE_TEMP: 4 };
    private readonly n: number;
    constructor(p: unknown, _k?: unknown) { const v = p instanceof Pin ? p._n : num(p); this.n = !esp && v < 5 && !(p instanceof Pin) ? (v === 4 ? -1 : 26 + v) : v; if (this.n >= 0 && !h.profile.analog.includes(this.n)) throw err('ValueError', `invalid pin: ${h.profile.name} can only measure on ${h.profile.analog.map((x) => h.profile.pins[x]).join(', ')}`); }
    private v() { if (this.n < 0) return 0.706; const v = bank.input.volts[this.n]; if (v === undefined) { h.warn(`${h.profile.pins[this.n]} has nothing connected, so it measures noise.`); return 0.3 + h.rand() * 0.5; } return Math.max(0, Math.min(3.3, v)); }
    read_u16() { return Math.round((this.v() / 3.3) * 65535); } read() { if (!esp) throw err('AttributeError', "'ADC' object has no attribute 'read'. On a Pico it is read_u16()"); return Math.round((this.v() / 3.3) * 4095); } read_uv() { return Math.round(this.v() * 1e6); } atten() { return null; } width() { return null; }
  }
  class I2C extends Bus { constructor(_id: unknown = 0, scl?: unknown, sda?: unknown, _f?: unknown, _t?: unknown) { const [a, b] = scl === undefined && num(_id ?? 0) === 1 && !esp ? [6, 7] : h.profile.i2c; super(h, sda === undefined ? a : pinOf(sda), scl === undefined ? b : pinOf(scl)); } }
  class SoftI2C extends Bus { constructor(scl: unknown, sda: unknown, _f?: unknown) { super(h, pinOf(sda), pinOf(scl)); } }
  class SPI { static pyNames = {}; readonly _p: { sck: number; mosi: number; miso: number }; constructor(_i?: unknown, _b?: unknown, _po?: unknown, _ph?: unknown, _bits?: unknown, _first?: unknown, sck?: unknown, mosi?: unknown, miso?: unknown) { const d = spiPins(id); this._p = { sck: sck === undefined ? d.sck : pinOf(sck), mosi: mosi === undefined ? d.mosi : pinOf(mosi), miso: miso === undefined ? d.miso : pinOf(miso) }; } init() { return null; } write() { return null; } read(n: unknown) { return new Bytes(Array(num(n)).fill(0)); } deinit() { return null; } }
  class UART extends Port { constructor(n: unknown = 1, baud: unknown = 9600, tx?: unknown, rx?: unknown, _bits?: unknown, _par?: unknown, _stop?: unknown, wait?: unknown) { const [a, b] = esp ? [17, 16] : num(n) === 1 ? [4, 5] : [0, 1]; super(h, baud, tx === undefined ? a : pinOf(tx), rx === undefined ? b : pinOf(rx), wait === undefined ? null : num(wait)); if (wait === undefined) (this as unknown as { wait: null }).wait = null; } }
  class Timer {
    static pyNames = { init: ['mode', 'period', 'callback', 'freq'] }; static statics: Record<string, unknown> = { PERIODIC: 1, ONE_SHOT: 0 }; private stop: (() => void) | null = null;
    constructor(_i?: unknown, mode?: unknown, period?: unknown, cb?: unknown, freq?: unknown) { if (cb !== undefined) this.init(mode, period, cb, freq); }
    init(mode: unknown = 1, period: unknown = 1000, cb: unknown = null, freq?: unknown) { this.deinit(); const ms = freq !== undefined ? 1000 / num(freq) : num(period); if (cb !== null) this.stop = h.every(ms, () => h.call(cb, [this]), num(mode) === 0); return null; }
    deinit() { this.stop?.(); this.stop = null; return null; }
  }
  const pulse = async (p: unknown, level: unknown, limit: unknown = 1e6) => {
    const n = pinOf(p), want = num(level) ? 1 : 0, end = h.now() + num(limit) / 1000;
    const until = async (l: number) => { while (bank.read(n) !== l) { if (h.now() >= end) return false; const c = bank.nextChange(n); await h.sleep(Math.max(1e-4, Math.min(end, c ?? end) - h.now() + (c ? 1e-5 : 0))); } return true; };
    if (!(await until(want))) return -2; const t0 = h.now(); if (!(await until(1 - want))) return -1; return Math.round((h.now() - t0) * 1000);
  };
  class NeoPixel {
    static pyNames = {}; private c: number[][]; private u: DeviceUse; readonly n: number;
    constructor(p: unknown, n: unknown, _bpp?: unknown) { this.n = num(n); this.c = Array.from({ length: this.n }, () => [0, 0, 0]); this.u = h.use('pixels', { din: pinOf(p) }); bank.mode(pinOf(p), 'output'); }
    get length() { return this.n; } getItem(i: unknown) { return tuple(this.c[num(i) < 0 ? this.n + num(i) : num(i)] ?? (() => { throw err('IndexError', 'pixel index out of range'); })()); }
    setItem(i: unknown, v: unknown) { const k = num(i) < 0 ? this.n + num(i) : num(i); if (k < 0 || k >= this.n) throw err('IndexError', 'pixel index out of range'); this.c[k] = list(v).slice(0, 3).map((x) => int(x) & 255); }
    fill(v: unknown) { this.c = this.c.map(() => list(v).slice(0, 3).map((x) => int(x) & 255)); return null; } write() { this.u.show = { colors: this.c.map(([r, g, b]) => (r << 16) | (g << 8) | b) }; return null; }
  }
  class Dht { static pyNames = {}; private u: DeviceUse; private got: { t: number; h: number } | null = null; constructor(p: unknown) { this.u = h.use('dht', { data: pinOf(p) }); bank.mode(pinOf(p), 'pullup'); } async measure() { await h.sleep(20); this.got = ((await reply(h, this.u, 'reading')) as { t: number; h: number }) ?? null; if (!this.got) throw err('OSError', 110); return null; } temperature() { return this.got ? fl(Math.round(this.got.t * 10) / 10) : 0; } humidity() { return this.got ? fl(Math.round(this.got.h * 10) / 10) : 0; } }
  class OledM extends Oled { constructor(w: unknown, k: unknown, b: unknown, a?: unknown) { super(h, w, k, b, a); } }
  class LcdM extends I2cLcd { constructor(b: unknown, a?: unknown, r?: unknown, c?: unknown) { if (!(b instanceof Bus)) throw err('TypeError', 'the display needs the I2C bus it is on'); super(h, b._pins, a, r, c); } }
  const vec = (x: number, y: number, z: number) => new Module('vector', { x: fl(x), y: fl(y), z: fl(z), xyz: tuple([fl(x), fl(y), fl(z)]) });
  class MpuM { static pyNames = {}; private u: DeviceUse; constructor(b: unknown, _a?: unknown) { if (!(b instanceof Bus)) throw err('TypeError', 'the sensor needs the I2C bus it is on'); this.u = h.use('imu', b._pins, 0x68); } async _start() { if (!(await reply(h, this.u, 'reading'))) throw err('OSError', 'the MPU-6050 does not answer'); } private get r() { return (h.inbox(this.u.id).reading as Imu) ?? { ax: 0, ay: 0, az: 1, gx: 0, gy: 0, gz: 0, t: 25 }; } get accel() { const r = this.r; return vec(r.ax, r.ay, r.az); } get gyro() { const r = this.r; return vec(r.gx, r.gy, r.gz); } get temperature() { return fl(this.r.t); } }
  class Tof { static pyNames = {}; private u: DeviceUse; constructor(b: unknown, _a?: unknown) { if (!(b instanceof Bus)) throw err('TypeError', 'the sensor needs the I2C bus it is on'); this.u = h.use('tof', b._pins, 0x29); } async _start() { if (!(await reply(h, this.u, 'found'))) throw err('OSError', 5); } async read() { await h.sleep(30); return Math.round(((await reply(h, this.u, 'reading')) as { mm: number }).mm); } async ping() { return this.read(); } get range() { return this.read(); } start() { return null; } stop() { return null; } set_measurement_timing_budget() { return null; } set_Vcsel_pulse_period() { return null; } }
  class Hcsr { static pyNames = {}; private t: Pin; private e: Pin; constructor(t: unknown, e: unknown, private limit: unknown = 30000) { this.t = new Pin(pinOf(t), 1, null, 0); this.e = new Pin(pinOf(e), 0); } private async us() { this.t.value(1); await h.sleep(0.01); this.t.value(0); const d = await pulse(this.e, 1, this.limit); if (d < 0) throw err('OSError', 'Out of range'); return d; } async distance_cm() { return fl((await this.us()) / 2 / 29.1); } async distance_mm() { return Math.floor(((await this.us()) * 100) / 582); } }
  class ServoM { static pyNames = {}; private p: PWM; constructor(p: unknown) { this.p = new PWM(p, 50); } write(a: unknown) { return this.p.duty_ns((500 + (Math.max(0, Math.min(180, num(a))) / 180) * 2000) * 1000); } move(a: unknown) { return this.write(a); } write_angle(a: unknown) { return this.write(a); } off() { return this.p.deinit(); } }
  class Nrf {
    static pyNames = { send: ['buf', 'timeout'] }; private u: DeviceUse; private to = ''; private pipes: string[] = []; private conf = { ch: 46, rate: 0, listen: false }; private size: number;
    constructor(spi: unknown, csn: unknown, ce: unknown, channel: unknown = 46, size: unknown = 16) { const s = spi instanceof SPI ? spi._p : spiPins(id); this.size = num(size); this.conf.ch = num(channel); this.u = h.use('radio', { ce: pinOf(ce), csn: pinOf(csn), ...s }); bank.mode(pinOf(ce), 'output'); bank.mode(pinOf(csn), 'output'); this.push(); }
    async _start() { if ((await reply(h, this.u, 'found')) === undefined) throw err('OSError', 'nRF24L01+ Hardware not responding'); }
    private push() { this.u.show = { ...this.conf, pipes: Array.from(this.pipes, (p) => p ?? '') }; return null; } private hex(a: unknown) { return buffer(a).slice(0, 5).map((b) => b.toString(16).padStart(2, '0')).join(''); } private get box() { return (h.inbox(this.u.id).packets as { bytes: number[] }[]) ?? []; }
    open_tx_pipe(a: unknown) { this.to = this.hex(a); return null; } open_rx_pipe(n: unknown, a: unknown) { this.pipes[num(n)] = this.hex(a); return this.push(); } start_listening() { this.conf.listen = true; return this.push(); } stop_listening() { this.conf.listen = false; return this.push(); } set_channel(c: unknown) { this.conf.ch = num(c); return this.push(); } set_power_speed() { return null; } any() { return this.box.length > 0; } recv() { const b = this.box.shift()?.bytes ?? []; return new Bytes([...b, ...Array(Math.max(0, this.size - b.length)).fill(0)]); }
    async send(v: unknown) { if (this.conf.listen) throw err('OSError', 'call stop_listening() before send()'); (this.u.sent ??= []).push({ to: this.to, bytes: buffer(v).slice(0, 32) }); await h.sleep(1); if (!((h.inbox(this.u.id).peers as string[]) ?? []).includes(this.to)) throw err('OSError', 'send failed'); return null; }
  }
  let mac = '24:6F:28:00:00:01';
  const unmac = (s: string) => new Bytes(s.split(':').map((x) => parseInt(x, 16)));
  class Espnow {
    static pyNames = { recv: ['timeout_ms'], irecv: ['timeout_ms'] }; private u: DeviceUse = h.use('espnow', {}); private peers = new Set<string>(); private name = (a: unknown) => buffer(a).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(':');
    private get box() { mac = String(h.inbox(this.u.id).mac ?? mac); return (h.inbox(this.u.id).packets as { from: string; bytes: number[] }[]) ?? []; } active() { return true; } add_peer(a: unknown) { this.peers.add(this.name(a)); return null; } del_peer(a: unknown) { this.peers.delete(this.name(a)); return null; } any() { return this.box.length > 0; }
    async send(a: unknown, m?: unknown, _s?: unknown) { const all = m === undefined, to = all ? [...this.peers] : [this.name(a)]; let ok = true; for (const t of to) { if (!this.peers.has(t)) throw err('OSError', 'ESP_ERR_ESPNOW_NOT_FOUND: call add_peer() first'); (this.u.sent ??= []).push({ to: t, bytes: buffer(all ? a : m).slice(0, 250) }); ok &&= t === 'FF:FF:FF:FF:FF:FF' || ((h.inbox(this.u.id).peers as string[]) ?? []).includes(t); } await h.sleep(1); return ok; }
    async recv(ms: unknown = null) { const end = ms === null ? Infinity : h.now() + num(ms); for (;;) { const m = this.box.shift(); if (m) return tuple([unmac(m.from), new Bytes(m.bytes)]); if (h.now() >= end) return tuple([null, null]); await h.turn(); } } async irecv(ms: unknown = null) { return this.recv(ms); }
    irq(f: unknown) { let had = 0; h.every(5, () => { const n = this.box.length; if (n && n !== had) { had = n; return h.call(f, [this]); } had = n; return null; }); return null; }
  }
  class Wlan { static pyNames: Record<string, string[]> = { config: ['mac', 'channel', 'ssid', 'pm'] }; private on = false; private in = false; constructor(_i?: unknown) {} active(v?: unknown) { if (v === undefined) return this.on; this.on = !!v; return null; } config(k?: unknown) { return k === 'mac' ? unmac(mac) : null; } connect() { this.in = true; h.warn('Wi-Fi joins in the simulation, but there is no internet or web page behind it here. Use ESP-NOW or Bluetooth between boards.'); return null; } isconnected() { return this.in; } disconnect() { this.in = false; return null; } status() { return this.in ? 3 : 0; } ifconfig() { return tuple(['192.168.4.2', '255.255.255.0', '192.168.4.1', '8.8.8.8']); } scan() { return []; } }
  const start = (o: object) => (o as { _start: () => unknown })._start();
  const machine = () => ({
    Pin: klass('Pin', Pin, ['id', 'mode', 'pull', 'value']), PWM: klass('PWM', PWM, ['dest', 'freq', 'duty_u16', 'duty_ns', 'duty']), ADC: klass('ADC', ADC, ['pin', 'atten']), I2C: klass('I2C', I2C, ['id', 'scl', 'sda', 'freq', 'timeout']), SoftI2C: klass('SoftI2C', SoftI2C, ['scl', 'sda', 'freq']), SPI: klass('SPI', SPI, ['id', 'baudrate', 'polarity', 'phase', 'bits', 'firstbit', 'sck', 'mosi', 'miso']), SoftSPI: klass('SoftSPI', class extends SPI { constructor(b?: unknown, po?: unknown, ph?: unknown, bi?: unknown, f?: unknown, a?: unknown, c?: unknown, d?: unknown) { super(1, b, po, ph, bi, f, a, c, d); } }, ['baudrate', 'polarity', 'phase', 'bits', 'firstbit', 'sck', 'mosi', 'miso']),
    UART: klass('UART', UART, ['id', 'baudrate', 'tx', 'rx', 'bits', 'parity', 'stop', 'timeout']), Timer: klass('Timer', Timer, ['id', 'mode', 'period', 'callback', 'freq']), time_pulse_us: N('time_pulse_us', pulse, ['pin', 'pulse_level', 'timeout_us']), freq: N('freq', () => (esp ? 160e6 : 125e6)), reset: N('reset', () => { throw err('SystemExit'); }), unique_id: N('unique_id', () => bytesOf('kerf0001')), idle: N('idle', none), disable_irq: N('disable_irq', none), enable_irq: N('enable_irq', none), lightsleep: N('lightsleep', async (ms: unknown) => { await h.sleep(num(ms)); return null; }), deepsleep: N('deepsleep', async (ms: unknown) => { await h.sleep(num(ms)); return null; }),
  });
  const lcd = () => ({ I2cLcd: klass('I2cLcd', LcdM, ['i2c', 'i2c_addr', 'num_lines', 'num_columns'], start) }), imu = () => ({ MPU6050: klass('MPU6050', MpuM, ['i2c', 'addr'], start) });
  const all: Record<string, () => Record<string, unknown>> = {
    machine, ...common, micropython: same({ const: N('const', (v: unknown) => v), alloc_emergency_exception_buf: N('alloc_emergency_exception_buf', none), schedule: N('schedule', (f: unknown, a: unknown) => h.call(f, [a])) }), neopixel: () => ({ NeoPixel: klass('NeoPixel', NeoPixel, ['pin', 'n', 'bpp']) }), dht: () => ({ DHT22: klass('DHT22', Dht, ['pin']), DHT11: klass('DHT11', class extends Dht {}, ['pin']) }),
    ssd1306: () => ({ SSD1306_I2C: klass('SSD1306_I2C', OledM, ['width', 'height', 'i2c', 'addr'], start) }), pico_i2c_lcd: lcd, machine_i2c_lcd: lcd, esp8266_i2c_lcd: lcd, i2c_lcd: lcd, lcd_api: same({ LcdApi: null }), imu, mpu6050: imu, vl53l0x: () => ({ VL53L0X: klass('VL53L0X', Tof, ['i2c', 'address'], start) }), hcsr04: () => ({ HCSR04: klass('HCSR04', Hcsr, ['trigger_pin', 'echo_pin', 'echo_timeout_us']) }), servo: () => ({ Servo: klass('Servo', ServoM, ['pin']) }), nrf24l01: () => ({ NRF24L01: klass('NRF24L01', Nrf, ['spi', 'csn', 'ce', 'channel', 'payload_size'], start), POWER_3: 6, SPEED_250K: 32, SPEED_1M: 0, SPEED_2M: 8 }),
    network: () => ({ WLAN: klass('WLAN', Wlan, ['interface']), STA_IF: 0, AP_IF: 1 }), espnow: () => ({ ESPNow: klass('ESPNow', Espnow) }),
  };
  for (const m of ['time', 'random', 'struct', 'json', 'os', 'collections', 'sys']) all[`u${m}`] = all[m];
  return all;
}
export type { Kw };
export { F, Tuple };
