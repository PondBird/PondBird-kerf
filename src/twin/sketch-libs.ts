/** The Arduino libraries, each talking to the simulated part it is made for. */
import { Ref, fromBytes, sizeOfValue, textOf, toBytes } from './bytes';
import type { DeviceUse } from './protocol';
import type { BoardProfile } from './profiles';
import { Screen, TextLcd } from './screen';

export interface LibHost {
  profile: BoardProfile;
  now(): number;
  /** Waits until a simulated time, ms. */
  wait(until: number): Promise<void>;
  /** Waits for the next slice, when the world has had its say. */
  turn(): Promise<void>;
  pin(p: unknown, what: string): number;
  warn(text: string): void;
  /** Tells the world of a device; it hears back in inbox(id). */
  use(lib: string, pins: Record<string, number>, addr?: number): DeviceUse;
  inbox(id: number): Record<string, unknown>;
  show(v: unknown, fmt?: number): string;
  set(pin: number, level: 0 | 1): void;
  read(pin: number): 0 | 1;
  mode(pin: number, m: 'input' | 'output' | 'pullup'): void;
  ping(trig: number, echo: number): number | null;
  /** Makes the calls of a serial port. */
  serial(port: SerialPort): Record<string, unknown>;
  callback(fn: (...a: unknown[]) => unknown, ...a: unknown[]): void;
}
/** One serial line: what came in and has not been read, and where what goes out goes. */
export class SerialPort { baud = 0; inp = ''; free = 0; timeout = 1000; constructor(readonly name: string, public send: (text: string) => void, readonly pull: () => void = () => {}) {} }

const SPI_PINS: Record<string, { sck: number; mosi: number; miso: number }> = { uno: { sck: 13, mosi: 11, miso: 12 }, nano: { sck: 13, mosi: 11, miso: 12 }, esp32: { sck: 18, mosi: 23, miso: 19 }, pico: { sck: 18, mosi: 19, miso: 16 }, pi: { sck: 11, mosi: 10, miso: 9 } };
export const spiPins = (id: string) => SPI_PINS[id] ?? SPI_PINS.uno;
const addrOf = (a: unknown): string => (typeof a === 'number' || typeof a === 'bigint' ? `#${BigInt(a).toString(16)}` : toBytes(a).slice(0, 5).map((b) => b.toString(16).padStart(2, '0')).join(''));
/** Waits for a device to answer: null when it does not within a tenth of a second. */
export async function answer(h: LibHost, u: DeviceUse, key: string, ms = 100): Promise<unknown> {
  const end = h.now() + ms;
  while (h.inbox(u.id)[key] === undefined) { if (h.now() >= end) return null; await h.turn(); }
  return h.inbox(u.id)[key];
}
const ref = (r: unknown, v: unknown) => { if (r instanceof Ref) r.set(v); };
interface Imu { ax: number; ay: number; az: number; gx: number; gy: number; gz: number; t: number }
export const irValue = (cmd: number) => { let r = 0; for (let i = 0; i < 8; i++) if (cmd & (1 << i)) r |= 0x80 >> i; return 0xff0000 + r * 256 + (255 - r); };
const IR_CODES = [0x16, 0x0c, 0x18, 0x5e, 0x08, 0x1c, 0x5a, 0x42, 0x52, 0x4a, 0x46, 0x15, 0x44, 0x43, 0x40, 0x19, 0x0d];
export const irCommand = (key: number) => IR_CODES[key] ?? 0;

export function sketchLibs(h: LibHost): Record<string, unknown> {
  const i2c = () => ({ sda: h.profile.i2c[0], scl: h.profile.i2c[1] });
  abstract class Lines {
    lcd = new TextLcd();
    abstract u: DeviceUse;
    protected lit = true;
    push() { this.u.show = { lines: this.lcd.text(), back: this.lit }; }
    print(v: unknown, f?: number) { const s = h.show(v, f); this.lcd.put(s); this.push(); return s.length; }
    write(v: unknown) { this.lcd.put(typeof v === 'number' ? String.fromCharCode(v) : h.show(v)); this.push(); return 1; }
    println(v: unknown = '', f?: number) { return this.print(v, f); }
    setCursor(x: number, y: number) { this.lcd.x = Number(x); this.lcd.y = Math.min(this.lcd.lines - 1, Number(y)); }
    clear() { this.lcd.clear(); this.push(); }
    home() { this.lcd.x = this.lcd.y = 0; }
    display() { this.lcd.on = true; this.push(); } noDisplay() { this.lcd.on = false; this.push(); }
    cursor() {} noCursor() {} blink() {} noBlink() {} autoscroll() {} noAutoscroll() {} leftToRight() {} rightToLeft() {} createChar() {}
    scrollDisplayLeft() { this.lcd.shift++; this.push(); } scrollDisplayRight() { this.lcd.shift = Math.max(0, this.lcd.shift - 1); this.push(); }
  }
  class LiquidCrystal extends Lines {
    u: DeviceUse;
    constructor(...p: number[]) { super(); const q = p.map((x) => h.pin(x, 'LiquidCrystal')), [rs, e, ...d] = q.length === 6 || q.length === 10 ? q : [q[0], ...q.slice(2)], [d4, d5, d6, d7] = d.slice(-4); this.u = h.use('lcd', { rs, e, d4, d5, d6, d7 }); this.push(); }
    begin(c = 16, l = 2) { this.lcd = new TextLcd(Number(c), Number(l)); this.push(); }
  }
  class LiquidCrystal_I2C extends Lines {
    u: DeviceUse;
    constructor(addr: number, c = 16, l = 2) { super(); this.u = h.use('lcd-i2c', i2c(), Number(addr)); this.lcd = new TextLcd(Number(c), Number(l)); this.lit = false; this.push(); }
    async init() { await answer(h, this.u, 'found'); this.push(); } async begin() { await this.init(); }
    backlight() { this.lit = true; this.push(); } noBacklight() { this.lit = false; this.push(); } setBacklight(v: number) { this.lit = !!Number(v); this.push(); }
  }
  class Adafruit_NeoPixel {
    private c: number[]; private bright = 255; u: DeviceUse;
    constructor(private n: number, pin: number) { this.c = Array(Math.max(0, Number(n))).fill(0); this.u = h.use('pixels', { din: h.pin(pin, 'Adafruit_NeoPixel') }); }
    static Color(r: number, g: number, b: number) { return ((Number(r) & 255) << 16) | ((Number(g) & 255) << 8) | (Number(b) & 255); }
    begin() { h.mode(this.u.pins.din, 'output'); }
    show() { const k = this.bright / 255; this.u.show = { colors: this.c.map((v) => (Math.round(((v >> 16) & 255) * k) << 16) | (Math.round(((v >> 8) & 255) * k) << 8) | Math.round((v & 255) * k)) }; }
    setPixelColor(i: number, r: number, g?: number, b?: number) { if (i >= 0 && i < this.c.length) this.c[Number(i)] = g === undefined ? Number(r) & 0xffffff : Adafruit_NeoPixel.Color(r, g, b ?? 0); }
    getPixelColor(i: number) { return this.c[Number(i)] ?? 0; }
    Color(r: number, g: number, b: number) { return Adafruit_NeoPixel.Color(r, g, b); }
    ColorHSV(hue: number, s = 255, v = 255) { const k = ((Number(hue) % 65536) / 65536) * 6, f = (n: number) => { const q = (n + k) % 6; return Math.round(v - v * (s / 255) * Math.max(0, Math.min(q, 4 - q, 1))); }; return Adafruit_NeoPixel.Color(f(5), f(3), f(1)); }
    gamma32(c: number) { return c; } gamma8(c: number) { return c; }
    fill(c = 0, from = 0, n = this.c.length) { for (let i = Number(from); i < Math.min(this.c.length, Number(from) + (Number(n) || this.c.length)); i++) this.c[i] = Number(c); }
    clear() { this.c.fill(0); } setBrightness(b: number) { this.bright = Math.max(0, Math.min(255, Number(b))); } numPixels() { return Number(this.n); }
    rainbow(first = 0) { for (let i = 0; i < this.c.length; i++) this.c[i] = this.ColorHSV(Number(first) + (i * 65536) / this.c.length); }
  }
  class Adafruit_SSD1306 {
    s: Screen; u: DeviceUse | null = null;
    constructor(w = 128, hh = 64) { this.s = new Screen(Number(w) || 128, Number(hh) || 64); }
    async begin(_v = 2, addr = 0x3c) { this.u = h.use('oled', i2c(), Number(addr)); return (await answer(h, this.u, 'found')) !== null; }
    display() { if (this.u) this.u.show = { bitmap: this.s.hex() }; } clearDisplay() { this.s.clear(); } invertDisplay(v: unknown) { this.s.inverted = !!v; this.display(); }
    setTextSize(n: number) { this.s.size = Math.max(1, Number(n)); } setTextColor(c: number, bg?: number) { this.s.ink = Number(c); this.s.paper = bg === undefined ? null : Number(bg); } setTextWrap(v: unknown) { this.s.wrap = !!v; }
    setCursor(x: number, y: number) { this.s.x = Number(x); this.s.y = Number(y); } getCursorX() { return this.s.x; } getCursorY() { return this.s.y; }
    print(v: unknown, f?: number) { this.s.print(h.show(v, f)); } println(v: unknown = '', f?: number) { this.s.print(`${h.show(v, f)}\n`); } write(c: number) { this.s.print(String.fromCharCode(Number(c))); }
    drawPixel(x: number, y: number, c: number) { this.s.dot(x, y, c); } drawLine(a: number, b: number, c: number, d: number, k: number) { this.s.line(a, b, c, d, k); }
    drawFastHLine(x: number, y: number, w: number, c: number) { this.s.box(x, y, w, 1, c, true); } drawFastVLine(x: number, y: number, w: number, c: number) { this.s.box(x, y, 1, w, c, true); }
    drawRect(x: number, y: number, w: number, k: number, c: number) { this.s.box(x, y, w, k, c); } fillRect(x: number, y: number, w: number, k: number, c: number) { this.s.box(x, y, w, k, c, true); }
    drawRoundRect(x: number, y: number, w: number, k: number, _r: number, c: number) { this.s.box(x, y, w, k, c); } fillRoundRect(x: number, y: number, w: number, k: number, _r: number, c: number) { this.s.box(x, y, w, k, c, true); }
    drawCircle(x: number, y: number, r: number, c: number) { this.s.circle(x, y, r, c); } fillCircle(x: number, y: number, r: number, c: number) { this.s.circle(x, y, r, c, true); }
    drawTriangle(a: number, b: number, c: number, d: number, e: number, f: number, k: number) { this.s.line(a, b, c, d, k); this.s.line(c, d, e, f, k); this.s.line(e, f, a, b, k); } fillTriangle(a: number, b: number, c: number, d: number, e: number, f: number, k: number) { this.s.triangle([a, b, c, d, e, f], k); }
    drawChar(x: number, y: number, c: number, k: number, _bg: number, size: number) { this.s.letter(Number(c), x, y, k, Number(size) || 1); }
    drawBitmap(x: number, y: number, bits: number[], w: number, k: number, c: number) { const row = Math.ceil(w / 8); for (let j = 0; j < k; j++) for (let i = 0; i < w; i++) if ((Number(bits[j * row + (i >> 3)]) >> (7 - (i & 7))) & 1) this.s.dot(x + i, y + j, c); }
    width() { return this.s.w; } height() { return this.s.h; } setRotation() {} startscrollright() {} startscrollleft() {} stopscroll() {} dim() {} cp437() {}
  }
  class DHT {
    u: DeviceUse;
    constructor(pin: number) { this.u = h.use('dht', { data: h.pin(pin, 'DHT') }); }
    begin() { h.mode(this.u.pins.data, 'pullup'); } async read() { return (await answer(h, this.u, 'reading')) !== null; }
    async readTemperature(f = false) { const r = (await answer(h, this.u, 'reading')) as { t: number } | null; if (!r) return NaN; const t = Math.round(r.t * 10) / 10; return f ? t * 1.8 + 32 : t; }
    async readHumidity() { const r = (await answer(h, this.u, 'reading')) as { h: number } | null; return r ? Math.round(r.h * 10) / 10 : NaN; }
    computeHeatIndex(t: number, _hum: number) { return t; } convertCtoF(c: number) { return c * 1.8 + 32; } convertFtoC(f: number) { return (f - 32) / 1.8; }
  }
  class RF24 {
    u: DeviceUse; private to = ''; private pipes: string[] = []; private conf = { ch: 76, rate: 0, listen: false }; private size = 32;
    constructor(ce: number, csn: number) { this.u = h.use('radio', { ce: h.pin(ce, 'RF24'), csn: h.pin(csn, 'RF24'), ...spiPins(h.profile.id) }); this.push(); }
    private push() { this.u.show = { ...this.conf, pipes: this.pipes.map((p) => p ?? '') }; }
    private get box() { return ((h.inbox(this.u.id).packets as { pipe: number; bytes: number[] }[]) ?? []); }
    async begin() { h.mode(this.u.pins.csn, 'output'); h.mode(this.u.pins.ce, 'output'); return (await answer(h, this.u, 'found')) !== null; }
    async isChipConnected() { return (await answer(h, this.u, 'found')) !== null; }
    openWritingPipe(a: unknown) { this.to = addrOf(a); } openReadingPipe(n: number, a: unknown) { this.pipes[Number(n)] = addrOf(a); this.push(); } closeReadingPipe(n: number) { this.pipes[Number(n)] = ''; this.push(); }
    startListening() { this.conf.listen = true; this.push(); } stopListening() { this.conf.listen = false; this.push(); }
    setChannel(c: number) { this.conf.ch = Number(c); this.push(); } setDataRate(r: number) { this.conf.rate = Number(r); this.push(); return true; }
    setPayloadSize(n: number) { this.size = Math.min(32, Number(n)); } getPayloadSize() { return this.size; } getDynamicPayloadSize() { return this.box[0]?.bytes.length ?? 0; }
    setPALevel() {} setRetries() {} setAutoAck() {} enableDynamicPayloads() {} disableDynamicPayloads() {} enableAckPayload() {} setAddressWidth() {} setCRCLength() {} flush_rx() { h.inbox(this.u.id).packets = []; } flush_tx() {} powerUp() {} powerDown() {} printDetails() {} printPrettyDetails() {} maskIRQ() {}
    async write(v: unknown, n?: number) {
      if (this.conf.listen) { h.warn('radio.write() while listening sends nothing. Call radio.stopListening() first.'); return false; }
      if (!this.to) { h.warn('radio.write() before openWritingPipe(), so nobody is listening for it.'); return false; }
      const b = toBytes(v).slice(0, Math.min(32, Number(n) || 32));
      (this.u.sent ??= []).push({ to: this.to, bytes: b });
      await h.wait(h.now() + 0.6);
      return ((h.inbox(this.u.id).peers as string[]) ?? []).includes(this.to);
    }
    async writeFast(v: unknown, n?: number) { return this.write(v, n); } txStandBy() { return true; }
    available(pipe?: unknown) { const m = this.box[0]; if (m) ref(pipe, m.pipe); return !!m && this.conf.listen; }
    read(v: unknown, n?: number) { const m = this.box.shift(); if (m) fromBytes(v, m.bytes, 0, Number(n) || 32); }
  }
  const port = (name: string, rx: number, tx: number) => { const u = h.use('uart', { rx, tx }), p: SerialPort = new SerialPort(name, (t) => { u.show = { baud: p.baud }; (u.sent ??= []).push(t); }, () => { const box = h.inbox(u.id); if (box.text) { p.inp += String(box.text); box.text = ''; } }); return p; };
  /** Gives an object the calls of a serial port. */
  const serialOn = (target: object, p: SerialPort) => { for (const [k, v] of Object.entries(h.serial(p))) if (!(k in target)) Object.defineProperty(target, k, { value: v, writable: true, configurable: true }); };
  class SoftwareSerial { constructor(rx: number, tx: number) { const r = h.pin(rx, 'SoftwareSerial'), t = h.pin(tx, 'SoftwareSerial'); h.mode(r, 'pullup'); h.mode(t, 'output'); h.set(t, 1); serialOn(this, port('SoftwareSerial', r, t)); } listen() { return true; } isListening() { return true; } overflow() { return false; } }
  class HardwareSerial {
    p: SerialPort | null = null;
    constructor(private n = 1) {}
    begin(baud: number, _c?: unknown, rx?: number, tx?: number) {
      const [t0, r0] = h.profile.serials[this.n - 1] ?? [];
      const r = rx ?? r0, t = tx ?? t0;
      if (r === undefined || t === undefined) throw new Error(`Serial${this.n}: ${h.profile.name} has only one serial port, which the USB cable uses. Use SoftwareSerial for another.`);
      this.p = port(`Serial${this.n}`, h.pin(r, 'Serial.begin'), h.pin(t, 'Serial.begin'));
      serialOn(this, this.p); (h.serial(this.p).begin as (b: number) => void)(baud);
    }
    available() { return 0; } setPins() {}
  }
  class BluetoothSerial {
    u: DeviceUse | null = null; private conf: { name: string; to?: string } = { name: 'ESP32' };
    constructor() { if (h.profile.id !== 'esp32') throw new Error(`BluetoothSerial needs an ESP32, and this is ${h.profile.name}. Use an HC-05 module with SoftwareSerial.`); }
    begin(name: unknown = 'ESP32') { this.conf.name = textOf(name); const u = (this.u = h.use('bt', {})); u.show = this.conf; const p: SerialPort = new SerialPort('SerialBT', (t) => { (u.sent ??= []).push(t); }, () => { const b = h.inbox(u.id); if (b.text) { p.inp += String(b.text); b.text = ''; } }); p.baud = 1e6; serialOn(this, p); return true; }
    async connect(name: unknown) { if (!this.u) return false; this.conf.to = textOf(name); this.u.show = this.conf; h.inbox(this.u.id).linked = undefined; await h.turn(); return !!(await answer(h, this.u, 'linked', 3000)); }
    connected() { return !!(this.u && h.inbox(this.u.id).linked); } hasClient() { return this.connected(); } setPin() {} disconnect() { return true; }
  }
  class Stepper {
    private at = 0; private ms = 2; private p: number[];
    constructor(private turn: number, ...pins: number[]) { this.p = pins.map((x) => h.pin(x, 'Stepper')); for (const x of this.p) h.mode(x, 'output'); }
    setSpeed(rpm: number) { this.ms = 60000 / Number(this.turn) / Math.max(1e-3, Number(rpm)); }
    async step(n: number) {
      const SEQ = [[1, 0, 1, 0], [0, 1, 1, 0], [0, 1, 0, 1], [1, 0, 0, 1]], d = Math.sign(Number(n));
      for (let k = 0; k < Math.abs(Math.trunc(Number(n))); k++) { this.at = (this.at + d + 4) % 4; SEQ[this.at].forEach((v, i) => { if (this.p[i] !== undefined) h.set(this.p[i], v as 0 | 1); }); await h.wait(h.now() + this.ms); }
    }
  }
  class AccelStepper {
    static DRIVER = 1; static FULL2WIRE = 2; static FULL4WIRE = 4; static HALF4WIRE = 8;
    private pos = 0; private goal = 0; private max = 1; private acc = 0; private v = 0; private next = 0; private p: number[];
    constructor(private kind = 4, ...pins: number[]) { this.p = pins.map((x) => h.pin(x, 'AccelStepper')); for (const x of this.p) h.mode(x, 'output'); }
    setMaxSpeed(v: number) { this.max = Math.abs(Number(v)) || 1; } setAcceleration(a: number) { this.acc = Math.abs(Number(a)); } setSpeed(v: number) { this.v = Number(v); } speed() { return this.v; } maxSpeed() { return this.max; }
    moveTo(p: number) { this.goal = Math.trunc(Number(p)); } move(n: number) { this.goal = this.pos + Math.trunc(Number(n)); } stop() { const n = this.acc ? Math.ceil((this.v * this.v) / (2 * this.acc)) : 0; this.goal = this.pos + Math.sign(this.v) * n; }
    distanceToGo() { return this.goal - this.pos; } targetPosition() { return this.goal; } currentPosition() { return this.pos; } setCurrentPosition(p: number) { this.pos = this.goal = Math.trunc(Number(p)); this.v = 0; } isRunning() { return this.v !== 0 || this.goal !== this.pos; }
    enableOutputs() {} disableOutputs() {} setEnablePin() {} setPinsInverted() {} setMinPulseWidth() {}
    private pulse(d: number) {
      this.pos += d;
      if (this.kind === 1) { h.set(this.p[1], d > 0 ? 1 : 0); h.set(this.p[0], 1); h.set(this.p[0], 0); return; }
      const SEQ = this.kind === 8 ? [[1, 0, 0, 0], [1, 1, 0, 0], [0, 1, 0, 0], [0, 1, 1, 0], [0, 0, 1, 0], [0, 0, 1, 1], [0, 0, 0, 1], [1, 0, 0, 1]] : [[1, 0, 1, 0], [0, 1, 1, 0], [0, 1, 0, 1], [1, 0, 0, 1]], q = SEQ[((this.pos % SEQ.length) + SEQ.length) % SEQ.length];
      // in half steps the library takes the pins as IN1, IN3, IN2, IN4 too
      (this.kind === 8 ? [q[0], q[2], q[1], q[3]] : q).forEach((v, i) => { if (this.p[i] !== undefined) h.set(this.p[i], v as 0 | 1); });
    }
    runSpeed() { if (!this.v || h.now() < this.next) return false; this.next = Math.max(this.next, h.now() - 1) + 1000 / Math.abs(this.v); this.pulse(Math.sign(this.v)); return true; }
    run() {
      const left = this.goal - this.pos;
      if (!left && Math.abs(this.v) < 1) { this.v = 0; return false; }
      if (h.now() >= this.next) {
        const d = Math.sign(left) || Math.sign(this.v), brake = this.acc ? (this.v * this.v) / (2 * this.acc) : 0, top = this.acc ? Math.min(this.max, Math.sqrt(2 * this.acc * Math.max(1, Math.abs(left)))) : this.max;
        const step = this.acc ? Math.max(Math.sqrt(2 * this.acc) * 0.6, 1) : this.max, cur = Math.abs(this.v);
        this.v = d * Math.min(top, brake >= Math.abs(left) ? Math.max(step, cur - this.acc / Math.max(1, cur)) : cur ? cur + this.acc / Math.max(step, cur) : step);
        this.next = Math.max(this.next, h.now() - 1) + 1000 / Math.max(1e-3, Math.abs(this.v));
        if (left) this.pulse(d); else this.v = 0;
      }
      return this.goal !== this.pos;
    }
    async runToPosition() { while (this.run()) await h.wait(Math.max(this.next, h.now() + 0.05)); } async runToNewPosition(p: number) { this.moveTo(p); await this.runToPosition(); } runSpeedToPosition() { return this.goal !== this.pos && this.runSpeed(); }
  }
  class Keypad {
    private r: number[]; private c: number[]; private keys: number[]; private last = 0; private state = 0;
    constructor(keys: unknown, rows: number[], cols: number[], private nr: number, private nc: number) { this.keys = toBytes(keys); this.r = rows.map((x) => h.pin(x, 'Keypad')); this.c = cols.map((x) => h.pin(x, 'Keypad')); for (const x of this.r) h.mode(x, 'pullup'); for (const x of this.c) h.mode(x, 'pullup'); }
    private scan() { let hit = 0; for (let j = 0; j < this.nc; j++) { h.mode(this.c[j], 'output'); h.set(this.c[j], 0); for (let i = 0; i < this.nr; i++) if (!h.read(this.r[i])) hit = this.keys[i * this.nc + j]; h.mode(this.c[j], 'pullup'); } return hit; }
    getKey() { const k = this.scan(), fresh = k && k !== this.last ? k : 0; this.state = k ? (fresh ? 1 : 2) : 0; this.last = k; return fresh; }
    async waitForKey() { for (;;) { const k = this.getKey(); if (k) return k; await h.turn(); } }
    getState() { return this.state; } isPressed(k: number) { return this.scan() === Number(k); } setDebounceTime() {} setHoldTime() {} addEventListener() {}
  }
  class sensors_event_t { acceleration = { x: 0, y: 0, z: 0 }; gyro = { x: 0, y: 0, z: 0 }; temperature = 0; }
  class Adafruit_MPU6050 {
    u: DeviceUse | null = null;
    async begin(addr = 0x68) { this.u = h.use('imu', i2c(), Number(addr)); return (await answer(h, this.u, 'found')) !== null; }
    async getEvent(a: sensors_event_t, g: sensors_event_t, t: sensors_event_t) { const r = this.u && ((await answer(h, this.u, 'reading')) as Imu | null); if (!r) return false; const G = 9.80665, D = Math.PI / 180; a.acceleration = { x: r.ax * G, y: r.ay * G, z: r.az * G }; g.gyro = { x: r.gx * D, y: r.gy * D, z: r.gz * D }; t.temperature = r.t; return true; }
    setAccelerometerRange() {} setGyroRange() {} setFilterBandwidth() {} getAccelerometerRange() { return 0; } getGyroRange() { return 0; } getFilterBandwidth() { return 0; } setSampleRateDivisor() {}
  }
  class MPU6050 {
    u: DeviceUse; constructor(addr = 0x68) { this.u = h.use('imu', i2c(), Number(addr)); }
    async initialize() { await answer(h, this.u, 'found'); } async testConnection() { return (await answer(h, this.u, 'found')) !== null; }
    private async all() { const r = (await answer(h, this.u, 'reading')) as Imu | null; return r ? [r.ax * 16384, r.ay * 16384, r.az * 16384, r.gx * 131, r.gy * 131, r.gz * 131].map((v) => Math.max(-32768, Math.min(32767, Math.round(v)))) : [0, 0, 0, 0, 0, 0]; }
    async getMotion6(...r: unknown[]) { (await this.all()).forEach((v, i) => ref(r[i], v)); } async getAcceleration(...r: unknown[]) { (await this.all()).slice(0, 3).forEach((v, i) => ref(r[i], v)); } async getRotation(...r: unknown[]) { (await this.all()).slice(3).forEach((v, i) => ref(r[i], v)); }
    setFullScaleAccelRange() {} setFullScaleGyroRange() {} CalibrateAccel() {} CalibrateGyro() {} setXAccelOffset() {} setYAccelOffset() {} setZAccelOffset() {} setXGyroOffset() {} setYGyroOffset() {} setZGyroOffset() {} setSleepEnabled() {}
  }
  class VL53L0X {
    u: DeviceUse = h.use('tof', i2c(), 0x29); private late = false;
    async init() { return (await answer(h, this.u, 'found')) !== null; } setTimeout() {} startContinuous() {} stopContinuous() {} setMeasurementTimingBudget() { return true; } timeoutOccurred() { return this.late; }
    async readRangeSingleMillimeters() { await h.wait(h.now() + 30); const r = (await answer(h, this.u, 'reading')) as { mm: number } | null; this.late = !r; return r ? Math.round(r.mm) : 65535; } async readRangeContinuousMillimeters() { return this.readRangeSingleMillimeters(); }
  }
  class VL53L0X_RangingMeasurementData_t { RangeStatus = 0; RangeMilliMeter = 0; }
  class Adafruit_VL53L0X { private v = new VL53L0X(); async begin() { return this.v.init(); } async rangingTest(m: VL53L0X_RangingMeasurementData_t) { const mm = await this.v.readRangeSingleMillimeters(); m.RangeMilliMeter = mm; m.RangeStatus = mm > 2200 ? 4 : 0; } async readRange() { return this.v.readRangeSingleMillimeters(); } }
  class decode_results { value = 0; command = 0; address = 0; bits = 32; repeat = false; decode_type = 3; }
  class IRrecv {
    u: DeviceUse | null = null; private last = -1; decodedIRData = { command: 0, address: 0, decodedRawData: 0, protocol: 8, flags: 0 };
    constructor(private pin?: number) {}
    begin(pin?: number) { this.u = h.use('ir', { data: h.pin(pin ?? this.pin ?? 2, 'IrReceiver.begin') }); h.mode(this.u.pins.data, 'input'); } enableIRIn() { this.begin(); } start() { this.begin(); }
    decode(r?: decode_results) { if (!this.u) return false; const k = Number(h.inbox(this.u.id).key ?? -1), hit = k >= 0 && k !== this.last; this.last = k; if (!hit) return false; const cmd = irCommand(k); this.decodedIRData = { command: cmd, address: 0, decodedRawData: irValue(cmd), protocol: 8, flags: 0 }; if (r && typeof r === 'object') { r.value = irValue(cmd); r.command = cmd; } return true; }
    resume() {} printIRResultShort() {} stop() {}
  }
  class NewPing {
    private t: number; private e: number; constructor(trig: number, echo: number, private max = 500) { this.t = h.pin(trig, 'NewPing'); this.e = h.pin(echo, 'NewPing'); }
    async ping_cm() { h.mode(this.t, 'output'); const mm = h.ping(this.t, this.e); await h.wait(h.now() + (mm === null ? (Number(this.max) * 20) / 343 : (mm * 2) / 343) + 0.5); return mm === null || mm / 10 > Number(this.max) ? 0 : Math.round(mm / 10); }
    async ping() { return (await this.ping_cm()) * 57; } async ping_median() { return this.ping(); } convert_cm(us: number) { return Math.round(Number(us) / 57); }
  }
  // Wire, for sketches that talk to a chip's registers themselves
  let bus: DeviceUse | null = null, to = 0, out: number[] = [], reg = 0, got: number[] = [];
  const line = () => (bus ??= h.use('i2c', i2c()));
  const Wire = {
    begin(sda?: number, scl?: number) { if (sda !== undefined && scl !== undefined) h.profile.i2c = [Number(sda), Number(scl)]; line(); }, setClock() {}, setSDA(p: number) { h.profile.i2c = [Number(p), h.profile.i2c[1]]; }, setSCL(p: number) { h.profile.i2c = [h.profile.i2c[0], Number(p)]; },
    beginTransmission(a: number) { to = Number(a); out = []; }, write(v: unknown) { out.push(...(typeof v === 'number' ? [v & 255] : toBytes(v))); return 1; },
    async endTransmission() { const f = ((await answer(h, line(), 'found', 30)) as number[] | null) ?? []; if (out.length) reg = out[0]; return f.includes(to) ? 0 : 2; },
    async requestFrom(a: number, n: number) {
      const f = ((await answer(h, line(), 'found', 30)) as number[] | null) ?? []; got = [];
      if (!f.includes(Number(a))) return 0;
      const m = h.inbox(line().id).imu as Imu | undefined, w = (v: number) => { const q = Math.max(-32768, Math.min(32767, Math.round(v))) & 0xffff; return [q >> 8, q & 255]; };
      const regs: number[] = Array(256).fill(0); regs[0x75] = 0x68;
      if (m) [m.ax * 16384, m.ay * 16384, m.az * 16384, (m.t - 36.53) * 340, m.gx * 131, m.gy * 131, m.gz * 131].forEach((v, i) => { [regs[0x3b + i * 2], regs[0x3c + i * 2]] = w(v); });
      got = regs.slice(reg, reg + Number(n)); return got.length;
    },
    available() { return got.length; }, read() { return got.length ? got.shift()! : -1; },
  };
  const store = Array(1024).fill(255);
  const EEPROM = { begin() { return true; }, read: (a: number) => store[Number(a)] ?? 255, write(a: number, v: number) { store[Number(a)] = Number(v) & 255; }, update(a: number, v: number) { store[Number(a)] = Number(v) & 255; }, put(a: number, v: unknown) { toBytes(v, 'i32').forEach((b, i) => { store[Number(a) + i] = b; }); }, get(a: number, v: unknown) { fromBytes(v, store.slice(Number(a))); return v; }, length: () => 1024, commit: () => true };
  // ESP-NOW and Wi-Fi
  let now: DeviceUse | null = null, onSent: ((...a: unknown[]) => unknown) | null = null, onGot: ((...a: unknown[]) => unknown) | null = null, joined = false;
  const mac = (a: unknown) => toBytes(a).slice(0, 6).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(':'), unmac = (s: string) => s.split(':').map((x) => parseInt(x, 16)), peers = new Set<string>();
  const needRadio = (what: string) => { if (!h.profile.radio) throw new Error(`${what} needs an ESP32 or a Pico W, and this is ${h.profile.name}.`); };
  const espnow = {
    esp_now_init() { needRadio('ESP-NOW'); now ??= h.use('espnow', {}); return 0; }, esp_now_deinit: () => 0,
    esp_now_register_send_cb(f: never) { onSent = f; return 0; }, esp_now_register_recv_cb(f: never) { onGot = f; return 0; },
    esp_now_add_peer(p: { peer_addr?: unknown }) { const v = (p instanceof Ref ? p.get() : p) as { peer_addr?: unknown }; peers.add(mac(v?.peer_addr)); return 0; }, esp_now_is_peer_exist: (a: unknown) => peers.has(mac(a)), esp_now_del_peer(a: unknown) { peers.delete(mac(a)); return 0; }, esp_now_set_pmk: () => 0, esp_now_set_self_role: () => 0,
    async esp_now_send(a: unknown, data: unknown, n: number) {
      if (!now) return 12389;
      const dest = a === null || a === 0 ? 'FF:FF:FF:FF:FF:FF' : mac(a);
      if (!peers.has(dest)) { h.warn(`esp_now_send() to ${dest}, which was not added with esp_now_add_peer(), so nothing was sent.`); return 12393; }
      (now.sent ??= []).push({ to: dest, bytes: toBytes(data).slice(0, Math.min(250, Number(n))) });
      await h.wait(h.now() + 1);
      const heard = dest === 'FF:FF:FF:FF:FF:FF' || ((h.inbox(now.id).peers as string[]) ?? []).includes(dest);
      if (onSent) h.callback(onSent, unmac(dest), heard ? 0 : 1);
      return 0;
    },
  };
  /** Hands over what came by ESP-NOW since the last slice. */
  const deliver = () => { if (!now) return; const box = h.inbox(now.id), ps = (box.packets as { from: string; bytes: number[] }[]) ?? []; box.packets = []; if (onGot) for (const p of ps) h.callback(onGot, unmac(p.from), p.bytes, p.bytes.length); };
  const WiFi = {
    mode() { needRadio('Wi-Fi'); now ??= h.use('espnow', {}); return true; }, disconnect() { return true; }, begin() { needRadio('Wi-Fi'); joined = true; h.warn('Wi-Fi joins in the simulation, but there is no internet or web page behind it here. Use ESP-NOW or Bluetooth between boards.'); return 3; }, status: () => (joined ? 3 : 6), localIP: () => '192.168.4.2', softAP: () => true, softAPIP: () => '192.168.4.1', macAddress: () => String(now ? h.inbox(now.id).mac ?? '24:6F:28:00:00:01' : '24:6F:28:00:00:01'), channel: () => 1, RSSI: () => -55, setSleep: () => true, isConnected: () => joined,
  };
  return {
    LiquidCrystal, LiquidCrystal_I2C, Adafruit_NeoPixel, Adafruit_SSD1306, DHT, RF24, SoftwareSerial, HardwareSerial, BluetoothSerial, Stepper, AccelStepper, Keypad, sensors_event_t, Adafruit_MPU6050, MPU6050, VL53L0X, Adafruit_VL53L0X, VL53L0X_RangingMeasurementData_t, IRrecv, decode_results, NewPing,
    esp_now_peer_info_t: class { peer_addr = [0, 0, 0, 0, 0, 0]; channel = 0; encrypt = false; ifidx = 0; }, Wire, EEPROM, WiFi, SPI: { begin() {}, end() {}, setSCK() {}, setTX() {}, setRX() {}, beginTransaction() {}, endTransaction() {}, transfer: () => 0 }, IrReceiver: new IRrecv(), Serial1: new HardwareSerial(1), Serial2: new HardwareSerial(2), ...espnow, __deliver: deliver,
    makeKeymap: (k: unknown) => k, NO_KEY: 0, PRESSED: 1, HOLD: 2, RELEASED: 3, IDLE: 0, DHT11: 11, DHT22: 22, DHT21: 21, AM2302: 22,
    NEO_GRB: 0x52, NEO_RGB: 0x06, NEO_GRBW: 0xd2, NEO_KHZ800: 0, NEO_KHZ400: 256, SSD1306_SWITCHCAPVCC: 2, SSD1306_EXTERNALVCC: 1, SSD1306_WHITE: 1, SSD1306_BLACK: 0, SSD1306_INVERSE: 2, WHITE: 1, BLACK: 0, INVERSE: 2,
    RF24_PA_MIN: 0, RF24_PA_LOW: 1, RF24_PA_HIGH: 2, RF24_PA_MAX: 3, RF24_1MBPS: 0, RF24_2MBPS: 1, RF24_250KBPS: 2, RF24_CRC_8: 1, RF24_CRC_16: 2, RF24_CRC_DISABLED: 0,
    MPU6050_RANGE_2_G: 0, MPU6050_RANGE_4_G: 1, MPU6050_RANGE_8_G: 2, MPU6050_RANGE_16_G: 3, MPU6050_RANGE_250_DEG: 0, MPU6050_RANGE_500_DEG: 1, MPU6050_RANGE_1000_DEG: 2, MPU6050_RANGE_2000_DEG: 3, MPU6050_BAND_260_HZ: 0, MPU6050_BAND_184_HZ: 1, MPU6050_BAND_94_HZ: 2, MPU6050_BAND_44_HZ: 3, MPU6050_BAND_21_HZ: 4, MPU6050_BAND_10_HZ: 5, MPU6050_BAND_5_HZ: 6,
    MPU6050_GYRO_FS_250: 0, MPU6050_GYRO_FS_500: 1, MPU6050_ACCEL_FS_2: 0, MPU6050_ACCEL_FS_4: 1,
    ESP_OK: 0, ESP_NOW_SEND_SUCCESS: 0, ESP_NOW_SEND_FAIL: 1, WIFI_STA: 1, WIFI_AP: 2, WIFI_AP_STA: 3, WIFI_IF_STA: 0, WL_CONNECTED: 3, WL_IDLE_STATUS: 0, WL_DISCONNECTED: 6, WL_NO_SHIELD: 255, SERIAL_8N1: 0x800001c, ENABLE_LED_FEEDBACK: 1, DISABLE_LED_FEEDBACK: 0, NEC: 8,
    esp_now_recv_cb_t: (f: unknown) => f, esp_now_send_cb_t: (f: unknown) => f, sizeOfValue,
  };
}
