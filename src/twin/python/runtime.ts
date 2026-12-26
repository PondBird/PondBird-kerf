/**
 * MicroPython on a Pico or an ESP32, and Python on a Raspberry Pi, in simulated
 * time. The program becomes JavaScript once; time moves when it sleeps, loops
 * or calls, and the board gives way at the end of each slice.
 */
import type { BoardRuntime, DeviceUse, LoadResult, SliceInput, SliceOutput } from '../protocol';
import { profileOf, type BoardProfile } from '../profiles';
import { PinBank } from '../pin-bank';
import { compilePython } from './compile';
import { modulesFor } from './modules';
import { parsePython, PySyntaxError, type Stmt } from './parse';
import { Bound, BYTES, Bytes, bytesOf, binop, buffer, DICT, delIndex, Dict, dunder, EXCEPTIONS, eq, err, F, fl, formatSpec, frepr, has, index, int, isFloat, isNum, iter, type Kw, len, type Lib, LIST, Module, Native, NType, num, order, PyClass, PyErr, PyFn, PyObj, PySet, Range, repr, SET, setIndex, Slice, STR, str, strFormat, textOf, toFloat, toInt, truth, tuple, Tuple, typeName } from './values';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<void>;
/** Ends the program: the board was switched off. */
class Halt extends Error {}
class Gen {
  static pyName = 'generator';
  constructor(readonly g: AsyncGenerator<unknown>) {}
  next() { return this.g.next(); }
  [Symbol.asyncIterator]() { return this.g; }
}
/** What stands between the program and the world, for the modules. */
export interface PyHost {
  profile: BoardProfile; bank: PinBank;
  now(): number;
  sleep(ms: number): Promise<void>;
  turn(): Promise<void>;
  pin(p: unknown): number;
  use(lib: string, pins: Record<string, number>, addr?: number): DeviceUse;
  inbox(id: number): Record<string, unknown>;
  call(f: unknown, args: unknown[], kw?: Kw): Promise<unknown>;
  every(ms: number, f: () => unknown, once?: boolean): () => void;
  onPin(pin: number, f: ((level: 0 | 1) => unknown) | null, id?: unknown): void;
  warn(text: string): void;
  print(text: string): void;
  serial: { text: string };
  rand(): number;
}
interface Task { at: number; every: number; f: () => unknown; off?: boolean }

export class PythonRuntime implements BoardRuntime {
  private readonly profile: BoardProfile;
  private t = 0; private end = 0; private cost: number;
  private readonly bank: PinBank;
  private out = ''; private warned = new Set<string>(); private fresh: string[] = [];
  private devices: DeviceUse[] = []; private boxes = new Map<number, Record<string, unknown>>();
  private error: SliceOutput['error']; private stopped = false; private started = false;
  private wake: (() => void) | null = null; private parked: (() => void) | null = null;
  private tasks: Task[] = []; private watch = new Map<number, Map<unknown, (l: 0 | 1) => unknown>>(); private last = new Map<number, 0 | 1>();
  private nested = 0; private js = ''; private seed = 7;
  private readonly typed = { text: '' };
  private mods: Record<string, () => Record<string, unknown>> = {}; private made = new Map<string, Module>();
  private readonly api: ReturnType<PythonRuntime['makeApi']>;

  constructor(private readonly code: string, board: string) {
    this.profile = { ...profileOf(board) };
    this.cost = board === 'pi' ? 0.0015 : board === 'esp32' ? 0.003 : 0.004;
    this.bank = new PinBank(this.profile, () => this.t);
    this.api = this.makeApi();
    this.mods = modulesFor(this.host);
  }

  load(): LoadResult {
    let tree: Stmt[];
    try { tree = parsePython(this.code); } catch (e) { return { ok: false, warnings: [], errors: [{ line: e instanceof PySyntaxError ? e.line : 1, message: e instanceof Error ? e.message : String(e) }] }; }
    if (!tree.length) return { ok: false, warnings: [], errors: [{ line: 1, message: 'There is no code here.' }] };
    const c = compilePython(tree, new Set(Object.keys(this.builtins)));
    const errors = c.modules.filter((m) => !m.guarded && !(m.name in this.mods)).map((m) => ({ line: m.line, message: this.noModule(m.name) }));
    if (errors.length) return { ok: false, errors, warnings: [] };
    this.js = c.js;
    try { new AsyncFunction('$', c.js); } catch (e) { return { ok: false, warnings: [], errors: [{ line: 1, message: `This program could not be prepared: ${e instanceof Error ? e.message : String(e)}` }] }; }
    const seen = new Set<string>();
    return { ok: true, errors: [], warnings: c.unknown.filter((u) => !seen.has(u.name) && seen.add(u.name)).map((u) => ({ line: u.line, message: `${u.name} is not defined anywhere.` })) };
  }
  private noModule(name: string) { return `There is no module named ${name} here. ${this.profile.name[0].toUpperCase()}${this.profile.name.slice(1)} has ${Object.keys(this.mods).filter((m) => !m.startsWith('u') || m === 'uos').join(', ')}.`; }

  // ---------------------------------------------------------------- time
  async slice(input: SliceInput): Promise<SliceOutput> {
    this.typed.text += input.serial ?? '';
    for (const [id, d] of Object.entries(input.data ?? {})) { const box = this.host.inbox(Number(id)); for (const [k, v] of Object.entries(d as Record<string, unknown>)) box[k] = k === 'text' ? String(box.text ?? '') + String(v) : k === 'packets' ? [...((box.packets as unknown[]) ?? []), ...(v as unknown[])].slice(-32) : v; }
    this.bank.begin(input);
    for (const d of this.devices) d.sent = undefined;
    this.end = Math.max(input.until, this.t); this.fresh = [];
    if (!this.stopped && this.js) {
      const parked = new Promise<void>((r) => { this.parked = r; });
      if (!this.started) { this.started = true; void this.main().finally(() => this.parked?.()); await parked; }
      else { await this.pinNews(); const w = this.wake; this.wake = null; if (w && !this.stopped) { w(); await parked; } }
    }
    this.t = Math.max(this.t, this.end);
    for (const p of this.watch.keys()) this.last.set(p, this.bank.read(p));
    const out: SliceOutput = { now: this.t, pins: this.bank.report(), serial: this.out, warnings: this.fresh, ...(this.error ? { error: this.error } : {}), ...(this.stopped ? { stopped: true } : {}), ...(this.bank.edges.length ? { edges: this.bank.edges } : {}), ...(this.devices.length ? { devices: this.devices.map((d) => ({ ...d })) } : {}) };
    this.out = '';
    return out;
  }
  private park(): Promise<void> { return new Promise((r) => { this.wake = r; const p = this.parked; this.parked = null; p?.(); }); }
  private async main() {
    try {
      await new AsyncFunction('$', this.js)(this.api);
      // the program has ended, but timers and handlers it left behind go on
      while (this.tasks.some((k) => !k.off) || this.watch.size) await this.sleep(1000);
      this.stopped = true;
    } catch (e) { this.fail(e); }
  }
  private fail(e: unknown) {
    if (e instanceof Halt) return;
    const x = this.asPy(e), line = this.api.ln;
    if (x.obj.cls.name === 'SystemExit') { this.stopped = true; return; }
    this.error = { message: x.text, line }; this.stopped = true;
    this.out += `Traceback (most recent call last):\r\n  File "main.py", line ${line}\r\n${x.text}\r\n`;
  }
  private asPy(e: unknown): PyErr {
    if (e instanceof PyErr) return e; if (e instanceof Halt) throw e;
    if (e instanceof RangeError) return err('RuntimeError', 'maximum recursion depth exceeded');
    return err('RuntimeError', e instanceof Error ? e.message : String(e));
  }
  private async sleep(ms: number) {
    const to = this.t + Math.max(0, ms);
    if (this.nested) { this.t = to; return; }
    for (;;) {
      const next = Math.min(to, ...this.tasks.filter((k) => !k.off).map((k) => k.at));
      while (next > this.end) { this.t = Math.max(this.t, this.end); await this.park(); }
      this.t = Math.max(this.t, next);
      await this.runTasks();
      if (this.t >= to) return;
    }
  }
  private async runTasks() {
    if (this.nested) return;
    for (const k of [...this.tasks]) if (!k.off && k.at <= this.t) { if (k.every > 0) k.at = Math.max(k.at + k.every, this.t); else k.off = true; await this.inside(k.f); }
    this.tasks = this.tasks.filter((k) => !k.off);
  }
  private async inside(f: () => unknown) { const ln = this.api.ln; this.nested++; try { await f(); this.api.ln = ln; } catch (e) { this.fail(e); } finally { this.nested--; } }
  private async pinNews() {
    if (this.nested) return;
    for (const [p, fs] of this.watch) { const l = this.bank.read(p), was = this.last.get(p) ?? l; this.last.set(p, l); if (l !== was) for (const f of [...fs.values()]) await this.inside(() => f(l)); }
  }

  // ---------------------------------------------------------------- what the modules use
  private readonly host: PyHost = ((rt: PythonRuntime) => ({
    get profile() { return rt.profile; }, get bank() { return rt.bank; }, serial: rt.typed, now: () => rt.t, sleep: (ms: number) => rt.sleep(ms), turn: () => rt.sleep(Math.max(0.001, rt.end - rt.t + 1e-6)),
    pin(p: unknown) {
      const names = rt.profile.pins; let n = typeof p === 'string' ? NaN : num(p, 'a pin number');
      if (typeof p === 'string') { if (/^led$/i.test(p)) n = rt.profile.led; else { const m = /^(?:GPIO|GP|BCM)?(\d+)$/i.exec(p); n = m ? Number(m[1]) : NaN; } }
      if (!(n in names)) throw err('ValueError', `invalid pin ${str(p)}: ${rt.profile.name} has ${Object.values(names).join(', ')}`);
      return n;
    },
    use(lib: string, pins: Record<string, number>, addr?: number) { const u: DeviceUse = { id: rt.devices.length + 1, lib, pins, ...(addr !== undefined ? { addr } : {}) }; rt.devices.push(u); return u; },
    inbox(id: number) { let b = rt.boxes.get(id); if (!b) rt.boxes.set(id, (b = {})); return b; },
    call: (f: unknown, args: unknown[], kw?: Kw) => rt.api.call(f, args, kw) as Promise<unknown>,
    every(ms: number, f: () => unknown, once = false) { const k: Task = { at: rt.t + ms, every: once ? 0 : Math.max(0.05, ms), f }; rt.tasks.push(k); return () => { k.off = true; }; },
    onPin(pin: number, f: ((l: 0 | 1) => unknown) | null, id: unknown = 'irq') { const m = rt.watch.get(pin) ?? new Map(); if (f) { m.set(id, f); rt.watch.set(pin, m); if (!rt.last.has(pin)) rt.last.set(pin, rt.bank.read(pin)); } else { m.delete(id); if (!m.size) rt.watch.delete(pin); } },
    warn(text: string) { if (!rt.warned.has(text)) { rt.warned.add(text); rt.fresh.push(text); } }, print(text: string) { rt.out += text; },
    rand() { let x = rt.seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; rt.seed = x >>> 0; return rt.seed / 4294967296; },
  }))(this);

  // ---------------------------------------------------------------- the language
  private makeApi() {
    const rt = this;
    const bind = (f: PyFn, args: unknown[], kw?: Kw): unknown[] => {
      if (!kw && args.length === f.params.length && !f.star && !f.kwonly.length && !f.dstar) return args;
      const v = args.slice(0, f.params.length), all = [...f.params, ...f.kwonly], extra = args.slice(f.params.length), more = new Dict();
      if (extra.length && !f.star) throw err('TypeError', `${f.name}() takes ${f.params.length} positional arguments but ${args.length} were given`);
      while (v.length < all.length) v.push(undefined);
      for (const [k, x] of Object.entries(kw ?? {})) { const i = all.indexOf(k); if (i < 0) { if (!f.dstar) throw err('TypeError', `${f.name}() got an unexpected keyword argument '${k}'`); more.set(k, x); } else { if (v[i] !== undefined) throw err('TypeError', `${f.name}() got multiple values for argument '${k}'`); v[i] = x; } }
      all.forEach((n, i) => { if (v[i] === undefined) { if (!f.defs.has(n)) throw err('TypeError', `${f.name}() is missing the argument '${n}'`); v[i] = f.defs.get(n); } });
      if (f.star) v.push(tuple(extra)); if (f.dstar) v.push(more);
      return v;
    };
    const native = (f: Native, args: unknown[], kw?: Kw) => {
      if (!kw || !Object.keys(kw).length) return f.f(...args);
      if (f.rawKw) return f.f(args, kw);
      const v = [...args];
      for (const [k, x] of Object.entries(kw)) { const i = f.names.indexOf(k); if (i < 0) throw err('TypeError', `${f.name}() got an unexpected keyword argument '${k}'${f.names.length ? `. It takes ${f.names.join(', ')}` : ''}`); v[i] = x; }
      return f.f(...v);
    };
    const methods = (o: unknown) => (typeof o === 'string' ? STR : o instanceof Tuple ? { index: LIST.index, count: LIST.count } : Array.isArray(o) ? LIST : o instanceof Dict ? DICT : o instanceof PySet ? SET : o instanceof Bytes ? BYTES : null) as Record<string, (o: unknown, ...a: unknown[]) => unknown> | null;
    const sortList = async (l: unknown[], kw: Kw) => { const keys = kw.key ? await Promise.resolve().then(async () => { const out: unknown[] = []; for (const x of l) out.push(await call(kw.key, [x])); return out; }) : l, idx = l.map((_, i) => i).sort((a, b) => (truth(kw.reverse ?? false) ? order(keys[b], keys[a]) || a - b : order(keys[a], keys[b]) || a - b)); return idx.map((i) => l[i]); };
    const attrOf = (o: unknown, id: string): unknown => {
      if (o instanceof PyObj) {
        if (o.dict.has(id)) return o.dict.get(id);
        const v = o.cls.find(id);
        if (v instanceof PyFn) return v.kind === 'prop' ? call(v, [o]) : v.kind === 'static' ? v : new Bound(v.kind === 'class' ? o.cls : o, v);
        if (v !== undefined) return v; if (id === '__class__') return o.cls; if (id === 'errno' && o.cls.isA(EXCEPTIONS.get('OSError')!)) return (o.dict.get('args') as unknown[])[0];
        const ga = o.cls.find('__getattr__'); if (ga instanceof PyFn) return call(ga, [o, id]);
        throw err('AttributeError', `'${o.cls.name}' object has no attribute '${id}'`);
      }
      if (o instanceof PyClass) { const v = o.find(id); if (v instanceof PyFn && v.kind === 'class') return new Bound(o, v); if (v !== undefined) return v; if (id === '__name__') return o.name; throw err('AttributeError', `class ${o.name} has no attribute '${id}'`); }
      if (o instanceof Module || o instanceof NType) { const d = o instanceof Module ? o.d : o.statics; if (Object.prototype.hasOwnProperty.call(d, id)) return d[id]; if (id === '__name__') return o.name; throw err('AttributeError', `${o instanceof Module ? 'module' : 'type'} '${o.name}' has no attribute '${id}'${Object.keys(d).length ? `. It has: ${Object.keys(d).slice(0, 40).join(', ')}` : ''}`); }
      if (o instanceof PyFn) { if (id === '__name__') return o.name; if (o.kind === 'prop' && id === 'setter') return new Native('setter', (f) => { o.setter = f as PyFn; return o; }); }
      if (id === 'format' && typeof o === 'string') return new Native('format', (a, kw) => strFormat(o, a as unknown[], kw as Kw), [], true);
      if (id === 'sort' && Array.isArray(o) && !(o instanceof Tuple)) return new Native('sort', async (a, kw) => { const r = await sortList(o, (kw as Kw) ?? {}); o.splice(0, o.length, ...r); void a; return null; }, [], true);
      const m = methods(o)?.[id];
      if (m) return new Native(id, (...a) => m(o, ...a));
      if (o && typeof o === 'object' && !Array.isArray(o) && !id.startsWith('_') && id !== 'constructor' && !(id in Object.prototype) && id in o) {
        const v = (o as Record<string, unknown>)[id];
        return typeof v === 'function' ? new Native(id, (...a) => (v as (...a: unknown[]) => unknown).apply(o, a), ((o as object).constructor as Lib).pyNames?.[id]) : v;
      }
      const own = o && typeof o === 'object' && !Array.isArray(o) && !(o instanceof F) ? [...new Set([...Object.keys(o), ...Object.getOwnPropertyNames(Object.getPrototypeOf(o) ?? {})])].filter((k) => !/^(_|constructor$|py[A-Z]|getItem|setItem|toPy)/.test(k)) : Object.keys(methods(o) ?? {});
      throw err('AttributeError', `'${typeName(o)}' object has no attribute '${id}'${own.length && own.length < 60 ? `. It has: ${own.join(', ')}` : ''}`);
    };
    const run = (f: PyFn, v: unknown[]): unknown => { const r = f.f(...v); return r && typeof r === 'object' && Symbol.asyncIterator in r ? new Gen(r as AsyncGenerator<unknown>) : r; };
    const call = (f: unknown, args: unknown[], kw?: Kw): unknown => {
      if (f instanceof PyFn) return run(f, bind(f, args, kw));
      if (f instanceof Bound) return run(f.fn, bind(f.fn, [f.self, ...args], kw));
      if (f instanceof Native) { if (api.tick(1)) return api.y().then(() => (f.rawKw ? f.f(args, kw ?? {}) : native(f, args, kw))); return f.rawKw ? f.f(args, kw ?? {}) : native(f, args, kw); }
      if (f instanceof NType) { api.tick(1); return f.make(args, kw ?? {}); }
      if (f instanceof PyClass) {
        const o = new PyObj(f), init = f.find('__init__');
        if (f.isA(EXCEPTIONS.get('BaseException')!)) o.dict.set('args', tuple(args));
        if (init instanceof PyFn) return Promise.resolve(run(init, bind(init, [o, ...args], kw))).then(() => o);
        if ((args.length || kw) && !f.isA(EXCEPTIONS.get('BaseException')!)) throw err('TypeError', `${f.name}() takes no arguments`);
        return o;
      }
      if (f instanceof PyObj) { const m = f.cls.find('__call__'); if (m instanceof PyFn) return run(m, bind(m, [f, ...args], kw)); }
      if (f && typeof f === 'object' && typeof (f as { onCall?: unknown }).onCall === 'function') return (f as { onCall: (...a: unknown[]) => unknown }).onCall(...args);
      throw err('TypeError', `'${typeName(f)}' object isn't callable`);
    };
    const special = (o: unknown, id: string): PyFn | null => { if (!(o instanceof PyObj)) return null; const f = o.cls.find(id); return f instanceof PyFn ? f : null; };
    const strA = (v: unknown, how: 's' | 'r' = 's'): unknown => { const f = (how === 's' ? special(v, '__str__') : null) ?? special(v, '__repr__'); return f ? call(f, [v]) : how === 'r' ? repr(v) : str(v); };
    const api = {
      ln: 1, now: null as PyErr | null,
      tick(n: number): boolean { rt.t += rt.cost * n; return !rt.nested && (rt.t >= rt.end || rt.tasks.some((k) => k.at <= rt.t)); },
      async y() { await rt.sleep(0); if (rt.t >= rt.end) await rt.sleep(1e-6); },
      f: (v: number) => new F(v), b: (s: string) => new Bytes([...s].flatMap((c) => (c.charCodeAt(0) < 256 ? [c.charCodeAt(0)] : [...new TextEncoder().encode(c)]))), n: (v: unknown) => (v === undefined ? null : v), t: tuple, set: (v: Iterable<unknown>) => new PySet(v), dict: (v: Iterable<[unknown, unknown]>) => new Dict(v), slice: (a: unknown, b: unknown, c: unknown) => new Slice(a, b, c), gen: (g: AsyncGenerator<unknown>) => new Gen(g), tr: truth, err,
      pairs: (d: unknown) => { if (!(d instanceof Dict)) throw err('TypeError', `'${typeName(d)}' object isn't a mapping`); return [...d.m.values()]; }, kws: (d: unknown) => Object.fromEntries((d as Dict).keys().map((k) => [String(k), (d as Dict).get(k)])),
      miss(id: string): unknown { const s = stars.get(id); if (s !== undefined) return s; const b = rt.builtins[id]; if (b !== undefined) return b; throw err('NameError', `name '${id}' isn't defined`); },
      attr: attrOf, call,
      callm(o: unknown, id: string, args: unknown[], kw?: Kw): unknown {
        if (o instanceof PyObj && !o.dict.has(id)) { const v = o.cls.find(id); if (v instanceof PyFn && v.kind === 'fn') return run(v, bind(v, [o, ...args], kw)); }
        else if (!kw && Array.isArray(o) && id === 'append') { o.push(args[0]); return null; }
        const f = attrOf(o, id); return f instanceof Promise ? f.then((g) => call(g, args, kw)) : call(f, args, kw);
      },
      setattr(o: unknown, id: string, v: unknown): unknown {
        if (o instanceof PyObj) { const p = o.cls.find(id); if (p instanceof PyFn && p.kind === 'prop') { if (!p.setter) throw err('AttributeError', `can't set attribute '${id}'`); return call(p.setter, [o, v]); } o.dict.set(id, v); return null; }
        if (o instanceof PyClass) { o.dict.set(id, v); return null; } if (o instanceof Module) { o.d[id] = v; return null; }
        if (o && typeof o === 'object' && !Array.isArray(o) && !id.startsWith('_') && !(id in Object.prototype) && id in o && typeof (o as Record<string, unknown>)[id] !== 'function') { try { (o as Record<string, unknown>)[id] = v; } catch (e) { if (e instanceof TypeError) throw err('AttributeError', `can't set attribute '${id}'`); throw e; } return null; }
        throw err('AttributeError', `'${typeName(o)}' object has no attribute '${id}' to set`);
      },
      delattr(o: unknown, id: string) { if (o instanceof PyObj && o.dict.delete(id)) return; throw err('AttributeError', id); },
      idx: (o: unknown, i: unknown): unknown => { const f = special(o, '__getitem__'); return f ? call(f, [o, i]) : index(o, i); }, setidx: (o: unknown, i: unknown, v: unknown): unknown => { const f = special(o, '__setitem__'); return f ? call(f, [o, i, v]) : setIndex(o, i, v); }, del: delIndex,
      bin(op: string, a: unknown, b: unknown): unknown {
        if (typeof a === 'number' && typeof b === 'number' && Number.isInteger(a) && Number.isInteger(b)) { if (op === '+') return a + b; if (op === '-') return a - b; if (op === '*') return a * b; }
        if (a instanceof PyObj || b instanceof PyObj) { const d = dunder(op), f = d && special(a, d); if (f) return call(f, [a, b]); const r = d && special(b, d.replace('__', '__r')); if (r) return call(r, [b, a]); }
        return binop(op, a, b);
      },
      aug(op: string, a: unknown, b: unknown): unknown { if (op === '+' && Array.isArray(a) && !(a instanceof Tuple)) { a.push(...(iter(b) as Iterable<unknown>)); return a; } return api.bin(op, a, b); },
      un(op: string, a: unknown): unknown { const f = special(a, '__neg__'); if (f && op === '-') return call(f, [a]); const n = num(a); if (op === '~') return -int(a) - 1; const v = op === '-' ? -n : n; return isFloat(a) ? fl(v) : v; },
      cmp(op: string, a: unknown, b: unknown): unknown {
        if (typeof a === 'number' && typeof b === 'number') { switch (op) { case '<': return a < b; case '>': return a > b; case '==': return a === b; case '<=': return a <= b; case '>=': return a >= b; case '!=': return a !== b; } }
        switch (op) {
          case 'is': return a === b || (a === null && b === undefined); case 'is not': return a !== b;
          case 'in': { const f = special(b, '__contains__'); return f ? call(f, [b, a]) : has(b, a); } case 'not in': return !has(b, a);
          case '==': case '!=': { const f = special(a, '__eq__'); if (f) return Promise.resolve(call(f, [a, b])).then((r) => (op === '==' ? truth(r) : !truth(r))); return eq(a, b) === (op === '=='); }
        }
        const f = special(a, ({ '<': '__lt__', '>': '__gt__', '<=': '__le__', '>=': '__ge__' } as Record<string, string>)[op]); if (f) return Promise.resolve(call(f, [a, b])).then(truth);
        const d = order(a, b); return op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0;
      },
      async fmt(v: unknown, conv: string, spec: string) { const f = special(v, '__str__') ?? special(v, '__repr__'); if (f && !spec) return str(await strA(v, conv === 'r' ? 'r' : 's')); return formatSpec(conv === 'r' ? repr(v) : conv === 's' ? str(v) : v, spec); },
      it: (v: unknown) => (v instanceof Gen ? v.g : iter(v)),
      async iter(v: unknown): Promise<{ next: () => unknown }> {
        if (v instanceof PyObj) { const f = special(v, '__iter__'); if (f) { const r = await call(f, [v]); if (r !== v) return api.iter(r); } const n = special(v, '__next__'); if (!n) throw err('TypeError', `'${v.cls.name}' object isn't iterable`); return { next: async () => { try { return { done: false, value: await call(n, [v]) }; } catch (e) { if (e instanceof PyErr && e.obj.cls.name === 'StopIteration') return { done: true, value: null }; throw e; } } }; }
        if (v instanceof Gen) return v.g; const i = iter(v); return typeof (i as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function' ? (i as Iterable<unknown>)[Symbol.iterator]() : (i as AsyncIterable<unknown>)[Symbol.asyncIterator]();
      },
      async all(v: unknown): Promise<unknown[]> { if (Array.isArray(v)) return v; const i = await api.iter(v), out: unknown[] = []; for (;;) { const r = (await i.next()) as IteratorResult<unknown>; if (r.done) return out; out.push(r.value); if (out.length > 2e6) throw err('MemoryError', 'this list is too long'); } },
      async spread(items: [number, unknown][]) { const out: unknown[] = []; for (const [star, v] of items) if (star) out.push(...(await api.all(v))); else out.push(v); return out; },
      async unpack(v: unknown, n: number, star: number) { const a = await api.all(v); if (star < 0) { if (a.length !== n) throw err('ValueError', a.length > n ? `too many values to unpack (expected ${n})` : `need more than ${a.length} values to unpack`); return a; } if (a.length < n - 1) throw err('ValueError', `need more than ${a.length} values to unpack`); const tail = n - star - 1; return [...a.slice(0, star), a.slice(star, a.length - tail), ...a.slice(a.length - tail)]; },
      fn: (name: string, params: string[], defs: [string, unknown][], star: string | null, kwonly: string[], dstar: string | null, f: (...a: unknown[]) => unknown) => new PyFn(name, params, new Map(defs), star, kwonly, dstar, f),
      async cls(name: string, bases: unknown[], body: (d: Map<string, unknown>, c: PyClass) => Promise<void>) { const real = bases.filter((b) => !(b instanceof NType && b.name === 'object')); if (!real.every((b) => b instanceof PyClass)) throw err('TypeError', `a class here can only build on a class of your own or an exception, not ${typeName(real.find((b) => !(b instanceof PyClass)))} ${str(real.find((b) => !(b instanceof PyClass)))}`); const d = new Map<string, unknown>(), c = new PyClass(name, real as PyClass[], d); await body(d, c); return c; },
      sup: (c: PyClass, self: unknown) => { const from = (self instanceof PyObj ? self.cls : c).mro, rest = from.slice(from.indexOf(c) + 1); return new Module('super', new Proxy({} as Record<string, unknown>, { getOwnPropertyDescriptor: (_t, k) => ({ configurable: true, enumerable: true, value: k }), get: (_t, k) => { for (const b of rest) if (b.dict.has(String(k))) { const f = b.dict.get(String(k)); return f instanceof PyFn && f.kind === 'fn' ? new Bound(self, f) : f; } if (k === '__init__') return new Native('__init__', (...a) => { if (self instanceof PyObj && self.dict.has('args')) self.dict.set('args', tuple(a)); return null; }); throw err('AttributeError', `'super' object has no attribute '${String(k)}'`); } })); },
      caught: (e: unknown) => rt.asPy(e), match(x: PyErr, c: unknown): boolean { return (Array.isArray(c) ? c : [c]).some((k) => k instanceof PyClass && x.obj.cls.isA(k)); },
      async raise(v: unknown) { const o = v instanceof PyClass ? await call(v, []) : v; if (!(o instanceof PyObj) || !o.cls.isA(EXCEPTIONS.get('BaseException')!)) throw err('TypeError', 'exceptions must derive from BaseException'); return new PyErr(o); }, again: () => api.now ?? err('RuntimeError', 'no active exception to reraise'),
      async enter(m: unknown) { const f = special(m, '__enter__'); return f ? call(f, [m]) : m; }, async exit(m: unknown) { const f = special(m, '__exit__'); if (f) await call(f, [m, null, null, null]); else if (m && typeof m === 'object' && typeof (m as { close?: unknown }).close === 'function') await (m as { close: () => unknown }).close(); },
      root(name: string) { const top = name.split('.')[0]; return rt.module(name.includes('.') && !(top in rt.mods) ? name : top); }, mod: (name: string) => rt.module(name), star(name: string) { for (const [k, v] of Object.entries(rt.module(name).d)) stars.set(k, v); }, from(name: string, id: string) { const m = rt.module(name); if (!(id in m.d)) { if (`${name}.${id}` in rt.mods) return rt.module(`${name}.${id}`); throw err('ImportError', `can't import name ${id} from ${name}. It has: ${Object.keys(m.d).join(', ')}`); } return m.d[id]; },
      strA, sortList,
    };
    const stars = new Map<string, unknown>();
    return api;
  }
  private module(name: string): Module { let m = this.made.get(name); if (!m) { if (!(name in this.mods)) throw err('ImportError', this.noModule(name)); this.made.set(name, (m = new Module(name, this.mods[name]()))); } return m; }

  private readonly builtins: Record<string, unknown> = ((rt: PythonRuntime) => {
    const N = (name: string, f: (...a: never[]) => unknown, names: string[] = []) => new Native(name, f as never, names), K = (name: string, f: (a: unknown[], kw: Kw) => unknown) => new Native(name, f as never, [], true);
    const all = (v: unknown) => rt.api.all(v);
    const best = (sign: number) => K(sign < 0 ? 'min' : 'max', async (a, kw) => { const l = a.length === 1 ? await all(a[0]) : a; if (!l.length) { if ('default' in kw) return kw.default; throw err('ValueError', 'arg is an empty sequence'); } let b = l[0], kb = kw.key ? await rt.api.call(kw.key, [b]) : b; for (const x of l.slice(1)) { const k = kw.key ? await rt.api.call(kw.key, [x]) : x; if (order(k, kb) * sign > 0) { b = x; kb = k; } } return b; });
    const typeOf: Record<string, NType> = {
      int: new NType('int', ([v = 0, b], kw) => toInt(v, b !== undefined ? int(b) : kw.base !== undefined ? int(kw.base) : 10), (v) => (typeof v === 'number' && Number.isInteger(v)) || typeof v === 'boolean', { from_bytes: N('from_bytes', (b: Bytes, order: string) => (order === 'little' ? [...b.a].reverse() : b.a).reduce((n, x) => n * 256 + x, 0), ['bytes', 'byteorder']) }),
      float: new NType('float', ([v = 0]) => toFloat(v), isFloat), str: new NType('str', ([v = '', enc]) => (v instanceof Bytes && enc !== undefined ? BYTES.decode(v as never) : rt.api.strA(v)), (v) => typeof v === 'string'),
      bool: new NType('bool', ([v = false]) => truth(v), (v) => typeof v === 'boolean'), list: new NType('list', async ([v]) => (v === undefined ? [] : [...(await all(v))]), (v) => Array.isArray(v) && !(v instanceof Tuple)), tuple: new NType('tuple', async ([v]) => (v === undefined ? tuple([]) : tuple(await all(v))), (v) => v instanceof Tuple),
      dict: new NType('dict', async ([v], kw) => { const d = new Dict(v === undefined ? [] : v instanceof Dict ? v.m.values() : (await all(v)).map((x) => { const [a, b] = iter(x) as unknown[]; return [a, b] as [unknown, unknown]; })); for (const [k, x] of Object.entries(kw)) d.set(k, x); return d; }, (v) => v instanceof Dict), set: new NType('set', async ([v]) => new PySet(v === undefined ? [] : await all(v)), (v) => v instanceof PySet),
      bytes: new NType('bytes', async ([v, enc]) => (v === undefined ? new Bytes([]) : typeof v === 'number' ? new Bytes(Array(v).fill(0)) : typeof v === 'string' ? (void enc, bytesOf(v)) : v instanceof Bytes ? new Bytes([...v.a]) : new Bytes(buffer(await all(v)))), (v) => v instanceof Bytes && !v.mutable), bytearray: new NType('bytearray', async ([v]) => (v === undefined ? new Bytes([], true) : typeof v === 'number' ? new Bytes(Array(v).fill(0), true) : new Bytes(v instanceof Bytes ? [...v.a] : buffer(typeof v === 'string' ? v : await all(v)), true)), (v) => v instanceof Bytes && v.mutable), object: new NType('object', () => new PyObj(new PyClass('object', [], new Map())), () => true),
    };
    const isa = (v: unknown, c: unknown): boolean => (Array.isArray(c) ? c.some((k) => isa(v, k)) : c instanceof PyClass ? v instanceof PyObj && v.cls.isA(c) : c instanceof NType ? c.is(v) : false);
    const deco = (kind: PyFn['kind']) => N(kind, (f: PyFn) => { if (!(f instanceof PyFn)) throw err('TypeError', 'this decorator goes before a function'); f.kind = kind; return f; });
    return {
      ...typeOf, ...Object.fromEntries(EXCEPTIONS), __name__: '__main__',
      print: K('print', async (a, kw) => { const t: string[] = []; for (const x of a) t.push(str(await rt.api.strA(x))); const text = t.join(kw.sep === undefined || kw.sep === null ? ' ' : str(kw.sep)) + (kw.end === undefined || kw.end === null ? '\n' : str(kw.end)); rt.t += rt.cost * (2 + text.length / 8); rt.out += text.replace(/\r?\n/g, '\r\n'); return null; }),
      input: N('input', async (p: unknown) => { if (p !== undefined) rt.out += str(p); for (;;) { const k = rt.typed.text.search(/[\r\n]/); if (k >= 0) { const s = rt.typed.text.slice(0, k); rt.typed.text = rt.typed.text.slice(k).replace(/^\r?\n|^\r/, ''); rt.out += `${s}\r\n`; return s; } await rt.host.turn(); } }),
      len: N('len', (v: unknown) => { if (v instanceof PyObj) { const f = v.cls.find('__len__'); if (f) return rt.api.call(new Bound(v, f as PyFn), []); } return len(v); }), range: N('range', (a: unknown, b?: unknown, c?: unknown) => { const s = c === undefined ? 1 : int(c); if (!s) throw err('ValueError', 'zero step'); return b === undefined ? new Range(0, int(a), 1) : new Range(int(a), int(b), s); }),
      abs: N('abs', (v: unknown) => (isFloat(v) ? fl(Math.abs(num(v))) : Math.abs(num(v)))), min: best(-1), max: best(1), sum: N('sum', async (v: unknown, s: unknown = 0) => { let t = s; for (const x of await all(v)) t = await rt.api.bin('+', t, x); return t; }, ['iterable', 'start']),
      round: N('round', (v: unknown, n?: unknown) => { const x = num(v), even = (y: number) => { const f = Math.floor(y), d = y - f; return Math.abs(d - 0.5) < 1e-9 ? (f % 2 ? f + 1 : f) : Math.round(y); }; if (n === undefined || n === null) return even(x); const k = 10 ** int(n); return isFloat(v) ? fl(Number((int(n) >= 0 ? Number(x.toFixed(int(n))) : even(x * k) / k).toPrecision(15))) : even(x * k) / k; }, ['number', 'ndigits']),
      sorted: K('sorted', async (a, kw) => rt.api.sortList([...(await all(a[0]))], kw)), reversed: N('reversed', async (v: unknown) => [...(await all(v))].reverse()), enumerate: N('enumerate', async (v: unknown, s: unknown = 0) => { const n = int(s); if (v instanceof Gen) { const g = v.g; return new Gen((async function* () { let i = n; for await (const x of g) yield tuple([i++, x]); })()); } return (await all(v)).map((x, i) => tuple([i + n, x])); }, ['iterable', 'start']),
      zip: N('zip', async (...v: unknown[]) => { const l = await Promise.all(v.map(all)); return Array.from({ length: Math.min(...l.map((x) => x.length)) }, (_, i) => tuple(l.map((x) => x[i]))); }), map: N('map', async (f: unknown, ...v: unknown[]) => { const l = await Promise.all(v.map(all)), out: unknown[] = []; for (let i = 0; i < Math.min(...l.map((x) => x.length)); i++) out.push(await rt.api.call(f, l.map((x) => x[i]))); return out; }), filter: N('filter', async (f: unknown, v: unknown) => { const out: unknown[] = []; for (const x of await all(v)) if (truth(f === null ? x : await rt.api.call(f, [x]))) out.push(x); return out; }),
      any: N('any', async (v: unknown) => (await all(v)).some(truth)), all: N('all', async (v: unknown) => (await all(v)).every(truth)), chr: N('chr', (n: unknown) => String.fromCodePoint(int(n))), ord: N('ord', (s: unknown) => { const t = s instanceof Bytes ? textOf(s) : str(s); if ([...t].length !== 1) throw err('TypeError', 'ord() expected a character'); return t.codePointAt(0)!; }),
      hex: N('hex', (n: unknown) => (int(n) < 0 ? '-' : '') + `0x${Math.abs(int(n)).toString(16)}`), bin: N('bin', (n: unknown) => (int(n) < 0 ? '-' : '') + `0b${Math.abs(int(n)).toString(2)}`), oct: N('oct', (n: unknown) => `0o${int(n).toString(8)}`), divmod: N('divmod', (a: unknown, b: unknown) => tuple([binop('//', a, b), binop('%', a, b)])), pow: N('pow', (a: unknown, b: unknown, m?: unknown) => (m === undefined ? binop('**', a, b) : Number(BigInt(int(a)) ** BigInt(int(b)) % BigInt(int(m))))),
      isinstance: N('isinstance', isa), issubclass: N('issubclass', (a: PyClass, b: unknown) => (Array.isArray(b) ? b : [b]).some((k) => k instanceof PyClass && a.isA(k))), type: N('type', (v: unknown) => (v instanceof PyObj ? v.cls : typeOf[typeName(v)] ?? new NType(typeName(v), () => null, () => false))), id: N('id', () => 1), hash: N('hash', (v: unknown) => (isNum(v) ? num(v) : [...str(v)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7))), callable: N('callable', (v: unknown) => v instanceof PyFn || v instanceof Native || v instanceof Bound || v instanceof PyClass || v instanceof NType), repr: N('repr', (v: unknown) => rt.api.strA(v, 'r')), format: N('format', (v: unknown, s: unknown = '') => formatSpec(v, str(s))),
      getattr: N('getattr', async (o: unknown, id: string, d?: unknown) => { try { return await rt.api.attr(o, id); } catch (e) { if (d !== undefined && e instanceof PyErr && e.obj.cls.name === 'AttributeError') return d; throw e; } }), hasattr: N('hasattr', async (o: unknown, id: string) => { try { await rt.api.attr(o, id); return true; } catch { return false; } }), setattr: N('setattr', (o: unknown, id: string, v: unknown) => rt.api.setattr(o, id, v)),
      iter: N('iter', async (v: unknown) => (v instanceof Gen ? v : new Gen((async function* () { const i = await rt.api.iter(v); for (;;) { const r = (await i.next()) as IteratorResult<unknown>; if (r.done) return; yield r.value; } })()))), next: N('next', async (g: unknown, d?: unknown) => { if (g instanceof PyObj) return rt.api.callm(g, '__next__', []); if (!(g instanceof Gen)) throw err('TypeError', `'${typeName(g)}' object isn't an iterator`); const r = await g.g.next(); if (r.done) { if (d !== undefined) return d; throw err('StopIteration'); } return r.value; }),
      property: deco('prop'), staticmethod: deco('static'), classmethod: deco('class'), exit: N('exit', () => { throw err('SystemExit'); }), quit: N('quit', () => { throw err('SystemExit'); }), const: N('const', (v: unknown) => v), open: N('open', () => { throw err('OSError', 'there are no files on this simulated board'); }), eval: N('eval', () => { throw err('RuntimeError', 'eval() is not available here'); }), exec: N('exec', () => { throw err('RuntimeError', 'exec() is not available here'); }),
      NotImplemented: null, frepr: undefined as unknown, ...(void frepr, {}),
    };
  })(this);
}
