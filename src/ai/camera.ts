/**
 * The camera a picture was taken with. Marking a few points of the object in
 * the picture (the corners of a box, say) and saying where each is on it
 * gives the camera's place, direction and lens, and any sizes left unknown.
 * After that every pixel can be measured: put on a face or an edge of the
 * object, in millimetres, and the design can be drawn exactly as the picture
 * shows it. Everything runs in the page.
 */
import type { Vec2, Vec3 } from '../core/types';
import type { Pixels } from './vision';

/**
 * A point p is seen at x = cx + ((u − cx) + s·X) / (1 − k·Z), y = cy + ((v − cy) − s·Y) / (1 − k·Z),
 * where X, Y, Z are p − centre along right, up and toward. `k` is one over the
 * camera's distance (0: no perspective), so one model covers a phone photo, a
 * product picture taken from far away and a drawing.
 */
export interface PhotoCamera {
  right: Vec3;
  up: Vec3;
  /** From the scene to the camera. */
  toward: Vec3;
  /** A point in the middle of the scene, seen at (u, v). */
  centre: Vec3;
  u: number;
  v: number;
  /** Pixels per millimetre at the centre's distance. */
  s: number;
  k: number;
  /** The middle of the lens in the picture. */
  cx: number;
  cy: number;
  width: number;
  height: number;
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const RAD = Math.PI / 180;

/** Where a point shows in the picture, and how far toward the camera it is from the centre. */
export function project(c: PhotoCamera, p: ArrayLike<number>): [number, number, number] {
  const q = [p[0] - c.centre[0], p[1] - c.centre[1], p[2] - c.centre[2]];
  const Z = dot(q, c.toward);
  const w = Math.max(1e-6, 1 - c.k * Z);
  return [c.cx + (c.u - c.cx + c.s * dot(q, c.right)) / w, c.cy + (c.v - c.cy - c.s * dot(q, c.up)) / w, Z];
}

/** The line of sight through a pixel: a point on it and its direction (away from the camera). */
export function sightLine(c: PhotoCamera, x: number, y: number): { from: Vec3; dir: Vec3 } {
  // on the plane Z = z: X = ((x − cx)(1 − kz) − (u − cx)) / s
  const at = (z: number): Vec3 => {
    const w = 1 - c.k * z;
    const X = ((x - c.cx) * w - (c.u - c.cx)) / c.s, Y = -((y - c.cy) * w - (c.v - c.cy)) / c.s;
    return [0, 1, 2].map((i) => c.centre[i] + X * c.right[i] + Y * c.up[i] + z * c.toward[i]) as Vec3;
  };
  const a = at(0), b = at(-100);
  return { from: a, dir: unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]) };
}

/** Where the line of sight through a pixel meets the plane n·p = d, or null when it runs along it. */
export function onPlane(c: PhotoCamera, x: number, y: number, n: Vec3, d: number): Vec3 | null {
  const { from, dir } = sightLine(c, x, y);
  const m = dot(n, dir);
  if (Math.abs(m) < 0.02) return null;
  const t = (d - dot(n, from)) / m;
  return [from[0] + t * dir[0], from[1] + t * dir[1], from[2] + t * dir[2]];
}

/** The point of the line through `p` along `axis` that shows nearest a pixel, and how many pixels off it is. */
export function onLine(c: PhotoCamera, x: number, y: number, p: Vec3, axis: Vec3): { point: Vec3; off: number } {
  const { from, dir } = sightLine(c, x, y);
  const a = unit(axis);
  // the closest points of the two lines
  const w = [p[0] - from[0], p[1] - from[1], p[2] - from[2]];
  const b = dot(a, dir), d = dot(a, w), e = dot(dir, w), den = 1 - b * b;
  const t = den < 1e-9 ? 0 : (b * e - d) / den;
  const point: Vec3 = [p[0] + t * a[0], p[1] + t * a[1], p[2] + t * a[2]];
  const q = project(c, point);
  return { point, off: Math.hypot(q[0] - x, q[1] - y) };
}

/** How the camera stands: turned round from the front (+: to the right), above, rolled, and its distance. */
export function cameraWords(c: PhotoCamera) {
  const above = Math.asin(Math.max(-1, Math.min(1, c.toward[2]))) / RAD;
  const turn = Math.abs(c.toward[2]) > 0.999 ? Math.atan2(-c.up[0], c.up[1]) / RAD : Math.atan2(c.toward[0], -c.toward[1]) / RAD;
  const level = Math.abs(c.toward[2]) > 0.999 ? c.up : cross(c.toward, unit(cross([0, 0, 1], c.toward)));
  const roll = Math.atan2(dot(cross(level, c.up), c.toward), dot(level, c.up)) / RAD;
  return {
    turned_deg: Math.round(turn * 10) / 10, from_above_deg: Math.round(above * 10) / 10, roll_deg: Math.round(roll * 10) / 10,
    distance_mm: c.k > 1e-7 ? Math.round(1 / c.k) : null,
    field_of_view_deg: c.k > 1e-7 ? Math.round((2 * Math.atan((c.width / 2) * (c.k / c.s))) / RAD * 10) / 10 : null,
    px_per_mm: Math.round(c.s * 1000) / 1000,
  };
}

/** The same camera for the picture at another size. */
export function scaleCamera(c: PhotoCamera, width: number, height: number): PhotoCamera {
  const f = width / c.width, g = height / c.height;
  return { ...c, u: c.u * f, v: c.v * g, s: c.s * f, cx: c.cx * f, cy: c.cy * g, width, height };
}

/** Axes of a camera turned `turn` round from the front and `above` it, in degrees, rolled by `roll`. */
export function axesFor(turn: number, above: number, roll = 0): { right: Vec3; up: Vec3; toward: Vec3 } {
  const t = turn * RAD, a = above * RAD, q = roll * RAD;
  const toward: Vec3 = [Math.sin(t) * Math.cos(a), -Math.cos(t) * Math.cos(a), Math.sin(a)];
  const right0: Vec3 = [Math.cos(t), Math.sin(t), 0];
  const up0 = cross(toward, right0);
  const c = Math.cos(q), s = Math.sin(q);
  return {
    toward,
    right: [0, 1, 2].map((i) => c * right0[i] + s * up0[i]) as Vec3,
    up: [0, 1, 2].map((i) => c * up0[i] - s * right0[i]) as Vec3,
  };
}

/** Three axes turned by a small rotation vector (radians). */
export function turnAxes(ax: { right: Vec3; up: Vec3; toward: Vec3 }, w: Vec3) {
  const a = Math.hypot(w[0], w[1], w[2]);
  if (a < 1e-12) return ax;
  const n: Vec3 = [w[0] / a, w[1] / a, w[2] / a], c = Math.cos(a), s = Math.sin(a);
  const rot = (v: Vec3): Vec3 => {
    const x = cross(n, v), d = dot(n, v) * (1 - c);
    return [0, 1, 2].map((i) => v[i] * c + x[i] * s + n[i] * d) as Vec3;
  };
  const right = unit(rot(ax.right)), toward0 = rot(ax.toward);
  const up = unit(cross(toward0, right));
  return { right, up, toward: cross(right, up) };
}

/** Solves the square system A·x = b, or null when it has no one answer. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export interface Mark {
  /** Where it is in the picture, pixels. */
  px: Vec2;
  /** Where it is on the object, given the sizes being solved for. */
  at: (sizes: number[]) => Vec3;
}

export interface SolvedCamera {
  /** Turned and from above, in degrees. */
  view: [number, number];
  camera: PhotoCamera;
  /** The solved sizes, in the order given. */
  sizes: number[];
  /** How far each of those may be off, given how well the marks agree; Infinity when no mark tells. */
  unsure: number[];
  /** Each mark's distance from where the camera puts it, pixels. */
  off: number[];
  rms: number;
  /** Another camera that fits nearly as well (a flat set of marks can be seen two ways). */
  other?: { turned_deg: number; from_above_deg: number; rms: number };
}

/**
 * Finds the camera (and the sizes marked unknown) that puts every mark where
 * the picture shows it: least squares from many starting directions, kept to
 * lenses that exist (the object no nearer than about its own size) and to
 * cameras that are not rolled unless the marks say so.
 */
export function solveCamera(marks: Mark[], picture: { width: number; height: number }, opts: { sizes?: number[]; parallel?: boolean; near?: [number, number]; free?: boolean[] } = {}): SolvedCamera {
  const guess = opts.sizes ?? [];
  const nS = guess.length;
  const cx = picture.width / 2, cy = picture.height / 2;
  const unknowns = 6 + (opts.parallel ? 0 : 1) + nS;
  if (marks.length * 2 < unknowns) {
    throw new Error(`${marks.length} points give ${marks.length * 2} numbers, and there are ${unknowns} to find: mark at least ${Math.ceil(unknowns / 2)} points${nS ? ', or give more sizes' : ''}.`);
  }
  const pts0 = marks.map((m) => m.at(guess));
  const mid = [0, 1, 2].map((i) => (Math.min(...pts0.map((p) => p[i])) + Math.max(...pts0.map((p) => p[i]))) / 2) as Vec3;
  const R = Math.max(1e-3, ...pts0.map((p) => Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2])));
  const spread = (() => {
    // 0 when every mark lies in one plane
    const q = pts0.map((p) => [p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]] as Vec3);
    let big = 0;
    for (let i = 0; i < q.length; i++) for (let j = i + 1; j < q.length; j++) for (let k = j + 1; k < q.length; k++) for (let l = k + 1; l < q.length; l++) {
      const e = [j, k, l].map((n) => [q[n][0] - q[i][0], q[n][1] - q[i][1], q[n][2] - q[i][2]] as Vec3);
      big = Math.max(big, Math.abs(dot(e[0], cross(e[1], e[2]))) / R ** 3);
    }
    return big;
  })();
  const pxSize = Math.max(8, ...marks.map((m) => Math.hypot(m.px[0] - marks[0].px[0], m.px[1] - marks[0].px[1])));
  // sizes keep their sign and move by their own scale; places and offsets, which may be nothing or change side, move freely
  const free = guess.map((g, i) => opts.free?.[i] ?? !(g > 0.02 * R));
  const sizesAt = (lz: number[]) => guess.map((g, i) => (free[i] ? g + lz[i] * 0.4 * R : g * Math.exp(lz[i])));
  // where the marks are on the object, worked out once for each set of sizes
  const placed = new Map<string, Vec3[]>();
  const pointsAt = (lz: number[]): Vec3[] => {
    const key = lz.join();
    let got = placed.get(key);
    if (!got) {
      if (placed.size > 400) placed.clear();
      const sizes = sizesAt(lz);
      placed.set(key, (got = marks.map((m) => m.at(sizes))));
    }
    return got;
  };
  type S = { ax: ReturnType<typeof axesFor>; u: number; v: number; ls: number; k: number; lz: number[] };
  const camOf = (q: S): PhotoCamera => ({ ...q.ax, centre: mid, u: q.u, v: q.v, s: Math.exp(q.ls), k: opts.parallel ? 0 : q.k, cx, cy, width: picture.width, height: picture.height });
  // the smallest perspective is none; the largest a camera about 0.75 of the object's size from its middle
  const kMax = 0.62 / R;
  const residuals = (q: S): number[] => {
    const c = camOf(q);
    const out: number[] = [];
    pointsAt(q.lz).forEach((at, i) => { const p = project(c, at); out.push(p[0] - marks[i].px[0], p[1] - marks[i].px[1]); });
    // gentle pulls, a fraction of a pixel: upright, a lens of ordinary length, sizes near the guess
    const w = 0.004 * pxSize;
    const level = cross(q.ax.toward, unit(cross([0, 0, 1], q.ax.toward)));
    if (Math.abs(q.ax.toward[2]) < 0.985) out.push(w * dot(cross(level, q.ax.up), q.ax.toward));
    if (!opts.parallel) out.push(w * 0.5 * (q.k * R - 0.12));
    for (const l of q.lz) out.push(w * 0.15 * l);
    return out;
  };
  const cost = (r: number[]) => r.reduce((a, v) => a + v * v, 0);
  const n = 6 + (opts.parallel ? 0 : 1) + nS;
  const step = (q: S, d: number[]): S => {
    const ax = turnAxes(q.ax, [0, 1, 2].map((i) => d[0] * q.ax.right[i] + d[1] * q.ax.up[i] + d[2] * q.ax.toward[i]) as Vec3);
    let at = 6;
    const k = opts.parallel ? 0 : Math.max(0, Math.min(kMax, q.k + d[at++] / R));
    return { ax, u: q.u + d[3] * pxSize, v: q.v + d[4] * pxSize, ls: q.ls + d[5], k, lz: q.lz.map((v, i) => Math.max(-3, Math.min(3, v + d[at + i]))) };
  };
  const climb = (q0: S, rounds: number): { q: S; c: number } => {
    let q = q0, r = residuals(q), c = cost(r), lam = 1e-2;
    for (let it = 0; it < rounds; it++) {
      const J: number[][] = [];
      for (let j = 0; j < n; j++) {
        const h = 1e-5, d = new Array(n).fill(0);
        // the lens can only be stretched inward at its limits
        d[j] = !opts.parallel && j === 6 && q.k >= kMax - 1e-9 ? -h : h;
        const r2 = residuals(step(q, d));
        J.push(r2.map((v, i) => (v - r[i]) / d[j]));
      }
      const A = J.map((a) => J.map((b) => a.reduce((s, v, i) => s + v * b[i], 0)));
      const g = J.map((a) => -a.reduce((s, v, i) => s + v * r[i], 0));
      let better = false;
      for (let tries = 0; tries < 8; tries++) {
        const M = A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lam) + 1e-9 : v)));
        const d = solveLinear(M, g);
        if (d) {
          const m = Math.hypot(d[0], d[1], d[2]);
          if (m > 0.6) for (let i = 0; i < d.length; i++) d[i] *= 0.6 / m;
          const q2 = step(q, d), r2 = residuals(q2), c2 = cost(r2);
          if (c2 < c) {
            const gain = c - c2;
            q = q2; r = r2; c = c2; lam = Math.max(1e-9, lam / 5); better = gain > 1e-9 * (1 + c);
            break;
          }
        }
        lam *= 6;
      }
      if (!better) break;
    }
    return { q, c };
  };
  const starts: Array<{ q: S; c: number }> = [];
  const turns = opts.near ? [-14, 0, 14].map((d) => opts.near![0] + d) : Array.from({ length: 24 }, (_, i) => -180 + 15 * i);
  const aboves = opts.near ? [-8, 8].map((d) => opts.near![1] + d) : [-30, -5, 15, 35, 55, 80];
  for (const t of turns) for (const a of aboves) {
    const ax = axesFor(t, Math.max(-85, Math.min(88, a)));
    // the best place and size for this direction, without perspective
    const X = pts0.map((p) => { const q = [p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]]; return [dot(q, ax.right), -dot(q, ax.up)]; });
    const mx = X.reduce((s, q) => s + q[0], 0) / X.length, my = X.reduce((s, q) => s + q[1], 0) / X.length;
    const px = marks.reduce((s, m) => s + m.px[0], 0) / marks.length, py = marks.reduce((s, m) => s + m.px[1], 0) / marks.length;
    let num = 0, den = 0;
    X.forEach((q, i) => { num += (q[0] - mx) * (marks[i].px[0] - px) + (q[1] - my) * (marks[i].px[1] - py); den += (q[0] - mx) ** 2 + (q[1] - my) ** 2; });
    const s = num / Math.max(1e-9, den);
    if (!(s > 0)) continue;
    const q: S = { ax, u: px - s * mx, v: py - s * my, ls: Math.log(s), k: opts.parallel ? 0 : 0.12 / R, lz: guess.map(() => 0) };
    starts.push({ q, c: cost(residuals(q)) });
  }
  if (!starts.length) throw new Error('No camera could show the points like that. Check that each point in the picture goes with its place on the object (x to the right, y away from the viewer, z up).');
  starts.sort((a, b) => a.c - b.c);
  const tried = starts.slice(0, opts.near ? 4 : 36).map((s) => climb(s.q, 12)).sort((a, b) => a.c - b.c).slice(0, opts.near ? 2 : 8).map((s) => climb(s.q, 80)).sort((a, b) => a.c - b.c);
  const report = (q: S): SolvedCamera => {
    const camera = camOf(q), sizes = sizesAt(q.lz), at = pointsAt(q.lz);
    const off = marks.map((m, i) => { const p = project(camera, at[i]); return Math.hypot(p[0] - m.px[0], p[1] - m.px[1]); });
    const w = cameraWords(camera);
    return { camera, sizes, unsure: [], off, view: [w.turned_deg, w.from_above_deg], rms: Math.sqrt(off.reduce((s, v) => s + v * v, 0) / off.length) };
  };
  /** From how much each number moves the marks: how far a size could move with everything else making up for it. */
  const unsureOf = (q: S, rms: number): number[] => {
    if (!nS) return [];
    const m = 2 * marks.length, r = residuals(q).slice(0, m), h = 1e-5;
    const J = Array.from({ length: n }, (_, j) => { const d = new Array(n).fill(0); d[j] = !opts.parallel && j === 6 && q.k >= kMax - 1e-9 ? -h : h; return residuals(step(q, d)).slice(0, m).map((v, i) => (v - r[i]) / d[j]); });
    const A = J.map((a, i) => J.map((b, j) => a.reduce((t, v, k) => t + v * b[k], 0) + (i === j ? 1e-7 * pxSize * pxSize : 0)));
    const noise = Math.max(0.7, rms * Math.sqrt(m / Math.max(2, m - n)));
    return guess.map((_, i) => {
      const e = new Array(n).fill(0);
      e[n - nS + i] = 1;
      const x = solveLinear(A, e), off = x ? noise * Math.sqrt(Math.max(0, x[n - nS + i])) : Infinity;
      return off > 3 ? Infinity : off * (free[i] ? 0.4 * R : sizesAt(q.lz)[i]);
    });
  };
  // a size that ran to its limit was no size but a place: let it change side
  const stuck = tried[0].q.lz.map((v, i) => !free[i] && Math.abs(v) > 2.6);
  if (!opts.free && stuck.some(Boolean)) return solveCamera(marks, picture, { ...opts, free: free.map((f, i) => f || stuck[i]) });
  const all = tried.map((t) => report(t.q));
  // seen two ways alike: from above is the usual one
  let best = all[0];
  const unsure = new Map(all.map((a, i) => [a, tried[i].q]));
  const alike = all.filter((a) => a.rms < best.rms + 0.004 * pxSize && Math.acos(Math.max(-1, Math.min(1, dot(a.camera.toward, best.camera.toward)))) > 12 * RAD);
  const flip = alike[0];
  if (flip && spread < 0.02 && best.camera.toward[2] < -0.05 && flip.camera.toward[2] > 0.05) { alike[0] = best; best = flip; }
  if (alike[0]) { const w = cameraWords(alike[0].camera); best.other = { turned_deg: w.turned_deg, from_above_deg: w.from_above_deg, rms: alike[0].rms }; }
  best.unsure = unsureOf(unsure.get(best)!, best.rms);
  return best;
}

/**
 * A camera from marks of which a few may be wrong (a corner misread, a point put
 * on another corner): marks that disagree with all the others are left out, as
 * long as enough remain to be sure. `left` lists them.
 */
export function solveRobust(marks: Mark[], picture: { width: number; height: number }, opts: { sizes?: number[]; parallel?: boolean } = {}): SolvedCamera & { left: number[] } {
  let best = solveCamera(marks, picture, opts);
  const left: number[] = [];
  const xs = marks.map((m) => m.px[0]), ys = marks.map((m) => m.px[1]);
  const fine = 0.0022 * Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const unknowns = 6 + (opts.parallel ? 0 : 1) + (opts.sizes?.length ?? 0);
  // each point left out must leave two numbers more than there are unknowns, or anything would fit
  while (best.rms > fine && left.length < Math.floor(marks.length / 3) && (marks.length - left.length - 1) * 2 >= unknowns + 2) {
    let next: { i: number; got: SolvedCamera } | null = null;
    for (let i = 0; i < marks.length; i++) {
      if (left.includes(i)) continue;
      const keep = marks.filter((_, j) => j !== i && !left.includes(j));
      try {
        const got = solveCamera(keep, picture, { ...opts, near: [best.view[0], best.view[1]] });
        if (!next || got.rms < next.got.rms) next = { i, got };
      } catch { /* too few directions left without this one */ }
    }
    if (!next || next.got.rms > 0.62 * best.rms) break;
    left.push(next.i);
    best = next.got;
  }
  const off = marks.map((m) => { const p = project(best.camera, m.at(best.sizes)); return Math.hypot(p[0] - m.px[0], p[1] - m.px[1]); });
  return { ...best, off, left };
}

/**
 * The sizes that marked points really have, for a camera whose angle and lens
 * are known from elsewhere: only where it stands and how large it shows things
 * are found with them. Each size stays near what was given unless the picture
 * says otherwise.
 */
export function sizesAt(cam: PhotoCamera, marks: Mark[], given: number[]): { camera: PhotoCamera; sizes: number[]; off: number[]; rms: number } {
  const per = cam.k / Math.max(1e-12, cam.s), n = given.length, all = n + 3, reach = Math.max(1e-3, ...given.map(Math.abs));
  const camOf = (q: number[]): PhotoCamera => { const s = cam.s * Math.exp(q[n + 2]); return { ...cam, u: cam.u + q[n], v: cam.v + q[n + 1], s, k: s * per }; };
  const places = (q: number[]) => { const c = camOf(q), v = q.slice(0, n); return marks.flatMap((m) => { const p = project(c, m.at(v)); return [p[0] - m.px[0], p[1] - m.px[1]]; }); };
  // a gentle pull toward what was given: a twentieth of a pixel for each pixel moved
  const pulls = (q: number[]) => given.map((g, i) => 0.05 * cam.s * (q[i] - g));
  const errors = (q: number[]) => [...places(q), ...pulls(q)], cost = (e: number[]) => e.reduce((a, v) => a + v * v, 0);
  let q = [...given, 0, 0, 0], e = errors(q), c = cost(e), lam = 1e-3;
  const h = [...given.map(() => 1e-4 * reach), 1e-3, 1e-3, 1e-6];
  for (let round = 0; round < 40; round++) {
    const J = Array.from({ length: all }, (_, j) => { const p = [...q]; p[j] += h[j]; return errors(p).map((v, i) => (v - e[i]) / h[j]); });
    const A = J.map((a) => J.map((b) => a.reduce((t, v, i) => t + v * b[i], 0))), g = J.map((a) => -a.reduce((t, v, i) => t + v * e[i], 0));
    let gain = 0;
    for (let tries = 0; tries < 8; tries++, lam *= 6) {
      const d = solveLinear(A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lam) + 1e-9 : v))), g);
      if (!d) continue;
      const p = q.map((v, i) => v + d[i]), e2 = errors(p), c2 = cost(e2);
      if (c2 < c) { gain = c - c2; q = p; e = e2; c = c2; lam = Math.max(1e-9, lam / 5); break; }
    }
    if (gain <= 1e-7 * (1 + c)) break;
  }
  const o = places(q), off = marks.map((_, i) => Math.hypot(o[2 * i], o[2 * i + 1]));
  return { camera: camOf(q), sizes: q.slice(0, n), off, rms: Math.sqrt(off.reduce((t, v) => t + v * v, 0) / off.length) };
}

/**
 * A marked corner moved to the exact corner of the edges beside it: the point
 * every edge near it runs through (each gradient square on to the line from it).
 */
export function snapCorner(px: Pixels, at: Vec2, reach: number): Vec2 {
  const { data, width: w, height: h } = px;
  const L = (x: number, y: number) => { const i = (Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 4; return 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2]; };
  let [qx, qy] = at;
  const R = Math.max(3, Math.round(reach));
  for (let it = 0; it < 12; it++) {
    let a = 0, b = 0, c = 0, p = 0, q = 0;
    const x0 = Math.round(qx - 0.5), y0 = Math.round(qy - 0.5);
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const x = x0 + dx, y = y0 + dy;
      if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
      const gx = (L(x + 1, y) - L(x - 1, y)) / 2, gy = (L(x, y + 1) - L(x, y - 1)) / 2;
      if (gx * gx + gy * gy < 25) continue;
      const k = Math.exp(-(dx * dx + dy * dy) / (0.5 * R * R));
      const X = x + 0.5, Y = y + 0.5;
      a += k * gx * gx; b += k * gx * gy; c += k * gy * gy;
      p += k * (gx * gx * X + gx * gy * Y); q += k * (gx * gy * X + gy * gy * Y);
    }
    const det = a * c - b * b;
    // one straight edge, or nothing, near it: no corner to go to
    if (!(det > 0.02 * (a + c) ** 2 / 4)) return at;
    const nx = (c * p - b * q) / det, ny = (a * q - b * p) / det;
    if (Math.hypot(nx - at[0], ny - at[1]) > reach) return at;
    const moved = Math.hypot(nx - qx, ny - qy);
    qx = nx; qy = ny;
    if (moved < 0.02) break;
  }
  return [qx, qy];
}

/** A colour from the picture between pixels (bilinear). */
function sample(px: Pixels, x: number, y: number, out: number[]) {
  const { data, width: w, height: h } = px;
  const fx = Math.max(0, Math.min(w - 1.001, x - 0.5)), fy = Math.max(0, Math.min(h - 1.001, y - 0.5));
  const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
  const i = (iy * w + ix) * 4, j = i + (ix + 1 < w ? 4 : 0), dn = iy + 1 < h ? w * 4 : 0;
  for (let c = 0; c < 3; c++) out[c] = (data[i + c] * (1 - tx) + data[j + c] * tx) * (1 - ty) + (data[i + dn + c] * (1 - tx) + data[j + dn + c] * tx) * ty;
}

/** A flat face of the object: a point on it and its right and up directions as seen from outside. */
export interface FacePlane { origin: Vec3; right: Vec3; up: Vec3 }

/**
 * A flat face straightened: what the picture shows of the rectangle from
 * (a0, b0) to (a1, b1) mm along the face's right and up, as if seen square on,
 * at `mm` millimetres a pixel. Outside the picture it is white.
 */
export function flattenFace(px: Pixels, cam: PhotoCamera, face: FacePlane, rect: [number, number, number, number], mm: number): Pixels {
  const [a0, b0, a1, b1] = rect;
  const w = Math.max(2, Math.round((a1 - a0) / mm)), h = Math.max(2, Math.round((b1 - b0) / mm));
  const data = new Uint8ClampedArray(w * h * 4);
  const c = scaleCamera(cam, px.width, px.height), rgb = [0, 0, 0], sum = [0, 0, 0];
  // more than one look a pixel where the picture is finer than the result
  const n = Math.max(1, Math.min(3, Math.round(mm * c.s)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    sum[0] = sum[1] = sum[2] = 0;
    let got = 0;
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
      const a = a0 + (x + (sx + 0.5) / n) * mm, b = b1 - (y + (sy + 0.5) / n) * mm;
      const p = project(c, [0, 1, 2].map((i) => face.origin[i] + a * face.right[i] + b * face.up[i]));
      if (p[0] < 0 || p[1] < 0 || p[0] > px.width || p[1] > px.height) continue;
      sample(px, p[0], p[1], rgb);
      for (let k = 0; k < 3; k++) sum[k] += rgb[k];
      got++;
    }
    const i = (y * w + x) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = got ? sum[k] / got : 255;
    data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}

export interface DrawnMesh { positions: ArrayLike<number>; indices: ArrayLike<number> }

/** The design drawn as the camera sees it: which mesh each pixel shows (−1: none), how near, and which way its surface faces. */
export interface ModelView {
  width: number;
  height: number;
  id: Int16Array;
  /** Toward the camera from the scene's centre, mm. */
  depth: Float32Array;
  /** The surface's direction in the camera's axes (right, up, toward), three a pixel. */
  normal: Float32Array;
}

/** Draws meshes through a camera, nearest surface first (z-buffer). */
export function drawModel(meshes: DrawnMesh[], camera: PhotoCamera, width = camera.width, height = camera.height): ModelView {
  const c = scaleCamera(camera, width, height);
  const id = new Int16Array(width * height).fill(-1), depth = new Float32Array(width * height).fill(-Infinity), normal = new Float32Array(width * height * 3);
  meshes.forEach(({ positions: P, indices: I }, m) => {
    const nv = P.length / 3;
    const X = new Float64Array(nv), Y = new Float64Array(nv), W = new Float64Array(nv), Z = new Float64Array(nv), CX = new Float64Array(nv), CY = new Float64Array(nv);
    for (let i = 0; i < nv; i++) {
      const a = P[3 * i] - c.centre[0], b = P[3 * i + 1] - c.centre[1], d = P[3 * i + 2] - c.centre[2];
      CX[i] = a * c.right[0] + b * c.right[1] + d * c.right[2];
      CY[i] = a * c.up[0] + b * c.up[1] + d * c.up[2];
      Z[i] = a * c.toward[0] + b * c.toward[1] + d * c.toward[2];
      W[i] = 1 - c.k * Z[i];
      X[i] = c.cx + (c.u - c.cx + c.s * CX[i]) / W[i];
      Y[i] = c.cy + (c.v - c.cy - c.s * CY[i]) / W[i];
    }
    for (let t = 0; t < I.length; t += 3) {
      const i0 = I[t], i1 = I[t + 1], i2 = I[t + 2];
      if (W[i0] <= 1e-3 || W[i1] <= 1e-3 || W[i2] <= 1e-3) continue; // behind the camera
      const ax = X[i0], ay = Y[i0], bx = X[i1], by = Y[i1], ex = X[i2], ey = Y[i2];
      const area = (bx - ax) * (ey - ay) - (by - ay) * (ex - ax);
      // y runs down the picture, so a face turned to the camera goes clockwise here
      if (area >= -1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, ex))), x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, ex)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, ey))), y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, ey)));
      if (x0 > x1 || y0 > y1) continue;
      const u1 = CX[i1] - CX[i0], u2 = CY[i1] - CY[i0], u3 = Z[i1] - Z[i0], v1 = CX[i2] - CX[i0], v2 = CY[i2] - CY[i0], v3 = Z[i2] - Z[i0];
      let nx = u2 * v3 - u3 * v2, ny = u3 * v1 - u1 * v3, nz = u1 * v2 - u2 * v1;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      const q0 = 1 / W[i0], q1 = 1 / W[i1], q2 = 1 / W[i2];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const e2 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area;
        const e0 = ((ex - bx) * (py - by) - (ey - by) * (px - bx)) / area;
        const e1 = 1 - e0 - e2;
        if (e0 < -1e-9 || e1 < -1e-9 || e2 < -1e-9) continue;
        // depth between corners, true to perspective
        const w = e0 * q0 + e1 * q1 + e2 * q2;
        const z = (e0 * Z[i0] * q0 + e1 * Z[i1] * q1 + e2 * Z[i2] * q2) / w;
        const j = y * width + x;
        if (z > depth[j]) { depth[j] = z; id[j] = m; normal[3 * j] = nx; normal[3 * j + 1] = ny; normal[3 * j + 2] = nz; }
      }
    }
  });
  return { width, height, id, depth, normal };
}

/** The lines a drawing of the design would show: outlines, where one part passes in front of another, and creases. */
export function modelLines(v: ModelView, creaseDeg = 25): Uint8Array {
  const { width: w, height: h, id, depth, normal } = v;
  const out = new Uint8Array(w * h), cosC = Math.cos(creaseDeg * RAD);
  let span = 0;
  { let lo = Infinity, hi = -Infinity; for (let i = 0; i < id.length; i++) if (id[i] >= 0) { lo = Math.min(lo, depth[i]); hi = Math.max(hi, depth[i]); } span = Math.max(1e-3, hi - lo); }
  const edge = (i: number, j: number) => {
    if (id[i] !== id[j]) return true;
    if (id[i] < 0) return false;
    const n = normal[3 * i] * normal[3 * j] + normal[3 * i + 1] * normal[3 * j + 1] + normal[3 * i + 2] * normal[3 * j + 2];
    if (n < cosC) return true;
    return Math.abs(depth[i] - depth[j]) > 0.06 * span && Math.min(normal[3 * i + 2], normal[3 * j + 2]) > 0.25;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if ((x + 1 < w && edge(i, i + 1)) || (y + 1 < h && edge(i, i + w))) out[i] = 1;
  }
  return out;
}
