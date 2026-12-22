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
function distances(px: Pixels, background: Background): { dist: Float32Array; max: number } {
  const { data, width: w, height: h } = px;
  const R: number[] = [], G: number[] = [], B: number[] = [];
  const take = (x: number, y: number) => { const i = (y * w + x) * 4; R.push(data[i]); G.push(data[i + 1]); B.push(data[i + 2]); };
  for (let x = 0; x < w; x++) { take(x, 0); take(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { take(0, y); take(w - 1, y); }
  const bg = [median(R), median(G), median(B)];
  const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
  const bgL = lum(bg[0], bg[1], bg[2]);
  const dist = new Float32Array(w * h);
  for (let i = 0, j = 0; i < dist.length; i++, j += 4) {
    const r = data[j], g = data[j + 1], b = data[j + 2];
    if (background === 'auto') dist[i] = Math.hypot(r - bg[0], g - bg[1], b - bg[2]);
    else {
      const d = lum(r, g, b) - bgL;
      dist[i] = background === 'light' ? Math.max(0, -d) : Math.max(0, d);
    }
  }
  return { dist, max: background === 'auto' ? 442 : 256 };
}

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
function morph(m: Uint8Array, w: number, h: number, r: number, grow: boolean): Uint8Array {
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

/** Labels 4-connected regions where `m` equals `value`; returns their labels and sizes. */
function regions(m: Uint8Array, w: number, h: number, value: number) {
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
  /** How cleanly the subject stands out from the background, 0 to 1. */
  separation: number;
  touchesEdge: boolean;
  /** Fraction of the picture it covers. */
  coverage: number;
}

/**
 * The main subject of a picture: the largest region that differs from the colour
 * round the picture's edge, cleaned of specks, with small gaps closed.
 */
export function findSubject(px: Pixels, opts: { background?: Background; holes?: boolean } = {}): Subject {
  const { width: w, height: h } = px;
  const { dist, max } = distances(px, opts.background ?? 'auto');
  const { t, separation } = otsu(dist, max);
  const threshold = Math.max(t, opts.background === 'auto' || !opts.background ? 24 : 18);
  let m: Uint8Array = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = dist[i] > threshold ? 1 : 0;
  // close small gaps, then drop specks
  const r = Math.max(1, Math.round(Math.min(w, h) / 160));
  m = morph(morph(m, w, h, r, true), w, h, r, false);
  m = morph(morph(m, w, h, r, false), w, h, r, true);
  const fg = regions(m, w, h, 1);
  if (!fg.sizes.length) throw new Error('No subject stands out from the background in that picture. Try background "light" or "dark", or a region round the subject.');
  const main = fg.sizes.indexOf(Math.max(...fg.sizes));
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = fg.label[i] === main ? 1 : 0;
  // background not reachable from the edge is an opening through the subject
  const bg = regions(out, w, h, 0);
  const area = fg.sizes[main];
  const minHole = Math.max(12, area * 0.003);
  const holes: Mask[] = [];
  bg.sizes.forEach((size, id) => {
    if (bg.touches[id]) return;
    const keep = opts.holes !== false && size >= minHole;
    if (!keep) { for (let i = 0; i < out.length; i++) if (bg.label[i] === id) out[i] = 1; return; }
    const hm = new Uint8Array(w * h);
    for (let i = 0; i < hm.length; i++) if (bg.label[i] === id) hm[i] = 1;
    holes.push({ data: hm, width: w, height: h });
  });
  const mask = { data: out, width: w, height: h };
  return { mask, box: maskBox(mask), holes, separation, touchesEdge: fg.touches[main], coverage: area / (w * h) };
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
export function viewBasis(view: string): { right: Vec3; up: Vec3 } {
  const d = VIEW_DIRS[view] ?? VIEW_DIRS.front;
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
export function silhouette(meshes: Array<{ positions: ArrayLike<number>; indices: ArrayLike<number> }>, view: string, size = 256): Silhouette {
  const { right, up } = viewBasis(view);
  const flat: number[][] = meshes.map(({ positions: P }) => {
    const out: number[] = [];
    for (let i = 0; i < P.length; i += 3) {
      out.push(P[i] * right[0] + P[i + 1] * right[1] + P[i + 2] * right[2], P[i] * up[0] + P[i + 1] * up[1] + P[i + 2] * up[2]);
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

export interface Band {
  /** Where the band is, as % of the height from the bottom (rows) or of the width from the left (columns). */
  from: number;
  to: number;
  /** Mean width (rows) or height (columns) in mm, at the model's scale. */
  photo_mm: number;
  model_mm: number;
}

export interface Comparison {
  /** Overlap of the two silhouettes, scaled to the same height and centred: 1 is a perfect match. */
  overlap: number;
  photo_aspect: number;
  model_aspect: number;
  rows: Band[];
  columns: Band[];
  /** The largest differences, in words. */
  differences: string[];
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
  const found: Array<{ size: number; text: string }> = [];
  const pct = (a: number, b: number) => Math.round((100 * (a - b)) / Math.max(b, 1e-6));
  const heightMm = (mb.y1 - mb.y0) * model.mm, widthMm = W * mm;
  // wrong proportions overall come first: they explain the bands
  if (Math.abs(photoAspect / modelAspect - 1) > 0.05) {
    found.push({ size: Infinity, text: `Overall, the photo's subject is ${photoAspect > modelAspect ? 'wider' : 'narrower'} for its height: width ÷ height ${r1(photoAspect * 100) / 100} in the photo, ${r1(modelAspect * 100) / 100} in the model (at this height it would be ${r1(heightMm * photoAspect)} mm wide, not ${r1(heightMm * modelAspect)} mm).` });
  }
  for (const b of rows) {
    const d = b.photo_mm - b.model_mm;
    if (Math.abs(d) < Math.max(0.6, 0.04 * widthMm)) continue;
    const z0 = r1((b.from / 100) * heightMm), z1 = r1((b.to / 100) * heightMm);
    const what = b.model_mm < 0.05 ? 'there is subject in the photo but no model' : b.photo_mm < 0.05 ? 'the model has material the photo does not' : `the photo is ${Math.abs(pct(b.photo_mm, b.model_mm))}% ${d > 0 ? 'wider' : 'narrower'}`;
    found.push({ size: Math.abs(d) / Math.max(1e-6, widthMm), text: `From ${b.from}% to ${b.to}% of the height (about ${z0}–${z1} mm up the model), ${what}: ${b.photo_mm} mm across against ${b.model_mm} mm.` });
  }
  for (const b of columns) {
    const d = b.photo_mm - b.model_mm;
    if (Math.abs(d) < Math.max(0.6, 0.04 * heightMm)) continue;
    const x0 = r1((b.from / 100) * widthMm), x1 = r1((b.to / 100) * widthMm);
    const what = b.model_mm < 0.05 ? 'there is subject in the photo but no model' : b.photo_mm < 0.05 ? 'the model has material the photo does not' : `the photo is ${Math.abs(pct(b.photo_mm, b.model_mm))}% ${d > 0 ? 'taller' : 'shorter'}`;
    found.push({ size: Math.abs(d) / Math.max(1e-6, heightMm), text: `From ${b.from}% to ${b.to}% of the width from the left (about ${x0}–${x1} mm across), ${what}: ${b.photo_mm} mm tall against ${b.model_mm} mm.` });
  }
  found.sort((a, b) => b.size - a.size);
  return {
    overlap: either ? both / either : 0,
    photo_aspect: Math.round(photoAspect * 1000) / 1000,
    model_aspect: Math.round(modelAspect * 1000) / 1000,
    rows, columns,
    differences: found.slice(0, 5).map((f) => f.text),
  };
}
