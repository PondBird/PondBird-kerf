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
