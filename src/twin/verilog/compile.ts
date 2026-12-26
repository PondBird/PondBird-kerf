/**
 * Turns Verilog into a JavaScript function that runs the hardware clock cycle
 * by clock cycle. Modules are opened out into one list of signals; logic
 * without a clock is put in the order it settles in; clocked blocks work out
 * their new values together and change together. Every signal is 0 or 1 (an
 * iCE40 starts with its flip-flops at 0).
 */
import { type Conn, type E, type Item, type Module, parseVerilog, type Range, type S, VerilogError } from './parse';

export interface Sig { id: string; name: string; w: number; s: boolean; lo: number; up: boolean; mem?: { n: number; lo: number }; line: number; kind: string }
interface Func { fn: Extract<Item, { k: 'func' }>; js: string; w: number; s: boolean; args: Sig[] }
type Entry = Sig | { c: bigint; w: number; s: boolean } | Func;
class Scope { readonly m = new Map<string, Entry>(); readonly types = new Map<string, { w: number; s: boolean; lo: number }>(); constructor(readonly up: Scope | null, readonly path: string) {} find(n: string): Entry | undefined { return this.m.get(n) ?? this.up?.find(n); } type(n: string): { w: number; s: boolean; lo: number } | undefined { return this.types.get(n) ?? this.up?.type(n); } }
interface Trigger { edge: 'pos' | 'neg'; sig: Sig; bit: number }
interface Proc { kind: 'comb' | 'seq' | 'init'; js: string; reads: Set<Sig>; writes: Map<Sig, 'all' | 'part'>; nb: Set<Sig>; trig: Trigger[]; line: number; what: string; block: boolean }
export interface Port { name: string; dir: 'input' | 'output' | 'inout'; sig: Sig; line: number; loc?: string; /** The signal that says when an inout pin drives. */ en?: Sig }
export interface Clock { sig: Sig; hz: number; pin?: string }
export interface Design { top: string; ports: Port[]; clocks: Clock[]; js: string; pulls: string[]; warnings: { line: number; message: string }[]; cells: { luts: number; ffs: number; bits: number } }
/** Tells the compiler which input ports are clocks, and their speed. */
export type ClockOf = (port: string, loc: string | undefined) => number | null;

type Decl = Extract<Item, { k: 'decl' }>;
const isSig = (x: Entry): x is Sig => 'id' in x;
const maskN = (w: number) => (w >= 32 ? 4294967295 : 2 ** w - 1);

export function compileVerilog(src: string, clockOf: ClockOf): Design {
  const mods = new Map(parseVerilog(src).map((m) => [m.name, m])), used = new Set<string>();
  const note = (m: Module | { items: Item[] }) => { const look = (items: Item[]) => { for (const i of items) if (i.k === 'inst') used.add(i.mod); else if (i.k === 'genfor') look(i.body); else if (i.k === 'genif') { look(i.a); look(i.b); } }; look(m.items); };
  for (const m of mods.values()) note(m);
  const tops = [...mods.values()].filter((m) => !used.has(m.name)), real = tops.filter((m) => m.ports.length), topMod = real.find((m) => m.name === 'top') ?? real[real.length - 1];
  if (!topMod) throw new VerilogError([...mods.values()][0].line, tops.length ? `The module ${tops[0].name} has no ports, so nothing reaches the board's pins. Give it some: module ${tops[0].name}(input clk, output led);` : 'Every module is used by another, so there is no top one.');
  const warnings: Design['warnings'] = [], sigs: Sig[] = [], procs: Proc[] = [], funcs: string[] = [], clocks: Clock[] = [], pulls: string[] = [], alias = new Map<Sig, Sig>();
  let count = 0, depth = 0, tmp = 0;
  const bad = (line: number, m: string): never => { throw new VerilogError(line, m); };
  const make = (name: string, w: number, s: boolean, line: number, lo = 0, kind = 'wire', mem?: Sig['mem'], up = false): Sig => { if (w < 1 || w > 4096) bad(line, `${name} is ${w} bits wide.`); const x: Sig = { id: `s${++count}`, name, w, s, lo, up, line, kind, ...(mem ? { mem } : {}) }; sigs.push(x); return x; };

  // ---------------------------------------------------------------- numbers known before it runs
  function cst(e: E, sc: Scope): bigint {
    const b = (v: boolean) => (v ? 1n : 0n);
    switch (e.k) {
      case 'num': return e.v;
      case 'id': { const x = sc.find(e.n); if (!x) return bad(e.line, `${e.n} is not declared.`); if ('c' in x) return x.c; return bad(e.line, `${e.n} changes while it runs, but a fixed number is needed here.`); }
      case 'un': { const a = cst(e.a, sc); return e.op === '-' ? -a : e.op === '!' ? b(!a) : e.op === '~' ? ~a : e.op === '|' ? b(a !== 0n) : bad(0, `${e.op} cannot be used in a fixed number.`); }
      case 'bin': { const x = cst(e.a, sc), y = cst(e.b, sc); switch (e.op) { case '+': return x + y; case '-': return x - y; case '*': return x * y; case '/': return y ? x / y : 0n; case '%': return y ? x % y : 0n; case '**': return x ** y; case '<<': case '<<<': return x << y; case '>>': case '>>>': return x >> y; case '&': return x & y; case '|': return x | y; case '^': return x ^ y; case '==': return b(x === y); case '!=': return b(x !== y); case '<': return b(x < y); case '>': return b(x > y); case '<=': return b(x <= y); case '>=': return b(x >= y); case '&&': return b(!!x && !!y); case '||': return b(!!x || !!y); } return 0n; }
      case 'tern': return cst(e.c, sc) ? cst(e.a, sc) : cst(e.b, sc);
      case 'cat': { let v = 0n; const n = e.rep ? Number(cst(e.rep, sc)) : 1; for (let i = 0; i < n; i++) for (const x of e.items) { const w = size(x, sc).w; v = (v << BigInt(w)) | BigInt.asUintN(w, cst(x, sc)); } return v; }
      case 'call': { if (e.n === '$clog2') { let v = cst(e.args[0], sc) - 1n, n = 0n; while (v > 0n) { v >>= 1n; n++; } return n; } if (e.n === '$signed' || e.n === '$unsigned') return cst(e.args[0], sc); if (e.n === '$bits') return BigInt(size(e.args[0], sc).w); return bad(e.line, `${e.n} cannot be used in a fixed number.`); }
      case 'idx': return (cst(e.a, sc) >> cst(e.i, sc)) & 1n;
      case 'rng': { const m = cst(e.m, sc), l = cst(e.l, sc); return BigInt.asUintN(Number(m - l + 1n), cst(e.a, sc) >> l); }
      case 'str': return 0n;
    }
  }
  const fixed = (e: E, sc: Scope): boolean => { switch (e.k) { case 'num': return true; case 'str': return false; case 'id': { const x = sc.find(e.n); return !!x && 'c' in x; } case 'idx': return fixed(e.a, sc) && fixed(e.i, sc); case 'rng': return fixed(e.a, sc) && fixed(e.m, sc) && fixed(e.l, sc); case 'cat': return e.items.every((x) => fixed(x, sc)); case 'un': return fixed(e.a, sc) && /^[-!~]$/.test(e.op); case 'bin': return fixed(e.a, sc) && fixed(e.b, sc) && e.op !== '~^'; case 'tern': return fixed(e.c, sc) && fixed(e.a, sc) && fixed(e.b, sc); case 'call': return /^\$(clog2|bits)$/.test(e.n) || (/^\$(un)?signed$/.test(e.n) && fixed(e.args[0], sc)); } };
  const spanOf = (r: Range, sc: Scope, kind = 'wire') => { if (!r) return { w: kind === 'integer' || kind === 'int' ? 32 : kind === 'byte' ? 8 : 1, lo: 0, up: false }; const m = Number(cst(r.m, sc)), l = Number(cst(r.l, sc)); return { w: Math.abs(m - l) + 1, lo: Math.min(m, l), up: m < l }; };

  // ---------------------------------------------------------------- how wide a value is
  function size(e: E, sc: Scope): { w: number; s: boolean } {
    switch (e.k) {
      case 'num': return { w: e.w ?? 32, s: e.s }; case 'str': return { w: 8 * Math.max(1, e.v.length), s: false };
      case 'id': { const x = sc.find(e.n); if (!x) return bad(e.line, `${e.n} is not declared.`); if (isSig(x) && x.mem) return bad(e.line, `${e.n} is a memory: say which word, as in ${e.n}[address].`); return { w: x.w, s: x.s }; }
      case 'idx': { const x = e.a.k === 'id' ? sc.find(e.a.n) : undefined; if (e.a.k === 'id' && !x) return bad(e.line, `${e.a.n} is not declared.`); return x && isSig(x) && x.mem ? { w: x.w, s: x.s } : { w: 1, s: false }; }
      case 'rng': return { w: e.mode === ':' ? Math.abs(Number(cst(e.m, sc) - cst(e.l, sc))) + 1 : Number(cst(e.l, sc)), s: false };
      case 'cat': { const w = e.items.reduce((n, x) => n + size(x, sc).w, 0); return { w: w * (e.rep ? Number(cst(e.rep, sc)) : 1), s: false }; }
      case 'un': return /^[-~]$/.test(e.op) ? size(e.a, sc) : { w: 1, s: false };
      case 'bin': { if (/^(==|!=|<|>|<=|>=|&&|\|\|)$/.test(e.op)) return { w: 1, s: false }; const a = size(e.a, sc); if (/^(<<|>>|<<<|>>>|\*\*)$/.test(e.op)) return a; const b = size(e.b, sc); return { w: Math.max(a.w, b.w), s: a.s && b.s }; }
      case 'tern': { const a = size(e.a, sc), b = size(e.b, sc); return { w: Math.max(a.w, b.w), s: a.s && b.s }; }
      case 'call': { if (e.n === '$signed' || e.n === '$unsigned') return { w: size(e.args[0], sc).w, s: e.n === '$signed' }; if (e.n === '$clog2' || e.n === '$bits' || e.n === '$time') return { w: 32, s: true }; const f = sc.find(e.n); if (!f || !('fn' in f)) return bad(e.line, `There is no function called ${e.n}.`); return { w: f.w, s: f.s }; }
    }
  }

  // ---------------------------------------------------------------- values as JavaScript
  // Up to 32 bits a value is a plain number, from 0 up. Wider ones are BigInts.
  let reads = new Set<Sig>();
  const root = (x: Sig): Sig => { let r = x; while (alias.has(r)) r = alias.get(r)!; return r; };
  const cut = (js: string, w: number): string => (w >= 32 ? `(${js}>>>0)` : `(${js}&${maskN(w)})`), lit = (v: bigint, W: number) => (W <= 32 ? String(BigInt.asUintN(W, v)) : `${BigInt.asUintN(W, v)}n`);
  const signed = (js: string, w: number) => (w > 32 ? `BigInt.asIntN(${w},${js})` : w === 32 ? `(${js}|0)` : `(${js}<<${32 - w}>>${32 - w})`);
  /** A value of w bits as one of W. */
  function fit(js: string, w: number, s: boolean, W: number): string {
    if (w === W) return js;
    if (w > W) return w <= 32 ? cut(js, W) : W <= 32 ? `Number(BigInt.asUintN(${W},${js}))` : `BigInt.asUintN(${W},${js})`;
    if (!s) return W > 32 && w <= 32 ? `BigInt(${js})` : js;
    return W <= 32 ? cut(signed(js, w), W) : `BigInt.asUintN(${W},BigInt(${signed(js, w)}))`;
  }
  const self = (e: E, sc: Scope): string => { const z = size(e, sc); return val(e, z.w, z.s, sc); };
  /** A value for an index or an amount: a plain number, with a sign when it has one. */
  const amount = (e: E, sc: Scope): string => { if (fixed(e, sc)) return String(Number(cst(e, sc))); const z = size(e, sc), v = val(e, z.w, z.s, sc); return z.w > 32 ? `Number(${v})` : z.s ? signed(v, z.w) : v; };
  function bits(js: string, w: number, i: string, n: number): string {
    const k = /^-?\d+$/.test(i) ? Number(i) : null;
    if (w <= 32) { if (k !== null) return k < 0 || k >= w ? '0' : k === 0 && n >= w ? js : k + n >= w ? `(${js}>>>${k})` : `(${js}>>>${k}&${maskN(n)})`; return `$b(${js},${i},${maskN(n)})`; }
    const v = `BigInt.asUintN(${n},$B(${js},${i}))`; return n <= 32 ? `Number(${v})` : v;
  }
  function word(e: E, sc: Scope): { js: string; w: number; lo: number; up: boolean; s: boolean } {
    if (e.k === 'id') { const x = sc.find(e.n); if (!x) return bad(e.line, `${e.n} is not declared.`); if (isSig(x)) { if (x.mem) bad(e.line, `${e.n} is a memory: say which word, as in ${e.n}[address].`); const r = root(x); reads.add(r); return { js: r.id, w: x.w, lo: x.lo, up: x.up, s: x.s }; } if ('c' in x) return { js: lit(x.c, x.w), w: x.w, lo: 0, up: false, s: x.s }; return bad(e.line, `${e.n} is a function: it needs brackets.`); }
    if (e.k === 'idx' && e.a.k === 'id') { const x = sc.find(e.a.n); if (x && isSig(x) && x.mem) { reads.add(x); const i = amount(e.i, sc); return { js: `(${x.id}[${x.mem.lo ? `${i}-${x.mem.lo}` : i}]||${x.w > 32 ? '0n' : 0})`, w: x.w, lo: x.lo, up: x.up, s: x.s }; } }
    const z = size(e, sc); return { js: self(e, sc), w: z.w, lo: 0, up: false, s: z.s };
  }
  function place(a: { w: number; lo: number; up: boolean }, i: string, n: number): string { if (a.up) return /^-?\d+$/.test(i) ? String(a.w + a.lo - n - Number(i)) : `${a.w + a.lo - n}-(${i})`; return !a.lo ? i : /^-?\d+$/.test(i) ? String(Number(i) - a.lo) : `(${i})-${a.lo}`; }
  /** The value of `e` worked out in W bits. */
  function val(e: E, W: number, SG: boolean, sc: Scope): string {
    if (fixed(e, sc) && e.k !== 'num') { const z = size(e, sc); if (e.k !== 'cat' || z.w <= 4096) { const v = cst(e, sc); return lit(z.s || e.k === 'bin' || e.k === 'un' ? v : BigInt.asUintN(z.w, v), W); } }
    switch (e.k) {
      case 'num': return e.fill ? lit(e.v ? -1n : 0n, W) : lit(SG && e.w ? BigInt.asIntN(e.w, e.v) : e.v, W);
      case 'str': return lit([...e.v].reduce((n, c) => (n << 8n) | BigInt(c.charCodeAt(0) & 255), 0n), W);
      case 'id': { const x = word(e, sc); return fit(x.js, x.w, SG, W); }
      case 'idx': { const m = e.a.k === 'id' ? sc.find(e.a.n) : undefined; if (m && isSig(m) && m.mem) { const x = word(e, sc); return fit(x.js, x.w, SG, W); } const a = word(e.a, sc); return fit(bits(a.js, a.w, place(a, amount(e.i, sc), 1), 1), 1, false, W); }
      case 'rng': { const a = word(e.a, sc), n = size(e, sc).w; const i = e.mode === ':' ? String(Math.min(Number(cst(e.m, sc)), Number(cst(e.l, sc)))) : e.mode === '+:' ? amount(e.m, sc) : `${amount(e.m, sc)}-${n - 1}`; const at = /^-?\d+-\d+$/.test(i) ? String(i.split('-').reduce((x, y) => String(Number(x) - Number(y)))) : i; return fit(bits(a.js, a.w, place(a, at, n), n), n, false, W); }
      case 'cat': {
        const w = size(e, sc).w; let items = e.items.map((x) => ({ w: size(x, sc).w, js: self(x, sc) })); if (e.rep) { const n = Number(cst(e.rep, sc)), t = items; items = []; for (let i = 0; i < n; i++) items.push(...t); if (!n) return lit(0n, W); }
        if (w <= 32) { let at = w; return fit(items.length === 1 ? items[0].js : `((${items.map((x) => { at -= x.w; return at ? `${x.js}<<${at}` : x.js; }).join('|')})>>>0)`, w, false, W); }
        let at = w; return fit(`(${items.map((x) => { at -= x.w; const v = x.w <= 32 ? `BigInt(${x.js})` : x.js; return at ? `(${v}<<${at}n)` : v; }).join('|')})`, w, false, W);
      }
      case 'un': {
        if (e.op === '-' || e.op === '~') { const a = val(e.a, W, SG, sc); return W > 32 ? `BigInt.asUintN(${W},${e.op}${a})` : cut(`${e.op}${a}`, W); }
        const z = size(e.a, sc), a = self(e.a, sc), full = lit(-1n, z.w), js = { '!': `(${a}?0:1)`, '&': `(${a}===${full}?1:0)`, '|': `(${a}?1:0)`, '^': `$p(${a})`, '~&': `(${a}===${full}?0:1)`, '~|': `(${a}?0:1)`, '~^': `($p(${a})^1)` }[e.op]!; return fit(js, 1, false, W);
      }
      case 'bin': {
        const o = e.op;
        if (o === '&&' || o === '||') return fit(`(${self(e.a, sc)}${o}${self(e.b, sc)}?1:0)`, 1, false, W);
        if (/^(==|!=|<|>|<=|>=)$/.test(o)) { const a = size(e.a, sc), b = size(e.b, sc), w = Math.max(a.w, b.w), s = a.s && b.s; let x = val(e.a, w, s, sc), y = val(e.b, w, s, sc); if (s && !/=$|^!/.test(o) || (s && /^[<>]=$/.test(o))) { x = signed(x, w); y = signed(y, w); } return fit(`(${x}${o === '==' ? '===' : o === '!=' ? '!==' : o}${y}?1:0)`, 1, false, W); }
        const a = val(e.a, W, SG, sc);
        if (/^(<<|>>|<<<|>>>)$/.test(o)) {
          const n = amount(e.b, sc), k = /^\d+$/.test(n) ? Number(n) : null, right = o[0] === '>', arith = o === '>>>' && SG;
          if (W > 32) return arith ? `BigInt.asUintN(${W},BigInt.asIntN(${W},${a})>>BigInt(${n}))` : right ? `(${a}>>BigInt(${n}))` : `$L(${a},${n},${W})`;
          if (arith) return cut(`(${signed(a, W)}>>${k !== null ? Math.min(31, k) : `Math.min(31,${n})`})`, W);
          return right ? (k !== null ? (k > 31 ? '0' : `(${a}>>>${k})`) : `$r(${a},${n})`) : k !== null ? (k > 31 ? '0' : cut(`(${a}<<${k})`, W)) : cut(`$l(${a},${n})`, W);
        }
        const b = val(e.b, W, SG, sc);
        if (W > 32) { const f = o === '/' || o === '%' ? (SG ? `$D(BigInt.asIntN(${W},${a}),BigInt.asIntN(${W},${b}),${o === '%'})` : `$D(${a},${b},${o === '%'})`) : o === '~^' ? `~(${a}^${b})` : o === '**' ? `(${a}**${b})` : `(${a}${o}${b})`; return `BigInt.asUintN(${W},${f})`; }
        switch (o) { case '+': case '-': return cut(`(${a}${o}${b})`, W); case '*': return cut(`Math.imul(${a},${b})`, W); case '/': case '%': return cut(SG ? `$d(${signed(a, W)},${signed(b, W)},${o === '%'})` : `$d(${a},${b},${o === '%'})`, W); case '&': case '|': case '^': return W === 32 ? `((${a}${o}${b})>>>0)` : `(${a}${o}${b})`; case '~^': return cut(`~(${a}^${b})`, W); case '**': return cut(`Math.pow(${a},${b})`, W); }
        return bad(0, `${o} is not supported.`);
      }
      case 'tern': return `(${self(e.c, sc)}?${val(e.a, W, SG, sc)}:${val(e.b, W, SG, sc)})`;
      case 'call': {
        if (e.n === '$signed' || e.n === '$unsigned') { const z = size(e.args[0], sc); return fit(self(e.args[0], sc), z.w, SG && e.n === '$signed', W); }
        if (e.n === '$time') return fit('$t()', 32, false, W);
        const f = sc.find(e.n) as Func, z = size(e, sc); if (e.args.length !== f.args.length) bad(e.line, `${e.n} takes ${f.args.length} values, and it got ${e.args.length}.`);
        return fit(`${f.js}(${e.args.map((a, i) => { const y = size(a, sc), w = Math.max(y.w, f.args[i].w); return fit(val(a, w, y.s, sc), w, false, f.args[i].w); }).join(',')})`, z.w, SG && z.s, W);
      }
    }
  }

  // ---------------------------------------------------------------- statements
  interface Ctx { sc: Scope; seq: boolean; writes: Map<Sig, 'all' | 'part'>; nb: Set<Sig>; init?: boolean }
  function set(lhs: E, js: string, w: number, nb: boolean, x: Ctx): string {
    const { sc } = x;
    if (lhs.k === 'cat') { const t = `v${++tmp}`; let at = lhs.items.reduce((n, i) => n + size(i, sc).w, 0); return `{const ${t}=${fit(js, w, false, at)};${lhs.items.map((i) => { const n = size(i, sc).w, full = lhs.items.reduce((m, y) => m + size(y, sc).w, 0); at -= n; return set(i, bits(t, full, String(at), n), n, nb, x); }).join('')}}`; }
    const base = lhs.k === 'id' ? lhs : (lhs as Extract<E, { k: 'idx' }>).a, line = (lhs as { line: number }).line, inner = base.k === 'id' ? base : base.k === 'idx' && base.a.k === 'id' ? base.a : bad(line, 'This cannot be given a value.'), found = sc.find(inner.n);
    if (!found) return bad(line, `${inner.n} is not declared.`); if (!isSig(found)) return bad(line, `${inner.n} is a fixed number, so it cannot be given a value.`);
    const s = root(found);
    if (ins.has(s)) bad(line, `${inner.n} is an input, so nothing inside can set it.`);
    if (found.mem) {
      if (lhs.k === 'id') bad(line, `${inner.n} is a memory: say which word, as in ${inner.n}[address].`);
      x.writes.set(s, 'part'); const word1 = base.k === 'id' ? (lhs as Extract<E, { k: 'idx' }>) : (base as Extract<E, { k: 'idx' }>), i = amount(word1.i, sc), addr = found.mem.lo ? `${i}-${found.mem.lo}` : i;
      if (base.k === 'id' && lhs.k === 'rng') bad(line, 'Set one word of a memory at a time.');
      const old = `${s.id}[${addr}]`, v = base.k === 'id' ? fit(js, w, false, s.w) : part(lhs, `(${old}||0)`, s, found, js, w, x);
      return nb ? `$q.push(${s.id},${addr},${v});` : `{const a=${addr};if(a>=0&&a<${found.mem.n})${s.id}[a]=${v};}`;
    }
    const later = nb && x.seq; if (later) x.nb.add(s); const to = later ? `n${s.id}` : s.id;
    if (lhs.k === 'id') { x.writes.set(s, 'all'); return `${to}=${fit(js, w, false, s.w)};`; }
    if (!x.writes.has(s)) x.writes.set(s, 'part');
    return `${to}=${part(lhs, to, s, found, js, w, x)};`;
  }
  /** `old` with some of its bits changed. */
  function part(lhs: E, old: string, s: Sig, f: Sig, js: string, w: number, x: Ctx): string {
    const n = size(lhs, x.sc).w, e = lhs as Extract<E, { k: 'idx' | 'rng' }>; let i = e.k === 'idx' ? amount(e.i, x.sc) : e.mode === ':' ? String(Math.min(Number(cst(e.m, x.sc)), Number(cst(e.l, x.sc)))) : e.mode === '+:' ? amount(e.m, x.sc) : `(${amount(e.m, x.sc)})-${n - 1}`;
    i = place(f, i, n); const v = fit(js, w, false, n), k = /^\d+$/.test(i) ? Number(i) : null;
    if (k !== null && k + n > s.w) bad(e.line, `${f.name.split('.').pop()} has bits ${f.lo} to ${f.lo + f.w - 1}, so this is outside it.`);
    if (s.w > 32) return `$S(${old},${i},${n},${v},${s.w})`;
    return k !== null ? `((${old}&${(~(maskN(n) * 2 ** k)) >>> 0}|${k ? `${v}<<${k}` : v})>>>0)` : `$s(${old},${i},${maskN(n)},${v},${maskN(s.w)})`;
  }
  function st(s: S, x: Ctx): string {
    const { sc } = x;
    switch (s.k) {
      case 'nop': return '';
      case 'blk': { if (!s.decls.length) return s.body.map((b) => st(b, x)).join(''); const inner = new Scope(sc, sc.path); for (const d of s.decls) declare(d as Decl, inner, false); return s.body.map((b) => st(b, { ...x, sc: inner })).join(''); }
      case 'if': return `if(${self(s.c, sc)}){${st(s.a, x)}}${s.b ? `else{${st(s.b, x)}}` : ''}`;
      case 'case': {
        const w = Math.max(size(s.e, sc).w, ...s.items.flatMap((i) => (i.m ?? []).map((m) => size(m, sc).w))), sg = size(s.e, sc).s, t = `v${++tmp}`, arms = s.items.filter((i) => i.m), def = s.items.find((i) => !i.m);
        const test = (m: E) => { if (m.k === 'num' && m.x && (s.kind !== 'case')) { if (s.kind === 'casez' && !m.z) bad(s.line, 'In casez, write ? for a bit that does not matter.'); const care = BigInt.asUintN(w, ~m.x); return w <= 32 ? `((${t}&${care})>>>0)===${lit(m.v & care, w)}` : `(${t}&${care}n)===${lit(m.v & care, w)}`; } return `${t}===${val(m, w, sg && size(m, sc).s, sc)}`; };
        if (s.kind === 'case' && w <= 32 && arms.length > 2 && arms.every((a) => a.m!.every((m) => fixed(m, sc) || m.k === 'num'))) return `switch(${val(s.e, w, sg, sc)}){${arms.map((a) => `${a.m!.map((m) => `case ${val(m, w, sg && size(m, sc).s, sc)}:`).join('')}{${st(a.s, x)}break;}`).join('')}${def ? `default:{${st(def.s, x)}}` : ''}}`;
        return `{const ${t}=${val(s.e, w, sg, sc)};${arms.map((a) => `if(${a.m!.map(test).join('||')}){${st(a.s, x)}}else `).join('')}{${def ? st(def.s, x) : ''}}}`;
      }
      case 'for': { const g = `v${++tmp}`; return `{let ${g}=0;for(${st(s.init, x).replace(/;$/, '')};${self(s.c, sc)};${st(s.step, x).replace(/;$/, '')}){if(++${g}>70000)$e('The for loop on line ${s.line} never ends.');${st(s.body, x)}}}`; }
      case 'repeat': { const g = `v${++tmp}`; return `for(let ${g}=${amount(s.n, sc)};${g}>0;${g}--){${st(s.body, x)}}`; }
      case 'as': {
        if (s.nb && !x.seq && !x.init && !warned.has(s.line)) { warned.add(s.line); warnings.push({ line: s.line, message: 'Use = here: <= belongs in blocks with a clock.' }); }
        const L = size(s.lhs, sc), R = size(s.rhs, sc), w = Math.max(L.w, R.w); return set(s.lhs, val(s.rhs, w, R.s, sc), w, s.nb, x);
      }
      case 'sys': {
        if (/^\$(display|write|strobe|monitor)$/.test(s.n)) { const f = s.args[0]; const rest = f?.k === 'str' ? s.args.slice(1) : s.args; return `$o(${JSON.stringify(f?.k === 'str' ? f.v : rest.map(() => '%d').join(' '))},[${rest.map((a) => { const z = size(a, sc); return `[${z.w},${z.s && z.w <= 32 ? signed(self(a, sc), z.w) : self(a, sc)}]`; }).join(',')}],${s.n !== '$write'});`; }
        if (/^\$(finish|stop)$/.test(s.n)) return "$e('');"; if (/^\$dump/.test(s.n)) return '';
        return bad(s.line, `${s.n} is not supported here.`);
      }
    }
  }
  const warned = new Set<number>(), ins = new Set<Sig>();

  // ---------------------------------------------------------------- opening out the modules
  function declare(d: Decl, sc: Scope, module: boolean) {
    const t = d.type ? sc.type(d.type) : undefined, z = t ? { w: t.w, lo: t.lo, up: false } : spanOf(d.range, sc, d.kind), sg = t ? t.s : d.s;
    for (const n of d.names) {
      const old = sc.m.get(n.n);
      if (old && isSig(old)) { if (!module || !(old.kind === 'port')) bad(d.line, `${n.n} is declared twice.`); if (old.w !== z.w) bad(d.line, `${n.n} is ${old.w} bits as a port and ${z.w} here.`); old.s ||= sg; if (d.kind !== 'wire') old.kind = d.kind; }
      else if (n.dims.length) { if (n.dims.length > 1) bad(d.line, 'A memory can have one row of words, not a table.'); const r = spanOf(n.dims[0], sc); if (r.w * z.w > 1.2e6) bad(d.line, `${n.n} needs ${r.w * z.w} bits: this chip has about 1.1 million, in its big memories.`); sc.m.set(n.n, make(sc.path + n.n, z.w, sg, d.line, z.lo, 'mem', { n: r.w, lo: r.lo }, z.up)); }
      else sc.m.set(n.n, make(sc.path + n.n, z.w, sg, d.line, z.lo, d.dir ? 'port' : d.kind, undefined, z.up));
    }
  }
  const proc = (kind: Proc['kind'], line: number, what: string, block: boolean, trig: Trigger[], f: (x: Ctx) => string, sc: Scope): Proc => { reads = new Set(); const x: Ctx = { sc, seq: kind === 'seq', writes: new Map(), nb: new Set(), init: kind === 'init' }, js = f(x), p: Proc = { kind, js, reads, writes: x.writes, nb: x.nb, trig, line, what, block }; procs.push(p); return p; };
  const wire = (lhs: E, rhs: E, sc: Scope, line: number) => proc('comb', line, 'assign', false, [], (x) => st({ k: 'as', lhs, rhs, nb: false, line }, x), sc);
  const plain = (e: E | null, sc: Scope): Sig | null => { if (e?.k !== 'id') return null; const x = sc.find(e.n); return x && isSig(x) && !x.mem ? x : null; };
  const later: (() => void)[] = [];

  function build(items: Item[], sc: Scope, over: Map<string, bigint> | null) {
    for (const i of items) if (i.k === 'type') { const z = spanOf(i.range, sc); sc.types.set(i.n, { w: z.w, s: i.s, lo: z.lo }); } else if (i.k === 'param') { const v = over?.get(i.n) ?? cst(i.e, sc), z = i.range ? spanOf(i.range, sc) : i.e.k === 'num' && i.e.w ? { w: i.e.w } : null; sc.m.set(i.n, { c: z ? BigInt.asUintN(z.w, v) : v, w: z?.w ?? Math.max(32, v < 0n ? 32 : v.toString(2).length), s: !z }); } else if (i.k === 'decl') declare(i, sc, true);
    for (const i of items) if (i.k === 'func') {
      const f = new Scope(sc, sc.path), z = spanOf(i.range, sc), own: Sig[] = [], from = sigs.length; for (const a of i.args) declare(a as Decl, f, false); const args = [...f.m.values()] as Sig[]; for (const d of i.decls) declare(d as Decl, f, false); const ret = make(i.n, z.w, i.s, i.line); f.m.set(`${i.n}`, ret); own.push(...sigs.splice(from));
      const js = `f${++tmp}`; sc.m.set(i.n, { fn: i, js, w: z.w, s: i.s, args }); const keep = reads; reads = new Set(); const body = st(i.body, { sc: f, seq: false, writes: new Map(), nb: new Set(), init: true }); for (const r of reads) if (!own.includes(r)) bad(i.line, `The function ${i.n} uses ${r.name}, which is outside it. Pass it in.`); reads = keep;
      funcs.push(`function ${js}(${args.map((a) => a.id).join(',')}){let ${own.filter((s) => !args.includes(s)).map((s) => `${s.id}=${s.w > 32 ? '0n' : 0}`).join(',')};${body}return ${ret.id};}`);
    }
    for (const i of items) switch (i.k) {
      case 'decl': for (const n of (i as Decl).names) if (n.init) { const lhs: E = { k: 'id', n: n.n, line: i.line }, e = n.init; if (i.kind === 'wire' || i.kind === 'tri') later.push(() => { wire(lhs, e, sc, i.line); }); else later.push(() => { proc('init', i.line, 'start value', false, [], (x) => st({ k: 'as', lhs, rhs: e, nb: false, line: i.line }, x), sc); }); } break;
      case 'assign': later.push(() => assign(i, sc)); break;
      case 'initial': later.push(() => { proc('init', i.line, 'initial', true, [], (x) => st(i.body, x), sc); }); break;
      case 'always': later.push(() => {
        if (i.trig === 'comb') { proc('comb', i.line, 'always block', true, [], (x) => st(i.body, x), sc); return; }
        const trig = i.trig.map((t): Trigger => { const e = t.e, b = e.k === 'idx' ? e.a : e, x = b.k === 'id' ? sc.find(b.n) : undefined; if (!x || !isSig(x)) return bad(i.line, b.k === 'id' && !x ? `${b.n} is not declared.` : 'The clock must be a signal, or one bit of one.'); if (e.k !== 'idx' && x.w > 1) return bad(i.line, `${(b as { n: string }).n} is ${x.w} bits wide. Use one bit of it as a clock.`); return { edge: t.edge, sig: x, bit: e.k === 'idx' ? Number(cst(e.i, sc)) - x.lo : 0 }; });
        proc('seq', i.line, 'always block', true, trig, (x) => st(i.body, x), sc);
      }); break;
      case 'genif': build(cst(i.c, sc) ? i.a : i.b, sc, null); break;
      case 'genfor': { let v = cst(i.init, sc), n = 0; for (;;) { const s = new Scope(sc, `${sc.path}${i.name}[${v}].`); s.m.set(i.v, { c: v, w: 32, s: true }); if (!cst(i.c, s)) break; if (++n > 2048) bad(i.line, 'This generate loop makes more than 2048 copies.'); build(i.body, s, null); v = cst(i.step, s); } break; }
      case 'inst': place1(i, sc); break;
    }
  }
  /** `assign pin = on ? value : 1'bz` lets go of a pin: its drive becomes a signal of its own. */
  function assign(i: Extract<Item, { k: 'assign' }>, sc: Scope) {
    const z = (e: E) => e.k === 'num' && !!e.z, port = plain(i.lhs, sc);
    if (i.rhs.k === 'tern' && (z(i.rhs.a) || z(i.rhs.b))) {
      const p = port && ports.find((q) => root(q.sig) === root(port)); if (!p) return bad(i.line, "1'bz only works on an inout pin of the top module.");
      p.en = make(`${p.name} drives`, 1, false, i.line); const s = new Scope(sc, sc.path); s.m.set('$en', p.en); p.sig = make(`${p.name} out`, p.sig.w, false, i.line); s.m.set('$out', p.sig); const on = z(i.rhs.b);
      wire({ k: 'id', n: '$en', line: i.line }, on ? i.rhs.c : { k: 'un', op: '!', a: i.rhs.c }, s, i.line); wire({ k: 'id', n: '$out', line: i.line }, on ? i.rhs.a : i.rhs.b, s, i.line); return;
    }
    const b = plain(i.rhs, sc), a = port; const p = wire(i.lhs, i.rhs, sc, i.line);
    if (a && b && a.w === b.w) same.push([a, b, p]);
  }
  const same: [Sig, Sig, Proc][] = [];
  function place1(i: Extract<Item, { k: 'inst' }>, sc: Scope) {
    if (/^SB_/.test(i.mod)) return chip(i, sc);
    const m = mods.get(i.mod); if (!m) return bad(i.line, `There is no module called ${i.mod}.`);
    if (++depth > 40) bad(i.line, `${i.mod} contains itself.`);
    const s = new Scope(null, `${sc.path}${i.name}.`), names = m.items.filter((x) => x.k === 'param' && !x.local).map((x) => (x as { n: string }).n), over = new Map<string, bigint>();
    i.params.forEach((c, k) => { const n = c.n ?? names[k]; if (!names.includes(n)) bad(i.line, `${i.mod} has no parameter ${n}.`); if (c.e) over.set(n, cst(c.e, sc)); });
    // ports with the same width as what they are joined to are simply that signal
    const early = new Scope(null, s.path); for (const it of m.items) if (it.k === 'param') early.m.set(it.n, { c: over.get(it.n) ?? cst(it.e, early), w: 32, s: true });
    const conn = new Map<string, Conn>(); i.ports.forEach((c, k) => { const n = c.n ?? m.ports[k]; if (!m.ports.includes(n)) bad(i.line, `${i.mod} has no port ${n ?? k + 1}. It has ${m.ports.join(', ')}.`); conn.set(n, c); });
    build(m.items, s, over);
    for (const it of m.items) if (it.k === 'decl' && it.dir) for (const n of it.names) {
      const inner = s.m.get(n.n) as Sig, c = conn.get(n.n), e = c?.e ?? null, outer = plain(e, sc);
      if (!e) { if (it.dir === 'input') warnings.push({ line: i.line, message: `The input ${n.n} of ${i.name} is not connected, so it is 0.` }); continue; }
      if (outer && outer.w === inner.w && root(outer) !== inner) { alias.set(inner, outer); continue; }
      const t = new Scope(sc, sc.path); t.m.set('$in', inner); const id: E = { k: 'id', n: '$in', line: i.line };
      later.push(() => { const a = size(e, sc).w; if (a !== inner.w && !(e.k === 'num' && !e.w)) warnings.push({ line: i.line, message: `The port ${n.n} of ${i.name} is ${inner.w} bits, and what is joined to it is ${a}.` }); if (it.dir === 'input') wire(id, e, t, i.line); else wire(e, id, t, i.line); });
    }
    for (const p of m.ports) if (!s.m.has(p)) bad(m.line, `The port ${p} of ${m.name} is never declared as an input or an output.`);
    depth--;
  }
  /** The parts built into an iCE40 that designs name themselves. */
  function chip(i: Extract<Item, { k: 'inst' }>, sc: Scope) {
    const port = (n: string) => i.ports.find((c) => c.n === n)?.e ?? null, par = (n: string) => { const e = i.params.find((c) => c.n === n)?.e; return e?.k === 'str' ? e.v : e ? String(cst(e, sc)) : ''; }, id = (n: string): E => ({ k: 'id', n, line: i.line });
    const clock = (e: E | null, hz: number) => { const s = plain(e, sc); if (!s) return bad(i.line, `${i.mod} needs a wire for its clock.`); clocks.push({ sig: s, hz }); };
    if (i.mod === 'SB_HFOSC') { const d = { '0b00': 1, '0b01': 2, '0b10': 4, '0b11': 8 }[par('CLKHF_DIV') || '0b00'] ?? 1; clock(port('CLKHF'), 48e6 / d); }
    else if (i.mod === 'SB_LFOSC') clock(port('CLKLF'), 10e3);
    else if (i.mod === 'SB_PLL40_CORE' || i.mod === 'SB_PLL40_PAD') { const r = Number(par('DIVR') || 0), f = Number(par('DIVF') || 0), q2 = Number(par('DIVQ') || 0); clock(port('PLLOUTCORE') ?? port('PLLOUTGLOBAL'), (12e6 * (f + 1)) / ((r + 1) * 2 ** q2)); const l = port('LOCK'); if (l) later.push(() => { wire(l, { k: 'num', w: 1, s: false, v: 1n, x: 0n }, sc, i.line); }); }
    else if (i.mod === 'SB_RGBA_DRV') later.push(() => { for (const k of [0, 1, 2]) { const o = port(`RGB${k}`), v = port(`RGB${k}PWM`), en = port('RGBLEDEN'), on = port('CURREN'); if (!o || !v) continue; let e: E = v; for (const g of [en, on]) if (g) e = { k: 'bin', op: '&&', a: e, b: g }; wire(o, { k: 'un', op: '!', a: e }, sc, i.line); } });
    else if (i.mod === 'SB_IO') { const pin = port('PACKAGE_PIN'), a = port('D_IN_0'), o = port('D_OUT_0'), en = port('OUTPUT_ENABLE'); if (par('PULLUP') === '1' && pin?.k === 'id') pulls.push(pin.n); later.push(() => { if (a && pin) wire(a, pin, sc, i.line); if (o && pin) { if (en) assign({ k: 'assign', lhs: pin, rhs: { k: 'tern', c: en, a: o, b: { k: 'num', w: 1, s: false, v: 0n, x: 1n, z: true } }, line: i.line }, sc); else wire(pin, o, sc, i.line); } }); }
    else if (i.mod === 'SB_GB') { const a = port('USER_SIGNAL_TO_GLOBAL_BUFFER'), o = port('GLOBAL_BUFFER_OUTPUT'); if (a && o) later.push(() => assign({ k: 'assign', lhs: o, rhs: a, line: i.line }, sc)); }
    else bad(i.line, `${i.mod} is not one of the chip's own parts that Kerf knows. It knows SB_HFOSC, SB_LFOSC, SB_PLL40_CORE, SB_RGBA_DRV, SB_IO and SB_GB.`);
    void id;
  }

  // ---------------------------------------------------------------- the top module
  const top = new Scope(null, ''), ports: Port[] = [];
  build(topMod.items, top, null);
  for (const i of topMod.items) if (i.k === 'decl' && i.dir) for (const n of i.names) { const sig = top.m.get(n.n) as Sig; ports.push({ name: n.n, dir: i.dir, sig, line: i.line, ...(i.loc ? { loc: i.loc } : {}) }); }
  for (const p of topMod.ports) if (!ports.some((q) => q.name === p)) bad(topMod.line, `The port ${p} is never declared as an input or an output.`);
  for (const p of ports) if (p.dir === 'input') { ins.add(root(p.sig)); const hz = p.sig.w === 1 ? clockOf(p.name, p.loc) : null; if (hz) clocks.push({ sig: p.sig, hz, pin: p.name }); }
  for (let i = 0; i < later.length; i++) later[i]();
  const nets = new Set(sigs);

  // a wire that only carries another signal's value counts as that signal when it is a clock
  const carried = new Map<Sig, Sig>(); for (const [a, b, p] of same) if (![...procs].some((q) => q !== p && q.writes.has(root(a)))) carried.set(root(a), root(b));
  const source = (s: Sig): Sig => { let r = root(s), n = 0; while (carried.has(r) && n++ < 50) r = root(carried.get(r)!); return r; };
  const clockSigs = new Map(clocks.map((c) => [source(c.sig), c]));

  // ---------------------------------------------------------------- what drives what
  const by = new Map<Sig, Proc[]>(), counter = (s: Sig) => s.kind === 'integer' || s.kind === 'int';
  for (const p of procs) if (p.kind !== 'init') for (const s of p.writes.keys()) (by.get(s) ?? by.set(s, []).get(s)!).push(p);
  for (const [s, list] of by) if (list.length > 1 && !counter(s)) { const all = list.filter((p) => p.writes.get(s) === 'all'); if (all.length || list.filter((p) => p.block).length > 1) { const [a, b] = list; if (a.line === b.line && a.js === b.js) continue; bad(b.line, `${s.name} is set in two places: line ${a.line} and line ${b.line}. In hardware that joins two outputs together. Set it in one block.`); } }
  for (const s of nets) if (!by.has(s) && [...procs].some((p) => p.kind !== 'init' && p.reads.has(s)) && !ins.has(s) && !clockSigs.has(s) && s.kind !== 'mem' && !procs.some((p) => p.kind === 'init' && p.writes.has(s)) && alias.get(s) === undefined && !ports.some((p) => p.dir === 'inout' && root(p.sig) === s)) warnings.push({ line: s.line, message: `${s.name} is read but nothing sets it, so it stays 0.` });
  for (const p of ports) if (p.dir === 'output' && !by.has(root(p.sig)) && !ins.has(root(p.sig)) && !procs.some((q) => q.writes.has(root(p.sig)))) warnings.push({ line: p.line, message: `The output ${p.name} is never set.` });

  // ---------------------------------------------------------------- the order logic settles in
  const comb = procs.filter((p) => p.kind === 'comb'), seq = procs.filter((p) => p.kind === 'seq'), init = procs.filter((p) => p.kind === 'init');
  const index = new Map<Proc, number>(), low = new Map<Proc, number>(), stack: Proc[] = [], groups: Proc[][] = []; let order = 0;
  const visit = (p: Proc) => { index.set(p, order); low.set(p, order++); stack.push(p); for (const s of p.reads) if (!(counter(s) && p.writes.has(s))) for (const q of by.get(s) ?? []) { if (q.kind !== 'comb' || (q === p && p.block)) continue; if (!index.has(q)) { visit(q); low.set(p, Math.min(low.get(p)!, low.get(q)!)); } else if (stack.includes(q)) low.set(p, Math.min(low.get(p)!, index.get(q)!)); } if (low.get(p) === index.get(p)) { const g: Proc[] = []; let q: Proc; do { q = stack.pop()!; g.push(q); } while (q !== p); groups.push(g.reverse()); } };
  for (const p of comb) if (!index.has(p)) visit(p);
  const settle = groups.map((g) => { const loop = g.length > 1 || [...g[0].writes.keys()].some((s) => g[0].reads.has(s) && !g[0].block), js = g.map((p) => p.js).join('\n'); if (!loop) return js; const w = [...new Set(g.flatMap((p) => [...p.writes.keys()]))].filter((s) => !s.mem), k = `v${++tmp}`; return `{let ${k}=0,${w.map((s) => `o${s.id}`).join(',')};do{${w.map((s) => `o${s.id}=${s.id};`).join('')}${js}}while((${w.map((s) => `o${s.id}!==${s.id}`).join('||')})&&++${k}<400);if(${k}>=400)$e('The logic on line ${g[0].line} feeds back into itself without a clock, so it never settles. Put a register (always @(posedge clk)) in the loop.');}`; }).join('\n');

  // ---------------------------------------------------------------- clocks and edges
  const trigs = new Map<string, { t: Trigger; src: Sig; key: string }>(), keyOf = (t: Trigger) => `${source(t.sig).id}_${t.bit}`;
  for (const p of seq) for (const t of p.trig) { const src2 = source(t.sig); if (!clockSigs.has(src2)) trigs.set(keyOf(t), { t, src: src2, key: keyOf(t) }); }
  if (seq.length && !clocks.length) { const p = seq[0], n = p.trig[0].sig.name; const free = ports.find((q) => q.dir === 'input' && root(q.sig) === source(p.trig[0].sig)); if (free && /cl(oc)?k/i.test(n)) bad(p.line, `${n} is not on the board's clock. Call the port clk, or put it on pin 20.`); }
  const group = (list: Proc[]) => { const nb = [...new Set(list.flatMap((p) => [...p.nb]))], q = list.some((p) => p.js.includes('$q.push')); return `${nb.map((s) => `n${s.id}=${s.id};`).join('')}${list.map((p) => p.js).join('\n')}${nb.map((s) => `${s.id}=n${s.id};`).join('')}${q ? '$c();' : ''}`; };
  // blocks that wake on other signals than a clock pin: slower clocks made inside, and resets
  const late = [...trigs.values()], waits = seq.filter((p) => p.trig.some((t) => trigs.has(keyOf(t))));
  const now = (x: { src: Sig; t: Trigger }) => (x.src.w === 1 ? x.src.id : x.src.w <= 32 ? `(${x.src.id}>>>${x.t.bit}&1)` : `Number(${x.src.id}>>${x.t.bit}n&1n)`);
  const allNb = [...new Set(waits.flatMap((p) => [...p.nb]))];
  const ripple = late.length ? `function ripple(){let k=0;for(;;){${late.map((x) => `const c${x.key}=${now(x)},r${x.key}=c${x.key}&&!p${x.key},f${x.key}=!c${x.key}&&p${x.key};`).join('')}if(!(${late.map((x) => `r${x.key}||f${x.key}`).join('||')}))return;if(++k>2000)$e('A clock made inside the design drives itself, so it never settles.');${late.map((x) => `p${x.key}=c${x.key};`).join('')}${allNb.map((s) => `n${s.id}=${s.id};`).join('')}${waits.map((p) => `if(${p.trig.filter((t) => trigs.has(keyOf(t))).map((t) => `${t.edge === 'pos' ? 'r' : 'f'}${keyOf(t)}`).join('||')}){${p.js}}`).join('')}${allNb.map((s) => `${s.id}=n${s.id};`).join('')}$c();comb();}}` : 'function ripple(){}';
  const outs = ports.filter((p) => p.dir !== 'input'), pads: { port: Port; bit: number }[] = outs.flatMap((p) => Array.from({ length: p.sig.w }, (_, b) => ({ port: p, bit: b })));
  const padJs = (o: { port: Port; bit: number }) => { const s = p2(o.port.sig); return s.w === 1 ? s.id : s.w <= 32 ? `(${s.id}>>>${o.bit}&1)` : `Number(${s.id}>>${o.bit}n&1n)`; }; const p2 = (s: Sig) => root(s);
  const look = pads.map((o, k) => `{const q=${padJs(o)}${o.port.en ? `|${root(o.port.en).id}<<1` : ''};if(q!==w${k}){w${k}=q;if($h(${k},q,c))x=1;}}`).join('');
  const readClock = (s: Sig) => comb.some((p) => p.reads.has(s)) || seq.some((p) => p.reads.has(s)) || late.some((x) => x.src === s) || ports.some((p) => p.dir !== 'input' && root(p.sig) === s);
  const runs = clocks.map((c, k) => {
    const s = root(c.sig), set2 = source(c.sig), mine = seq.filter((p) => p.trig.some((t) => t.edge === 'pos' && source(t.sig) === set2)), fall = seq.filter((p) => p.trig.some((t) => t.edge === 'neg' && source(t.sig) === set2)), whole = fall.length > 0 || readClock(s) || readClock(set2);
    return `function run${k}(n){let c=0,x=0;while(c<n){c++;${whole ? `${s.id}=1;` : ''}${group(mine)}comb();${late.length ? 'ripple();' : ''}${look}${whole ? `${s.id}=0;${group(fall)}comb();${late.length ? 'ripple();' : ''}${look}` : ''}if(x)return c;}return c;}`;
  });
  const vars = [...nets].filter((s) => !alias.has(s)), nbs = [...new Set(seq.flatMap((p) => [...p.nb]))];
  const helpers = `const $q=[];function $c(){for(let i=0;i<$q.length;i+=3){const a=$q[i+1];if(a>=0&&a<$q[i].length)$q[i][a]=$q[i+2];}$q.length=0;}
const $b=(v,i,m)=>i<0||i>31?0:(v>>>i&m)>>>0,$B=(v,i)=>i<0?0n:v>>BigInt(i),$l=(v,n)=>n>31||n<0?0:v<<n,$r=(v,n)=>n>31||n<0?0:v>>>n,$L=(v,n,w)=>n>=w?0n:BigInt.asUintN(w,v<<BigInt(n)),$d=(a,b,m)=>b?(m?a%b:Math.trunc(a/b)):(m?a:-1),$D=(a,b,m)=>b?(m?a%b:a/b):(m?a:-1n),$p=(v)=>{if(typeof v==='bigint'){let n=0;while(v){n^=Number(v&1n);v>>=1n;}return n;}v^=v>>>16;v^=v>>>8;v^=v>>>4;v^=v>>>2;v^=v>>>1;return v&1;},$s=(o,i,m,v,f)=>i<0||i>31?o:((o&~(m<<i))|((v&m)<<i&f))>>>0,$S=(o,i,n,v,w)=>{if(i<0||i>=w)return o;const m=((1n<<BigInt(n))-1n)<<BigInt(i);return BigInt.asUintN(w,(o&~m)|(BigInt(v)<<BigInt(i)&m));};`;
  const js = `${helpers}
let ${['$z=0', ...vars.map((s) => `${s.id}=${s.mem ? (s.w <= 32 ? `new ${s.w <= 8 ? 'Uint8Array' : s.w <= 16 ? 'Uint16Array' : 'Uint32Array'}(${s.mem.n})` : `new Array(${s.mem.n}).fill(0n)`) : s.w > 32 ? '0n' : 0}`), ...nbs.map((s) => `n${s.id}=${s.w > 32 ? '0n' : 0}`), ...late.map((x) => `p${x.key}=0`), ...pads.map((_, k) => `w${k}=-1`)].join(',')};
${funcs.join('\n')}
function comb(){${settle}}
${ripple}
${runs.join('\n')}
return {start(){${init.map((p) => p.js).join('\n')}$c();comb();${late.map((x) => `p${x.key}=${now(x)};`).join('')}const c=0;let x=0;${look}},settle(){comb();${late.length ? 'ripple();' : ''}const c=0;let x=0;${look}},runs:[${runs.map((_, k) => `run${k}`).join(',')}],set:{${ports.filter((p) => p.dir !== 'output').map((p) => { const s = top.m.get(p.name) as Sig, r = root(s); return `${JSON.stringify(p.name)}:(b,v)=>{${r.w > 32 ? `${r.id}=$S(${r.id},b,1,v,${r.w})` : `${r.id}=$s(${r.id},b,1,v,${maskN(r.w)})`}}`; }).join(',')}},get:{${vars.filter((s) => !s.mem).map((s) => `${JSON.stringify(s.name)}:()=>${s.id}`).join(',')}}};`;
  const ffs = nbs.reduce((n, s) => n + s.w, 0), mem = vars.reduce((n, s) => n + (s.mem ? s.mem.n * s.w : 0), 0);
  return { top: topMod.name, ports, clocks, js, pulls, warnings: warnings.filter((w, i) => warnings.findIndex((x) => x.line === w.line && x.message === w.message) === i), cells: { luts: 0, ffs, bits: mem } };
}
export const padsOf = (d: Design): { port: Port; bit: number }[] => d.ports.filter((p) => p.dir !== 'input').flatMap((p) => Array.from({ length: p.sig.w }, (_, b) => ({ port: p, bit: b })));
