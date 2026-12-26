/**
 * Turns an Arduino sketch (the common subset of Arduino C++) into JavaScript
 * that runs in simulated time.
 *
 * - Types go: `int x = 5;` becomes `let x = __w16(5);`, and the wrapper keeps
 *   the value an integer of the board's size, so an Uno's 16-bit ints overflow and
 *   integer division truncates where the value is stored, as on the board.
 * - Every function becomes async and every call to one is awaited, so
 *   `delay()` can wait for simulated time without blocking the page.
 * - Loops get a check that lets simulated time move on and other work run.
 *
 * Tokens are rewritten in place, so line numbers stay the same and errors can
 * point at the line the user wrote.
 */
import { LIB_CLASSES, LIB_HEADERS, LIB_NUMBERS, LIB_OBJECTS, LIB_WAIT_FUNCTIONS } from './lib-table';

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

/** How a C type stores numbers on the board. */
type Store = 'i8' | 'u8' | 'i16' | 'u16' | 'i32' | 'u32' | 'float' | 'bool' | 'string' | 'void' | 'any' | `class:${string}`;

const WRAP: Partial<Record<Store, string>> = { i8: '__w8', u8: '__wu8', i16: '__w16', u16: '__wu16', i32: '__w32', u32: '__wu32' };
const SIZE: Record<string, number> = { i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, float: 4, bool: 1, any: 8 };

const TYPE_WORDS = new Set([
  'void', 'int', 'long', 'short', 'unsigned', 'signed', 'float', 'double', 'bool', 'boolean', 'byte', 'char', 'word', 'size_t',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'uint64_t', 'int64_t', 'String', 'auto',
]);
const QUALIFIERS = new Set(['const', 'static', 'volatile', 'constexpr', 'inline', 'extern', 'register', 'PROGMEM', 'IRAM_ATTR', 'ICACHE_RAM_ATTR', 'DRAM_ATTR', 'RTC_DATA_ATTR']);
/** Library classes the runtime provides. */
const LIB_CLASS_NAMES = Object.keys(LIB_CLASSES);
/** Calls that wait for simulated time. */
const BLOCKING = new Set(['delay', 'delayMicroseconds', 'pulseIn', 'pulseInLong', ...LIB_WAIT_FUNCTIONS]);
/** Library calls and fields that give a float. */
const FLOAT_METHODS = new Set(['readTemperature', 'readHumidity', 'computeHeatIndex', 'convertCtoF', 'convertFtoC', 'toFloat', 'toDouble', 'parseFloat', 'speed', 'maxSpeed']);
/** Names the compilers define for each kind of board. */
const BOARD_MACROS = { small: ['__AVR__', 'ARDUINO', 'ARDUINO_ARCH_AVR', 'ARDUINO_AVR_UNO', '__AVR_ATmega328P__'], esp32: ['ARDUINO', 'ESP32', 'ARDUINO_ARCH_ESP32'], pico: ['ARDUINO', 'ARDUINO_ARCH_RP2040', 'PICO_RP2040'] };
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

function storeWith(words: string[], enums: Set<string>, classes: Set<string>, int32: boolean): Store {
  const has = (w: string) => words.includes(w);
  const cls = words.find((w) => classes.has(w));
  if (cls) return `class:${cls}`;
  if (words.some((w) => LIB_NUMBERS.has(w))) return 'any';
  if (words.some((w) => enums.has(w))) return 'i16';
  if (has('void')) return 'void';
  if (has('float') || has('double')) return 'float';
  if (has('bool') || has('boolean')) return 'bool';
  if (has('String')) return 'string';
  if (has('uint64_t') || has('int64_t') || has('auto')) return 'any';
  if (has('uint32_t')) return 'u32';
  if (has('int32_t')) return 'i32';
  if (has('size_t') && int32) return 'u32';
  if (has('uint16_t') || has('word') || has('size_t')) return 'u16';
  if (has('int16_t')) return 'i16';
  if (has('uint8_t') || has('byte')) return 'u8';
  if (has('int8_t')) return 'i8';
  if (has('char')) return has('unsigned') ? 'u8' : 'i8';
  if (has('long')) return has('unsigned') ? 'u32' : 'i32';
  if (has('short')) return has('unsigned') ? 'u16' : 'i16';
  if (has('int') || has('unsigned') || has('signed')) return has('unsigned') ? (int32 ? 'u32' : 'u16') : int32 ? 'i32' : 'i16';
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

export function translateSketch(src: string, opts: { int32?: boolean; board?: string } = {}): Translation {
  const int32 = !!opts.int32;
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

  // #if, #ifdef and #else: the lines that do not count are dropped before anything else
  {
    const known = new Set(opts.board === 'esp32' ? BOARD_MACROS.esp32 : opts.board === 'pico' ? BOARD_MACROS.pico : BOARD_MACROS.small);
    const stack: { on: boolean; done: boolean; outer: boolean }[] = [];
    const live = () => stack.every((x) => x.on);
    const test = (e: string): boolean => {
      const t = e.replace(/\/\/.*$/, '').replace(/defined\s*\(?\s*(\w+)\s*\)?/g, (_, n: string) => (known.has(n) ? '1' : '0')).trim();
      return t.split('||').some((o) => o.split('&&').every((x) => { const m = /^\(*\s*(!?)\s*\(*\s*(\w+)\s*\)*(?:\s*(>=|<=|==|!=|>|<)\s*(\w+)\)*)?$/.exec(x.trim()); if (!m) return false; const v = (w: string) => (/^\d/.test(w) ? parseInt(w, 10) : known.has(w) ? 10819 : 0), a = v(m[2]), b = m[4] === undefined ? 0 : v(m[4]); const r = m[3] === undefined ? a !== 0 : m[3] === '>=' ? a >= b : m[3] === '<=' ? a <= b : m[3] === '==' ? a === b : m[3] === '!=' ? a !== b : m[3] === '>' ? a > b : a < b; return m[1] ? !r : r; }));
    };
    toks.forEach((t, i) => {
      const m = t.k === 'pp' ? /^#\s*(\w+)\s*(.*)$/s.exec(t.s) : null, what = m?.[1], rest = m?.[2]?.trim() ?? '';
      if (what === 'if' || what === 'ifdef' || what === 'ifndef') { const v = what === 'if' ? test(rest) : known.has(/^\w+/.exec(rest)?.[0] ?? '') === (what === 'ifdef'); stack.push({ on: v, done: v, outer: live() }); }
      else if (what === 'elif' && stack.length) { const x = stack[stack.length - 1]; x.on = !x.done && test(rest); x.done ||= x.on; }
      else if (what === 'else' && stack.length) { const x = stack[stack.length - 1]; x.on = !x.done; x.done = true; }
      else if (what === 'endif') { if (!stack.length) err(i, 'This #endif has no #if.'); stack.pop(); }
      else if (!live()) { if (t.k !== 'nl') { const keep = '\n'.repeat(t.s.split('\n').length - 1); out[i] = keep; t.k = 'ws'; t.s = keep; } return; }
      else if (what === 'define') known.add(/^\w+/.exec(rest)?.[0] ?? '');
      else if (what === 'undef') known.delete(/^\w+/.exec(rest)?.[0] ?? '');
    });
  }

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
      if (!LIB_HEADERS.has(lib)) err(i, `Kerf cannot run the ${lib} library. Sketches here can use Servo, Stepper, AccelStepper, LiquidCrystal, LiquidCrystal_I2C, Adafruit_SSD1306, Adafruit_NeoPixel, DHT, Adafruit_MPU6050, MPU6050, VL53L0X, RF24, SoftwareSerial, BluetoothSerial, esp_now, Keypad, IRremote, NewPing, Wire and EEPROM.`);
      out[i] = keep;
    } else if (what === 'define') {
      const d = /^(\w+)(\([^)]*\))?\s*(.*)$/s.exec(rest);
      if (!d) { err(i, 'This #define has no name.'); out[i] = keep; continue; }
      if (d[2] && /[;{]/.test(d[3])) { err(i, `#define ${d[1]}(...) has statements in it. Write it as a function instead.`); out[i] = keep; continue; }
      if (d[2] && !/^\(\s*(?:[A-Za-z]\w*\s*(?:,\s*[A-Za-z]\w*\s*)*)?\)$/.test(d[2])) { err(i, `The arguments of #define ${d[1]}(...) could not be read.`); out[i] = keep; continue; }
      const bad = [...d[3].replace(/"(\\.|[^"\\])*"/g, '""').matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => m[0]).find((w) => FORBIDDEN.has(w) || w.startsWith('__'));
      if (bad || /[`\[]/.test(d[3])) { err(i, `${bad ?? 'This value'} is not available in sketches here.`); out[i] = keep; continue; }
      defines.add(d[1]);
      if (/(^|[^\w.])\d*\.\d|\d[eE][+-]?\d|\d[fF]\b/.test(d[3]) && !/^\s*0[xX]/.test(d[3])) floatDefines.add(d[1]);
      const value = d[3].replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '').trim();
      const v = value
        ? value.replace(/(?<![\w.])(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+\.?\d*(?:[eE][+-]?\d+)?)[uUlLfF]+\b/g, (_, n: string) => n)
          .replace(/'(\\.|[^'\\])'/g, (c) => String(charCode(c) ?? c))
        : 'true';
      out[i] = `const ${d[1]} = ${d[2] ? `${d[2]} => ` : ''}(${v});${keep}`;
    } else if (['pragma', 'ifndef', 'endif', 'ifdef', 'undef', 'if', 'else', 'elif', 'error', 'warning'].includes(what)) {
      out[i] = keep;
    } else {
      err(i, `#${what} is not supported here.`);
      out[i] = keep;
    }
  }

  // ---------------------------------------------------------------- first pass: structs, enums, other names for types, and function names
  const enums = new Set<string>();
  const classes = new Set<string>(LIB_CLASS_NAMES);
  /** The user's structs, and how each field is stored. */
  const structs = new Map<string, Map<string, { store: Store; dims: number }>>();
  const alias = new Map<string, string[]>();
  const storeOf = (words: string[]) => storeWith(words.flatMap((w) => alias.get(w) ?? [w]), enums, classes, int32);
  for (let k = 0; k < sig.length; k++) {
    if (S(k) === 'struct' && S(k - 1) !== 'typedef' && K(k + 1) === 'id' && S(k + 2) === '{') classes.add(S(k + 1));
    if (S(k) !== 'typedef') continue;
    if (S(k + 1) === 'struct' || S(k + 1) === 'enum') { const open = S(k + 2) === '{' ? k + 2 : k + 3; if (S(open) === '{') { const n = match(open) + 1; if (K(n) === 'id') (S(k + 1) === 'enum' ? enums : classes).add(S(n)); if (S(k + 1) === 'struct' && open === k + 3) classes.add(S(k + 2)); } }
    else { const end = exprEnd(k + 1, false); if (K(end - 1) === 'id') alias.set(S(end - 1), Array.from({ length: end - k - 2 }, (_, n) => S(k + 1 + n))); }
  }
  const userFunctions = new Set<string>();
  const funcStore = new Map<string, Store>();
  {
    let depth = 0;
    for (let k = 0; k < sig.length; k++) {
      const s = S(k);
      if (s === '{') depth++;
      else if (s === '}') depth--;
      else if (s === 'enum') { const n = S(k + 1) === 'class' ? k + 2 : k + 1; if (K(n) === 'id') enums.add(S(n)); }
      else if (depth === 0 && K(k) === 'id' && S(k + 1) === '(' && k > 0 && (isType(k - 1) || S(k - 1) === '*' || S(k - 1) === '&')) {
        const close = match(k + 1);
        if (S(close + 1) === '{' || (S(close + 1) === ';' && isPrototype(k + 1))) {
          userFunctions.add(S(k));
          let j = k - 1;
          const words: string[] = [];
          while (j >= 0 && (isType(j) || S(j) === '*' || S(j) === '&')) words.push(S(j--));
          funcStore.set(S(k), storeOf(words));
        }
      }
    }
  }
  function isType(k: number): boolean { const s = S(k); return TYPE_WORDS.has(s) || QUALIFIERS.has(s) || classes.has(s) || enums.has(s) || alias.has(s) || LIB_NUMBERS.has(s) || (s === 'struct' && classes.has(S(k + 1))); }

  // a missing ; is the commonest slip of all, and JavaScript would quietly put it in
  {
    const NOT_VALUES = new Set(['else', 'do', 'return', 'case', 'default', 'new', 'delete', 'goto', 'public', 'private', 'protected', 'struct', 'class', 'enum', 'union', 'typedef', 'template', 'typename', 'using', 'namespace', 'operator', 'sizeof', 'if', 'for', 'while', 'switch', 'virtual', 'friend']);
    const HEADS = new Set(['if', 'for', 'while', 'switch', 'catch', 'ISR', '__attribute__', 'decltype', 'alignas']), AFTER_ARGS = new Set(['const', 'override', 'noexcept', 'volatile', 'final']), value = (k: number) => K(k) === 'num' || K(k) === 'str' || K(k) === 'chr' || S(k) === ']' || (K(k) === 'id' && !NOT_VALUES.has(S(k)) && !isType(k));
    const nest: string[] = [], opener: number[] = []; let last = -1;
    const missing = (k: number) => { if (k !== last) err(sig[k], `A ; is missing after ${S(k) === ')' ? 'this )' : S(k)}.`); last = k; };
    for (let k = 0; k < sig.length; k++) {
      const s = S(k);
      if (s === '(' || s === '[') { nest.push(s); opener.push(k); continue; }
      if (s === '{') {
        let j = k - 1; while (j > 0 && (K(j) === 'id' || S(j) === ':' || S(j) === ',') && !['enum', 'struct', 'class', 'union'].includes(S(j))) j--;
        const head = S(j), prev = S(k - 1);
        nest.push(['enum', 'struct', 'class', 'union'].includes(head) ? (head === 'enum' ? 'enum' : 'struct') : (prev === ':' && nest[nest.length - 1] === '(') || ['=', ',', '(', '{', '[', ']', 'return'].includes(prev) && !(prev === '{' && nest[nest.length - 1] !== 'list') || (K(k - 1) === 'id' && (isType(k - 2) || isType(k - 1))) ? 'list' : 'block'); opener.push(k); continue;
      }
      let from = -1, what = '';
      if (s === ')' || s === ']' || s === '}') { what = nest[nest.length - 1] ?? ''; from = opener[opener.length - 1] ?? -1; if (s === '}' && (what === 'block' || what === 'struct') && k > 0 && (value(k - 1) || S(k - 1) === ')' || (['++', '--'].includes(S(k - 1)) && value(k - 2)) || ['break', 'continue', 'return'].includes(S(k - 1)))) missing(k - 1); nest.pop(); opener.pop(); }
      const where = nest[nest.length - 1]; if (where && where !== 'block' && where !== 'struct') continue;
      if (what === 'struct' && k + 1 < sig.length && !(S(k + 1) === ';' || S(k + 1) === '*' || (K(k + 1) === 'id' && [';', ',', '=', '[', '{'].includes(S(k + 2))))) { missing(k); continue; }
      if (K(k + 1) !== 'id' && K(k + 1) !== 'num') continue;
      const newLine = toks[sig[k + 1]].line > toks[sig[k]].line, op = (j: number) => toks[sig[j]]?.k === 'op' && ![';', '{', '}', ')', ']', ':', '*', '&', '>'].includes(S(j));
      if (s === ')' && from >= 0) { if (K(from - 1) === 'id' && !HEADS.has(S(from - 1)) && !NOT_VALUES.has(S(from - 1)) && !AFTER_ARGS.has(S(k + 1)) && !isType(from - 1)) missing(k); }
      else if (s === '}' && what === 'list') missing(k);
      else if (K(k) === 'num' || s === ']' || (K(k) === 'str' && K(k + 1) === 'id' && newLine)) missing(k);
      else if (['++', '--'].includes(s) && value(k - 1) && newLine) missing(k);
      else if (['break', 'continue'].includes(s)) missing(k);
      else if (newLine && value(k) && K(k) === 'id' && (op(k - 1) || S(k - 1) === 'return' || (isType(k - 1) && (isType(k + 1) || NOT_VALUES.has(S(k + 1)))))) missing(k);
    }
  }

  /** int f(int a);  rather than an object made with values:  DHT dht(4, DHT22); */
  function isPrototype(open: number): boolean { return S(open + 1) === ')' || isType(open + 1); }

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
  /** How many [ ] each array has, and the names that are pointers. */
  const arrays = new Map<string, number>(), pointers = new Set<string>();
  /** The object classes with ready-made ones: Serial, Wire... */
  const isObject = (name: string) => name in LIB_OBJECTS || userFunctions.has(name) || arrays.has(name) || (lookup(name) ?? '').startsWith('class:');
  /** Follows a name through [ ] and .fields: where it ends, and how what it names is stored. */
  function chain(k: number): { end: number; store: Store | undefined; whole: boolean } {
    let store = lookup(S(k)), left = arrays.get(S(k)) ?? 0, j = k + 1;
    for (;;) {
      if (S(j) === '[') { j = match(j) + 1; left--; continue; }
      if ((S(j) === '.' || S(j) === '->') && K(j + 1) === 'id') {
        const name = S(j + 1), cls = store?.startsWith('class:') ? store.slice(6) : '';
        if (S(j + 2) === '(') { store = FLOAT_METHODS.has(name) ? 'float' : undefined; j = match(j + 2) + 1; left = 0; continue; }
        const f = structs.get(cls)?.get(name);
        store = f ? f.store : cls === 'sensors_event_t' ? (name === 'temperature' ? 'float' : 'class:sensors_event_t') : undefined;
        if (cls === 'sensors_event_t' && /^[xyz]$/.test(name)) store = 'float';
        left = f?.dims ?? 0; j += 2; continue;
      }
      return { end: j, store, whole: left > 0 };
    }
  }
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
      if ((S(j - 1) === '.' || S(j - 1) === '->') && (K(j - 2) === 'id' || S(j - 2) === ')' || S(j - 2) === ']')) { j -= 2; continue; }
      return j;
    }
  }
  /** Whether the tokens in [a, b) make an integer value, by the C rule that one float operand makes it float. */
  function isIntegerRange(a: number, b: number): boolean {
    for (let n = a; n < b; n++) {
      const t = S(n), kind = K(n);
      if (kind === 'str' || t === 'String' || t === 'float' || t === 'double') return false;
      if (kind === 'num' && /[.eE]/.test(t) && !/^0[xX]/.test(t)) return false;
      if (kind === 'id' && S(n - 1) !== '.' && S(n - 1) !== '->') {
        if (S(n + 1) === '(') {
          if (funcStore.get(t) === 'float' || FLOAT_FUNCTIONS.has(t)) return false;
        } else { const st = chain(n).store; if (st === 'float' || st === 'string' || lookup(t) === 'string' || floatDefines.has(t)) return false; }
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
      if ((S(j) === '.' || S(j) === '->') && K(j + 1) === 'id') j += 2;
      else if (S(j) === '[' || S(j) === '(') j = match(j) + 1;
      else return j;
    }
  }

  /** Rewrites `name = x`, `name op= x` and `name++` statements on integer variables so they wrap. */
  function assignment(k: number): void {
    if (K(k) !== 'id') return;
    const c = chain(k), store = c.store, j = c.end;
    // a struct is copied, not shared
    if (S(j) === '=' && store?.startsWith('class:') && structs.has(store.slice(6)) && !c.whole && !pointers.has(S(k))) {
      const cls = store.slice(6), end = exprEnd(j + 1);
      if (S(j + 1) === '{') { for (let n = j + 1; n < end; n++) if (S(n) === '{' || S(n) === '}') { set(n, S(n) === '{' ? '[' : ']'); listBraces.add(n); } before(j + 1, `new ${cls}(`, end - 1); } else before(j + 1, '__copy(', end - 1);
      after(end - 1, ')');
      return;
    }
    if (!store || !WRAP[store] || c.whole) return;
    const op = S(j);
    const lhs = Array.from({ length: j - k }, (_, n) => (S(k + n) === '->' ? '.' : out[sig[k + n]])).join('');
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
      if (s === '->') set(k, '.');
      if (s === '::') {
        if (enums.has(S(k - 1))) { set(k - 1, ''); set(k, ''); }
        else if (LIB_CLASS_NAMES.includes(S(k - 1))) set(k, '.');
        else err(i, ':: (C++ scopes) is not supported in sketches here.');
      }
      const unary = (s === '&' || s === '*') && K(k + 1) === 'id' && (kindBefore(k) || (s === '*' && stmtStart(k)));
      if (unary && s === '&') {
        const c = chain(k + 1), name = S(k + 1), st = c.store;
        if (c.whole || (c.end === k + 2 && isObject(name)) || st?.startsWith('class:')) set(k, '');
        else {
          const text = Array.from({ length: c.end - k - 1 }, (_, n) => (S(k + 1 + n) === '->' ? '.' : S(k + 1 + n))).join('');
          before(k, `__ref(() => ${renames.get(name) ?? ''}${renames.has(name) ? text.slice(name.length) : text}, (v) => { ${renames.has(name) ? renames.get(name)! + text.slice(name.length) : text} = v; }, '${st ?? 'any'}')`);
          for (let n = k; n < c.end; n++) set(n, '');
          k = c.end - 1;
        }
      }
      if (unary && s === '*') {
        if (pointers.has(S(k + 1)) && lookup(S(k + 1)) !== 'i8') { set(k, ''); after(k + 1, '.v'); }
        else err(i, 'Stepping through memory with a pointer is not supported here. Use an array and an index.');
      }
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
    if (s === 'typedef' && S(k + 1) !== 'struct' && S(k + 1) !== 'enum') { const end = exprEnd(k + 1, false); for (let n = k; n <= end && n < sig.length; n++) set(n, ''); k = end; continue; }
    if (s === 'typedef') { set(k, ''); continue; }
    if (s === 'struct' && classes.has(S(k + 1)) && S(k + 2) === ';') { set(k, ''); set(k + 1, ''); set(k + 2, ''); k += 2; continue; }
    if (s === 'struct' && !(classes.has(S(k + 1)) && S(k + 2) !== '{')) { k = structAt(k); continue; }
    if (s === 'class' || s === 'union' || s === 'template' || s === 'goto' || s === 'namespace') {
      err(i, `${s} is not supported in sketches here.`);
      continue;
    }
    if (s === 'enum') {
      // enum Name { A, B = 4, C };  ->  const A = 0, B = 4, C = 5;
      const first = S(k + 1) === 'class' ? k + 2 : k + 1, name = K(first) === 'id' ? first : -1;
      const open0 = name >= 0 ? first + 1 : first, open = S(open0) === ':' ? open0 + 2 : open0;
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
      // typedef enum { } Name;  and  enum { } state;
      else if (K(close + 1) === 'id') { const n = close + 1; if (enums.has(S(n))) { set(n, ''); if (S(n + 1) === ';') set(n + 1, ''); } else { scopes[scopes.length - 1].set(S(n), 'i16'); before(n, ' let '); if (S(n + 1) === ';') after(n, ' = 0'); } k = n; continue; }
      k = close;
      continue;
    }
    if (s === 'sizeof' && S(k + 1) === '(') {
      const close = match(k + 1);
      const words = Array.from({ length: close - k - 2 }, (_, n) => S(k + 2 + n)), c = K(k + 2) === 'id' ? chain(k + 2) : null;
      if (words.length === 1 && structs.has(words[0])) { set(k, '__sizeof'); set(k + 2, `new ${words[0]}()`); k = close; }
      else if (c && c.end === close && !c.whole && c.store && SIZE[c.store] && !defines.has(words[0])) { for (let n = k; n <= close; n++) set(n, ''); set(k, String(SIZE[c.store])); k = close; }
      else if (words.length && words.every((w) => TYPE_WORDS.has(w) || enums.has(w) || w === '*')) {
        const st = words.includes('*') ? 'u16' : storeOf(words);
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
    if (S(k - 1) === '(' && isType(k)) {
      let j = k;
      while (isType(j) || S(j) === '*') j++;
      if (S(j) === ')' && j > k && (['(', '-', '!', '~', '&', '*'].includes(S(j + 1)) || ['id', 'num', 'chr', 'str'].includes(K(j + 1) ?? ''))) {
        const words = Array.from({ length: j - k }, (_, n) => S(k + n));
        const st = storeOf(words);
        const amp = S(j + 1) === '&' || S(j + 1) === '*', end = operandEnd(amp ? j + 2 : j + 1);
        for (let n = k - 1; n <= j; n++) set(n, '');
        if (words.includes('*')) { const cls = st.startsWith('class:') ? st.slice(6) : ''; if (structs.has(cls)) { before(j + 1, `__view(${cls}, `, end - 1); after(end - 1, ')'); } }
        else if (st.startsWith('class:')) { /* already one */ }
        else if (WRAP[st]) wrapRange(j + 1, end, st);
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
      const nameK = j, pointer = words.includes('*');
      if (K(nameK) === 'id' && !isType(nameK) && S(nameK + 1) !== '.' && !(words.length === 1 && QUALIFIERS.has(words[0]) && words[0] !== 'const')) {
        const store = pointer && !words.includes('char') && !storeOf(words).startsWith('class:') ? 'any' : storeOf(words);
        const isConst = words.includes('const') || words.includes('constexpr');
        for (let n = k; n < nameK; n++) set(n, '');
        // a function definition or prototype at the top level
        if (S(nameK + 1) === '(' && depth === 0 && (S(match(nameK + 1) + 1) === '{' || isPrototype(nameK + 1))) {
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
            const cls = store.startsWith('class:') ? store.slice(6) : '';
            if (S(d + 1) === '[' || cls) {
              const dims: string[] = [];
              let q = d + 1;
              while (S(q) === '[') { const c = match(q); dims.push(Array.from({ length: c - q - 1 }, (_, n) => out[sig[q + 1 + n]]).join('')); q = c + 1; }
              if (dims.length) arrays.set(name, dims.length);
              const list = S(q) === '=' ? Array.from({ length: e - q - 1 }, (_, n) => { const x = toks[sig[q + 1 + n]]; return x.s === '{' ? '[' : x.s === '}' ? ']' : x.k === 'chr' ? String(charCode(x.s) ?? 0) : x.k === 'num' ? jsNumber(x.s) : x.s; }).join('') : '';
              const fresh = cls ? `() => new ${cls}()` : store === 'string' ? '""' : store === 'bool' ? 'false' : '0';
              decl.push(`${renamed} = ${dims.length ? (list ? (cls ? `__new(${cls}, ${list})` : `__typed(${list}, '${store}')`) : `__arr([${dims.join(', ')}], ${fresh}, '${store}')`) : `new ${cls}(${S(q) === '(' ? Array.from({ length: e - q - 2 }, (_, n) => S(q + 1 + n)).join('') : ''})`}`);
              d = e + 1;
              continue;
            }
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
          const cls = store.startsWith('class:') ? store.slice(6) : null, inner = S(d - 1) === '*' || pointer;
          if (dims.length) arrays.set(name, dims.length); else arrays.delete(name);
          if (inner) pointers.add(name); else pointers.delete(name);
          if (S(e) === ':') {
            if (S(e + 1) === '{') { const c = match(e + 1); if (!int32) err(sig[e + 1], `This board cannot loop over a bare {...} list. Name it first: const int LIST[] = {...}; then for (int x : LIST).`); set(e + 1, '['); set(c, ']'); listBraces.add(e + 1); listBraces.add(c); }
            set(e, ' of '); break;
          }
          if (S(e) === '(' && !cls) { const c = match(e); set(e, ' = ('); wrapRange(e + 1, c, store); e = c + 1; }
          else if (S(e) === '{' && !cls && !dims.length) { const c = match(e); set(e, c === e + 1 ? ' = (0' : ' = ('); set(c, ')'); listBraces.add(e); listBraces.add(c); e = c + 1; }
          else if (S(e) === '{' && cls && !dims.length) { const c = match(e); for (let n = e; n <= c; n++) if (S(n) === '{' || S(n) === '}') { set(n, S(n) === '{' ? '[' : ']'); listBraces.add(n); } before(e, ` = new ${cls}(`); after(c, ')'); e = c + 1; }
          else if (S(e) === '(' && cls) {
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
              // char text[] = "hello" stays a string; with a length it is that many characters
              if (S(e + 1) === '{') { before(e + 1, cls ? `__new(${cls}, ` : '__typed(', end - 1); after(end - 1, cls ? ')' : `${dims[0] ? `, '${store}', ${dims[0]}` : `, '${store}'`})`); }
              else if (dims[0] && K(e + 1) === 'str' && end === e + 2) { before(e + 1, '__chars(', end - 1); after(end - 1, `, ${dims[0]}, '${store}')`); }
            } else if (cls && S(e + 1) === '{') {
              for (let n = e + 1; n < end; n++) if (S(n) === '{' || S(n) === '}') { set(n, S(n) === '{' ? '[' : ']'); listBraces.add(n); }
              before(e + 1, `new ${cls}(`, end - 1); after(end - 1, ')');
            } else if (cls && structs.has(cls) && !inner && K(e + 1) === 'id' && !classes.has(S(e + 1))) {
              before(e + 1, '__copy(', end - 1); after(end - 1, ')');
            } else if (!inner) {
              wrapRange(e + 1, end, store);
            }
            e = end;
          } else if (dims.length) {
            const fill = store === 'string' ? '""' : store === 'bool' ? 'false' : cls ? `() => new ${cls}()` : '0';
            before(e, ` = __arr([${dims.map((x) => x || '0').join(', ')}], ${fill}, '${cls ? 'any' : store}')`);
          } else {
            const init = inner ? 'null' : cls ? `new ${cls}()` : store === 'string' ? '""' : store === 'bool' ? 'false' : store === 'any' && isConst ? 'undefined' : '0';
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

    // Keypad keypad = Keypad(...): a library object made in place
    if (LIB_CLASS_NAMES.includes(s) && S(k + 1) === '(') { before(k, 'new '); continue; }
    if (structs.has(s) && S(k + 1) === '{') { const c = match(k + 1); before(k, 'new '); for (let n = k + 1; n <= c; n++) if (S(n) === '{' || S(n) === '}') { set(n, S(n) === '{' ? '[' : ']'); listBraces.add(n); } after(k, '('); after(c, ')'); continue; }
    // C++ style conversions: int(x), byte(x), float(x)
    if (TYPE_WORDS.has(s) && S(k + 1) === '(' && s !== 'String') {
      const st = storeOf([s]);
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
    // library calls that wait: Serial.parseInt(), dht.readTemperature(), stepper.step(100) ...
    if (S(k - 1) !== '.' && S(k - 1) !== '->') {
      let j = k + 1;
      while (S(j) === '[') j = match(j) + 1;
      if ((S(j) === '.' || S(j) === '->') && K(j + 1) === 'id' && S(j + 2) === '(') {
        const st = lookup(s), waits = st?.startsWith('class:') ? LIB_CLASSES[st.slice(6)] : !st ? LIB_OBJECTS[s] : undefined;
        if (waits?.includes(S(j + 1))) { const c = match(j + 2); before(k, '(await ', c); after(c, ')'); }
      }
    }
    // Serial.print(x) prints a float with 2 decimals and a char as a letter, as on the board
    if (S(k - 1) === '.' && /^(print|println)$/.test(s) && S(k + 1) === '(') {
      const a = k + 2;
      const end = exprEnd(a);
      if (end <= a) continue;
      // a float expression prints with decimals, and Serial.print(x, 2) means 2 decimals rather than binary
      let text = false;
      for (let n = a; n < end; n++) {
        if (K(n) === 'str' || S(n) === 'String' || (K(n) === 'id' && S(n - 1) !== '.' && S(n + 1) !== '(' && lookup(S(n)) === 'string')) text = true;
      }
      const c = K(a) === 'id' ? chain(a) : null;
      if (!text && !isIntegerRange(a, end)) {
        before(a, '__fl(', end - 1);
        after(end - 1, ')');
      } else if (c && c.end === end && !c.whole && c.store === 'i8' && !pointers.has(S(a))) {
        before(a, '__ch(', end - 1);
        after(end - 1, ')');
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

  /** Whether a & or * at k stands before one value rather than between two. */
  function kindBefore(k: number): boolean {
    const p = S(k - 1), kp = K(k - 1);
    if (p === 'return') return true;
    return kp === 'op' && ![')', ']', '++', '--'].includes(p) ? true : p === ')' && out[sig[k - 1]] === '';
  }

  /** struct Name { int x; char text[8]; } things;  becomes a class whose objects start at zero. Returns where it ends. */
  function structAt(k: number): number {
    const named = K(k + 1) === 'id', open = named ? k + 2 : k + 1;
    if (S(open) !== '{') { err(sig[k], 'Write the struct with its fields: struct Name { int x; };'); return exprEnd(k, false); }
    const close = match(open), isTypedef = S(k - 1) === 'typedef', tail = exprEnd(close + 1, false);
    let name = named ? S(k + 1) : '';
    const second = isTypedef && K(close + 1) === 'id' ? S(close + 1) : '';
    if (!name) name = second || `Struct${k}`;
    const fields = new Map<string, { store: Store; dims: number }>(), list: string[] = [], inner = new Set<string>(), starts: string[] = [];
    for (let j = open + 1; j < close;) {
      const end = exprEnd(j, false), words: string[] = [];
      let n = j;
      while (n < end && (isType(n) || S(n) === '*')) words.push(S(n++));
      if (!words.length || n >= end) { err(sig[Math.min(j, sig.length - 1)], 'This line in the struct could not be read. A struct here holds only plain fields, such as int x;'); break; }
      const store = words.includes('*') && !words.includes('char') ? 'any' : words.includes('*') ? 'string' : storeOf(words), cls = store.startsWith('class:') ? store.slice(6) : '';
      if (cls) inner.add(cls);
      while (n < end) {
        const e = exprEnd(n), field = S(n), dims: string[] = [];
        if (S(n + 1) === '(') { err(sig[n], `${name}::${field}() is a function inside a struct, which is not supported here. Write it as an ordinary function.`); break; }
        let q = n + 1;
        while (S(q) === '[') { const c = match(q); dims.push(Array.from({ length: c - q - 1 }, (_, x) => out[sig[q + 1 + x]]).join('')); q = c + 1; }
        if (S(q) === '=') starts.push(`${JSON.stringify(field)}: () => (${Array.from({ length: e - q - 1 }, (_, x) => { const t = toks[sig[q + 1 + x]]; return t.k === 'num' ? jsNumber(t.s) : t.k === 'chr' ? String(charCode(t.s) ?? 0) : t.s === '{' ? '[' : t.s === '}' ? ']' : t.s; }).join(' ')})`);
        fields.set(field, { store, dims: dims.length });
        list.push(`['${field}', '${cls ? 'any' : store}'${dims.length || cls ? `, [${dims.join(', ')}]` : ''}${cls ? `, '${cls}'` : ''}]`);
        n = e + 1;
      }
      j = end + 1;
    }
    for (const n of [name, second].filter(Boolean)) { structs.set(n, fields); classes.add(n); }
    const lines = Array.from({ length: close - k + 1 }, (_, n) => n + k);
    for (const n of lines) set(n, '');
    set(k, `const ${name} = __struct([${list.join(', ')}], {${[...inner].join(', ')}}, {${starts.join(', ')}});${second && second !== name ? ` const ${second} = ${name};` : ''}`);
    if (isTypedef) { for (let n = close + 1; n <= tail && n < sig.length; n++) set(n, ''); return tail; }
    // struct { } a, b;
    if (S(close + 1) === ';') { set(close + 1, ''); return close + 1; }
    const decl: string[] = [];
    for (let d = close + 1; d < tail;) {
      const e = exprEnd(d), v = S(d), dims: string[] = [];
      let q = d + 1;
      while (S(q) === '[') { const c = match(q); dims.push(Array.from({ length: c - q - 1 }, (_, x) => out[sig[q + 1 + x]]).join('')); q = c + 1; }
      scopes[scopes.length - 1].set(v, `class:${name}`);
      if (dims.length) arrays.set(v, dims.length);
      const init = S(q) === '=' ? Array.from({ length: e - q - 1 }, (_, x) => { const t = toks[sig[q + 1 + x]]; return t.k === 'num' ? jsNumber(t.s) : t.k === 'chr' ? String(charCode(t.s) ?? 0) : t.s === '{' ? '[' : t.s === '}' ? ']' : t.s; }).join('') : '';
      decl.push(`${v} = ${dims.length ? (init ? `__new(${name}, ${init})` : `__arr([${dims.join(', ')}], () => new ${name}(), 'any')`) : `new ${name}(${init})`}`);
      d = e + 1;
    }
    for (let n = close + 1; n < tail; n++) set(n, '');
    set(close + 1, ` let ${decl.join(', ')}`);
    return tail;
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
    const types = new Map<string, Store>(), fresh = new Set<string>();
    let j = open + 1;
    if (S(j) === 'void' && S(j + 1) === ')') { set(j, ''); return types; }
    while (j < close) {
      const end = Math.min(exprEnd(j), close);
      const words: string[] = [];
      let name = -1;
      for (let n = j; n < end; n++) {
        if (S(n) === '=') break;
        if (isType(n) || S(n) === '*' || S(n) === '&') { words.push(S(n)); set(n, ''); }
        else if (S(n) === '[') { const c = match(n); for (let q = n; q <= c; q++) set(q, ''); if (name >= 0) arrays.set(S(name), (arrays.get(S(name)) ?? 0) + 1); n = c; }
        else if (K(n) === 'id' && name < 0) name = n;
      }
      if (name >= 0) {
        const st = storeOf(words), v = S(name);
        types.set(v, st);
        if (!fresh.has(v) && S(name + 1) !== '[') arrays.delete(v);
        fresh.add(v);
        if (words.includes('*') && !words.includes('char')) pointers.add(v); else pointers.delete(v);
        if (words.includes('*') && !st.startsWith('class:')) arrays.set(v, 1);
        if (words.includes('&') && !st.startsWith('class:') && st !== 'string' && !words.includes('const')) err(sig[name], `${v} is passed by reference, which is not supported for plain numbers here. Return the value, or use a global variable.`);
      } else if (words.length && !(words.length === 1 && words[0] === 'void')) set(j, `__unused${j}`);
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
