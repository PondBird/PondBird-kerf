/**
 * Works out the voltages of a circuit: nodal analysis, with Newton's method for
 * the parts that are not straight resistors and small steps of time for the
 * ones that remember (capacitors, coils, motors).
 *
 * Every source has some resistance in life, so each is a current into a
 * conductance here and the sums stay plain nodal ones. Node -1 is a pin with
 * nothing on it, where no current can flow.
 */
export class Solver {
  readonly G: Float64Array;
  readonly I: Float64Array;
  v: Float64Array;
  private next: Float64Array;
  /** What each node is joined to by, S: nothing much means it is floating. */
  readonly tied: Float64Array;
  /** Length of the step being solved, s. */
  dt = 1e-3;
  constructor(readonly n: number) {
    this.G = new Float64Array(n * n);
    this.I = new Float64Array(n);
    this.v = new Float64Array(n);
    this.next = new Float64Array(n);
    this.tied = new Float64Array(n);
  }
  V(a: number): number { return a < 0 ? 0 : this.v[a]; }
  /** Volts from b up to a. */
  d(a: number, b: number): number { return a < 0 || b < 0 ? 0 : this.v[a] - this.v[b]; }
  /** A conductance between two nodes. */
  g(a: number, b: number, g: number) {
    if (a < 0 || b < 0 || a === b) return;
    const { G, n } = this;
    G[a * n + a] += g; G[b * n + b] += g; G[a * n + b] -= g; G[b * n + a] -= g;
  }
  /** A current that leaves a and arrives at b. */
  i(a: number, b: number, amps: number) {
    if (a < 0 || b < 0) return;
    this.I[a] -= amps; this.I[b] += amps;
  }
  /** A current from a to b of g times the volts from d up to c. */
  gm(a: number, b: number, c: number, d: number, g: number) {
    if (a < 0 || b < 0) return;
    const { G, n } = this;
    if (c >= 0) { G[a * n + c] += g; G[b * n + c] -= g; }
    if (d >= 0) { G[a * n + d] -= g; G[b * n + d] += g; }
  }
  /** A current from a to b given at the volts across it now, with its slope: for anything that is not straight. */
  curve(a: number, b: number, amps: number, slope: number) {
    this.g(a, b, slope);
    this.i(a, b, amps - slope * this.d(a, b));
  }
  /** Volts `volts` from b up to a, behind a resistance. */
  source(a: number, b: number, volts: number, ohms: number) {
    this.g(a, b, 1 / ohms);
    this.i(b, a, volts / ohms);
  }

  /** Finds the voltages; false when it did not settle. */
  solve(stamp: () => void, tries = 60): boolean {
    const { G, I, n, tied } = this;
    if (!n) return true;
    for (let k = 0; k < tries; k++) {
      G.fill(0); I.fill(0);
      stamp();
      for (let a = 0; a < n; a++) { tied[a] = G[a * n + a]; G[a * n + a] += 1e-11; }
      this.lu();
      let worst = 0;
      // past the first tries, smaller steps stop it hopping between two answers
      const step = k < 12 ? 1 : k < 30 ? 0.5 : 0.2;
      for (let a = 0; a < n; a++) {
        const x = Number.isFinite(this.next[a]) ? this.next[a] : 0, d = Math.max(-200, Math.min(200, x - this.v[a]));
        worst = Math.max(worst, Math.abs(d));
        this.v[a] += d * step;
      }
      if (worst < 1e-5 && k > 0) return true;
    }
    return false;
  }

  private lu() {
    const { G, n } = this, x = this.next;
    x.set(this.I);
    for (let k = 0; k < n; k++) {
      let p = k, best = Math.abs(G[k * n + k]);
      for (let r = k + 1; r < n; r++) { const q = Math.abs(G[r * n + k]); if (q > best * 1.0001) { best = q; p = r; } }
      if (p !== k) {
        for (let c = k; c < n; c++) { const t = G[k * n + c]; G[k * n + c] = G[p * n + c]; G[p * n + c] = t; }
        const t = x[k]; x[k] = x[p]; x[p] = t;
      }
      const d = G[k * n + k];
      if (Math.abs(d) < 1e-30) { G[k * n + k] = 1e-30; continue; }
      for (let r = k + 1; r < n; r++) {
        const f = G[r * n + k] / d;
        if (f === 0) continue;
        for (let c = k + 1; c < n; c++) { const u = G[k * n + c]; if (u !== 0) G[r * n + c] -= f * u; }
        x[r] -= f * x[k];
      }
    }
    for (let k = n - 1; k >= 0; k--) {
      let s = x[k];
      for (let c = k + 1; c < n; c++) { const u = G[k * n + c]; if (u !== 0) s -= u * x[c]; }
      x[k] = s / G[k * n + k];
    }
  }
}

/** Current and slope of a diode with some resistance of its own, at the volts across the whole of it. */
export function diodeAt(v: number, is: number, nvt: number, rs: number): [number, number] {
  if (v <= 0) return [v * 1e-10, 1e-10];
  let x = Math.min(v, nvt * Math.log(v / rs / is + 1));
  for (let k = 0; k < 30; k++) {
    const e = Math.exp(x / nvt), f = x + rs * is * (e - 1) - v, dx = f / (1 + (rs * is * e) / nvt);
    x -= dx;
    if (Math.abs(dx) < 1e-9) break;
  }
  const e = Math.exp(x / nvt), g = (is * e) / nvt;
  return [is * (e - 1) + v * 1e-10, g / (1 + g * rs) + 1e-10];
}
/** A diode described by its drop at a current. */
export function diodeModel(vf: number, at: number, rs: number, nvt = 0.05): (v: number) => [number, number] {
  const is = at / (Math.exp((vf - at * rs) / nvt) - 1);
  return (v) => diodeAt(v, is, nvt, rs);
}
