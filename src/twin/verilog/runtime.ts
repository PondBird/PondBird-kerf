/** An FPGA in simulated time: the design's clocks tick, its outputs drive the board's pins, and what is on the inputs goes in. */
import { PinBank } from '../pin-bank';
import { profileOf, type BoardProfile } from '../profiles';
import type { BoardRuntime, LoadResult, SliceInput, SliceOutput } from '../protocol';
import { compileVerilog, type Design, padsOf } from './compile';
import { VerilogError } from './parse';

interface Machine { start(): void; settle(): void; runs: ((n: number) => number)[]; set: Record<string, (bit: number, v: 0 | 1) => void>; get: Record<string, () => number | bigint> }
/** Names the board's own files use for its pins. */
const KNOWN: Record<string, number> = { clk: 20, clock: 20, clk12: 20, clk_12: 20, clk_12mhz: 20, clk12mhz: 20, clk_12m: 20, clk_i: 20, i_clk: 20, sys_clk: 20, osc: 20, led_red: 41, led_r: 41, rgb_red: 41, rgb_r: 41, red: 41, rgb2: 41, led_green: 39, led_g: 39, rgb_green: 39, rgb_g: 39, green: 39, rgb0: 39, led_blue: 40, led_b: 40, rgb_blue: 40, rgb_b: 40, blue: 40, rgb1: 40, serial_rxd: 15, serial_txd: 14, spi_cs: 16, spi_cs_n: 16, flash_cs: 16 };
/** The board's crystal. */
export const FPGA_CLOCK = 12e6;
const FAST = 60;

/** Which pin each port is on: `// set_io led 41` lines, (* LOC="41" *), or a name that says it. */
export function readPins(src: string) {
  const pins = new Map<string, number>(), pulls = new Set<string>();
  for (const m of src.matchAll(/^[^\S\n]*(?:\/\/|\/\*|\*|#)?\s*set_io\s+((?:-\S+\s+(?:yes|no)?\s*|--\S+\s+)*)(\w+(?:\[\d+\])?)\s+(\d+)/gm)) { pins.set(m[2], Number(m[3])); if (/pullup\s+yes/.test(m[1])) pulls.add(m[2]); }
  return { pins, pulls };
}

export class VerilogRuntime implements BoardRuntime {
  private readonly profile: BoardProfile; private readonly bank: PinBank;
  private t = 0; private design: Design | null = null; private m: Machine | null = null; private started = false;
  private pads: { pin: number; io: boolean }[] = []; private inputs: { port: string; bit: number; pin: number }[] = []; private ticks: number[] = [];
  private base = 0; private hz = 1; private out = ''; private error: SliceOutput['error']; private stopped = false; private fresh: string[] = []; private said = new Set<string>();
  /** Each pin's last rise and the pulse before it, to know a servo's signal or a note when it is one. */
  private pulse = new Map<number, { up: number; wide: number; every: number }>(); private readonly watch = new Set<number>(); private spill = 0;
  constructor(private readonly code: string, board = 'fpga') { this.profile = { ...profileOf(board) }; this.bank = new PinBank(this.profile, () => this.t); }

  private pinFor(name: string, bit: number, width: number, loc: string | undefined, pins: Map<string, number>): number | null {
    const own = pins.get(width > 1 ? `${name}[${bit}]` : name); if (own !== undefined) return own;
    if (loc && width === 1) { const n = Number(loc.replace(/\D/g, '')); return Number.isInteger(n) && loc ? n : null; }
    const m = /^(?:gpio_?|pin_?|p_?|io_?)(\d+)$/i.exec(name); if (m && width === 1) return Number(m[1]);
    const rgb = /^(rgb|led_rgb|rgb_led|led_?n?)$/i.test(name) && width === 3 ? [39, 40, 41][bit] : undefined;
    return rgb ?? (width === 1 ? KNOWN[name.toLowerCase()] ?? KNOWN[name.toLowerCase().replace(/^[io]_|_[ion]$/g, '')] ?? null : null);
  }
  load(): LoadResult {
    const { pins, pulls } = readPins(this.code);
    try {
      const d = compileVerilog(this.code, (port, loc) => (this.pinFor(port, 0, 1, loc, pins) === 20 ? FPGA_CLOCK : null)), errors: { line: number; message: string }[] = [], taken = new Map<number, string>();
      let pad = 0; const all = padsOf(d);
      this.pads = []; this.inputs = [];
      for (const p of d.ports) for (let b = 0; b < p.sig.w; b++) {
        const n = this.pinFor(p.name, b, p.sig.w, p.loc, pins), what = p.sig.w > 1 ? `${p.name}[${b}]` : p.name;
        if (n === null || !(n in this.profile.pins)) { errors.push({ line: p.line, message: n === null ? `Which pin is ${what} on? Add a line such as // set_io ${what} 28, or call the port gpio_28.` : `${what} is on pin ${n}, which this board does not bring out. It has ${Object.keys(this.profile.pins).join(', ')}.` }); if (p.dir !== 'input') pad++; continue; }
        if (taken.has(n)) errors.push({ line: p.line, message: `${what} and ${taken.get(n)} are both on pin ${n}.` }); taken.set(n, what);
        if (p.dir !== 'output') { if (!d.clocks.some((c) => c.pin === p.name)) this.inputs.push({ port: p.name, bit: b, pin: n }); this.bank.mode(n, pulls.has(what) || d.pulls.includes(p.name) ? 'pullup' : 'input'); }
        if (p.dir !== 'input') { this.pads[pad] = { pin: n, io: p.dir === 'inout' }; pad++; if (p.dir === 'output') this.bank.mode(n, 'output'); }
      }
      void all;
      if (errors.length) return { ok: false, errors: errors.slice(0, 8), warnings: d.warnings };
      if (d.cells.bits > 1.15e6) return { ok: false, errors: [{ line: 1, message: `This needs ${d.cells.bits} bits of memory, and the chip has about 1.1 million.` }], warnings: [] };
      if (d.cells.ffs > 5280) return { ok: false, errors: [{ line: 1, message: `This needs ${d.cells.ffs} flip-flops, and the chip has 5280. Put large stores in a memory (reg [7:0] store [0:255]).` }], warnings: [] };
      this.design = d; this.hz = d.clocks.length ? Math.max(...d.clocks.map((c) => c.hz)) : 1000; this.ticks = d.clocks.map(() => 0);
      this.m = new Function('$h', '$o', '$e', '$t', d.js)((k: number, q: number, c: number) => this.drive(k, q, c), (f: string, a: [number, number | bigint][], end: boolean) => this.display(f, a, end), (msg: string): never => { throw new Error(msg); }, () => Math.round(this.t * 1e6) >>> 0) as Machine;
      return { ok: true, errors: [], warnings: d.warnings };
    } catch (e) {
      if (e instanceof VerilogError) return { ok: false, errors: [{ line: Math.max(1, e.line), message: e.message }], warnings: [] };
      return { ok: false, errors: [{ line: 1, message: `This design could not be prepared: ${e instanceof Error ? e.message : String(e)}` }], warnings: [] };
    }
  }
  /** What the design just put on one of its outputs. True when the world will answer it within this slice. */
  private drive(k: number, q: number, c: number): boolean {
    const { pin, io } = this.pads[k], at = this.base + (c * 1000) / this.hz, l = (q & 1) as 0 | 1; this.t = Math.max(this.t, at);
    if (io) { const on = this.design!.ports.some((p) => p.en) ? !!(q & 2) : true; const was = this.bank.pins.get(pin)!.mode; if (on !== (was === 'output')) this.bank.mode(pin, on ? 'output' : 'pullup'); if (!on) return true; }
    const before = this.bank.pins.get(pin)!.out >= 0.5; this.bank.set(pin, l);
    if (before !== (l === 1)) { const p = this.pulse.get(pin) ?? { up: 0, wide: 0, every: 0 }; if (l) { p.every = this.t - p.up; p.up = this.t; } else p.wide = this.t - p.up; this.pulse.set(pin, p); }
    return !l && this.watch.has(pin);
  }
  private display(f: string, a: [number, number | bigint][], end: boolean) {
    if (this.spill > 4000) return; let i = 0;
    const text = f.replace(/%(0?)(\d*)([dDhHxXbBoOcsStT%])/g, (_m, z: string, w: string, k: string) => { if (k === '%') return '%'; const [bits, v] = a[i++] ?? [1, 0], n = BigInt(v), c = k.toLowerCase(); if (c === 's') { let s = ''; for (let x = n; x; x >>= 8n) s = String.fromCharCode(Number(x & 255n)) + s; return s; } if (c === 'c') return String.fromCharCode(Number(n & 255n)); const s = c === 'd' || c === 't' ? n.toString() : BigInt.asUintN(bits, n).toString(c === 'b' ? 2 : c === 'o' ? 8 : 16).padStart(c === 'b' ? bits : c === 'o' ? Math.ceil(bits / 3) : Math.ceil(bits / 4), '0'); return w ? s.padStart(Number(w), z || ' ') : s; });
    this.out += text + (end ? '\r\n' : ''); this.spill += text.length + 2; if (this.spill > 4000) this.out += '... (more than fits in 10 ms)\r\n';
  }
  /** Puts what is on the input pins into the design. */
  private feed(): boolean { let ch = false; for (const x of this.inputs) { const l = this.bank.read(x.pin), was = this.levels.get(x); if (l !== was) { this.levels.set(x, l); this.m!.set[x.port](x.bit, l); ch = true; } } return ch; }
  private readonly levels = new Map<object, 0 | 1>();

  async slice(input: SliceInput): Promise<SliceOutput> {
    this.bank.begin(input); this.fresh = []; this.spill = 0; const end = Math.max(input.until, this.t), from = this.t, m = this.m, d = this.design;
    if (m && d && !this.stopped) try {
      this.watch.clear(); for (const e of Object.values(input.echo)) this.watch.add(e.trig);
      this.base = this.t; if (!this.started) { this.started = true; this.feed(); m.start(); } if (this.feed()) m.settle();
      for (const x of this.inputs) if (this.bank.pins.get(x.pin)!.mode === 'input' && input.drive[x.pin] === undefined && input.volts[x.pin] === undefined && !input.echo[x.pin] && !input.joined?.some((g) => g.includes(x.pin))) this.warn(`${x.port} on ${this.profile.pins[x.pin]} has nothing driving it, so it reads as 0 here and at random on a real board. Wire it up, or add a pull-up: // set_io -pullup yes ${x.port} ${x.pin}`);
      while (this.t < end - 1e-9 && d.clocks.length) {
        // up to the next moment an input changes by itself
        let to = end; for (const x of this.inputs) { const c = this.bank.nextChange(x.pin); if (c !== null && c > this.t && c < to) to = c; }
        this.advance(m, d, to); if (this.feed()) { this.base = this.t; m.settle(); }
      }
    } catch (e) { const msg = e instanceof Error ? e.message : String(e); this.stopped = true; if (msg) { const l = /line (\d+)/.exec(msg); this.error = { message: msg, ...(l ? { line: Number(l[1]) } : {}) }; } }
    this.t = end;
    const pins = this.bank.report(); let edges = this.bank.edges; const span = Math.max(1e-6, end - from), many = new Map<number, number>(); for (const e of edges) many.set(e[1], (many.get(e[1]) ?? 0) + 1);
    for (const { pin } of this.pads) {
      const r = pins[pin], p = this.pulse.get(pin), n = Math.max(many.get(pin) ?? 0, r.rises * 2); if (n > FAST) { r.pwm = Math.round(r.avg * 255); many.set(pin, -1); }
      if (!p || this.t - p.up > 60) continue; const hz = 1000 / p.every;
      if (p.wide >= 0.3 && p.wide <= 2.7 && p.every >= 3 && p.every <= 30) r.servo = Math.max(0, Math.min(180, ((p.wide * 1000 - 500) / 2000) * 180));
      if (hz >= 30 && hz <= 20000 && p.wide > 0) r.tone = Math.round(hz);
    }
    void span; edges = edges.filter((e) => many.get(e[1]) !== -1);
    const out: SliceOutput = { now: this.t, pins, serial: this.out, warnings: this.fresh, ...(this.error ? { error: this.error } : {}), ...(this.stopped ? { stopped: true } : {}), ...(edges.length ? { edges } : {}) };
    this.out = ''; return out;
  }
  private advance(m: Machine, d: Design, to: number) {
    if (d.clocks.length === 1) {
      const done = this.ticks[0], n = Math.floor((to * this.hz) / 1000 + 1e-6) - done; this.base = (done * 1000) / this.hz;
      const ran = n > 0 ? m.runs[0](n) : 0; this.ticks[0] += ran; this.t = Math.max(this.t, ran < n ? (this.ticks[0] * 1000) / this.hz : to); return;
    }
    // several clocks: each tick in the order they come
    for (;;) { let k = 0, at = Infinity; d.clocks.forEach((c, i) => { const t = ((this.ticks[i] + 1) * 1000) / c.hz; if (t < at) { at = t; k = i; } }); if (at > to) { this.t = to; return; } this.t = Math.max(this.t, at); this.base = at - 1000 / this.hz; const was = this.watch.size ? this.bank.pulsed.size : 0; m.runs[k](1); this.ticks[k]++; if (this.watch.size && this.bank.pulsed.size !== was) return; }
  }
  private warn(t: string) { if (!this.said.has(t)) { this.said.add(t); this.fresh.push(t); } }
}
