/**
 * Splitting a picture's subject into its parts, so a replica can give each part
 * its own depth instead of being one flat cut-out: parts of one colour (a white
 * suppressor, a teal body, a black magazine) are told apart, a part held on by
 * something thin (a stock on struts) is split from it at the thin place, and each
 * part is described by how it looks: round (shaded across its width, like a
 * barrel), flat (a plate or block), or a thin bar (a strut, rail or handle).
 * Pure: pixels in, pixel measurements out.
 */
import type { Vec2 } from '../core/types';
import { maskBox, morph, regions, traceOutline, type Box, type Mask, type Pixels } from './vision';
import { cleanFitted, resample, type FittedLine } from './shapefit';

export type PartLook = 'round' | 'flat' | 'bar';

export interface PicturePart {
  /** 1 for the largest, then by size. */
  n: number;
  mask: Mask;
  box: Box;
  area: number;
  /** Its average colour, as #rrggbb. */
  colour: string;
  look: PartLook;
  /** Its outline (pixels, y down), corners kept, and the openings through it. */
  edge: FittedLine;
  holes: FittedLine[];
  /** Its length and width along and across its main direction, and that direction in degrees (0 = across the picture). */
  long: number;
  short: number;
  angle: number;
  /** round: which way it runs, where its axis lies across it, where it starts and ends along it, and its [radius, distance along] profile. */
  axis?: 'horizontal' | 'vertical';
  axisAt?: number;
  from?: number;
  to?: number;
  profile?: Vec2[];
  /** bar: its centre line and thickness. */
  line?: Vec2[];
  thickness?: number;
  /** How much lighter or darker it gets across its width (CIE L*, 0–100): high for a round part. */
  shading: number;
  /** round and bar: the share of it that the round shape or rod covers seen from the side (bumps on one side are left out). */
  covered?: number;
  /** round: the share of the round shape's side view that would stick out of the subject. */
  spill?: number;
  /** Its average thickness (area over length), and the point deepest inside it, for a label. */
  thick: number;
  inner: Vec2;
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

function lab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = lin(r), G = lin(g), B = lin(b);
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X), fy = f(Y), fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');

/**
 * Groups the subject's colours, lightness counting half (shading changes it), and
 * merges groups that are close. Returns each pixel's group, -1 outside.
 */
function colourGroups(px: Pixels, inMask: Int32Array, feats: Float32Array): Int32Array {
  const n = inMask.length;
  const label = new Int32Array(px.width * px.height).fill(-1);
  if (!n) return label;
  const step = Math.max(1, Math.floor(n / 20000));
  const sample: number[] = [];
  for (let k = 0; k < n; k += step) sample.push(k);
  const d2 = (k: number, c: number[]) => (feats[3 * k] - c[0]) ** 2 + (feats[3 * k + 1] - c[1]) ** 2 + (feats[3 * k + 2] - c[2]) ** 2;
  // the first centre the average, then each next the colour farthest from them all
  const mean = [0, 0, 0];
  for (const k of sample) for (let j = 0; j < 3; j++) mean[j] += feats[3 * k + j] / sample.length;
  let centres: number[][] = [mean];
  const far = sample.map((k) => d2(k, mean));
  while (centres.length < 6) {
    let best = -1, at = -1;
    far.forEach((v, i) => { if (v > best) { best = v; at = i; } });
    if (best < 15 * 15) break;
    const k = sample[at];
    const c = [feats[3 * k], feats[3 * k + 1], feats[3 * k + 2]];
    centres.push(c);
    sample.forEach((kk, i) => { far[i] = Math.min(far[i], d2(kk, c)); });
  }
  const assign = (cs: number[][]) => {
    const out = new Int32Array(n);
    for (let k = 0; k < n; k++) {
      let b = 0, bd = Infinity;
      cs.forEach((c, j) => { const v = d2(k, c); if (v < bd) { bd = v; b = j; } });
      out[k] = b;
    }
    return out;
  };
  let lab_ = assign(centres);
  for (let it = 0; it < 10; it++) {
    const sum = centres.map(() => [0, 0, 0, 0]);
    for (let k = 0; k < n; k++) { const s = sum[lab_[k]]; s[0] += feats[3 * k]; s[1] += feats[3 * k + 1]; s[2] += feats[3 * k + 2]; s[3]++; }
    centres = centres.map((c, j) => (sum[j][3] ? [sum[j][0] / sum[j][3], sum[j][1] / sum[j][3], sum[j][2] / sum[j][3]] : c));
    // close groups are one colour; a group of hardly any pixels is noise
    let merged = true;
    while (merged && centres.length > 1) {
      merged = false;
      const counts = centres.map(() => 0);
      for (let k = 0; k < n; k++) counts[lab_[k]]++;
      outer: for (let a = 0; a < centres.length; a++) {
        for (let b = a + 1; b < centres.length; b++) {
          const dist = Math.sqrt((centres[a][0] - centres[b][0]) ** 2 + (centres[a][1] - centres[b][1]) ** 2 + (centres[a][2] - centres[b][2]) ** 2);
          if (dist < 16 || counts[b] < 0.01 * n || counts[a] < 0.01 * n) {
            const keep = counts[a] >= counts[b] ? a : b, drop = keep === a ? b : a;
            const t = counts[keep] + counts[drop] || 1;
            centres[keep] = centres[keep].map((v, j) => (v * counts[keep] + centres[drop][j] * counts[drop]) / t);
            centres.splice(drop, 1);
            merged = true;
            break outer;
          }
        }
      }
      if (merged) lab_ = assign(centres);
    }
    lab_ = assign(centres);
  }
  for (let k = 0; k < n; k++) label[inMask[k]] = lab_[k];
  return label;
}

// ---------------------------------------------------------------------------
// Regions
// ---------------------------------------------------------------------------

/** Each pixel takes the label most common round it (radius r), inside the subject. */
function majority(label: Int32Array, w: number, h: number, r: number, groups: number): Int32Array {
  const out = label.slice();
  const count = new Int32Array(groups);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (label[i] < 0) continue;
      count.fill(0);
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const l = label[yy * w + xx];
          if (l >= 0) count[l]++;
        }
      }
      let best = label[i], bv = count[label[i]];
      for (let g = 0; g < groups; g++) if (count[g] > bv) { bv = count[g]; best = g; }
      out[i] = best;
    }
  }
  return out;
}

/** Connected regions of equal label (4-connected), as a region id per pixel and each region's size. */
function labelRegions(label: Int32Array, w: number, h: number): { id: Int32Array; size: number[]; group: number[] } {
  const id = new Int32Array(label.length).fill(-1);
  const size: number[] = [], group: number[] = [];
  const stack: number[] = [];
  for (let s = 0; s < label.length; s++) {
    if (label[s] < 0 || id[s] >= 0) continue;
    const r = size.length;
    let count = 0;
    id[s] = r;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop()!;
      count++;
      const x = i % w;
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j < 0 || j >= label.length || id[j] >= 0 || label[j] !== label[s]) continue;
        id[j] = r;
        stack.push(j);
      }
    }
    size.push(count);
    group.push(label[s]);
  }
  void h;
  return { id, size, group };
}

/**
 * Merges every region smaller than `min` into the neighbour it shares the most
 * edge with, smallest first, until none is left (or it has no neighbour).
 */
function absorbSmall(id: Int32Array, size: number[], w: number, min: number): number {
  const n = id.length;
  // each region's pixels, so a merge looks only at the region merged
  const lists = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = id[i];
    if (r < 0) continue;
    let l = lists.get(r);
    if (!l) lists.set(r, (l = []));
    l.push(i);
  }
  const alone = new Set<number>();
  let merges = 0;
  for (;;) {
    let small = -1, smallest = Infinity;
    for (const [r, l] of lists) if (l.length < min && l.length < smallest && !alone.has(r)) { small = r; smallest = l.length; }
    if (small < 0) return merges;
    const cells = lists.get(small)!;
    const shared = new Map<number, number>();
    for (const i of cells) {
      const x = i % w;
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j < 0 || j >= n) continue;
        const o = id[j];
        if (o >= 0 && o !== small) shared.set(o, (shared.get(o) ?? 0) + 1);
      }
    }
    let into = -1, most = 0;
    for (const [o, c] of shared) if (c > most) { most = c; into = o; }
    if (into < 0) { alone.add(small); continue; } // on its own: kept as it is
    const target = lists.get(into)!;
    for (const i of cells) { id[i] = into; target.push(i); }
    lists.delete(small);
    size[into] = (size[into] ?? 0) + cells.length;
    size[small] = 0;
    merges++;
  }
}

// ---------------------------------------------------------------------------
// Measuring a part
// ---------------------------------------------------------------------------

/** Main direction and extents of a set of pixels. */
function principal(cells: number[], w: number) {
  let mx = 0, my = 0;
  for (const i of cells) { mx += (i % w) + 0.5; my += ((i / w) | 0) + 0.5; }
  mx /= cells.length; my /= cells.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const i of cells) { const dx = (i % w) + 0.5 - mx, dy = ((i / w) | 0) + 0.5 - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const ux = Math.cos(a), uy = Math.sin(a);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const i of cells) {
    const dx = (i % w) + 0.5 - mx, dy = ((i / w) | 0) + 0.5 - my;
    const u = dx * ux + dy * uy, v = -dx * uy + dy * ux;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  return { mx, my, ux, uy, angle: (a * 180) / Math.PI, long: u1 - u0 + 1, short: v1 - v0 + 1, u0, u1 };
}

/**
 * How much the lightness changes across a horizontal or vertical part's width,
 * slice by slice: a fitted curve's rise and fall, averaged (CIE L*).
 */
function shadingAcross(cells: Set<number>, Lmap: Float32Array, w: number, box: Box, horizontal: boolean): number {
  let total = 0, slices = 0;
  const a0 = horizontal ? box.x0 : box.y0, a1 = horizontal ? box.x1 : box.y1;
  const b0 = horizontal ? box.y0 : box.x0, b1 = horizontal ? box.y1 : box.x1;
  for (let a = a0; a < a1; a++) {
    const vals: Array<[number, number]> = [];
    for (let b = b0; b < b1; b++) {
      const i = horizontal ? b * w + a : a * w + b;
      if (cells.has(i)) vals.push([b, Lmap[i]]);
    }
    if (vals.length < 6) continue;
    const lo = vals[0][0], hi = vals[vals.length - 1][0];
    // a straight line and a bend through the lightness across: their rise and fall
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
    for (const [b, L] of vals) {
      const u = (2 * (b - lo)) / Math.max(1, hi - lo) - 1;
      s0++; s1 += u; s2 += u * u; s3 += u * u * u; s4 += u ** 4; t0 += L; t1 += u * L; t2 += u * u * L;
    }
    // solve the 3×3 normal equations for L = c0 + c1 u + c2 u²
    const M = [[s0, s1, s2], [s1, s2, s3], [s2, s3, s4]], v = [t0, t1, t2];
    const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(M);
    if (Math.abs(D) < 1e-9) continue;
    const c = [0, 1, 2].map((k) => det(M.map((row, r) => row.map((x, j) => (j === k ? v[r] : x)))) / D);
    const f = (u: number) => c[0] + c[1] * u + c[2] * u * u;
    const pts = [-1, -0.5, 0, 0.5, 1].map(f);
    total += Math.max(...pts) - Math.min(...pts);
    slices++;
  }
  return slices ? total / slices : 0;
}

/**
 * Splits the subject (its mask, openings already cut out) into parts. `most`
 * caps the points in each part's outline.
 */
export function splitParts(px: Pixels, subject: Mask, opts: { most?: number; tol?: number } = {}): PicturePart[] {
  // how finely outlines follow the picture: 1 at medium detail, coarser at low, finer at high
  const fine = (opts.tol ?? 0.35) / 0.35;
  const { width: w, height: h, data } = px;
  const N = w * h;
  const inMaskList: number[] = [];
  for (let i = 0; i < N; i++) if (subject.data[i]) inMaskList.push(i);
  const inMask = Int32Array.from(inMaskList);
  const total = inMask.length;
  if (total < 30) return [];
  const sb = maskBox(subject);
  const size = Math.max(sb.x1 - sb.x0, sb.y1 - sb.y0);
  // colour, lightness counting half
  const feats = new Float32Array(3 * total);
  const Lmap = new Float32Array(N), Amap = new Float32Array(N), Bmap = new Float32Array(N);
  for (let k = 0; k < total; k++) {
    const i = inMask[k], j = i * 4;
    const [L, a, b] = lab(data[j], data[j + 1], data[j + 2]);
    feats[3 * k] = 0.5 * L; feats[3 * k + 1] = a; feats[3 * k + 2] = b;
    Lmap[i] = L; Amap[i] = a; Bmap[i] = b;
  }
  let label = colourGroups(px, inMask, feats);
  let groups = 0;
  for (let i = 0; i < label.length; i++) if (label[i] >= groups) groups = label[i] + 1;
  // speckles and patterns (camouflage, texture) go to the colour round them
  const rs = Math.max(1, Math.min(4, Math.round(size / 120)));
  label = majority(majority(label, w, h, rs, groups), w, h, rs, groups);
  let { id, size: rsize } = labelRegions(label, w, h);
  absorbSmall(id, rsize, w, Math.max(25, 0.015 * total));
  // two regions that meet without an edge, only a gradual change, are one part
  // in light and shade (the lit top and shaded underside of a barrel)
  {
    const pair = new Map<string, [number, number]>();
    const de = (p: number, q: number) => Math.hypot(Lmap[p] - Lmap[q], Amap[p] - Amap[q], Bmap[p] - Bmap[q]);
    for (let i = 0; i < N; i++) {
      const a = id[i];
      if (a < 0) continue;
      const x = i % w;
      for (const [d, ok] of [[1, x < w - 2], [w, i + 2 * w < N]] as Array<[number, boolean]>) {
        const j = i + d;
        if (!ok || id[j] < 0 || id[j] === a) continue;
        // a pixel either side, one step back from the line between them
        const p = i - d >= 0 && id[i - d] === a ? i - d : i, q = id[j + d] === id[j] ? j + d : j;
        const key = a < id[j] ? `${a},${id[j]}` : `${id[j]},${a}`;
        const e = pair.get(key) ?? [0, 0];
        e[0] += de(p, q); e[1]++;
        pair.set(key, e);
      }
    }
    const root = new Map<number, number>();
    const find = (r: number): number => { let x = r; while (root.has(x) && root.get(x) !== x) x = root.get(x)!; return x; };
    [...pair.entries()].map(([k, [sum, c]]) => ({ k, mean: sum / c, c })).sort((u, v) => u.mean - v.mean).forEach(({ k, mean, c }) => {
      if (mean >= 11 || c < 4) return;
      const [a, b] = k.split(',').map(Number);
      const ra = find(a), rb = find(b);
      if (ra !== rb) root.set(rb, ra);
    });
    for (let i = 0; i < N; i++) if (id[i] >= 0) id[i] = find(id[i]);
  }
  // split each region where it is thin: what an opening keeps are its solid parts,
  // what it takes away, if long and thin, is a bar of its own
  const ro = Math.max(2, Math.round(0.012 * size));
  let next = 0;
  for (let i = 0; i < N; i++) if (id[i] >= next) next = id[i] + 1;
  const regionIds = [...new Set(Array.from(id).filter((v) => v >= 0))];
  for (const rid of regionIds) {
    const m = new Uint8Array(N);
    let count = 0;
    for (let i = 0; i < N; i++) if (id[i] === rid) { m[i] = 1; count++; }
    if (count < 4 * ro * ro) continue;
    let core = morph(morph(m, w, h, ro, false), w, h, ro, true);
    for (let i = 0; i < N; i++) core[i] &= m[i];
    const cores = regions(core, w, h, 1);
    const big = cores.sizes.map((s2, k) => (s2 >= Math.max(20, 0.01 * total) ? k : -1)).filter((k) => k >= 0);
    if (!big.length) continue;
    // the solid parts keep their own ids; the first keeps the region's
    const coreId = new Map<number, number>();
    big.forEach((k, j) => coreId.set(k, j === 0 ? rid : next++));
    const rest = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (!m[i]) continue;
      const c = cores.label[i];
      if (c >= 0 && coreId.has(c)) id[i] = coreId.get(c)!;
      else rest[i] = 1;
    }
    // what is left: long thin pieces are bars; the rest joins the solid part beside it
    const left = regions(rest, w, h, 1);
    const buckets: number[][] = left.sizes.map(() => []);
    for (let i = 0; i < N; i++) if (left.label[i] >= 0) buckets[left.label[i]].push(i);
    buckets.forEach((cells) => {
      const s2 = cells.length;
      const p = principal(cells, w);
      const thick = s2 / Math.max(1, p.long);
      const isBar = p.long >= 5 * thick && p.long >= 0.06 * size && s2 >= 12;
      const newId = isBar ? next++ : -2;
      for (const i of cells) id[i] = newId;
    });
    // pixels still unassigned take the nearest assigned neighbour, ring by ring
    let pending = true;
    while (pending) {
      pending = false;
      const upd: Array<[number, number]> = [];
      for (let i = 0; i < N; i++) {
        if (id[i] !== -2) continue;
        const x = i % w;
        for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
          if (j >= 0 && j < N && id[j] >= 0) { upd.push([i, id[j]]); break; }
        }
      }
      for (const [i, v] of upd) { id[i] = v; pending = true; }
      if (!upd.length) for (let i = 0; i < N; i++) if (id[i] === -2) id[i] = rid;
    }
  }
  // tidy up: tiny parts into their neighbours, and at most 12 parts
  const sizes = new Array(next).fill(0);
  for (let i = 0; i < N; i++) if (id[i] >= 0) sizes[id[i]]++;
  absorbSmall(id, sizes, w, Math.max(16, 0.004 * total));
  for (;;) {
    const live = sizes.filter((s2) => s2 > 0).sort((a, b) => a - b);
    if (live.length <= 12) break;
    // the smallest that has a neighbour to join
    let merged = 0;
    for (const s2 of live) if ((merged = absorbSmall(id, sizes, w, s2 + 1))) break;
    if (!merged) break;
  }
  // each part's pieces: the largest is the part, the rest joins a neighbour
  const ids = [...new Set(Array.from(id).filter((v) => v >= 0))];
  for (const pid of ids) {
    const m = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (id[i] === pid) m[i] = 1;
    const comp = regions(m, w, h, 1);
    if (comp.sizes.length < 2) continue;
    const keep = comp.sizes.indexOf(Math.max(...comp.sizes));
    comp.sizes.forEach((_, k) => {
      if (k === keep) return;
      const nid = next++;
      for (let i = 0; i < N; i++) if (comp.label[i] === k) id[i] = nid;
      sizes[nid] = comp.sizes[k];
    });
  }
  const sizes2 = new Array(next).fill(0);
  for (let i = 0; i < N; i++) if (id[i] >= 0) sizes2[id[i]]++;
  absorbSmall(id, sizes2, w, Math.max(16, 0.004 * total));

  // describe each part
  const parts: PicturePart[] = [];
  const final = [...new Set(Array.from(id).filter((v) => v >= 0))];
  for (const pid of final) {
    const cells: number[] = [];
    const m = new Uint8Array(N);
    let sr = 0, sg = 0, sbb = 0;
    for (let i = 0; i < N; i++) if (id[i] === pid) { cells.push(i); m[i] = 1; sr += data[i * 4]; sg += data[i * 4 + 1]; sbb += data[i * 4 + 2]; }
    if (cells.length < 8) continue;
    const mask = { data: m, width: w, height: h };
    const box = maskBox(mask);
    const p = principal(cells, w);
    const colour = `#${hex(sr / cells.length)}${hex(sg / cells.length)}${hex(sbb / cells.length)}`;
    // the outline as clean lines and arcs, a little over into the parts round it so
    // neighbours meet without a gap once each is straightened its own way
    const side = Math.max(box.x1 - box.x0, box.y1 - box.y0);
    const ct = Math.max(0.6, Math.min(3.5, 0.012 * side * fine));
    const reachOut = Math.max(1, Math.round(ct / 2));
    const grown = morph(m, w, h, reachOut, true);
    for (let i = 0; i < N; i++) grown[i] = m[i] || (grown[i] && subject.data[i]) ? 1 : 0;
    const edge = cleanFitted(traceOutline({ data: grown, width: w, height: h }), { closed: true, tol: ct });
    // openings through this part that are background, not another part
    const holes: FittedLine[] = [];
    const bgr = regions(m, w, h, 0);
    bgr.sizes.forEach((s2, k) => {
      if (bgr.touches[k] || s2 < Math.max(12, 0.003 * cells.length)) return;
      let outside = 0;
      const hm = new Uint8Array(N);
      for (let i = 0; i < N; i++) if (bgr.label[i] === k) { hm[i] = 1; if (!subject.data[i]) outside++; }
      if (outside < 0.8 * s2) return;
      holes.push(cleanFitted(traceOutline({ data: hm, width: w, height: h }), { closed: true, tol: Math.min(ct, Math.max(0.6, 0.03 * Math.sqrt(s2) * fine)) }));
    });
    const thick = cells.length / Math.max(1, p.long);
    const ang = ((p.angle % 180) + 180) % 180;
    const horizontal = ang < 12 || ang > 168, vertical = Math.abs(ang - 90) < 12;
    const set = new Set(cells);
    const shading = horizontal || vertical ? shadingAcross(set, Lmap, w, box, horizontal) : 0;
    let look: PartLook = 'flat';
    const part: PicturePart = { n: 0, mask, box, area: cells.length, colour, look, edge, holes, long: p.long, short: p.short, angle: p.angle, shading, thick, inner: deepest(m, w, box) };
    if (p.long >= 5 * thick && thick <= Math.max(4, 0.05 * size)) {
      // its centre line: the middle of it, step by step along its length
      const stepLen = Math.max(2, thick);
      const bins = new Map<number, [number, number, number]>();
      for (const i of cells) {
        const x = (i % w) + 0.5, y = ((i / w) | 0) + 0.5;
        const u = (x - p.mx) * p.ux + (y - p.my) * p.uy;
        const b = Math.floor((u - p.u0) / stepLen);
        const e = bins.get(b) ?? [0, 0, 0];
        e[0] += x; e[1] += y; e[2]++;
        bins.set(b, e);
      }
      const line = [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => [e[0] / e[2], e[1] / e[2]] as Vec2);
      // each end carried out to the bar's real end: the steps' middles stop short of it
      if (line.length >= 2) {
        const along = ([x, y]: Vec2) => (x - p.mx) * p.ux + (y - p.my) * p.uy;
        const reach = (end: Vec2, next: Vec2, to: number) => {
          const dx = end[0] - next[0], dy = end[1] - next[1], L = Math.hypot(dx, dy) || 1;
          const per = Math.abs((dx * p.ux + dy * p.uy) / L);
          const d = Math.abs(along(end) - to) / Math.max(0.3, per);
          return [end[0] + (dx / L) * d, end[1] + (dy / L) * d] as Vec2;
        };
        const n = line.length;
        line[0] = reach(line[0], line[1], p.u0 - 0.5);
        line[n - 1] = reach(line[n - 1], line[n - 2], p.u1 + 0.5);
      }
      // a bar is about as thick all along: a paddle or a club that widens is flat
      const widths = [...bins.values()].map((e) => e[2] / stepLen).sort((a, b) => a - b);
      const even = widths.length < 3 || widths[Math.floor(0.9 * (widths.length - 1))] <= 1.6 * widths[widths.length >> 1];
      // a bar's middle runs inside it: a ring or a hook's middle does not, and it stays flat
      if (line.length >= 2 && even && insideShare(line, m, w, h) >= 0.85) {
        const simple = simplify(line, 0.8);
        // a rod as thick as it is on average must not stick out where it narrows
        if (barSpill(simple, thick / 2, subject.data, w, h) <= 0.06) {
          look = 'bar';
          part.line = simple;
          part.thickness = thick;
          part.covered = barCover(cells, simple, thick / 2, w);
        }
      }
    }
    if (look === 'flat' && (horizontal || vertical) && p.long >= 1.8 * p.short && shading >= 20) {
      look = 'round';
      // the [radius, along] profile about its axis, which lies along the middle
      const a0 = horizontal ? box.x0 : box.y1 - 1, a1 = horizontal ? box.x1 - 1 : box.y0;
      const rows: Array<[number, number, number]> = [];
      const dir = horizontal ? 1 : -1;
      for (let a = a0; dir > 0 ? a <= a1 : a >= a1; a += dir) {
        let lo = Infinity, hi = -Infinity;
        if (horizontal) { for (let y = box.y0; y < box.y1; y++) if (m[y * w + a]) { lo = Math.min(lo, y); hi = Math.max(hi, y + 1); } }
        else { for (let x = box.x0; x < box.x1; x++) if (m[a * w + x]) { lo = Math.min(lo, x); hi = Math.max(hi, x + 1); } }
        if (hi > lo) rows.push([a, lo, hi]);
      }
      const mids = rows.map((q) => (q[1] + q[2]) / 2).sort((u, v) => u - v);
      const axisAt = mids[mids.length >> 1];
      const start = horizontal ? box.x0 : box.y1;
      // the radius on the axis's nearer side, so the round shape never reaches past the part
      // where one side sticks out further (a flare, a lug): the outline fin carries that
      const radAt = (lo: number, hi: number) => Math.max(0.5, Math.min(axisAt - lo, hi - axisAt));
      const prof = rows.map(([a, lo, hi]) => [radAt(lo, hi), horizontal ? a + 0.5 - start : start - (a + 0.5)] as Vec2);
      // the profile as clean lines and arcs: steps square, straight lengths straight
      const widest = Math.max(...prof.map((q) => q[0]));
      const fitted = cleanFitted(prof, { closed: false, tol: Math.max(0.4, Math.min(1.5, 0.02 * widest * fine)) }).points;
      // ends square to the axis, at the part's ends
      const along = horizontal ? box.x1 - box.x0 : box.y1 - box.y0;
      part.profile = ([[fitted[0][0], 0], ...fitted, [fitted[fitted.length - 1][0], along]] as Vec2[]).filter((q, k, arr) => k === 0 || q[1] > arr[k - 1][1] + 1e-6 || q[0] !== arr[k - 1][0]);
      part.axis = horizontal ? 'horizontal' : 'vertical';
      part.axisAt = axisAt;
      // how much of it a round shape about that axis covers seen from the side, and how much of that shape would stick out of the subject
      let inBand = 0, band = 0, off = 0;
      for (const [a, lo, hi] of rows) {
        const rad = radAt(lo, hi);
        const top = Math.max(lo, axisAt - rad), bottom = Math.min(hi, axisAt + rad);
        inBand += Math.max(0, bottom - top);
        for (let b = Math.floor(axisAt - rad + 0.5); b < axisAt + rad - 0.5; b++) {
          band++;
          const i = horizontal ? b * w + a : a * w + b;
          if (b < 0 || b >= (horizontal ? h : w) || !subject.data[i]) off++;
        }
      }
      part.covered = inBand / cells.length;
      part.spill = band ? off / band : 0;
      // lopsided (a paddle, a hook): a round shape would stick out on one side, so it stays flat
      if (part.spill > 0.06) {
        look = 'flat';
        for (const k of ['profile', 'axis', 'axisAt', 'from', 'to', 'covered'] as const) delete part[k];
      }
      part.from = horizontal ? box.x0 : box.y1;
      part.to = horizontal ? box.x1 : box.y0;
    }
    part.look = look;
    parts.push(part);
  }
  parts.sort((a, b) => b.area - a.area).forEach((p, k) => { p.n = k + 1; });
  return parts;
}

/** The pixel farthest from the mask's edge (a two-pass chamfer distance), as its centre. */
function deepest(m: Uint8Array, w: number, box: Box): Vec2 {
  const bw = box.x1 - box.x0 + 2, bh = box.y1 - box.y0 + 2;
  const d = new Float32Array(bw * bh);
  const at = (x: number, y: number) => (y - 1 + box.y0) * w + (x - 1 + box.x0);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const inside = x > 0 && y > 0 && x < bw - 1 && y < bh - 1 && m[at(x, y)];
    d[y * bw + x] = inside ? 1e9 : 0;
  }
  const D = Math.SQRT2;
  for (let y = 1; y < bh; y++) for (let x = 1; x < bw - 1; x++) {
    const i = y * bw + x;
    if (d[i]) d[i] = Math.min(d[i], d[i - 1] + 1, d[i - bw] + 1, d[i - bw - 1] + D, d[i - bw + 1] + D);
  }
  let best = 0, bx = 0, by = 0;
  for (let y = bh - 2; y >= 0; y--) for (let x = bw - 2; x >= 1; x--) {
    const i = y * bw + x;
    if (!d[i]) continue;
    d[i] = Math.min(d[i], d[i + 1] + 1, d[i + bw] + 1, d[i + bw + 1] + D, d[i + bw - 1] + D);
    if (d[i] > best) { best = d[i]; bx = x; by = y; }
  }
  return [bx - 1 + box.x0 + 0.5, by - 1 + box.y0 + 0.5];
}

/** The share of a part's pixels within `half` (plus half a pixel) of a line. */
function barCover(cells: number[], line: Vec2[], half: number, w: number): number {
  const lim = (half + 0.75) ** 2;
  let on = 0;
  for (const i of cells) {
    const x = (i % w) + 0.5, y = ((i / w) | 0) + 0.5;
    for (let k = 1; k < line.length; k++) {
      const [x0, y0] = line[k - 1], [x1, y1] = line[k];
      const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L));
      if ((x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2 <= lim) { on++; break; }
    }
  }
  return cells.length ? on / cells.length : 0;
}

/** The share of a rod's side view (every pixel within `half` of the line) that lies off the subject. */
function barSpill(line: Vec2[], half: number, subject: Uint8Array, w: number, h: number): number {
  const xs = line.map((q) => q[0]), ys = line.map((q) => q[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - half - 1)), x1 = Math.min(w - 1, Math.ceil(Math.max(...xs) + half + 1));
  const y0 = Math.max(0, Math.floor(Math.min(...ys) - half - 1)), y1 = Math.min(h - 1, Math.ceil(Math.max(...ys) + half + 1));
  const lim = half * half;
  let band = 0, off = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      let inBand = false;
      for (let k = 1; k < line.length && !inBand; k++) {
        const [ax, ay] = line[k - 1], [bx, by] = line[k];
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
        inBand = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2 <= lim;
      }
      if (!inBand) continue;
      band++;
      if (!subject[y * w + x]) off++;
    }
  }
  return band ? off / band : 1;
}

/** The share of a line, walked a pixel at a time, that lies on the mask (within a pixel). */
function insideShare(line: Vec2[], m: Uint8Array, w: number, h: number): number {
  let on = 0, all = 0;
  const hit = (x: number, y: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = Math.floor(x) + dx, yy = Math.floor(y) + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h && m[yy * w + xx]) return true;
    }
    return false;
  };
  for (let k = 1; k < line.length; k++) {
    const [x0, y0] = line[k - 1], [x1, y1] = line[k];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let j = 0; j < n; j++) {
      const t = j / n;
      all++;
      if (hit(x0 + t * (x1 - x0), y0 + t * (y1 - y0))) on++;
    }
  }
  return all ? on / all : 0;
}

function simplify(pts: Vec2[], eps: number): Vec2[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1, at = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = pts[i], [x0, y0] = pts[a], [x1, y1] = pts[b];
      const l = Math.hypot(x1 - x0, y1 - y0) || 1;
      const d = Math.abs((y1 - y0) * x - (x1 - x0) * y + x1 * y0 - y1 * x0) / l;
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > eps) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** A part's outline with its corners resampled, for drawing. */
export function partOutline(p: PicturePart): Vec2[] {
  return resample(p.edge.points, true, 2);
}
