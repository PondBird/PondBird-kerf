/**
 * The sides of an object that its pictures do not show, drawn before it is
 * built. The assistant gives each side as flat shapes in world mm, by part.
 * Here the sides are checked against each other (a part must be as tall from
 * the front as from the right), joined into a rough solid that can be held up
 * to the real picture, and turned into pictures with an exact camera, so the
 * picture commands can measure from them and compare with them.
 */
import { smoothClosed2, withoutRepeats } from '../core/curves';
import { evalWith } from '../core/expr';
import { kernel } from '../core/kernel';
import type { SavedOutline, Vec2 } from '../core/types';
import type { CrossSection, Manifold, Mat4, Vec2 as MVec2 } from 'manifold-3d';
import { axesFor, type DrawnMesh, type PhotoCamera } from './camera';
import { meshOfSolid } from './toolkit';
import type { Mask, Pixels } from './vision';

export const SIDES = ['front', 'right', 'back', 'left', 'top', 'bottom'] as const;
export type Side = (typeof SIDES)[number];
export const OPPOSITE: Record<Side, Side> = { front: 'back', back: 'front', left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
const TURN: Record<Side, [number, number]> = { front: [0, 0], right: [90, 0], back: [180, 0], left: [-90, 0], top: [0, 90], bottom: [0, -90] };
const AXIS = ['x', 'y', 'z'] as const;
const SIZE_WORD = ['width', 'depth', 'height'];

/** One shape on a side, in that side's two world axes: [x, z] from the front and back, [y, z] from the left and right, [x, y] from above and below. */
export interface SideShape {
  part: string;
  /** The outline and any openings, filled by the even-odd rule. Empty for a line. */
  rings: Vec2[][];
  /** A line drawn on the part (a seam, a groove), which gives it no size. */
  seam: Vec2[] | null;
  /** The assistant says it took it from the picture. */
  said: boolean;
  /** Taken from the picture, not guessed: what the assistant says, until checkLines settles it. */
  seen: boolean;
  /** For each ring (or the seam), whether the stretch from each point to the next lies on a line of the picture. */
  checked?: boolean[][];
  color: string | null;
  /** The mirror image of the shape before it. */
  mirrored: boolean;
}
export type SideShapes = Partial<Record<Side, SideShape[]>>;

/** What the assistant drew last in this conversation. */
export interface DrawnSides {
  /** The picture they complete. */
  image: number;
  shapes: SideShapes;
  /** The number each side has as a picture. */
  pictures: Partial<Record<Side, number>>;
  /** Each part's outline from each side, for build_model: "front_body". */
  outlines: Record<string, SavedOutline>;
  /** The user has not answered yet: nothing is built until then. */
  waiting: boolean;
  /** The drawing may be shown to the user: it lines up with the picture, or the tries to make it do so are used up. */
  ready: boolean;
  /** Drawings in a row that did not line up. */
  tries: number;
  /** Parts that lie where the picture shows them, seen through this camera: they stay there when others are corrected. */
  settled: string[];
  camera: PhotoCamera | null;
  /** Parts whose numbers Kerf changed to fit the picture: what the assistant says of one later counts for its other sides too. */
  changed: string[];
  /** Main parts that do not fit the picture. */
  poor: string[];
  /** Small parts that the picture does not clearly show where they are drawn. */
  unsure: string[];
  /** How much of it overlaps the object in the picture, in percent; null when that could not be told. */
  overlap: number | null;
  /** What was still wrong with it, for the assistant. */
  faults: string[];
  /** Parts already pointed out as plain boxes where the picture shows more. */
  told: string[];
  /** The sheet as the user sees it, when pictures can be drawn here. */
  sheet: string | null;
}

/** Which world axes run across, up and through a side, and which way round it is seen. */
export function sideAxes(side: Side) {
  const axes = axesFor(...TURN[side]);
  const through = (side === 'left' || side === 'right' ? 0 : side === 'top' || side === 'bottom' ? 2 : 1) as 0 | 1 | 2;
  const across = (through === 0 ? 1 : 0) as 0 | 1, up = (through === 2 ? 1 : 2) as 1 | 2;
  return { axes, through, across, up, flipA: Math.sign(axes.right[across]), flipB: Math.sign(axes.up[up]) };
}

// ---------------------------------------------------------------- reading what was given

type Raw = Record<string, any>;
const area = (p: Vec2[]) => p.reduce((s, [x, y], i) => { const [a, b] = p[(i + 1) % p.length]; return s + x * b - a * y; }, 0) / 2;
const ccw = (p: Vec2[]) => (area(p) < 0 ? [...p].reverse() : p);

function roundedRect(x0: number, y0: number, x1: number, y1: number, r: number): Vec2[] {
  if (!(r > 0)) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const q = Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2), out: Vec2[] = [];
  ([[x1 - q, y0 + q, -90], [x1 - q, y1 - q, 0], [x0 + q, y1 - q, 90], [x0 + q, y0 + q, 180]] as const).forEach(([cx, cy, from]) => {
    for (let k = 0; k <= 6; k++) { const t = ((from + 15 * k) * Math.PI) / 180; out.push([cx + q * Math.cos(t), cy + q * Math.sin(t)]); }
  });
  return out;
}

const disc = (cx: number, cy: number, r: number, n = 48): Vec2[] => Array.from({ length: n }, (_, k) => [cx + r * Math.cos((2 * Math.PI * k) / n), cy + r * Math.sin((2 * Math.PI * k) / n)]);

/** Overlapping rings joined into one outline with its openings. */
function joined(rings: Vec2[][]): Vec2[][] {
  const { CrossSection: CS } = kernel();
  const cs = new CS(rings.map(ccw) as MVec2[][], 'NonZero');
  try { return cs.toPolygons().map((p) => p.map((q) => [q[0], q[1]] as Vec2)); } finally { cs.delete(); }
}

/** A stripe of even width along a line, with round ends and bends. */
function band(line: Vec2[], width: number): Vec2[][] {
  const h = width / 2, rings: Vec2[][] = line.map(([x, y]) => disc(x, y, h, 20));
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1], l = Math.hypot(bx - ax, by - ay);
    if (l < 1e-6) continue;
    const nx = (-(by - ay) / l) * h, ny = ((bx - ax) / l) * h;
    rings.push([[ax - nx, ay - ny], [bx - nx, by - ny], [bx + nx, by + ny], [ax + nx, ay + ny]]);
  }
  return joined(rings);
}

/** Reads the shapes of one side: numbers may be expressions in the named sizes, and points a saved outline. */
export function readShapes(list: Raw[], side: Side, vars: Record<string, number>, saved: Record<string, SavedOutline>): SideShape[] {
  return list.flatMap((raw, i) => {
    const where = `${side}, shape ${i + 1}${raw.part ? ` (${raw.part})` : ''}`;
    const num = (v: unknown, what: string): number => {
      let n: number;
      try { n = typeof v === 'number' ? v : evalWith(String(v), vars); } catch (e) { throw new Error(`${where}, ${what}: ${(e as Error).message}`); }
      if (!Number.isFinite(n)) throw new Error(`${where}, ${what} is not a number`);
      return n;
    };
    const pts = (v: unknown[], what: string) => v.map((q, k) => { const p = q as unknown[]; return [num(p[0], `${what}[${k}]`), num(p[1], `${what}[${k}]`)] as Vec2; });
    const outline = (s: Raw, what: string): Vec2[][] => {
      if (s.rect) {
        const [a, b, c, d] = (s.rect as unknown[]).map((v) => num(v, `${what}rect`));
        return [roundedRect(Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d), s.round !== undefined ? num(s.round, `${what}round`) : 0)];
      }
      if (s.circle) { const [a, b, d] = (s.circle as unknown[]).map((v) => num(v, `${what}circle`)); return [disc(a, b, d / 2)]; }
      if (typeof s.points === 'string') {
        const o = saved[s.points.replace(/^@/, '')];
        if (!o) throw new Error(`${where}: there is no saved outline "${s.points}"${Object.keys(saved).length ? ` (saved: ${Object.keys(saved).map((k) => `@${k}`).join(', ')})` : ''}`);
        return [o.points, ...o.holes];
      }
      if (s.points) { const p = pts(s.points as unknown[], `${what}points`); return [s.smooth ? smoothClosed2(p, 8) : withoutRepeats(p)]; }
      if (s.line && s.width !== undefined) { const w = num(s.width, `${what}width`); if (w > 0) return band(pts(s.line as unknown[], `${what}line`), w); }
      return [];
    };
    if (!raw.part) throw new Error(`${where}: say which part it is with part, the same name on every side`);
    let rings = outline(raw, '');
    const seam = !rings.length && raw.line ? pts(raw.line as unknown[], 'line') : null;
    if (!rings.length && !seam) throw new Error(`${where} needs one of rect, circle, points or line`);
    if (!seam) {
      if (Math.abs(area(rings[0])) < 1e-6) throw new Error(`${where} has no area`);
      rings = [ccw(rings[0]), ...rings.slice(1), ...((raw.holes as Raw[] | undefined) ?? []).flatMap((s, k) => outline(s, `holes[${k}].`))];
    }
    const one: SideShape = { part: String(raw.part), rings, seam, said: raw.seen === true, seen: raw.seen === true, color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toLowerCase() : null, mirrored: false };
    if (!raw.mirror) return [one];
    const flip = (p: Vec2[]) => p.map(([a, b]) => [-a, b] as Vec2).reverse();
    return [one, { ...one, rings: one.rings.map(flip), seam: seam && flip(seam), mirrored: true }];
  });
}

/** A side with some of its parts drawn again: they keep their place in the pile, new ones come nearest. */
export function mergeShapes(old: SideShape[], now: SideShape[]): SideShape[] {
  const again = new Set(now.map((s) => s.part)), placed = new Set<string>();
  const out = old.flatMap((s) => {
    if (!again.has(s.part)) return [s];
    if (placed.has(s.part)) return [];
    placed.add(s.part);
    return now.filter((q) => q.part === s.part);
  });
  return [...out, ...now.filter((s) => !placed.has(s.part))];
}

// ---------------------------------------------------------------- do they agree

type Span = { lo: number; hi: number; seen: boolean };
const spanOf = (shapes: SideShape[], k: 0 | 1): Span | null => {
  let lo = Infinity, hi = -Infinity, atLo = false, atHi = false;
  for (const s of shapes) s.rings.forEach((ring, n) => ring.forEach((q, i) => {
    // an end is measured when the line that runs along it is, not one that only reaches it
    const m = ring.length, c = s.checked?.[n], p = ring[(i + m - 1) % m], t = ring[(i + 1) % m];
    const flat = (v: Vec2) => Math.abs(v[k] - q[k]) < Math.abs(v[1 - k] - q[1 - k]);
    const seen = c ? (c[i] && flat(t)) || (c[(i + m - 1) % m] && flat(p)) : s.seen;
    if (q[k] < lo - 1e-6) { lo = q[k]; atLo = seen; } else if (seen && q[k] < lo + 1e-6) atLo = true;
    if (q[k] > hi + 1e-6) { hi = q[k]; atHi = seen; } else if (seen && q[k] > hi - 1e-6) atHi = true;
  }));
  return hi > lo ? { lo, hi, seen: atLo && atHi } : null;
};
const both = (a: SideShape[] | undefined, b: SideShape[] | undefined) => (a?.some((s) => s.rings.length) ? a : b ?? []);
/** The shapes seen along each axis: a side and the one opposite have the same outline, so either will do. */
const along = (all: SideShapes, only?: string): Record<0 | 1 | 2, SideShape[]> => {
  const of = (l: SideShape[] | undefined) => l?.filter((s) => s.rings.length && (!only || s.part === only));
  return { 0: both(of(all.right), of(all.left)), 1: both(of(all.front), of(all.back)), 2: both(of(all.top), of(all.bottom)) };
};
/** For each world axis, the two directions it can be measured from, with the coordinate it is there. */
const MEASURED: Record<0 | 1 | 2, Array<{ from: 0 | 1 | 2; k: 0 | 1; word: string }>> = {
  0: [{ from: 1, k: 0, word: 'the front' }, { from: 2, k: 0, word: 'above' }],
  1: [{ from: 0, k: 0, word: 'the side' }, { from: 2, k: 1, word: 'above' }],
  2: [{ from: 1, k: 1, word: 'the front' }, { from: 0, k: 1, word: 'the side' }],
};
const r1 = (v: number) => { const x = Math.round(v * 10) / 10; return Object.is(x, -0) ? 0 : x; };

/** How far a part (or the whole object) reaches along a world axis, as the sides that show it say. */
export function spanAlong(all: SideShapes, axis: 0 | 1 | 2, part?: string): Span | null {
  const a = along(all, part);
  for (const { from, k } of MEASURED[axis]) { const s = spanOf(a[from], k); if (s) return s; }
  return null;
}

/**
 * From where to where a part reaches through a side at [a, b] on it, as the other
 * sides show it there: at the top of an octagon only as far as its top face goes.
 */
export function reachAt(all: SideShapes, part: string, side: Side, [a, b]: Vec2): [number, number] | null {
  const { through, across, up } = sideAxes(side), shown = along(all, part);
  let out: [number, number] | null = null;
  for (const [axis, v] of [[up, b], [across, a]] as Array<[0 | 1 | 2, number]>) {
    // the direction that shows both this axis and the depth
    const from = ([0, 1, 2] as const).find((k) => k !== axis && k !== through)!, l = shown[from], own = MEASURED[axis].find((q) => q.from === from)!.k, deep = (1 - own) as 0 | 1;
    const span = spanOf(l, own);
    if (!span) continue;
    const at = v + 0.02 * ((span.lo + span.hi) / 2 - v);
    let lo = Infinity, hi = -Infinity;
    for (const s of l) for (const ring of s.rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const p = ring[j], q = ring[i];
      if ((p[own] > at) === (q[own] > at)) continue;
      const d = p[deep] + ((at - p[own]) / (q[own] - p[own])) * (q[deep] - p[deep]);
      lo = Math.min(lo, d); hi = Math.max(hi, d);
    }
    if (hi < lo) continue;
    out = out ? [Math.max(out[0], lo), Math.min(out[1], hi)] : [lo, hi];
  }
  return out && out[1] >= out[0] ? out : null;
}

export const partsOf = (all: SideShapes): string[] => [...new Set(SIDES.flatMap((s) => all[s]?.map((q) => q.part) ?? []))];

/** The object's box as drawn, with whether each size was measured in the picture. */
export function sizeOf(all: SideShapes): Array<Span | null> {
  const a = along(all);
  return ([0, 1, 2] as const).map((axis) => MEASURED[axis].map(({ from, k }) => spanOf(a[from], k)).reduce<Span | null>((m, s) => (!s ? m : !m ? s : { lo: Math.min(m.lo, s.lo), hi: Math.max(m.hi, s.hi), seen: m.seen || s.seen }), null));
}

export interface SideCheck {
  /** Sizes that differ from one side to another, in words. */
  disagree: string[];
  /** Parts of some size drawn from one direction only, so their other size is open. */
  open: string[];
}

/** Whether the sides belong to one object: each part must have the same size and place wherever it is drawn. */
export function checkSides(all: SideShapes): SideCheck {
  const size = sizeOf(all), big = Math.max(...size.map((s) => (s ? s.hi - s.lo : 0)), 1e-6);
  const disagree: string[] = [], open: string[] = [];
  const compare = (name: string, a: Record<0 | 1 | 2, SideShape[]>, slack: number) => {
    for (const axis of [0, 1, 2] as const) {
      const [p, q] = MEASURED[axis].map(({ from, k, word }) => ({ s: spanOf(a[from], k), word }));
      if (!p.s || !q.s) continue;
      if (Math.max(Math.abs(p.s.lo - q.s.lo), Math.abs(p.s.hi - q.s.hi)) <= slack) continue;
      disagree.push(`${name}: ${AXIS[axis]} runs from ${r1(p.s.lo)} to ${r1(p.s.hi)} seen from ${p.word}, but from ${r1(q.s.lo)} to ${r1(q.s.hi)} seen from ${q.word}.`);
    }
  };
  for (const part of partsOf(all)) {
    const a = along(all, part), from = ([0, 1, 2] as const).filter((k) => a[k].length);
    compare(part, a, Math.max(0.6, 0.012 * big));
    if (from.length === 1) {
      const s = a[from[0]], w = spanOf(s, 0), h = spanOf(s, 1);
      if (w && h && Math.max(w.hi - w.lo, h.hi - h.lo) > 0.18 * big && Math.min(w.hi - w.lo, h.hi - h.lo) > 0.03 * big) open.push(`${part} (its ${SIZE_WORD[from[0]]})`);
    }
  }
  // the whole only when no single part explains it
  if (!disagree.length && !open.length) compare('The whole object', along(all), Math.max(1, 0.025 * big));
  return { disagree, open };
}

/**
 * Parts added to a side drawn before go into the pile where the other sides put
 * them (a magazine under the receiver seen from above), not simply on top.
 */
export function placeAdded(all: SideShapes, side: Side, added: Set<string>): SideShape[] {
  const list = all[side] ?? [], { axes, through } = sideAxes(side), toward = Math.sign(axes.toward[through]);
  /** How near to the viewer the part comes, as another side shows it. */
  const near = (part: string): number | null => {
    const a = along(all, part);
    for (const { from, k } of MEASURED[through]) { const s = spanOf(a[from], k); if (s) return toward > 0 ? s.hi : -s.lo; }
    return null;
  };
  const out = list.filter((s) => !added.has(s.part));
  for (const part of new Set(list.filter((s) => added.has(s.part)).map((s) => s.part))) {
    const mine = near(part), shapes = list.filter((s) => s.part === part);
    const at = mine === null ? -1 : out.findIndex((s) => { const v = near(s.part); return v !== null && v > mine + 1e-6; });
    out.splice(at < 0 ? out.length : at, 0, ...shapes);
  }
  return out;
}

// ---------------------------------------------------------------- the rough solid

export interface RoughSolid { names: string[]; meshes: DrawnMesh[]; colors: Array<string | null> }

/** Outlines pushed through along one axis: [a, b] in the side's axes, `through` from −L to L. */
const PUSH: Record<0 | 1 | 2, Mat4> = {
  // [y, z] along x, [x, z] along −y, [x, y] along z: each keeps its right-handed turn
  0: [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1],
  1: [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1],
  2: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
};

/** Each part drawn from two directions or more as what fits inside all its outlines (`only` one of them, when it is named). */
export function roughSolid(all: SideShapes, only?: string): RoughSolid {
  const { CrossSection: CS } = kernel();
  const out: RoughSolid = { names: [], meshes: [], colors: [] };
  const L = 2 * Math.max(1, ...sizeOf(all).flatMap((s) => (s ? [Math.abs(s.lo), Math.abs(s.hi)] : [])));
  for (const part of only ? [only] : partsOf(all)) {
    const a = along(all, part), from = ([0, 1, 2] as const).filter((k) => a[k].length);
    if (from.length < 2) continue;
    const trash: Array<{ delete(): void }> = [];
    const keep = <T extends { delete(): void }>(x: T): T => { trash.push(x); return x; };
    try {
      let solid: Manifold | null = null;
      for (const k of from) {
        let flat: CrossSection | null = null;
        for (const s of a[k]) { const one = keep(new CS(s.rings as MVec2[][], 'EvenOdd')); flat = flat ? keep(flat.add(one)) : one; }
        const push = keep(keep(flat!.extrude(2 * L, 0, 0, [1, 1], true)).transform(PUSH[k]));
        solid = solid ? keep(solid.intersect(push)) : push;
      }
      if (!solid || solid.isEmpty() || solid.volume() < 1e-6) continue;
      out.names.push(part); out.meshes.push(meshOfSolid(solid));
      out.colors.push(from.flatMap((k) => a[k]).find((s) => s.color)?.color ?? null);
    } finally {
      for (const x of trash) x.delete();
    }
  }
  return out;
}

// ---------------------------------------------------------------- a side as a picture

/** The shapes under each pixel (index of the nearest one, −1 for none), rows running down. */
export function rasterSide(side: Side, shapes: SideShape[], mm: number, box: [number, number, number, number], w: number, h: number): Int16Array {
  const { flipA, flipB } = sideAxes(side), at = new Int16Array(w * h).fill(-1);
  // world [a, b] to pixels: the box's left and top as seen
  const X = (a: number) => (flipA > 0 ? a - box[0] : box[2] - a) / mm, Y = (b: number) => (flipB > 0 ? box[3] - b : b - box[1]) / mm;
  shapes.forEach((s, n) => {
    const rings = s.rings.map((ring) => ring.map(([a, b]) => [X(a), Y(b)] as Vec2));
    let y0 = Infinity, y1 = -Infinity;
    for (const ring of rings) for (const q of ring) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, Math.ceil(y1)); y++) {
      const cut: number[] = [], py = y + 0.5;
      for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[i], [bx, by] = ring[j];
        if ((ay > py) !== (by > py)) cut.push(((bx - ax) * (py - ay)) / (by - ay) + ax);
      }
      cut.sort((p, q) => p - q);
      for (let i = 0; i + 1 < cut.length; i += 2) for (let x = Math.max(0, Math.ceil(cut[i] - 0.5)); x < Math.min(w, cut[i + 1] - 0.5); x++) at[y * w + x] = n;
    }
  });
  return at;
}

export const sideBox = (shapes: SideShape[]): [number, number, number, number] | null => {
  const a = spanOf(shapes, 0), b = spanOf(shapes, 1);
  return a && b ? [a.lo, b.lo, a.hi, b.hi] : null;
};

export const rgbOf = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const PLAIN: [number, number, number] = [205, 211, 220];

/** A side as a clean picture (parts in their colours, dark lines, white behind) with the camera that sees it square on. */
export function pictureOfSide(side: Side, shapes: SideShape[], longest = 1000): { px: Pixels; mask: Mask; camera: PhotoCamera; at: Int16Array } | null {
  const b = sideBox(shapes);
  if (!b) return null;
  const mm = Math.max(b[2] - b[0], b[3] - b[1]) / longest, pad = 30 * mm;
  const box: [number, number, number, number] = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];
  const w = Math.round((box[2] - box[0]) / mm), h = Math.round((box[3] - box[1]) / mm);
  const at = rasterSide(side, shapes, mm, box, w, h), data = new Uint8ClampedArray(4 * w * h), mask = new Uint8Array(w * h);
  const ink = (i: number, c: readonly number[]) => { data[4 * i] = c[0]; data[4 * i + 1] = c[1]; data[4 * i + 2] = c[2]; data[4 * i + 3] = 255; };
  const colors = shapes.map((s) => (s.color ? rgbOf(s.color) : PLAIN));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, n = at[i];
    if (n >= 0) mask[i] = 1;
    const line = (x + 1 < w && at[i + 1] !== n) || (y + 1 < h && at[i + w] !== n) || (x > 0 && at[i - 1] !== n && n >= 0);
    ink(i, line ? [40, 48, 66] : n >= 0 ? colors[n] : [255, 255, 255]);
  }
  const { axes, flipA, flipB } = sideAxes(side);
  const u = (flipA > 0 ? -box[0] : box[2]) / mm, v = (flipB > 0 ? box[3] : -box[1]) / mm;
  // lines drawn on the parts
  shapes.forEach((s) => s.seam?.forEach((q, k, l) => {
    if (!k) return;
    const p = l[k - 1], P = [u + (flipA * p[0]) / mm, v - (flipB * p[1]) / mm], Q = [u + (flipA * q[0]) / mm, v - (flipB * q[1]) / mm], n = Math.ceil(Math.hypot(Q[0] - P[0], Q[1] - P[1])) + 1;
    for (let t = 0; t <= n; t++) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) { const x = Math.floor(P[0] + ((Q[0] - P[0]) * t) / n) + dx, y = Math.floor(P[1] + ((Q[1] - P[1]) * t) / n) + dy; if (x >= 0 && y >= 0 && x < w && y < h) ink(y * w + x, [40, 48, 66]); }
  }));
  return { at, px: { data, width: w, height: h }, mask: { data: mask, width: w, height: h }, camera: { ...axes, centre: [0, 0, 0], u, v, s: 1 / mm, k: 0, cx: w / 2, cy: h / 2, width: w, height: h } };
}

// ---------------------------------------------------------------- for the assistant to read later

export const plainName = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'part';

/** Every part's outline from every side it is drawn on, by name, for build_model. */
export function outlinesOf(all: SideShapes): Record<string, SavedOutline> {
  const out: Record<string, SavedOutline> = {};
  for (const side of SIDES) for (const s of all[side] ?? []) {
    if (!s.rings.length || s.mirrored) continue;
    const base = `${side}_${plainName(s.part)}`;
    let name = base;
    for (let k = 2; out[name]; k++) name = `${base}_${k}`;
    const round = (ring: Vec2[]) => ring.map(([a, b]) => [Math.round(a * 100) / 100, Math.round(b * 100) / 100] as Vec2);
    out[name] = { points: round(s.rings[0]), holes: s.rings.slice(1).map(round) };
  }
  return out;
}

/** The drawing in words and numbers, for a message that can no longer see the call that made it. */
export function saySides(d: DrawnSides, most = 9000): string {
  const key = (side: string, ring: Vec2[]) => JSON.stringify([side, ring.length, ring[0].map((v) => Math.round(v * 100) / 100)]);
  const names = new Map(Object.entries(d.outlines).map(([k, o]) => [key(k.slice(0, k.indexOf('_')), o.points), k]));
  const lines = (points: number) => SIDES.flatMap((side) => {
    const l = d.shapes[side];
    if (!l?.length) return [];
    const { across, up } = sideAxes(side);
    const say = l.filter((s) => !s.mirrored).map((s) => {
      const twin = l.some((q) => q.mirrored && q.part === s.part) ? ', and mirrored' : '';
      if (s.seam) return `${s.part}: a line through ${JSON.stringify(s.seam.map((q) => q.map(r1)))}${twin}`;
      const ring = s.rings[0], xs = ring.map((q) => q[0]), ys = ring.map((q) => q[1]);
      const name = names.get(key(side, ring));
      const at = `${AXIS[across]} ${r1(Math.min(...xs))} to ${r1(Math.max(...xs))}, ${AXIS[up]} ${r1(Math.min(...ys))} to ${r1(Math.max(...ys))}`;
      return `${s.part} (${s.seen ? 'measured' : 'guessed'}${name ? `, @${name}` : ''}): ${at}${ring.length <= points && ring.length !== 4 ? `, points ${JSON.stringify(ring.map((q) => q.map(r1)))}` : ''}${s.rings.length > 1 ? `, ${s.rings.length - 1} opening${s.rings.length > 2 ? 's' : ''}` : ''}${s.color ? `, ${s.color}` : ''}${twin}`;
    });
    return [`${side}${d.pictures[side] ? ` (picture ${d.pictures[side]})` : ''}, as [${AXIS[across]}, ${AXIS[up]}], far to near: ${say.join('; ')}`];
  }).join('\n');
  const state = d.waiting && !d.ready ? `Not right yet, and the user has not seen it: ${d.faults.join('; ')}.\n` : d.overlap !== null ? `${d.overlap}% of it overlaps the object in the picture${d.faults.length ? `; still wrong when the user saw it: ${d.faults.join('; ')}` : ''}.\n` : '';
  const full = lines(24);
  return (state + (full.length <= most ? full : lines(0))).slice(0, most);
}
