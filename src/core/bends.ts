/**
 * Bends: a line of straight runs with a bend at each corner, each with its own
 * angle and radius. It is a pipe's route, or a sheet of metal seen from its edge:
 * thickness on one side of the line, true round bends (inner radius r, outer
 * radius r + t), as it comes off a bending machine.
 *
 * Also what a workshop needs to make it: the length of each side measured to the
 * outside, and the flat length to cut, from where the metal neither stretches nor
 * shrinks (the neutral axis).
 */
import type { ShapeParams, SheetSide, Vec2, Vec3 } from './types';
import { cross3, dot3, unit3 } from './curves';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const DEG = Math.PI / 180;
/** Corners that turn less than this, in degrees, are straight. */
export const STRAIGHT_DEG = 0.5;
const say = (v: number) => String(Math.round(v * 100) / 100);

/** A line with a radius for each corner between its ends. */
export interface BendLine {
  pts: Vec3[];
  radii: number[];
}

/** One radius for each corner of a line of `points`: the ones listed, or the one for all of them. */
export function cornerRadii(points: number, all: number, list?: readonly (number | null | undefined)[]): number[] {
  return Array.from({ length: Math.max(0, points - 2) }, (_, i) => { const r = list?.[i]; return typeof r === 'number' && Number.isFinite(r) ? r : all; });
}

/** How a pipe's or a sweep's radii are kept: one for all when they are the same, else the list too. */
export function keepRadii(radii: number[], all: number): { bend_radius: number; bend_radii: number[] } {
  const same = radii.length > 0 && radii.every((r) => Math.abs(r - radii[0]) < 1e-6);
  return { bend_radius: same ? radii[0] : all, bend_radii: same ? [] : radii };
}

/** How far the line turns at a corner, in degrees, and the axis it turns about (null when it is straight there). */
export function turnAt(pts: Vec3[], i: number): { angle: number; axis: Vec3 | null } {
  const a = unit3(sub(pts[i], pts[i - 1])), b = unit3(sub(pts[i + 1], pts[i]));
  const c = cross3(a, b), s = Math.hypot(...c);
  return { angle: Math.atan2(s, dot3(a, b)) / DEG, axis: s > 1e-6 ? unit3(c) : null };
}

/** The point turned about an axis through `o`. */
function turned(p: Vec3, o: Vec3, axis: Vec3, rad: number): Vec3 {
  const v = sub(p, o), c = Math.cos(rad), s = Math.sin(rad), k = dot3(axis, v) * (1 - c), x = cross3(axis, v);
  return [0, 1, 2].map((j) => o[j] + v[j] * c + x[j] * s + axis[j] * k) as Vec3;
}

/** Which end is the shorter one, seen from a corner: that end swings when the bend changes, and the rest stays put. */
export function shorterEnd(pts: Vec3[], i: number): 'head' | 'tail' {
  let head = 0, tail = 0;
  for (let j = 1; j < pts.length; j++) { const L = dist(pts[j], pts[j - 1]); if (j <= i) head += L; else tail += L; }
  return head < tail - 1e-9 ? 'head' : 'tail';
}

/**
 * The line bent to `angle` degrees at corner `i`, one end swinging about it. `axis`
 * says which way when it is straight there (it turns anticlockwise about it); an
 * angle under 0 bends it the other way.
 */
export function withAngle(pts: Vec3[], i: number, angle: number, axis: Vec3, end: 'head' | 'tail' = 'tail'): Vec3[] {
  const now = turnAt(pts, i);
  const ax = now.axis ?? unit3(axis);
  // measured the way it already turns
  const by = (angle - now.angle) * DEG;
  return pts.map((q, j) => (end === 'tail' ? j > i : j < i) ? turned(q, pts[i], ax, end === 'tail' ? by : -by) : ([...q] as Vec3));
}

/** A new corner on run `run` (from point `run` to the next), at a point on it. */
export function withBend(line: BendLine, run: number, at: Vec3, radius: number): BendLine {
  const pts = line.pts.map((q) => [...q] as Vec3), radii = [...line.radii];
  pts.splice(run + 1, 0, [...at] as Vec3);
  radii.splice(run, 0, radius);
  return { pts, radii };
}

/** The bend at corner `i` taken out: straightened, so both sides keep their length. */
export function withoutBend(line: BendLine, i: number): BendLine {
  const end = shorterEnd(line.pts, i);
  const pts = withAngle(line.pts, i, 0, [0, 0, 1], end);
  pts.splice(i, 1);
  return { pts, radii: line.radii.filter((_, k) => k !== i - 1) };
}

/** Run `run` made `length` long; everything past it moves along with its far end. */
export function withRun(pts: Vec3[], run: number, length: number): Vec3[] {
  const d = unit3(sub(pts[run + 1], pts[run])), by = length - dist(pts[run], pts[run + 1]);
  return pts.map((q, j) => (j > run ? [q[0] + d[0] * by, q[1] + d[1] * by, q[2] + d[2] * by] : [...q]) as Vec3);
}

// ---------------------------------------------------------------------------
// Sheet
// ---------------------------------------------------------------------------

export interface SheetBend {
  /** Its corner's place in the line. */
  corner: number;
  /** How far it is bent from flat, in degrees. */
  angle: number;
  /** Whether it turns left, going along the line. */
  left: boolean;
  /** Radius on the inside of the bend. */
  radius: number;
  /** The largest inside radius there is room for, with the others as they are. */
  most: number;
  /** The middle both of its arcs are drawn round. */
  centre: Vec2;
  /** The radius the drawn line itself has there. */
  onLine: number;
  /** How far the neutral axis is from the inside, mm. */
  neutral: number;
}

export interface SheetShape {
  /** Its edge view, anticlockwise. */
  outline: Vec2[];
  bends: SheetBend[];
  /** The length of each side, measured to the outside of its bends as a workshop does. */
  sides: number[];
  /** The straight part of each side, between its bends. */
  straights: number[];
  /** The length of the flat sheet it is bent from. */
  flat: number;
  /** Why it cannot be made like this. */
  problem: string | null;
}

/** How far the drawn line is from the sheet's left and right faces, going along it: [left, right], left above 0. */
function faces(side: SheetSide, t: number): [number, number] {
  return side === 'left' ? [t, 0] : side === 'right' ? [0, -t] : [t / 2, -t / 2];
}

/**
 * How far from the inside of a bend the metal keeps its length, as DIN 6935 has
 * it: half way through a gentle bend, nearer the inside of a tight one.
 */
export function neutralDepth(radius: number, t: number): number {
  const k = radius <= 0 ? 0.5 : Math.max(0.5, Math.min(1, 0.65 + 0.5 * Math.log10(radius / t)));
  return (k * t) / 2;
}

/** The line without repeated points and points in the middle of a straight run, and the radii that are left. */
export function cleanLine(line: Vec2[], radii: number[]): { line: Vec2[]; radii: number[] } {
  let L = line.map(([x, y]) => [x, y] as Vec2), R = [...radii];
  for (let i = 1; i < L.length;) {
    if (Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]) > 1e-6) { i++; continue; }
    // the last point stays; of the others, the first of the two
    if (i === L.length - 1 && i > 1) { L.splice(i - 1, 1); R.splice(i - 2, 1); } else { L.splice(i, 1); R.splice(i - 1, 1); }
  }
  for (let i = 1; i + 1 < L.length;) {
    if (turnAt(L.map(([x, y]) => [x, y, 0] as Vec3), i).angle >= STRAIGHT_DEG) { i++; continue; }
    L.splice(i, 1);
    R.splice(i - 1, 1);
  }
  return { line: L, radii: R };
}

/** Whether a closed outline crosses itself. */
function crosses(P: Vec2[]): boolean {
  const n = P.length;
  const side = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < n; i++) {
    const a = P[i], b = P[(i + 1) % n], x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = P[j], d = P[(j + 1) % n];
      if (Math.max(c[0], d[0]) < x0 || Math.min(c[0], d[0]) > x1 || Math.max(c[1], d[1]) < y0 || Math.min(c[1], d[1]) > y1) continue;
      const e = 1e-7;
      const s1 = side(a, b, c), s2 = side(a, b, d), s3 = side(c, d, a), s4 = side(c, d, b);
      if (((s1 > e && s2 < -e) || (s1 < -e && s2 > e)) && ((s3 > e && s4 < -e) || (s3 < -e && s4 > e))) return true;
    }
  }
  return false;
}

/**
 * A bent sheet from its line: `radii` are inside radii, one for each corner. Where
 * the bends do not fit, `problem` says why, and the outline is only for showing.
 */
export function bentSheet(line: Vec2[], thickness: number, side: SheetSide, radii: readonly number[]): SheetShape {
  const t = thickness, [dl, dr] = faces(side, t), n = line.length;
  const P = line.map(([x, y]) => [x, y, 0] as Vec3);
  const run = Array.from({ length: n - 1 }, (_, i) => dist(P[i], P[i + 1]));
  const turn = P.map((_, i) => (i > 0 && i + 1 < n ? turnAt(P, i) : { angle: 0, axis: null }));
  const left = turn.map((x) => (x.axis?.[2] ?? 1) > 0);
  const tan = turn.map((x) => Math.tan((x.angle * DEG) / 2));
  // from the inside face to the drawn line, and from the drawn line to the outside face
  const inside = left.map((l) => (l ? dl : -dr)), outside = left.map((l) => (l ? -dr : dl));
  const need = tan.map((k, i) => (k > 0 ? (Math.max(0, radii[i - 1] ?? 0) + inside[i]) * k : 0));

  let problem: string | null = null;
  for (let j = 0; j + 1 < n && !problem; j++) {
    if (need[j] + need[j + 1] <= run[j] + 1e-6) continue;
    // the inside radius both of its bends could have
    const r = (run[j] - inside[j] * tan[j] - inside[j + 1] * tan[j + 1]) / (tan[j] + tan[j + 1]);
    problem = r > 0.05
      ? `Side ${j + 1} is too short for its bend${tan[j] && tan[j + 1] ? 's' : ''}. Make it longer, or the inside radius ${say(Math.floor(r * 100) / 100)} mm or less.`
      : `Side ${j + 1} is too short to bend in ${say(t)} mm sheet. Make it longer, or the sheet thinner.`;
  }

  const L: Vec2[] = [], R: Vec2[] = [], bends: SheetBend[] = [];
  /** Both faces where the line is at (x, y) and its left is (nx, ny). */
  const put = (x: number, y: number, nx: number, ny: number) => { L.push([x + nx * dl, y + ny * dl]); R.push([x + nx * dr, y + ny * dr]); };
  const dir = (i: number) => unit3(sub(P[i + 1], P[i]));
  const first = dir(0);
  put(P[0][0], P[0][1], -first[1], first[0]);
  for (let i = 1; i + 1 < n; i++) {
    if (!(tan[i] > 0)) continue;
    const a = dir(i - 1), s = left[i] ? 1 : -1, r = Math.max(0, radii[i - 1] ?? 0), rho = r + inside[i], rad = turn[i].angle * DEG;
    const x0 = P[i][0] - a[0] * need[i], y0 = P[i][1] - a[1] * need[i];
    const cx = x0 - a[1] * s * rho, cy = y0 + a[0] * s * rho;
    const outer = r + t;
    const steps = Math.max(2, Math.min(96, Math.ceil(rad / Math.min(5 * DEG, 2 * Math.acos(Math.max(0.9, 1 - 0.02 / outer))))));
    for (let k = 0; k <= steps; k++) {
      // the way the line's left points, turned with it; the line is `rho` from the middle of the bend
      const q = (s * rad * k) / steps, c = Math.cos(q), w = Math.sin(q);
      const nx = -a[1] * c - a[0] * w, ny = a[0] * c - a[1] * w;
      put(cx - nx * s * rho, cy - ny * s * rho, nx, ny);
    }
    const free = (j: number, other: number) => (run[j] - need[other]) / tan[i] - inside[i];
    bends.push({ corner: i, angle: turn[i].angle, left: left[i], radius: r, most: Math.max(0, Math.min(free(i - 1, i - 1), free(i, i + 1))), centre: [cx, cy], onLine: rho, neutral: neutralDepth(r, t) });
  }
  const last = dir(n - 2);
  put(P[n - 1][0], P[n - 1][1], -last[1], last[0]);
  const outline: Vec2[] = [];
  for (const q of [...R, ...L.reverse()]) {
    const p = outline[outline.length - 1];
    if (!p || Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6) outline.push(q);
  }
  if (!problem && crosses(outline)) problem = 'The sheet runs into itself. Open up a bend, or make a side shorter.';

  const straights = run.map((x, j) => Math.max(0, x - need[j] - need[j + 1]));
  return {
    outline, bends, problem, straights,
    sides: run.map((x, j) => x + outside[j] * tan[j] + outside[j + 1] * tan[j + 1]),
    flat: straights.reduce((s, x) => s + x, 0) + bends.reduce((s, b) => s + b.angle * DEG * (b.radius + b.neutral), 0),
  };
}

/** The side of a line the metal is on for the line to be the outside, middle or inside of its first bend. */
export function faceSide(line: readonly Vec2[], where: 'outside' | 'middle' | 'inside'): SheetSide {
  if (where === 'middle') return 'middle';
  const P = line.map(([x, y]) => [x, y, 0] as Vec3);
  for (let i = 1; i + 1 < P.length; i++) {
    const t = turnAt(P, i);
    if (t.angle >= STRAIGHT_DEG) return (t.axis![2] > 0) === (where === 'outside') ? 'left' : 'right';
  }
  return where === 'outside' ? 'left' : 'right';
}

/** A bent sheet part's edge view, sides, bends and flat length. */
export function sheetOf(p: ShapeParams): SheetShape {
  const line = p.line ?? [];
  return bentSheet(line, p.thickness ?? 1, p.side ?? 'left', cornerRadii(line.length, p.bend_radius ?? 0, p.bend_radii));
}

/** The line changed so that side `side` measures `length` to the outside of its bends. */
export function withSide(line: Vec2[], shape: SheetShape, side: number, length: number): Vec2[] {
  const P = line.map(([x, y]) => [x, y, 0] as Vec3);
  const now = dist(P[side], P[side + 1]);
  return withRun(P, side, now + length - shape.sides[side]).map(([x, y]) => [x, y] as Vec2);
}
