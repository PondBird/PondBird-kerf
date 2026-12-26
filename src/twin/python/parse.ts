/** Reads Python into a tree. Covers the language as people use it on small boards: everything but async, match and type parameters. */
export class PySyntaxError extends Error { constructor(message: string, readonly line: number) { super(message); } }

type Tk = { k: 'name' | 'num' | 'str' | 'fstr' | 'bytes' | 'op' | 'nl' | 'in' | 'out' | 'end'; s: string; line: number; parts?: FPart[] };
export type FPart = string | { e: Expr; conv: string; spec: FPart[]; text?: string };

export type Expr = { t: string; line: number } & (
  | { t: 'num'; v: number; float: boolean } | { t: 'str'; v: string } | { t: 'bytes'; v: string } | { t: 'fstr'; parts: FPart[] } | { t: 'const'; v: true | false | null }
  | { t: 'name'; id: string } | { t: 'attr'; o: Expr; id: string } | { t: 'index'; o: Expr; i: Expr } | { t: 'slice'; a: Expr | null; b: Expr | null; c: Expr | null }
  | { t: 'call'; f: Expr; args: Arg[] } | { t: 'bin'; op: string; a: Expr; b: Expr } | { t: 'un'; op: string; a: Expr } | { t: 'bool'; op: 'and' | 'or'; a: Expr; b: Expr }
  | { t: 'cmp'; a: Expr; rest: [string, Expr][] } | { t: 'if'; c: Expr; a: Expr; b: Expr } | { t: 'lambda'; params: Param[]; body: Expr }
  | { t: 'tuple' | 'list' | 'set'; items: Expr[] } | { t: 'dict'; items: [Expr | null, Expr][] } | { t: 'star'; a: Expr } | { t: 'walrus'; id: string; a: Expr }
  | { t: 'comp'; kind: 'list' | 'set' | 'dict' | 'gen'; key?: Expr; val: Expr; fors: { target: Expr; iter: Expr; ifs: Expr[] }[] } | { t: 'yield'; a: Expr | null; from: boolean }
);
export interface Arg { e: Expr; name?: string; star?: 1 | 2 }
export interface Param { name: string; def?: Expr; star?: 1 | 2; kwonly?: boolean }
export type Stmt = { line: number } & (
  | { t: 'expr'; e: Expr } | { t: 'assign'; targets: Expr[]; e: Expr } | { t: 'aug'; target: Expr; op: string; e: Expr } | { t: 'pass' | 'break' | 'continue' }
  | { t: 'if'; c: Expr; a: Stmt[]; b: Stmt[] } | { t: 'while'; c: Expr; a: Stmt[]; b: Stmt[] } | { t: 'for'; target: Expr; iter: Expr; a: Stmt[]; b: Stmt[] }
  | { t: 'def'; name: string; params: Param[]; body: Stmt[]; decos: Expr[] } | { t: 'class'; name: string; bases: Expr[]; body: Stmt[]; decos: Expr[] }
  | { t: 'return'; e: Expr | null } | { t: 'global' | 'nonlocal'; names: string[] } | { t: 'import'; mods: [string, string | null][] } | { t: 'from'; mod: string; names: [string, string][] }
  | { t: 'try'; a: Stmt[]; excepts: { type: Expr | null; name: string | null; body: Stmt[]; line: number }[]; b: Stmt[]; fin: Stmt[] } | { t: 'raise'; e: Expr | null } | { t: 'with'; items: [Expr, Expr | null][]; body: Stmt[] }
  | { t: 'assert'; e: Expr; msg: Expr | null } | { t: 'del'; targets: Expr[] }
);

const OPS = ['**=', '//=', '>>=', '<<=', '...', ':=', '->', '**', '//', '>>', '<<', '<=', '>=', '==', '!=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '@='];
const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'is', 'if', 'else', 'elif', 'while', 'for', 'def', 'class', 'return', 'global', 'nonlocal', 'import', 'from', 'as', 'try', 'except', 'finally', 'raise', 'with', 'assert', 'del', 'pass', 'break', 'continue', 'lambda', 'yield', 'True', 'False', 'None', 'async', 'await']);

function unescape(s: string, bytes = false): string {
  return s.replace(/\\(\n|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|[\s\S])/g, (m, e: string) => {
    if (e === '\n') return '';
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    if (!bytes && (e[0] === 'u' || e[0] === 'U') && e.length > 1) return String.fromCodePoint(parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return ({ n: '\n', r: '\r', t: '\t', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v' } as Record<string, string>)[e] ?? m;
  });
}

function tokenize(src: string): Tk[] {
  const out: Tk[] = [], indents = [0];
  let i = 0, line = 1, depth = 0, start = true;
  const push = (k: Tk['k'], s: string, more?: Partial<Tk>) => out.push({ k, s, line, ...more });
  while (i < src.length) {
    if (start && !depth) {
      let w = 0, j = i;
      while (src[j] === ' ' || src[j] === '\t') { w += src[j] === '\t' ? 8 - (w % 8) : 1; j++; }
      if (src[j] === '\n' || src[j] === '#' || j >= src.length) { while (j < src.length && src[j] !== '\n') j++; i = j + 1; line++; continue; }
      i = j;
      if (w > indents[indents.length - 1]) { indents.push(w); push('in', ''); }
      while (w < indents[indents.length - 1]) { indents.pop(); push('out', ''); }
      if (w !== indents[indents.length - 1]) throw new PySyntaxError('This line is indented by a different amount from the ones it belongs with.', line);
      start = false;
    }
    const c = src[i];
    if (c === '\n') { if (!depth) { push('nl', ''); start = true; } line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\f') { i++; continue; }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '\\' && src[i + 1] === '\n') { i += 2; line++; continue; }
    const q = /^([rRbBfFuU]{0,2})("""|'''|"|')/.exec(src.slice(i, i + 5));
    if (q) {
      const pre = q[1].toLowerCase(), end = q[2]; let j = i + q[0].length;
      const at = j, first = line;
      while (j < src.length && !src.startsWith(end, j)) { if (src[j] === '\n') { if (end.length === 1) throw new PySyntaxError('This text has no closing quote.', first); line++; } if (src[j] === '\\') { if (src[j + 1] === '\n') line++; j++; } j++; }
      if (j >= src.length) throw new PySyntaxError('This text has no closing quote.', first);
      const raw = src.slice(at, j); i = j + end.length;
      if (pre.includes('f')) out.push({ k: 'fstr', s: raw, line: first, parts: fparts(raw, first, pre.includes('r')) });
      else out.push({ k: pre.includes('b') ? 'bytes' : 'str', s: pre.includes('r') ? raw : unescape(raw, pre.includes('b')), line: first });
      continue;
    }
    const num = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*\.?(?:[eE][+-]?\d+)?)/.exec(src.slice(i, i + 80));
    if (num && (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? '')))) { push('num', num[0].replace(/_/g, '')); i += num[0].length; if (/[A-Za-z_]/.test(src[i] ?? '')) throw new PySyntaxError(`${num[0]}${src[i]} is not a number or a name.`, line); continue; }
    const id = /^[A-Za-z_\u00a1-\uffff][\w\u00a1-\uffff]*/.exec(src.slice(i, i + 200));
    if (id) { push('name', id[0]); i += id[0].length; continue; }
    const op = OPS.find((o) => src.startsWith(o, i)) ?? c;
    if (!'()[]{},:.;@=+-*/%&|^~<>!'.includes(op[0])) throw new PySyntaxError(`${op} does not belong here.`, line);
    if ('([{'.includes(op)) depth++;
    if (')]}'.includes(op)) { depth--; if (depth < 0) throw new PySyntaxError(`This ${op} has no opening bracket.`, line); }
    push('op', op); i += op.length;
  }
  if (depth) throw new PySyntaxError('A bracket is never closed.', line);
  if (out.length && out[out.length - 1].k !== 'nl') push('nl', '');
  while (indents.pop()! > 0) push('out', '');
  push('end', '');
  return out;
}

function fparts(raw: string, line: number, isRaw: boolean): FPart[] {
  const out: FPart[] = []; let text = '', i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if ((c === '{' || c === '}') && raw[i + 1] === c) { text += c; i += 2; continue; }
    if (c === '}') throw new PySyntaxError('This f-string has a } with no {.', line);
    if (c !== '{') { text += c; i++; continue; }
    if (text) { out.push(isRaw ? text : unescape(text)); text = ''; }
    let j = i + 1, d = 0, conv = '', spec = '', quote = '';
    const at = j;
    for (; j < raw.length; j++) {
      const x = raw[j];
      if (quote) { if (x === quote) quote = ''; continue; }
      if (x === '"' || x === "'") quote = x;
      else if ('([{'.includes(x)) d++;
      else if (d && ')]}'.includes(x)) d--;
      else if (!d && (x === '}' || x === ':' || (x === '!' && raw[j + 1] !== '='))) break;
    }
    if (j >= raw.length) throw new PySyntaxError('This f-string has a { that is never closed.', line);
    let code = raw.slice(at, j), show: string | undefined;
    if (/[^=!<>]=\s*$/.test(code)) { show = code; code = code.replace(/=\s*$/, ''); }
    if (raw[j] === '!') { conv = raw[j + 1]; j += 2; }
    if (raw[j] === ':') { let k = j + 1, e = 0; for (; k < raw.length; k++) { if (raw[k] === '{') e++; else if (raw[k] === '}') { if (!e) break; e--; } } spec = raw.slice(j + 1, k); j = k; }
    if (raw[j] !== '}') throw new PySyntaxError('This f-string has a { that is never closed.', line);
    const ts = tokenize(code.trim()).map((t) => ({ ...t, line })), p = new Parser(ts), e = p.exprList();
    if (!p.at('nl')) throw new PySyntaxError(`{${code}} in this f-string could not be read.`, line);
    out.push({ e, conv, spec: spec ? fparts(spec, line, isRaw) : [], ...(show !== undefined ? { text: show } : {}) });
    i = j + 1;
  }
  if (text) out.push(isRaw ? text : unescape(text));
  return out;
}

const BIN: Record<string, number> = { '|': 1, '^': 2, '&': 3, '<<': 4, '>>': 4, '+': 5, '-': 5, '*': 6, '/': 6, '//': 6, '%': 6, '@': 6 };

class Parser {
  private p = 0;
  constructor(private readonly ts: Tk[]) {}
  private get t() { return this.ts[this.p]; }
  private get line() { return this.t.line; }
  at(k: Tk['k'], s?: string) { return this.t.k === k && (s === undefined || this.t.s === s); }
  private op(s: string) { return this.at('op', s); }
  private kw(s: string) { return this.at('name', s); }
  private eat(k: Tk['k'], s: string) { if (this.at(k, s)) { this.p++; return true; } return false; }
  private fail(what: string): never {
    const t = this.t, seen = t.k === 'nl' || t.k === 'end' ? 'the end of the line' : t.k === 'in' ? 'an indented line' : t.k === 'out' ? 'a line that is not indented' : t.k === 'str' ? 'text' : `"${t.s}"`;
    throw new PySyntaxError(`${what}, not ${seen}.`, t.k === 'nl' || t.k === 'end' ? this.ts[Math.max(0, this.p - 1)].line : t.line);
  }
  private need(s: string) { if (!this.eat('op', s)) this.fail(`Expected "${s}" here`); }
  private word(s: string) { if (!this.eat('name', s)) this.fail(`Expected "${s}" here`); }
  private name(): string { if (this.t.k !== 'name' || KEYWORDS.has(this.t.s)) this.fail('Expected a name here'); return this.ts[this.p++].s; }

  file(): Stmt[] { const out: Stmt[] = []; while (!this.at('end')) { if (this.at('nl')) { this.p++; continue; } if (this.at('in')) throw new PySyntaxError('This line is indented, but the one above does not end with ":".', this.line); out.push(...this.statement()); } return out; }
  private block(): Stmt[] {
    this.need(':');
    if (!this.at('nl')) return this.simpleLine();
    this.p++;
    if (!this.at('in')) throw new PySyntaxError('The lines inside this block must be indented.', this.ts[Math.max(0, this.p - 2)].line);
    this.p++;
    const out: Stmt[] = [];
    while (!this.at('out') && !this.at('end')) { if (this.at('nl')) { this.p++; continue; } if (this.at('in')) throw new PySyntaxError('This line is indented more than the ones around it.', this.line); out.push(...this.statement()); }
    if (this.at('out')) this.p++;
    return out;
  }
  private simpleLine(): Stmt[] {
    const out = [this.simple()];
    while (this.eat('op', ';')) if (!this.at('nl')) out.push(this.simple());
    if (!this.at('nl')) this.fail('Expected the line to end here');
    this.p++;
    return out;
  }
  private statement(): Stmt[] {
    const line = this.line;
    if (this.op('@')) { const decos: Expr[] = []; while (this.eat('op', '@')) { decos.push(this.expr()); if (this.at('nl')) this.p++; } const s = this.statement()[0]; if (s.t !== 'def' && s.t !== 'class') throw new PySyntaxError('A decorator goes before a function or a class.', line); s.decos = decos; return [s]; }
    if (this.t.k === 'name') {
      const w = this.t.s;
      if (w === 'if') { this.p++; return [this.ifRest(line)]; }
      if (w === 'while') { this.p++; const c = this.named(), a = this.block(); return [{ t: 'while', line, c, a, b: this.eat('name', 'else') ? this.block() : [] }]; }
      if (w === 'for') { this.p++; const target = this.targets(); this.word('in'); const iter = this.exprList(), a = this.block(); return [{ t: 'for', line, target, iter, a, b: this.eat('name', 'else') ? this.block() : [] }]; }
      if (w === 'def') { this.p++; const name = this.name(); this.need('('); const params = this.params(')'); this.need(')'); if (this.eat('op', '->')) this.expr(); return [{ t: 'def', line, name, params, body: this.block(), decos: [] }]; }
      if (w === 'class') { this.p++; const name = this.name(), bases: Expr[] = []; if (this.eat('op', '(')) { while (!this.op(')')) { bases.push(this.expr()); if (!this.eat('op', ',')) break; } this.need(')'); } return [{ t: 'class', line, name, bases, body: this.block(), decos: [] }]; }
      if (w === 'try') {
        this.p++; const a = this.block(), excepts: Extract<Stmt, { t: 'try' }>['excepts'] = [];
        while (this.kw('except')) { const l = this.line; this.p++; const type = this.op(':') ? null : this.expr(); const name = this.eat('name', 'as') ? this.name() : null; excepts.push({ type, name, body: this.block(), line: l }); }
        const b = excepts.length && this.eat('name', 'else') ? this.block() : [], fin = this.eat('name', 'finally') ? this.block() : [];
        if (!excepts.length && !fin.length) this.fail('A try needs an except or a finally');
        return [{ t: 'try', line, a, excepts, b, fin }];
      }
      if (w === 'with') { this.p++; const items: [Expr, Expr | null][] = []; do { const e = this.expr(); items.push([e, this.eat('name', 'as') ? this.target() : null]); } while (this.eat('op', ',')); return [{ t: 'with', line, items, body: this.block() }]; }
      if (w === 'async' || w === 'await') throw new PySyntaxError(`${w} is not supported here. Use a loop with time.ticks_ms(), or a Timer, to do several things at once.`, line);
    }
    return this.simpleLine();
  }
  private ifRest(line: number): Stmt { const c = this.named(), a = this.block(), l = this.line; if (this.eat('name', 'elif')) return { t: 'if', line, c, a, b: [this.ifRest(l)] }; return { t: 'if', line, c, a, b: this.eat('name', 'else') ? this.block() : [] }; }
  private simple(): Stmt {
    const line = this.line, w = this.t.k === 'name' ? this.t.s : '';
    switch (w) {
      case 'pass': case 'break': case 'continue': this.p++; return { t: w, line };
      case 'return': this.p++; return { t: 'return', line, e: this.at('nl') || this.op(';') ? null : this.exprList() };
      case 'global': case 'nonlocal': { this.p++; const names = [this.name()]; while (this.eat('op', ',')) names.push(this.name()); return { t: w, line, names }; }
      case 'import': { this.p++; const mods: [string, string | null][] = []; do { let m = this.name(); while (this.eat('op', '.')) m += `.${this.name()}`; mods.push([m, this.eat('name', 'as') ? this.name() : null]); } while (this.eat('op', ',')); return { t: 'import', line, mods }; }
      case 'from': {
        this.p++; let mod = this.name(); while (this.eat('op', '.')) mod += `.${this.name()}`;
        this.word('import'); if (this.eat('op', '*')) return { t: 'from', line, mod, names: [['*', '*']] };
        const paren = this.eat('op', '('), names: [string, string][] = [];
        do { if (paren && this.op(')')) break; const n = this.name(); names.push([n, this.eat('name', 'as') ? this.name() : n]); } while (this.eat('op', ','));
        if (paren) this.need(')');
        return { t: 'from', line, mod, names };
      }
      case 'raise': { this.p++; const e = this.at('nl') ? null : this.expr(); if (e && this.eat('name', 'from')) this.expr(); return { t: 'raise', line, e }; }
      case 'assert': { this.p++; const e = this.expr(); return { t: 'assert', line, e, msg: this.eat('op', ',') ? this.expr() : null }; }
      case 'del': { this.p++; const targets = [this.target()]; while (this.eat('op', ',')) targets.push(this.target()); return { t: 'del', line, targets }; }
    }
    const e = this.exprList();
    if (this.op('=')) { const targets: Expr[] = []; let last = e; while (this.eat('op', '=')) { targets.push(this.checkTarget(last)); last = this.exprList(); } return { t: 'assign', line, targets, e: last }; }
    if (this.t.k === 'op' && /^(\*\*|\/\/|>>|<<|[-+*/%&|^@])=$/.test(this.t.s)) { const op = this.t.s.slice(0, -1); this.p++; this.checkTarget(e); return { t: 'aug', line, target: e, op, e: this.exprList() }; }
    if (this.eat('op', ':')) { this.expr(); if (this.eat('op', '=')) return { t: 'assign', line, targets: [this.checkTarget(e)], e: this.exprList() }; return { t: 'pass', line }; }
    return { t: 'expr', line, e };
  }
  private checkTarget(e: Expr): Expr {
    if (e.t === 'name' || e.t === 'attr' || e.t === 'index') return e;
    if (e.t === 'tuple' || e.t === 'list') { e.items.forEach((x) => this.checkTarget(x)); return e; }
    if (e.t === 'star') { this.checkTarget(e.a); return e; }
    throw new PySyntaxError(e.t === 'cmp' || e.t === 'num' || e.t === 'str' ? 'Only a name can be on the left of "=". To compare two things, use "==".' : 'This cannot be given a value.', e.line);
  }
  private target(): Expr { return this.checkTarget(this.postfix()); }
  private targets(): Expr { const line = this.line, one = () => (this.op('*') ? (this.p++, { t: 'star', line, a: this.postfix() } as Expr) : this.postfix()), items = [one()]; let many = false; while (this.eat('op', ',')) { many = true; if (this.kw('in')) break; items.push(one()); } return this.checkTarget(many ? { t: 'tuple', line, items } : items[0]); }
  private params(end: string): Param[] {
    const out: Param[] = []; let kwonly = false;
    while (!this.op(end)) {
      if (this.eat('op', '/')) { /* positional only: no matter here */ }
      else if (this.eat('op', '**')) { out.push({ name: this.name(), star: 2 }); if (end === ')' && this.eat('op', ':')) this.expr(); }
      else if (this.eat('op', '*')) { kwonly = true; if (this.t.k === 'name') { out.push({ name: this.name(), star: 1 }); if (end === ')' && this.eat('op', ':')) this.expr(); } }
      else { const name = this.name(); if (end === ')' && this.eat('op', ':')) this.expr(); out.push({ name, ...(this.eat('op', '=') ? { def: this.expr() } : {}), ...(kwonly ? { kwonly } : {}) }); }
      if (!this.eat('op', ',')) break;
    }
    return out;
  }

  exprList(): Expr {
    const line = this.line;
    if (this.kw('yield')) return this.yielded();
    const one = () => (this.op('*') ? (this.p++, { t: 'star', line, a: this.expr() } as Expr) : this.named()), items = [one()];
    if (!this.op(',')) return items[0].t === 'star' ? this.fail('A * goes inside a list or a call') : items[0];
    while (this.eat('op', ',')) { if (this.at('nl') || (this.t.k === 'op' && [')', ']', '}', '=', ':', ';'].includes(this.t.s))) break; items.push(one()); }
    return { t: 'tuple', line, items };
  }
  private yielded(): Expr { const line = this.line; this.p++; const from = this.eat('name', 'from'); return { t: 'yield', line, from, a: this.at('nl') || this.op(')') ? null : this.exprList() }; }
  private named(): Expr { const line = this.line; if (this.t.k === 'name' && this.ts[this.p + 1]?.k === 'op' && this.ts[this.p + 1].s === ':=') { const id = this.name(); this.p++; return { t: 'walrus', line, id, a: this.expr() }; } return this.expr(); }
  expr(): Expr {
    const line = this.line;
    if (this.eat('name', 'lambda')) { const params = this.params(':'); this.need(':'); return { t: 'lambda', line, params, body: this.expr() }; }
    const a = this.or();
    if (this.eat('name', 'if')) { const c = this.or(); this.word('else'); return { t: 'if', line, c, a, b: this.expr() }; }
    return a;
  }
  private or(): Expr { let a = this.and(); while (this.kw('or')) { const line = this.line; this.p++; a = { t: 'bool', op: 'or', line, a, b: this.and() }; } return a; }
  private and(): Expr { let a = this.not(); while (this.kw('and')) { const line = this.line; this.p++; a = { t: 'bool', op: 'and', line, a, b: this.not() }; } return a; }
  private not(): Expr { const line = this.line; if (this.eat('name', 'not')) return { t: 'un', op: 'not', line, a: this.not() }; return this.compare(); }
  private compare(): Expr {
    const line = this.line, a = this.binary(1), rest: [string, Expr][] = [];
    for (;;) {
      let op = '';
      if (this.t.k === 'op' && ['<', '>', '<=', '>=', '==', '!='].includes(this.t.s)) { op = this.t.s; this.p++; }
      else if (this.kw('in')) { op = 'in'; this.p++; }
      else if (this.kw('is')) { this.p++; op = this.eat('name', 'not') ? 'is not' : 'is'; }
      else if (this.kw('not') && this.ts[this.p + 1].s === 'in') { this.p += 2; op = 'not in'; }
      else break;
      rest.push([op, this.binary(1)]);
    }
    return rest.length ? { t: 'cmp', line, a, rest } : a;
  }
  private binary(min: number): Expr {
    let a = this.unary();
    for (;;) { const p = this.t.k === 'op' ? BIN[this.t.s] : undefined; if (!p || p < min) return a; const line = this.line, op = this.t.s; this.p++; a = { t: 'bin', op, line, a, b: this.binary(p + 1) }; }
  }
  private unary(): Expr { const line = this.line; for (const op of ['-', '+', '~']) if (this.eat('op', op)) return { t: 'un', op, line, a: this.unary() }; const a = this.postfix(); if (this.eat('op', '**')) return { t: 'bin', op: '**', line, a, b: this.unary() }; return a; }
  private postfix(): Expr {
    let a = this.atom();
    for (;;) {
      const line = this.line;
      if (this.eat('op', '.')) { if (this.t.k !== 'name') this.fail('Expected a name after the dot'); a = { t: 'attr', line, o: a, id: this.ts[this.p++].s }; }
      else if (this.eat('op', '(')) { a = { t: 'call', line, f: a, args: this.args() }; this.need(')'); }
      else if (this.eat('op', '[')) { a = { t: 'index', line, o: a, i: this.subscript() }; this.need(']'); }
      else return a;
    }
  }
  private subscript(): Expr {
    const line = this.line, one = (): Expr => { const l = this.line; let a: Expr | null = null; if (!this.op(':')) { a = this.expr(); if (!this.op(':')) return a; } this.need(':'); const b = this.op(':') || this.op(']') || this.op(',') ? null : this.expr(); const c = this.eat('op', ':') && !this.op(']') && !this.op(',') ? this.expr() : null; return { t: 'slice', line: l, a, b, c }; };
    const items = [one()];
    if (!this.op(',')) return items[0];
    while (this.eat('op', ',')) if (!this.op(']')) items.push(one());
    return { t: 'tuple', line, items };
  }
  private args(): Arg[] {
    const out: Arg[] = [];
    while (!this.op(')')) {
      if (this.eat('op', '**')) out.push({ e: this.expr(), star: 2 });
      else if (this.eat('op', '*')) out.push({ e: this.expr(), star: 1 });
      else if (this.t.k === 'name' && !KEYWORDS.has(this.t.s) && this.ts[this.p + 1].k === 'op' && this.ts[this.p + 1].s === '=') { const name = this.name(); this.p++; out.push({ name, e: this.expr() }); }
      else { const e = this.named(); out.push({ e: this.kw('for') ? this.comp('gen', e) : e }); }
      if (!this.eat('op', ',')) break;
    }
    return out;
  }
  private comp(kind: 'list' | 'set' | 'dict' | 'gen', val: Expr, key?: Expr): Expr {
    const line = this.line, fors: { target: Expr; iter: Expr; ifs: Expr[] }[] = [];
    while (this.eat('name', 'for')) { const target = this.targets(); this.word('in'); const iter = this.or(), ifs: Expr[] = []; while (this.eat('name', 'if')) ifs.push(this.or()); fors.push({ target, iter, ifs }); }
    return { t: 'comp', line, kind, val, ...(key ? { key } : {}), fors };
  }
  private atom(): Expr {
    const t = this.t, line = t.line;
    if (t.k === 'num') { this.p++; return { t: 'num', line, v: Number(t.s), float: !/^0[xXbBoO]/.test(t.s) && /[.eE]/.test(t.s) }; }
    if (t.k === 'str' || t.k === 'fstr') {
      const parts: FPart[] = []; let f = false;
      while (this.t.k === 'str' || this.t.k === 'fstr') { if (this.t.k === 'fstr') { f = true; parts.push(...this.t.parts!); } else parts.push(this.t.s); this.p++; }
      return f ? { t: 'fstr', line, parts } : { t: 'str', line, v: parts.join('') };
    }
    if (t.k === 'bytes') { let v = ''; while (this.t.k === 'bytes') v += this.ts[this.p++].s; return { t: 'bytes', line, v }; }
    if (t.k === 'name') {
      if (t.s === 'True' || t.s === 'False' || t.s === 'None') { this.p++; return { t: 'const', line, v: t.s === 'True' ? true : t.s === 'False' ? false : null }; }
      if (KEYWORDS.has(t.s)) this.fail('Expected a value here');
      this.p++; return { t: 'name', line, id: t.s };
    }
    if (this.eat('op', '(')) {
      if (this.eat('op', ')')) return { t: 'tuple', line, items: [] };
      if (this.kw('yield')) { const y = this.yielded(); this.need(')'); return y; }
      const e = this.op('*') ? this.exprList() : this.named();
      if (this.kw('for')) { const c = this.comp('gen', e); this.need(')'); return c; }
      if (this.op(',')) { const items = [e]; while (this.eat('op', ',')) if (!this.op(')')) items.push(this.op('*') ? (this.p++, { t: 'star', line, a: this.expr() } as Expr) : this.named()); this.need(')'); return { t: 'tuple', line, items }; }
      this.need(')'); return e;
    }
    if (this.eat('op', '[')) {
      const items: Expr[] = [], one = () => (this.op('*') ? (this.p++, { t: 'star', line, a: this.expr() } as Expr) : this.named());
      if (!this.op(']')) { items.push(one()); if (this.kw('for')) { const c = this.comp('list', items[0]); this.need(']'); return c; } while (this.eat('op', ',')) if (!this.op(']')) items.push(one()); }
      this.need(']'); return { t: 'list', line, items };
    }
    if (this.eat('op', '{')) {
      if (this.eat('op', '}')) return { t: 'dict', line, items: [] };
      const items: [Expr | null, Expr][] = [], set: Expr[] = [];
      do {
        if (this.op('}')) break;
        if (this.eat('op', '**')) { items.push([null, this.expr()]); continue; }
        const k = this.op('*') ? (this.p++, { t: 'star', line, a: this.expr() } as Expr) : this.expr();
        if (this.eat('op', ':')) { const v = this.expr(); if (this.kw('for')) { const c = this.comp('dict', v, k); this.need('}'); return c; } items.push([k, v]); }
        else { if (this.kw('for')) { const c = this.comp('set', k); this.need('}'); return c; } set.push(k); }
      } while (this.eat('op', ','));
      this.need('}'); return set.length ? { t: 'set', line, items: set } : { t: 'dict', line, items };
    }
    if (this.eat('op', '...')) return { t: 'const', line, v: null };
    return this.fail('Expected a value here');
  }
}

export const parsePython = (src: string): Stmt[] => new Parser(tokenize(src.replace(/\r\n?/g, '\n').replace(/^\ufeff/, ''))).file();
