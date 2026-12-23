/**
 * Where repeated details go on a body's surface: scales, studs, bricks, spikes,
 * dimples. Rays find the skin, so every detail sits exactly on it whatever its
 * shape, faces straight out of it, and knows how much room it has and how the
 * surface curves there.
 */
import type { TriangleBVH } from './bvh';
import type { Vec3 } from './types';

/** One detail's place: `x` to the right as seen from outside, `y` up the surface, `z` out of it. */
export interface Spot {
  at: Vec3;
  x: Vec3; y: Vec3; z: Vec3;
  /** How the surface curves along x and along y, 1/mm: more than 0 where it bulges out. */
  bend: [number, number];
  /** Its room here against the most any detail has, across and along. */
  size: [number, number];
  /** Which row it is in, 0 for the first, and how far through the rows that is, 0 to 1. */
  row: number; through: number;
}

export interface Layout {
  /** Rows round a line through the body: an axis with a point it passes through, or a bent spine. */
  axis?: Vec3; through?: Vec3; spine?: Vec3[];
  /** Or rows and columns on what is seen from one side. */
  view?: { right: Vec3; up: Vec3; toward: Vec3 };
  rows?: number; columns?: number;
  /** The room of each detail, across and along: then there are as many as fit, all one size. */
  spacing?: [number, number];
  /** How far each row is shifted from the one before, as a share of the spacing. */
  stagger?: number;
  /** Only this stretch along the axis. */
  span?: [number, number];
  /** Or spread evenly over the whole surface: how many, or true for as many as `spacing` gives. */
  scatter?: number | true;
  /** Or along a line near the surface, or at points near it. */
  path?: Vec3[]; count?: number;
  points?: Vec3[];
  /** Leaves out what this says no to. */
  inside?: (p: Vec3, normal: Vec3) => boolean;
}

export interface Laid { spots: Spot[]; /** The most room any detail has, mm. */ across: number; along: number; rows: number; /** Places with no surface under them. */ missed: number }

/** The most details one pattern may hold. */
export const MOST_PLACES = 3000;

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** `v` without its part along the unit vector `n`. */
const flat = (v: Vec3, n: Vec3): Vec3 => add(v, n, -dot(v, n));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

interface Hit { at: Vec3; normal: Vec3 }
const normalOf = (b: TriangleBVH, tri: number): Vec3 => [b.normal[tri * 3], b.normal[tri * 3 + 1], b.normal[tri * 3 + 2]];

/** The skin met from inside: where a ray first comes out of the solid, however hollow it is. */
function wayOut(b: TriangleBVH, from: Vec3, dir: Vec3): Hit | null {
  let t = 1e-6;
  for (let i = 0; i < 64; i++) {
    const hit = b.raycast(from, dir, t);
    if (!hit) return null;
    const normal = normalOf(b, hit.tri);
    if (dot(normal, dir) > 1e-6) return { at: add(from, dir, hit.t), normal };
    t = hit.t + 1e-5;
  }
  return null;
}

/**
 * Turns a point of the surface into a place: looks at the surface under the four
 * sides of the detail, so its frame follows the skin and not one facet of the mesh.
 */
function settle(b: TriangleBVH, hit: Hit, up: Vec3, dx: number, dy: number): Pick<Spot, 'at' | 'x' | 'y' | 'z' | 'bend'> {
  const p = hit.at;
  let n = hit.normal;
  let y = flat(up, n);
  if (len(y) < 0.05) y = flat(Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], n);
  y = unit(y);
  let x = cross(y, n);
  let bend: [number, number] = [0, 0];
  // the second look starts from the frame the first one found
  for (let look = 0; look < 2; look++) {
    const h = 1.2 * Math.max(dx, dy);
    const probe = (d: Vec3, by: number): Vec3 | null => {
      const o = add(add(p, d, by), n, h);
      const got = b.raycast(o, [-n[0], -n[1], -n[2]], 1e-6, 2.2 * h);
      return got && dot(normalOf(b, got.tri), n) > 0.2 ? add(o, n, -got.t) : null;
    };
    const xs = [probe(x, -dx), probe(x, dx)], ys = [probe(y, -dy), probe(y, dy)];
    const run = ([a, c]: (Vec3 | null)[], was: Vec3) => (a && c ? unit(sub(c, a)) : a ? unit(sub(p, a)) : c ? unit(sub(c, p)) : was);
    const tx = run(xs, x), ty = run(ys, y), m = unit(cross(tx, ty));
    if (dot(m, n) < 0.3) break;
    // 1/radius of the circle through the two sides and the middle
    const curve = ([a, c]: (Vec3 | null)[]) => {
      if (!a || !c) return 0;
      const rise = dot(sub(p, mix(a, c, 0.5)), m), half = len(sub(c, a)) / 2;
      return (2 * rise) / (rise * rise + half * half || 1);
    };
    n = m;
    bend = [curve(xs), curve(ys)];
    y = unit(flat(y, n));
    x = cross(y, n);
  }
  return { at: p, x, y, z: n, bend };
}

/** A line's points with how far along each is, and what is at any length. */
function measured(path: Vec3[]) {
  const s = [0];
  for (let i = 1; i < path.length; i++) s.push(s[i - 1] + len(sub(path[i], path[i - 1])));
  const at = (d: number): { p: Vec3; dir: Vec3 } => {
    let i = 1;
    while (i < path.length - 1 && s[i] < d) i++;
    const run = s[i] - s[i - 1] || 1;
    return { p: mix(path[i - 1], path[i], (d - s[i - 1]) / run), dir: unit(sub(path[i], path[i - 1])) };
  };
  return { length: s[s.length - 1], at };
}

// ---------------------------------------------------------------- rows round a line

function around(b: TriangleBVH, L: Layout): Laid {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]] as Vec3);
  const reach = len(sub(b.max, b.min));
  let from: number, to: number;
  /** The line at `t`, its direction, and the way that counts as the front. */
  let line: (t: number) => { p: Vec3; dir: Vec3; front: Vec3 };
  if (L.spine) {
    if (L.spine.length < 2) throw new Error('spine needs at least 2 [x, y, z] points through the middle of the body');
    const m = measured(L.spine);
    if (!(m.length > 0)) throw new Error('spine needs points apart from each other');
    // the front is carried along the bends without twisting
    const N = 200, fronts: Vec3[] = [], dirs: Vec3[] = [];
    const blur = m.length / 40;
    for (let i = 0; i <= N; i++) {
      const d = (i / N) * m.length;
      const dir = unit(sub(m.at(Math.min(m.length, d + blur)).p, m.at(Math.max(0, d - blur)).p));
      const was = fronts[i - 1] ?? (Math.abs(dir[2]) < 0.8 ? [0, 0, 1] : [0, -1, 0]) as Vec3;
      dirs.push(dir);
      fronts.push(unit(flat(was, dir)));
    }
    line = (t) => { const i = clamp(Math.round((t / m.length) * N), 0, N); return { p: m.at(clamp(t, 0, m.length)).p, dir: dirs[i], front: fronts[i] }; };
    [from, to] = [0, m.length];
  } else {
    const dir = unit(L.axis ?? [0, 0, 1]);
    const through = L.through ?? mix(b.min, b.max, 0.5);
    const base = add(through, dir, -dot(through, dir));
    const front = unit(flat(Math.abs(dir[2]) > 0.7 ? [0, -1, 0] : [0, 0, 1], dir));
    line = (t) => ({ p: add(base, dir, t), dir, front });
    const ts = corners.map((c) => dot(c, dir));
    [from, to] = [Math.min(...ts), Math.max(...ts)];
  }
  const whole = to - from, eps = 1e-3 * whole;
  if (L.span) [from, to] = [Math.max(from, Math.min(...L.span)), Math.min(to, Math.max(...L.span))];
  if (!(to >= from)) throw new Error('the span is not on the body');
  // just inside the ends, where there is a side to hit
  if (to - from > 4 * eps) { from += eps; to -= eps; }
  const ray = (t: number, angle: number) => {
    const { p, dir, front } = line(t), side = cross(dir, front);
    const d = add([front[0] * Math.cos(angle), front[1] * Math.cos(angle), front[2] * Math.cos(angle)], side, Math.sin(angle));
    const hit = wayOut(b, p, d);
    return hit && { hit, r: len(sub(hit.at, p)) };
  };

  // the body's mean outline along the line, and how far along the surface each part of it is
  const M = to - from < 1e-6 ? 1 : 360, K = 24;
  const t = Array.from({ length: M }, (_, i) => (M === 1 ? from : from + ((to - from) * i) / (M - 1)));
  const mean = t.map((v) => {
    let s = 0, n = 0;
    for (let k = 0; k < K; k++) { const g = ray(v, (2 * Math.PI * k) / K); if (g) { s += g.r; n++; } }
    return n >= K / 6 ? s / n : NaN;
  });
  let a = 0, z = M - 1;
  while (a < z && Number.isNaN(mean[a])) a++;
  while (z > a && Number.isNaN(mean[z])) z--;
  if (Number.isNaN(mean[a])) throw new Error(`the ${L.spine ? 'spine' : 'axis'} does not run through the body: rows go round a line inside it. Give ${L.spine ? 'points through its middle' : '"at", a point the axis passes through, or the other axis'}`);
  for (let i = a + 1; i < z; i++) if (Number.isNaN(mean[i])) mean[i] = mean[i - 1];
  if (!L.span) {
    // flat ends, and the near-flat part of rounded ones, are not part of the side
    const steep = (i: number, j: number) => Math.abs(mean[j] - mean[i]) > 2.6 * Math.abs(t[j] - t[i]);
    const [a0, z0] = [a, z];
    while (a < z - 1 && steep(a, a + 1)) a++;
    while (z > a + 1 && steep(z - 1, z)) z--;
    if (t[z] - t[a] < 0.05 * (t[z0] - t[a0])) [a, z] = [a0, z0];
  }
  const most = Math.max(...mean.slice(a, z + 1));
  const arc = [0];
  for (let i = a + 1; i <= z; i++) arc.push(arc[arc.length - 1] + Math.hypot(mean[i] - mean[i - 1], t[i] - t[i - 1]));
  const S = arc[arc.length - 1], round = 2 * Math.PI * most;

  // how many rows, and columns in the widest
  const across0 = L.spacing?.[0];
  let rows = L.rows, columns = L.columns;
  if (rows === undefined) rows = L.spacing ? S / L.spacing[1] : columns ? S / (round / columns) : S / (round / 12);
  rows = Math.max(1, Math.round(rows));
  if (columns === undefined && !across0) columns = Math.max(3, Math.round(round / (S > 1e-6 ? S / rows : round / 12)));
  // a fixed number round shrinks with the body, so its rows close up there too
  const w = arc.map((_, i) => (columns ? Math.sqrt(clamp(mean[a + i] / most, 0.04, 1)) : 1));
  const count = [0];
  for (let i = 1; i < arc.length; i++) count.push(count[i - 1] + (2 * (arc[i] - arc[i - 1])) / (w[i] + w[i - 1]));
  const C = count[count.length - 1];
  const rowAt = (c: number) => {
    if (count.length < 2 || C < 1e-9) return { t: t[a], w: 1 };
    let i = 1;
    while (i < count.length - 1 && count[i] < c) i++;
    const f = clamp((c - count[i - 1]) / (count[i] - count[i - 1] || 1), 0, 1);
    return { t: t[a + i - 1] + (t[a + i] - t[a + i - 1]) * f, w: w[i - 1] + (w[i] - w[i - 1]) * f };
  };
  const R = 180;
  const rings = Array.from({ length: rows }, (_, j) => {
    const at = rowAt(((j + 0.5) / rows) * C);
    const hits = Array.from({ length: R }, (_, k) => ray(at.t, (2 * Math.PI * k) / R));
    const known = hits.map((g, k) => (g ? k : -1)).filter((k) => k >= 0);
    // across a gap the ring goes on as wide as beside it
    const pts = hits.map((g, k) => {
      if (g) return g.hit.at;
      const near = known.reduce((best, q) => (Math.min(Math.abs(q - k), R - Math.abs(q - k)) < Math.min(Math.abs(best - k), R - Math.abs(best - k)) ? q : best), known[0] ?? 0);
      const { p, dir, front } = line(at.t), an = (2 * Math.PI * k) / R, r = hits[near]?.r ?? most;
      return add(p, add([front[0] * Math.cos(an), front[1] * Math.cos(an), front[2] * Math.cos(an)], cross(dir, front), Math.sin(an)), r);
    });
    const s = [0];
    for (let k = 1; k <= R; k++) s.push(s[k - 1] + len(sub(pts[k % R], pts[k - 1])));
    return { ...at, s, length: s[R] };
  });
  const widest = Math.max(...rings.map((q) => q.length));
  const across = columns ? widest / columns : across0!;
  const tall = C > 1e-9 ? (C / rows) * Math.max(...rings.map((q) => q.w)) : 0;
  const along = tall || L.spacing?.[1] || across;
  const spots: Spot[] = [];
  let missed = 0;
  const shift = L.stagger ?? 0;
  for (const [j, ring] of rings.entries()) {
    const n = columns ?? Math.max(1, Math.round(ring.length / across));
    const room = ring.length / n / across;
    // too little room for one: the row is left out
    if (columns ? room < 0.16 : ring.length < 0.75 * across) continue;
    const size: [number, number] = columns ? [room, tall ? (C / rows) * ring.w / tall : room] : [room > 0.7 && room < 1.35 ? room : 1, 1];
    if (spots.length + n > MOST_PLACES) throw new Error(`that is more than ${MOST_PLACES} details: use fewer rows and columns, or a wider spacing`);
    for (let i = 0; i < n; i++) {
      const d = ((i + ((j * shift) % 1)) / n) * ring.length;
      let k = 1;
      while (k < R && ring.s[k] < d) k++;
      const angle = ((k - 1 + clamp((d - ring.s[k - 1]) / (ring.s[k] - ring.s[k - 1] || 1), 0, 1)) / R) * 2 * Math.PI;
      const g = ray(ring.t, angle);
      if (!g || g.r > 3 * reach || (L.inside && !L.inside(g.hit.at, g.hit.normal))) { missed++; continue; }
      spots.push({ ...settle(b, g.hit, line(ring.t).dir, 0.4 * across * size[0], 0.4 * along * size[1]), size, row: j, through: rows > 1 ? j / (rows - 1) : 0 });
    }
  }
  return { spots, across, along, rows, missed };
}

// ---------------------------------------------------------------- a grid seen from one side

function onSide(b: TriangleBVH, L: Layout): Laid {
  const { right, up, toward } = L.view!;
  const mid = mix(b.min, b.max, 0.5), half = len(sub(b.max, b.min)) / 2 + 1;
  const look = (u: number, v: number): Hit | null => {
    const o = add(add(add(mid, right, u), up, v), toward, half);
    const g = b.raycast(o, [-toward[0], -toward[1], -toward[2]]);
    if (!g) return null;
    const normal = normalOf(b, g.tri);
    const at = add(o, toward, -g.t);
    return dot(normal, toward) > 0.15 && (!L.inside || L.inside(at, normal)) ? { at, normal } : null;
  };
  // what there is to cover
  const G = 120;
  let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
  const scan = (ua: number, ub: number, va: number, vb: number) => {
    const out = [Infinity, -Infinity, Infinity, -Infinity];
    const du = (ub - ua) / G, dv = (vb - va) / G;
    for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
      const u = ua + (i + 0.5) * du, v = va + (j + 0.5) * dv;
      if (look(u, v)) { out[0] = Math.min(out[0], u - du / 2); out[1] = Math.max(out[1], u + du / 2); out[2] = Math.min(out[2], v - dv / 2); out[3] = Math.max(out[3], v + dv / 2); }
    }
    return out;
  };
  [u0, u1, v0, v1] = scan(-half, half, -half, half);
  if (!(u1 > u0)) throw new Error('nothing of the body is there to lay them on, seen from that side');
  const pad = half / G;
  [u0, u1, v0, v1] = scan(u0 - pad, u1 + pad, v0 - pad, v1 + pad);
  const W = u1 - u0, H = v1 - v0;
  let columns = L.columns ?? (L.spacing ? W / L.spacing[0] : L.rows ? W / (H / L.rows) : 8);
  columns = Math.max(1, Math.round(columns));
  const rows = Math.max(1, Math.round(L.rows ?? (L.spacing ? H / L.spacing[1] : H / (W / columns))));
  const across = L.spacing && !L.columns ? L.spacing[0] : W / columns, along = L.spacing && !L.rows ? L.spacing[1] : H / rows;
  if (rows * columns > MOST_PLACES) throw new Error(`that is more than ${MOST_PLACES} details: use fewer rows and columns, or a wider spacing`);
  const fill = !L.spacing;
  const spots: Spot[] = [];
  let missed = 0;
  for (let j = 0; j < rows; j++) {
    const shift = (j * (L.stagger ?? 0)) % 1;
    const v = (v0 + v1) / 2 + (j - (rows - 1) / 2) * along;
    // a shifted row reaches the edge with one more
    for (let i = shift ? -1 : 0; i < columns; i++) {
      const u = (u0 + u1) / 2 + (i - (columns - 1) / 2 + shift) * across;
      const hit = look(u, v);
      const whole = !L.inside || [[0.36, 0], [-0.36, 0], [0, 0.36], [0, -0.36]].every(([p, q]) => look(u + p * across, v + q * along));
      if (!hit || !whole) { if (i >= 0) missed++; continue; }
      const s = settle(b, hit, up, 0.4 * across, 0.4 * along);
      // on a slope there is more surface under each
      const slope = (d: Vec3) => clamp(1 / Math.sqrt(Math.max(0.04, 1 - dot(d, toward) ** 2)), 1, 2.5);
      spots.push({ ...s, size: fill ? [slope(s.x), slope(s.y)] : [1, 1], row: j, through: rows > 1 ? j / (rows - 1) : 0 });
    }
  }
  return { spots, across, along, rows, missed };
}

// ---------------------------------------------------------------- evenly over the whole surface

function scattered(b: TriangleBVH, L: Layout): Laid {
  let area = 0;
  const upTo = new Float64Array(b.count);
  for (let i = 0; i < b.count; i++) { area += b.area[i]; upTo[i] = area; }
  const gap = L.spacing ? Math.min(...L.spacing) : 0;
  const want = typeof L.scatter === 'number' ? Math.round(L.scatter) : gap ? Math.ceil((1.4 * area) / (gap * gap)) : 100;
  if (want < 1) throw new Error('scatter must be how many there are, at least 1');
  if (typeof L.scatter === 'number' ? want > MOST_PLACES : area / (gap * gap || Infinity) > MOST_PLACES) throw new Error(`that is more than ${MOST_PLACES} details: scatter fewer, or give a wider spacing`);
  // the same every time
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const tries = Math.min(24000, Math.max(1500, 14 * want));
  const guess = Math.sqrt(area / want), found: Hit[] = [];
  const dir = L.axis ? unit(L.axis) : null;
  for (let i = 0; i < tries; i++) {
    const x = ((i + rnd()) / tries) * area;
    let lo = 0, hi = b.count - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (upTo[m] < x) lo = m + 1; else hi = m; }
    let r = rnd(), s = rnd();
    if (r + s > 1) { r = 1 - r; s = 1 - s; }
    const o = lo * 9, c = (k: number) => [b.tri[o + k * 3], b.tri[o + k * 3 + 1], b.tri[o + k * 3 + 2]] as Vec3;
    const p = add(add(c(0), sub(c(1), c(0)), r), sub(c(2), c(0)), s), normal = normalOf(b, lo);
    const span = L.span, d = dot(p, dir ?? [0, 0, 1]);
    if (span && (d < Math.min(...span) || d > Math.max(...span))) continue;
    if (L.inside && !L.inside(p, normal)) continue;
    // the walls of a hollow are not its surface: nothing gets out from there
    const out = add(p, normal, 1e-3);
    const side = unit(cross(normal, Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), other = cross(normal, side);
    if (([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const).every(([q, w]) => b.blocked(out, unit(add(add(normal, side, q), other, w))))) continue;
    found.push({ at: p, normal });
  }
  if (!found.length) throw new Error('there is no surface there to scatter them on');
  // the furthest from all the others next, until there are enough
  const far = new Float64Array(found.length).fill(Infinity), taken: number[] = [];
  let next = 0, last = Infinity;
  for (let i = 1; i < found.length; i++) if (found[i].at[2] > found[next].at[2]) next = i;
  const enough = typeof L.scatter === 'number' ? want : MOST_PLACES;
  while (taken.length < Math.min(enough, found.length)) {
    if (taken.length) { if (far[next] <= 0 || (gap && typeof L.scatter !== 'number' && far[next] < gap * gap)) break; last = far[next]; }
    taken.push(next);
    const p = found[next].at;
    let best = 0;
    for (let i = 0; i < found.length; i++) {
      const q = found[i].at, d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
      if (d < far[i]) far[i] = d;
      if (far[i] > far[best]) best = i;
    }
    next = best;
  }
  const room = gap || (Number.isFinite(last) ? Math.sqrt(last) : guess);
  const spots: Spot[] = [];
  let missed = 0;
  for (const i of taken) {
    const s = settle(b, found[i], L.axis ?? [0, 0, 1], 0.35 * room, 0.35 * room);
    // over an edge it would stand in the air
    if (dot(s.z, found[i].normal) < 0.8) { missed++; continue; }
    spots.push({ ...s, size: [1, 1], row: 0, through: 0 });
  }
  return { spots, across: room, along: room, rows: 1, missed };
}

// ---------------------------------------------------------------- along a line, or at points

function atPoints(b: TriangleBVH, list: { p: Vec3; dir?: Vec3 }[], room: [number, number], L: Layout): Laid {
  const spots: Spot[] = [];
  let missed = 0;
  for (const [i, { p, dir }] of list.entries()) {
    const c = b.closest(p);
    if (!c) { missed++; continue; }
    const hit = { at: c.point, normal: normalOf(b, c.tri) };
    if (L.inside && !L.inside(hit.at, hit.normal)) { missed++; continue; }
    // along a line, across is along it
    const up = dir ? cross(hit.normal, dir) : L.axis ?? [0, 0, 1] as Vec3;
    spots.push({ ...settle(b, hit, up, 0.4 * room[0], 0.4 * room[1]), size: [1, 1], row: 0, through: list.length > 1 ? i / (list.length - 1) : 0 });
  }
  return { spots, across: room[0], along: room[1], rows: 1, missed };
}

/** Lays a pattern out over a body's surface. */
export function layOut(b: TriangleBVH, L: Layout): Laid {
  if (!b.count) throw new Error('the body it goes on has no geometry');
  for (const k of ['rows', 'columns', 'count'] as const) if (L[k] !== undefined && !(L[k]! >= 1)) throw new Error(`${k} must be 1 or more`);
  if (L.spacing && !L.spacing.every((v) => v > 0)) throw new Error('spacing must be more than 0 mm');
  if (L.points) {
    if (L.points.length > MOST_PLACES) throw new Error(`at most ${MOST_PLACES} points`);
    // the usual distance to the next one, when no spacing is given
    const near = L.points.map((p, i) => Math.min(...L.points!.map((q, j) => (i === j ? Infinity : len(sub(p, q)))))).filter(Number.isFinite).sort((x, y) => x - y);
    const room = near[near.length >> 1] || 0.1 * len(sub(b.max, b.min));
    return atPoints(b, L.points.map((p) => ({ p })), L.spacing ?? [room, room], L);
  }
  if (L.path) {
    if (L.path.length < 2) throw new Error('path needs at least 2 [x, y, z] points');
    const m = measured(L.path), closed = len(sub(L.path[0], L.path[L.path.length - 1])) < 1e-3 * m.length;
    if (!(m.length > 0)) throw new Error('path needs points apart from each other');
    const parts = Math.max(1, Math.round(L.count ? (closed ? L.count : L.count - 1) : m.length / (L.spacing?.[0] ?? m.length / 10)));
    const n = closed ? parts : L.count === 1 ? 1 : parts + 1, step = m.length / parts;
    if (n > MOST_PLACES) throw new Error(`that is more than ${MOST_PLACES} details: give a wider spacing`);
    return atPoints(b, Array.from({ length: n }, (_, i) => { const q = m.at(n === 1 ? m.length / 2 : i * step); return { p: q.p, dir: q.dir }; }), [step, L.spacing?.[1] ?? step], L);
  }
  if (L.scatter !== undefined) return scattered(b, L);
  if (L.view && !L.axis && !L.spine) return onSide(b, L);
  return around(b, L);
}
