/**
 * How well a design matches a picture seen through the picture's own camera,
 * and tuning a model's sizes (and the camera) until it matches best. Three
 * things are scored: the outline, the lines inside it (where one part meets
 * another, creases), and whether each part covers one colour of the picture.
 * All of it runs in the page.
 */
import type { Vec3 } from '../core/types';
import { drawModel, modelLines, scaleCamera, solveLinear, turnAxes, type DrawnMesh, type ModelView, type PhotoCamera } from './camera';
import type { Mask, Pixels } from './vision';

/** Colours as people see differences between them (CIE Lab). */
export function toLab(px: Pixels): Float32Array {
  const out = new Float32Array(px.width * px.height * 3);
  for (let i = 0; i < px.width * px.height; i++) { const c = labOf(px.data[4 * i], px.data[4 * i + 1], px.data[4 * i + 2]); out[3 * i] = c[0]; out[3 * i + 1] = c[1]; out[3 * i + 2] = c[2]; }
  return out;
}
const LIN = Float32Array.from({ length: 256 }, (_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
const cube = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
export function labOf(r: number, g: number, b: number): [number, number, number] {
  const R = LIN[Math.round(r)], G = LIN[Math.round(g)], B = LIN[Math.round(b)];
  const x = cube((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.9505), y = cube(0.2126 * R + 0.7152 * G + 0.0722 * B), z = cube((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** How far each pixel is from the nearest marked one, up to `most` (about true distance). */
export function distanceTo(mark: Uint8Array, w: number, h: number, most: number): Float32Array {
  const d = new Float32Array(w * h).fill(most);
  for (let i = 0; i < d.length; i++) if (mark[i]) d[i] = 0;
  const A = 1, B = Math.SQRT2;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    let v = d[i];
    if (v === 0) continue;
    if (x && d[i - 1] + A < v) v = d[i - 1] + A;
    if (y) {
      const j = i - w;
      if (d[j] + A < v) v = d[j] + A;
      if (x && d[j - 1] + B < v) v = d[j - 1] + B;
      if (x + 1 < w && d[j + 1] + B < v) v = d[j + 1] + B;
    }
    d[i] = v;
  }
  for (let y = h - 1, i = w * h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--, i--) {
    let v = d[i];
    if (v === 0) continue;
    if (x + 1 < w && d[i + 1] + A < v) v = d[i + 1] + A;
    if (y + 1 < h) {
      const j = i + w;
      if (d[j] + A < v) v = d[j] + A;
      if (x && d[j - 1] + B < v) v = d[j - 1] + B;
      if (x + 1 < w && d[j + 1] + B < v) v = d[j + 1] + B;
    }
    d[i] = v;
  }
  return d;
}

/** The picture's own lines, with the way the colour changes across each (its gradient). */
export interface LineField { on: Uint8Array; gx: Float32Array; gy: Float32Array }

/** The picture's own lines: thin ridges of colour change, the strong ones. */
export const pictureLines = (lab: Float32Array, w: number, h: number, within?: Uint8Array | null): Uint8Array => lineField(lab, w, h, within).on;

/** The same with directions. `most`: a change of colour this strong is always a line, however strong the others are. */
export function lineField(lab: Float32Array, w: number, h: number, within?: Uint8Array | null, most = Infinity): LineField {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h), mag = new Float32Array(w * h);
  const at = (x: number, y: number, c: number) => lab[3 * (y * w + x) + c];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let best = 0;
    const i = y * w + x;
    for (let c = 0; c < 3; c++) {
      const dx = (at(x + 1, y - 1, c) + 2 * at(x + 1, y, c) + at(x + 1, y + 1, c) - at(x - 1, y - 1, c) - 2 * at(x - 1, y, c) - at(x - 1, y + 1, c)) / 8;
      const dy = (at(x - 1, y + 1, c) + 2 * at(x, y + 1, c) + at(x + 1, y + 1, c) - at(x - 1, y - 1, c) - 2 * at(x, y - 1, c) - at(x + 1, y - 1, c)) / 8;
      const m = dx * dx + dy * dy;
      if (m > best) { best = m; gx[i] = dx; gy[i] = dy; }
    }
    mag[i] = Math.sqrt(best);
  }
  const out = new Uint8Array(w * h);
  const vals: number[] = [];
  for (let i = 0; i < mag.length; i++) if (mag[i] > 0.6 && (!within || within[i])) vals.push(mag[i]);
  vals.sort((a, b) => a - b);
  const least = Math.min(most, Math.max(1.6, vals.length ? 0.6 * vals[Math.floor(0.8 * (vals.length - 1))] : 2));
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (mag[i] < least) continue;
    const ax = Math.abs(gx[i]), ay = Math.abs(gy[i]);
    const step = ax > 2.4 * ay ? 1 : ay > 2.4 * ax ? w : gx[i] * gy[i] > 0 ? w + 1 : w - 1;
    if (mag[i] >= mag[i - step] && mag[i] > mag[i + step]) out[i] = 1;
  }
  return { on: out, gx, gy };
}

/** The pixels of a shape that border something else. */
function edgeOf(inside: (i: number) => boolean, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (inside(i) && (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !inside(i - 1) || !inside(i + 1) || !inside(i - w) || !inside(i + w))) out[i] = 1;
  }
  return out;
}

/** A picture ready to be scored against, small enough to be quick. */
export interface Target {
  w: number;
  h: number;
  /** The camera at the picture's own size. */
  camera: PhotoCamera;
  /** The subject, or null when it could not be told from the background. */
  mask: Uint8Array | null;
  area: number;
  /** Distance to the subject's edge, 0 to 1 at `far` pixels. */
  rim: Float32Array | null;
  /** The pixels along the subject's edge. */
  edge: Int32Array;
  lines: Float32Array;
  lab: Float32Array;
  far: number;
  /** All the colour differences inside the subject. */
  spread: number;
  /** How much it counts beside the other pictures. */
  weight: number;
}

export function makeTarget(px: Pixels, mask: Mask | null, camera: PhotoCamera, weight = 1): Target {
  const w = px.width, h = px.height;
  const lab = toLab(px);
  const m = mask ? Uint8Array.from(mask.data, (v) => (v ? 1 : 0)) : null;
  const far = Math.max(6, 0.08 * Math.max(w, h));
  let rim: Float32Array | null = null, area = 0, along = new Int32Array(0);
  if (m) {
    const edge = edgeOf((i) => m[i] > 0, w, h);
    for (let i = 0; i < m.length; i++) area += m[i];
    // where the picture itself cuts the subject off is no edge of it
    along = Int32Array.from([...edge.keys()].filter((i) => edge[i] && i % w > 0 && i % w < w - 1 && i >= w && i < w * (h - 1)));
    rim = distanceTo(edge, w, h, far);
    for (let i = 0; i < rim.length; i++) rim[i] /= far;
  }
  const lines = distanceTo(pictureLines(lab, w, h, m), w, h, far);
  const mean = [0, 0, 0];
  let n = 0, spread = 0;
  for (let i = 0; i < w * h; i++) if (!m || m[i]) { n++; for (let c = 0; c < 3; c++) mean[c] += lab[3 * i + c]; }
  for (let c = 0; c < 3; c++) mean[c] /= Math.max(1, n);
  for (let i = 0; i < w * h; i++) if (!m || m[i]) for (let c = 0; c < 3; c++) spread += (c ? 1.6 : 0.6) * (lab[3 * i + c] - mean[c]) ** 2;
  return { w, h, camera, mask: m, area: area || n, rim, edge: along, lines, lab, far, spread: Math.max(spread, 40 * n), weight };
}

export interface Score { total: number; overlap: number; outline: number; lines: number; colours: number }

/** How far the design drawn as `v` is from the picture: 0 is a perfect match. */
export function scoreView(v: ModelView, t: Target): Score {
  const { w, h, mask, rim, lab } = t;
  const n = w * h;
  let both = 0, either = 0, miss = 0, seen = 0;
  for (let i = 0; i < n; i++) {
    const a = v.id[i] >= 0;
    if (a) seen++;
    if (!mask) continue;
    if (a && mask[i]) both++;
    if (a || mask[i]) either++;
    if (a !== !!mask[i]) miss += 0.35 + 0.65 * rim![i];
  }
  const overlap = mask && either ? both / either : 0;
  if (!seen) return { total: 4, overlap: 0, outline: 2, lines: 1, colours: 1 };
  let outline = mask ? miss / t.area : 0;
  if (mask && t.edge.length) {
    // edge to edge too, so that thin things (legs, handles, struts) count by their length and not their area
    const edge = edgeOf((i) => v.id[i] >= 0, w, h), d = distanceTo(edge, w, h, t.far);
    let a = 0, b = 0, k = 0;
    for (const i of t.edge) a += d[i];
    for (let i = 0; i < n; i++) if (edge[i]) { k++; b += rim![i]; }
    outline = 0.6 * outline + 0.35 * (a / (t.far * t.edge.length) + b / Math.max(1, k));
  }
  // lines inside the outline: how far each is from one in the picture
  const ml = modelLines(v);
  let far = 0, count = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!ml[i]) continue;
    const inner = v.id[i] >= 0 && v.id[i + 1] >= 0 && v.id[i + w] >= 0;
    if (!inner && mask) continue;
    count++;
    far += Math.min(1, t.lines[i] / (0.6 * t.far));
  }
  const lines = count > 6 ? far / count : 0;
  // each part, one way round, should show one colour
  const sums = new Map<number, Float64Array>();
  let used = 0;
  for (let i = 0; i < n; i++) {
    if (v.id[i] < 0 || (mask && !mask[i])) continue;
    const nx = v.normal[3 * i], ny = v.normal[3 * i + 1], nz = v.normal[3 * i + 2];
    const face = Math.round(1.5 * nx) + 2 + 5 * (Math.round(1.5 * ny) + 2) + (nz > 0.85 ? 30 : 0);
    const key = v.id[i] * 64 + face;
    let s = sums.get(key);
    if (!s) { s = new Float64Array(5); sums.set(key, s); }
    const L = lab[3 * i], a = lab[3 * i + 1], b = lab[3 * i + 2];
    s[0]++; s[1] += L; s[2] += a; s[3] += b; s[4] += 0.6 * L * L + 1.6 * (a * a + b * b);
    used++;
  }
  let within = 0;
  for (const s of sums.values()) within += s[4] - (0.6 * s[1] * s[1] + 1.6 * (s[2] * s[2] + s[3] * s[3])) / s[0];
  const colours = used ? Math.min(1.2, (within / used) / (t.spread / t.area)) : 1;
  return { total: 1.6 * outline + 0.22 * lines + 0.3 * colours, overlap, outline, lines, colours };
}

/** Drawn at the target's size and scored. */
export function scoreMeshes(meshes: DrawnMesh[], t: Target, camera = t.camera): Score {
  return scoreView(drawModel(meshes, camera, t.w, t.h), t);
}

// ---------------------------------------------------------------- searching

export const pause = () => new Promise<void>((done) => setTimeout(done, 0));

export interface SearchLimits { evals: number; ms: number; signal?: AbortSignal }

/**
 * Finds numbers that make `f` smallest, from a start and a first step for each:
 * one at a time with steps that grow while they help and shrink when they do
 * not, then along the way everything moved together (so sizes that go
 * together are followed). The page stays responsive while it runs.
 */
export async function search(f: (x: number[]) => number, x0: number[], step0: number[], limits: SearchLimits): Promise<{ x: number[]; value: number; evals: number }> {
  let x = [...x0], best = f(x), evals = 1, rest = Date.now();
  const start = Date.now(), step = [...step0], least = step0.map((s) => Math.abs(s) / 40);
  const over = () => evals >= limits.evals || Date.now() - start > limits.ms || limits.signal?.aborted;
  const attempt = async (y: number[]) => {
    if (Date.now() - rest > 40) { await pause(); rest = Date.now(); }
    evals++;
    const v = f(y);
    if (v < best - 1e-7) { best = v; x = y; return true; }
    return false;
  };
  for (let round = 0; round < 60 && !over(); round++) {
    const from = x, was = best;
    for (let i = 0; i < x.length && !over(); i++) {
      if (Math.abs(step[i]) < least[i]) continue;
      const go = async (s: number) => { const y = [...x]; y[i] += s; return attempt(y); };
      if (await go(step[i])) { step[i] *= 1.5; continue; }
      if (await go(-step[i])) { step[i] *= -1.2; continue; }
      step[i] *= 0.45;
    }
    // the same way again, further
    if (best < was && !over()) {
      let k = 1;
      while (!over()) { const y = x.map((v, i) => v + k * (v - from[i])); if (!(await attempt(y))) break; k *= 1.3; }
    }
    if (step.every((s, i) => Math.abs(s) < least[i])) break;
  }
  return { x, value: best, evals };
}

// ---------------------------------------------------------------- all together

/** The groups a design's pixels fall in: each body, one way round. */
function groupOf(v: ModelView, i: number): number {
  const nx = v.normal[3 * i], ny = v.normal[3 * i + 1], nz = v.normal[3 * i + 2];
  return v.id[i] * 64 + Math.round(1.5 * nx) + 2 + 5 * (Math.round(1.5 * ny) + 2) + (nz > 0.85 ? 30 : 0);
}

/** The colour each group shows in the picture, and each body for groups that show nothing. */
function groupColours(v: ModelView, t: Target): Map<number, Float64Array> {
  const out = new Map<number, Float64Array>();
  const add = (key: number, i: number) => {
    let s = out.get(key);
    if (!s) out.set(key, (s = new Float64Array(4)));
    s[0]++; s[1] += t.lab[3 * i]; s[2] += t.lab[3 * i + 1]; s[3] += t.lab[3 * i + 2];
  };
  for (let i = 0; i < v.id.length; i++) if (v.id[i] >= 0 && (!t.mask || t.mask[i])) { add(groupOf(v, i), i); add(-1 - v.id[i], i); }
  for (const s of out.values()) for (let c = 1; c < 4; c++) s[c] /= s[0];
  return out;
}

/** Four pictures (inside or not, and the colour), averaged over cells and softened: what is compared when sizes move together. */
function soften(value: (i: number, out: Float64Array) => void, w: number, h: number, cell: number): Float32Array {
  const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
  let a = new Float32Array(gw * gh * 4), b = new Float32Array(gw * gh * 4);
  const px = new Float64Array(4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    value(y * w + x, px);
    const g = 4 * (Math.floor(y / cell) * gw + Math.floor(x / cell));
    for (let c = 0; c < 4; c++) a[g + c] += px[c];
  }
  const each = 1 / (cell * cell);
  for (let i = 0; i < a.length; i++) a[i] *= each;
  for (let pass = 0; pass < 2; pass++) {
    const step = pass ? 4 * gw : 4;
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let c = 0; c < 4; c++) {
      const i = 4 * (y * gw + x) + c, first = pass ? y === 0 : x === 0, last = pass ? y === gh - 1 : x === gw - 1;
      b[i] = 0.5 * a[i] + 0.25 * (first ? a[i] : a[i - step]) + 0.25 * (last ? a[i] : a[i + step]);
    }
    [a, b] = [b, a];
  }
  return a;
}

export interface Together {
  targets: Target[];
  /** The design with these numbers, seen from each target's camera; null when it does not build. */
  draw: (x: number[]) => ModelView[] | null;
  lo?: number[];
  hi?: number[];
  /** What moving each number by one from the start costs (squared), for what the pictures leave open. */
  pull?: number[];
  /** Where those pulls lead to, when not to the start. */
  rest?: number[];
  /** Tries each number both ways: surer, for designs that are quick to draw. */
  both?: boolean;
}

/**
 * Moves many numbers at once so the design covers the picture: from how each
 * one changes the (softened) outline and colours, it works out the step that
 * brings all of them together, first coarsely, then finely. This follows sizes
 * and camera movements that only help together, which one at a time cannot.
 */
export async function together(job: Together, x0: number[], step0: number[], scales: number[], limits: SearchLimits): Promise<{ x: number[]; evals: number }> {
  const { targets, draw } = job, n = x0.length, start = Date.now();
  let x = [...x0], evals = 0, rest = Date.now();
  const home = job.rest ?? x0;
  const over = () => evals >= limits.evals || Date.now() - start > limits.ms || limits.signal?.aborted;
  const hold = (y: number[]) => y.map((v, i) => Math.max(job.lo?.[i] ?? -Infinity, Math.min(job.hi?.[i] ?? Infinity, v)));
  const look = async (y: number[]) => { if (Date.now() - rest > 40) { await pause(); rest = Date.now(); } evals++; return draw(y); };
  for (let level = 0; level < scales.length && !over(); level++) {
    const cells = targets.map((t) => Math.max(2, Math.round(scales[level] * Math.max(t.w, t.h))));
    const ws = targets.map((t) => {
      const per = t.spread / t.area;
      return [t.mask ? Math.sqrt(1.6 / t.area) : 0, Math.sqrt((0.3 * 0.6) / per / t.area), Math.sqrt((0.3 * 1.6) / per / t.area)].map((q) => q * Math.sqrt(t.weight));
    });
    const means = targets.map((t) => {
      const m = [0, 0, 0];
      let k = 0;
      for (let i = 0; i < t.w * t.h; i++) if (!t.mask || t.mask[i]) { k++; for (let c = 0; c < 3; c++) m[c] += t.lab[3 * i + c]; }
      return m.map((q) => q / Math.max(1, k));
    });
    const want = targets.map((t, j) => soften((i, o) => {
      const inside = !t.mask || !!t.mask[i];
      o[0] = inside ? 1 : 0;
      for (let c = 0; c < 3; c++) o[c + 1] = inside ? t.lab[3 * i + c] - means[j][c] : 0;
    }, t.w, t.h, cells[j]));
    const off = (views: ModelView[], colours: Array<Map<number, Float64Array>>): Float32Array[] => views.map((v, j) => {
      const t = targets[j], C = colours[j], m = means[j];
      const got = soften((i, o) => {
        if (v.id[i] < 0) { o[0] = o[1] = o[2] = o[3] = 0; return; }
        const q = C.get(groupOf(v, i)) ?? C.get(-1 - v.id[i]);
        o[0] = 1;
        for (let c = 0; c < 3; c++) o[c + 1] = q ? q[c + 1] - m[c] : 0;
      }, t.w, t.h, cells[j]);
      const k = cells[j];
      // how far the design's edge is from each point of the picture's edge, in or out
      const e = t.edge.length ? edgeOf((i) => v.id[i] >= 0, t.w, t.h) : null;
      const rimw = e ? Math.sqrt((1.2 * t.weight) / t.edge.length) : 0;
      const line = new Float32Array(t.edge.length);
      if (e) { const d = distanceTo(e, t.w, t.h, t.far); for (let q = 0; q < line.length; q++) { const i = t.edge[q]; line[q] = ((v.id[i] >= 0 ? -d[i] : d[i]) / t.far) * rimw; } }
      for (let i = 0; i < got.length; i++) got[i] = (got[i] - want[j][i]) * ws[j][i % 4 === 0 ? 0 : i % 4 === 1 ? 1 : 2] * k;
      const all = new Float32Array(got.length + line.length);
      all.set(got); all.set(line, got.length);
      return all;
    });
    // a very wrong cell counts, but not without limit
    const size = (res: Float32Array[]) => { let s = 0; for (const a of res) for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return s; };
    const pulled = (y: number[]) => y.reduce((s, v, i) => s + (job.pull?.[i] ?? 0) * (v - home[i]) ** 2, 0);
    const h = step0.map((s) => (0.8 * s) / 1.4 ** level);
    let damp = 0.05;
    for (let it = 0; it < 9 && !over(); it++) {
      const v0 = await look(x);
      if (!v0) break;
      const colours = v0.map((v, j) => groupColours(v, targets[j]));
      const r0 = off(v0, colours), was = size(r0) + pulled(x);
      const J: Array<Float32Array[] | null> = [];
      for (let i = 0; i < n; i++) {
        if (over()) return { x, evals };
        const y = [...x];
        const up = y[i] + h[i] <= (job.hi?.[i] ?? Infinity) ? 1 : -1;
        y[i] += up * h[i];
        const v = await look(y);
        if (!v) { J.push(null); continue; }
        const rj = off(v, colours);
        const z = [...x];
        z[i] -= up * h[i];
        const back = job.both && z[i] >= (job.lo?.[i] ?? -Infinity) && z[i] <= (job.hi?.[i] ?? Infinity) ? await look(z) : null;
        const rb = back ? off(back, colours) : null;
        rj.forEach((a, j) => { const b = rb?.[j]; for (let q = 0; q < a.length; q++) a[q] = up * (b ? 0.5 * (a[q] - b[q]) : a[q] - r0[j][q]); });
        J.push(rj);
      }
      const A = J.map((a) => J.map((b) => { let s = 0; if (a && b) for (let j = 0; j < a.length; j++) for (let q = 0; q < a[j].length; q++) s += a[j][q] * b[j][q]; return s; }));
      const g = J.map((a) => { let s = 0; if (a) for (let j = 0; j < a.length; j++) for (let q = 0; q < a[j].length; q++) s += a[j][q] * r0[j][q]; return -s; });
      job.pull?.forEach((p, i) => { A[i][i] += p * h[i] * h[i]; g[i] -= p * (x[i] - home[i]) * h[i]; });
      const most = Math.max(...A.map((row, i) => row[i]), 1e-12);
      let moved = false;
      for (let tries = 0; tries < 5 && !over(); tries++) {
        const M = A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + damp) + 2e-5 * most : v)));
        const d = solveLinear(M, g);
        if (!d) { damp *= 6; continue; }
        // no number moves more than a few of its steps at once
        const big = Math.max(1, ...d.map((v) => Math.abs(v) / (6 * 2 ** level)));
        const y = hold(x.map((v, i) => v + (d[i] / big) * h[i]));
        const v = await look(y);
        // judged with the colours as the new place shows them
        const s = v ? size(off(v, v.map((q, j) => groupColours(q, targets[j])))) + pulled(y) : Infinity;
        if (s < was * 0.9995) { moved = s < was * 0.996; x = y; damp = Math.max(1e-3, damp / 4); break; }
        damp *= 6;
      }
      if (!moved) break;
    }
  }
  return { x, evals };
}

/** A camera moved by seven small numbers: turned about its three axes (degrees), shifted (of the picture's width), size and nearness. */
export function nudgeCamera(c: PhotoCamera, d: ArrayLike<number>): PhotoCamera {
  const R = Math.PI / 180;
  // turning about the up axis turns the object round; about right tips it; about toward rolls the picture
  const w: Vec3 = [0, 1, 2].map((i) => R * (d[0] * c.up[i] + d[1] * c.right[i] + (d[2] ?? 0) * c.toward[i])) as Vec3;
  const ax = turnAxes({ right: c.right, up: c.up, toward: c.toward }, w);
  const W = Math.max(c.width, c.height);
  return { ...c, ...ax, u: c.u + (d[3] ?? 0) * W, v: c.v + (d[4] ?? 0) * W, s: c.s * Math.exp(d[5] ?? 0), k: Math.max(0, c.k * Math.exp(d[6] ?? 0)) };
}
/** First steps for those numbers. */
export const CAMERA_STEPS = [3, 3, 1, 0.01, 0.01, 0.02, 0.25];

/** Shifts and scales a camera so the meshes fill the same box of the picture as the subject does. */
export function centreCamera(meshes: DrawnMesh[], t: Target, camera: PhotoCamera): PhotoCamera {
  if (!t.mask) return camera;
  const box = (hit: (i: number) => boolean) => {
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) if (hit(y * t.w + x)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
  };
  const want = box((i) => !!t.mask![i]);
  let c = camera;
  for (let it = 0; it < 4; it++) {
    // drawn on a bigger page, so nothing is cut off at the picture's edge
    const big = scaleCamera(c, t.w, t.h), pad = Math.round(Math.max(t.w, t.h));
    const v = drawModel(meshes, { ...big, u: big.u + pad, v: big.v + pad, cx: big.cx + pad, cy: big.cy + pad, width: t.w + 2 * pad, height: t.h + 2 * pad });
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let y = 0; y < v.height; y++) for (let x = 0; x < v.width; x++) if (v.id[y * v.width + x] >= 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    if (x1 < 0) { c = { ...c, u: c.cx, v: c.cy }; continue; }
    const k = Math.sqrt((want.w * want.h) / Math.max(1, (x1 - x0) * (y1 - y0)));
    const f = camera.width / t.w;
    const gx = (x0 + x1) / 2 - pad, gy = (y0 + y1) / 2 - pad;
    // about the point the scene's centre shows at, scaled then moved
    const ux = c.u / f, uy = c.v / f;
    c = { ...c, s: c.s * k, u: (want.x + (ux - gx) * k) * f, v: (want.y + (uy - gy) * k) * f };
  }
  return c;
}

/** Pictures are mostly taken level: what a degree of roll must be worth. */
const ROLL = 0.003;
/** And with an ordinary lens: what a change of how near it was must be worth. */
const LENS = 0.15;
/** What a degree (squared) away from the angle the picture was judged to be taken at must be worth: rough first shapes would pull the camera off. */
const JUDGED = 0.0002;
const apartDeg = (a: Vec3, b: Vec3) => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;

/** The camera tuned to put the design over the subject. */
export async function fitCamera(meshes: DrawnMesh[], t: Target, camera: PhotoCamera, limits: SearchLimits, wide = false, judged?: Vec3): Promise<{ camera: PhotoCamera; score: Score }> {
  const away = (c: PhotoCamera) => (judged ? JUDGED * apartDeg(c.toward, judged) ** 2 : 0);
  const n = CAMERA_STEPS.length, zero = CAMERA_STEPS.map(() => 0);
  const lo = [-60, -50, -20, -0.5, -0.5, -0.8, -1.2], hi = lo.map((v) => -v);
  const pull = zero.map((_, i) => (i === 2 ? ROLL : i === 6 ? LENS : judged && i < 2 ? JUDGED : 0));
  // a guess may be well off, so it starts from a few turns round it too
  const starts = wide ? [[0, 0], [25, 0], [-25, 0], [0, 14], [0, -14]].map(([a, b]) => { const c = centreCamera(meshes, t, nudgeCamera(camera, [a, b])); return { c, rest: [-a, -b], v: scoreMeshes(meshes, t, c).total + away(c) }; }).sort((a, b) => a.v - b.v).slice(0, 3) : [{ c: camera, rest: [0, 0], v: 0 }];
  let best = { cam: camera, at: zero, v: scoreMeshes(meshes, t, camera).total + away(camera) };
  for (const st of starts) {
    const job: Together = { targets: [t], draw: (d) => [drawModel(meshes, nudgeCamera(st.c, d), t.w, t.h)], lo, hi, pull, rest: zero.map((_, i) => st.rest[i] ?? 0), both: true };
    const got = await together(job, zero, CAMERA_STEPS.map((s) => 1.5 * s), [0.05, 0.022, 0.012, 0.008], { ...limits, evals: limits.evals / starts.length, ms: (0.7 * limits.ms) / starts.length });
    const cam = nudgeCamera(st.c, got.x), v = scoreMeshes(meshes, t, cam).total + ROLL * got.x[2] ** 2 + LENS * got.x[6] ** 2 + away(cam);
    if (v < best.v) best = { cam, at: got.x, v };
  }
  const base = best;
  const got = await search((d) => { const c = nudgeCamera(base.cam, d); return scoreMeshes(meshes, t, c).total + away(c) + ROLL * (base.at[2] + d[2]) ** 2 + LENS * (base.at[6] + d[6]) ** 2; }, new Array(n).fill(0), CAMERA_STEPS.map((s) => 0.3 * s), { ...limits, evals: limits.evals / 2, ms: 0.3 * limits.ms });
  const cam = nudgeCamera(base.cam, got.x);
  return { camera: cam, score: scoreMeshes(meshes, t, cam) };
}
