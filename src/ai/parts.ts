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
import { cutByShape } from './shape-split';

export type PartLook = 'round' | 'flat' | 'bar';

export type Side = 'up' | 'down' | 'left' | 'right';
/** A band of even shade along one edge of a part: a face at an angle to the main one. */
export interface Band {
  /** How wide it is, in pixels, measured in from the edge (or from the band outside it). */
  px: number;
  /** Its lightness (CIE L*) less the main face's. */
  step: number;
  /** flat: one even shade (a bevel, or a top or end seen at an angle); ramp: shading off gradually (a rounded edge). */
  kind: 'flat' | 'ramp';
}
export interface PartBands {
  /** Which way across the part its bands run: up and down for a part lying along the picture, left and right for one standing up. */
  across: 'up-down' | 'left-right';
  /** How far across it is where it is its usual width, in pixels. */
  extent: number;
  /** Where it usually starts and ends across, in pixels from the picture's top or left edge. */
  span: [number, number];
  /** The bands from each edge in to the main face; an end's only where a picture taken at an angle shows it. */
  sides: Partial<Record<Side, Band[]>>;
  /** Lightness across it, [0 at its up or left edge to 1 at the other, L* less the main face's], for a plot. */
  profile: Vec2[];
  /** Where the bands start and end across it (0 to 1). */
  cuts: number[];
  /** How closely even bands follow that lightness, and a smooth curve (mean square L*; lower is closer). */
  fitBands: number;
  fitSmooth: number;
  /** How much of the change in shade across it happens in a few sharp steps (1: all of it, as between flat faces; about 0.5 for a round surface). */
  sharp: number;
  /** How much of it is even in shade (its faces), against shading off. */
  evenShare: number;
  /** How much its shade changes across it, L*. */
  range: number;
  /** Its section from an end a picture taken at an angle shows: [across in pixels from its up or left edge, depth there in pixels]. */
  endSection?: Vec2[];
}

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
  /** round: flat sides round it (a hexagonal or octagonal bar), from bands of even shading across it; absent for a round one. */
  sides?: number;
  /** round with flat sides: a flat faces the viewer (true) or a corner does (false). */
  faceOn?: boolean;
  /** round and bar: the share of it that the round shape or rod covers seen from the side (bumps on one side are left out). */
  covered?: number;
  /** round: the share of the round shape's side view that would stick out of the subject. */
  spill?: number;
  /** Grooves, slots and ribs seen on it as thin dark lines (straight, and repeated or long), in pixels. */
  grooves?: Groove[];
  /** Pockets and slots seen on its face: dark patches inside it (not openings: the background does not show through), as outlines in pixels. */
  recesses?: FittedLine[];
  /** Bands of even shade along its edges: faces at an angle (bevels, rounded edges, and in a picture taken at an angle the top, side or end it shows). */
  bands?: PartBands;
  /** A bar with flat faces round it (an octagonal tube), told from its bands: as deep as it is across. */
  prism?: boolean;
  /** How deep it is front to back, in pixels, read from the top, side or end a picture taken at an angle shows. */
  depthSeen?: number;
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
 * What stays of a part when each of its pixels must have the whole of a line
 * through it (dx, dy long, centred on it) inside `within`: the part with what
 * it shows of its depth at an angle (an end, its top) taken off its outer edge.
 * Where it meets another part (inside `within`) nothing is taken.
 */
export function erodeAlong(part: Uint8Array, within: Uint8Array, w: number, h: number, dx: number, dy: number): Uint8Array {
  const out = part.slice();
  const n = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
  if (n < 1) return out;
  for (let k = 0; k <= n; k++) {
    const ox = Math.round(-dx / 2 + (dx * k) / n), oy = Math.round(-dy / 2 + (dy * k) / n);
    if (!ox && !oy) continue;
    for (let y = 0; y < h; y++) {
      const yy = y + oy;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!out[i]) continue;
        const xx = x + ox;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h || !within[yy * w + xx]) out[i] = 0;
      }
    }
  }
  return out;
}

/**
 * A part given a new, smaller mask (its largest piece): its outline, box and
 * sizes measured again; openings kept where they still fall inside it. null
 * when hardly anything is left.
 */
export function reshapePart(p: PicturePart, m: Uint8Array, w: number, h: number, fine = 1): PicturePart | null {
  const comp = regions(m, w, h, 1);
  if (!comp.sizes.length) return null;
  const k = comp.sizes.indexOf(Math.max(...comp.sizes));
  const mm = new Uint8Array(m.length), cells: number[] = [];
  for (let i = 0; i < m.length; i++) if (comp.label[i] === k) { mm[i] = 1; cells.push(i); }
  if (cells.length < Math.max(8, 0.15 * p.area)) return null;
  const mask = { data: mm, width: w, height: h };
  const box = maskBox(mask);
  const side = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  const edge = cleanFitted(traceOutline(mask), { closed: true, tol: Math.max(0.6, Math.min(3.5, 0.012 * side * fine)) });
  const pr = principal(cells, w);
  const holes = p.holes.filter((hl) => {
    const c = hl.points.reduce((acc, q) => [acc[0] + q[0] / hl.points.length, acc[1] + q[1] / hl.points.length], [0, 0]);
    const xi = Math.floor(c[0]), yi = Math.floor(c[1]);
    // still surrounded by the part: solid a little way out on both sides
    let solid = 0;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      for (let d = 1; d < side; d++) { const x = xi + dx * d, y = yi + dy * d; if (x < 0 || y < 0 || x >= w || y >= h) break; if (mm[y * w + x]) { solid++; break; } }
    }
    return solid === 4;
  });
  return { ...p, mask, box, area: cells.length, edge, holes, long: pr.long, short: pr.short, angle: pr.angle, thick: cells.length / Math.max(1, pr.long), inner: deepest(mm, w, box) };
}

/**
 * Splits the subject (its mask, openings already cut out) into parts. `most`
 * caps the points in each part's outline.
 */
export function splitParts(px: Pixels, subject: Mask, opts: { most?: number; tol?: number; join?: number[][]; byShape?: boolean; view?: Vec2 } = {}): PicturePart[] {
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
  // faces of one piece in light and shade: a band of the same colour, only darker
  // or lighter, along a bigger region (the side of a grip turned from the light,
  // the top of a body seen from above) is a face of that region, not a part
  {
    const st = new Map<number, { cells: number[]; L: number; a: number; b: number }>();
    for (let i = 0; i < N; i++) {
      const r0 = id[i];
      if (r0 < 0) continue;
      let e = st.get(r0);
      if (!e) st.set(r0, (e = { cells: [], L: 0, a: 0, b: 0 }));
      e.cells.push(i); e.L += Lmap[i]; e.a += Amap[i]; e.b += Bmap[i];
    }
    const shared = new Map<string, number>();
    for (let i = 0; i < N; i++) {
      const r0 = id[i];
      if (r0 < 0) continue;
      const x = i % w;
      for (const j of [x < w - 1 ? i + 1 : -1, i + w < N ? i + w : -1]) {
        if (j < 0 || id[j] < 0 || id[j] === r0) continue;
        const key = r0 < id[j] ? `${r0},${id[j]}` : `${id[j]},${r0}`;
        shared.set(key, (shared.get(key) ?? 0) + 1);
      }
    }
    const into = new Map<number, number>();
    const rootOf = (r0: number) => { let x = r0; while (into.has(x)) x = into.get(x)!; return x; };
    const bySize = [...st.entries()].sort((u, v) => u[1].cells.length - v[1].cells.length);
    for (const [rid, e] of bySize) {
      const n0 = e.cells.length;
      if (n0 < 12) continue;
      const pr = principal(e.cells, w);
      const thick = n0 / Math.max(1, pr.long);
      if (pr.long < 2.5 * thick) continue;
      const mL = e.L / n0, ma = e.a / n0, mb = e.b / n0;
      let best = -1, most = 0;
      for (const [key, c] of shared) {
        const [u, v] = key.split(',').map(Number);
        if (u !== rid && v !== rid) continue;
        const o = rootOf(u === rid ? v : u);
        if (o === rid) continue;
        const q = st.get(o)!;
        const nq = q.cells.length;
        if (nq < 2 * n0) continue;
        const qL = q.L / nq, qa = q.a / nq, qb = q.b / nq;
        if (Math.hypot(ma - qa, mb - qb) >= 5) continue;
        if (Math.min(mL, qL) < 0.4 * Math.max(mL, qL)) continue;
        if (c > most) { most = c; best = o; }
      }
      if (best < 0 || most < 0.5 * pr.long) continue;
      const q = st.get(best)!;
      for (const i of e.cells) { id[i] = best; q.cells.push(i); }
      q.L += e.L; q.a += e.a; q.b += e.b;
      into.set(rid, best);
      st.delete(rid);
    }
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
  // pieces of one colour told apart by their shape: a short cut from an inside
  // corner of the outline where it narrows, likelier along a seam or crease
  if (opts.byShape !== false) {
    const minPiece = Math.max(80, 0.025 * total);
    const rids = [...new Set(Array.from(id).filter((v) => v >= 0))];
    for (const rid of rids) {
      const m = new Uint8Array(N);
      let count = 0;
      for (let i = 0; i < N; i++) if (id[i] === rid) { m[i] = 1; count++; }
      if (count < 2.5 * minPiece) continue;
      // a round part (long, upright or level, shaded across) stays whole: its steps are its profile
      const roundLooking = (pm: Uint8Array) => {
        const cells: number[] = [];
        for (let i = 0; i < N; i++) if (pm[i]) cells.push(i);
        const pr = principal(cells, w);
        const ang = ((pr.angle % 180) + 180) % 180;
        const horizontal = ang < 12 || ang > 168, vertical = Math.abs(ang - 90) < 12;
        if (!(horizontal || vertical) || pr.long < 2.2 * pr.short) return false;
        const bx = maskBox({ data: pm, width: w, height: h });
        // and nearly even about its middle line: a round shape about it covers almost all of it
        const rows: Array<[number, number, number]> = [];
        const [a0, a1, b0, b1] = horizontal ? [bx.x0, bx.x1, bx.y0, bx.y1] : [bx.y0, bx.y1, bx.x0, bx.x1];
        for (let a = a0; a < a1; a++) {
          let lo = Infinity, hi = -Infinity;
          for (let b = b0; b < b1; b++) if (pm[horizontal ? b * w + a : a * w + b]) { lo = Math.min(lo, b); hi = Math.max(hi, b + 1); }
          if (hi > lo) rows.push([a, lo, hi]);
        }
        const mids = rows.map(([, lo, hi]) => (lo + hi) / 2).sort((u, v) => u - v);
        const axis = mids[mids.length >> 1] ?? 0;
        const covered = rows.reduce((sum, [, lo, hi]) => sum + 2 * Math.max(0, Math.min(axis - lo, hi - axis)), 0) / cells.length;
        if (covered < 0.78 || shadingAcross(new Set(cells), Lmap, w, bx, horizontal) < 20) return false;
        // shaded round, not flat faces in light and shade
        const across = rows.map(([a, lo, hi]) => [a, lo, hi, Math.max(0.5, Math.min(axis - lo, hi - axis))] as [number, number, number, number]);
        return !flatAcross(across, axis, horizontal, pm, Lmap, w);
      };
      const { pieces } = cutByShape(m, w, h, Lmap, minPiece, 6, roundLooking);
      pieces.slice(1).forEach((pm) => { const nid = next++; for (let i = 0; i < N; i++) if (pm[i]) id[i] = nid; });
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
  // a small part darker than the one it lies wholly inside is a pocket or slot in that one's face, not a
  // part of its own (centred in the depth like every part, it would be buried inside it): it joins it,
  // and is found again as a recess
  {
    const sumL = new Float64Array(next), cnt = new Float64Array(next);
    for (let i = 0; i < N; i++) if (id[i] >= 0) { sumL[id[i]] += Lmap[i]; cnt[id[i]]++; }
    const around = new Map<number, Set<number>>();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = id[y * w + x];
      if (a < 0) continue;
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        const b = xx < 0 || yy < 0 || xx >= w || yy >= h ? -1 : id[yy * w + xx];
        if (b === a) continue;
        let set = around.get(a);
        if (!set) around.set(a, (set = new Set()));
        set.add(b);
      }
    }
    for (const [a, nb] of around) {
      if (nb.size !== 1 || nb.has(-1)) continue;
      const q = [...nb][0];
      if (!cnt[a] || !cnt[q] || cnt[a] > 0.08 * cnt[q] || sumL[a] / cnt[a] > sumL[q] / cnt[q] - 18) continue;
      for (let i = 0; i < N; i++) if (id[i] === a) id[i] = q;
    }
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
  const pidOf = new Map<PicturePart, number>();
  const describeAll = (id: Int32Array): PicturePart[] => {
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
    // its bands of even shade across it: the faces at an angle along its edges
    const bands = (horizontal || vertical) && cells.length >= 200 ? readBands(m, box, Lmap, subject.data, w, h, horizontal, opts.view) : null;
    if (bands) part.bands = bands;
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
      if (look === 'round') {
        const across = rows.map(([a, lo, hi]) => [a, lo, hi, radAt(lo, hi)] as [number, number, number, number]);
        const two = twoFaces(across, axisAt, horizontal, m, Lmap, w);
        const even = two === 'block' || flatAcross(across, axisAt, horizontal, m, Lmap, w);
        const f = even ? null : facets(across, axisAt, horizontal, m, Lmap, w);
        if (f) { part.sides = f.sides; part.faceOn = f.faceOn; }
        else if (two || even) {
          // a block turned to show two of its faces, or one face lit evenly: flat
          look = 'flat';
          for (const k of ['profile', 'axis', 'axisAt', 'from', 'to', 'covered', 'spill'] as const) delete part[k];
        } else if (bands && banded(bands)) {
          // even bands with sharp steps between, not a smooth change: flat faces round it (an octagonal
          // tube, a box with its long edges bevelled), as deep as it is across
          look = 'flat';
          part.prism = true;
          for (const k of ['profile', 'axis', 'axisAt', 'from', 'to', 'covered', 'spill'] as const) delete part[k];
        }
      }
    }
    part.look = look;
    if (look !== 'bar') {
      const g = findGrooves(m, box, Lmap, w, p.long);
      if (g.length) part.grooves = g;
    }
    if (opts.view && bands) {
      const d = depthFromBands(bands, opts.view, horizontal);
      if (d) part.depthSeen = d;
    }
    if (look === 'flat') {
      const rc = findRecesses(m, box, Lmap, w, h, cells, fine);
      if (rc.length) part.recesses = rc;
    }
    parts.push(part);
    pidOf.set(part, pid);
  }
  return parts;
  };
  const parts = describeAll(id);
  parts.sort((a, b) => b.area - a.area).forEach((p, k) => { p.n = k + 1; });
  if (!opts.join?.length) return parts;
  // parts joined by number (the facets of one bar split by their shading, say): described again as one,
  // keeping the first number of each group, so the other numbers stay as they were
  const numberOf = new Map<number, number>();
  for (const p of parts) numberOf.set(pidOf.get(p)!, p.n);
  const pidByN = new Map(parts.map((p) => [p.n, pidOf.get(p)!] as const));
  const into = new Map<number, number>();
  for (const group of opts.join) {
    const pids = group.map((n) => pidByN.get(n)).filter((v): v is number => v !== undefined);
    if (pids.length < 2) continue;
    const target = pidByN.get(Math.min(...group.filter((n) => pidByN.has(n))))!;
    for (const q of pids) into.set(q, target);
  }
  if (!into.size) return parts;
  const joined = id.slice();
  for (let i = 0; i < N; i++) { const t = into.get(joined[i]); if (t !== undefined) joined[i] = t; }
  const again = describeAll(joined);
  for (const p of again) p.n = numberOf.get(pidOf.get(p)!) ?? 0;
  return again.sort((a, b) => a.n - b.n);
}

export interface Groove {
  /** Its middle, its length and width (pixels), and which way it runs (degrees, 0 across the picture, 90 down it). */
  at: Vec2;
  length: number;
  width: number;
  angle: number;
}

/**
 * Grooves, slots and ribs on a part, from thin lines darker than the surface on
 * both sides (a black top-hat: a 5 × 5 closing of the lightness, less the
 * lightness). Paint and camouflage make dark marks too, so a mark counts only
 * if it is straight and thin, and either repeats (two or more alike, side by
 * side: ribs, slots, rail notches) or runs a quarter of the part's length.
 * Marks along the part's own edge are left out (they are its outline).
 */
export function findGrooves(m: Uint8Array, box: Box, Lmap: Float32Array, w: number, long: number): Groove[] {
  const x0 = Math.max(0, box.x0 - 1), y0 = Math.max(0, box.y0 - 1);
  const bw = box.x1 - x0 + 1, bh = box.y1 - y0 + 1;
  if (bw < 8 || bh < 8) return [];
  const inside = new Uint8Array(bw * bh), L = new Float32Array(bw * bh);
  let sum = 0, cnt = 0;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const gx = x0 + x, gy = y0 + y;
    if (gx >= w || gy * w + gx >= m.length) continue;
    const i = gy * w + gx;
    if (m[i]) { inside[y * bw + x] = 1; L[y * bw + x] = Lmap[i]; sum += Lmap[i]; cnt++; }
  }
  if (cnt < 40) return [];
  const mean = sum / cnt;
  // outside the part counts as its average lightness, so its own edge is no groove
  for (let k = 0; k < L.length; k++) if (!inside[k]) L[k] = mean;
  /** Largest or smallest value within 2 pixels along x (or y). */
  const pass = (src: Float32Array, alongX: boolean, grow: boolean) => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      let v = grow ? -Infinity : Infinity;
      for (let k = -2; k <= 2; k++) {
        const xx = alongX ? x + k : x, yy = alongX ? y : y + k;
        const q = xx < 0 || yy < 0 || xx >= bw || yy >= bh ? mean : src[yy * bw + xx];
        v = grow ? Math.max(v, q) : Math.min(v, q);
      }
      out[y * bw + x] = v;
    }
    return out;
  };
  // well inside the part: two pixels in from its edge
  const deep = morphSmall(inside, bw, bh, 2);
  // a dark surface shows its grooves less: the step asked for follows its lightness
  const step = Math.max(7, Math.min(14, 0.15 * mean));
  const marks: Groove[] = [];
  const straight: boolean[] = [];
  // level lines and upright ones looked for apart, so a grid of them (ribs between two rails) is not one shape
  for (const level of [true, false]) {
    // closed across the line only: a level line is filled in by its neighbours above and below
    const closed = pass(pass(L, !level, true), !level, false);
    const dark = new Uint8Array(bw * bh);
    for (let k = 0; k < dark.length; k++) dark[k] = deep[k] && closed[k] - L[k] >= step ? 1 : 0;
    // a line crossed by another (a rib meeting a rail) is joined up again across the crossing
    const bridged = new Uint8Array(dark);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      if (dark[y * bw + x]) continue;
      for (const d of [2, 3]) {
        const a = level ? (x - 1 >= 0 ? dark[y * bw + x - 1] : 0) : (y - 1 >= 0 ? dark[(y - 1) * bw + x] : 0);
        const bx = level ? x + d - 1 : x, by = level ? y : y + d - 1;
        const b = bx < bw && by < bh ? dark[by * bw + bx] : 0;
        if (a && b && deep[y * bw + x]) { bridged[y * bw + x] = 1; break; }
      }
    }
    const comp = regions(bridged, bw, bh, 1);
    comp.sizes.forEach((size, id) => {
      if (size < 4) return;
      const cells: number[] = [];
      for (let k = 0; k < bridged.length; k++) if (comp.label[k] === id) cells.push(k);
      const p = principal(cells, bw);
      const thick = size / Math.max(1, p.long);
      if (p.long < Math.max(5, 2.5 * thick) || thick > 4) return;
      // made things are cut level or upright here: a slanted streak is paint
      const ang = ((p.angle % 180) + 180) % 180;
      const off = Math.min(Math.abs(ang - (level ? 0 : 90)), level ? Math.abs(180 - ang) : 180);
      if (off > 22) return;
      // how far its pixels stray from its middle line
      let e = 0;
      for (const k of cells) { const x = (k % bw) + 0.5, y = ((k / bw) | 0) + 0.5; e += ((x - p.mx) * -p.uy + (y - p.my) * p.ux) ** 2; }
      const rms = Math.sqrt(e / cells.length);
      if (rms > Math.max(1, 0.45 * thick + 0.5)) return;
      marks.push({ at: [p.mx + x0, p.my + y0], length: p.long, width: Math.max(1, thick), angle: ang });
      straight.push(rms <= 0.8 && off <= 8);
    });
  }
  const alike = (a: Groove, b: Groove) => {
    const da = Math.abs(a.angle - b.angle) % 180;
    return Math.min(da, 180 - da) <= 10 && Math.max(a.length, b.length) <= 1.6 * Math.min(a.length, b.length)
      && Math.max(a.width, b.width) <= 2 * Math.min(a.width, b.width);
  };
  // sets of three or more alike marks side by side at even spacing: ribs, slots, notches.
  // The longest evenly spaced run is taken, so a stray mark among them does not spoil the set.
  const keep = new Set<number>();
  const used = new Set<number>();
  for (let k = 0; k < marks.length; k++) {
    if (used.has(k)) continue;
    const a = (marks[k].angle * Math.PI) / 180, nx = -Math.sin(a), ny = Math.cos(a);
    const pos = marks.map((g, j) => ({ j, t: g.at[0] * nx + g.at[1] * ny, u: g.at[0] * ny - g.at[1] * nx }))
      .filter((q) => !used.has(q.j) && alike(marks[k], marks[q.j])
        && Math.abs(q.u - (marks[k].at[0] * ny - marks[k].at[1] * nx)) <= 0.6 * marks[k].length)
      .sort((p, q) => p.t - q.t);
    if (pos.length < 3) continue;
    // the run may step over one missing mark (merged with a stray one, or too faint), which is then put back
    let best: number[] = [], bestGap = Infinity, bestFill: number[] = [];
    for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
      const g = pos[j].t - pos[i].t;
      if (g < 2) continue;
      const run = [i, j], fill: number[] = [];
      for (let t = pos[j].t; ;) {
        let next = -1, skip = 0;
        for (const mult of [1, 2]) {
          for (let q = run[run.length - 1] + 1; q < pos.length; q++) {
            const miss = Math.abs(pos[q].t - (t + mult * g));
            if (miss <= 0.3 * g && (next < 0 || miss < Math.abs(pos[next].t - (t + mult * g)))) next = q;
          }
          if (next >= 0) { skip = mult - 1; break; }
        }
        if (next < 0) break;
        if (skip) fill.push(t + g);
        run.push(next); t = pos[next].t;
      }
      // more marks wins; the same number, the closer spacing (every rib rather than every other one)
      if (run.length - fill.length >= 3 && (run.length > best.length || (run.length === best.length && g < bestGap))) {
        best = run; bestGap = g; bestFill = fill;
      }
    }
    if (best.length >= 3) {
      for (const q of best) { keep.add(pos[q].j); used.add(pos[q].j); }
      const like = marks[pos[best[0]].j];
      for (const t of bestFill) {
        const shift = t - (like.at[0] * nx + like.at[1] * ny);
        marks.push({ ...like, at: [like.at[0] + nx * shift, like.at[1] + ny * shift] });
        straight.push(false);
        keep.add(marks.length - 1); used.add(marks.length - 1);
      }
    }
  }
  // or one long straight line: a seam, or a rail along the part
  marks.forEach((g, k) => { if (straight[k] && g.length >= 0.4 * long) keep.add(k); });
  return [...keep].map((k) => marks[k]).sort((a, b) => b.length - a.length).slice(0, 16);
}

/** Shrinks a small mask by r pixels (a square), outside counting as empty. */
function morphSmall(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let ok = 1;
    for (let dy = -r; dy <= r && ok; dy++) for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h || !m[yy * w + xx]) { ok = 0; break; }
    }
    out[y * w + x] = ok;
  }
  return out;
}

/**
 * Where the flat sides of a regular n-sided bar show, seen side on, as places
 * across it from -1 to 1 (its two edges): one band of even shading per side
 * that faces the viewer. Its corners are at phi and every 360°/n, in a frame
 * where 0° runs across the picture (down it, for a bar lying along it) and 90°
 * toward the viewer. Bands thinner than `thinnest` join their neighbour.
 */
export function facetBands(n: number, phi: number, thinnest = 0): number[] {
  const th = Array.from({ length: n }, (_, k) => phi + (2 * Math.PI * k) / n);
  const cos = th.map(Math.cos);
  const lo = Math.min(...cos), hi = Math.max(...cos);
  const at = (c: number) => (2 * (c - lo)) / (hi - lo) - 1;
  const ts: number[] = [-1, 1];
  for (let k = 0; k < n; k++) {
    // a side faces the viewer when its middle does
    if (Math.sin(th[k] + Math.PI / n) <= 1e-6) continue;
    ts.push(at(cos[k]), at(cos[(k + 1) % n]));
  }
  const sorted = ts.map((t) => Math.max(-1, Math.min(1, t))).sort((a, b) => a - b);
  const out = sorted.filter((t, k) => k === 0 || t - sorted[k - 1] > 1e-6);
  // thin slivers (a side nearly edge on) belong to the side next to them
  for (let k = 1; k < out.length; k++) {
    if (out.length > 2 && out[k] - out[k - 1] < thinnest) { out.splice(k === out.length - 1 ? k - 1 : k, 1); k--; }
  }
  return out;
}

/** The turn (radians) that puts a flat (faceOn) or a corner square toward the viewer, for n sides. */
export function facetPhase(n: number, faceOn: boolean): number {
  return Math.PI / 2 + (faceOn ? Math.PI / n : 0);
}

/**
 * Whether a round part is really a bar with flat sides (a hexagonal or octagonal
 * barrel): its shading across it, row by row, falls in even bands with steps
 * between them that match a regular polygon's sides, rather than changing
 * smoothly as round metal does. rows: [along, from, to, radius] in pixels.
 */
/**
 * The shading across a round-looking part, from one side to the other (−1 to 1),
 * each row about its own average, as the middle value in 24 bins; with how far it
 * is from a smooth (cubic) change and from even.
 */
function acrossShading(rows: Array<[number, number, number, number]>, axisAt: number, horizontal: boolean, m: Uint8Array, Lmap: Float32Array, w: number, evenToo = false): { cs: number[]; vs: number[]; N: number; sst: number; smooth: number } | null {
  const B = 24;
  const bins: number[][] = Array.from({ length: B }, () => []);
  let used = 0;
  for (const [a, lo, hi, rad] of rows) {
    if (rad < 5) continue;
    const vals: Array<[number, number]> = [];
    for (let b = lo; b < hi; b++) {
      const t = (b + 0.5 - axisAt) / rad;
      if (Math.abs(t) > 0.94) continue;
      const i = horizontal ? b * w + a : a * w + b;
      if (!m[i]) continue;
      vals.push([t, Lmap[i]]);
    }
    if (vals.length < 8) continue;
    // each row about its own average, so a change of colour along it does not count
    const mean = vals.reduce((sum, v) => sum + v[1], 0) / vals.length;
    for (const [t, L] of vals) bins[Math.min(B - 1, Math.floor(((t + 1) / 2) * B))].push(L - mean);
    used++;
  }
  if (used < 6) return null;
  const cs: number[] = [], vs: number[] = [];
  bins.forEach((list, j) => {
    if (list.length < 3) return;
    const sorted = [...list].sort((p, q) => p - q);
    cs.push(-1 + ((j + 0.5) * 2) / B); vs.push(sorted[sorted.length >> 1]);
  });
  const N = cs.length;
  if (N < 12) return null;
  const mean = vs.reduce((p, q) => p + q, 0) / N;
  const sst = vs.reduce((p, v) => p + (v - mean) ** 2, 0);
  if (!evenToo && Math.max(...vs) - Math.min(...vs) < 8) return null;
  // a smooth change across it: a cubic
  const smooth = (() => {
    const A = Array.from({ length: 4 }, () => new Array(5).fill(0));
    for (let k = 0; k < N; k++) {
      const pw = [1, cs[k], cs[k] ** 2, cs[k] ** 3];
      for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i][j] += pw[i] * pw[j]; A[i][4] += pw[i] * vs[k]; }
    }
    for (let i = 0; i < 4; i++) {
      let piv = i;
      for (let r = i + 1; r < 4; r++) if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r;
      [A[i], A[piv]] = [A[piv], A[i]];
      if (Math.abs(A[i][i]) < 1e-12) return sst;
      for (let r = 0; r < 4; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c < 5; c++) A[r][c] -= f * A[i][c]; }
    }
    const co = A.map((row, i) => row[4] / row[i]);
    let e = 0;
    for (let k = 0; k < N; k++) e += (vs[k] - (co[0] + co[1] * cs[k] + co[2] * cs[k] ** 2 + co[3] * cs[k] ** 3)) ** 2;
    return e;
  })();
  return { cs, vs, N, sst, smooth };
}

/**
 * A block seen at an angle, not a round part: its shading across is two even
 * bands with one sharp step between them (a lit face and a face turned from the
 * light), where a round part changes smoothly. 'block' when the two are of
 * unequal width, 'even' when they are halves.
 */
/**
 * Values cut into runs of even level: least squares over every way of cutting
 * them into at most `most` runs, the fewest that does about as well as the
 * most, then neighbouring runs closer than `minStep` joined.
 */
export function evenRunsAt(v: number[], cuts: number[]): number {
  // the sum of squares left when the values are even between fixed cuts (0 to 1 across them)
  const n = v.length, at = [0, ...cuts.map((c) => Math.round(c * n)), n];
  let sse = 0;
  for (let i = 0; i + 1 < at.length; i++) {
    const q = v.slice(at[i], at[i + 1]);
    if (!q.length) continue;
    const m = q.reduce((a, b) => a + b, 0) / q.length;
    sse += q.reduce((a, b) => a + (b - m) ** 2, 0);
  }
  return sse;
}

export function evenRuns(v: number[], most: number, minStep: number): { runs: Array<{ a: number; b: number; level: number; slope: number }>; sse: number } {
  const n = v.length;
  const S = [0], Q = [0];
  for (let i = 0; i < n; i++) { S.push(S[i] + v[i]); Q.push(Q[i] + v[i] * v[i]); }
  const cost = (i: number, j: number) => { const k = j - i, sum = S[j] - S[i]; return Q[j] - Q[i] - (sum * sum) / k; };
  const K = Math.min(most, n);
  const dp: number[][] = [], from: number[][] = [];
  for (let k = 1; k <= K; k++) {
    dp[k] = new Array(n + 1).fill(Infinity); from[k] = new Array(n + 1).fill(0);
    for (let j = k; j <= n; j++) {
      if (k === 1) { dp[k][j] = cost(0, j); continue; }
      for (let i = k - 1; i < j; i++) { const c = dp[k - 1][i] + cost(i, j); if (c < dp[k][j]) { dp[k][j] = c; from[k][j] = i; } }
    }
  }
  let k = 1;
  while (k < K && dp[k][n] > 1.25 * dp[K][n] + 1.5 * n) k++;
  const bounds: number[] = [n];
  for (let kk = k, j = n; kk > 1; kk--) { j = from[kk][j]; bounds.unshift(j); }
  bounds.unshift(0);
  let runs = bounds.slice(0, -1).map((a, i) => ({ a, b: bounds[i + 1], level: (S[bounds[i + 1]] - S[a]) / (bounds[i + 1] - a), slope: 0 }));
  // neighbours closer than the least step that counts become one run
  for (;;) {
    let best = -1, gap = minStep;
    for (let i = 0; i + 1 < runs.length; i++) { const d = Math.abs(runs[i].level - runs[i + 1].level); if (d < gap) { gap = d; best = i; } }
    if (best < 0) break;
    const a = runs[best].a, b = runs[best + 1].b;
    runs.splice(best, 2, { a, b, level: (S[b] - S[a]) / (b - a), slope: 0 });
  }
  runs = runs.map((r) => {
    // how much it changes from one end to the other (a straight line through it)
    const m = r.b - r.a;
    if (m < 2) return r;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = r.a; i < r.b; i++) { sx += i; sy += v[i]; sxx += i * i; sxy += i * v[i]; }
    const slope = (m * sxy - sx * sy) / Math.max(1e-9, m * sxx - sx * sx);
    return { ...r, slope };
  });
  const sse = runs.reduce((sum, r) => sum + cost(r.a, r.b), 0);
  return { runs, sse };
}

/** The sum of squares left over a cubic through the values (equally spaced). */
function cubicSse(v: number[]): number {
  const n = v.length;
  if (n < 5) return 0;
  const A = Array.from({ length: 4 }, () => new Array(5).fill(0));
  for (let k = 0; k < n; k++) {
    const c = (2 * k) / (n - 1) - 1, pw = [1, c, c * c, c * c * c];
    for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i][j] += pw[i] * pw[j]; A[i][4] += pw[i] * v[k]; }
  }
  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(A[r][i]) > Math.abs(A[piv][i])) piv = r;
    [A[i], A[piv]] = [A[piv], A[i]];
    if (Math.abs(A[i][i]) < 1e-12) return 0;
    for (let r = 0; r < 4; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c < 5; c++) A[r][c] -= f * A[i][c]; }
  }
  const co = A.map((row, i) => row[4] / row[i]);
  return v.reduce((sum, y, k) => { const c = (2 * k) / (n - 1) - 1; const f = co[0] + co[1] * c + co[2] * c * c + co[3] * c * c * c; return sum + (y - f) ** 2; }, 0);
}

const medianOf = (a: number[]) => { const q = [...a].sort((u, v) => u - v); return q.length ? q[q.length >> 1] : 0; };

/**
 * The bands of even shade across a part lying along the picture (horizontal)
 * or standing up, from each edge in to its main face: a bevel or a rounded
 * edge, and in a picture taken at an angle the top, side or end it shows.
 * `view` is which way its depth lies in the picture (pixels across and down per
 * pixel of depth), or nothing for a picture square on: on the side its depth
 * lies toward, the band at the edge is that top, side or end, not the main face.
 * Edges against another part are left out (a shadow there is not a face).
 */
export function readBands(m: Uint8Array, box: Box, Lmap: Float32Array, subject: Uint8Array, w: number, h: number, horizontal: boolean, view?: Vec2): PartBands | null {
  const [a0, a1] = horizontal ? [box.x0, box.x1] : [box.y0, box.y1];
  const idx = (a: number, b: number) => (horizontal ? b * w + a : a * w + b);
  const inside = (a: number, b: number) => (horizontal ? b >= 0 && b < h && a >= 0 && a < w : a >= 0 && a < h && b >= 0 && b < w);
  const free = (a: number, b: number) => !inside(a, b) || !subject[idx(a, b)];
  const [bLo, bHi] = horizontal ? [box.y0, box.y1] : [box.x0, box.x1];
  const lines: Array<{ a: number; lo: number; hi: number; freeLo: boolean; freeHi: boolean }> = [];
  for (let a = a0; a < a1; a++) {
    let lo = -1, hi = -1, count = 0;
    for (let b = bLo; b < bHi; b++) if (m[idx(a, b)]) { if (lo < 0) lo = b; hi = b + 1; count++; }
    if (lo < 0 || hi - lo < 6 || count < 0.85 * (hi - lo)) continue;
    lines.push({ a, lo, hi, freeLo: free(a, lo - 1), freeHi: free(a, hi) });
  }
  if (lines.length < 6) return null;
  const E = medianOf(lines.map((l) => l.hi - l.lo));
  if (E < 14) return null;
  const typical = lines.filter((l) => l.hi - l.lo >= 0.8 * E && l.hi - l.lo <= 1.25 * E);
  if (typical.length < 6) return null;
  const B = Math.max(8, Math.min(32, Math.round(E / 2)));
  const bins: number[][] = Array.from({ length: B }, () => []);
  for (const l of typical) {
    const vals: number[] = [];
    for (let b = l.lo; b < l.hi; b++) if (m[idx(l.a, b)]) vals.push(Lmap[idx(l.a, b)]);
    const med = medianOf(vals);
    for (let b = l.lo; b < l.hi; b++) {
      if (!m[idx(l.a, b)]) continue;
      bins[Math.min(B - 1, Math.floor(((b + 0.5 - l.lo) / (l.hi - l.lo)) * B))].push(Lmap[idx(l.a, b)] - med);
    }
  }
  const need = Math.max(4, Math.round(0.3 * typical.length));
  const vals = bins.map((q) => (q.length >= need ? medianOf(q) : NaN));
  for (let k = 0; k < B; k++) if (Number.isNaN(vals[k])) { const near = vals.find((v, j) => !Number.isNaN(v) && Math.abs(j - k) <= 2); vals[k] = near ?? 0; }
  const { runs, sse } = evenRuns(vals, 5, 6);
  // the main face: the widest run, but not the top, side or end that a picture at an angle shows on the side its depth lies toward
  const [loSide, hiSide]: [Side, Side] = horizontal ? ['up', 'down'] : ['left', 'right'];
  const far = (side: Side) => (!view ? 0 : side === 'up' ? -view[1] : side === 'down' ? view[1] : side === 'left' ? -view[0] : view[0]);
  let main = 0;
  runs.forEach((r, i) => { if (r.b - r.a > runs[main].b - runs[main].a) main = i; });
  if (runs.length >= 2 && main === 0 && far(loSide) >= 0.12) { main = 1; runs.forEach((r, i) => { if (i >= 1 && r.b - r.a > runs[main].b - runs[main].a) main = i; }); }
  if (runs.length >= 2 && main === runs.length - 1 && far(hiSide) >= 0.12) { main = runs.length - 2; runs.forEach((r, i) => { if (i <= runs.length - 2 && r.b - r.a > runs[main].b - runs[main].a) main = i; }); }
  const lv = runs[main].level;
  const band = (r: (typeof runs)[number]): Band => {
    const step = r.level - lv, width = r.b - r.a;
    return { px: (width * E) / B, step, kind: Math.abs(r.slope * width) >= Math.max(6, 0.5 * Math.abs(step)) ? 'ramp' : 'flat' };
  };
  const sides: Partial<Record<Side, Band[]>> = {};
  const freeShare = (lo: boolean) => typical.filter((l) => (lo ? l.freeLo : l.freeHi)).length / typical.length;
  const keep = (list: Band[]) => {
    // a thin dark rim right at the edge is the picture's edge softening, not a face
    if (list.length && list[0].px < 2.5) list.shift();
    return list.filter((b) => Math.abs(b.step) >= 6);
  };
  if (freeShare(true) >= 0.5) { const l = keep(runs.slice(0, main).map(band)); if (l.length) sides[loSide] = l; }
  if (freeShare(false) >= 0.5) { const l = keep(runs.slice(main + 1).reverse().map(band)); if (l.length) sides[hiSide] = l; }
  const out: PartBands = {
    across: horizontal ? 'up-down' : 'left-right', extent: E, sides,
    span: [medianOf(typical.map((l) => l.lo)), medianOf(typical.map((l) => l.hi))],
    profile: vals.map((v, k) => [(k + 0.5) / B, v - lv] as Vec2),
    cuts: runs.slice(1).map((r) => r.a / B),
    fitBands: sse / B, fitSmooth: cubicSse(vals) / B,
    ...stepsIn(vals),
  };
  // the ends a picture taken at an angle shows: the band in from each end edge
  if (view) for (const end of ['lo', 'hi'] as const) {
    const side: Side = horizontal ? (end === 'lo' ? 'left' : 'right') : end === 'lo' ? 'up' : 'down';
    if (far(side) < 0.12) continue;
    const got = readEnd(m, box, Lmap, subject, w, h, horizontal, end, E, view);
    if (got) { sides[side] = [got.band]; if (got.section.length >= 6) out.endSection = got.section; }
  }
  return out;
}

/**
 * How the shade changes across a part, its values smoothed by threes and its two edge values left out:
 * how much of the change is in its sharpest fifth of steps, and how much of it is even.
 */
function stepsIn(vals: number[]): { sharp: number; evenShare: number; range: number } {
  const m = vals.map((_, i) => (i === 0 || i === vals.length - 1 ? vals[i] : [vals[i - 1], vals[i], vals[i + 1]].sort((a, b) => a - b)[1])).slice(1, -1);
  if (m.length < 6) return { sharp: 0, evenShare: 0, range: 0 };
  const d = m.slice(1).map((x, i) => Math.abs(x - m[i]));
  const total = d.reduce((a, x) => a + x, 0);
  const top = [...d].sort((a, b) => b - a).slice(0, Math.max(2, Math.ceil(0.2 * d.length))).reduce((a, x) => a + x, 0);
  let even = 0;
  for (let i = 1; i + 1 < m.length; i++) if (Math.abs(m[i + 1] - m[i - 1]) <= 2) even++;
  return { sharp: total > 1e-6 ? top / total : 0, evenShare: even / (m.length - 2), range: Math.max(...m) - Math.min(...m) };
}

/** Even bands with sharp steps between them, which a smooth curve follows much worse: flat faces, not a round surface. */
export function banded(b: PartBands): boolean {
  const steps = Object.values(b.sides).flat().filter((x) => x && Math.abs(x.step) >= 8 && x.kind === 'flat').length;
  if (steps < 1) return false;
  // most of the change in a few sharp steps, between stretches of even shade (a round surface shades off all the way)
  if (b.range >= 12 && b.sharp >= 0.7 && b.evenShare >= 0.5) return true;
  return b.fitBands < 0.5 * b.fitSmooth && b.fitBands < 6;
}

/** How far a part's depth lies toward one side in a picture taken at an angle (0 when it lies away from it, or the picture is square on). */
export function farness(view: Vec2 | undefined, side: Side): number {
  if (!view) return 0;
  return Math.max(0, side === 'up' ? -view[1] : side === 'down' ? view[1] : side === 'left' ? -view[0] : view[0]);
}

/**
 * How deep a part is, in pixels, from what a picture taken at an angle shows
 * of it: an end (the surest: its width is the depth turned), or else the top or
 * side its depth lies toward, less any bevel there (taken to match the one on
 * the other side). Nothing when it shows too little to tell.
 */
export function depthFromBands(b: PartBands, view: Vec2, horizontal: boolean): number | undefined {
  const sane = (d: number) => (d >= 0.15 * b.extent && d <= 3 * b.extent ? d : undefined);
  const ends: Side[] = horizontal ? ['left', 'right'] : ['up', 'down'];
  for (const side of ends) {
    const f = farness(view, side), band = b.sides[side]?.[0];
    if (f >= 0.25 && band && band.px >= 3) {
      if (b.endSection && b.endSection.length >= 6) {
        const top = b.endSection[b.endSection.length - 1][0];
        const mid = b.endSection.filter(([u]) => u >= 0.3 * top && u <= 0.7 * top).map(([, d]) => d);
        if (mid.length >= 3) { const d = sane(medianOf(mid)); if (d) return d; }
      }
      const d = sane(band.px / f);
      if (d) return d;
    }
  }
  const across: Side[] = horizontal ? ['up', 'down'] : ['left', 'right'];
  for (const side of across) {
    const f = farness(view, side);
    const list = b.sides[side];
    if (f < 0.12 || !list?.length || list[0].px < 3) continue;
    // the top (or side) it shows is (D − 2b)·f wide and the bevel beside it a + b·f, a 45° bevel taken
    // (b = a); the bevel on the other side looks a·(1 − f), so the two together give D
    if (list.length >= 2) return sane(list[0].px / f + (2 * list[1].px) / (1 + f));
    const other = b.sides[across.find((x) => x !== side)!]?.[0];
    return sane((list[0].px - (other ? other.px : 0)) / f);
  }
  return undefined;
}

/**
 * The band in from one end of a part (its left or right end lying along the
 * picture, top or bottom standing up): in a picture taken at an angle, the end
 * face it shows. Also how wide that band is at each point across, which is the
 * part's depth there: its section, as seen end on.
 */
function readEnd(m: Uint8Array, box: Box, Lmap: Float32Array, subject: Uint8Array, w: number, h: number, horizontal: boolean, end: 'lo' | 'hi', E: number, view: Vec2): { band: Band; section: Vec2[] } | null {
  // lines across the end: rows for a part lying along the picture
  const [c0, c1] = horizontal ? [box.y0, box.y1] : [box.x0, box.x1];
  const [a0, a1] = horizontal ? [box.x0, box.x1] : [box.y0, box.y1];
  const idx = (a: number, c: number) => (horizontal ? c * w + a : a * w + c);
  const dir = end === 'lo' ? 1 : -1;
  const length = a1 - a0;
  const R = Math.round(Math.min(0.35 * length, Math.max(12, 1.5 * E)));
  const rows: Array<{ c: number; a: number; v: number[] }> = [];
  for (let c = c0; c < c1; c++) {
    let a = end === 'lo' ? a0 : a1 - 1;
    while (a >= a0 && a < a1 && !m[idx(a, c)]) a += dir;
    if (a < a0 || a >= a1) continue;
    const beyond = a - dir;
    if (beyond >= 0 && beyond < (horizontal ? w : h) && subject[idx(beyond, c)]) continue;
    const v: number[] = [];
    for (let d = 0; d <= R; d++) { const aa = a + dir * d; if (aa < a0 || aa >= a1 || !m[idx(aa, c)]) break; v.push(Lmap[idx(aa, c)]); }
    if (v.length > R * 0.8) rows.push({ c, a, v });
  }
  if (rows.length < 6) return null;
  const prof: number[] = [];
  for (let d = 1; d <= R; d++) { const q = rows.filter((r) => r.v.length > d).map((r) => r.v[d]); if (q.length < 5) break; prof.push(medianOf(q)); }
  if (prof.length < 6) return null;
  const { runs } = evenRuns(prof, 3, 6);
  if (runs.length < 2 || runs[0].b < 2) return null;
  const inner = runs[1].level, outer = runs[0].level;
  const band: Band = { px: runs[0].b + 1, step: outer - inner, kind: Math.abs(runs[0].slope * runs[0].b) >= Math.max(6, 0.5 * Math.abs(outer - inner)) ? 'ramp' : 'flat' };
  // the end face in the picture is its section slanted by the angle: a point d deep along the part's
  // depth is d·view across and down from where it would be square on. Undoing that for every pixel of
  // the end face gives the section, as how deep it is at each point across.
  const [dA, dC] = horizontal ? view : [view[1], view[0]];
  const section: Vec2[] = [];
  if (Math.abs(dA) < 0.12) return { band, section };
  const span = new Map<number, [number, number]>();
  // the end face's own shade on each line, and where the shade first moves off it for good: the next face.
  // A line whose shade is not the end face's (a dark bevel running out to the end), or whose end face runs
  // much further than its neighbours', is left out.
  const lines = rows.map((r) => {
    const own = [...r.v.slice(1, 4)].sort((x, y) => x - y)[1] ?? NaN;
    let at = -1;
    for (let d = 2; d + 1 < r.v.length; d++) if (Math.abs(r.v[d] - own) >= 8 && Math.abs(r.v[d + 1] - own) >= 8) { at = d; break; }
    return { ...r, own, at };
  }).filter((l) => l.at > 0 && Math.abs(l.own - outer) <= 0.5 * Math.abs(inner - outer));
  const ref = medianOf(lines.map((l) => l.own)), mad = medianOf(lines.map((l) => Math.abs(l.own - ref)));
  const kept = lines.filter((l, i) => {
    if (Math.abs(l.own - ref) > Math.max(4, 3 * mad)) return false;
    const near = lines.slice(Math.max(0, i - 3), i + 4).map((q) => q.at);
    const md = medianOf(near);
    return l.at <= md + Math.max(3, 0.25 * md);
  });
  for (const r of kept) {
    const at = r.at;
    for (let d = 0; d < at; d++) {
      const z = (r.a + dir * d + 0.5) / dA;
      const u = Math.round(r.c + 0.5 - z * dC);
      const q = span.get(u);
      if (q) { q[0] = Math.min(q[0], z); q[1] = Math.max(q[1], z); } else span.set(u, [z, z]);
    }
  }
  const us = [...span.keys()].sort((x, y) => x - y);
  if (us.length < 6) return { band, section };
  const lo = us[0];
  for (const u of us) { const [z0, z1] = span.get(u)!; section.push([u - lo, z1 - z0 + 1 / Math.abs(dA)]); }
  return { band, section };
}

/**
 * A face seen flat on: its lightness hardly changes over the middle of it (the
 * one bin furthest out left out), and what change there is has no shape, where
 * a round surface's turns steadily, or rises and falls in a smooth dome when
 * lit from the front. Any lighter top or darker underside it shows lies
 * outside the middle.
 */
function flatAcross(rows: Array<[number, number, number, number]>, axisAt: number, horizontal: boolean, m: Uint8Array, Lmap: Float32Array, w: number): boolean {
  const sh = acrossShading(rows, axisAt, horizontal, m, Lmap, w, true);
  if (!sh) return false;
  let mid = sh.cs.map((c, k) => [c, sh.vs[k]] as Vec2).filter(([c]) => c >= -0.6 && c <= 0.6);
  if (mid.length < 6) return false;
  const vals = mid.map((q) => q[1]).sort((u, v) => u - v);
  const med = vals[vals.length >> 1];
  let worst = 0;
  mid.forEach((q, k) => { if (Math.abs(q[1] - med) > Math.abs(mid[worst][1] - med)) worst = k; });
  mid = mid.filter((_, k) => k !== worst);
  const lo = Math.min(...mid.map((q) => q[1])), hi = Math.max(...mid.map((q) => q[1]));
  if (hi - lo >= 8) return false;
  if (hi - lo < 3) return true;
  // how much of the change a smooth curve (L = a + b c + d c²) accounts for
  const n = mid.length;
  const S = [0, 0, 0, 0, 0], T = [0, 0, 0];
  for (const [c, v] of mid) { for (let k = 0; k < 5; k++) S[k] += c ** k; for (let k = 0; k < 3; k++) T[k] += v * c ** k; }
  const M = [[S[0], S[1], S[2]], [S[1], S[2], S[3]], [S[2], S[3], S[4]]];
  const det = (q: number[][]) => q[0][0] * (q[1][1] * q[2][2] - q[1][2] * q[2][1]) - q[0][1] * (q[1][0] * q[2][2] - q[1][2] * q[2][0]) + q[0][2] * (q[1][0] * q[2][1] - q[1][1] * q[2][0]);
  const D = det(M);
  if (Math.abs(D) < 1e-9) return true;
  const co = [0, 1, 2].map((j) => det(M.map((row, r) => row.map((x, k) => (k === j ? T[r] : x)))) / D);
  const mean = mid.reduce((p, q) => p + q[1], 0) / n;
  const sst = mid.reduce((p, q) => p + (q[1] - mean) ** 2, 0);
  const sse = mid.reduce((p, [c, v]) => p + (v - (co[0] + co[1] * c + co[2] * c * c)) ** 2, 0);
  return sst <= 0 || 1 - sse / sst < 0.6;
}

/**
 * Pockets and slots on a part's face: patches well darker than the part
 * (in shadow inside it), wholly inside it, wider than a groove line, and not
 * too large a share of it. Openings, where the background shows through, are
 * found apart from these and go right through.
 */
function findRecesses(m: Uint8Array, box: Box, Lmap: Float32Array, w: number, h: number, cells: number[], fine: number): FittedLine[] {
  if (cells.length < 200) return [];
  const Ls = cells.map((i) => Lmap[i]).sort((a, b) => a - b);
  const Lmed = Ls[Ls.length >> 1];
  if (Lmed < 30) return [];
  // two pixels in from its outline, so the shade along its edges is left out
  const inner = morph(m, w, h, 2, false);
  const dark = new Uint8Array(m.length);
  for (const i of cells) if (Lmap[i] < Lmed - 18) dark[i] = 1;
  const comp = regions(dark, w, h, 1);
  const out: Array<{ size: number; line: FittedLine }> = [];
  comp.sizes.forEach((size, k) => {
    if (size < Math.max(10, 0.002 * cells.length) || size > 0.08 * cells.length) return;
    const pm = new Uint8Array(m.length), pc: number[] = [];
    let edge = 0;
    for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) {
      const i = y * w + x;
      if (comp.label[i] !== k) continue;
      pm[i] = 1; pc.push(i);
      if (!inner[i]) edge++;
    }
    if (edge > 0.1 * size) return;
    // wider than a groove's line
    const pr = principal(pc, w);
    if (size / Math.max(1, pr.long) < 3) return;
    const line = cleanFitted(traceOutline({ data: pm, width: w, height: h }), { closed: true, tol: Math.max(0.6, Math.min(2, 0.04 * Math.sqrt(size) * fine)) });
    if (line.points.length >= 3) out.push({ size, line });
  });
  return out.sort((a, b) => b.size - a.size).slice(0, 16).map((q) => q.line);
}

function twoFaces(rows: Array<[number, number, number, number]>, axisAt: number, horizontal: boolean, m: Uint8Array, Lmap: Float32Array, w: number): false | 'block' | 'even' {
  const sh = acrossShading(rows, axisAt, horizontal, m, Lmap, w);
  if (!sh) return false;
  const { vs, N } = sh;
  const med = (a: number[]) => { const q = [...a].sort((u, v) => u - v); return q.length ? q[q.length >> 1] : 0; };
  // the split into two bands that leaves each most even (a stray bin or two left out)
  let best: { k: number; cost: number; lo: number; hi: number } | null = null;
  for (let k = 3; k <= N - 3; k++) {
    const a = vs.slice(0, k), b = vs.slice(k);
    const ma = med(a), mb = med(b);
    const dev = [...a.map((v) => Math.abs(v - ma)), ...b.map((v) => Math.abs(v - mb))].sort((u, v) => u - v);
    const cost = dev.slice(0, Math.max(1, dev.length - 2)).reduce((p, q) => p + q, 0);
    if (!best || cost < best.cost) best = { k, cost, lo: Math.min(ma, mb), hi: Math.max(ma, mb) };
  }
  if (!best) return false;
  const step = best.hi - best.lo;
  if (step < 10) return false;
  // each band even: most of its bins close to its middle
  const flatBand = (a: number[]) => { const c = med(a); return a.filter((v) => Math.abs(v - c) <= Math.max(3, 0.15 * step)).length >= Math.max(2, a.length - 2); };
  if (!flatBand(vs.slice(0, best.k)) || !flatBand(vs.slice(best.k))) return false;
  // and a sharp step between them: hardly any bins part way, as a smooth curve would have
  const between = vs.filter((v) => v > best!.lo + 0.2 * step && v < best!.hi - 0.2 * step).length;
  if (between > 3) return false;
  // two faces of unequal width are a block turned to the camera; two even halves
  // might be a six-sided bar with a corner toward it, which the facets tell
  return Math.abs(best.k / N - 0.5) > 0.12 ? 'block' : 'even';
}

function facets(rows: Array<[number, number, number, number]>, axisAt: number, horizontal: boolean, m: Uint8Array, Lmap: Float32Array, w: number): { sides: number; faceOn: boolean } | null {
  const sh = acrossShading(rows, axisAt, horizontal, m, Lmap, w);
  if (!sh) return null;
  const { cs, vs, N, sst, smooth } = sh;
  const bic = (sse: number, k: number) => N * Math.log(Math.max(sse, 1e-6) / N) + k * Math.log(N);
  let best: { sides: number; phi: number; sse: number; score: number; step: number } | null = null;
  // hexagonal and octagonal bars are the usual ones; finer polygons are too close to round to tell apart in a picture
  for (const n of [6, 8]) {
    const span = (2 * Math.PI) / n;
    // turned through one side's worth: a picture taken a little from above or to one side shows the sides turned
    for (let q = 0; q < 12; q++) {
      const phi = (q * span) / 12;
      const edges = facetBands(n, phi, 0.12);
      const bands = edges.length - 1;
      const sum = new Array(bands).fill(0), cnt = new Array(bands).fill(0);
      const band = (t: number) => { let j = 0; while (j < bands - 1 && t > edges[j + 1]) j++; return j; };
      for (let k = 0; k < N; k++) { const j = band(cs[k]); sum[j] += vs[k]; cnt[j]++; }
      if (cnt.some((c) => c < 2)) continue;
      const mu = sum.map((v, j) => v / cnt[j]);
      let sse = 0;
      for (let k = 0; k < N; k++) sse += (vs[k] - mu[band(cs[k])]) ** 2;
      let step = 0;
      for (let j = 1; j < bands; j++) step = Math.max(step, Math.abs(mu[j] - mu[j - 1]));
      // one more number fitted: the turn
      const score = bic(sse, bands + 1);
      if (!best || score < best.score) best = { sides: n, phi, sse, score, step };
    }
  }
  if (!best) return null;
  // flat sides only when even bands explain the shading clearly better than a smooth change
  if (best.sse > 0.5 * smooth || best.sse > 0.3 * sst || best.step < 6 || best.score > bic(smooth, 4) - 2) return null;
  // things are made square to the world, so the turn seen is the camera's: a flat or a corner square on,
  // seen from up to 20° above (which turns the sides the other way) or a little below
  const span = (2 * Math.PI) / best.sides;
  const off = (target: number) => { let d = (target - best!.phi) % span; if (d < 0) d += span; if (d > span / 2) d -= span; return d; };
  const deg = Math.PI / 180;
  const fits = (target: number) => { const d = off(target); return horizontal ? d >= -5 * deg && d <= 20 * deg : Math.abs(d) <= 12 * deg; };
  const onFlat = fits(facetPhase(best.sides, true)), onCorner = fits(facetPhase(best.sides, false));
  const faceOn = onFlat && onCorner ? Math.abs(off(facetPhase(best.sides, true))) <= Math.abs(off(facetPhase(best.sides, false))) : onFlat || !onCorner;
  return { sides: best.sides, faceOn };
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
