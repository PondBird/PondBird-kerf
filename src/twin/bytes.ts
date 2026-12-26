/** How C++ values sit in memory, for the calls that send or copy them byte by byte. */
export const STORE_SIZE: Record<string, number> = { i8: 1, u8: 1, bool: 1, i16: 2, u16: 2, i32: 4, u32: 4, float: 4, any: 8 };
/** A field of a struct: name, how it is stored, sizes of an array, and the struct it is when it is one. */
export type Field = [string, string, number[]?, string?];
export interface Struct { __fields: Field[]; [k: string]: unknown }
/** &x of a plain variable: a way to read it and to set it. */
export class Ref { constructor(readonly get: () => unknown, readonly set: (v: unknown) => void, readonly store: string) {} get v() { return this.get(); } set v(x: unknown) { this.set(x); } }
export type Typed = unknown[] & { __s?: string };
export const typed = (a: unknown[], store: string): Typed => { for (const x of a) if (Array.isArray(x)) typed(x, store); Object.defineProperty(a, '__s', { value: store, enumerable: false, configurable: true }); return a; };

const isStruct = (v: unknown): v is Struct => !!v && typeof v === 'object' && '__fields' in v;
function put(v: unknown, store: string): number[] {
  const n = Number(v) || 0;
  if (store === 'float') return [...new Uint8Array(new Float32Array([n]).buffer)];
  const size = STORE_SIZE[store] ?? 2, out: number[] = [];
  let x = ((Math.trunc(n) % 2 ** (size * 8)) + 2 ** (size * 8)) % 2 ** (size * 8);
  for (let i = 0; i < size; i++) { out.push(x % 256); x = Math.floor(x / 256); }
  return out;
}
function take(b: number[], at: number, store: string): number | boolean {
  const size = STORE_SIZE[store] ?? 2, part = Array.from({ length: size }, (_, i) => b[at + i] ?? 0);
  if (store === 'float') return new Float32Array(new Uint8Array(part).buffer)[0];
  let v = 0;
  for (let i = size - 1; i >= 0; i--) v = v * 256 + part[i];
  if (store === 'bool') return v !== 0;
  if (/^i/.test(store) && v >= 2 ** (size * 8 - 1)) v -= 2 ** (size * 8);
  return v;
}
export function toBytes(v: unknown, store = 'u8'): number[] {
  if (v instanceof Ref) { const x = v.get(); return typeof x === 'object' || typeof x === 'string' ? toBytes(x, v.store) : put(x, v.store); }
  if (typeof v === 'string') return [...v].map((c) => c.charCodeAt(0) & 255).concat(0);
  if (Array.isArray(v)) return v.flatMap((x) => toBytes(x, (v as Typed).__s ?? store));
  if (isStruct(v)) return v.__fields.flatMap(([name, st]) => toBytes(v[name], st));
  return put(v, store);
}
/** Fills a variable, an array or a struct from bytes; returns how many it used. */
export function fromBytes(target: unknown, b: number[], at = 0, most = Infinity): number {
  if (target instanceof Ref) {
    const x = target.get();
    if (typeof x === 'object' && x) return fromBytes(x, b, at, most);
    if (typeof x === 'string') { const end = b.indexOf(0, at); target.set(String.fromCharCode(...b.slice(at, end < 0 ? undefined : end))); return b.length; }
    target.set(take(b, at, target.store));
    return STORE_SIZE[target.store] ?? 2;
  }
  if (Array.isArray(target)) {
    const st = (target as Typed).__s ?? 'u8'; let k = 0;
    for (let i = 0; i < target.length && k < most; i++) {
      if (at + k >= b.length) break;
      if (Array.isArray(target[i]) || isStruct(target[i])) k += fromBytes(target[i], b, at + k);
      else { target[i] = take(b, at + k, st); k += STORE_SIZE[st] ?? 2; }
    }
    return k;
  }
  if (isStruct(target)) {
    let k = 0;
    for (const [name, st] of target.__fields) {
      if (at + k >= b.length || k >= most) break;
      const x = target[name];
      if (typeof x === 'object' && x) k += fromBytes(x, b, at + k); else { target[name] = take(b, at + k, st); k += STORE_SIZE[st] ?? 2; }
    }
    return k;
  }
  return 0;
}
export const sizeOfValue = (v: unknown): number => (v instanceof Ref ? sizeOfValue(v.get()) : typeof v === 'string' ? v.length + 1 : toBytes(v).length);
/** The first bytes up to a zero, as text. */
export const textOf = (v: unknown): string => { if (typeof v === 'string') return v; const b = toBytes(v), end = b.indexOf(0); return String.fromCharCode(...(end < 0 ? b : b.slice(0, end))); };
/** C's printf formats. */
export function format(f: string, args: unknown[]): string {
  let k = 0;
  return f.replace(/%([-+ 0#]*)(\d+|\*)?(?:\.(\d+))?(?:hh|h|ll|l|z)?([diuxXcsfeg%o])/g, (_m, flags: string, width: string | undefined, prec: string | undefined, t: string) => {
    if (t === '%') return '%';
    const w = width === '*' ? Number(args[k++]) : Number(width ?? 0), v = args[k++], p = prec === undefined ? undefined : Number(prec);
    const n = typeof v === 'object' && v !== null && 'v' in v ? Number((v as { v: number }).v) : Number(v);
    let s = t === 's' ? textOf(v).slice(0, p) : t === 'c' ? String.fromCharCode(n) : t === 'f' ? n.toFixed(p ?? 6) : t === 'e' ? n.toExponential(p ?? 6) : t === 'g' ? String(n) : t === 'x' ? (Math.trunc(n) >>> 0).toString(16) : t === 'X' ? (Math.trunc(n) >>> 0).toString(16).toUpperCase() : t === 'o' ? (Math.trunc(n) >>> 0).toString(8) : String(Math.trunc(n));
    if (flags.includes('+') && n >= 0 && 'dif'.includes(t)) s = `+${s}`;
    if (s.length >= w) return s;
    if (flags.includes('-')) return s.padEnd(w);
    return flags.includes('0') && t !== 's' ? (s.startsWith('-') || s.startsWith('+') ? s[0] + s.slice(1).padStart(w - 1, '0') : s.padStart(w, '0')) : s.padStart(w);
  });
}
