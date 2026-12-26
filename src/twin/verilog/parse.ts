/** Reads the part of Verilog (and a little SystemVerilog) that an FPGA can be made from. */
export class VerilogError extends Error { constructor(readonly line: number, message: string) { super(message); } }

export type E =
  | { k: 'num'; w: number | null; s: boolean; v: bigint; x: bigint; z?: boolean; fill?: boolean }
  | { k: 'str'; v: string }
  | { k: 'id'; n: string; line: number }
  | { k: 'idx'; a: E; i: E; line: number }
  | { k: 'rng'; a: E; m: E; l: E; mode: ':' | '+:' | '-:'; line: number }
  | { k: 'cat'; items: E[]; rep?: E }
  | { k: 'un'; op: string; a: E }
  | { k: 'bin'; op: string; a: E; b: E }
  | { k: 'tern'; c: E; a: E; b: E }
  | { k: 'call'; n: string; args: E[]; line: number };
export type S =
  | { k: 'blk'; body: S[]; decls: Item[] }
  | { k: 'if'; c: E; a: S; b?: S; line: number }
  | { k: 'case'; kind: string; e: E; items: { m: E[] | null; s: S }[]; line: number }
  | { k: 'for'; init: S; c: E; step: S; body: S; line: number }
  | { k: 'repeat'; n: E; body: S; line: number }
  | { k: 'as'; lhs: E; rhs: E; nb: boolean; line: number }
  | { k: 'sys'; n: string; args: E[]; line: number }
  | { k: 'nop' };
export type Range = { m: E; l: E } | null;
export type Trig = 'comb' | { edge: 'pos' | 'neg'; e: E }[];
export type Item =
  | { k: 'decl'; kind: string; dir?: 'input' | 'output' | 'inout'; s: boolean; range: Range; type?: string; names: { n: string; dims: Range[]; init?: E }[]; line: number; loc?: string }
  | { k: 'param'; n: string; e: E; local: boolean; range: Range; line: number }
  | { k: 'assign'; lhs: E; rhs: E; line: number }
  | { k: 'always'; trig: Trig; body: S; line: number }
  | { k: 'initial'; body: S; line: number }
  | { k: 'inst'; mod: string; name: string; params: Conn[]; ports: Conn[]; line: number }
  | { k: 'genfor'; v: string; init: E; c: E; step: E; body: Item[]; name: string; line: number }
  | { k: 'genif'; c: E; a: Item[]; b: Item[]; line: number }
  | { k: 'func'; n: string; s: boolean; range: Range; args: Item[]; decls: Item[]; body: S; line: number }
  | { k: 'type'; n: string; s: boolean; range: Range };
export interface Conn { n?: string; e: E | null }
export interface Module { name: string; ports: string[]; items: Item[]; line: number }

interface Tok { t: 'id' | 'num' | 'str' | 'op' | 'sys' | 'attr' | 'end'; v: string; line: number; num?: Extract<E, { k: 'num' }> }
const OPS = ['<<<=', '>>>=', '<<<', '>>>', '===', '!==', '==?', '<<=', '>>=', '&&', '||', '==', '!=', '<=', '>=', '<<', '>>', '~&', '~|', '~^', '^~', '**', '+:', '-:', '::', '++', '--', '+=', '-=', '*=', '|=', '&=', '^=', '->'];

function lex(src: string): Tok[] {
  const out: Tok[] = [], defs = new Map<string, Tok[]>(), on: boolean[] = [];
  let i = 0, line = 1;
  const number = (s: string, at: number): Extract<E, { k: 'num' }> => {
    const m = /^(?:(\d[\d_]*)?\s*)'([sS]?)([bodhBODH])\s*([\da-fA-FxXzZ?_]+)$/.exec(s);
    if (!m) return { k: 'num', w: null, s: true, v: BigInt(s.replace(/_/g, '')), x: 0n };
    const w = m[1] ? Number(m[1].replace(/_/g, '')) : null, base = m[3].toLowerCase(), digits = m[4].replace(/_/g, '').toLowerCase(), bits = { b: 1n, o: 3n, h: 4n }[base];
    if (w === 0) throw new VerilogError(at, `${s} is 0 bits wide.`);
    let v = 0n, x = 0n, z = false;
    if (bits === undefined) { if (/[a-fxz?]/.test(digits)) { if (!/^[xz?]$/.test(digits)) throw new VerilogError(at, `${s} is not a decimal number.`); x = (1n << BigInt(w ?? 32)) - 1n; z = digits !== 'x'; } else v = BigInt(digits); }
    else for (const c of digits) { v <<= bits; x <<= bits; if (/[xz?]/.test(c)) { x |= (1n << bits) - 1n; if (c !== 'x') z = true; } else { const d = BigInt(parseInt(c, 16)); if (d >= 1n << bits) throw new VerilogError(at, `${s} has a digit that does not belong in it: ${c}.`); v |= d; } }
    if (w !== null) { const mask = (1n << BigInt(w)) - 1n; if (z && /^[xz?]$/.test(digits)) x = mask; v &= mask; x &= mask; }
    return { k: 'num', w, s: !!m[2], v, x, ...(z ? { z } : {}) };
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i); if (e < 0) throw new VerilogError(line, 'This comment is never closed with */.'); line += src.slice(i, e).split('\n').length - 1; i = e + 2; continue; }
    if (c === '`') {
      const m = /^`(\w+)/.exec(src.slice(i, i + 80)); if (!m) throw new VerilogError(line, 'A ` needs a name after it.');
      const rest = () => { let e = src.indexOf('\n', i); if (e < 0) e = src.length; const s = src.slice(i, e); i = e; return s.replace(/\/\/.*/, '').trim(); };
      i += m[0].length;
      if (m[1] === 'ifdef' || m[1] === 'ifndef') { const n = rest(); on.push(defs.has(n) === (m[1] === 'ifdef')); continue; }
      if (m[1] === 'else') { on.push(!on.pop()); continue; } if (m[1] === 'endif') { on.pop(); continue; }
      if (on.includes(false)) continue;
      if (m[1] === 'define') { const d = /^(\w+)(\()?\s*(.*)$/.exec(rest()); if (!d) throw new VerilogError(line, '`define needs a name.'); if (d[2]) throw new VerilogError(line, '`define with arguments is not supported. Use a function or a parameter.'); defs.set(d[1], lex(d[3]).slice(0, -1)); continue; }
      if (m[1] === 'include') throw new VerilogError(line, '`include is not supported: put every module in this one file.');
      if (/^(timescale|default_nettype|resetall|undef)$/.test(m[1])) { rest(); continue; }
      const d = defs.get(m[1]); if (!d) throw new VerilogError(line, `\`${m[1]} is not defined.`);
      for (const t of d) out.push({ ...t, line }); continue;
    }
    if (on.includes(false)) { i++; continue; }
    const at = src.slice(i, i + 200); let m: RegExpExecArray | null;
    if ((m = /^\(\*\s*\)/.exec(at))) { for (const v of '(*)') out.push({ t: 'op', v, line }); i += m[0].length; continue; }
    if ((m = /^\(\*([^)]*?)\*\)/.exec(at))) { out.push({ t: 'attr', v: m[1], line }); i += m[0].length; continue; }
    if ((m = /^"((?:[^"\\\n]|\\.)*)"/.exec(src.slice(i, i + 2000)))) { out.push({ t: 'str', v: m[1].replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\(.)/g, '$1'), line }); i += m[0].length; continue; }
    if ((m = /^(?:\d[\d_]*\s*)?'[sS]?[bodhBODH]\s*[\da-fA-FxXzZ?_]+/.exec(at)) || (m = /^\d[\d_]*/.exec(at))) { if (/^\d[\d_]*\.\d/.test(at)) throw new VerilogError(line, 'An FPGA has no fractional numbers. Use whole numbers.'); out.push({ t: 'num', v: m[0], line, num: number(m[0], line) }); i += m[0].length; continue; }
    if ((m = /^'([01])/.exec(at))) { out.push({ t: 'num', v: m[0], line, num: { k: 'num', w: 1, s: false, v: BigInt(m[1]), x: 0n, fill: true } }); i += m[0].length; continue; }
    if ((m = /^\$\w+/.exec(at))) { out.push({ t: 'sys', v: m[0], line }); i += m[0].length; continue; }
    if ((m = /^[A-Za-z_][\w$]*/.exec(at)) || (m = /^\\(\S+)/.exec(at))) { out.push({ t: 'id', v: m[1] ?? m[0], line }); i += m[0].length; continue; }
    const op = OPS.find((o) => src.startsWith(o, i)) ?? c;
    if (!/^[-+*/%&|^~!<>=?:;,.()[\]{}@#']/.test(op)) throw new VerilogError(line, `There is a character here that Verilog does not use: ${c}`);
    out.push({ t: 'op', v: op, line }); i += op.length;
  }
  out.push({ t: 'end', v: 'the end of the file', line });
  return out;
}

const PREC: Record<string, number> = { '||': 1, '&&': 2, '|': 3, '^': 4, '~^': 4, '^~': 4, '&': 5, '==': 6, '!=': 6, '===': 6, '!==': 6, '==?': 6, '<': 7, '<=': 7, '>': 7, '>=': 7, '<<': 8, '>>': 8, '<<<': 8, '>>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10, '**': 11 };
const KINDS = new Set(['wire', 'reg', 'logic', 'bit', 'integer', 'int', 'byte', 'tri']);
const WORDS = new Set(['module', 'endmodule', 'begin', 'end', 'if', 'else', 'case', 'casez', 'casex', 'endcase', 'default', 'for', 'always', 'always_ff', 'always_comb', 'always_latch', 'assign', 'initial', 'input', 'output', 'inout', 'parameter', 'localparam', 'function', 'endfunction', 'generate', 'endgenerate', 'genvar', 'posedge', 'negedge', 'signed', 'unsigned', 'typedef', 'enum', 'task', 'endtask', 'or', ...KINDS]);

export function parseVerilog(src: string): Module[] {
  const toks = lex(src), types = new Set<string>(); let p = 0, blocks = 0;
  const at = (v: string, k = 0) => toks[p + k].v === v && toks[p + k].t !== 'str', line = () => toks[p].line;
  const fail = (msg: string, l = line()): never => { throw new VerilogError(l, msg); };
  const eat = (v: string) => (at(v) ? (p++, true) : false);
  const need = (v: string, why = '') => { if (!eat(v)) { const prev = toks[p - 1] ?? toks[p]; fail(`${v} is missing ${prev.line < line() ? `at the end of this line` : `before ${toks[p].v}`}${why}.`, prev.line < line() ? prev.line : line()); } };
  const name = (what = 'a name') => { const t = toks[p]; if (t.t !== 'id' || WORDS.has(t.v)) fail(`${what[0].toUpperCase()}${what.slice(1)} should be here, not ${t.v}.`); p++; return t.v; };

  function primary(): E {
    const t = toks[p];
    if (t.t === 'num') { p++; return t.num!; }
    if (t.t === 'str') { p++; return { k: 'str', v: t.v }; }
    if (t.t === 'sys') { p++; const args: E[] = []; if (eat('(')) { if (!at(')')) do args.push(expr()); while (eat(',')); need(')'); } return { k: 'call', n: t.v, args, line: t.line }; }
    if (eat('(')) { const e = expr(); need(')'); return e; }
    if (eat('{')) {
      const first = expr();
      if (at('{')) { p++; const items = [expr()]; while (eat(',')) items.push(expr()); need('}'); need('}'); return { k: 'cat', items, rep: first }; }
      const items = [first]; while (eat(',')) items.push(expr()); need('}'); return { k: 'cat', items };
    }
    if (t.t === 'id' && !WORDS.has(t.v)) {
      p++; let e: E = { k: 'id', n: t.v, line: t.line };
      if (at('.') && toks[p + 1].t === 'id') fail(`Reaching inside ${t.v} with a dot is not supported. Bring the signal out through a port.`);
      if (at('(')) { p++; const args: E[] = []; if (!at(')')) do args.push(expr()); while (eat(',')); need(')'); return { k: 'call', n: t.v, args, line: t.line }; }
      while (at('[')) { p++; const a = expr(); const mode = at(':') ? ':' : at('+:') ? '+:' : at('-:') ? '-:' : null; if (mode) { p++; const b = expr(); need(']'); e = { k: 'rng', a: e, m: a, l: b, mode, line: t.line }; } else { need(']'); e = { k: 'idx', a: e, i: a, line: t.line }; } }
      return e;
    }
    return fail(t.v === '#' ? 'Delays (#) are only for test benches: an FPGA cannot wait by itself. Count clock cycles instead.' : `A value should be here, not ${t.v}.`);
  }
  function unary(): E { const t = toks[p]; if (t.t === 'op' && /^([-+!~&|^]|~&|~\||~\^|\^~)$/.test(t.v)) { p++; const a = unary(); return t.v === '+' ? a : { k: 'un', op: t.v === '^~' ? '~^' : t.v, a }; } return primary(); }
  function binary(min: number): E { let a = unary(); for (;;) { const t = toks[p], q = t.t === 'op' ? PREC[t.v] : undefined; if (!q || q < min) return a; p++; const b = binary(q + 1); a = { k: 'bin', op: t.v === '===' || t.v === '==?' ? '==' : t.v === '!==' ? '!=' : t.v === '^~' ? '~^' : t.v, a, b }; } }
  function expr(): E { const c = binary(1); if (!eat('?')) return c; const a = expr(); need(':'); return { k: 'tern', c, a, b: expr() }; }
  const range = (): Range => { if (!eat('[')) return null; const m = expr(); if (!eat(':')) { need(']'); return { m: { k: 'num', w: null, s: true, v: 0n, x: 0n }, l: { k: 'bin', op: '-', a: m, b: { k: 'num', w: null, s: true, v: 1n, x: 0n } } }; } const l = expr(); need(']'); return { m, l }; };

  function lvalue(): E { if (at('{')) { p++; const items = [lvalue()]; while (eat(',')) items.push(lvalue()); need('}'); return { k: 'cat', items }; } const e = primary(); if (e.k !== 'id' && e.k !== 'idx' && e.k !== 'rng') fail('This cannot be given a value.'); return e; }
  function setting(): S {
    const l = line();
    if (eat('++') || eat('--')) { const op = toks[p - 1].v[0], a = lvalue(); return { k: 'as', lhs: a, rhs: { k: 'bin', op, a, b: one }, nb: false, line: l }; }
    const lhs = lvalue(), t = toks[p]; p++;
    if (t.v === '++' || t.v === '--') return { k: 'as', lhs, rhs: { k: 'bin', op: t.v[0], a: lhs, b: one }, nb: false, line: l };
    if (/^(\+|-|\*|\||&|\^|<<|>>|<<<|>>>)=$/.test(t.v)) return { k: 'as', lhs, rhs: { k: 'bin', op: t.v.slice(0, -1), a: lhs, b: expr() }, nb: false, line: l };
    if (t.v !== '=' && t.v !== '<=') fail(`= or <= should be here, not ${t.v}.`, t.line);
    if (at('#')) fail('Delays (#) are only for test benches: an FPGA cannot wait by itself. Count clock cycles instead.');
    return { k: 'as', lhs, rhs: expr(), nb: t.v === '<=', line: l };
  }
  const one: E = { k: 'num', w: null, s: true, v: 1n, x: 0n };
  function stmt(): S {
    const l = line(), t = toks[p];
    while (toks[p].t === 'attr') p++;
    if (eat(';')) return { k: 'nop' };
    if (eat('begin')) { if (eat(':')) name(); const body: S[] = [], decls: Item[] = []; while (!at('end')) { if (toks[p].t === 'end') fail('This begin has no end.', l); if (KINDS.has(toks[p].v) || types.has(toks[p].v)) decls.push(...decl()); else body.push(stmt()); } p++; if (eat(':')) name(); return { k: 'blk', body, decls }; }
    if (at('unique') || at('priority')) p++;
    if (eat('if')) { need('('); const c = expr(); need(')'); const a = stmt(), b = eat('else') ? stmt() : undefined; return { k: 'if', c, a, ...(b ? { b } : {}), line: l }; }
    if (at('case') || at('casez') || at('casex')) {
      const kind = toks[p++].v; need('('); const e = expr(); need(')'); const items: { m: E[] | null; s: S }[] = [];
      while (toks[p].t === 'attr') p++;
      while (!eat('endcase')) { if (toks[p].t === 'end' || at('endmodule')) fail(`This ${kind} has no endcase.`, l); if (eat('default')) { eat(':'); items.push({ m: null, s: stmt() }); } else { const m = [expr()]; while (eat(',')) m.push(expr()); need(':'); items.push({ m, s: stmt() }); } }
      return { k: 'case', kind, e, items, line: l };
    }
    if (eat('for')) { need('('); const decls: Item[] = []; if (KINDS.has(toks[p].v)) { const kind = toks[p++].v, n = toks[p].v; decls.push({ k: 'decl', kind, s: true, range: null, names: [{ n, dims: [] }], line: l }); } const init = setting(); need(';'); const c = expr(); need(';'); const step = setting(); need(')'); const loop: S = { k: 'for', init, c, step, body: stmt(), line: l }; return decls.length ? { k: 'blk', decls, body: [loop] } : loop; }
    if (eat('repeat')) { need('('); const n = expr(); need(')'); return { k: 'repeat', n, body: stmt(), line: l }; }
    if (at('while') || at('forever') || at('wait') || at('fork')) fail(`${t.v} cannot be made in an FPGA. Use a clocked always block that counts.`);
    if (at('#')) fail('Delays (#) are only for test benches: an FPGA cannot wait by itself. Count clock cycles instead.');
    if (t.t === 'sys') { p++; const args: E[] = []; if (eat('(')) { if (!at(')')) do args.push(expr()); while (eat(',')); need(')'); } need(';'); return { k: 'sys', n: t.v, args, line: l }; }
    if (at('end') || at('endmodule') || at('else')) fail(`${t.v} has nothing to go with here.`);
    const s = setting(); need(';'); return s;
  }
  function decl(dir?: 'input' | 'output' | 'inout', loc?: string): Extract<Item, { k: 'decl' }>[] {
    const l = line(); let kind = 'wire', type: string | undefined;
    if (KINDS.has(toks[p].v)) kind = toks[p++].v; else if (types.has(toks[p].v) && toks[p + 1].t === 'id') type = toks[p++].v;
    if (dir && KINDS.has(toks[p].v)) kind = toks[p++].v;
    const s = eat('signed') || (eat('unsigned'), kind === 'integer' || kind === 'int' || kind === 'byte'), r = range(), names: { n: string; dims: Range[]; init?: E }[] = [];
    do { if (dir && (['input', 'output', 'inout'].includes(toks[p].v) || toks[p].t === 'attr')) { p--; break; } const n = name(), dims: Range[] = []; while (at('[')) dims.push(range()); names.push({ n, dims, ...(eat('=') ? { init: expr() } : {}) }); } while (eat(','));
    if (!inPorts) need(';');
    return [{ k: 'decl', kind, ...(dir ? { dir } : {}), s, range: r, ...(type ? { type } : {}), names, line: l, ...(loc ? { loc } : {}) }];
  }
  let inPorts = false;
  function params(local: boolean, out: Item[], end: string) { do { if (at('parameter') || at('localparam')) p++; const l = line(); if (KINDS.has(toks[p].v)) p++; eat('signed'); const r = range(), n = name(); need('='); out.push({ k: 'param', n, e: expr(), local, range: r, line: l }); } while (eat(',')); if (end) need(end); }
  const loc = (): string | undefined => { let v: string | undefined; while (toks[p].t === 'attr') { const m = /\b(?:LOC|PIN|loc|pin)\s*=\s*"?([\w]+)"?/.exec(toks[p++].v); if (m) v = m[1]; } return v; };
  function conns(): Conn[] { const out: Conn[] = []; need('('); if (!at(')')) do { while (toks[p].t === 'attr') p++; if (at('.') && toks[p + 1].v === '*') fail('.* is not supported: name each port.'); if (eat('.')) { const n = name('a port'); if (eat('(')) { out.push({ n, e: at(')') ? null : expr() }); need(')'); } else out.push({ n, e: { k: 'id', n, line: line() } }); } else out.push({ e: at(',') || at(')') ? null : expr() }); } while (eat(',')); need(')'); return out; }
  const block = (): { items: Item[]; name: string } => { const items: Item[] = []; let n = `g${++blocks}`; if (eat('begin')) { if (eat(':')) n = name(); while (!eat('end')) { if (toks[p].t === 'end') fail('This begin has no end.'); item(items); } if (eat(':')) name(); } else item(items); return { items, name: n }; };

  function item(out: Item[]) {
    const pin = loc(), l = line(), t = toks[p];
    if (eat(';')) return;
    if (at('input') || at('output') || at('inout')) { p++; out.push(...decl(t.v as 'input', pin)); return; }
    if (KINDS.has(t.v) || (types.has(t.v) && toks[p + 1].t === 'id')) { out.push(...decl(undefined, pin)); return; }
    if (at('parameter') || at('localparam')) { const local = t.v === 'localparam'; p++; params(local, out, ';'); return; }
    if (eat('genvar')) { do name(); while (eat(',')); need(';'); return; }
    if (eat('generate')) { while (!eat('endgenerate')) { if (toks[p].t === 'end') fail('This generate has no endgenerate.', l); item(out); } return; }
    if (eat('for')) { need('('); eat('genvar'); const v = name(); need('='); const init = expr(); need(';'); const c = expr(); need(';'); const s = setting(); need(')'); const b = block(); out.push({ k: 'genfor', v, init, c, step: (s as Extract<S, { k: 'as' }>).rhs, body: b.items, name: b.name, line: l }); return; }
    if (eat('if')) { need('('); const c = expr(); need(')'); const a = block().items, b = eat('else') ? block().items : []; out.push({ k: 'genif', c, a, b, line: l }); return; }
    if (eat('assign')) { if (at('#')) fail('Delays (#) are only for test benches.'); do { const lhs = lvalue(); need('='); out.push({ k: 'assign', lhs, rhs: expr(), line: l }); } while (eat(',')); need(';'); return; }
    if (eat('initial')) { out.push({ k: 'initial', body: stmt(), line: l }); return; }
    if (eat('always_comb') || eat('always_latch')) { out.push({ k: 'always', trig: 'comb', body: stmt(), line: l }); return; }
    if (at('always') || at('always_ff')) {
      p++; if (at('#')) fail('always #... makes a clock for a test bench. On the board the clock comes in on a pin: add a port called clk.');
      need('@', ': an always block needs @(posedge clk) or @(*)'); let trig: Trig = 'comb';
      if (eat('*')) { /* every signal it reads */ } else { need('('); if (eat('*')) need(')'); else { const list: { edge: 'pos' | 'neg'; e: E }[] = []; let plain = false; do { if (eat('posedge')) list.push({ edge: 'pos', e: expr() }); else if (eat('negedge')) list.push({ edge: 'neg', e: expr() }); else { expr(); plain = true; } } while (eat('or') || eat(',')); need(')'); if (plain && list.length) fail('This always block mixes clock edges with plain signals. Use one or the other.', l); if (list.length) trig = list; } }
      out.push({ k: 'always', trig, body: stmt(), line: l }); return;
    }
    if (eat('typedef')) {
      if (!eat('enum')) fail('Only typedef enum is supported here.');
      let r: Range = null, s = false; if (KINDS.has(toks[p].v)) { const k = toks[p++].v; s = eat('signed'); r = range(); if (!r && (k === 'int' || k === 'integer')) r = { m: num(31), l: num(0) }; } else r = { m: num(31), l: num(0) };
      need('{'); let last: E | null = null; do { const n = name(); const e: E = eat('=') ? expr() : last ? { k: 'bin', op: '+', a: last, b: one } : num(0); out.push({ k: 'param', n, e, local: true, range: r, line: l }); last = { k: 'id', n, line: l }; } while (eat(',')); need('}'); const n = name(); types.add(n); need(';'); out.push({ k: 'type', n, s, range: r }); return;
    }
    if (eat('function')) {
      eat('automatic'); if (KINDS.has(toks[p].v)) p++; const s = eat('signed'), r = range(), n = name('a function name'), args: Item[] = [], decls: Item[] = [], body: S[] = [];
      if (eat('(')) { inPorts = true; if (!at(')')) do { need('input'); args.push(...decl('input')); if (at(',')) continue; } while (eat(',')); inPorts = false; need(')'); } need(';');
      while (!eat('endfunction')) { if (toks[p].t === 'end') fail('This function has no endfunction.', l); if (eat('input')) args.push(...decl('input')); else if (KINDS.has(toks[p].v)) decls.push(...decl()); else body.push(stmt()); } if (eat(':')) name();
      out.push({ k: 'func', n, s, range: r, args, decls, body: { k: 'blk', body, decls: [] }, line: l }); return;
    }
    if (at('task') || at('specify') || at('primitive') || at('interface') || at('package') || at('import') || at('class')) fail(`${t.v} is not supported here.`);
    if (t.t === 'id' && !WORDS.has(t.v)) {
      const mod = name(); if (at('=') || at('<=') || at('[')) fail('A value can only be set in an assign or an always block.', l);
      let ps: Conn[] = []; if (eat('#')) ps = conns();
      do { const n = at('(') ? `u${++blocks}` : name('a name for this copy of the module'); if (at('[')) fail('Rows of modules are not supported. Use a generate for loop.'); out.push({ k: 'inst', mod, name: n, params: ps, ports: conns(), line: l }); } while (eat(',')); need(';'); return;
    }
    fail(t.v === 'endmodule' || t.v === 'end' ? `${t.v} has nothing to go with here.` : `${t.v} cannot be here, outside an always block.`);
  }
  const num = (v: number): E => ({ k: 'num', w: null, s: true, v: BigInt(v), x: 0n });

  const out: Module[] = [];
  while (toks[p].t !== 'end') {
    while (toks[p].t === 'attr') p++;
    const l = line(); if (!eat('module')) { if (at('typedef') || at('localparam') || at('parameter')) fail('Put this inside a module.'); fail(`module should be here, not ${toks[p].v}.`); }
    const mod: Module = { name: name('the module\'s name'), ports: [], items: [], line: l };
    if (eat('#')) { need('('); if (!at(')')) params(false, mod.items, ''); need(')'); }
    if (eat('(')) {
      inPorts = true; let last: Extract<Item, { k: 'decl' }> | null = null;
      if (!at(')')) do { const pin = loc(); if (at('input') || at('output') || at('inout')) { const dir = toks[p++].v as 'input', d = decl(dir, pin); last = d[0]; mod.items.push(...d); mod.ports.push(...d[0].names.map((x) => x.n)); } else { const n = name('a port'); mod.ports.push(n); if (last) last.names.push({ n, dims: [] }); } } while (eat(','));
      inPorts = false; need(')');
    }
    need(';', ': a module line ends with one');
    while (!eat('endmodule')) { if (toks[p].t === 'end' || at('module')) fail(`The module ${mod.name} has no endmodule.`, l); item(mod.items); }
    if (eat(':')) name();
    if (out.some((m) => m.name === mod.name)) fail(`There are two modules called ${mod.name}.`, l);
    out.push(mod);
  }
  if (!out.length) fail('There is no module here. A design starts with module top(input clk, output led);');
  return out;
}
