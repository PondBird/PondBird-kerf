/**
 * Reading shapes out of pictures, for the assistant: finds the subject against
 * its background, traces its outline (and the openings through it), measures the
 * side profile of a round object, draws the design's silhouette from a view, and
 * compares the two silhouettes band by band. Plain arrays in and out, so it runs
 * in the page and in tests alike; nothing here costs a request to Claude.
 */
import type { Vec2, Vec3 } from '../core/types';

export interface Pixels {
  /** RGBA, row by row from the top. */
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

/** 1 where the subject is, 0 elsewhere, row by row from the top. */
export interface Mask {
  data: Uint8Array;
  width: number;
  height: number;
}

export type Background = 'auto' | 'light' | 'dark';

export interface Box { x0: number; y0: number; x1: number; y1: number }

/** The part of a picture inside a region given as fractions [left, top, right, bottom]. */
export function cropPixels(px: Pixels, region?: number[]): { px: Pixels; x: number; y: number } {
  if (!region) return { px, x: 0, y: 0 };
  const [l, t, r, b] = region.map((v) => Math.min(1, Math.max(0, v)));
  if (!(r > l && b > t)) throw new Error('region must be [left, top, right, bottom] with right > left and bottom > top, as fractions from 0 to 1');
  const x = Math.floor(l * px.width), y = Math.floor(t * px.height);
  const w = Math.max(4, Math.ceil(r * px.width) - x), h = Math.max(4, Math.ceil(b * px.height) - y);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const from = ((y + row) * px.width + x) * 4;
    data.set(px.data.subarray(from, from + w * 4), row * w * 4);
  }
  return { px: { data, width: w, height: h }, x, y };
}

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1] ?? 0; };

/** How far each pixel is from the background colour (the colour round the picture's edge). */
/** Otsu's threshold over the distances, and how cleanly it splits them (0 to 1). */
function otsu(dist: Float32Array, max: number): { t: number; separation: number } {
  const bins = 256;
  const hist = new Float64Array(bins);
  for (const d of dist) hist[Math.min(bins - 1, Math.floor((d / max) * bins))]++;
  const n = dist.length;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i];
  let mean = sum / n, total = 0;
  for (let i = 0; i < bins; i++) total += hist[i] * (i - mean) ** 2;
  let wB = 0, sumB = 0, best = 0, bestT = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2 / n;
    if (between > best) { best = between; bestT = i; }
  }
  return { t: ((bestT + 1) / bins) * max, separation: total ? best / total : 0 };
}

/** Grows (max) or shrinks (min) the subject by r pixels, with a square brush. */
export function morph(m: Uint8Array, w: number, h: number, r: number, grow: boolean): Uint8Array {
  const pass = (src: Uint8Array, horizontal: boolean) => {
    const out = new Uint8Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = grow ? 0 : 1;
        for (let k = -r; k <= r; k++) {
          const xx = horizontal ? x + k : x, yy = horizontal ? y : y + k;
          // outside the picture counts as background
          const s = xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : src[yy * w + xx];
          if (grow ? s : !s) { v = grow ? 1 : 0; break; }
        }
        out[y * w + x] = v;
      }
    }
    return out;
  };
  return pass(pass(m, true), false);
}

/**
 * Removes spikes and fills slits narrower than three pixels and no longer than
 * `maxLen`: what an opening (or closing) by a 3 × 3 square changes, in pieces
 * that short. Longer thin pieces (a strut, a rail, a gap between parts) stay.
 */
export function despike(m: Uint8Array, w: number, h: number, maxLen: number): Uint8Array {
  const out = m.slice();
  // `changed` is what the opening or closing changed; `rest` what it kept on that side.
  // A short piece hanging off one place goes; one joining two places (a strut) stays
  const pass = (changed: Uint8Array, rest: Uint8Array, value: number) => {
    const comp = regions(changed, w, h, 1);
    const sides = regions(rest, w, h, 1);
    const box = comp.sizes.map(() => [Infinity, Infinity, -Infinity, -Infinity]);
    const meets = comp.sizes.map(() => new Set<number>());
    for (let i = 0; i < changed.length; i++) {
      const l = comp.label[i];
      if (l < 0) continue;
      const x = i % w, y = (i / w) | 0, b = box[l];
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j >= 0 && j < changed.length && sides.label[j] >= 0) meets[l].add(sides.label[j]);
      }
    }
    const goes = box.map((b, l) => Math.max(b[2] - b[0], b[3] - b[1]) + 1 <= maxLen && !comp.touches[l] && meets[l].size <= 1);
    for (let i = 0; i < changed.length; i++) { const l = comp.label[i]; if (l >= 0 && goes[l]) out[i] = value; }
  };
  const opened = morph(morph(m, w, h, 1, false), w, h, 1, true);
  const spikes = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) spikes[i] = m[i] && !opened[i] ? 1 : 0;
  pass(spikes, opened, 0);
  const closed = morph(morph(out, w, h, 1, true), w, h, 1, false);
  const slits = new Uint8Array(m.length), outside = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) { slits[i] = closed[i] && !out[i] ? 1 : 0; outside[i] = closed[i] ? 0 : 1; }
  pass(slits, outside, 1);
  return out;
}

/** Labels 4-connected regions where `m` equals `value`; returns their labels and sizes. */
export function regions(m: Uint8Array, w: number, h: number, value: number) {
  const label = new Int32Array(m.length).fill(-1);
  const sizes: number[] = [];
  const touches: boolean[] = [];
  const stack = new Int32Array(m.length);
  for (let s = 0; s < m.length; s++) {
    if (m[s] !== value || label[s] >= 0) continue;
    const id = sizes.length;
    let top = 0, size = 0, edge = false;
    stack[top++] = s;
    label[s] = id;
    while (top) {
      const i = stack[--top];
      size++;
      const x = i % w, y = (i / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      const next = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of next) if (j >= 0 && m[j] === value && label[j] < 0) { label[j] = id; stack[top++] = j; }
    }
    sizes.push(size);
    touches.push(edge);
  }
  return { label, sizes, touches };
}

export interface Subject {
  mask: Mask;
  /** The subject's extent in pixels (x1, y1 exclusive). */
  box: Box;
  /** The openings through it, each as a mask of its own. */
  holes: Mask[];
  /** Separate pieces near the main one (a part attached by something too thin to see, a loose part), largest first. */
  pieces: Mask[];
  /** How cleanly the subject stands out from the background, 0 to 1. */
  separation: number;
  touchesEdge: boolean;
  /** Fraction of the picture it covers. */
  coverage: number;
  /** Fraction of the subject's edge that is faint (close to the background colour), 0 to 1. */
  faintEdge: number;
}

/** The background's colours: a few groups of the colours round the picture's edge. */
function borderPalette(px: Pixels): number[][] {
  const { data, width: w, height: h } = px;
  const pts: number[][] = [];
  const take = (x: number, y: number) => { const i = (y * w + x) * 4; pts.push([data[i], data[i + 1], data[i + 2]]); };
  for (let d = 0; d < Math.min(3, w >> 2, h >> 2); d++) {
    for (let x = d; x < w - d; x++) { take(x, d); take(x, h - 1 - d); }
    for (let y = d + 1; y < h - 1 - d; y++) { take(d, y); take(w - 1 - d, y); }
  }
  const lum = (c: number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const sorted = [...pts].sort((p, q) => lum(p) - lum(q));
  let centres = [0.1, 0.5, 0.9].map((f) => sorted[Math.floor(f * (sorted.length - 1))].slice());
  let counts: number[] = [];
  for (let it = 0; it < 8; it++) {
    const sum = centres.map(() => [0, 0, 0]);
    counts = centres.map(() => 0);
    for (const p of pts) {
      let k = 0, best = Infinity;
      centres.forEach((c, j) => { const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2; if (d < best) { best = d; k = j; } });
      sum[k][0] += p[0]; sum[k][1] += p[1]; sum[k][2] += p[2]; counts[k]++;
    }
    centres = centres.map((c, j) => (counts[j] ? sum[j].map((v) => v / counts[j]) : c));
  }
  // a colour seen on only a little of the edge is the subject reaching it, not background
  const kept = centres.filter((_, j) => counts[j] >= 0.08 * pts.length);
  return kept.length ? kept : centres;
}

/**
 * A checkerboard background, as a picture saved with "transparency" shows it:
 * squares of two close colours. Found from the picture's edge; null when the edge
 * is not one. `expected` gives the background colour a pixel would have (either
 * square's colour within a pixel of a square's side).
 */
export interface Checker {
  colours: [number[], number[]];
  cell: [number, number];
  expected(x: number, y: number): number[][];
}

export function detectChecker(px: Pixels): Checker | null {
  const { data, width: w, height: h } = px;
  if (w < 40 || h < 40) return null;
  const rgb = (x: number, y: number) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  const lines = {
    top: Array.from({ length: w }, (_, x) => rgb(x, 1)),
    bottom: Array.from({ length: w }, (_, x) => rgb(x, h - 2)),
    left: Array.from({ length: h }, (_, y) => rgb(1, y)),
    right: Array.from({ length: h }, (_, y) => rgb(w - 2, y)),
  };
  // two colours, close together, each a good part of the edge
  const all = [...lines.top, ...lines.bottom, ...lines.left, ...lines.right];
  const lum = (c: number[]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  const sorted = [...all].sort((a, b) => lum(a) - lum(b));
  let A = sorted[Math.floor(0.2 * sorted.length)].slice(), B = sorted[Math.floor(0.8 * sorted.length)].slice();
  const d = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  for (let it = 0; it < 8; it++) {
    const sa = [0, 0, 0, 0], sb = [0, 0, 0, 0];
    for (const c of all) { const s = d(c, A) <= d(c, B) ? sa : sb; s[0] += c[0]; s[1] += c[1]; s[2] += c[2]; s[3]++; }
    if (!sa[3] || !sb[3]) return null;
    A = sa.slice(0, 3).map((v) => v / sa[3]); B = sb.slice(0, 3).map((v) => v / sb[3]);
  }
  const gap = d(A, B);
  if (gap < 6 || gap > 140) return null;
  let na = 0, spread = 0;
  for (const c of all) { const da = d(c, A), db = d(c, B); if (da <= db) na++; spread += Math.min(da, db); }
  if (na < 0.3 * all.length || na > 0.7 * all.length || spread / all.length > gap / 4) return null;
  // the squares' size and where they start, along a line: from where it changes colour
  const along = (line: number[][]) => {
    const lab = line.map((c) => (d(c, A) <= d(c, B) ? 0 : 1));
    const t: number[] = [];
    for (let k = 1; k < lab.length; k++) if (lab[k] !== lab[k - 1]) t.push(k);
    if (t.length < 5) return null;
    const gaps = t.slice(1).map((v, k) => v - t[k]);
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const mid = sortedGaps[sortedGaps.length >> 1];
    if (mid < 3 || mid > 80) return null;
    const evenGaps = gaps.filter((g) => Math.abs(g - mid) <= Math.max(1.5, 0.25 * mid));
    if (evenGaps.length < 0.7 * gaps.length) return null;
    // the squares need not be a whole number of pixels (a scaled picture): their mean size
    const c0 = evenGaps.reduce((a, b) => a + b, 0) / evenGaps.length;
    // each change numbered square by square from the one before; changes a fraction of a square apart are noise
    let pts: Array<[number, number]> = [[0, t[0]]];
    for (let i = 1; i < t.length; i++) {
      const steps = Math.round((t[i] - pts[pts.length - 1][1]) / c0);
      if (steps >= 1) pts.push([pts[pts.length - 1][0] + steps, t[i]]);
    }
    // a straight line through the changes, t = o + c·k, fitted again without those far off it
    const fitLine = (q: Array<[number, number]>) => {
      const n = q.length, sk = q.reduce((a, p) => a + p[0], 0), st = q.reduce((a, p) => a + p[1], 0);
      const skk = q.reduce((a, p) => a + p[0] * p[0], 0), skt = q.reduce((a, p) => a + p[0] * p[1], 0);
      const den = n * skk - sk * sk;
      if (!den) return null;
      const c = (n * skt - sk * st) / den;
      return { c, o: (st - c * sk) / n };
    };
    let f = fitLine(pts);
    if (!f) return null;
    const close = pts.filter(([k, v]) => Math.abs(v - (f!.o + f!.c * k)) <= 1.5);
    if (close.length < 4 || close.length < 0.7 * pts.length) return null;
    f = fitLine(close);
    if (!f) return null;
    return { c: f.c, o: f.o, lab };
  };
  const hx = along(lines.top) ?? along(lines.bottom), vy = along(lines.left) ?? along(lines.right);
  if (!hx || !vy) return null;
  const [cx, ox] = [hx.c, hx.o], [cy, oy] = [vy.c, vy.o];
  if (Math.abs(cx / cy - 1) > 0.15) return null;
  const parity = (x: number, y: number) => (Math.floor((x + 0.5 - ox) / cx) + Math.floor((y + 0.5 - oy) / cy)) & 1;
  // which colour goes with which squares: the top row says
  let same = 0;
  hx.lab.forEach((l, x) => { if (l === parity(x, 1)) same++; });
  const first = same >= hx.lab.length / 2 ? [A, B] : [B, A];
  const near = (v: number, o: number, c: number) => { const f = (v + 0.5 - o) / c; return Math.abs(f - Math.round(f)) * c < 1.5; };
  const expected = (x: number, y: number) => (near(x, ox, cx) || near(y, oy, cy) ? [A, B] : [first[parity(x, y)]]);
  // it is one if the whole edge follows it
  let fit = 0, count = 0;
  for (const [name, line] of Object.entries(lines)) {
    line.forEach((c, k) => {
      const x = name === 'left' ? 1 : name === 'right' ? w - 2 : k, y = name === 'top' ? 1 : name === 'bottom' ? h - 2 : k;
      count++;
      if (Math.min(...expected(x, y).map((e) => d(c, e))) < Math.max(8, gap / 3)) fit++;
    });
  }
  if (fit < 0.8 * count) return null;
  return { colours: [A, B], cell: [cx, cy], expected };
}

/**
 * The main subject of a picture. The background is what joins up with the
 * picture's edge in small colour steps while staying near the edge's colours (a
 * "magic wand" from the edge), so a gradient or a frame round the picture is still
 * background, and a light part on a light background is still the subject when an
 * edge, however faint, runs round it. Openings through the subject (background it
 * encloses) are found too, unless holes is false. Throws when no subject stands out.
 */
/**
 * A background that changes across the picture (a gradient, a vignette, a lit
 * backdrop): its colour at every pixel, from a smooth surface fitted to the
 * colours round the picture's edge. null when the edge is one even colour (the
 * colours there are enough) or is not smooth (a busy scene).
 */
function smoothBackground(px: Pixels, palette: number[][]): Float32Array | null {
  let spread = 0;
  for (const a of palette) for (const b of palette) spread = Math.max(spread, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
  if (spread < 20) return null;
  const { data, width: w, height: h } = px;
  // the edge, two pixels deep
  const xs: number[] = [], ys: number[] = [];
  for (let d = 0; d < Math.min(2, w >> 2, h >> 2); d++) {
    for (let x = d; x < w - d; x++) { xs.push(x, x); ys.push(d, h - 1 - d); }
    for (let y = d + 1; y < h - 1 - d; y++) { xs.push(d, w - 1 - d); ys.push(y, y); }
  }
  const terms = (x: number, y: number) => { const u = ((x + 0.5) / w) * 2 - 1, v = ((y + 0.5) / h) * 2 - 1; return [1, u, v, u * u, u * v, v * v]; };
  const T = xs.map((x, k) => terms(x, ys[k]));
  const col = xs.map((x, k) => { const i = (ys[k] * w + x) * 4; return [data[i], data[i + 1], data[i + 2]]; });
  let keep = xs.map(() => true);
  let coef: number[][] = [];
  const fit = () => {
    coef = [0, 1, 2].map((c) => {
      const M = Array.from({ length: 6 }, () => new Array(7).fill(0));
      T.forEach((t, k) => {
        if (!keep[k]) return;
        for (let a = 0; a < 6; a++) { for (let b = 0; b < 6; b++) M[a][b] += t[a] * t[b]; M[a][6] += t[a] * col[k][c]; }
      });
      for (let a = 0; a < 6; a++) M[a][a] += 1e-6;
      // Gauss–Jordan
      for (let a = 0; a < 6; a++) {
        let piv = a;
        for (let r2 = a + 1; r2 < 6; r2++) if (Math.abs(M[r2][a]) > Math.abs(M[piv][a])) piv = r2;
        [M[a], M[piv]] = [M[piv], M[a]];
        const d = M[a][a] || 1e-9;
        for (let b = a; b < 7; b++) M[a][b] /= d;
        for (let r2 = 0; r2 < 6; r2++) if (r2 !== a) { const f = M[r2][a]; for (let b = a; b < 7; b++) M[r2][b] -= f * M[a][b]; }
      }
      return M.map((row) => row[6]);
    });
  };
  const resid = (k: number) => Math.hypot(...[0, 1, 2].map((c) => col[k][c] - T[k].reduce((s2, t, j) => s2 + t * coef[c][j], 0)));
  // where the subject reaches the edge it is no background: left out of the fit
  for (let round = 0; round < 3; round++) {
    fit();
    const rs = xs.map((_, k) => resid(k));
    const sorted = rs.filter((_, k) => keep[k]).sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1] ?? 0;
    keep = rs.map((v) => v <= 2.5 * med + 6);
  }
  const kept = keep.filter(Boolean).length;
  const rs = xs.map((_, k) => resid(k)).filter((_, k) => keep[k]).sort((a, b) => a - b);
  if (kept < 0.6 * xs.length || (rs[Math.floor(0.9 * (rs.length - 1))] ?? 99) > 14) return null;
  const at = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = terms(x, y), i = 3 * (y * w + x);
    for (let c = 0; c < 3; c++) at[i + c] = t.reduce((s2, tv, j) => s2 + tv * coef[c][j], 0);
  }
  return at;
}

/**
 * The background's colour map corrected by the background found: how far each
 * cell of it is from the fitted surface, carried smoothly over the cells the
 * subject covers.
 */
function refineBackground(px: Pixels, bg: Uint8Array, at: Float32Array) {
  const { data, width: w, height: h } = px;
  const cell = Math.max(8, Math.round(Math.max(w, h) / 32));
  const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
  const sum = new Float32Array(gw * gh * 3), cnt = new Float32Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!bg[i]) continue;
    const g = ((y / cell) | 0) * gw + ((x / cell) | 0);
    for (let c = 0; c < 3; c++) sum[3 * g + c] += data[4 * i + c] - at[3 * i + c];
    cnt[g]++;
  }
  const known = new Uint8Array(gw * gh), res = new Float32Array(gw * gh * 3);
  for (let g = 0; g < gw * gh; g++) if (cnt[g] >= 0.2 * cell * cell) { known[g] = 1; for (let c = 0; c < 3; c++) res[3 * g + c] = sum[3 * g + c] / cnt[g]; }
  if (!known.some(Boolean)) return;
  // the cells under the subject: the average of their neighbours, over and over
  for (let it = 0; it < 4 * Math.max(gw, gh); it++) {
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      const g = gy * gw + gx;
      if (known[g]) continue;
      const acc = [0, 0, 0];
      let k = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = gx + dx, yy = gy + dy;
        if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
        const q = yy * gw + xx;
        for (let c = 0; c < 3; c++) acc[c] += res[3 * q + c];
        k++;
      }
      for (let c = 0; c < 3; c++) res[3 * g + c] = acc[c] / k;
    }
  }
  // between cell centres, in proportion
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(gh - 1, (y + 0.5) / cell - 0.5)), y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(gw - 1, (x + 0.5) / cell - 0.5)), x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
      const i = 3 * (y * w + x);
      for (let c = 0; c < 3; c++) {
        const a = res[3 * (y0 * gw + x0) + c] * (1 - tx) + res[3 * (y0 * gw + x1) + c] * tx;
        const b = res[3 * (y1 * gw + x0) + c] * (1 - tx) + res[3 * (y1 * gw + x1) + c] * tx;
        at[i + c] += a * (1 - ty) + b * ty;
      }
    }
  }
}

/**
 * A picture on a drawn checkerboard ("transparent" in a preview or a stock
 * picture) with everything behind its subject painted one plain colour, far from
 * the subject's own; null for any other picture. Made at full size, because the
 * squares blur into the subject's edge once the picture is made smaller.
 */
export function withoutChecker(px: Pixels): Pixels | null {
  if (!detectChecker(px)) return null;
  let s: Subject;
  try { s = findSubject(px); } catch { return null; }
  const { width: w, height: h } = px, n = w * h, keep = new Uint8Array(s.mask.data);
  for (const p of s.pieces) for (let i = 0; i < n; i++) if (p.data[i]) keep[i] = 1;
  // the plain colour that the fewest of the subject's pixels come near
  const plain = [[70, 110, 200], [200, 70, 170], [60, 170, 170], [235, 130, 60], [90, 180, 80]];
  const every = Math.max(1, Math.floor(n / 40000)), close = plain.map(() => 0);
  for (let i = 0; i < n; i += every) {
    if (!keep[i]) continue;
    plain.forEach((c, k) => { if (Math.hypot(px.data[4 * i] - c[0], px.data[4 * i + 1] - c[1], px.data[4 * i + 2] - c[2]) < 90) close[k]++; });
  }
  const c = plain[close.indexOf(Math.min(...close))], data = new Uint8ClampedArray(px.data);
  for (let i = 0; i < n; i++) if (!keep[i]) data.set([c[0], c[1], c[2], 255], 4 * i);
  return { data, width: w, height: h };
}

/**
 * Takes a soft shadow on the ground out of the subject: a flat streak at the
 * subject's foot that reaches out past it and fades, without an edge, into the
 * background. Solid parts end at an edge, so they stay. `grain` is how much the
 * background itself steps from pixel to pixel.
 */
function dropGroundShadow(m: Uint8Array, dist: Float32Array, step: (i: number, j: number) => number, w: number, h: number, near: number, grain: number) {
  const all = regions(m, w, h, 1);
  if (!all.sizes.length) return;
  const main = all.sizes.indexOf(Math.max(...all.sizes));
  let y0 = h, y1 = 0, x0 = w, x1 = 0;
  for (let i = 0; i < m.length; i++) if (all.label[i] === main) { const x = i % w, y = (i / w) | 0; y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); }
  const H = y1 - y0, top = Math.round(y1 - 0.25 * H), soft = 7 + 1.5 * grain;
  if (H < 20) return;
  // even stretches of the foot of the subject, each from where it fades into the background inward
  const smooth = (i: number) => {
    const x = i % w, y = (i / w) | 0;
    return (x < 1 || step(i, i - 1) <= soft) && (x > w - 2 || step(i, i + 1) <= soft) && (y < 1 || step(i, i - w) <= 2 * soft) && (y > h - 2 || step(i, i + w) <= 2 * soft);
  };
  const seen = new Uint8Array(m.length);
  for (let y = top; y < y1; y++) for (let x = x0; x < x1; x++) {
    const s0 = y * w + x;
    if (!m[s0] || seen[s0] || dist[s0] > 2 * near || !smooth(s0)) continue;
    if (!((x > 0 && !m[s0 - 1]) || (x < w - 1 && !m[s0 + 1]) || (y > 0 && !m[s0 - w]) || (y < h - 1 && !m[s0 + w]))) continue;
    const cells = [s0];
    seen[s0] = 1;
    for (let k = 0; k < cells.length; k++) {
      const i = cells[k], cx = i % w;
      for (const j of [i - w, i + w, cx > 0 ? i - 1 : -1, cx < w - 1 ? i + 1 : -1]) {
        if (j < top * w || j >= m.length || seen[j] || !m[j] || !smooth(j)) continue;
        seen[j] = 1;
        cells.push(j);
      }
    }
    let a0 = w, a1 = 0, b0 = h, b1 = 0;
    for (const i of cells) { const cx = i % w, cy = (i / w) | 0; a0 = Math.min(a0, cx); a1 = Math.max(a1, cx + 1); b0 = Math.min(b0, cy); b1 = Math.max(b1, cy + 1); }
    const wide = a1 - a0, tall = b1 - b0;
    if (wide < 0.1 * (x1 - x0) || tall > 0.4 * wide || b1 < y1 - 0.12 * H) continue;
    // its tip, away from the subject's middle, is hardly there; toward the subject it deepens
    const left = (a0 + a1) / 2 < (x0 + x1) / 2, bins = [0, 0, 0, 0], got = [0, 0, 0, 0];
    for (const i of cells) { const u = ((i % w) - a0) / wide, b = Math.min(2, Math.floor(3 * (left ? u : 1 - u))); bins[b] += dist[i]; got[b]++; if ((left ? u : 1 - u) < 0.12) { bins[3] += dist[i]; got[3]++; } }
    const deep = bins.map((v, b) => v / Math.max(1, got[b]));
    if (deep[3] > 2 * near || deep[1] < deep[0] || deep[2] < 1.3 * deep[0]) continue;
    // nothing of the subject stands on it at its far end
    let over = 0, cols = 0;
    for (let cx = left ? a0 : a1 - 1, n2 = 0; n2 < 0.6 * wide; n2++, cx += left ? 1 : -1) { cols++; for (let cy = y0; cy < b0 - 2; cy++) if (m[cy * w + cx] && all.label[cy * w + cx] === main) { over++; break; } }
    if (over > 0.7 * cols && a0 > x0 + 2 && a1 < x1 - 2) continue;
    for (const i of cells) m[i] = 0;
    // its rims and its dark end too: the whole streak, up to where the subject rises out of it
    const pad = Math.max(2, Math.round(0.02 * H)), r0 = Math.max(1, b0 - pad), r1 = Math.min(h, b1 + pad);
    for (let cx = left ? a0 : a1 - 1; cx >= 0 && cx < w && m[(r0 - 1) * w + cx] === 0; cx += left ? 1 : -1) for (let cy = r0; cy < r1; cy++) m[cy * w + cx] = 0;
  }
}

export function findSubject(px: Pixels, opts: { background?: Background; holes?: boolean } = {}): Subject {
  const { width: w, height: h, data } = px;
  const mode = opts.background ?? 'auto';
  const n = w * h;
  // how far each pixel is from the background
  const palette = borderPalette(px);
  const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
  const bgL = palette.reduce((s, c) => s + lum(c[0], c[1], c[2]), 0) / palette.length;
  const dist = new Float32Array(n);
  // a checkerboard behind the subject: each pixel against the square it is on, and
  // colour steps with the squares taken out, so the squares' sides are not edges
  const checker = mode === 'auto' ? detectChecker(px) : null;
  const res = checker ? new Float32Array(3 * n) : null;
  // each pixel's share of the background's own colour (a shadow darkens both squares alike)
  const share = checker ? new Float32Array(3 * n) : null, online = checker ? new Uint8Array(n) : null;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = data[j], g = data[j + 1], b = data[j + 2];
    if (checker && res) {
      const may = checker.expected(i % w, (i / w) | 0);
      let e = may[0];
      if (may.length > 1) {
        // on the line between two squares: any blend of the two
        const [p, q] = may, v = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        const t = Math.max(0, Math.min(1, ((r - p[0]) * v[0] + (g - p[1]) * v[1] + (b - p[2]) * v[2]) / (v[0] ** 2 + v[1] ** 2 + v[2] ** 2 || 1)));
        e = [p[0] + t * v[0], p[1] + t * v[1], p[2] + t * v[2]];
      }
      res[3 * i] = r - e[0]; res[3 * i + 1] = g - e[1]; res[3 * i + 2] = b - e[2];
      dist[i] = Math.hypot(res[3 * i], res[3 * i + 1], res[3 * i + 2]);
      share![3 * i] = (247 * r) / Math.max(1, e[0]); share![3 * i + 1] = (247 * g) / Math.max(1, e[1]); share![3 * i + 2] = (247 * b) / Math.max(1, e[2]);
      if (may.length > 1) online![i] = 1;
    } else if (mode === 'auto') {
      let best = Infinity;
      for (const c of palette) best = Math.min(best, Math.hypot(r - c[0], g - c[1], b - c[2]));
      dist[i] = best;
    } else {
      const d = lum(r, g, b) - bgL;
      dist[i] = mode === 'light' ? Math.max(0, -d) : Math.max(0, d);
    }
  }
  // the background's own spread, from the edge
  const edgeD: number[] = [], edgeStep: number[] = [];
  const step = res
    ? (i: number, j: number) => Math.hypot(res[3 * i] - res[3 * j], res[3 * i + 1] - res[3 * j + 1], res[3 * i + 2] - res[3 * j + 2])
    : (i: number, j: number) => Math.hypot(data[i * 4] - data[j * 4], data[i * 4 + 1] - data[j * 4 + 1], data[i * 4 + 2] - data[j * 4 + 2]);
  for (let x = 1; x < w; x++) for (const y of [0, h - 1]) { edgeD.push(dist[y * w + x]); edgeStep.push(step(y * w + x, y * w + x - 1)); }
  for (let y = 1; y < h; y++) for (const x of [0, w - 1]) { edgeD.push(dist[y * w + x]); edgeStep.push(step(y * w + x, (y - 1) * w + x)); }
  const q = (a: number[], f: number) => { const s2 = [...a].sort((u, v) => u - v); return s2[Math.min(s2.length - 1, Math.floor(f * s2.length))] ?? 0; };
  // with the checkerboard taken out the background is nearly even, so it is told apart more finely
  let near = checker ? Math.max(8, Math.min(26, 2 * q(edgeD, 0.9) + 8)) : Math.max(mode === 'auto' ? 26 : 18, Math.min(70, 2 * q(edgeD, 0.9) + 14));
  // a background that changes across the picture: each pixel against the background
  // where it is, so a dark part against a lighter stretch of a dark-to-light backdrop
  // stands out, however close it is to the backdrop's darkest corner
  const local = mode === 'auto' && !checker ? smoothBackground(px, palette) : null;
  const localDist = () => {
    for (let i = 0; i < n; i++) dist[i] = Math.hypot(data[4 * i] - local![3 * i], data[4 * i + 1] - local![3 * i + 1], data[4 * i + 2] - local![3 * i + 2]);
    edgeD.length = 0;
    for (let x = 1; x < w; x++) for (const y of [0, h - 1]) edgeD.push(dist[y * w + x]);
    for (let y = 1; y < h; y++) for (const x of [0, w - 1]) edgeD.push(dist[y * w + x]);
    near = Math.max(14, Math.min(50, 2 * q(edgeD, 0.9) + 10));
  };
  if (local) localDist();
  const stepTol = checker ? Math.max(6, Math.min(30, 3 * q(edgeStep, 0.5) + 6)) : Math.max(10, Math.min(30, 3 * q(edgeStep, 0.5) + 12));
  // flood from the edge
  const bg = new Uint8Array(n);
  const stack: number[] = [];
  const seed = (i: number) => { if (!bg[i] && dist[i] < near) { bg[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  const grow = (into: Uint8Array) => {
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j < 0 || j >= n || into[j] || dist[j] >= near) continue;
        if (step(i, j) > stepTol) continue;
        into[j] = 1;
        stack.push(j);
      }
    }
  };
  grow(bg);
  if (local) {
    // the backdrop as found, to follow it closely, then found again
    refineBackground(px, bg, local);
    localDist();
    bg.fill(0);
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    grow(bg);
  }
  // background in the background's own colours, across a sharp line (a lighter
  // panel behind the subject, a frame), is background too
  for (let i = 0; i < n; i++) if (bg[i]) stack.push(i);
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
      if (j < 0 || j >= n || bg[j] || dist[j] >= 0.5 * near) continue;
      bg[j] = 1;
      stack.push(j);
    }
  }
  // a flat, even patch close to the background's colours that meets the background
  // is a panel or card behind the subject; a light part of the subject has shading
  {
    const seen = new Uint8Array(n);
    for (let s0 = 0; s0 < n; s0++) {
      if (bg[s0] || seen[s0] || dist[s0] >= near) continue;
      const cells: number[] = [s0];
      seen[s0] = 1;
      let touches = false, sum = 0, sum2 = 0;
      for (let k = 0; k < cells.length; k++) {
        const i = cells[k];
        sum += dist[i]; sum2 += dist[i] * dist[i];
        const x = i % w;
        for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
          if (j < 0 || j >= n) continue;
          if (bg[j]) { touches = true; continue; }
          if (seen[j] || dist[j] >= near || step(i, j) > stepTol) continue;
          seen[j] = 1;
          cells.push(j);
        }
      }
      const mean = sum / cells.length, spread = Math.sqrt(Math.max(0, sum2 / cells.length - mean * mean));
      if (touches && cells.length >= 0.01 * n && spread < 4) for (const i of cells) bg[i] = 1;
    }
  }
  let m: Uint8Array = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = bg[i] ? 0 : 1;
  // the edge goes where a pixel is half subject: an edge pixel less than half as
  // far from the background as the subject just inside it is mostly background
  const drop: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!m[i]) continue;
    const x = i % w, y = (i / w) | 0;
    if (!((y > 0 && !m[i - w]) || (y < h - 1 && !m[i + w]) || (x > 0 && !m[i - 1]) || (x < w - 1 && !m[i + 1]))) continue;
    let inner = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const j = yy * w + xx;
      if (m[j]) inner = Math.max(inner, dist[j]);
    }
    if (dist[i] < 0.5 * inner) drop.push(i);
  }
  for (const i of drop) m[i] = 0;
  if (mode === 'auto') {
    if (share && online) {
      // on the lines between squares the share is unsure: taken from beside them
      const from = share.slice();
      for (let i = 0; i < n; i++) {
        if (!online[i]) continue;
        const x = i % w, y = (i / w) | 0, sum = [0, 0, 0];
        let k = 0;
        for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
          const xx = x + dx, yy = y + dy, j = yy * w + xx;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || online[j]) continue;
          for (let c = 0; c < 3; c++) sum[c] += from[3 * j + c];
          k++;
        }
        if (k) for (let c = 0; c < 3; c++) share[3 * i + c] = sum[c] / k;
      }
    }
    dropGroundShadow(m, dist, share ? (i, j) => Math.hypot(share[3 * i] - share[3 * j], share[3 * i + 1] - share[3 * j + 1], share[3 * i + 2] - share[3 * j + 2]) : step, w, h, near, Math.min(6, q(edgeStep, 0.5)));
  }
  // close pinholes and the narrow inlets a highlight lets the background into;
  // thin parts stay (a strut a pixel or two wide is still there)
  // (on squares taken out exactly, or one strong colour, no highlight looks like the background: the gaps are real)
  const strong = palette.every((c) => Math.max(...c) - Math.min(...c) > 60 && Math.hypot(c[0] - palette[0][0], c[1] - palette[0][1], c[2] - palette[0][2]) < 4);
  const rc = checker || strong ? 1 : Math.max(1, Math.min(3, Math.round(Math.max(w, h) / 200)));
  const closed = morph(morph(m, w, h, rc, true), w, h, rc, false);
  // but a gap between thin parts (legs, spokes, struts) stays open: background
  // that meets the subject at a sharp edge, where a highlight fades in
  {
    const filled = new Uint8Array(n);
    for (let i = 0; i < n; i++) filled[i] = closed[i] && !m[i] ? 1 : 0;
    const gaps = regions(filled, w, h, 1);
    const rim = new Float32Array(gaps.sizes.length), sharp = new Float32Array(gaps.sizes.length), plain = new Float32Array(gaps.sizes.length);
    for (let i = 0; i < n; i++) {
      const id = gaps.label[i];
      if (id < 0 || !filled[i]) continue;
      if (dist[i] < 0.6 * near) plain[id]++;
      const x = i % w, y = (i / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h || !m[yy * w + xx]) continue;
        rim[id]++;
        // two pixels in, past the blend at the edge
        const x3 = x + 3 * dx, y3 = y + 3 * dy, in3 = x3 >= 0 && y3 >= 0 && x3 < w && y3 < h ? dist[y3 * w + x3] : 0;
        if (Math.max(dist[yy * w + xx], in3) > 2.2 * near) sharp[id]++;
      }
    }
    for (let i = 0; i < n; i++) {
      const id = gaps.label[i];
      if (filled[i] && id >= 0 && gaps.sizes[id] >= 10 && plain[id] > 0.55 * gaps.sizes[id] && sharp[id] > 0.8 * rim[id]) closed[i] = 0;
    }
  }
  m = closed;
  // short spikes and slits a pixel or two wide are specks of noise, not shape
  m = despike(m, w, h, Math.max(4, Math.round(0.025 * Math.max(w, h))));
  const fg = regions(m, w, h, 1);
  if (!fg.sizes.length) throw new Error('No subject stands out from the background in that picture. Try background "light" or "dark", or a region round the subject.');
  const mainSize = Math.max(...fg.sizes);
  const main = fg.sizes.indexOf(mainSize);
  if (mainSize < 0.0005 * n && mainSize < 30) throw new Error('No subject stands out from the background in that picture. Try background "light" or "dark", or a region round the subject.');
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = fg.label[i] === main ? 1 : 0;
  const mainBox = maskBox({ data: out, width: w, height: h });
  // other pieces big enough to matter and close to the main one
  const reach = 0.08 * Math.max(mainBox.x1 - mainBox.x0, mainBox.y1 - mainBox.y0);
  const extents = new Map<number, Box>();
  for (let i = 0; i < n; i++) {
    const id = fg.label[i];
    if (id < 0 || id === main || fg.sizes[id] < Math.max(20, 0.01 * mainSize)) continue;
    const x = i % w, y = (i / w) | 0;
    const e = extents.get(id) ?? { x0: x, y0: y, x1: x + 1, y1: y + 1 };
    e.x0 = Math.min(e.x0, x); e.y0 = Math.min(e.y0, y); e.x1 = Math.max(e.x1, x + 1); e.y1 = Math.max(e.y1, y + 1);
    extents.set(id, e);
  }
  const pieces: Mask[] = [...extents.entries()]
    .filter(([, e]) => e.x1 >= mainBox.x0 - reach && e.x0 <= mainBox.x1 + reach && e.y1 >= mainBox.y0 - reach && e.y0 <= mainBox.y1 + reach)
    .sort((a, b) => fg.sizes[b[0]] - fg.sizes[a[0]])
    .slice(0, 8)
    .map(([id]) => {
      const pm = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (fg.label[i] === id) pm[i] = 1;
      return { data: pm, width: w, height: h };
    });
  // background the subject encloses is an opening through it: background-coloured,
  // and set off from the subject by an edge (a highlight fades in, an opening does not)
  const holes: Mask[] = [];
  const area = mainSize;
  // openings start from pixels inside the subject that are clearly background-coloured
  const open = new Uint8Array(n);
  stack.length = 0;
  for (let i = 0; i < n; i++) if (out[i] && dist[i] < near * 0.6) { open[i] = 1; stack.push(i); }
  // grow each opening over pixels near the background colour, in small steps
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
      if (j < 0 || j >= n || open[j] || !out[j] || dist[j] >= near) continue;
      if (step(i, j) > stepTol) continue;
      open[j] = 1;
      stack.push(j);
    }
  }
  const minHole = Math.max(12, area * 0.003);
  if (opts.holes !== false) {
    const cand = regions(open, w, h, 1);
    cand.sizes.forEach((size, id) => {
      if (size < minHole) return;
      // an opening is set off by an edge all round: most of its rim steps sharply into the subject
      let rim = 0, sharp = 0;
      const hm = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (cand.label[i] !== id) continue;
        hm[i] = 1;
        const x = i % w;
        for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
          if (j < 0 || j >= n || cand.label[j] === id || !out[j]) continue;
          rim++;
          if (dist[j] >= near || step(i, j) > stepTol) sharp++;
        }
      }
      if (!rim || sharp / rim < 0.7) return;
      // an opening is enclosed: one that meets the background outside is not one
      for (let i = 0; i < n; i++) {
        if (!hm[i]) continue;
        const x = i % w;
        if ((i >= w && bg[i - w] && !out[i - w]) || (i + w < n && bg[i + w] && !out[i + w]) || (x > 0 && bg[i - 1] && !out[i - 1]) || (x < w - 1 && bg[i + 1] && !out[i + 1])) return;
      }
      for (let i = 0; i < n; i++) if (hm[i]) out[i] = 0;
      holes.push({ data: hm, width: w, height: h });
    });
  }
  // how much of the subject's edge is faint: a light part on a light background
  let edgePx = 0, faint = 0;
  for (let i = 0; i < n; i++) {
    if (!out[i]) continue;
    const x = i % w;
    if ((i >= w && !out[i - w] && bg[i - w]) || (i + w < n && !out[i + w] && bg[i + w]) || (x > 0 && !out[i - 1] && bg[i - 1]) || (x < w - 1 && !out[i + 1] && bg[i + 1])) {
      edgePx++;
      if (dist[i] < 2 * near) faint++;
    }
  }
  const { separation } = otsu(dist, mode === 'auto' ? 442 : 256);
  const mask = { data: out, width: w, height: h };
  return { mask, box: maskBox(mask), holes, pieces, separation, touchesEdge: fg.touches[main], coverage: area / n, faintEdge: edgePx ? faint / edgePx : 0 };
}

export function maskBox(m: Mask): Box {
  let x0 = m.width, y0 = m.height, x1 = 0, y1 = 0;
  for (let y = 0; y < m.height; y++) {
    for (let x = 0; x < m.width; x++) {
      if (!m.data[y * m.width + x]) continue;
      if (x < x0) x0 = x;
      if (x + 1 > x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y + 1 > y1) y1 = y + 1;
    }
  }
  if (x1 <= x0) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return { x0, y0, x1, y1 };
}

/**
 * The outline round a mask's region, along the pixel edges (corners at whole
 * pixel coordinates, y down), starting from its top-left pixel. Diagonal
 * neighbours do not join, so the outline never crosses itself.
 */
export function traceOutline(m: Mask): Vec2[] {
  const { data, width: w, height: h } = m;
  const start = data.indexOf(1);
  if (start < 0) return [];
  const x0 = start % w, y0 = (start / w) | 0;
  const fg = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] === 1;
  // the pixel in a quadrant (sx, sy = ±1) of a corner
  const at = (cx: number, cy: number, sx: number, sy: number) => fg(cx + (sx > 0 ? 0 : -1), cy + (sy > 0 ? 0 : -1));
  const pts: Vec2[] = [[x0, y0]];
  let cx = x0, cy = y0, dx = 1, dy = 0;
  const limit = 4 * (w + 1) * (h + 1);
  for (let step = 0; step < limit; step++) {
    cx += dx;
    cy += dy;
    if (cx === x0 && cy === y0) break;
    // the subject is on the right-hand side of the way along
    const nx = -dy, ny = dx;
    let ndx: number, ndy: number;
    if (at(cx, cy, dx + nx, dy + ny)) {
      if (at(cx, cy, dx - nx, dy - ny)) { ndx = -nx; ndy = -ny; } else { ndx = dx; ndy = dy; }
    } else { ndx = nx; ndy = ny; }
    if (ndx !== dx || ndy !== dy) pts.push([cx, cy]);
    dx = ndx;
    dy = ndy;
  }
  return pts;
}

function perpendicular(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = Math.hypot(dx, dy);
  if (l < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / l;
}

/** Ramer–Douglas–Peucker: the fewest points that stay within eps of an open line. */
export function simplifyLine(pts: Vec2[], eps: number): Vec2[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = perpendicular(pts[i], pts[a], pts[b]);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > eps) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** The same for a closed outline, split at the point farthest from its first. */
export function simplifyRing(pts: Vec2[], eps: number): Vec2[] {
  if (pts.length < 4) return pts.slice();
  let far = 0, best = -1;
  pts.forEach((p, i) => { const d = Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]); if (d > best) { best = d; far = i; } });
  const a = simplifyLine(pts.slice(0, far + 1), eps);
  const b = simplifyLine([...pts.slice(far), pts[0]], eps);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

/** Simplified until it has at most `most` points. */
export function simplifyTo(pts: Vec2[], eps: number, most: number, closed = true): Vec2[] {
  let out = closed ? simplifyRing(pts, eps) : simplifyLine(pts, eps);
  while (out.length > most) {
    eps *= 1.35;
    out = closed ? simplifyRing(pts, eps) : simplifyLine(pts, eps);
  }
  return out;
}

export interface SideProfile {
  /** [radius, height] in pixels, from the bottom up. */
  points: Vec2[];
  /** Where the axis is across the picture, in pixels. */
  axis: number;
  /** Fraction of rows where one side reaches out much further than the other (a handle, a spout). */
  lopsided: number;
}

/**
 * The side profile of a round object standing upright in a picture: for each row,
 * its radius from the axis. The axis is the middle most rows agree on, and each
 * row's radius is its nearer side, so a handle or spout on one side is left out.
 */
export function sideProfile(m: Mask): SideProfile {
  const { width: w, height: h, data } = m;
  const rows: Array<{ y: number; l: number; r: number }> = [];
  for (let y = 0; y < h; y++) {
    let l = -1, r = -1;
    for (let x = 0; x < w; x++) if (data[y * w + x]) { if (l < 0) l = x; r = x + 1; }
    if (l >= 0) rows.push({ y, l, r });
  }
  if (!rows.length) return { points: [], axis: 0, lopsided: 0 };
  const axis = median(rows.map((q) => (q.l + q.r) / 2));
  let uneven = 0;
  const bottom = rows[rows.length - 1].y + 1;
  const pts: Vec2[] = rows.map((q) => {
    const left = axis - q.l, right = q.r - axis;
    if (Math.max(left, right) > 1.25 * Math.min(left, right) + 2) uneven++;
    return [Math.max(0, Math.min(left, right)), bottom - (q.y + 0.5)] as Vec2;
  }).reverse();
  // the very bottom and top edges
  pts.unshift([pts[0][0], 0]);
  pts.push([pts[pts.length - 1][0], bottom - rows[0].y]);
  return { points: pts, axis, lopsided: uneven / rows.length };
}

/** The mask turned a quarter (rows become columns), for an object lying on its side. */
export function transpose(m: Mask): Mask {
  const out = new Uint8Array(m.data.length);
  for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) out[x * m.height + (m.height - 1 - y)] = m.data[y * m.width + x];
  return { data: out, width: m.height, height: m.width };
}

// ---------------------------------------------------------------------------
// The design's silhouette
// ---------------------------------------------------------------------------

/** Where the camera is from the design, for each standard view (as the viewport has them). */
export const VIEW_DIRS: Record<string, Vec3> = {
  iso: [1, -1.15, 0.85], top: [0, -0.0001, 1], bottom: [0, 0.0001, -1],
  front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0],
};

/** The screen's right and up directions for a view. */
export function viewBasis(view: string | Vec3): { right: Vec3; up: Vec3 } {
  const d = Array.isArray(view) ? view : VIEW_DIRS[view] ?? VIEW_DIRS.front;
  const l = Math.hypot(d[0], d[1], d[2]);
  const dir: Vec3 = [d[0] / l, d[1] / l, d[2] / l];
  const worldUp: Vec3 = Math.abs(dir[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
  const f: Vec3 = [-dir[0], -dir[1], -dir[2]];
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a: Vec3): Vec3 => { const k = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / k, a[1] / k, a[2] / k]; };
  const right = norm(cross(f, worldUp));
  return { right, up: norm(cross(right, f)) };
}

export interface Silhouette {
  mask: Mask;
  /** Millimetres per pixel. */
  mm: number;
}

/**
 * The design as seen from a view (straight on, without perspective) as a mask
 * of `size` pixels on its longer side: every triangle projected and filled.
 */
export function silhouette(meshes: Array<{ positions: ArrayLike<number>; indices: ArrayLike<number> }>, view: string | Vec3, size = 256, near = 0): Silhouette {
  const { right, up } = viewBasis(view);
  // in perspective (near > 0: how big the design is, half across, over the camera's distance), what is nearer looks bigger
  let c = [0, 0, 0], dist = Infinity;
  const toward = Array.isArray(view) ? view : VIEW_DIRS[view] ?? VIEW_DIRS.front;
  const tl = Math.hypot(toward[0], toward[1], toward[2]) || 1;
  const dir = [toward[0] / tl, toward[1] / tl, toward[2] / tl];
  if (near > 1e-6) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const { positions: P } of meshes) for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i + k]); hi[k] = Math.max(hi[k], P[i + k]); }
    c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    dist = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 / near;
  }
  const flat: number[][] = meshes.map(({ positions: P }) => {
    const out: number[] = [];
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i] - c[0], y = P[i + 1] - c[1], z = P[i + 2] - c[2];
      const k = Number.isFinite(dist) ? dist / Math.max(1e-6, dist - (x * dir[0] + y * dir[1] + z * dir[2])) : 1;
      out.push(k * (x * right[0] + y * right[1] + z * right[2]), k * (x * up[0] + y * up[1] + z * up[2]));
    }
    return out;
  });
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const f of flat) for (let i = 0; i < f.length; i += 2) {
    minX = Math.min(minX, f[i]); maxX = Math.max(maxX, f[i]);
    minY = Math.min(minY, f[i + 1]); maxY = Math.max(maxY, f[i + 1]);
  }
  if (!Number.isFinite(minX)) throw new Error('There is nothing in the design to compare with.');
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const pad = 2;
  const scale = (size - 2 * pad) / span;
  const w = Math.max(4, Math.ceil((maxX - minX) * scale) + 2 * pad), h = Math.max(4, Math.ceil((maxY - minY) * scale) + 2 * pad);
  const data = new Uint8Array(w * h);
  meshes.forEach(({ indices: I }, k) => {
    const f = flat[k];
    const px = (v: number) => (f[2 * v] - minX) * scale + pad;
    // image rows run down the screen
    const py = (v: number) => (maxY - f[2 * v + 1]) * scale + pad;
    for (let t = 0; t < I.length; t += 3) {
      const ax = px(I[t]), ay = py(I[t]), bx = px(I[t + 1]), by = py(I[t + 1]), cx = px(I[t + 2]), cy = py(I[t + 2]);
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-9) continue;
      const s = Math.sign(area);
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let y = y0; y <= y1; y++) {
        const qy = y + 0.5;
        for (let x = x0; x <= x1; x++) {
          const qx = x + 0.5;
          const e0 = s * ((bx - ax) * (qy - ay) - (by - ay) * (qx - ax));
          const e1 = s * ((cx - bx) * (qy - by) - (cy - by) * (qx - bx));
          const e2 = s * ((ax - cx) * (qy - cy) - (ay - cy) * (qx - cx));
          if (e0 >= -1e-9 && e1 >= -1e-9 && e2 >= -1e-9) data[y * w + x] = 1;
        }
      }
    }
  });
  return { mask: { data, width: w, height: h }, mm: 1 / scale };
}

// ---------------------------------------------------------------------------
// Comparing a photo's subject with the design
// ---------------------------------------------------------------------------

/** A mask cut to a box and scaled (nearest pixel) to a height, keeping its proportions. */
function fitHeight(m: Mask, b: Box, H: number): Mask {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const W = Math.max(1, Math.round((bw * H) / bh));
  const data = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = b.y0 + Math.min(bh - 1, Math.floor(((y + 0.5) * bh) / H));
    for (let x = 0; x < W; x++) {
      const sx = b.x0 + Math.min(bw - 1, Math.floor(((x + 0.5) * bw) / W));
      data[y * W + x] = m.data[sy * m.width + sx];
    }
  }
  return { data, width: W, height: H };
}

/**
 * The direction a camera looks from, turned `turn` degrees round from the
 * front toward the object's right end and raised `above` degrees.
 */
export function turnedView(turn: number, above: number): Vec3 {
  const t = (turn * Math.PI) / 180, a = (above * Math.PI) / 180;
  return [Math.sin(t) * Math.cos(a), -Math.cos(t) * Math.cos(a), Math.sin(a)];
}

/** A picture's subject scaled to a height, ready for many quick overlaps. */
export interface FittedMask { mask: Mask; H: number }

export function fitForOverlap(m: Mask, H = 120): FittedMask {
  const b = maskBox(m);
  if (b.x1 <= b.x0 || b.y1 <= b.y0) throw new Error('The picture has no subject to fit.');
  return { mask: fitHeight(m, b, H), H };
}

/**
 * How much a silhouette and a picture's subject overlap (shared over either),
 * both scaled to the same height and centred: quick, for searching.
 */
export function quickOverlap(photo: FittedMask, model: Mask): number {
  const mb = maskBox(model);
  if (mb.x1 <= mb.x0 || mb.y1 <= mb.y0) return 0;
  const M = fitHeight(model, mb, photo.H), P = photo.mask;
  const W = Math.max(P.width, M.width);
  const offP = Math.floor((W - P.width) / 2), offM = Math.floor((W - M.width) / 2);
  let both = 0, either = 0;
  for (let y = 0; y < photo.H; y++) {
    for (let x = 0; x < W; x++) {
      const xp = x - offP, xm = x - offM;
      const a = xp >= 0 && xp < P.width ? P.data[y * P.width + xp] : 0;
      const b = xm >= 0 && xm < M.width ? M.data[y * M.width + xm] : 0;
      if (a && b) both++;
      if (a || b) either++;
    }
  }
  return either ? both / either : 0;
}

/**
 * A picture of something turned away from the camera, brought back to square
 * on: its side (the face toward the camera before it was turned) as seen from
 * straight in front. Turning it round `turnDeg` squeezes it across and looking
 * from `aboveDeg` above slopes its length; both are undone, so lines along it
 * come out level and its lengths and heights true. What it shows of its depth
 * (an end, its top) still lies to one side, along depthDirection. Pixels beyond
 * the picture take the nearest edge pixel's colour.
 */
export function unturnPixels(px: Pixels, turnDeg: number, aboveDeg: number): Pixels {
  const t = (Math.max(-70, Math.min(70, turnDeg)) * Math.PI) / 180, a = (Math.max(-60, Math.min(60, aboveDeg)) * Math.PI) / 180;
  const c = Math.cos(t), sa = Math.sin(t) * Math.sin(a), ca = Math.cos(a);
  const { width: w, height: h, data } = px;
  // picture (x, y) from square-on (X, Y): x = c X, y = sa X + ca Y
  const toX = (x: number) => x / c, toY = (x: number, y: number) => (y - sa * toX(x)) / ca;
  const xs = [0, w, 0, w].map(toX), ys = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => toY(x, y));
  const X0 = Math.floor(Math.min(...xs)), X1 = Math.ceil(Math.max(...xs)), Y0 = Math.floor(Math.min(...ys)), Y1 = Math.ceil(Math.max(...ys));
  const W = Math.max(1, X1 - X0), H = Math.max(1, Y1 - Y0);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const X = X0 + i + 0.5, Y = Y0 + j + 0.5;
      const x = Math.max(0, Math.min(w - 1.001, c * X - 0.5)), y = Math.max(0, Math.min(h - 1.001, sa * X + ca * Y - 0.5));
      const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
      const o = (j * W + i) * 4;
      for (let k = 0; k < 4; k++) {
        const p00 = data[(yi * w + xi) * 4 + k], p10 = data[(yi * w + xi + 1) * 4 + k];
        const p01 = data[((yi + 1) * w + xi) * 4 + k], p11 = data[((yi + 1) * w + xi + 1) * 4 + k];
        out[o + k] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
      }
    }
  }
  return { data: out, width: W, height: H };
}

/**
 * In a picture brought back to square on by unturnPixels, which way a part's
 * depth lies: pixels across and down per pixel of depth (front to back).
 */
export function depthDirection(turnDeg: number, aboveDeg: number): Vec2 {
  const t = (Math.max(-70, Math.min(70, turnDeg)) * Math.PI) / 180, a = (Math.max(-60, Math.min(60, aboveDeg)) * Math.PI) / 180;
  return [Math.tan(t), -Math.tan(a) / Math.cos(t)];
}

/**
 * How much a subject's long straight edges slope in the picture, in degrees
 * (positive: rising to the right), or null when it has none to go by. A
 * picture taken at an angle, turned round and from above, slopes them.
 */
export function subjectTilt(m: Mask): number | null {
  const b = maskBox(m);
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const poly = simplifyRing(traceOutline(m), Math.max(1, 0.01 * Math.max(bw, bh)));
  const edges: Array<[number, number]> = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy);
    if (L < 0.12 * bw) continue;
    let ang = (Math.atan2(-dy, dx) * 180) / Math.PI;
    if (ang > 90) ang -= 180;
    if (ang < -90) ang += 180;
    if (Math.abs(ang) <= 25) edges.push([ang, L]);
  }
  const total = edges.reduce((sum, e) => sum + e[1], 0);
  if (total < 0.5 * bw) return null;
  edges.sort((u, v) => u[0] - v[0]);
  let acc = 0;
  for (const [ang, L] of edges) { acc += L; if (acc >= total / 2) return Math.round(ang * 10) / 10; }
  return null;
}

/**
 * A picture stretched by sx across and sy down (nearest pixel): undoes the
 * squeeze of an object turned away from the camera.
 */
export function stretchPixels(px: Pixels, sx: number, sy: number): Pixels {
  const w = Math.max(1, Math.round(px.width * sx)), h = Math.max(1, Math.round(px.height * sy));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const yy = Math.min(px.height - 1, Math.floor((y + 0.5) / sy));
    for (let x = 0; x < w; x++) {
      const xx = Math.min(px.width - 1, Math.floor((x + 0.5) / sx));
      const i = (y * w + x) * 4, j = (yy * px.width + xx) * 4;
      data[i] = px.data[j]; data[i + 1] = px.data[j + 1]; data[i + 2] = px.data[j + 2]; data[i + 3] = px.data[j + 3];
    }
  }
  return { data, width: w, height: h };
}

export interface Band {
  /** Where the band is, as % of the height from the bottom (rows) or of the width from the left (columns). */
  from: number;
  to: number;
  /** Mean width (rows) or height (columns) in mm, at the model's scale. */
  photo_mm: number;
  model_mm: number;
}

/** One place where the picture and the design differ. */
export interface Spot {
  n: number;
  /** picture: the picture has material the design does not; model: the other way. */
  kind: 'picture' | 'model';
  /** In the compared frame (pixels, y down). */
  cx: number;
  cy: number;
  /** Area in mm² and how far it reaches across, mm, at the design's scale. */
  area_mm2: number;
  depth_mm: number;
  text: string;
}

export interface Comparison {
  /** Overlap of the two silhouettes, scaled to the same height and centred: 1 is a perfect match. */
  overlap: number;
  photo_aspect: number;
  model_aspect: number;
  rows: Band[];
  columns: Band[];
  /** The largest differences, in words; the numbered spots first. */
  differences: string[];
  spots: Spot[];
  /** True at 98% overlap (or a mismatch no more than a detailed edge accounts for) with no difference over 1.5% of the height. */
  pass: boolean;
  /** Each compared pixel: 0 the same, 1 only in the picture, 2 only in the design. */
  diff: Mask;
  /** Where the photo's subject sits in the compared frame: its left edge and width there. */
  frame: { photoLeft: number; photoWidth: number };
}

const SIDES = ['left', 'right', 'top', 'bottom'] as const;

/**
 * Finds the places where two same-sized masks differ, as numbered spots in words:
 * a rounded or square corner (with the radius it suggests), an opening one has and
 * the other fills in, or a side sticking out (how far, over which stretch).
 */
function findSpots(p: (x: number, y: number) => number, m: (x: number, y: number) => number, W: number, H: number, mm: number): { spots: Spot[]; diff: Uint8Array; worst: number } {
  const diff = new Uint8Array(W * H);
  let x0 = W, y0 = H, x1 = 0, y1 = 0, union = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = p(x, y), b = m(x, y);
    if (a || b) { union++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    if (a && !b) diff[y * W + x] = 1; else if (b && !a) diff[y * W + x] = 2;
  }
  const inUnion = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && (p(x, y) || m(x, y));
  // hairlines along an edge (a pixel of anti-aliasing) are not differences, and must
  // not join two real ones: keep what survives an opening, then grow each piece
  // back over its own pixels by up to two steps
  const raw = diff.slice();
  const same = (i: number, k: number) => i >= 0 && i < raw.length && raw[i] === k;
  const core = new Uint8Array(W * H);
  for (let i = 0; i < raw.length; i++) {
    const k = raw[i];
    if (!k) continue;
    const x = i % W;
    if (x > 0 && x < W - 1 && same(i - 1, k) && same(i + 1, k) && same(i - W, k) && same(i + W, k)) core[i] = k;
  }
  diff.fill(0);
  let front: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!core[i]) continue;
    const x = i % W;
    for (const j of [i, i - W, i + W, ...(x > 0 ? [i - 1] : []), ...(x < W - 1 ? [i + 1] : [])]) {
      if (same(j, raw[i]) && !diff[j]) { diff[j] = raw[i]; front.push(j); }
    }
  }
  for (let step = 0; step < 2; step++) {
    const next: number[] = [];
    for (const i of front) {
      const x = i % W;
      for (const j of [i - W, i + W, ...(x > 0 ? [i - 1] : []), ...(x < W - 1 ? [i + 1] : [])]) {
        if (same(j, diff[i]) && !diff[j]) { diff[j] = diff[i]; next.push(j); }
      }
    }
    front = next;
  }
  const seen = new Uint8Array(W * H);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const bw = Math.max(1, x1 - x0), bh = Math.max(1, y1 - y0);
  const found: Array<Omit<Spot, 'n'> & { thick: number }> = [];
  let worst = 0;
  for (let start = 0; start < diff.length; start++) {
    if (!diff[start] || seen[start]) continue;
    const kind = diff[start];
    const stack = [start];
    seen[start] = 1;
    const cells: number[] = [];
    let open = false;
    while (stack.length) {
      const i = stack.pop()!;
      cells.push(i);
      const x = i % W, y = (i / W) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (!inUnion(xx, yy)) { open = true; continue; }
        const j = yy * W + xx;
        if (diff[j] === kind && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    // how far it reaches: the longest run across it each way
    const rowRun = new Map<number, number>(), colRun = new Map<number, number>();
    let sx = 0, sy = 0, rx0 = W, rx1 = 0, ry0 = H, ry1 = 0;
    for (const i of cells) {
      const x = i % W, y = (i / W) | 0;
      rowRun.set(y, (rowRun.get(y) ?? 0) + 1);
      colRun.set(x, (colRun.get(x) ?? 0) + 1);
      sx += x + 0.5; sy += y + 0.5;
      rx0 = Math.min(rx0, x); rx1 = Math.max(rx1, x + 1); ry0 = Math.min(ry0, y); ry1 = Math.max(ry1, y + 1);
    }
    const across = Math.max(...rowRun.values()), down = Math.max(...colRun.values());
    const thick = Math.min(across, down);
    if (thick < 2 || cells.length < 6) continue;
    worst = Math.max(worst, thick);
    const cx = sx / cells.length, cy = sy / cells.length;
    const area = cells.length * mm * mm;
    // where, in the design's mm: across from its left, up from its bottom
    const xmm = (v: number) => r1((v - x0) * mm), zmm = (v: number) => r1((y1 - v) * mm);
    const fx = (cx - x0) / bw, fy = (cy - y0) / bh;
    const horiz = fx < 1 / 3 ? 'left' : fx > 2 / 3 ? 'right' : '';
    const vert = fy < 1 / 3 ? 'top' : fy > 2 / 3 ? 'bottom' : '';
    const place = vert && horiz ? `${vert}-${horiz}` : vert || horiz || 'middle';
    const inPic = kind === 1;
    let text: string;
    let depth = thick * mm;
    // a corner difference reaches both sides that meet there; a notch reaches only one
    const reach = 3;
    const inCorner = (rx0 - x0 <= reach || x1 - rx1 <= reach) && (ry0 - y0 <= reach || y1 - ry1 <= reach)
      && (rx1 - rx0) < 0.45 * bw && (ry1 - ry0) < 0.45 * bh && !!horiz && !!vert;
    if (!open) {
      const size = `${r1((rx1 - rx0) * mm)} × ${r1((ry1 - ry0) * mm)} mm`;
      text = inPic
        ? `The design has an opening about ${size} at the ${place} (around ${xmm(cx)} mm from the left, ${zmm(cy)} mm up) where the picture is solid.`
        : `The picture has an opening about ${size} at the ${place} (around ${xmm(cx)} mm from the left, ${zmm(cy)} mm up) that the design fills in.`;
      depth = Math.max(rx1 - rx0, ry1 - ry0) * mm;
    } else if (inCorner) {
      const radius = r1(Math.sqrt(area / (1 - Math.PI / 4)));
      text = inPic
        ? `At the ${place} corner the picture is square or sharper and the design is rounded or cut off (by about r ${radius} mm).`
        : `At the ${place} corner the picture is rounded or cut off (about r ${radius} mm if round) and the design is squarer.`;
    } else {
      // the side it is on: the one its middle is nearest
      const dist = { left: cx - x0, right: x1 - cx, top: cy - y0, bottom: y1 - cy };
      const side = SIDES.reduce((a, b) => (dist[b] < dist[a] ? b : a));
      const upright = side === 'left' || side === 'right';
      depth = (upright ? across : down) * mm;
      const stretch = upright
        ? `from ${Math.round((100 * (y1 - ry1)) / bh)}% to ${Math.round((100 * (y1 - ry0)) / bh)}% of the height (${zmm(ry1)}–${zmm(ry0)} mm up)`
        : `from ${Math.round((100 * (rx0 - x0)) / bw)}% to ${Math.round((100 * (rx1 - x0)) / bw)}% of the width (${xmm(rx0)}–${xmm(rx1)} mm from the left)`;
      const span = upright ? (ry1 - ry0) / bh : (rx1 - rx0) / bw;
      text = span >= 0.8
        ? `Along the ${side} side, ${stretch}, the ${inPic ? 'picture' : 'design'} reaches up to ${r1(depth)} mm further out than the ${inPic ? 'design' : 'picture'}.`
        : inPic
          ? `On the ${side} side, ${stretch}, the picture has a part sticking out up to ${r1(depth)} mm (a tab, boss or bump) that the design lacks.`
          : `On the ${side} side, ${stretch}, the picture is cut in up to ${r1(depth)} mm deep (a notch or step) where the design is solid.`;
    }
    found.push({ kind: inPic ? 'picture' : 'model', cx, cy, area_mm2: r1(area), depth_mm: r1(depth), text, thick });
  }
  void union;
  found.sort((a, b) => b.area_mm2 * Math.sqrt(b.thick) - a.area_mm2 * Math.sqrt(a.thick));
  const spots = found.slice(0, 6).map(({ thick: _t, ...f }, i) => ({ n: i + 1, ...f }));
  return { spots, diff, worst };
}

/**
 * Compares the photo's subject with the design's silhouette. A photo has no scale,
 * so both are scaled to the same height: what is compared is shape and proportion.
 * Sizes are given in mm at the design's scale.
 */
export function compareSilhouettes(photo: Mask, model: Silhouette, bands = 10): Comparison {
  const pb = maskBox(photo), mb = maskBox(model.mask);
  if (pb.x1 <= pb.x0 || mb.x1 <= mb.x0) throw new Error('One of the two silhouettes is empty.');
  const H = 200;
  const P = fitHeight(photo, pb, H), M = fitHeight(model.mask, mb, H);
  const W = Math.max(P.width, M.width);
  const offP = Math.floor((W - P.width) / 2), offM = Math.floor((W - M.width) / 2);
  const p = (x: number, y: number) => { const xx = x - offP; return xx >= 0 && xx < P.width ? P.data[y * P.width + xx] : 0; };
  const m = (x: number, y: number) => { const xx = x - offM; return xx >= 0 && xx < M.width ? M.data[y * M.width + xx] : 0; };
  let both = 0, either = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const a = p(x, y), b = m(x, y); if (a && b) both++; if (a || b) either++; }
  // normalised pixels to mm at the design's scale
  const mm = ((mb.y1 - mb.y0) * model.mm) / H;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const rows: Band[] = [];
  for (let k = 0; k < bands; k++) {
    // band k counts up from the bottom
    const yTop = Math.round(H - ((k + 1) * H) / bands), yBot = Math.round(H - (k * H) / bands);
    let sp = 0, sm = 0;
    for (let y = yTop; y < yBot; y++) for (let x = 0; x < W; x++) { sp += p(x, y); sm += m(x, y); }
    const n = Math.max(1, yBot - yTop);
    rows.push({ from: (100 * k) / bands, to: (100 * (k + 1)) / bands, photo_mm: r1((sp / n) * mm), model_mm: r1((sm / n) * mm) });
  }
  const columns: Band[] = [];
  for (let k = 0; k < bands; k++) {
    const x0 = Math.round((k * W) / bands), x1 = Math.round(((k + 1) * W) / bands);
    let sp = 0, sm = 0;
    for (let x = x0; x < x1; x++) for (let y = 0; y < H; y++) { sp += p(x, y); sm += m(x, y); }
    const n = Math.max(1, x1 - x0);
    columns.push({ from: (100 * k) / bands, to: (100 * (k + 1)) / bands, photo_mm: r1((sp / n) * mm), model_mm: r1((sm / n) * mm) });
  }
  const photoAspect = (pb.x1 - pb.x0) / (pb.y1 - pb.y0), modelAspect = (mb.x1 - mb.x0) / (mb.y1 - mb.y0);
  const heightMm = (mb.y1 - mb.y0) * model.mm;
  const overall: string[] = [];
  // wrong proportions overall come first: they explain the rest
  if (Math.abs(photoAspect / modelAspect - 1) > 0.03) {
    overall.push(`Overall, the photo's subject is ${photoAspect > modelAspect ? 'wider' : 'narrower'} for its height: width ÷ height ${r1(photoAspect * 100) / 100} in the photo, ${r1(modelAspect * 100) / 100} in the model (at this height it would be ${r1(heightMm * photoAspect)} mm wide, not ${r1(heightMm * modelAspect)} mm).`);
  }
  const { spots, diff, worst } = findSpots(p, m, W, H, mm);
  const overlap = either ? both / either : 0;
  // a detailed outline loses some overlap to its edge alone, where the two are a
  // pixel apart: that much mismatch is allowed when no real difference shows
  let rim = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!(p(x, y) || m(x, y))) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= W || yy >= H || !(p(xx, yy) || m(xx, yy))) rim++;
    }
  }
  const edgeOnly = either - both <= 0.7 * rim;
  return {
    overlap,
    photo_aspect: Math.round(photoAspect * 1000) / 1000,
    model_aspect: Math.round(modelAspect * 1000) / 1000,
    rows, columns,
    differences: [...overall, ...spots.map((s) => `${s.n}. ${s.text}`)],
    spots,
    pass: (overlap >= 0.98 || edgeOnly) && worst < Math.max(3, 0.015 * H) && !overall.length,
    diff: { data: diff, width: W, height: H },
    frame: { photoLeft: offP, photoWidth: P.width },
  };
}

/** A picture at a smaller size, each pixel the average of those it covers. */
export function shrinkPixels(px: Pixels, w: number, h: number): Pixels {
  const out = new Uint8ClampedArray(w * h * 4);
  const fx = px.width / w, fy = px.height / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.min(px.width, Math.ceil((x + 1) * fx)));
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.min(px.height, Math.ceil((y + 1) * fy)));
    let a = 0, b = 0, c = 0;
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const k = (j * px.width + i) * 4; a += px.data[k]; b += px.data[k + 1]; c += px.data[k + 2]; }
    const n = (x1 - x0) * (y1 - y0), k = (y * w + x) * 4;
    out[k] = a / n; out[k + 1] = b / n; out[k + 2] = c / n; out[k + 3] = 255;
  }
  return { data: out, width: w, height: h };
}
