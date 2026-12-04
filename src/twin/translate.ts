/**
 * Turns an Arduino sketch (the common subset of Arduino C++) into JavaScript
 * that runs in simulated time.
 *
 * - Types go: `int x = 5;` becomes `let x = __w16(5);`, and the wrapper keeps
 *   the value an integer of the Uno's size, so 16-bit ints overflow and
 *   integer division truncates where the value is stored, as on the board.
 * - Every function becomes async and every call to one is awaited, so
 *   `delay()` can wait for simulated time without blocking the page.
 * - Loops get a check that lets simulated time move on and other work run.
 *
 * Tokens are rewritten in place, so line numbers stay the same and errors can
 * point at the line the user wrote.
 */

export interface SketchProblem {
  line: number;
  message: string;
}

export interface Translation {
  js: string;
  errors: SketchProblem[];
  warnings: SketchProblem[];
  /** User functions, with their line ranges, for pointing at syntax errors. */
  functions: Array<{ name: string; from: number; to: number }>;
  /** Libraries the sketch includes. */
  includes: string[];
}

type Kind = 'id' | 'num' | 'str' | 'chr' | 'op' | 'ws' | 'nl' | 'cmt' | 'pp';
interface Tok { k: Kind; s: string; line: number }

const OPS = ['>>=', '<<=', '...', '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '::'];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0, line = 1, lineStart = true;
  const push = (k: Kind, s: string) => {
    out.push({ k, s, line });
    for (const c of s) if (c === '\n') line++;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\r') { i++; continue; }
    if (c === '\n') { push('nl', '\n'); i++; lineStart = true; continue; }
    if (c === ' ' || c === '\t' || c === '\f' || c === '\v') {
      let j = i;
      while (j < src.length && /[ \t\f\v]/.test(src[j])) j++;
      push('ws', src.slice(i, j));
      i = j;
      continue;
    }
    if (c === '#' && lineStart) {
      let j = i;
      // a preprocessor line, with backslash continuations
      while (j < src.length && src[j] !== '\n') {
        if (src[j] === '\\' && src[j + 1] === '\n') j += 2;
        else j++;
      }
      push('pp', src.slice(i, j).replace(/\r/g, ''));
      i = j;
      continue;
    }
    lineStart = false;
    if (c === '/' && src[i + 1] === '/') {
      let j = i;
      while (j < src.length && src[j] !== '\n') j++;
      push('cmt', src.slice(i, j).replace(/\r/g, ''));
      i = j;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const j = end < 0 ? src.length : end + 2;
      push('cmt', src.slice(i, j).replace(/\r/g, ''));
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      push(c === '"' ? 'str' : 'chr', src.slice(i, Math.min(j + 1, src.length)));
      i = j + 1;
      continue;
    }
    const num = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)[uUlLfF]*/.exec(src.slice(i, i + 64));
    if (num && /[0-9.]/.test(c) && !(c === '.' && !/[0-9]/.test(src[i + 1] ?? ''))) {
      push('num', num[0]);
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_]\w*/.exec(src.slice(i, i + 256));
    if (id) {
      push('id', id[0]);
      i += id[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i)) ?? c;
    push('op', op);
    i += op.length;
  }
  return out;
}

/** How a C type stores numbers on the Uno. */
type Store = 'i8' | 'u8' | 'i16' | 'u16' | 'i32' | 'u32' | 'float' | 'bool' | 'string' | 'void' | 'any' | `class:${string}`;

const WRAP: Partial<Record<Store, string>> = { i8: '__w8', u8: '__wu8', i16: '__w16', u16: '__wu16', i32: '__w32', u32: '__wu32' };
const SIZE: Record<string, number> = { i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, float: 4, bool: 1 };

const TYPE_WORDS = new Set([
  'void', 'int', 'long', 'short', 'unsigned', 'signed', 'float', 'double', 'bool', 'boolean', 'byte', 'char', 'word', 'size_t',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'uint64_t', 'int64_t', 'String', 'auto',
]);
const QUALIFIERS = new Set(['const', 'static', 'volatile', 'constexpr', 'inline', 'extern', 'register', 'PROGMEM']);
/** Library classes the runtime provides. */
const CLASSES = new Set(['Servo']);
/** Libraries a sketch can include. */
const LIBRARIES = new Set(['Arduino.h', 'Servo.h', 'math.h', 'stdint.h', 'avr/pgmspace.h']);
/** Calls that wait for simulated time. */
const BLOCKING = new Set(['delay', 'delayMicroseconds', 'pulseIn', 'pulseInLong']);
const BLOCKING_SERIAL = new Set(['readString', 'readStringUntil', 'parseInt', 'parseFloat', 'readBytes', 'readBytesUntil', 'find', 'findUntil', 'flush']);
/** Arduino String methods that change the string they are called on. */
const STRING_EDITS = new Set(['trim', 'toUpperCase', 'toLowerCase', 'replace', 'remove', 'setCharAt', 'concat']);
/** JavaScript names a sketch could use to escape the simulated board. None of them mean anything in an Arduino sketch. */
const FORBIDDEN = new Set([
  'import', 'eval', 'Function', 'constructor', 'prototype', 'globalThis', 'self', 'window', 'document', 'this',
  'arguments', 'require', 'process', 'Reflect', 'Proxy', 'Object', 'WebAssembly', 'Symbol', 'with', 'await', 'async', 'new',
  'function', 'let', 'var', 'yield', 'instanceof', 'typeof', 'in', 'debugger', 'setTimeout', 'setInterval',
  'queueMicrotask', 'Promise', 'onmessage', 'addEventListener', 'postMessage', 'fetch',
]);
/** Keywords that come before a bracket without calling it. */
const STATEMENT_WORDS = new Set(['if', 'while', 'for', 'switch', 'return', 'sizeof', 'case']);
/** Library functions that return a float. */
const FLOAT_FUNCTIONS = new Set(['sqrt', 'pow', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'exp', 'log', 'log10', 'fabs', 'fmod', 'floor', 'ceil', 'round', 'Number', 'toFloat', 'toDouble', 'parseFloat']);
/** Methods where a 'c' argument is a one-letter string rather than a number. */
const TEXT_ARGS = new Set(['print', 'println', 'write', 'indexOf', 'lastIndexOf', 'replace', 'startsWith', 'endsWith', 'concat', 'equals', 'find']);

function storeOf(words: string[], enums: Set<string>): Store {
  const has = (w: string) => words.includes(w);
  const cls = words.find((w) => CLASSES.has(w));
  if (cls) return `class:${cls}`;
  if (words.some((w) => enums.has(w))) return 'i16';
  if (has('void')) return 'void';
  if (has('float') || has('double')) return 'float';
  if (has('bool') || has('boolean')) return 'bool';
  if (has('String')) return 'string';
  if (has('uint64_t') || has('int64_t') || has('auto')) return 'any';
  if (has('uint32_t')) return 'u32';
  if (has('int32_t')) return 'i32';
  if (has('uint16_t') || has('word') || has('size_t')) return 'u16';
  if (has('int16_t')) return 'i16';
  if (has('uint8_t') || has('byte')) return 'u8';
  if (has('int8_t')) return 'i8';
  if (has('char')) return has('unsigned') ? 'u8' : 'i8';
  if (has('long')) return has('unsigned') ? 'u32' : 'i32';
  if (has('short')) return has('unsigned') ? 'u16' : 'i16';
  if (has('int') || has('unsigned') || has('signed')) return has('unsigned') ? 'u16' : 'i16';
  return 'any';
}

/** A JavaScript number literal for a C one: suffixes dropped, B1010 and octal spelled the JS way. */
function jsNumber(s: string): string {
  let t = s;
  if (/^0[xX]/.test(t)) t = t.replace(/[uUlL]+$/, '');
  else t = t.replace(/[uUlLfF]+$/, '');
  if (/^0\d+$/.test(t)) t = `0o${t.slice(1)}`;
  return t;
}

/** A C character literal's code. */
function charCode(s: string): number | null {
  const body = s.slice(1, -1);
  if (!body.startsWith('\\')) return body.length === 1 ? body.charCodeAt(0) : null;
  const esc: Record<string, number> = { n: 10, r: 13, t: 9, '0': 0, '\\': 92, "'": 39, '"': 34, a: 7, b: 8, f: 12, v: 11 };
  if (body.length === 2 && body[1] in esc) return esc[body[1]];
  const hex = /^\\x([0-9a-fA-F]{1,2})$/.exec(body);
  if (hex) return parseInt(hex[1], 16);
  return null;
}

export function translateSketch(src: string): Translation {
  const toks = tokenize(src);
  // each token's own text, and what goes before and after it; rewrites made
  // earlier stay outside later ones, so a value wrapper encloses an await
  const out = toks.map((t) => t.s);
  const pre: string[][] = toks.map(() => []);
  const post: string[][] = toks.map(() => []);
  const errors: SketchProblem[] = [];
  const warnings: SketchProblem[] = [];
  const includes: string[] = [];
  const functions: Translation['functions'] = [];
  const err = (i: number, message: string) => { if (!errors.some((e) => e.line === toks[i].line && e.message === message)) errors.push({ line: toks[i].line, message }); };

  // significant tokens
  const sig: number[] = [];
  toks.forEach((t, i) => { if (t.k !== 'ws' && t.k !== 'nl' && t.k !== 'cmt' && t.k !== 'pp') sig.push(i); });
  const S = (k: number) => (k >= 0 && k < sig.length ? toks[sig[k]].s : '');
  const K = (k: number) => (k >= 0 && k < sig.length ? toks[sig[k]].k : null);
  const set = (k: number, s: string) => { out[sig[k]] = s; };
  /** The last token each opening text in pre wraps, so a wrapper added later can nest the right way round. */
  const preEnd: number[][] = toks.map(() => []);
  const before = (k: number, s: string, last = Infinity) => { pre[sig[k]].push(s); preEnd[sig[k]].push(last); };
  const after = (k: number, s: string) => { post[sig[k]].unshift(s); };

  /** The index of the bracket that closes the one at k. */
  function match(k: number): number {
    const open = S(k), close = open === '(' ? ')' : open === '[' ? ']' : '}';
    let depth = 0;
    for (let j = k; j < sig.length; j++) {
      if (S(j) === open) depth++;
      else if (S(j) === close && --depth === 0) return j;
    }
    return sig.length - 1;
  }
  /** Where an expression that starts at k ends: the first , ; ) ] or } outside brackets. */
  function exprEnd(k: number, stopAtComma = true): number {
    let depth = 0;
    for (let j = k; j < sig.length; j++) {
      const s = S(j);
      if (s === '(' || s === '[' || s === '{') depth++;
      else if (s === ')' || s === ']' || s === '}') {
        if (depth === 0) return j;
        depth--;
      } else if (depth === 0 && (s === ';' || (stopAtComma && s === ','))) return j;
    }
    return sig.length;
  }

  // ---------------------------------------------------------------- preprocessor
  const defines = new Set<string>();
  /** #defines with a float value, which make a division a float division. */
  const floatDefines = new Set<string>();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== 'pp') continue;
    const lines = t.s.split('\n').length - 1;
    const keep = '\n'.repeat(lines);
    const m = /^#\s*(\w+)\s*(.*)$/s.exec(t.s);
    const what = m?.[1] ?? '';
    const rest = (m?.[2] ?? '').replace(/\\\n/g, ' ').trim();
    if (what === 'include') {
      const lib = /^[<"]([^>"]+)[>"]/.exec(rest)?.[1] ?? rest;
      includes.push(lib);
      if (!LIBRARIES.has(lib)) err(i, `Kerf cannot run the ${lib} library. Sketches here can use the Arduino functions and the Servo library.`);
      out[i] = keep;
    } else if (what === 'define') {
      const d = /^(\w+)(\()?\s*(.*)$/s.exec(rest);
      if (!d) { err(i, 'This #define has no name.'); out[i] = keep; continue; }
      if (d[2]) { err(i, `#define ${d[1]}(...) is a macro with arguments. Write it as a function instead.`); out[i] = keep; continue; }
      const bad = [...d[3].replace(/"(\\.|[^"\\])*"/g, '""').matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => m[0]).find((w) => FORBIDDEN.has(w) || w.startsWith('__'));
      if (bad || /[`\[]/.test(d[3])) { err(i, `${bad ?? 'This value'} is not available in sketches here.`); out[i] = keep; continue; }
      defines.add(d[1]);
      if (/(^|[^\w.])\d*\.\d|\d[eE][+-]?\d|\d[fF]\b/.test(d[3]) && !/^\s*0[xX]/.test(d[3])) floatDefines.add(d[1]);
      const value = d[3].replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
      const v = value
        ? value.replace(/(?<![\w.])(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+\.?\d*(?:[eE][+-]?\d+)?)[uUlLfF]+\b/g, (_, n: string) => n)
          .replace(/'(\\.|[^'\\])'/g, (c) => String(charCode(c) ?? c))
        : 'true';
      out[i] = `const ${d[1]} = (${v});${keep}`;
    } else if (what === 'pragma' || what === 'ifndef' || what === 'endif' || what === 'ifdef' || what === 'undef') {
      out[i] = keep;
    } else {
      err(i, `#${what} is not supported here.`);
      out[i] = keep;
    }
  }

  // ---------------------------------------------------------------- first pass: enums and function names
  const enums = new Set<string>();
  const userFunctions = new Set<string>();
  const funcStore = new Map<string, Store>();
  {
    let depth = 0;
    for (let k = 0; k < sig.length; k++) {
      const s = S(k);
      if (s === '{') depth++;
      else if (s === '}') depth--;
      else if (s === 'enum' && K(k + 1) === 'id') enums.add(S(k + 1));
      else if (depth === 0 && K(k) === 'id' && S(k + 1) === '(' && k > 0 && (TYPE_WORDS.has(S(k - 1)) || enums.has(S(k - 1)) || S(k - 1) === '*' || S(k - 1) === '&')) {
        const close = match(k + 1);
        if (S(close + 1) === '{' || S(close + 1) === ';') {
          userFunctions.add(S(k));
          let j = k - 1;
          const words: string[] = [];
          while (j >= 0 && (TYPE_WORDS.has(S(j)) || QUALIFIERS.has(S(j)) || enums.has(S(j)) || S(j) === '*' || S(j) === '&')) words.push(S(j--));
          funcStore.set(S(k), storeOf(words, enums));
        }
      }
    }
  }
  const isType = (k: number) => TYPE_WORDS.has(S(k)) || QUALIFIERS.has(S(k)) || CLASSES.has(S(k)) || enums.has(S(k));

  // ---------------------------------------------------------------- scopes
  const scopes: Array<Map<string, Store>> = [new Map()];
  let pendingParams: Map<string, Store> | null = null;
  const lookup = (name: string): Store | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const v = scopes[i].get(name);
      if (v) return v;
    }
    return undefined;
  };
  const fnStack: Array<{ name: string; store: Store; depth: number; from: number; start: number }> = [];
  /** Braces of array initializers, which are not blocks. */
  const listBraces = new Set<number>();
  /** Static locals, renamed to variables that keep their value between calls. */
  const renames = new Map<string, string>();

  /** Wraps sig[a..b) (an expression) so it is stored as `store`. */
  function wrapRange(a: number, b: number, store: Store) {
    const w = WRAP[store];
    if (!w || a >= b) return;
    before(a, `${w}(`, b - 1);
    after(b - 1, ')');
  }

  /** The bracket that opens the one that closes at k. */
  function matchBack(k: number): number {
    const close = S(k), open = close === ')' ? '(' : close === ']' ? '[' : '{';
    let depth = 0;
    for (let j = k; j >= 0; j--) {
      if (S(j) === close) depth++;
      else if (S(j) === open && --depth === 0) return j;
    }
    return 0;
  }
  /** The start of the operand that ends at k: a name, a number, a call, an index, a.b.c or a bracketed expression. */
  function operandStart(k: number): number {
    let j = k;
    for (;;) {
      if (S(j) === ')' || S(j) === ']') {
        j = matchBack(j);
        const p = j - 1;
        if (K(p) === 'id' && !STATEMENT_WORDS.has(S(p))) j = p;
        else if (S(j) === '[' && (S(p) === ']' || S(p) === ')')) { j = p; continue; }
        else return j;
      }
      if (S(j - 1) === '.' && (K(j - 2) === 'id' || S(j - 2) === ')' || S(j - 2) === ']')) { j -= 2; continue; }
      return j;
    }
  }
  /** Whether the tokens in [a, b) make an integer value, by the C rule that one float operand makes it float. */
  function isIntegerRange(a: number, b: number): boolean {
    for (let n = a; n < b; n++) {
      const t = S(n), kind = K(n);
      if (kind === 'str' || t === 'String' || t === 'float' || t === 'double') return false;
      if (kind === 'num' && /[.eE]/.test(t) && !/^0[xX]/.test(t)) return false;
      if (kind === 'id' && S(n - 1) !== '.') {
        if (S(n + 1) === '(') {
          if (funcStore.get(t) === 'float' || FLOAT_FUNCTIONS.has(t)) return false;
        } else if (lookup(t) === 'float' || lookup(t) === 'string' || floatDefines.has(t)) return false;
      }
    }
    return true;
  }
  /** a / b on two integers drops the remainder in C, so it becomes Math.trunc(a / b). */
  function intDivision(k: number) {
    const start = operandStart(k - 1);
    let j = k + 1;
    while (S(j) === '(' && isType(j + 1)) j = match(j) + 1; // a cast: (int)x
    const end = operandEnd(j);
    if (start >= k || end <= k + 1 || !isIntegerRange(start, end)) return;
    // inside any wrapper that reaches further, outside those that end sooner
    const p = pre[sig[start]], pe = preEnd[sig[start]];
    let at = pe.findIndex((e) => e < end - 1);
    if (at < 0) at = p.length;
    p.splice(at, 0, 'Math.trunc(');
    pe.splice(at, 0, end - 1);
    after(end - 1, ')');
  }

  /** The end (exclusive) of a primary expression with its postfix chain, starting at k. */
  function operandEnd(k: number): number {
    let j = k;
    if (['-', '+', '!', '~'].includes(S(j))) return operandEnd(j + 1);
    if (S(j) === '(') j = match(j) + 1;
    else j++;
    for (;;) {
      if (S(j) === '.' && K(j + 1) === 'id') j += 2;
      else if (S(j) === '[' || S(j) === '(') j = match(j) + 1;
      else return j;
    }
  }

  /** Rewrites `name = x`, `name op= x` and `name++` statements on integer variables so they wrap. */
  function assignment(k: number): void {
    if (K(k) !== 'id') return;
    const store = lookup(S(k));
    if (!store || !WRAP[store]) return;
    let j = k + 1;
    while (S(j) === '[') j = match(j) + 1;
    const op = S(j);
    const lhs = Array.from({ length: j - k }, (_, n) => out[sig[k + n]]).join('');
    const w = WRAP[store]!;
    if (op === '=') {
      const end = exprEnd(j + 1);
      wrapRange(j + 1, end, store);
    } else if (/^(\+|-|\*|\/|%|<<|>>|&|\||\^)=$/.test(op)) {
      const end = exprEnd(j + 1);
      set(j, `= ${w}(${lhs} ${op.slice(0, -1)} (`);
      after(end - 1, '))');
    } else if ((op === '++' || op === '--') && [';', ')', ','].includes(S(j + 1))) {
      set(j, ` = ${w}(${lhs} ${op[0]} 1)`);
    }
  }

  // ---------------------------------------------------------------- second pass
  let depth = 0;
  let parenDepth = 0;
  const forHeaders: Array<{ close: number; semis: number[] }> = [];
  const stmtStart = (k: number) => {
    const p = S(k - 1);
    if (k === 0 || p === ';' || p === '{' || p === '}' || p === 'else' || p === 'do') return true;
    if (p === '(' && S(k - 2) === 'for') return true;
    if (p === ':' && (S(k - 3) === 'case' || S(k - 2) === 'default' || S(k - 2) === 'case')) return true;
    if (p === ')') {
      // after the header of if / while / for
      let d = 0;
      for (let j = k - 1; j >= 0; j--) {
        if (S(j) === ')') d++;
        else if (S(j) === '(' && --d === 0) return ['if', 'while', 'for'].includes(S(j - 1));
      }
    }
    return false;
  };

  for (let k = 0; k < sig.length; k++) {
    const s = S(k);
    const kind = K(k);
    const i = sig[k];

    if (listBraces.has(k)) continue;
    if (s === '{') {
      depth++;
      scopes.push(pendingParams ?? new Map());
      pendingParams = null;
      continue;
    }
    if (s === '}') {
      depth--;
      scopes.pop();
      if (scopes.length === 0) scopes.push(new Map());
      const f = fnStack[fnStack.length - 1];
      if (f && depth === f.depth) {
        fnStack.pop();
        functions.push({ name: f.name, from: f.from, to: toks[i].line });
        renames.clear();
      }
      continue;
    }
    if (s === '(') parenDepth++;
    if (s === ')') parenDepth--;

    if (kind === 'op') {
      if (s === '->' || s === '::') err(i, `${s} (pointers and C++ scopes) is not supported in sketches here.`);
      if (s === '/') intDivision(k);
      continue;
    }
    if (kind === 'num') {
      if (/^0[bB]/.test(s) || /^0[xX]/.test(s) || /[uUlLfF]$/.test(s) || /^0\d/.test(s)) set(k, jsNumber(s));
      continue;
    }
    if (kind === 'chr') {
      const code = charCode(s);
      if (code === null) { err(i, `${s} is not a single character.`); continue; }
      // Serial.print('x') prints the character and s.indexOf('x') looks for it; elsewhere a char is its code
      let open = -1;
      if ((S(k - 1) === '(' || S(k - 1) === ',') && (S(k + 1) === ')' || S(k + 1) === ',')) {
        for (let j = k - 1, d = 0; j >= 0; j--) {
          if (S(j) === ')') d++;
          else if (S(j) === '(' && d-- === 0) { open = j; break; }
        }
      }
      const textArg = open > 0 && S(open - 2) === '.' && TEXT_ARGS.has(S(open - 1));
      set(k, textArg ? JSON.stringify(String.fromCharCode(code)) : String(code));
      continue;
    }
    if (kind === 'str' && S(k - 1) === '[') {
      err(i, 'A string inside [ ] is not a valid index.');
      continue;
    }
    if (kind !== 'id') {
      if (s.includes('`')) err(i, 'The ` character is not C++.');
      continue;
    }
    // names that would reach JavaScript itself rather than the board
    if (FORBIDDEN.has(s) || s.startsWith('__')) {
      err(i, `${s} is not available in sketches here.`);
      continue;
    }
    if (renames.has(s) && S(k - 1) !== '.') set(k, renames.get(s)!);

    // B1010 binary constants from Arduino.h
    if (/^B[01]{1,8}$/.test(s) && !lookup(s)) { set(k, `0b${s.slice(1)}`); continue; }
    if (s === 'NULL' || s === 'nullptr') { set(k, 'null'); continue; }
    if (s === 'PROGMEM') { set(k, ''); continue; }
    if (s === 'struct' || s === 'class' || s === 'union' || s === 'typedef' || s === 'template' || s === 'goto' || s === 'namespace') {
      err(i, `${s} is not supported in sketches here.`);
      continue;
    }
    if (s === 'enum') {
      // enum Name { A, B = 4, C };  ->  const A = 0, B = 4, C = 5;
      const name = K(k + 1) === 'id' ? k + 1 : -1;
      const open = name >= 0 ? k + 2 : k + 1;
      if (S(open) !== '{') { err(i, 'Write the enum with its values: enum Name { A, B };'); continue; }
      const close = match(open);
      let next = 0;
      let j = open + 1;
      const parts: string[] = [];
      while (j < close) {
        const end = Math.min(exprEnd(j), close);
        const id = S(j);
        let value: string;
        if (S(j + 1) === '=') {
          value = Array.from({ length: end - j - 2 }, (_, n) => jsNumber(S(j + 2 + n))).join(' ');
          const v = Number(value);
          next = Number.isFinite(v) ? v + 1 : next + 1;
        } else {
          value = String(next++);
        }
        if (K(j) === 'id') parts.push(`${id} = ${value}`);
        j = end + 1;
      }
      for (let n = k; n <= close; n++) set(n, '');
      set(k, parts.length ? `const ${parts.join(', ')};` : '');
      if (S(close + 1) === ';') set(close + 1, '');
      k = close;
      continue;
    }
    if (s === 'sizeof' && S(k + 1) === '(') {
      const close = match(k + 1);
      const words = Array.from({ length: close - k - 2 }, (_, n) => S(k + 2 + n));
      if (words.length && words.every((w) => TYPE_WORDS.has(w) || enums.has(w) || w === '*')) {
        const st = words.includes('*') ? 'u16' : storeOf(words, enums);
        for (let n = k; n <= close; n++) set(n, '');
        set(k, String(SIZE[st] ?? 2));
        k = close;
      } else {
        set(k, '__sizeof');
      }
      continue;
    }
    if (s === 'return' && fnStack.length) {
      const f = fnStack[fnStack.length - 1];
      if (WRAP[f.store] && S(k + 1) !== ';') wrapRange(k + 1, exprEnd(k + 1, false), f.store);
      continue;
    }
    if (s === 'for' && S(k + 1) === '(') {
      const close = match(k + 1);
      const semis: number[] = [];
      let d = 0;
      for (let j = k + 2; j < close; j++) {
        if (S(j) === '(' || S(j) === '[' || S(j) === '{') d++;
        else if (S(j) === ')' || S(j) === ']' || S(j) === '}') d--;
        else if (d === 0 && S(j) === ';') semis.push(j);
      }
      forHeaders.push({ close, semis });
      guardLoop(close);
      continue;
    }
    if (s === 'while' && S(k + 1) === '(') {
      const close = match(k + 1);
      // the while of do { } while (x); needs no guard of its own
      if (S(k - 1) !== '}' || !isDoWhile(k)) guardLoop(close);
      continue;
    }
    if (s === 'do' && S(k + 1) === '{') {
      after(k + 1, ' if (__t()) await __y();');
      continue;
    }

    // casts: (int)x, (unsigned long)(a * b)
    if (S(k - 1) === '(' && isType(k) && !CLASSES.has(s)) {
      let j = k;
      while (isType(j) || S(j) === '*') j++;
      if (S(j) === ')' && j > k && (['(', '-', '!', '~'].includes(S(j + 1)) || ['id', 'num', 'chr', 'str'].includes(K(j + 1) ?? ''))) {
        const words = Array.from({ length: j - k }, (_, n) => S(k + n));
        const st = storeOf(words, enums);
        const end = operandEnd(j + 1);
        for (let n = k - 1; n <= j; n++) set(n, '');
        if (WRAP[st]) wrapRange(j + 1, end, st);
        else if (st === 'float') { before(j + 1, 'Number(', end - 1); after(end - 1, ')'); }
        parenDepth--;
        k = j;
        continue;
      }
    }

    // a declaration: a function, a prototype, or variables
    const forInit = S(k - 1) === '(' && S(k - 2) === 'for';
    if ((stmtStart(k) || forInit) && isType(k)) {
      let j = k;
      const words: string[] = [];
      while (isType(j) || S(j) === '*' || S(j) === '&') words.push(S(j++));
      const nameK = j;
      if (K(nameK) === 'id' && !isType(nameK) && S(nameK + 1) !== '.' && !(words.length === 1 && QUALIFIERS.has(words[0]) && words[0] !== 'const')) {
        const store = storeOf(words, enums);
        const isConst = words.includes('const') || words.includes('constexpr');
        for (let n = k; n < nameK; n++) set(n, '');
        // a function definition or prototype at the top level
        if (S(nameK + 1) === '(' && depth === 0) {
          const close = match(nameK + 1);
          if (S(close + 1) === ';') {
            for (let n = k; n <= close + 1; n++) set(n, '');
            k = close + 1;
            continue;
          }
          set(k, 'async function ');
          pendingParams = params(nameK + 1, close);
          fnStack.push({ name: S(nameK), store, depth, from: toks[sig[nameK]].line, start: k });
          k = close;
          continue;
        }
        // a static local keeps its value between calls: it becomes a variable outside the function
        const fn = fnStack[fnStack.length - 1];
        if (fn && words.includes('static')) {
          const end = exprEnd(nameK, false);
          const decl: string[] = [];
          let d = nameK;
          while (d < end) {
            const e = exprEnd(d);
            const name = S(d);
            const renamed = `__static_${fn.name}_${name}`;
            renames.set(name, renamed);
            scopes[0].set(renamed, store);
            scopes[scopes.length - 1].set(name, store);
            const init = S(d + 1) === '=' ? Array.from({ length: e - d - 2 }, (_, n) => toks[sig[d + 2 + n]].s).join('').trim() : '';
            const value = init ? `${WRAP[store] ? `${WRAP[store]}(${init.replace(/(\d)[uUlLfF]+\b/g, '$1')})` : init}` : store === 'bool' ? 'false' : store === 'string' ? '""' : '0';
            decl.push(`${renamed} = ${value}`);
            d = e + 1;
          }
          before(fn.start, `let ${decl.join(', ')}; `);
          for (let n = k; n <= end && n < sig.length; n++) set(n, '');
          k = end;
          continue;
        }
        // variables: let a = 1, b[3] = {1, 2, 3};
        set(k, isConst ? 'const ' : 'let ');
        let d = nameK;
        for (;;) {
          if (K(d) !== 'id') { err(sig[d] ?? i, 'Expected a variable name here.'); break; }
          const name = S(d);
          scopes[scopes.length - 1].set(name, store);
          let e = d + 1;
          const dims: string[] = [];
          while (S(e) === '[') {
            const c = match(e);
            dims.push(Array.from({ length: c - e - 1 }, (_, n) => out[sig[e + 1 + n]]).join('').trim());
            for (let n = e; n <= c; n++) set(n, '');
            e = c + 1;
          }
          const cls = store.startsWith('class:') ? store.slice(6) : null;
          if (S(e) === '(' && cls) {
            // Servo s(...) is a constructor call
            const c = match(e);
            before(e, ` = new ${cls}`);
            e = c + 1;
          } else if (S(e) === '=') {
            const end = exprEnd(e + 1);
            if (dims.length) {
              for (let n = e + 1; n < end; n++) {
                if (S(n) === '{') { set(n, '['); listBraces.add(n); }
                else if (S(n) === '}') { set(n, ']'); listBraces.add(n); }
              }
              // char text[] = "hello" stays a string
            } else {
              wrapRange(e + 1, end, store);
            }
            e = end;
          } else if (dims.length) {
            const fill = store === 'string' ? '""' : store === 'bool' ? 'false' : cls ? `() => new ${cls}()` : '0';
            before(e, ` = __arr([${dims.map((x) => x || '0').join(', ')}], ${fill})`);
          } else {
            const init = cls ? `new ${cls}()` : store === 'string' ? '""' : store === 'bool' ? 'false' : store === 'any' && isConst ? 'undefined' : '0';
            before(e, ` = ${init}`);
          }
          if (S(e) === ',') { d = e + 1; continue; }
          break;
        }
        // carry on from the first name, so initializers are translated too
        k = nameK;
        continue;
      }
    }

    // C++ style conversions: int(x), byte(x), float(x)
    if (TYPE_WORDS.has(s) && S(k + 1) === '(' && s !== 'String') {
      const st = storeOf([s], enums);
      set(k, WRAP[st] ?? (st === 'float' ? 'Number' : st === 'bool' ? 'Boolean' : s));
      continue;
    }

    // calls that wait: user functions, delay(), Serial.parseInt() ...
    if (S(k + 1) === '(' && S(k - 1) !== '.' && (userFunctions.has(s) || BLOCKING.has(s))) {
      const close = match(k + 1);
      if (S(k - 1) !== 'function') before(k, '(await ', close);
      after(close, ')');
      continue;
    }
    if (s === 'Serial' && S(k + 1) === '.' && BLOCKING_SERIAL.has(S(k + 2)) && S(k + 3) === '(') {
      before(k, '(await ', match(k + 3));
      after(match(k + 3), ')');
      continue;
    }
    // Serial.print(x) prints a float with 2 decimals and a char as a letter, as on the board
    if (s === 'Serial' && S(k + 1) === '.' && /^(print|println)$/.test(S(k + 2)) && S(k + 3) === '(') {
      const a = k + 4;
      const end = exprEnd(a);
      if (end <= a) continue;
      // a float expression prints with decimals, and Serial.print(x, 2) means 2 decimals rather than binary
      let text = false;
      for (let n = a; n < end; n++) {
        if (K(n) === 'str' || S(n) === 'String' || (K(n) === 'id' && S(n - 1) !== '.' && S(n + 1) !== '(' && lookup(S(n)) === 'string')) text = true;
      }
      if (!text && !isIntegerRange(a, end)) {
        before(a, '__fl(', end - 1);
        after(end - 1, ')');
      } else if (end === a + 1 && K(a) === 'id' && lookup(S(a)) === 'i8') {
        before(a, '__ch(', a);
        after(a, ')');
      }
      continue;
    }
    // str.length() is str.length
    if (s === 'length' && S(k - 1) === '.' && S(k + 1) === '(' && S(k + 2) === ')') {
      set(k + 1, '');
      set(k + 2, '');
      continue;
    }
    // Arduino String methods that change the string itself: s.trim(); is s = s.trim();
    if (S(k + 1) === '.' && STRING_EDITS.has(S(k + 2)) && S(k + 3) === '(' && lookup(s) === 'string') {
      if (S(k + 2) === 'replace') set(k + 2, 'replaceAll');
      if (stmtStart(k) && S(match(k + 3) + 1) === ';') before(k, `${out[i]} = `);
      continue;
    }
    // charAt and concat mean something else on a JavaScript string
    if (S(k - 1) === '.' && (s === 'charAt' || s === 'concat') && S(k + 1) === '(') {
      set(k, `__${s}`);
      continue;
    }
    // adding a char to a String adds the letter, not its code
    if (lookup(s) === 'string' && stmtStart(k) && S(k + 1) === '+=' && K(k + 2) === 'id' && lookup(S(k + 2)) === 'i8' && S(k + 3) === ';') {
      before(k + 2, '__ch(', k + 2);
      after(k + 2, ')');
      continue;
    }
    if (stmtStart(k)) assignment(k);
  }

  function isDoWhile(k: number): boolean {
    // `} while (` closes a do { } block when the matching { follows a do
    let d = 0;
    for (let j = k - 1; j >= 0; j--) {
      if (S(j) === '}') d++;
      else if (S(j) === '{' && --d === 0) return S(j - 1) === 'do';
    }
    return false;
  }

  /** Lets simulated time move on inside a loop body. */
  function guardLoop(close: number) {
    const guard = ' if (__t()) await __y();';
    if (S(close + 1) === '{') after(close + 1, guard);
    else if (S(close + 1) === ';') set(close + 1, `{${guard} }`);
    else {
      // a single statement: wrap it in braces if it ends with a plain ;
      const end = exprEnd(close + 1, false);
      let plain = true;
      for (let j = close + 1; j < end; j++) if (S(j) === '{') plain = false;
      if (plain && S(end) === ';') {
        before(close + 1, `{${guard} `);
        after(end, ' }');
      }
    }
  }

  /** Strips the types from a parameter list (open..close), returning the parameters' types. */
  function params(open: number, close: number): Map<string, Store> {
    const types = new Map<string, Store>();
    let j = open + 1;
    if (S(j) === 'void' && S(j + 1) === ')') { set(j, ''); return types; }
    while (j < close) {
      const end = Math.min(exprEnd(j), close);
      const words: string[] = [];
      let name = -1;
      for (let n = j; n < end; n++) {
        if (S(n) === '=') break;
        if (isType(n) || S(n) === '*' || S(n) === '&') { words.push(S(n)); set(n, ''); }
        else if (S(n) === '[' || S(n) === ']') set(n, '');
        else if (K(n) === 'id' && name < 0) name = n;
      }
      if (name >= 0) types.set(S(name), storeOf(words, enums));
      j = end + 1;
    }
    return types;
  }

  // ---------------------------------------------------------------- checks
  if (!userFunctions.has('setup')) errors.push({ line: 1, message: 'The sketch needs a setup() function.' });
  if (!userFunctions.has('loop')) errors.push({ line: 1, message: 'The sketch needs a loop() function.' });
  let bal = 0;
  for (const k of sig) {
    if (toks[k].s === '{') bal++;
    else if (toks[k].s === '}') bal--;
    if (bal < 0) { errors.push({ line: toks[k].line, message: 'This } has no { to close.' }); bal = 0; }
  }
  if (bal > 0) errors.push({ line: toks[toks.length - 1]?.line ?? 1, message: `${bal === 1 ? 'A {' : `${bal} {`} is never closed with }.` });

  errors.sort((a, b) => a.line - b.line);
  const js = out.map((c, n) => pre[n].join('') + c + post[n].join('')).join('');
  return { js, errors, warnings, functions, includes };
}
