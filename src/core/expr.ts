// Evaluates numeric input such as "40", "2*12.5", "(80-16)/3" or "1.5in".
// Units: mm (default), cm, m, in. Returns millimetres.

const UNIT: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4 };

export function evalLength(input: string): number {
  return evaluate(input, true);
}

export function evalNumber(input: string): number {
  return evaluate(input, false);
}

function evaluate(input: string, allowUnits: boolean): number {
  const src = input.trim().toLowerCase();
  if (!src) throw new Error('Enter a value');
  let i = 0;
  const peek = () => src[i];
  const skip = () => { while (src[i] === ' ') i++; };

  function number(): number {
    skip();
    const start = i;
    while (i < src.length && /[0-9.]/.test(src[i])) i++;
    if (start === i) throw new Error(`Unexpected "${src[i] ?? 'end'}"`);
    const v = Number(src.slice(start, i));
    if (!Number.isFinite(v)) throw new Error(`Bad number "${src.slice(start, i)}"`);
    skip();
    if (allowUnits) {
      for (const u of ['mm', 'cm', 'in', 'm', '"']) {
        if (src.startsWith(u, i) && !/[a-z]/.test(src[i + u.length] ?? '')) {
          i += u.length;
          return v * UNIT[u];
        }
      }
    }
    return v;
  }
  function factor(): number {
    skip();
    if (peek() === '-') { i++; return -factor(); }
    if (peek() === '+') { i++; return factor(); }
    if (peek() === '(') {
      i++;
      const v = expr();
      skip();
      if (peek() !== ')') throw new Error('Missing ")"');
      i++;
      skip();
      return v;
    }
    return number();
  }
  function term(): number {
    let v = factor();
    for (;;) {
      skip();
      const c = peek();
      if (c === '*') { i++; v *= factor(); } else if (c === '/') {
        i++;
        const d = factor();
        if (d === 0) throw new Error('Division by zero');
        v /= d;
      } else return v;
    }
  }
  function expr(): number {
    let v = term();
    for (;;) {
      skip();
      const c = peek();
      if (c === '+') { i++; v += term(); } else if (c === '-') { i++; v -= term(); } else return v;
    }
  }
  const v = expr();
  skip();
  if (i < src.length) throw new Error(`Unexpected "${src[i]}"`);
  return v;
}

export function fmt(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return '–';
  const r = Number(n.toFixed(digits));
  return Object.is(r, -0) ? '0' : String(r);
}

const FUNCTIONS: Record<string, (...a: number[]) => number> = {
  sin: (a) => Math.sin((a * Math.PI) / 180), cos: (a) => Math.cos((a * Math.PI) / 180), tan: (a) => Math.tan((a * Math.PI) / 180),
  asin: (a) => (Math.asin(a) * 180) / Math.PI, acos: (a) => (Math.acos(a) * 180) / Math.PI, atan: (a) => (Math.atan(a) * 180) / Math.PI,
  atan2: (a, b) => (Math.atan2(a, b) * 180) / Math.PI, sqrt: Math.sqrt, abs: Math.abs, min: Math.min, max: Math.max,
  floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign, mod: (a, b) => ((a % b) + b) % b,
};

/** Evaluates an expression with named values and functions (angles in degrees), such as "W/2 - t" or "20*cos(i*45)". */
export function evalWith(input: string, vars: Record<string, number>): number {
  const src = input;
  let i = 0;
  const skip = () => { while (src[i] === ' ') i++; };
  const fail = (what: string): never => { throw new Error(`"${input}": ${what}`); };
  function atom(): number {
    skip();
    if (src[i] === '(') { i++; const v = sum(); skip(); if (src[i] !== ')') fail('a ")" is missing'); i++; return v; }
    if (src[i] === '-') { i++; return -power(); }
    if (src[i] === '+') { i++; return power(); }
    const n = /^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(src.slice(i));
    if (n) { i += n[0].length; return Number(n[0]); }
    const w = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (!w) return fail(`"${src[i] ?? 'end'}" is not expected here`);
    i += w[0].length;
    skip();
    if (src[i] === '(') {
      const f = FUNCTIONS[w[0].toLowerCase()];
      if (!f) return fail(`there is no function ${w[0]} (${Object.keys(FUNCTIONS).join(', ')})`);
      i++;
      const args: number[] = [sum()];
      skip();
      while (src[i] === ',') { i++; args.push(sum()); skip(); }
      if (src[i] !== ')') fail('a ")" is missing');
      i++;
      return f(...args);
    }
    if (Object.prototype.hasOwnProperty.call(vars, w[0])) return vars[w[0]];
    if (/^pi$/i.test(w[0])) return Math.PI;
    return fail(`${w[0]} is not one of the named values${Object.keys(vars).length ? ` (${Object.keys(vars).join(', ')})` : ''}`);
  }
  function power(): number { const a = atom(); skip(); if (src[i] === '^') { i++; return a ** power(); } return a; }
  function product(): number {
    let a = power();
    for (;;) {
      skip();
      if (src[i] === '*') { i++; a *= power(); } else if (src[i] === '/') { i++; a /= power(); } else return a;
    }
  }
  function sum(): number {
    let a = product();
    for (;;) {
      skip();
      if (src[i] === '+') { i++; a += product(); } else if (src[i] === '-') { i++; a -= product(); } else return a;
    }
  }
  const v = sum();
  skip();
  if (i < src.length) fail(`"${src[i]}" is not expected here`);
  if (!Number.isFinite(v)) fail('it does not come to a number');
  return v;
}
