/**
 * Turning a traced edge into the shape it really is: sharp corners kept sharp,
 * straight edges straight and curves smooth (instead of a fixed number of points),
 * and a check of how well the simple shapes (a circle, a rectangle, a rounded
 * rectangle, an ellipse, a regular polygon; a cylinder or a cone for a turned
 * profile) fit, so the assistant uses one only when it really matches.
 * Pure: pixel coordinates in and out.
 */
import type { Vec2 } from '../core/types';
import type { Mask } from './vision';

// ---------------------------------------------------------------------------
// Small geometry helpers
// ---------------------------------------------------------------------------

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);

/** Signed turn from direction a to direction b, in radians (-π to π). */
function turn(a: Vec2, b: Vec2): number {
  return Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Distance from a point to a polyline (closed: back to its start). */
function polyDist(p: Vec2, poly: Vec2[], closed: boolean): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) best = Math.min(best, segDist(p, poly[i], poly[(i + 1) % n]));
  return best;
}

/** Points along a polyline about `step` apart (closed: round to its start, not repeated). */
export function resample(pts: Vec2[], closed: boolean, step = 1): Vec2[] {
  if (pts.length < 2) return pts.slice();
  const out: Vec2[] = [pts[0]];
  const segs = closed ? pts.length : pts.length - 1;
  let carry = 0;
  for (let i = 0; i < segs; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const l = len(sub(b, a));
    let t = step - carry;
    while (t <= l + 1e-9) {
      out.push([a[0] + ((b[0] - a[0]) * t) / l, a[1] + ((b[1] - a[1]) * t) / l]);
      t += step;
    }
    carry = l - (t - step);
  }
  if (closed) {
    const last = out[out.length - 1];
    if (len(sub(last, out[0])) < step * 0.5) out.pop();
  } else {
    const end = pts[pts.length - 1], last = out[out.length - 1];
    if (len(sub(end, last)) > 1e-6) {
      if (len(sub(end, last)) < step * 0.5 && out.length > 1) out[out.length - 1] = end;
      else out.push(end);
    }
  }
  return out;
}

/** Ramer–Douglas–Peucker on an open line. */
function rdp(pts: Vec2[], eps: number): Vec2[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(pts[i], pts[a], pts[b]);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > eps) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** The same round a closed ring, split at the point farthest from its first. */
function rdpRing(pts: Vec2[], eps: number): Vec2[] {
  if (pts.length < 4) return pts.slice();
  let far = 0, best = -1;
  pts.forEach((p, i) => { const d = len(sub(p, pts[0])); if (d > best) { best = d; far = i; } });
  const a = rdp(pts.slice(0, far + 1), eps);
  const b = rdp([...pts.slice(far), pts[0]], eps);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

/** A line through points by least squares: a point on it and its direction, and how far the points stray (RMS). */
function fitLine(pts: Vec2[]): { p: Vec2; d: Vec2; rms: number } {
  const n = pts.length;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const d: Vec2 = [Math.cos(a), Math.sin(a)];
  let e = 0;
  for (const [x, y] of pts) e += ((x - mx) * -d[1] + (y - my) * d[0]) ** 2;
  return { p: [mx, my], d, rms: Math.sqrt(e / n) };
}

function intersect(l1: { p: Vec2; d: Vec2 }, l2: { p: Vec2; d: Vec2 }): Vec2 | null {
  const den = l1.d[0] * l2.d[1] - l1.d[1] * l2.d[0];
  if (Math.abs(den) < 0.05) return null;
  const t = ((l2.p[0] - l1.p[0]) * l2.d[1] - (l2.p[1] - l1.p[1]) * l2.d[0]) / den;
  return [l1.p[0] + t * l1.d[0], l1.p[1] + t * l1.d[1]];
}

// ---------------------------------------------------------------------------
// Corners, straights and curves
// ---------------------------------------------------------------------------

export interface Curve {
  /** About the middle of the curve. */
  at: Vec2;
  radius: number;
  /** How far it turns, degrees. */
  turn: number;
}

export interface FittedLine {
  /** The outline (or open line): corners exact, straights as two points, curves dense. */
  points: Vec2[];
  /** The sharp corners. */
  corners: Vec2[];
  /** Curved stretches, with their radius. */
  curves: Curve[];
  /** True when every stretch between corners is straight. */
  straight: boolean;
}

/**
 * An edge's stretches between its sharp corners, each smoothed of pixel steps
 * (the corners stay put; where two straight edges meet, the corner goes where they
 * cross). A ring with no corners is one cyclic stretch. Null when the edge is too
 * short to judge.
 */
function edgeRuns(raw: Vec2[], closed: boolean): { P: Vec2[]; smoothed: Vec2[][]; cyclic: boolean } | null {
  const P = resample(raw, closed, 1);
  const N = P.length;
  if (N < 12) return null;
  const k2 = Math.max(5, Math.min(12, Math.round(N / 100)));
  const k1 = Math.max(2, Math.round(k2 / 3));
  const at = (i: number) => P[closed ? ((i % N) + N) % N : Math.max(0, Math.min(N - 1, i))];
  const turnAt = (i: number, k: number) => {
    if (!closed && (i - k < 0 || i + k > N - 1)) return 0;
    return turn(sub(at(i), at(i - k)), sub(at(i + k), at(i)));
  };
  const t1 = new Float64Array(N), t2 = new Float64Array(N);
  for (let i = 0; i < N; i++) { t1[i] = Math.abs(turnAt(i, k1)); t2[i] = Math.abs(turnAt(i, k2)); }
  const idx = (i: number) => (closed ? ((i % N) + N) % N : i);
  // sharp corners: a clear turn, the largest near it, and as sharp close up as from further off
  let cand: number[] = [];
  for (let i = 0; i < N; i++) {
    if (!closed && (i < k2 || i > N - 1 - k2)) continue;
    if (t2[i] < 0.56) continue;
    let isMax = true;
    for (let j = -k2; j <= k2 && isMax; j++) {
      if (!j) continue;
      const v = t2[idx(i + j)];
      if (v > t2[i] || (v === t2[i] && j < 0)) isMax = false;
    }
    if (!isMax) continue;
    let best = i, bv = -1;
    for (let j = -k1; j <= k1; j++) { const v = t1[idx(i + j)]; if (v > bv) { bv = v; best = idx(i + j); } }
    if (bv >= 0.6 * t2[i]) cand.push(best);
  }
  cand = [...new Set(cand)].sort((a, b) => a - b);
  // keep corners at least k2 apart (the sharper of a close pair)
  const corners: number[] = [];
  for (const c of cand) {
    const prev = corners[corners.length - 1];
    if (prev !== undefined && c - prev < k2) { if (t2[c] > t2[prev]) corners[corners.length - 1] = c; continue; }
    corners.push(c);
  }
  if (closed && corners.length > 1 && corners[0] + N - corners[corners.length - 1] < k2) {
    if (t2[corners[0]] >= t2[corners[corners.length - 1]]) corners.pop(); else corners.shift();
  }

  // the stretches between breaks
  const breaks = closed ? corners : [0, ...corners, N - 1];
  const runs: Vec2[][] = [];
  if (closed && !breaks.length) runs.push(P.slice());
  else {
    const count = closed ? breaks.length : breaks.length - 1;
    for (let j = 0; j < count; j++) {
      const a = breaks[j], b = closed ? breaks[(j + 1) % breaks.length] : breaks[j + 1];
      // from one break to the next; with a single corner, all the way round to it again
      const run: Vec2[] = [P[a]];
      for (let i = idx(a + 1); i !== b && run.length <= N; i = idx(i + 1)) run.push(P[i]);
      run.push(P[b]);
      runs.push(run);
    }
  }
  const cyclic = closed && !corners.length;
  // smooth the pixel steps out; a stretch's ends (the corners) stay put
  const smooth = (run: Vec2[]): Vec2[] => {
    let cur = run;
    const n = run.length;
    for (let pass = 0; pass < 2; pass++) {
      const next: Vec2[] = cur.map((p, i) => {
        const w = cyclic ? 2 : Math.min(2, i, n - 1 - i);
        if (w <= 0) return p;
        let sx = 0, sy = 0;
        for (let j = -w; j <= w; j++) { const q = cur[cyclic ? (i + j + n) % n : i + j]; sx += q[0]; sy += q[1]; }
        return [sx / (2 * w + 1), sy / (2 * w + 1)] as Vec2;
      });
      cur = next;
    }
    return cur;
  };
  const smoothed = runs.map(smooth);
  // a corner between two straight edges goes where the edges meet
  const straightEnd = (run: Vec2[], atStart: boolean) => {
    const m = run.length;
    const from = k1, to = Math.min(6 * k2, Math.floor(m / 2));
    if (to - from < 4) return null;
    const pts = atStart ? run.slice(from, to) : run.slice(m - 1 - to, m - 1 - from);
    const f = fitLine(pts);
    return f.rms < 0.5 ? f : null;
  };
  if (!cyclic) {
    const nb = closed ? smoothed.length : smoothed.length - 1;
    for (let j = 0; j < nb; j++) {
      const a = smoothed[j], b = smoothed[(j + 1) % smoothed.length];
      const la = straightEnd(a, false), lb = straightEnd(b, true);
      if (!la || !lb) continue;
      const x = intersect(la, lb);
      const c = a[a.length - 1];
      if (x && len(sub(x, c)) <= 2.5) { a[a.length - 1] = x; b[0] = x; }
    }
  }
  return { P, smoothed, cyclic };
}

/**
 * Follows a traced edge: finds its sharp corners (a turn that stays the same
 * when looked at closer, unlike a rounded one), straightens what is straight,
 * smooths the pixel steps out of the rest and keeps just enough points that the
 * result stays within `tol` pixels of it. Corners between two straight edges are
 * put where the edges meet. Works on a closed outline or an open line (a turned
 * profile, whose two ends stay put).
 */
export function fitEdge(raw: Vec2[], opts: { closed: boolean; tol: number; most?: number }): FittedLine {
  const { closed } = opts;
  const er = edgeRuns(raw, closed);
  if (!er) return { points: raw.slice(), corners: [], curves: [], straight: false };
  const { P, smoothed, cyclic } = er;
  const curvesOf = (q: Vec2[], isRing: boolean): Curve[] => {
    const out: Curve[] = [];
    const n = q.length;
    if (n < 3) return out;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of P) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const longest = Math.max(8, 0.2 * Math.max(maxX - minX, maxY - minY));
    if (isRing) {
      // start at the straightest point, so no curve is split where the ring starts
      let m = 0, mv = Infinity;
      for (let i = 0; i < n; i++) {
        const v = Math.abs(turn(sub(q[i], q[(i - 1 + n) % n]), sub(q[(i + 1) % n], q[i])));
        if (v < mv) { mv = v; m = i; }
      }
      q = [...q.slice(m), ...q.slice(0, m)];
    }
    const verts = isRing ? n : n - 2;
    const th: number[] = [];
    for (let v = 0; v < verts; v++) {
      const i = isRing ? v : v + 1;
      th.push(turn(sub(q[i], q[(i - 1 + n) % n]), sub(q[(i + 1) % n], q[i])));
    }
    const vi = (v: number) => (isRing ? v : v + 1);
    let span: number[] = [];
    const close = () => {
      if (span.length >= 2) {
        let total = 0, length = 0;
        for (const v of span) total += th[v];
        for (let s = 0; s < span.length - 1; s++) length += len(sub(q[vi(span[s + 1])], q[vi(span[s])]));
        const inner = Math.abs(total) - (Math.abs(th[span[0]]) + Math.abs(th[span[span.length - 1]])) / 2;
        const deg = (Math.abs(total) * 180) / Math.PI;
        const full = isRing && span.length === verts;
        if (deg >= 30 && inner > 1e-3) {
          const pts = span.map((v) => q[vi(v)]);
          const circle = fitCircle(pts);
          const radius = full ? perimeter(q) / (2 * Math.PI) : circle ?? length / inner;
          out.push({ at: q[vi(span[span.length >> 1])], radius, turn: Math.round(deg) });
        }
      }
      span = [];
    };
    for (let v = 0; v < verts; v++) {
      const ok = Math.abs(th[v]) >= (1.5 * Math.PI) / 180;
      const last = span[span.length - 1];
      const joins = ok && last !== undefined && Math.sign(th[v]) === Math.sign(th[last]) && v === last + 1
        && len(sub(q[vi(v)], q[vi(last)])) <= longest;
      if (joins) span.push(v);
      else { close(); if (ok) span.push(v); }
    }
    close();
    return out;
  };
  let tol = opts.tol;
  for (;;) {
    const simple = smoothed.map((run) => (cyclic ? rdpRing(run, tol) : rdp(run, tol)));
    let points: Vec2[];
    if (cyclic) points = simple[0];
    else if (closed) points = simple.flatMap((s) => s.slice(0, -1));
    else points = [...simple.flatMap((s) => s.slice(0, -1)), simple[simple.length - 1][simple[simple.length - 1].length - 1]];
    if (opts.most && points.length > opts.most && tol < 50) { tol *= 1.3; continue; }
    const fine = smoothed.map((run) => (cyclic ? rdpRing(run, 0.3) : rdp(run, 0.3)));
    const curves = fine.flatMap((s) => curvesOf(s, cyclic)).sort((a, b) => b.turn - a.turn);
    const straight = !cyclic && smoothed.every((run) => fitLine(run).rms < 0.7);
    const cornerPts = cyclic ? [] : closed ? simple.map((s) => s[0]) : simple.slice(1).map((s) => s[0]);
    return { points, corners: cornerPts, curves, straight };
  }
}

// ---------------------------------------------------------------------------
// Clean outlines: straight lines and arcs
// ---------------------------------------------------------------------------

export interface Segment {
  kind: 'line' | 'arc';
  from: Vec2;
  to: Vec2;
  /** arc: its centre and radius. */
  centre?: Vec2;
  radius?: number;
}

/** A circle through points by least squares: centre and radius. */
function circleThrough(pts: Vec2[]): { c: Vec2; r: number } | null {
  if (pts.length < 3) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length; my /= pts.length;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx, v = y - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const bu = 0.5 * (suuu + suvv), bv = 0.5 * (svvv + svuu);
  const uc = (bu * svv - bv * suv) / det, vc = (bv * suu - bu * suv) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length);
  return Number.isFinite(r) ? { c: [uc + mx, vc + my], r } : null;
}

type Piece = { kind: 'line' | 'arc'; a: number; b: number; line?: { p: Vec2; d: Vec2 }; circle?: { c: Vec2; r: number } };

/** How far points stray from their best line, and the line. */
function lineFit(pts: Vec2[]) {
  const f = fitLine(pts);
  let worst = 0;
  for (const [x, y] of pts) worst = Math.max(worst, Math.abs((x - f.p[0]) * -f.d[1] + (y - f.p[1]) * f.d[0]));
  return { line: { p: f.p, d: f.d }, worst };
}

/** How far points stray from their best circle, and the circle; null for no proper arc (too tight, too flat, or turning too far). */
function arcFit(pts: Vec2[], tol: number) {
  if (pts.length < 5) return null;
  const c = circleThrough(pts);
  if (!c || c.r < 1.5 * tol) return null;
  // a circle so big it is a line is left to the line
  const chord = len(sub(pts[pts.length - 1], pts[0]));
  if (c.r > 40 * Math.max(chord, 1)) return null;
  let worst = 0;
  for (const p of pts) worst = Math.max(worst, Math.abs(len(sub(p, c.c)) - c.r));
  // how far round it goes: no more than 300°
  let sweep = 0;
  for (let i = 1; i < pts.length; i++) sweep += turn(sub(pts[i - 1], c.c), sub(pts[i], c.c));
  if (Math.abs(sweep) > (300 * Math.PI) / 180) return null;
  return { circle: c, worst };
}

/** Covers an open run of points with as few lines and arcs as stay within tol of it. */
function piecesOf(pts: Vec2[], tol: number): Piece[] {
  const n = pts.length;
  const out: Piece[] = [];
  const longest = (s: number, ok: (b: number) => boolean) => {
    let e = s + 1, step = 2;
    while (e + step <= n - 1 && ok(e + step)) { e += step; step *= 2; }
    let lo = e, hi = Math.min(n - 1, e + step);
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ok(mid)) lo = mid; else hi = mid; }
    return hi > lo && ok(hi) ? hi : lo;
  };
  let s = 0;
  while (s < n - 1) {
    const eL = longest(s, (b) => b - s < 2 || lineFit(pts.slice(s, b + 1)).worst <= tol);
    // an arc needs five points to judge: fewer always fit, so the search gets going
    const eA = longest(s, (b) => { if (b - s < 4) return true; const f = arcFit(pts.slice(s, b + 1), tol); return !!f && f.worst <= tol; });
    const arc = eA - s >= 4 && (eA - s) > 1.15 * (eL - s) ? arcFit(pts.slice(s, eA + 1), tol) : null;
    if (arc) { out.push({ kind: 'arc', a: s, b: eA, circle: arc.circle }); s = eA; }
    else { out.push({ kind: 'line', a: s, b: eL, line: lineFit(pts.slice(s, eL + 1)).line }); s = eL; }
  }
  // neighbours that fit as one, joined
  for (let k = 0; k + 1 < out.length;) {
    const A = out[k], B = out[k + 1];
    const span = pts.slice(A.a, B.b + 1);
    if (A.kind === 'line' && B.kind === 'line') {
      const f = lineFit(span);
      if (f.worst <= tol) { out.splice(k, 2, { kind: 'line', a: A.a, b: B.b, line: f.line }); continue; }
    } else if (A.kind === 'arc' && B.kind === 'arc') {
      const f = arcFit(span, tol);
      if (f && f.worst <= tol) { out.splice(k, 2, { kind: 'arc', a: A.a, b: B.b, circle: f.circle }); continue; }
    }
    k++;
  }
  return out;
}

/**
 * Rebuilds a traced edge from straight lines and arcs, as it would be drawn: each
 * stretch between sharp corners covered by the fewest lines and arcs that stay
 * within `tol` pixels of it, so pixel steps, speckle and wobble smaller than that
 * go. Lines within 3° of level or upright are made exactly so (snap, default true),
 * and two lines meet where they cross. Arcs come back as points every 12° or less.
 * Closed outline or open line (whose ends stay put).
 */
export function cleanEdge(raw: Vec2[], opts: { closed: boolean; tol: number; snap?: boolean }): { points: Vec2[]; segments: Segment[] } {
  const { closed, tol } = opts;
  const er = edgeRuns(raw, closed);
  if (!er) return { points: raw.slice(), segments: [] };
  const { smoothed, cyclic } = er;
  type Placed = Piece & { pts: Vec2[] };
  const all: Placed[] = [];
  for (const run of smoothed) {
    if (run.length < 2) continue;
    for (const pc of piecesOf(run, tol)) all.push({ ...pc, pts: run.slice(pc.a, pc.b + 1) });
  }
  if (!all.length) return { points: raw.slice(), segments: [] };
  // a ring with no corners: its first and last pieces may be one
  if (cyclic && all.length > 1) {
    const A = all[all.length - 1], B = all[0];
    if (A.kind === B.kind) {
      const span = [...A.pts, ...B.pts.slice(1)];
      const f = A.kind === 'line' ? lineFit(span) : arcFit(span, tol);
      if (f && f.worst <= tol) {
        all.splice(all.length - 1, 1);
        all[0] = { ...B, pts: span, ...(A.kind === 'line' ? { line: (f as ReturnType<typeof lineFit>).line } : { circle: (f as NonNullable<ReturnType<typeof arcFit>>).circle }) };
      }
    }
  }
  // level and upright lines made exactly so
  if (opts.snap !== false) {
    for (const pc of all) {
      if (pc.kind !== 'line' || !pc.line || len(sub(pc.pts[pc.pts.length - 1], pc.pts[0])) < 6) continue;
      const a = Math.atan2(pc.line.d[1], pc.line.d[0]);
      const q = Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(a - q) <= (3 * Math.PI) / 180) pc.line = { p: pc.line.p, d: [Math.round(Math.cos(q)), Math.round(Math.sin(q))] };
    }
  }
  const onLine = (l: { p: Vec2; d: Vec2 }, p: Vec2): Vec2 => {
    const t = (p[0] - l.p[0]) * l.d[0] + (p[1] - l.p[1]) * l.d[1];
    return [l.p[0] + t * l.d[0], l.p[1] + t * l.d[1]];
  };
  const onCircle = (c: { c: Vec2; r: number }, p: Vec2): Vec2 => {
    const v = sub(p, c.c), l = len(v) || 1;
    return [c.c[0] + (v[0] / l) * c.r, c.c[1] + (v[1] / l) * c.r];
  };
  const place = (pc: Placed, p: Vec2) => (pc.kind === 'line' ? onLine(pc.line!, p) : onCircle(pc.circle!, p));
  // where each piece meets the next
  const m = all.length;
  const joints: Vec2[] = [];
  for (let k = 0; k < (closed ? m : m - 1); k++) {
    const A = all[k], B = all[(k + 1) % m];
    const at = A.pts[A.pts.length - 1];
    let j: Vec2 | null = null;
    if (A.kind === 'line' && B.kind === 'line') {
      const x = intersect(A.line!, B.line!);
      if (x && len(sub(x, at)) <= Math.max(2, 2 * tol)) j = x;
    }
    if (!j) {
      const pa = place(A, at), pb = place(B, at);
      j = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
    }
    joints.push(j);
  }
  // each piece from its start to its end
  const startOf = (k: number): Vec2 => (closed ? joints[(k - 1 + m) % m] : k === 0 ? all[0].pts[0] : joints[k - 1]);
  const endOf = (k: number): Vec2 => (closed ? joints[k] : k === m - 1 ? all[m - 1].pts[all[m - 1].pts.length - 1] : joints[k]);
  const points: Vec2[] = [];
  const segments: Segment[] = [];
  for (let k = 0; k < m; k++) {
    const pc = all[k], a = startOf(k), b = endOf(k);
    points.push(a);
    if (pc.kind === 'line') { segments.push({ kind: 'line', from: a, to: b }); continue; }
    const { c, r } = pc.circle!;
    // the way round it goes, as the traced points do
    let sweep = 0;
    for (let i = 1; i < pc.pts.length; i++) sweep += turn(sub(pc.pts[i - 1], c), sub(pc.pts[i], c));
    const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
    let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
    while (sweep > 0 && a1 <= a0) a1 += 2 * Math.PI;
    while (sweep < 0 && a1 >= a0) a1 -= 2 * Math.PI;
    const steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) / ((12 * Math.PI) / 180)));
    for (let i = 1; i < steps; i++) {
      const t = a0 + ((a1 - a0) * i) / steps;
      points.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]);
    }
    segments.push({ kind: 'arc', from: a, to: b, centre: c, radius: r });
  }
  if (!closed) points.push(endOf(m - 1));
  return { points, segments };
}

/** cleanEdge's lines and arcs as a FittedLine: its corners where the way it goes turns sharply, its arcs as curves. */
export function cleanFitted(raw: Vec2[], opts: { closed: boolean; tol: number; snap?: boolean }): FittedLine {
  const { points, segments } = cleanEdge(raw, opts);
  if (!segments.length) return fitEdge(raw, { closed: opts.closed, tol: Math.min(opts.tol, 0.8) });
  const dirAt = (sg: Segment, end: boolean): Vec2 => {
    if (sg.kind === 'line') return sub(sg.to, sg.from);
    const p = end ? sg.to : sg.from, r = sub(p, sg.centre!);
    // along the arc: square to the radius, the way the chord goes
    const t: Vec2 = [-r[1], r[0]], ch = sub(sg.to, sg.from);
    return t[0] * ch[0] + t[1] * ch[1] >= 0 ? t : [r[1], -r[0]];
  };
  const corners: Vec2[] = [];
  const m = segments.length;
  for (let k = 0; k < (opts.closed ? m : m - 1); k++) {
    const a = segments[k], b = segments[(k + 1) % m];
    if (Math.abs(turn(dirAt(a, true), dirAt(b, false))) > (25 * Math.PI) / 180) corners.push(a.to);
  }
  const curves: Curve[] = segments.filter((sg) => sg.kind === 'arc').map((sg) => {
    const a = Math.abs(turn(sub(sg.from, sg.centre!), sub(sg.to, sg.centre!)));
    const mid = points.reduce((best, p) => (Math.abs(len(sub(p, sg.centre!)) - sg.radius!) < 0.01 && len(sub(p, sg.from)) + len(sub(p, sg.to)) < len(sub(best, sg.from)) + len(sub(best, sg.to)) ? p : best), sg.from);
    return { at: mid, radius: sg.radius!, turn: Math.round((a * 180) / Math.PI) };
  }).filter((c) => c.turn >= 30).sort((a, b) => b.turn - a.turn);
  return { points, corners, curves, straight: segments.every((sg) => sg.kind === 'line') };
}

/** The radius of the circle through points, by least squares; null when they are too few or nearly straight. */
function fitCircle(pts: Vec2[]): number | null {
  if (pts.length < 3) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) { mx += x; my += y; }
  mx /= pts.length; my /= pts.length;
  // solve for the centre (a, b) of (x-a)² + (y-b)² = r², about the mean for accuracy
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx, v = y - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const bu = 0.5 * (suuu + suvv), bv = 0.5 * (svvv + svuu);
  const uc = (bu * svv - bv * suv) / det, vc = (bv * suu - bu * suv) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length);
  return Number.isFinite(r) ? r : null;
}

function perimeter(q: Vec2[]): number {
  let l = 0;
  for (let i = 0; i < q.length; i++) l += len(sub(q[(i + 1) % q.length], q[i]));
  return l;
}

// ---------------------------------------------------------------------------
// Simple shapes that may fit
// ---------------------------------------------------------------------------

export type SimpleShape = 'circle' | 'rectangle' | 'ellipse' | 'regular polygon' | 'rounded rectangle' | 'slot' | 'polygon';

export interface ShapeFit {
  shape: SimpleShape;
  /** Overlap with the subject, 0 to 1. */
  fit: number;
  /** The farthest the two edges are apart, pixels. */
  off: number;
  /** True when it matches closely enough to use instead of the traced outline. */
  fits: boolean;
  /** Its centre and size, in pixels; angle in degrees (pixel y down). */
  cx: number; cy: number;
  w?: number; h?: number; r?: number; a?: number; b?: number; sides?: number; angle?: number;
  /** The shape's own outline, pixels. */
  outline: Vec2[];
}

/** Pixel area inside a polygon, and how much of it the mask also covers (pixel centres, even–odd). */
function overlapWith(poly: Vec2[], mask: Mask): { area: number; both: number } {
  let minY = Infinity, maxY = -Infinity;
  for (const p of poly) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  const { width: w, height: h, data } = mask;
  let area = 0, both = 0;
  const xs: number[] = [];
  for (let y = Math.max(0, Math.floor(minY)); y <= Math.min(h - 1, Math.ceil(maxY)); y++) {
    const yc = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) xs.push(a[0] + ((yc - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5)), x1 = Math.min(w - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
      for (let x = x0; x <= x1; x++) { area++; if (data[y * w + x]) both++; }
    }
  }
  return { area, both };
}

const ring = (n: number, f: (t: number) => Vec2): Vec2[] => Array.from({ length: n }, (_, i) => f((2 * Math.PI * i) / n));
const rot = (x: number, y: number, a: number): Vec2 => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];

/** A rounded rectangle's outline (r = 0: a plain one), centred, turned by `angle` radians. */
export function roundedRect(cx: number, cy: number, w: number, h: number, r: number, angle: number, perCorner = 12): Vec2[] {
  const out: Vec2[] = [];
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const corners: Array<[number, number, number]> = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, 90], [-w / 2 + r, -h / 2 + r, 180], [w / 2 - r, -h / 2 + r, 270]];
  for (const [x, y, a0] of corners) {
    if (r < 1e-6) { out.push([x, y]); continue; }
    for (let i = 0; i <= perCorner; i++) {
      const a = ((a0 + (90 * i) / perCorner) * Math.PI) / 180;
      out.push([x + r * Math.cos(a), y + r * Math.sin(a)]);
    }
  }
  return out.map(([x, y]) => { const [u, v] = rot(x, y, angle); return [cx + u, cy + v] as Vec2; });
}

function hull(pts: Vec2[]): Vec2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [], upper: Vec2[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The smallest rectangle round the points: centre, width along its angle, height, angle (radians). */
function minRect(pts: Vec2[]): { cx: number; cy: number; w: number; h: number; angle: number } {
  const hl = hull(pts);
  let best = { area: Infinity, cx: 0, cy: 0, w: 0, h: 0, angle: 0 };
  for (let i = 0; i < hl.length; i++) {
    const e = sub(hl[(i + 1) % hl.length], hl[i]);
    const a = Math.atan2(e[1], e[0]);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const q of hl) {
      const [u, v] = rot(q[0], q[1], -a);
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area < best.area - 1e-9) {
      const [cx, cy] = rot((u0 + u1) / 2, (v0 + v1) / 2, a);
      best = { area, cx, cy, w: u1 - u0, h: v1 - v0, angle: a };
    }
  }
  // the angle that turns it least, with width the side nearer the x axis
  let { w, h, angle } = best;
  while (angle > Math.PI / 4) { angle -= Math.PI / 2; [w, h] = [h, w]; }
  while (angle <= -Math.PI / 4) { angle += Math.PI / 2; [w, h] = [h, w]; }
  return { cx: best.cx, cy: best.cy, w, h, angle };
}

const ORDER: SimpleShape[] = ['circle', 'rectangle', 'ellipse', 'regular polygon', 'slot', 'rounded rectangle', 'polygon'];

/**
 * How well each simple shape matches a region: its overlap with the mask and the
 * farthest its edge strays from the traced one. A shape "fits" at 98% overlap with
 * no part of its edge further off than 1.5% of the size (2 pixels at least); the
 * best is the simplest that fits about as closely as any.
 */
export function fitShapes(mask: Mask, edge: FittedLine): { all: ShapeFit[]; best: ShapeFit | null } {
  const { width: W, data } = mask;
  let A = 0, sx = 0, sy = 0;
  for (let i = 0; i < data.length; i++) if (data[i]) { A++; sx += i % W + 0.5; sy += ((i / W) | 0) + 0.5; }
  if (A < 16 || edge.points.length < 3) return { all: [], best: null };
  const cx = sx / A, cy = sy / A;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const dx = i % W + 0.5 - cx, dy = ((i / W) | 0) + 0.5 - cy;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  sxx /= A; syy /= A; sxy /= A;
  const edgePts = resample(edge.points, true, 1);
  const sample = edgePts.length > 900 ? edgePts.filter((_, i) => i % Math.ceil(edgePts.length / 900) === 0) : edgePts;
  const rect = minRect(edge.points);
  const size = Math.max(rect.w, rect.h);
  const tolPx = Math.max(2, 0.015 * size);
  const score = (shape: SimpleShape, outline: Vec2[], extra: Partial<ShapeFit>): ShapeFit => {
    const { area, both } = overlapWith(outline, mask);
    const fit = both / Math.max(1, A + area - both);
    let off = 0;
    for (const p of sample) off = Math.max(off, polyDist(p, outline, true));
    for (const p of resample(outline, true, 2)) off = Math.max(off, polyDist(p, edge.points, true));
    return { shape, fit, off, fits: fit >= 0.98 && off <= tolPx, cx, cy, ...extra, outline };
  };
  const all: ShapeFit[] = [];
  const r = Math.sqrt(A / Math.PI);
  all.push(score('circle', ring(96, (t) => [cx + r * Math.cos(t), cy + r * Math.sin(t)]), { r }));
  all.push(score('rectangle', roundedRect(rect.cx, rect.cy, rect.w, rect.h, 0, rect.angle), {
    cx: rect.cx, cy: rect.cy, w: rect.w, h: rect.h, angle: (rect.angle * 180) / Math.PI,
  }));
  // an ellipse with the same spread and area
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det)), l2 = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const ea = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let a = 2 * Math.sqrt(Math.max(l1, 1e-9)), b = 2 * Math.sqrt(Math.max(l2, 1e-9));
  const k = Math.sqrt(A / (Math.PI * a * b));
  a *= k; b *= k;
  all.push(score('ellipse', ring(96, (t) => { const [u, v] = rot(a * Math.cos(t), b * Math.sin(t), ea); return [cx + u, cy + v]; }), {
    a, b, angle: (ea * 180) / Math.PI,
  }));
  // regular polygons, a corner towards the point farthest out
  let far = 0, fd = -1;
  edge.points.forEach((p, i) => { const d = len(sub(p, [cx, cy])); if (d > fd) { fd = d; far = i; } });
  const a0 = Math.atan2(edge.points[far][1] - cy, edge.points[far][0] - cx);
  let bestPoly: ShapeFit | null = null;
  for (let n = 3; n <= 8; n++) {
    const R = Math.sqrt((2 * A) / (n * Math.sin((2 * Math.PI) / n)));
    for (let j = -2; j <= 2; j++) {
      const start = a0 + (j * (2 * Math.PI)) / n / 24;
      const f = score('regular polygon', ring(n, (t) => [cx + R * Math.cos(start + t), cy + R * Math.sin(start + t)]), {
        r: R, sides: n, angle: (start * 180) / Math.PI,
      });
      if (!bestPoly || f.fit > bestPoly.fit) bestPoly = f;
    }
  }
  if (bestPoly) all.push(bestPoly);
  // a rounded rectangle: the corners take away what the area is short of the rectangle
  const cr = Math.sqrt(Math.max(0, rect.w * rect.h - A) / (4 - Math.PI));
  if (cr >= 1.5) {
    const rr = Math.min(cr, rect.w / 2, rect.h / 2);
    const slot = rr >= 0.47 * Math.min(rect.w, rect.h);
    all.push(score(slot ? 'slot' : 'rounded rectangle', roundedRect(rect.cx, rect.cy, rect.w, rect.h, slot ? Math.min(rect.w, rect.h) / 2 : rr, rect.angle, 16), {
      cx: rect.cx, cy: rect.cy, w: rect.w, h: rect.h, r: slot ? Math.min(rect.w, rect.h) / 2 : rr, angle: (rect.angle * 180) / Math.PI,
    }));
  }
  if (edge.straight && edge.corners.length >= 3 && edge.corners.length <= 12) {
    all.push(score('polygon', edge.corners, { sides: edge.corners.length }));
  }
  const fitting = all.filter((f) => f.fits);
  let best: ShapeFit | null = null;
  if (fitting.length) {
    const closest = Math.min(...fitting.map((f) => f.off));
    best = fitting.filter((f) => f.off <= 1.3 * closest + 0.75).sort((p, q) => ORDER.indexOf(p.shape) - ORDER.indexOf(q.shape))[0];
  }
  all.sort((p, q) => q.fit - p.fit);
  return { all, best };
}

// ---------------------------------------------------------------------------
// Turned profiles
// ---------------------------------------------------------------------------

export interface ProfileFit {
  shape: 'cylinder' | 'cone';
  fit: number;
  off: number;
  fits: boolean;
  /** Radius at the bottom and top, pixels. */
  bottom: number;
  top: number;
}

/**
 * How well a straight-sided cylinder or cone matches a turned profile measured
 * row by row ([radius, height] from the bottom, pixels).
 */
export function fitProfile(rows: Vec2[]): { all: ProfileFit[]; best: ProfileFit | null } {
  const pts = rows.filter((p) => p[0] > 0);
  if (pts.length < 4) return { all: [], best: null };
  const H = Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
  const z0 = Math.min(...pts.map((p) => p[1])), z1 = z0 + H;
  const Rmax = Math.max(...pts.map((p) => p[0]));
  const tolPx = Math.max(2, 0.015 * Math.max(H, 2 * Rmax));
  const judge = (shape: ProfileFit['shape'], f: (z: number) => number): ProfileFit => {
    let lo = 0, hi = 0, off = 0;
    for (const [rad, z] of pts) {
      const m = Math.max(0, f(z));
      lo += Math.min(rad, m); hi += Math.max(rad, m);
      off = Math.max(off, Math.abs(rad - m));
    }
    const fit = hi > 0 ? lo / hi : 0;
    return { shape, fit, off, fits: fit >= 0.98 && off <= tolPx, bottom: Math.max(0, f(z0)), top: Math.max(0, f(z1)) };
  };
  const mean = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const n = pts.length;
  let sz = 0, sr = 0, szz = 0, szr = 0;
  for (const [rad, z] of pts) { sz += z; sr += rad; szz += z * z; szr += z * rad; }
  const slope = (n * szr - sz * sr) / Math.max(1e-9, n * szz - sz * sz);
  const icpt = (sr - slope * sz) / n;
  const all = [judge('cylinder', () => mean), judge('cone', (z) => icpt + slope * z)];
  const fitting = all.filter((f) => f.fits);
  const best = fitting.length ? (fitting[0].shape === 'cylinder' && fitting[0].off <= 1.3 * Math.min(...fitting.map((f) => f.off)) + 0.75 ? fitting[0] : fitting.sort((p, q) => p.off - q.off)[0]) : null;
  return { all: all.sort((p, q) => q.fit - p.fit), best };
}
