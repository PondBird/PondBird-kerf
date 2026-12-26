/**
 * Python's values and what can be done with them. Whole numbers and text are
 * JavaScript's own; a float that happens to be whole is boxed, so 1.0 stays a
 * float; None is null.
 */
export class F { constructor(readonly v: number) {} }
export class Tuple extends Array<unknown> {}
export const tuple = (items: Iterable<unknown>): Tuple => { const t = new Tuple(); for (const x of items) t.push(x); return t; };
export class Bytes { constructor(public a: number[], readonly mutable = false) {} }
export class Range { constructor(readonly a: number, readonly b: number, readonly c: number) {} get n() { return Math.max(0, Math.ceil((this.b - this.a) / this.c)); } *[Symbol.iterator]() { for (let i = 0, n = this.n; i < n; i++) yield this.a + i * this.c; } }
export class Slice { constructor(readonly a: unknown, readonly b: unknown, readonly c: unknown) {} }
const keyOf = (k: unknown): unknown => {
  if (k instanceof F) return k.v;
  if (k === true) return 1; if (k === false) return 0;
  if (k instanceof Tuple) return `(${k.map((x) => `${typeof x}:${String(keyOf(x))}`).join(',')})`;
  if (k instanceof Bytes) return `b${k.a.join(',')}`;
  if (Array.isArray(k) || k instanceof Dict || k instanceof PySet) throw err('TypeError', `unhashable type: '${typeName(k)}'`);
  return typeof k === 'string' ? `'${k}` : k;
};
export class Dict {
  readonly m = new Map<unknown, [unknown, unknown]>();
  constructor(items: Iterable<[unknown, unknown]> = []) { for (const [k, v] of items) this.set(k, v); }
  get(k: unknown) { return this.m.get(keyOf(k))?.[1]; } has(k: unknown) { return this.m.has(keyOf(k)); }
  set(k: unknown, v: unknown) { const q = keyOf(k), was = this.m.get(q); if (was) was[1] = v; else this.m.set(q, [k, v]); }
  delete(k: unknown) { return this.m.delete(keyOf(k)); }
  get size() { return this.m.size; } keys() { return [...this.m.values()].map((e) => e[0]); } values() { return [...this.m.values()].map((e) => e[1]); } items() { return [...this.m.values()].map((e) => tuple(e)); }
}
export class PySet { readonly m = new Map<unknown, unknown>(); constructor(items: Iterable<unknown> = []) { for (const x of items) this.add(x); } add(x: unknown) { this.m.set(keyOf(x), x); } has(x: unknown) { return this.m.has(keyOf(x)); } delete(x: unknown) { return this.m.delete(keyOf(x)); } get size() { return this.m.size; } [Symbol.iterator]() { return this.m.values(); } }

export type Kw = Record<string, unknown>;
export class PyClass {
  readonly mro: PyClass[];
  constructor(readonly name: string, readonly bases: PyClass[], readonly dict: Map<string, unknown>) { this.mro = [this, ...new Set(bases.flatMap((b) => b.mro))]; }
  find(name: string): unknown { for (const c of this.mro) if (c.dict.has(name)) return c.dict.get(name); return undefined; }
  isA(c: PyClass) { return this.mro.includes(c); }
}
export class PyObj { readonly dict = new Map<string, unknown>(); constructor(readonly cls: PyClass) {} }
export class PyFn { constructor(readonly name: string, readonly params: string[], readonly defs: Map<string, unknown>, readonly star: string | null, readonly kwonly: string[], readonly dstar: string | null, readonly f: (...a: unknown[]) => unknown, public kind: 'fn' | 'static' | 'class' | 'prop' = 'fn') {} setter: PyFn | null = null; }
export class Bound { constructor(readonly self: unknown, readonly fn: PyFn) {} }
/** A function Kerf provides; `names` are its parameters, for calls that name them. */
export class Native { constructor(readonly name: string, readonly f: (...a: unknown[]) => unknown, readonly names: string[] = [], readonly rawKw = false) {} }
/** A type Kerf provides. */
export class NType { constructor(readonly name: string, readonly make: (a: unknown[], kw: Kw) => unknown, readonly is: (v: unknown) => boolean, readonly statics: Record<string, unknown> = {}) {} }
export class Module { constructor(readonly name: string, readonly d: Record<string, unknown>) {} }
/** What Kerf's own objects say about themselves: their Python name, and the parameter names of their methods. */
export interface Lib { pyName?: string; pyNames?: Record<string, string[]> }

const EXC = new Map<string, PyClass>();
const exc = (name: string, base?: string) => EXC.set(name, new PyClass(name, base ? [EXC.get(base)!] : [], new Map()));
exc('BaseException'); exc('Exception', 'BaseException'); exc('KeyboardInterrupt', 'BaseException'); exc('SystemExit', 'BaseException');
for (const n of ['ValueError', 'TypeError', 'NameError', 'AttributeError', 'LookupError', 'ArithmeticError', 'OSError', 'RuntimeError', 'AssertionError', 'ImportError', 'StopIteration', 'EOFError', 'MemoryError', 'SyntaxError']) exc(n, 'Exception');
exc('IndexError', 'LookupError'); exc('KeyError', 'LookupError'); exc('ZeroDivisionError', 'ArithmeticError'); exc('OverflowError', 'ArithmeticError'); exc('NotImplementedError', 'RuntimeError'); exc('UnicodeError', 'ValueError'); exc('TimeoutError', 'OSError');
EXC.set('IOError', EXC.get('OSError')!);
export const EXCEPTIONS = EXC;
/** A Python exception on its way up. */
export class PyErr extends Error { constructor(readonly obj: PyObj) { super(obj.cls.name); } line?: number; get args(): unknown[] { return (this.obj.dict.get('args') as unknown[]) ?? []; } get text(): string { const a = this.args, s = a.length === 1 ? (this.obj.cls.name === 'KeyError' ? repr(a[0]) : str(a[0])) : a.length ? repr(tuple(a)) : ''; return `${this.obj.cls.name}${s ? `: ${s}` : ''}`; } }
export function err(name: string, ...args: unknown[]): PyErr { const o = new PyObj(EXC.get(name)!); o.dict.set('args', tuple(args)); return new PyErr(o); }

export const isNum = (v: unknown): v is number | F | boolean => typeof v === 'number' || v instanceof F || typeof v === 'boolean';
export const num = (v: unknown, what = 'a number'): number => { if (typeof v === 'number') return v; if (v instanceof F) return v.v; if (typeof v === 'boolean') return v ? 1 : 0; throw err('TypeError', `expected ${what}, not ${typeName(v)}`); };
export const int = (v: unknown): number => { const n = num(v, 'an int'); if (isFloat(v)) throw err('TypeError', "can't convert float to int"); return n; };
export const isFloat = (v: unknown) => v instanceof F || (typeof v === 'number' && !Number.isInteger(v));
/** A float result. */
export const fl = (v: number): number | F => (Number.isInteger(v) ? new F(v) : v);
export function typeName(v: unknown): string {
  if (v === null || v === undefined) return 'NoneType';
  if (typeof v === 'boolean') return 'bool'; if (isFloat(v)) return 'float'; if (typeof v === 'number') return 'int'; if (typeof v === 'string') return 'str';
  if (v instanceof Tuple) return 'tuple'; if (Array.isArray(v)) return 'list'; if (v instanceof Dict) return 'dict'; if (v instanceof PySet) return 'set'; if (v instanceof Bytes) return v.mutable ? 'bytearray' : 'bytes'; if (v instanceof Range) return 'range';
  if (v instanceof PyObj) return v.cls.name; if (v instanceof PyClass || v instanceof NType) return 'type'; if (v instanceof PyFn || v instanceof Native) return 'function'; if (v instanceof Bound) return 'method'; if (v instanceof Module) return 'module';
  return (Object.getPrototypeOf(v)?.constructor as Lib)?.pyName ?? (v as object).constructor?.name ?? 'object';
}
export function truth(v: unknown): boolean {
  if (typeof v === 'boolean') return v; if (v === null || v === undefined) return false; if (typeof v === 'number') return v !== 0; if (typeof v === 'string') return v.length > 0;
  if (v instanceof F) return v.v !== 0; if (Array.isArray(v)) return v.length > 0; if (v instanceof Dict || v instanceof PySet) return v.size > 0; if (v instanceof Bytes) return v.a.length > 0; if (v instanceof Range) return v.n > 0;
  return true;
}
export function frepr(n: number): string {
  if (Number.isNaN(n)) return 'nan'; if (!Number.isFinite(n)) return n > 0 ? 'inf' : '-inf';
  if (n === 0) return Object.is(n, -0) ? '-0.0' : '0.0';
  const a = Math.abs(n);
  if (a >= 1e16 || a < 1e-4) { const [m, e] = n.toExponential().split('e'); return `${m}e${e[0]}${e.slice(1).padStart(2, '0')}`; }
  const s = String(n); return /[.e]/.test(s) ? s : `${s}.0`;
}
export function repr(v: unknown): string {
  if (typeof v === 'string') { const q = v.includes("'") && !v.includes('"') ? '"' : "'"; return q + v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(new RegExp(q, 'g'), `\\${q}`) + q; }
  return str(v);
}
export function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return 'None'; if (v === true) return 'True'; if (v === false) return 'False';
  if (isFloat(v)) return frepr(num(v)); if (typeof v === 'number') return Math.abs(v) >= 1e21 ? BigInt(v).toString() : String(v);
  if (v instanceof Tuple) return `(${v.map(repr).join(', ')}${v.length === 1 ? ',' : ''})`;
  if (Array.isArray(v)) return `[${v.map(repr).join(', ')}]`;
  if (v instanceof Dict) return `{${[...v.m.values()].map(([k, x]) => `${repr(k)}: ${repr(x)}`).join(', ')}}`;
  if (v instanceof PySet) return v.size ? `{${[...v].map(repr).join(', ')}}` : 'set()';
  if (v instanceof Bytes) { const s = `b'${v.a.map((c) => (c === 10 ? '\\n' : c === 13 ? '\\r' : c === 9 ? '\\t' : c === 92 ? '\\\\' : c === 39 ? "\\'" : c >= 32 && c < 127 ? String.fromCharCode(c) : `\\x${c.toString(16).padStart(2, '0')}`)).join('')}'`; return v.mutable ? `bytearray(${s})` : s; }
  if (v instanceof Range) return `range(${v.a}, ${v.b}${v.c !== 1 ? `, ${v.c}` : ''})`;
  if (v instanceof PyObj) { if (v.cls.isA(EXC.get('BaseException')!)) { const e = new PyErr(v), a = e.args; return a.length === 1 ? str(a[0]) : a.length ? str(tuple(a)) : ''; } return `<${v.cls.name} object>`; }
  if (v instanceof PyClass || v instanceof NType) return `<class '${v.name}'>`; if (v instanceof PyFn || v instanceof Native) return `<function ${v.name}>`; if (v instanceof Bound) return `<bound_method ${v.fn.name}>`; if (v instanceof Module) return `<module '${v.name}'>`;
  if (typeof (v as { toPy?: () => string }).toPy === 'function') return (v as { toPy: () => string }).toPy();
  return `<${typeName(v)} object>`;
}

export function eq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isNum(a) && isNum(b)) return num(a) === num(b);
  if (Array.isArray(a) && Array.isArray(b)) return a instanceof Tuple === b instanceof Tuple && a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (a instanceof Bytes && b instanceof Bytes) return a.a.length === b.a.length && a.a.every((x, i) => x === b.a[i]);
  if (a instanceof Dict && b instanceof Dict) return a.size === b.size && [...a.m.values()].every(([k, v]) => b.has(k) && eq(v, b.get(k)));
  if (a instanceof PySet && b instanceof PySet) return a.size === b.size && [...a].every((x) => b.has(x));
  return false;
}
export function order(a: unknown, b: unknown): number {
  if (isNum(a) && isNum(b)) return num(a) - num(b);
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  if (Array.isArray(a) && Array.isArray(b)) { for (let i = 0; i < Math.min(a.length, b.length); i++) if (!eq(a[i], b[i])) return order(a[i], b[i]); return a.length - b.length; }
  if (a instanceof Bytes && b instanceof Bytes) return order(a.a, b.a);
  throw err('TypeError', `'<' not supported between ${typeName(a)} and ${typeName(b)}`);
}
export function has(box: unknown, x: unknown): boolean {
  if (typeof box === 'string') { if (typeof x !== 'string') throw err('TypeError', `'in <string>' needs a string, not ${typeName(x)}`); return box.includes(x); }
  if (Array.isArray(box)) return box.some((y) => eq(x, y));
  if (box instanceof Dict || box instanceof PySet) return box.has(x);
  if (box instanceof Bytes) return x instanceof Bytes ? textOf(box).includes(textOf(x)) : box.a.includes(num(x));
  if (box instanceof Range) { const n = num(x), k = (n - box.a) / box.c; return Number.isInteger(k) && k >= 0 && k < box.n; }
  for (const y of iter(box) as Iterable<unknown>) if (eq(x, y)) return true;
  return false;
}
export const textOf = (b: Bytes) => b.a.map((c) => String.fromCharCode(c)).join('');
export const bytesOf = (s: string) => new Bytes([...new TextEncoder().encode(s)]);
/** A buffer from anything a driver would take. */
export function buffer(v: unknown): number[] { if (v instanceof Bytes) return v.a; if (typeof v === 'string') return [...new TextEncoder().encode(v)]; if (Array.isArray(v)) return v.map((x) => num(x) & 255); if (isNum(v)) return [num(v) & 255]; throw err('TypeError', `object with buffer protocol needed, not ${typeName(v)}`); }
export function iter(v: unknown): Iterable<unknown> | AsyncIterable<unknown> {
  if (typeof v === 'string' || Array.isArray(v) || v instanceof Range || v instanceof PySet) return v as Iterable<unknown>;
  if (v instanceof Dict) return v.keys(); if (v instanceof Bytes) return v.a;
  if (v && typeof v === 'object' && (Symbol.iterator in v || Symbol.asyncIterator in v)) return v as Iterable<unknown>;
  throw err('TypeError', `'${typeName(v)}' object isn't iterable`);
}
export function len(v: unknown): number {
  if (typeof v === 'string') return [...v].length; if (Array.isArray(v)) return v.length; if (v instanceof Dict || v instanceof PySet) return v.size; if (v instanceof Bytes) return v.a.length; if (v instanceof Range) return v.n;
  if (v && typeof v === 'object' && 'length' in v) return Number((v as { length: number }).length);
  throw err('TypeError', `object of type '${typeName(v)}' has no len()`);
}
const bounds = (s: Slice, n: number): [number, number, number] => {
  const c = s.c === null ? 1 : int(s.c); if (!c) throw err('ValueError', 'slice step cannot be zero');
  const fix = (v: unknown, d: number, lo: number, hi: number) => { if (v === null) return d; let x = int(v); if (x < 0) x += n; return Math.max(lo, Math.min(hi, x)); };
  return c > 0 ? [fix(s.a, 0, 0, n), fix(s.b, n, 0, n), c] : [fix(s.a, n - 1, -1, n - 1), fix(s.b, -1, -1, n - 1), c];
};
function pick<T>(a: ArrayLike<T>, s: Slice): T[] { const [x, y, c] = bounds(s, a.length), out: T[] = []; for (let i = x; c > 0 ? i < y : i > y; i += c) out.push(a[i]); return out; }
const at = (n: number, i: unknown, what: string) => { let k = int(i); if (k < 0) k += n; if (k < 0 || k >= n) throw err('IndexError', `${what} index out of range`); return k; };
export function index(o: unknown, i: unknown): unknown {
  if (i instanceof Slice) { if (typeof o === 'string') return pick([...o], i).join(''); if (o instanceof Tuple) return tuple(pick(o, i)); if (Array.isArray(o)) return pick(o, i); if (o instanceof Bytes) return new Bytes(pick(o.a, i), o.mutable); if (o instanceof Range) return pick([...o], i); }
  else if (Array.isArray(o)) return o[at(o.length, i, typeName(o))];
  else if (typeof o === 'string') { const a = [...o]; return a[at(a.length, i, 'string')]; }
  else if (o instanceof Dict) { if (!o.has(i)) throw err('KeyError', i); return o.get(i); }
  else if (o instanceof Bytes) return o.a[at(o.a.length, i, 'bytes')];
  else if (o instanceof Range) return o.a + at(o.n, i, 'range') * o.c;
  if (o && typeof (o as { getItem?: unknown }).getItem === 'function') return (o as { getItem: (i: unknown) => unknown }).getItem(i);
  throw err('TypeError', `'${typeName(o)}' object isn't subscriptable`);
}
export function setIndex(o: unknown, i: unknown, v: unknown) {
  if (o instanceof Tuple || typeof o === 'string' || (o instanceof Bytes && !o.mutable)) throw err('TypeError', `'${typeName(o)}' object doesn't support item assignment`);
  if (Array.isArray(o)) { if (i instanceof Slice) { const [x, y] = bounds(i, o.length); o.splice(x, Math.max(0, y - x), ...(iter(v) as Iterable<unknown>)); } else o[at(o.length, i, 'list')] = v; return; }
  if (o instanceof Dict) { o.set(i, v); return; }
  if (o instanceof Bytes) { if (i instanceof Slice) { const [x, y] = bounds(i, o.a.length); o.a.splice(x, Math.max(0, y - x), ...buffer(v)); } else o.a[at(o.a.length, i, 'bytearray')] = num(v) & 255; return; }
  if (o && typeof (o as { setItem?: unknown }).setItem === 'function') { (o as { setItem: (i: unknown, v: unknown) => void }).setItem(i, v); return; }
  throw err('TypeError', `'${typeName(o)}' object doesn't support item assignment`);
}
export function delIndex(o: unknown, i: unknown) { if (o instanceof Dict) { if (!o.delete(i)) throw err('KeyError', i); } else if (Array.isArray(o) && !(o instanceof Tuple)) { if (i instanceof Slice) { const [x, y] = bounds(i, o.length); o.splice(x, Math.max(0, y - x)); } else o.splice(at(o.length, i, 'list'), 1); } else throw err('TypeError', `'${typeName(o)}' object doesn't support item deletion`); }

const NAMES: Record<string, string> = { '+': '__add__', '-': '__sub__', '*': '__mul__', '/': '__truediv__', '//': '__floordiv__', '%': '__mod__', '**': '__pow__' };
export const dunder = (op: string) => NAMES[op];
const wide = (a: number, b: number) => Math.abs(a) > 0x7fffffff || Math.abs(b) > 0x7fffffff;
export function binop(op: string, a: unknown, b: unknown): unknown {
  if (isNum(a) && isNum(b)) {
    const x = num(a), y = num(b), f = isFloat(a) || isFloat(b), r = (v: number) => (f ? fl(v) : v);
    switch (op) {
      case '+': return r(x + y); case '-': return r(x - y); case '*': return r(x * y);
      case '/': if (y === 0) throw err('ZeroDivisionError', 'divide by zero'); return fl(x / y);
      case '//': if (y === 0) throw err('ZeroDivisionError', 'divide by zero'); return r(Math.floor(x / y));
      case '%': if (y === 0) throw err('ZeroDivisionError', 'divide by zero'); return r(x - y * Math.floor(x / y));
      case '**': { const v = x ** y; return f || y < 0 ? fl(v) : v; }
    }
    if (f) throw err('TypeError', `unsupported types for ${op}: '${typeName(a)}', '${typeName(b)}'`);
    if (typeof a === 'boolean' && typeof b === 'boolean' && '&|^'.includes(op)) return op === '&' ? a && b : op === '|' ? a || b : a !== b;
    switch (op) {
      case '<<': return x * 2 ** y; case '>>': return Math.floor(x / 2 ** y);
      case '&': return wide(x, y) ? Number(BigInt(x) & BigInt(y)) : x & y; case '|': return wide(x, y) ? Number(BigInt(x) | BigInt(y)) : x | y; case '^': return wide(x, y) ? Number(BigInt(x) ^ BigInt(y)) : x ^ y;
    }
  }
  if (op === '%' && typeof a === 'string') return percent(a, b);
  if (op === '+') { if (typeof a === 'string' && typeof b === 'string') return a + b; if (a instanceof Tuple && b instanceof Tuple) return tuple([...a, ...b]); if (Array.isArray(a) && Array.isArray(b) && !(a instanceof Tuple) && !(b instanceof Tuple)) return [...a, ...b]; if (a instanceof Bytes && b instanceof Bytes) return new Bytes([...a.a, ...b.a], a.mutable); }
  if (op === '*') { const [s, n] = isNum(b) ? [a, num(b)] : isNum(a) ? [b, num(a)] : [null, 0], k = Math.max(0, n); if (typeof s === 'string') return s.repeat(k); if (s instanceof Tuple) return tuple(Array.from({ length: k }, () => [...s]).flat()); if (Array.isArray(s)) return Array.from({ length: k }, () => [...s]).flat(1); if (s instanceof Bytes) return new Bytes(Array.from({ length: k }, () => s.a).flat(), s.mutable); }
  if (a instanceof PySet && b instanceof PySet) { if (op === '|') return new PySet([...a, ...b]); if (op === '&') return new PySet([...a].filter((x) => b.has(x))); if (op === '-') return new PySet([...a].filter((x) => !b.has(x))); if (op === '^') return new PySet([...[...a].filter((x) => !b.has(x)), ...[...b].filter((x) => !a.has(x))]); }
  if (op === '|' && a instanceof Dict && b instanceof Dict) return new Dict([...a.m.values(), ...b.m.values()]);
  if (op === '+' && (typeof a === 'string' || typeof b === 'string')) throw err('TypeError', `can't join ${typeName(a)} and ${typeName(b)} with +; use str() or an f-string`);
  throw err('TypeError', `unsupported types for ${op}: '${typeName(a)}', '${typeName(b)}'`);
}

/** format(v, '>8.2f') */
export function formatSpec(v: unknown, spec: string): string {
  if (!spec) return str(v);
  const m = /^(?:(.)?([<>=^]))?([-+ ])?(#)?(0)?(\d+)?([,_])?(?:\.(\d+))?([bcdeEfFgGnosxX%])?$/s.exec(spec);
  if (!m) throw err('ValueError', 'Invalid format specifier');
  const [, fill0, align0, sign, alt, zero, width, comma, prec, type] = m, w = Number(width ?? 0), p = prec === undefined ? undefined : Number(prec);
  let s: string, neg = false, numeric = false;
  if (isNum(v) && type !== 's' && !(typeof v === 'boolean' && !type)) {
    numeric = true; let n = num(v); neg = n < 0; n = Math.abs(n);
    if (isFloat(v) && type && 'dbxXoc'.includes(type)) throw err('ValueError', `unknown format code '${type}' for object of type 'float'`);
    if (type === 'c') { s = String.fromCharCode(n); numeric = false; } else if (type && 'xX'.includes(type)) { s = n.toString(16); if (alt) s = `0x${s}`; if (type === 'X') s = s.toUpperCase(); } else if (type === 'b') s = (alt ? '0b' : '') + n.toString(2); else if (type === 'o') s = (alt ? '0o' : '') + n.toString(8);
    else if (type === 'f' || type === 'F') s = n.toFixed(p ?? 6); else if (type === '%') s = `${(n * 100).toFixed(p ?? 6)}%`; else if (type === 'e' || type === 'E') { s = n.toExponential(p ?? 6).replace(/e([+-])(\d)$/, 'e$10$2'); if (type === 'E') s = s.toUpperCase(); }
    else if (type === 'g' || type === 'G' || (isFloat(v) && p !== undefined)) { const x = n === 0 ? 0 : Math.floor(Math.log10(n)), q = Math.max(1, p ?? 6); s = x < -4 || x >= q ? n.toExponential(q - 1).replace(/\.?0+e/, 'e').replace(/e([+-])(\d)$/, 'e$10$2') : String(Number(n.toPrecision(q))); }
    else s = isFloat(v) ? frepr(n) : String(n);
    if (comma) s = s.replace(/^\d+/, (d) => d.replace(/\B(?=(\d{3})+$)/g, comma));
    const g = neg ? '-' : sign === '+' ? '+' : sign === ' ' ? ' ' : '';
    if ((zero || align0 === '=') && !(align0 && align0 !== '=')) return g + s.padStart(w - g.length, zero ? '0' : fill0 ?? ' ');
    s = g + s;
  } else { s = str(v); if (p !== undefined) s = s.slice(0, p); }
  const fill = fill0 ?? (zero ? '0' : ' '), align = align0 ?? (numeric ? '>' : '<');
  if (s.length >= w) return s;
  if (align === '<') return s.padEnd(w, fill); if (align === '^') { const l = Math.floor((w - s.length) / 2); return fill.repeat(l) + s + fill.repeat(w - s.length - l); }
  return s.padStart(w, fill);
}
function percent(f: string, b: unknown): string {
  const args = b instanceof Tuple ? [...b] : [b]; let k = 0;
  const out = f.replace(/%(?:\((\w+)\))?([-+ 0#]*)(\d+|\*)?(?:\.(\d+))?([diouxXeEfFgGcrs%])/g, (_, name: string, flags: string, width: string, prec: string, t: string) => {
    if (t === '%') return '%';
    const w = width === '*' ? String(num(args[k++])) : width ?? '';
    let v: unknown; if (name) v = index(b, name); else { if (k >= args.length) throw err('TypeError', 'not enough arguments for format string'); v = args[k++]; }
    if (t === 'r') { v = repr(v); t = 's'; } if (t === 'i' || t === 'u') t = 'd'; if (t === 'd') v = Math.trunc(num(v)); if (t === 's') v = str(v);
    return formatSpec(v, `${flags.includes('-') ? '<' : t === 's' ? '>' : ''}${flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : ''}${flags.includes('#') ? '#' : ''}${flags.includes('0') && !flags.includes('-') ? '0' : ''}${w}${prec !== undefined ? `.${prec}` : ''}${t}`);
  });
  return out;
}
export function strFormat(f: string, args: unknown[], kw: Kw): string {
  let k = 0;
  const inner = (s: string): string => s.replace(/\{\{|\}\}|\{([^{}!:]*)(?:!([rs]))?(?::((?:[^{}]|\{[^{}]*\})*))?\}/g, (m, name: string | undefined, conv: string, spec: string) => {
    if (m === '{{') return '{'; if (m === '}}') return '}';
    const q = /^(\w*)((?:\.\w+|\[[^\]]+\])*)$/.exec(name ?? ''); if (!q) throw err('ValueError', 'bad format string');
    let v: unknown = q[1] === '' ? args[k++] : /^\d+$/.test(q[1]) ? args[Number(q[1])] : kw[q[1]];
    if (v === undefined) throw err(q[1] && !/^\d/.test(q[1]) ? 'KeyError' : 'IndexError', q[1] || 'tuple index out of range');
    for (const [, a, i] of q[2].matchAll(/\.(\w+)|\[([^\]]+)\]/g)) v = a ? (v instanceof PyObj ? v.dict.get(a) : null) : index(v, /^\d+$/.test(i) ? Number(i) : i);
    return formatSpec(conv === 'r' ? repr(v) : v, spec ? inner(spec) : '');
  });
  return inner(f);
}
export function toInt(v: unknown, base = 10): number {
  if (isNum(v)) { const n = num(v); if (!Number.isFinite(n)) throw err('ValueError', "can't convert inf or nan to int"); return Math.trunc(n) || 0; }
  const s = (v instanceof Bytes ? textOf(v) : typeof v === 'string' ? v : (() => { throw err('TypeError', `can't convert ${typeName(v)} to int`); })()).trim().replace(/_/g, '');
  const m = /^([+-]?)(0[xX]|0[bB]|0[oO])?([0-9a-zA-Z]+)$/.exec(s), b = m?.[2] && (base === 16 || base === 2 || base === 8 || base === 0) ? { x: 16, b: 2, o: 8 }[m[2][1].toLowerCase()]! : base || 10, n = m ? parseInt(m[3], b) : NaN;
  if (!m || (m[2] && b === 10) || Number.isNaN(n) || [...m[3].toLowerCase()].some((c) => parseInt(c, 36) >= b)) throw err('ValueError', `invalid syntax for integer with base ${base}: ${repr(str(v))}`);
  return m[1] === '-' ? -n : n;
}
export function toFloat(v: unknown): number | F {
  if (isNum(v)) return fl(num(v));
  const s = str(v instanceof Bytes ? textOf(v) : v).trim();
  if (/^[+-]?(inf|infinity)$/i.test(s)) return s[0] === '-' ? -Infinity : Infinity; if (/^[+-]?nan$/i.test(s)) return NaN;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) throw err('ValueError', `could not convert string to float: ${repr(str(v))}`);
  return fl(Number(s));
}

const S = (v: unknown): string => { if (typeof v !== 'string') throw err('TypeError', `expected str, not ${typeName(v)}`); return v; };
const strip = (s: string, chars: unknown, l: boolean, r: boolean) => { const c = chars === undefined || chars === null ? ' \t\n\r\f\v\0'.slice(0, 6) : S(chars); let a = 0, b = s.length; if (l) while (a < b && c.includes(s[a])) a++; if (r) while (b > a && c.includes(s[b - 1])) b--; return s.slice(a, b); };
const split = (s: string, sep?: unknown, max: unknown = -1): string[] => { const n = num(max); if (sep === undefined || sep === null) { const t = s.trim(); if (!t) return []; if (n < 0) return t.split(/\s+/); const out: string[] = []; let rest = t; while (out.length < n) { const m = /\s+/.exec(rest); if (!m) break; out.push(rest.slice(0, m.index)); rest = rest.slice(m.index + m[0].length); } return [...out, rest]; } const all = s.split(S(sep)); return n < 0 || all.length <= n + 1 ? all : [...all.slice(0, n), all.slice(n).join(S(sep))]; };
const sub = (s: string, a: unknown, b: unknown): [number, number] => { const n = s.length, f = (v: unknown, d: number) => { if (v === undefined || v === null) return d; const x = num(v); return Math.max(0, Math.min(n, x < 0 ? x + n : x)); }; return [f(a, 0), f(b, n)]; };
type M = Record<string, (o: never, ...a: unknown[]) => unknown>;
export const STR: M = {
  format: (s: string, ...a) => strFormat(s, a, {}), upper: (s: string) => s.toUpperCase(), lower: (s: string) => s.toLowerCase(), strip: (s: string, c) => strip(s, c, true, true), lstrip: (s: string, c) => strip(s, c, true, false), rstrip: (s: string, c) => strip(s, c, false, true),
  split: (s: string, a, n) => split(s, a, n), rsplit: (s: string, a, n) => { const all = split(s, a); const k = n === undefined ? -1 : num(n); return k < 0 || all.length <= k + 1 ? all : [all.slice(0, all.length - k).join(a === undefined || a === null ? ' ' : S(a)), ...all.slice(all.length - k)]; }, splitlines: (s: string) => { const a = s.split(/\r\n|\n|\r/); if (a[a.length - 1] === '') a.pop(); return a; },
  join: (s: string, v) => [...(iter(v) as Iterable<unknown>)].map(S).join(s), replace: (s: string, a, b, n) => { const k = n === undefined ? -1 : num(n); if (k < 0) return s.split(S(a)).join(S(b)); const p = s.split(S(a)); return p.slice(0, k + 1).join(S(b)) + (p.length > k + 1 ? S(a) + p.slice(k + 1).join(S(a)) : ''); },
  startswith: (s: string, p) => (Array.isArray(p) ? p : [p]).some((x) => s.startsWith(S(x))), endswith: (s: string, p) => (Array.isArray(p) ? p : [p]).some((x) => s.endsWith(S(x))),
  find: (s: string, x, a, b) => { const [i, j] = sub(s, a, b), k = s.slice(0, j).indexOf(S(x), i); return k; }, rfind: (s: string, x) => s.lastIndexOf(S(x)), index: (s: string, x) => { const k = s.indexOf(S(x)); if (k < 0) throw err('ValueError', 'substring not found'); return k; }, count: (s: string, x) => s.split(S(x)).length - 1,
  isdigit: (s: string) => /^\d+$/.test(s), isalpha: (s: string) => /^\p{L}+$/u.test(s), isalnum: (s: string) => /^[\p{L}\d]+$/u.test(s), isspace: (s: string) => /^\s+$/.test(s), isupper: (s: string) => /[A-Z]/.test(s) && !/[a-z]/.test(s), islower: (s: string) => /[a-z]/.test(s) && !/[A-Z]/.test(s), isnumeric: (s: string) => /^\d+$/.test(s), isdecimal: (s: string) => /^\d+$/.test(s),
  capitalize: (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1).toLowerCase(), title: (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()), swapcase: (s: string) => [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(''),
  center: (s: string, w, f = ' ') => formatSpec(s, `${S(f)}^${num(w)}`), ljust: (s: string, w, f = ' ') => s.padEnd(num(w), S(f)), rjust: (s: string, w, f = ' ') => s.padStart(num(w), S(f)), zfill: (s: string, w) => (/^[+-]/.test(s) ? s[0] + s.slice(1).padStart(num(w) - 1, '0') : s.padStart(num(w), '0')),
  partition: (s: string, x) => { const k = s.indexOf(S(x)); return k < 0 ? tuple([s, '', '']) : tuple([s.slice(0, k), x, s.slice(k + S(x).length)]); }, encode: (s: string) => bytesOf(s),
};
export const LIST: M = {
  append: (l: unknown[], x) => { l.push(x); return null; }, extend: (l: unknown[], x) => { l.push(...(iter(x) as Iterable<unknown>)); return null; }, insert: (l: unknown[], i, x) => { l.splice(num(i) < 0 ? Math.max(0, l.length + num(i)) : num(i), 0, x); return null; },
  pop: (l: unknown[], i) => { if (!l.length) throw err('IndexError', 'pop from empty list'); return l.splice(i === undefined ? l.length - 1 : at(l.length, i, 'pop'), 1)[0]; }, remove: (l: unknown[], x) => { const k = l.findIndex((y) => eq(x, y)); if (k < 0) throw err('ValueError', 'list.remove(x): x not in list'); l.splice(k, 1); return null; },
  index: (l: unknown[], x) => { const k = l.findIndex((y) => eq(x, y)); if (k < 0) throw err('ValueError', 'object not in sequence'); return k; }, count: (l: unknown[], x) => l.filter((y) => eq(x, y)).length, reverse: (l: unknown[]) => { l.reverse(); return null; }, clear: (l: unknown[]) => { l.length = 0; return null; }, copy: (l: unknown[]) => [...l],
};
export const DICT: M = {
  get: (d: Dict, k, x = null) => (d.has(k) ? d.get(k) : x), keys: (d: Dict) => d.keys(), values: (d: Dict) => d.values(), items: (d: Dict) => d.items(), pop: (d: Dict, k, x) => { if (!d.has(k)) { if (x !== undefined) return x; throw err('KeyError', k); } const v = d.get(k); d.delete(k); return v; },
  update: (d: Dict, o) => { for (const e of o instanceof Dict ? o.m.values() : (iter(o) as Iterable<unknown[]>)) d.set(e[0], e[1]); return null; }, setdefault: (d: Dict, k, x = null) => { if (!d.has(k)) d.set(k, x); return d.get(k); }, clear: (d: Dict) => { d.m.clear(); return null; }, copy: (d: Dict) => new Dict(d.m.values()), popitem: (d: Dict) => { const e = [...d.m.values()].pop(); if (!e) throw err('KeyError', 'dictionary is empty'); d.delete(e[0]); return tuple(e); },
};
export const SET: M = { add: (s: PySet, x) => { s.add(x); return null; }, discard: (s: PySet, x) => { s.delete(x); return null; }, remove: (s: PySet, x) => { if (!s.delete(x)) throw err('KeyError', x); return null; }, clear: (s: PySet) => { s.m.clear(); return null; }, pop: (s: PySet) => { const x = [...s][0]; s.delete(x); return x; }, union: (s: PySet, o) => new PySet([...s, ...(iter(o) as Iterable<unknown>)]), intersection: (s: PySet, o) => { const q = new PySet(iter(o) as Iterable<unknown>); return new PySet([...s].filter((x) => q.has(x))); }, difference: (s: PySet, o) => { const q = new PySet(iter(o) as Iterable<unknown>); return new PySet([...s].filter((x) => !q.has(x))); }, copy: (s: PySet) => new PySet(s) };
export const BYTES: M = {
  decode: (b: Bytes) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(b.a)); } catch { throw err('UnicodeError', 'these bytes are not text'); } }, hex: (b: Bytes, s = '') => b.a.map((x) => x.toString(16).padStart(2, '0')).join(S(s)), strip: (b: Bytes) => bytesOf(textOf(b).trim()), rstrip: (b: Bytes) => bytesOf(textOf(b).trimEnd()), split: (b: Bytes, s) => split(textOf(b), s instanceof Bytes ? textOf(s) : s).map(bytesOf),
  startswith: (b: Bytes, p: unknown) => textOf(b).startsWith(textOf(p as Bytes)), endswith: (b: Bytes, p: unknown) => textOf(b).endsWith(textOf(p as Bytes)), find: (b: Bytes, p: unknown) => textOf(b).indexOf(textOf(p as Bytes)), append: (b: Bytes, x) => { b.a.push(num(x) & 255); return null; }, extend: (b: Bytes, x) => { b.a.push(...buffer(x)); return null; }, replace: (b: Bytes, x: unknown, y: unknown) => new Bytes([...textOf(b).split(textOf(x as Bytes)).join(textOf(y as Bytes))].map((c) => c.charCodeAt(0))),
};
