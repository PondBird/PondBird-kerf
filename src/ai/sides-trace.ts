/**
 * The outlines of the drawn parts taken from the picture. Once every part lies
 * where the picture shows it, the middle of its face is certain and only its
 * edge is not: from those middles the faces grow until they meet along the
 * picture's strongest lines, and what each one covers is its true outline.
 * Openings are the dark or light patches inside a part's face.
 */
import type { Vec2, Vec3 } from '../core/types';
import { drawModel, project, onPlane, sightLine, type ModelView, type PhotoCamera } from './camera';
import { distanceTo, lineField, type Target } from './fit';
import { patches } from './picture-tools';
import { cleanFitted } from './shapefit';
import { sideAxes, spanAlong, type RoughSolid, type Side, type SideShape, type SideShapes } from './sides';
import { morph, traceOutline, type Mask } from './vision';

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Labels grown from seeds (0: none yet) over the pixels of `within`, always across the weakest change of colour first. */
export function growSeeds(seed: Int32Array, height: Float32Array, within: Uint8Array | null, w: number, h: number): Int32Array {
  const LEVELS = 256, out = seed.slice(), queues: number[][] = Array.from({ length: LEVELS }, () => []);
  const level = (i: number) => Math.min(LEVELS - 1, Math.floor(height[i] * 8));
  const seen = new Uint8Array(w * h);
  const push = (i: number, least: number) => {
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= out.length || out[j] || seen[j] || (within && !within[j])) continue;
      seen[j] = 1;
      queues[Math.max(least, level(j))].push(j);
    }
  };
  for (let i = 0; i < out.length; i++) if (out[i]) push(i, 0);
  for (let l = 0; l < LEVELS; l++) for (let q = 0; q < queues[l].length; q++) {
    const i = queues[l][q], x = i % w;
    // the label of the neighbour that is most like it
    let best = 0, low = Infinity;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < out.length && out[j] && height[j] < low) { low = height[j]; best = out[j]; }
    out[i] = best;
    push(i, l);
  }
  return out;
}

/** How sharply the colour changes at each pixel, and where a line runs. */
function steepness(lab: Float32Array, w: number, h: number): { height: Float32Array; on: Uint8Array } {
  // faint lines count too: two faces of one part differ by their light alone
  const f = lineField(lab, w, h, null, 1), out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(f.gx[i], f.gy[i]);
  return { height: out, on: f.on };
}

/**
 * Where a line of the picture runs through the middle of a drawn face, only the
 * largest piece is sure to be that face: what lies beyond the line may well be the next one.
 * (Only for the faces turned to the drawn side: the others of a part share one label.)
 */
function largestPieces(seed: Int32Array, on: Uint8Array, w: number): void {
  const piece = new Int32Array(seed.length), size: number[] = [0], label: number[] = [0], best = new Map<number, number>();
  for (let s = 0; s < seed.length; s++) {
    if (seed[s] <= 0 || !(seed[s] & 1) || piece[s] || on[s]) continue;
    const run = [s], k = size.length;
    piece[s] = k;
    for (let q = 0; q < run.length; q++) {
      const i = run[q], x = i % w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < seed.length && !piece[j] && !on[j] && seed[j] === seed[s]) { piece[j] = k; run.push(j); }
    }
    size.push(run.length); label.push(seed[s]);
    if (run.length > (size[best.get(seed[s]) ?? 0])) best.set(seed[s], k);
  }
  for (let i = 0; i < seed.length; i++) if (seed[i] > 0 && seed[i] & 1 && best.has(seed[i]) && size[piece[i]] < 0.5 * size[best.get(seed[i])!]) seed[i] = 0;
}

export interface Faces {
  w: number;
  h: number;
  cam: PhotoCamera;
  view: ModelView;
  names: string[];
  /** For each pixel 1 + 2·part for the face turned to the drawn side, 2 + 2·part for its other faces, −1 for the background. */
  label: Int32Array;
  mask: Uint8Array;
  lab: Float32Array;
}

/** The part of the picture each part's faces cover. `slack` is how far, in pixels, its edges may still be off; `pieces` lets a line through the middle of a face end it. */
export function facesOf(rough: RoughSolid, side: Side, t: Target, slack: number, pieces = false): Faces | null {
  if (!t.mask) return null;
  const { w, h } = t, cam = t.camera, view = drawModel(rough.meshes, cam, w, h), n = w * h;
  const f = sideAxes(side).axes.toward, facing: Vec3 = [dot(f, cam.right), dot(f, cam.up), dot(f, cam.toward)];
  const own = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (view.id[i] < 0) continue;
    const c = view.normal[3 * i] * facing[0] + view.normal[3 * i + 1] * facing[1] + view.normal[3 * i + 2] * facing[2];
    own[i] = 2 * view.id[i] + (c > 0.94 ? 1 : 2);
  }
  // the middle of each face, well inside its edges
  const border = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || own[i] !== own[i - 1] || own[i] !== own[i + 1] || own[i] !== own[i - w] || own[i] !== own[i + w]) border[i] = 1; }
  const deep = distanceTo(border, w, h, 4 * slack), most = new Map<number, number>();
  for (let i = 0; i < n; i++) if (own[i] && t.mask[i]) most.set(own[i], Math.max(most.get(own[i]) ?? 0, deep[i]));
  const seed = new Int32Array(n), away = distanceTo(t.mask, w, h, 4);
  for (let i = 0; i < n; i++) {
    if (away[i] >= 2) { seed[i] = -1; continue; }
    if (own[i] && t.mask[i] && deep[i] >= Math.min(slack, 0.55 * most.get(own[i])!) && deep[i] >= 1.5) seed[i] = own[i];
  }
  const { height, on } = steepness(t.lab, w, h);
  if (pieces) largestPieces(seed, on, w);
  return { w, h, cam, view, names: rough.names, label: growSeeds(seed, height, null, w, h), mask: t.mask, lab: t.lab };
}

export interface Traced { part: string; rings: Vec2[][]; was: Vec2[][]; }

const areaOf = (p: Vec2[]) => Math.abs(p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * y; }, 0) / 2);

/** Fills rings (even-odd) into a mask. */
function fill(rings: Vec2[][], w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const cut: number[] = [], py = y + 0.5;
    for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [ax, ay] = ring[i], [bx, by] = ring[j]; if ((ay > py) !== (by > py)) cut.push(((bx - ax) * (py - ay)) / (by - ay) + ax); }
    cut.sort((p, q) => p - q);
    for (let i = 0; i + 1 < cut.length; i += 2) for (let x = Math.max(0, Math.ceil(cut[i] - 0.5)); x < Math.min(w, cut[i + 1] - 0.5); x++) out[y * w + x] = 1;
  }
  return out;
}

/** The part of a mask that has something in it, with some room round it. */
function cropped(m: Uint8Array, w: number, h: number, room: number): { m: Uint8Array; w: number; h: number; x: number; y: number } | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (m[i]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - room); y0 = Math.max(0, y0 - room); x1 = Math.min(w, x1 + 1 + room); y1 = Math.min(h, y1 + 1 + room);
  const W = x1 - x0, H = y1 - y0, out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) out.set(m.subarray((y + y0) * w + x0, (y + y0) * w + x1), y * W);
  return { m: out, w: W, h: H, x: x0, y: y0 };
}

/** The largest piece of a mask, with everything inside it filled. */
function solidPiece(m: Uint8Array, w: number, h: number): Uint8Array | null {
  const list = patches(m, w, h, 1);
  if (!list.length) return null;
  const big = list.reduce((a, b) => (b.pixels.length > a.pixels.length ? b : a)), out = new Uint8Array(w * h);
  for (const i of big.pixels) out[i] = 1;
  for (const reg of patches(out, w, h, 0)) if (!reg.touchesEdge) for (const i of reg.pixels) out[i] = 1;
  return out;
}

const lift = (side: Side, d: number, [a, b]: Vec2): Vec3 => { const { across, up, through } = sideAxes(side), q: Vec3 = [0, 0, 0]; q[across] = a; q[up] = b; q[through] = d; return q; };

/** The outline of a part's flat face as the picture has it, on the side's own axes, or null when the face is not flat or hardly shows. */
export function traceFace(all: SideShapes, side: Side, shape: SideShape, F: Faces, tol: number, size: number): Vec2[][] | null {
  const own = F.names.indexOf(shape.part), { w, h, view } = F, { axes, through, across, up } = sideAxes(side);
  if (own < 0) return null;
  const span = spanAlong(all, through, shape.part);
  if (!span) return null;
  const d = Math.sign(axes.toward[through]) > 0 ? span.hi : span.lo;
  let flat = 0, seen = 0;
  const face = new Uint8Array(w * h);
  for (let i = 0; i < face.length; i++) {
    if (F.label[i] === 2 * own + 1) { face[i] = 1; flat++; }
    if (view.id[i] === own) seen++;
  }
  if (flat < 60 || flat < 0.3 * seen) return null;
  const pixel = (q: Vec2): Vec2 => { const p = project(F.cam, lift(side, d, q)); return [p[0], p[1]]; };
  // where something nearer hides it, its outline stays as drawn
  const drawn = fill(shape.rings.slice(0, 1).map((ring) => ring.map(pixel)), w, h);
  let hidden = 0, whole = 0;
  for (let i = 0; i < face.length; i++) {
    if (!drawn[i]) continue;
    whole++;
    const l = F.label[i];
    if (l > 0 && Math.floor((l - 1) / 2) !== own && view.id[i] >= 0 && view.id[i] !== own) { face[i] = 1; hidden++; }
  }
  if (hidden > 0.6 * whole) return null;
  // notches and spurs narrower than this are noise, unless the part itself is that thin
  const c = cropped(face, w, h, 8)!;
  const wide = distanceTo(Uint8Array.from(c.m, (v) => (v ? 0 : 1)), c.w, c.h, 40).reduce((m, v) => Math.max(m, v), 0), R = Math.max(1, Math.min(Math.round(0.0045 * size), Math.floor(0.4 * wide)));
  const even = morph(morph(c.m, c.w, c.h, R, true), c.w, c.h, R, false), piece = solidPiece(morph(morph(even, c.w, c.h, R, false), c.w, c.h, R, true), c.w, c.h);
  if (!piece) return null;
  const n = piece.reduce((s, v) => s + v, 0);
  if (n < 0.55 * whole || n > 1.7 * whole) return null;
  const m: Mask = { data: piece, width: c.w, height: c.h };
  const got = cleanFitted(traceOutline(m), { closed: true, tol }).points.map(([x, y]): Vec2 => [x + c.x, y + c.y]);
  const normal: Vec3 = [0, 0, 0];
  normal[through] = 1;
  const ring = got.map(([x, y]) => onPlane(F.cam, x, y, normal, d)).flatMap((p) => (p ? [[p[across], p[up]] as Vec2] : []));
  return ring.length < 3 ? null : [ring];
}

/** A few dozen pixels read as the plain shape they are most like: a slot with round ends, an ellipse or a rectangle, at any slant; null when they are none of these. */
export function plainShape(pixels: number[], w: number): Vec2[] | null {
  const n = pixels.length, at = pixels.map((i): Vec2 => [(i % w) + 0.5, Math.floor(i / w) + 0.5]), c = [0, 1].map((k) => at.reduce((s, p) => s + p[k], 0) / n) as Vec2;
  let xx = 0, xy = 0, yy = 0;
  for (const [x, y] of at) { xx += (x - c[0]) ** 2; xy += (x - c[0]) * (y - c[1]); yy += (y - c[1]) ** 2; }
  const on = new Set(pixels), first = 0.5 * Math.atan2(2 * xy, xx - yy);
  let best: { v: number; ring: Vec2[] } = { v: 0, ring: [] };
  const spread = (t: number) => { const u: Vec2 = [Math.cos(t), Math.sin(t)], sort = (d: Vec2) => at.map((p) => (p[0] - c[0]) * d[0] + (p[1] - c[1]) * d[1]).sort((a, b) => a - b), A = sort(u), B = sort([-u[1], u[0]]); return { u, a: (A[n - 1] - A[0]) / 2 + 0.5, b: (B[n - 1] - B[0]) / 2 + 0.5, ma: (A[n - 1] + A[0]) / 2, mb: (B[n - 1] + B[0]) / 2 }; };
  for (const turn of [0, -0.09, 0.09, -0.18, 0.18]) {
    const { u, a, b, ma, mb } = spread(first + turn), v: Vec2 = [-u[1], u[0]], m: Vec2 = [c[0] + ma * u[0] + mb * v[0], c[1] + ma * u[1] + mb * v[1]];
    for (const fa of [1, 0.94]) for (const fb of [1, 0.88, 0.76]) {
      const A = a * fa, B = b * fb, r = Math.min(A, B), e = Math.max(0, A - r), f = Math.max(0, B - r);
      const shapes: Array<[(x: number, y: number) => boolean, () => Vec2[]]> = [
        [(x, y) => Math.hypot(Math.max(0, Math.abs(x) - e), Math.max(0, Math.abs(y) - f)) <= r, () => Array.from({ length: 16 }, (_, k): Vec2 => { const t = ((k + 0.5) / 16) * 2 * Math.PI; return [Math.sign(Math.cos(t)) * e + r * Math.cos(t), Math.sign(Math.sin(t)) * f + r * Math.sin(t)]; })],
        [(x, y) => (x / A) ** 2 + (y / B) ** 2 <= 1, () => Array.from({ length: 20 }, (_, k): Vec2 => [A * Math.cos((k / 10) * Math.PI), B * Math.sin((k / 10) * Math.PI)])],
        [(x, y) => Math.abs(x) <= A && Math.abs(y) <= B, () => [[-A, -B], [A, -B], [A, B], [-A, B]]],
      ];
      for (const [inside, ring] of shapes) {
        let both = 0, all = 0;
        const R = Math.ceil(Math.hypot(A, B)) + 1;
        for (let y = Math.floor(m[1]) - R; y <= m[1] + R; y++) for (let x = Math.floor(m[0]) - R; x <= m[0] + R; x++) {
          const dx = x + 0.5 - m[0], dy = y + 0.5 - m[1], i = inside(dx * u[0] + dy * u[1], dx * v[0] + dy * v[1]), o = x >= 0 && x < w && y >= 0 && on.has(y * w + x);
          if (i && o) both++;
          if (i || o) all++;
        }
        const share = both / Math.max(1, all);
        if (share > best.v + 0.01) best = { v: share, ring: ring().map(([x, y]) => [m[0] + x * u[0] + y * v[0], m[1] + x * u[1] + y * v[1]]) };
      }
    }
  }
  return best.v > 0.84 ? best.ring : null;
}

/** An opening the picture shows in a part's face. */
export interface Opening { part: string; ring: Vec2[]; area: number }

/** The patches inside each part's faces that are much darker or lighter than it: slots, vents, windows. */
export function openingsIn(side: Side, F: Faces, least: number): Opening[] {
  const { w, h, view, lab } = F, { across, up } = sideAxes(side), out: Opening[] = [];
  F.names.forEach((part, own) => {
    const inside = new Uint8Array(w * h), L: number[][] = [[], [], []];
    let n = 0;
    for (let i = 0; i < inside.length; i++) if (Math.floor((F.label[i] - 1) / 2) === own && F.label[i] > 0 && F.mask[i]) { inside[i] = 1; n++; if (n % 7 === 0) for (let c = 0; c < 3; c++) L[c].push(lab[3 * i + c]); }
    if (n < 12 * least) return;
    const mid = L.map((v) => v.sort((a, b) => a - b)[v.length >> 1]);
    const odd = new Uint8Array(w * h);
    for (let i = 0; i < odd.length; i++) if (inside[i] && Math.hypot(lab[3 * i] - mid[0], 1.5 * (lab[3 * i + 1] - mid[1]), 1.5 * (lab[3 * i + 2] - mid[2])) > 20) odd[i] = 1;
    const c = cropped(odd, w, h, 4);
    if (!c) return;
    const inner = new Uint8Array(c.w * c.h);
    for (let y = 0; y < c.h; y++) inner.set(inside.subarray((y + c.y) * w + c.x, (y + c.y) * w + c.x + c.w), y * c.w);
    const core = morph(inner, c.w, c.h, 2, false);
    for (const reg of patches(morph(morph(c.m, c.w, c.h, 1, false), c.w, c.h, 1, true), c.w, c.h, 1)) {
      if (reg.pixels.length < least || reg.pixels.length > 0.25 * n) continue;
      // all inside the part, not a shadow along its edge
      if (reg.pixels.some((i) => !core[i])) continue;
      const m: Mask = { data: new Uint8Array(c.w * c.h), width: c.w, height: c.h };
      for (const i of reg.pixels) m.data[i] = 1;
      const line = (plainShape(reg.pixels, c.w) ?? cleanFitted(traceOutline(m), { closed: true, tol: 1 }).points).map(([x, y]): Vec2 => [x + c.x, y + c.y]);
      const faces: number[][] = [];
      const ring = line.flatMap(([x, y]): Vec2[] => {
        // on the surface the drawing has there
        const i = Math.min(h - 1, Math.max(0, Math.floor(y))) * w + Math.min(w - 1, Math.max(0, Math.floor(x)));
        if (view.id[i] !== own) return [];
        faces.push([view.normal[3 * i], view.normal[3 * i + 1], view.normal[3 * i + 2]]);
        const { from, dir } = sightLine(F.cam, x, y), k = (view.depth[i] - dot([0, 1, 2].map((q) => from[q] - F.cam.centre[q]), F.cam.toward)) / dot(dir, F.cam.toward);
        return [[from[across] + k * dir[across], from[up] + k * dir[up]]];
      });
      // over an edge of the drawing it would come out bent: the section drawn there is not the real one
      if (faces.some((q) => dot(q, faces[0]) < 0.9)) continue;
      if (ring.length >= 4 && ring.length >= 0.8 * line.length) out.push({ part, ring, area: areaOf(ring) });
    }
  });
  return out;
}
