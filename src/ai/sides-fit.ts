/**
 * Lays the drawn sides onto the picture. The assistant says which parts there
 * are and roughly what they look like; where each one is, how big it is and how
 * its outline runs is read off the picture here: every part is moved and sized
 * until the whole covers the subject, then its outline is pulled onto the
 * picture's own lines, and its openings onto the dark shapes that show there.
 */
import type { Vec2, Vec3 } from '../core/types';
import { drawModel, project, scaleCamera, type DrawnMesh, type ModelView, type PhotoCamera } from './camera';
import { pause, scoreMeshes, scoreView, search, type Score, type Target } from './fit';
import type { PictureRef } from './picture';
import { targetOf } from './picture-tools';
import { SIDES, roughSolid, sideAxes, spanAlong, type RoughSolid, type Side, type SideShape, type SideShapes } from './sides';
import { findDetail } from './sides-detail';
import { fitSection } from './sides-section';
import { snapRing, withoutSteps } from './sides-snap';
import { edgeFit, evidenceOf, lineUp, type Evidence } from './sides-check';
import { depthGap, drawnOut, gapOn, insideRing, jointsOf, nearestOn, outlineOn, shapeOf, shared, spoilt, strain, sunk, type Joint } from './sides-join';
import { fitThin, isThin } from './sides-thin';
import { facesOf, openingsIn, traceFace, type Faces } from './sides-trace';

type Axis = 0 | 1 | 2;
const AXES = [0, 1, 2] as const;
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The side of the object the camera looks at most squarely, of those drawn. */
export function facingSide(all: SideShapes, cam: PhotoCamera): Side | null {
  const list = SIDES.filter((s) => all[s]?.some((q) => q.rings.length)).map((s) => ({ s, d: dot(sideAxes(s).axes.toward, cam.toward) })).sort((p, q) => q.d - p.d);
  return list[0]?.d > 0.35 ? list[0].s : null;
}

/** How a part moves along one axis: from its old ends to new ones. */
type Move = { lo: number; hi: number; to: [number, number] };
const moved = (m: Move | null, v: number) => (!m ? v : m.hi - m.lo < 1e-9 ? v + m.to[0] - m.lo : m.to[0] + ((v - m.lo) * (m.to[1] - m.to[0])) / (m.hi - m.lo));

/** A part moved and sized on every side it is drawn on. */
export function movePart(all: SideShapes, part: string, by: [Move | null, Move | null, Move | null]): SideShapes {
  const out: SideShapes = {};
  for (const side of SIDES) {
    if (!all[side]) continue;
    const { across, up } = sideAxes(side), at = ([a, b]: Vec2): Vec2 => [moved(by[across], a), moved(by[up], b)];
    out[side] = all[side]!.map((s) => (s.part !== part ? s : { ...s, rings: s.rings.map((ring) => ring.map(at)), seam: s.seam?.map(at) ?? null }));
  }
  return out;
}

const meshBox = (m: DrawnMesh): [Vec3, Vec3] => {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i++) { const k = i % 3; if (m.positions[i] < lo[k]) lo[k] = m.positions[i]; if (m.positions[i] > hi[k]) hi[k] = m.positions[i]; }
  return [lo, hi];
};

/** Views laid over each other, the nearest on top; each keeps its own number. */
function over(views: Array<{ v: ModelView; id: number }>, w: number, h: number): ModelView {
  const out: ModelView = { width: w, height: h, id: new Int16Array(w * h).fill(-1) as ModelView['id'], depth: new Float32Array(w * h).fill(-Infinity), normal: new Float32Array(3 * w * h) };
  for (const { v, id } of views) put(out, v, id);
  return out;
}
function put(out: ModelView, v: ModelView, id: number): void {
  for (let i = 0; i < v.id.length; i++) {
    if (v.id[i] < 0 || (out.id[i] >= 0 && v.depth[i] <= out.depth[i])) continue;
    out.id[i] = id; out.depth[i] = v.depth[i];
    out.normal[3 * i] = v.normal[3 * i]; out.normal[3 * i + 1] = v.normal[3 * i + 1]; out.normal[3 * i + 2] = v.normal[3 * i + 2];
  }
}

export interface Placed {
  shapes: SideShapes;
  /** What was changed, a line for each part, the largest change first. */
  said: Array<{ part: string; text: string }>;
  /** Each part's share of the subject. */
  areas: Map<string, number>;
}

const r0 = (v: number) => Math.round(v);
const WAY: Record<Axis, [string, string]> = { 0: ['right', 'left'], 1: ['back', 'forward'], 2: ['up', 'down'] };
const LONG: Record<Axis, [string, string]> = { 0: ['longer', 'shorter'], 1: ['deeper', 'thinner'], 2: ['taller', 'lower'] };

/** What a part's own edge counts beside the whole: a small detail inside the outline has little else to go by. */
const OWN = 0.07;
/** What parts that come away from each other cost, for a gap as large as the whole object. */
const JOINED = 1.4;
/** How far a part's visible edge is from lines of the picture: 0 on them, 1 well off. */
function ownEdge(v: ModelView, i: number, t: Target): number {
  const { w, h } = t;
  let n = 0, far = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const j = y * w + x;
    if (v.id[j] !== i || (v.id[j - 1] === i && v.id[j + 1] === i && v.id[j - w] === i && v.id[j + w] === i)) continue;
    n++; far += Math.min(1, Math.min(t.lines[j], t.rim ? t.rim[j] : 1) * t.far / 5);
  }
  return n > 3 ? far / n : 1;
}

/**
 * Moves and sizes each part until the drawing covers the subject. Only what the
 * picture shows is fitted: a size along the line of sight hardly changes. A part
 * goes along with the larger one it is drawn against, and does not come away
 * from what it touches (`joints`, seen from `side`). Those in `carry` are not
 * looked for: they only go along with the part they sit on.
 */
export async function placeParts(all: SideShapes, rough: RoughSolid, t: Target, limits: { ms: number; stay?: Set<string>; signal?: AbortSignal; side?: Side; joints?: Joint[]; carry?: Set<string> }): Promise<Placed> {
  if (!t.mask || !rough.meshes.length) return { shapes: all, said: [], areas: new Map() };
  const cam = t.camera, { w, h } = t, started = Date.now();
  const boxes = rough.meshes.map(meshBox), whole = Math.max(...AXES.map((k) => Math.max(...boxes.map((b) => b[1][k])) - Math.min(...boxes.map((b) => b[0][k]))));
  // how plainly the picture shows each world axis
  const shows = AXES.map((k) => Math.hypot(cam.right[k], cam.up[k])), depth = AXES.reduce<Axis>((m, k) => (shows[k] < shows[m] ? k : m), 0);
  // a mirrored pair keeps its middle
  const pair = rough.names.map((p) => AXES.map((k) => SIDES.some((s) => sideAxes(s).across === k && all[s]?.some((q) => q.part === p && q.mirrored))));
  type Now = { c: Vec3; g: Vec3 };
  const now: Now[] = boxes.map(() => ({ c: [0, 0, 0], g: [0, 0, 0] }));
  // where each part is held: as drawn, and for a main part from then on where the round before found it
  const base: Now[] = now.map((q) => ({ c: [...q.c], g: [...q.g] }) as Now);
  const at = (i: number, q: Now): DrawnMesh => {
    const P = rough.meshes[i].positions, out = new Float32Array(P.length), [lo, hi] = boxes[i];
    for (let j = 0; j < P.length; j++) { const k = j % 3, m = (lo[k] + hi[k]) / 2; out[j] = m + (P[j] - m) * Math.exp(q.g[k]) + q.c[k]; }
    return { positions: out, indices: rough.meshes[i].indices };
  };
  const views = rough.meshes.map((m) => drawModel([m], cam, w, h));
  const area = views.map((v) => v.id.reduce((s, q) => s + (q >= 0 ? 1 : 0), 0) / t.area);
  const order = [...area.keys()].sort((a, b) => area[b] - area[a]);
  const left = () => limits.ms - (Date.now() - started);
  // the largest part each one touches as drawn
  const touch = 0.012 * whole;
  const holder = boxes.map(([lo, hi], i) => order.find((j) => area[j] > 1.4 * area[i] && AXES.every((k) => boxes[j][0][k] - touch <= hi[k] && lo[k] - touch <= boxes[j][1][k])) ?? -1);
  /** Where a part goes when the one that holds it has moved. */
  const carried = (i: number): Now => {
    const j = holder[i], q: Now = { c: [0, 0, 0], g: [0, 0, 0] };
    if (j < 0) return q;
    for (const k of AXES) { const m = (boxes[j][0][k] + boxes[j][1][k]) / 2, own = (boxes[i][0][k] + boxes[i][1][k]) / 2; if (!pair[i][k]) q.c[k] = m + (own - m) * Math.exp(now[j].g[k]) + now[j].c[k] - own; }
    return q;
  };
  // the joints of each part, and its outline wherever it is put
  const flat = limits.side ? sideAxes(limits.side) : null, rings = rough.names.map((p) => (limits.side ? outlineOn(all, limits.side, p) : []));
  const ringsAt = (i: number, q: Now): Vec2[][] => rings[i].map((ring) => ring.map((p) => [flat!.across, flat!.up].map((k, n) => { const m = (boxes[i][0][k] + boxes[i][1][k]) / 2; return m + (p[n] - m) * Math.exp(q.g[k]) + q.c[k]; }) as Vec2));
  const mine = rough.names.map((p) => (limits.joints ?? []).flatMap((j) => { const a = rough.names.indexOf(j.part), b = rough.names.indexOf(j.to); return (j.part === p || j.to === p) && a >= 0 && b >= 0 ? [{ j, a, b }] : []; }));
  const loose = (i: number, q: Now) => mine[i].reduce((s, { j, a, b }) => { const A = ringsAt(a, a === i ? q : now[a]), B = ringsAt(b, b === i ? q : now[b]); return s + Math.min(0.05, (strain(j, A, B) + 0.2 * Math.max(0, sunk(j, A, B) - 0.015 * whole)) / whole); }, 0);
  const free: Array<{ k: Axis; what: 'c' | 'g' }> = AXES.flatMap((k) => (k === depth ? [{ k, what: 'g' as const }] : [{ k, what: 'c' as const }, { k, what: 'g' as const }]));
  for (let round = 0; round < 4 && left() > 0; round++) {
    let gain = 0;
    // at first the parts find their places; then those that belong together close up
    const step = [0.03, 0.02, 0.012, 0.007][round], bond = [0, 0.4, JOINED, JOINED][round];
    for (const i of order) {
      if (left() <= 0 || limits.signal?.aborted) break;
      if (limits.stay?.has(rough.names[i])) continue;
      if (limits.carry?.has(rough.names[i])) { now[i] = carried(i); views[i] = drawModel([at(i, now[i])], cam, w, h); continue; }
      const rest = over(views.flatMap((v, j) => (j === i ? [] : [{ v, id: j }])), w, h);
      const own = free.filter((f) => !(f.what === 'c' && pair[i][f.k])), along = carried(i);
      let was = now[i];
      const read = (x: number[]): Now => { const q: Now = { c: [...was.c] as Vec3, g: [...was.g] as Vec3 }; own.forEach((f, j) => { q[f.what][f.k] += x[j]; }); return q; };
      // a part with little to show is held where it was drawn
      const hold = 0.03 + 0.25 * area[i];
      const held = (q: Now) => hold * own.reduce((s, f) => s + (f.k === depth ? 6 : 1) * (f.what === 'c' ? (Math.min(Math.abs(q.c[f.k] - base[i].c[f.k]), Math.abs(q.c[f.k] - along.c[f.k])) / (0.22 * whole)) ** 2 : ((q.g[f.k] - base[i].g[f.k]) / 0.65) ** 2), 0);
      const value = (x: number[]) => {
        const q = read(x), v = drawModel([at(i, q)], cam, w, h), all: ModelView = { width: w, height: h, id: rest.id.slice() as ModelView['id'], depth: rest.depth.slice(), normal: rest.normal.slice() };
        put(all, v, i);
        return scoreView(all, t).total + OWN * ownEdge(all, i, t) + held(q) + bond * loose(i, q);
      };
      const zero = own.map(() => 0), first = value(zero);
      if (AXES.some((k) => Math.abs(along.c[k] - was.c[k]) > 0.01 * whole)) { const before = was; was = { c: along.c, g: [...before.g] as Vec3 }; if (value(zero) > first) was = before; }
      const got = await search(value, zero, own.map((f) => (f.what === 'c' ? step * whole : Math.min(0.5, (step * whole) / Math.max(0.05 * whole, (boxes[i][1][f.k] - boxes[i][0][f.k]) / 2)))), { evals: round ? 36 : 60, ms: Math.min(left(), 2500), signal: limits.signal });
      if (got.value < first - 1e-5) { gain += first - got.value; now[i] = read(got.x); views[i] = drawModel([at(i, now[i])], cam, w, h); }
    }
    if (gain < 0.002) break;
    for (const i of order) if (area[i] >= MAIN) base[i] = { c: [...now[i].c] as Vec3, g: now[i].g.map((v, k) => (k === depth ? base[i].g[k] : v)) as Vec3 };
  }
  // ends that were drawn level with each other stay level
  const ends = boxes.map(([lo, hi], i) => AXES.map((k): Move => { const m = (lo[k] + hi[k]) / 2, half = ((hi[k] - lo[k]) / 2) * Math.exp(now[i].g[k]); return { lo: lo[k], hi: hi[k], to: [m + now[i].c[k] - half, m + now[i].c[k] + half] }; }));
  for (const k of AXES) {
    const list = ends.flatMap((e, i) => [0, 1].map((s) => ({ i, s: s as 0 | 1, was: s ? e[k].hi : e[k].lo, w: area[i] + 1e-3 }))).sort((a, b) => a.was - b.was);
    for (let a = 0; a < list.length;) {
      let b = a + 1;
      while (b < list.length && list[b].was - list[a].was < 0.002 * whole) b++;
      const same = list.slice(a, b), to = same.map((e) => ends[e.i][k].to[e.s]);
      if (same.length > 1 && Math.max(...to) - Math.min(...to) < 0.012 * whole) {
        const mean = same.reduce((s, e, j) => s + e.w * to[j], 0) / same.reduce((s, e) => s + e.w, 0);
        for (const e of same) ends[e.i][k].to[e.s] = mean;
      }
      a = b;
    }
  }
  let shapes = all;
  const said: Array<{ part: string; text: string; much: number }> = [];
  ends.forEach((e, i) => {
    shapes = movePart(shapes, rough.names[i], e as [Move, Move, Move]);
    const words: string[] = [];
    let much = 0;
    for (const k of AXES) {
      const c = (e[k].to[0] + e[k].to[1] - e[k].lo - e[k].hi) / 2, g = (e[k].to[1] - e[k].to[0]) / Math.max(1e-9, e[k].hi - e[k].lo) - 1;
      if (Math.abs(c) > 0.008 * whole) { words.push(`${r0(Math.abs(c))} mm ${WAY[k][c > 0 ? 0 : 1]}`); much = Math.max(much, Math.abs(c) / whole); }
      if (Math.abs(g) > 0.05 && Math.abs(g) * (e[k].hi - e[k].lo) > 0.008 * whole) { words.push(`${r0(100 * Math.abs(g))}% ${LONG[k][g > 0 ? 0 : 1]}`); much = Math.max(much, (Math.abs(g) * (e[k].hi - e[k].lo)) / whole); }
    }
    if (words.length) said.push({ part: rough.names[i], text: `${rough.names[i]}: ${words.join(', ')}`, much });
  });
  return { shapes, said: said.sort((a, b) => b.much - a.much), areas: new Map(rough.names.map((p, i) => [p, area[i]])) };
}

// ---------------------------------------------------------------- all of it, on one picture

const boxOf = (rings: Vec2[][]): [number, number, number, number] => {
  const a = rings.flat().map((q) => q[0]), b = rings.flat().map((q) => q[1]);
  return [Math.min(...a), Math.min(...b), Math.max(...a), Math.max(...b)];
};

/** A circle: it is moved and sized to the picture, but stays a circle. */
const isRound = (ring: Vec2[]) => {
  if (ring.length < 16) return false;
  // between its points too: those of a rounded rectangle are all in its corners, as far from the middle as each other
  const on = ring.flatMap((p, i): Vec2[] => { const q = ring[(i + 1) % ring.length]; return [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]]; }), xs = ring.map((q) => q[0]), ys = ring.map((q) => q[1]);
  const c = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2], d = on.map((q) => Math.hypot(q[0] - c[0], q[1] - c[1]));
  return Math.max(...d) < 1.35 * Math.min(...d);
};

/** The rough solid with one part made again. */
function renewed(was: RoughSolid, all: SideShapes, part: string): RoughSolid {
  const one = roughSolid(all, part), i = was.names.indexOf(part);
  if (!one.meshes.length || i < 0) return was;
  return { ...was, meshes: was.meshes.map((m, j) => (j === i ? one.meshes[0] : m)) };
}

/** A part as it is in another drawing. */
function partOf(all: SideShapes, from: SideShapes, part: string): SideShapes {
  const out: SideShapes = { ...all };
  for (const side of SIDES) { if (!all[side]) continue; const list = from[side]!.filter((s) => s.part === part); let k = 0; out[side] = all[side]!.map((s) => (s.part === part ? list[k++] : s)); }
  return out;
}

/** A new outline for a part on one side; the other sides are stretched to the same ends. */
function withOutline(all: SideShapes, side: Side, shape: SideShape, rings: Vec2[][]): SideShapes {
  const was = boxOf(shape.rings.slice(0, 1)), now = boxOf(rings.slice(0, 1)), { across, up } = sideAxes(side);
  const by: [Move | null, Move | null, Move | null] = [null, null, null];
  by[across] = { lo: was[0], hi: was[2], to: [now[0], now[2]] };
  by[up] = { lo: was[1], hi: was[3], to: [now[1], now[3]] };
  const out = movePart(all, shape.part, by);
  for (const s of SIDES) if (out[s] && sideAxes(s).through === sideAxes(side).through) out[s] = all[s]!.map((q) => (q === shape ? { ...q, said: true, rings } : q));
  return out;
}

/** How well a main part must fit: the share of its edge on lines of the picture, and of the area the picture gives it, on average; and its edge at the least, for a wrong shape can cover the right place. */
const FITS = 0.6, EDGE = 0.45;
/** The share of the subject a part must cover to count as a main one. */
const MAIN = 0.045;

export interface PartFit {
  part: string;
  /** Its share of the subject, how much of its edge lies on lines of the picture, and how well it covers what the picture shows of it: 0 to 1. */
  area: number;
  edge: number;
  cover: number;
  main: boolean;
  ok: boolean;
  /** What is off, in words, when it is not. */
  text: string;
}

/** Each part held to the picture by itself. */
export function partFits(rough: RoughSolid, F: Faces, e: Evidence): PartFit[] {
  const { w, view, label, mask } = F, total = mask.reduce((s, v) => s + v, 0);
  return rough.names.map((part, own) => {
    let mine = 0, theirs = 0, both = 0;
    const A = [Infinity, Infinity, -Infinity, -Infinity], B = [...A];
    const grow = (b: number[], x: number, y: number) => { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x + 1); b[3] = Math.max(b[3], y + 1); };
    for (let i = 0; i < label.length; i++) {
      const a = view.id[i] === own, b = label[i] > 0 && Math.floor((label[i] - 1) / 2) === own;
      if (!a && !b) continue;
      const x = i % w, y = Math.floor(i / w);
      if (a) { mine++; grow(A, x, y); }
      if (b) { theirs++; grow(B, x, y); }
      if (a && b) both++;
    }
    const area = mine / Math.max(1, total), edge = edgeFit(e, part), cover = both / Math.max(1, mine + theirs - both), main = area >= MAIN;
    const ok = !main || (edge >= EDGE && (edge + cover) / 2 >= FITS);
    const off: string[] = [];
    if (!ok && theirs) {
      const s = 1 / F.cam.s, least = 0.012 * e.size;
      for (const [k, sign, word] of [[0, 1, 'left'], [2, -1, 'right'], [1, 1, 'top'], [3, -1, 'bottom']] as const) {
        const d = sign * (B[k] - A[k]);
        if (Math.abs(d) > least) off.push(`reaches about ${r0(Math.abs(d) * s)} mm too ${d > 0 ? 'far' : 'short'} at the ${word} of the picture`);
      }
    }
    return { part, area, edge, cover, main, ok, text: `${part}: only ${r0(100 * edge)}% of its edge lies on lines of the picture${off.length ? `; it ${off.join(', ')}` : '; its place is right, so its shape is not'}` };
  });
}

export interface Laid {
  shapes: SideShapes;
  /** Parts that were moved or sized, a line for each, the largest change first. */
  said: string[];
  /** Every part changed in any way. */
  parts: string[];
  /** Parts whose outline was taken from the picture. */
  traced: string[];
  /** Openings drawn by the assistant that were put where the picture shows them, by part. */
  openings: string[];
  /** Small parts that the picture does not clearly show where they are drawn, what they sit on, and where to look (0 to 1 of the picture). */
  unsure: Array<{ part: string; on: string; region: [number, number, number, number] }>;
  /** Openings the picture shows that are not drawn. */
  more: Array<{ part: string; rings: Vec2[][] }>;
  fits: PartFit[];
}

/**
 * Lays the drawing onto the picture: its parts placed, their outlines and
 * openings taken from the picture where that agrees with it better than what was
 * drawn, and each part held to it by itself. The camera is taken as right, and
 * the parts in `stay` too. With `move` false nothing changes: it only looks.
 */
export async function layOnPicture(pic: PictureRef, cam: PhotoCamera, drawn: SideShapes, limits: { ms: number; move?: boolean; stay?: Set<string>; signal?: AbortSignal }): Promise<Laid | null> {
  const side = facingSide(drawn, cam);
  let all = drawn, rough = roughSolid(all);
  const { target: small } = await targetOf(pic, cam, 200), { target: fine } = await targetOf(pic, cam, 420);
  if (!small.mask || !rough.meshes.length || !side) return null;
  let said: string[] = [], parts: string[] = [];
  const traced: string[] = [], openings: string[] = [], more: Laid['more'] = [];
  const first = await evidenceOf(pic, cam, rough), { target: large } = await targetOf(pic, cam, 900);
  const look = (r: RoughSolid): Evidence => ({ ...first, names: r.names, view: drawModel(r.meshes, cam, first.w, first.h) });
  // what touches in the drawing touches in the object
  const size = first.size / (cam.s * (first.w / cam.width)), joints = jointsOf(drawn, side, size), least = 0.0025 * size;
  const rings = (a: SideShapes, part: string) => outlineOn(a, side, part);
  const strained = (a: SideShapes) => joints.map((j) => ({ j, by: strain(j, rings(a, j.part), rings(a, j.to)) })).filter((q) => q.by > least).sort((p, q) => q.by - p.by);
  const apartness = (a: SideShapes) => strained(a).reduce((sum, q) => sum + Math.min(0.05, q.by / size), 0);
  // small parts on the face of another one are looked for by themselves
  const inner = (part: string) => {
    const { id } = first.view, i = first.names.indexOf(part);
    let n = 0, round = 0, open = 0;
    for (let q = first.w; q < id.length - first.w; q++) if (id[q] === i) { n++; for (const p of [q - 1, q + 1, q - first.w, q + first.w]) if (id[p] !== i) { round++; if (id[p] < 0) open++; } }
    return n > 0 && n < 0.6 * MAIN * large.area && open < 0.15 * round;
  };
  const details = joints.filter((j) => j.on !== null && inner(j.part)), carry = new Set(details.map((j) => j.part));
  const unsure: Laid['unsure'] = [];
  const slack = 0.014 * first.size, tight = (0.011 * first.size) / (cam.s * (first.w / cam.width));
  /** Places the parts, and takes back what made one fit worse. */
  const place = async (from: SideShapes, limits: { ms: number; stay?: Set<string>; signal?: AbortSignal }): Promise<Placed> => {
    const got = await placeParts(from, roughSolid(from), small, { ...limits, side, joints, carry });
    all = got.shapes; rough = roughSolid(all);
    // a part that lay on the picture's lines better where it was drawn goes back there, the smallest first
    for (const part of [...got.areas.keys()].sort((a, b) => got.areas.get(a)! - got.areas.get(b)!)) {
      // one that hardly moved keeps the numbers it was given
      if (!got.said.some((s) => s.part === part)) { all = partOf(all, from, part); rough = renewed(rough, all, part); continue; }
      const back = partOf(all, from, part), solid = renewed(rough, back, part);
      await pause();
      // a small one inside the outline has only its own edges to go by: over a dark slot it makes the colours look evener, and is still wrong there
      const need = got.areas.get(part)! < 2 * MAIN ? 0.08 : -0.01, now = scoreMeshes(rough.meshes, fine), then = scoreMeshes(solid.meshes, fine), rest = (s: Score) => s.total - 0.2 * s.colours, bond = JOINED * (apartness(back) - apartness(all));
      if (edgeFit(look(rough), part) > edgeFit(look(solid), part) + need || rest(then) + bond > rest(now) + 0.004) continue;
      all = back; rough = solid;
      got.said = got.said.filter((s) => s.part !== part);
    }
    return got;
  };
  if (limits.move !== false) {
    const got = await place(all, limits);
    said = got.said.map((s) => s.text);
    parts = got.said.map((s) => s.part);
    // twice: the first outlines make the middles of the faces surer
    for (let pass = 0; pass < 2; pass++) {
      // a faint line across a face may be a mark on it or the next face: both are tried, and the better outline is kept
      const both = [false, true].flatMap((pieces) => facesOf(rough, side, large, slack / (pass + 1), pieces) ?? []);
      if (!both.length) break;
      let changed = false;
      for (const shape of all[side] ?? []) {
        if (limits.stay?.has(shape.part) || shape.seam || shape.mirrored || !shape.rings.length || isRound(shape.rings[0]) || all[side]!.filter((q) => q.part === shape.part && q.rings.length).length > 1) continue;
        await pause();
        const was = edgeFit(look(rough), shape.part), a = scoreMeshes(rough.meshes, fine);
        let best: { all: SideShapes; rough: RoughSolid; worth: number } | null = null;
        // (its shape as it was drawn, whatever an earlier pass made of it)
        const as = drawn[side]!.find((q) => q.part === shape.part && q.rings.length);
        const base = as?.rings[0] ?? shape.rings[0];
        // the outline as it was drawn, slid onto the picture's lines; and the one the picture has there, with the steps of tracing taken out
        const e = look(rough), slid = [0.016, 0.035].map((r) => snapRing(all, side, shape, shape.rings[0], e, r * first.size)).filter((r): r is Vec2[] => !!r);
        const taken = both.flatMap((F) => { const seen = traceFace(all, side, shape, F, 0.0032 * first.size + 0.4, first.size); return seen ? [cleaner(base, withoutSteps(seen[0], 0.02 * size), tight)] : []; });
        for (const [from, list] of [['drawn', slid], ['traced', taken]] as const) for (let ring of list) {
          // its end may lie on a line a little short of its neighbour: the face there is part of it all the same
          for (const j of joints) {
            if (j.on !== null || (j.part !== shape.part && j.to !== shape.part)) continue;
            const to = rings(all, j.part === shape.part ? j.to : j.part), gap = strain(j, [ring], to);
            if (gap > least && gap < 0.06 * size) ring = drawnOut(ring, to, size) ?? ring;
          }
          if (spoilt(ring, base, size)) continue;
          const next = withOutline(all, side, shape, [ring, ...holesMoved(shape, ring)]), solid = renewed(rough, next, shape.part);
          const now = edgeFit(look(solid), shape.part), b = scoreMeshes(solid.meshes, fine), worth = now - 4 * b.total - (from === 'traced' ? 0.03 + 0.003 * Math.max(0, ring.length - base.length) : 0);
          // closer to the picture's lines, and covering no less of the object: the middle face of an octagon is not the whole of it
          // (a small part shows too few pixels to be traced for a small gain)
          if (now < was + (from === 'drawn' ? 0.03 : (got.areas.get(shape.part) ?? 0) < MAIN ? 0.12 : 0.04) || b.total > a.total + 0.008 || b.overlap < a.overlap - 0.0015) continue;
          if (!best || worth > best.worth) best = { all: next, rough: solid, worth };
        }
        if (!best) continue;
        all = best.all; rough = best.rough; changed = true;
        if (!traced.includes(shape.part)) traced.push(shape.part);
      }
      if (!changed) break;
      // with its neighbours right, a main part that still does not fit may find its place
      const G = facesOf(rough, side, large, slack / 2), fits = G ? partFits(rough, G, look(rough)) : [];
      if (fits.some((f) => !f.ok)) {
        const again = await place(all, { ...limits, ms: Math.min(1500, limits.ms / 4), stay: new Set(fits.filter((f) => f.ok).map((f) => f.part)) });
        for (const s of again.said) if (!parts.includes(s.part)) { parts.push(s.part); said.push(s.text); }
      }
    }
    // a thin part at the edge of the object leans, which moving and stretching never finds
    for (const part of rough.names) {
      const shape = shapeOf(all, side, part), as = shapeOf(drawn, side, part), share = got.areas.get(part) ?? 0;
      if (!shape || !as || limits.stay?.has(part) || carry.has(part) || shape.seam || shape.mirrored || as.rings.length > 1 || isRound(as.rings[0]) || !isThin(as.rings[0]) || share < 0.02 || share > 0.25 || !atRim(first, part)) continue;
      await pause();
      const depth = sideAxes(side).through, at = spanAlong(all, depth, part), was = spanAlong(drawn, depth, part);
      if (!at) continue;
      const mid = (at.lo + at.hi) / 2, half = (at.hi - at.lo) / 2;
      const thin = await fitThin({
        all, side, part, from: as.rings[0], deep: was ? was.hi - was.lo : at.hi - at.lo, rough, e: look(rough), lab: large.lab, joints, size, ms: 2500, signal: limits.signal,
        remake: (ring, deep) => { const m: [Move | null, Move | null, Move | null] = [null, null, null]; m[depth] = { lo: at.lo, hi: at.hi, to: [mid - half * deep, mid + half * deep] }; return movePart(withOutline(all, side, shape, [ring]), part, m); },
        solid: (a) => roughSolid(a, part).meshes[0] ?? null,
      });
      if (!thin) continue;
      const solid = renewed(rough, thin.shapes, part);
      if (scoreMeshes(solid.meshes, fine).total > scoreMeshes(rough.meshes, fine).total + 0.003) continue;
      all = thin.shapes; rough = solid;
      said = said.filter((s) => !s.startsWith(`${part}: `));
      said.unshift(thin.said);
      if (!parts.includes(part)) parts.push(part);
    }
    all = closeUp(all, { drawn, side, size, joints, least, stay: limits.stay, areas: got.areas, worth: (a, near) => { const solid = near.reduce((r, p) => renewed(r, a, p), rough), e = look(solid); return scoreMeshes(solid.meshes, fine).total + JOINED * apartness(a) - near.reduce((sum, p) => sum + 0.05 * edgeFit(e, p), 0); }, air: (p, q, j) => airBetween(p, q, side, spanAlong(all, sideAxes(side).through, j.part), large) });
    rough = roughSolid(all);
    // neighbours that meet have one edge between them, not two lines with a sliver of air or overlap: the one that Kerf changed takes the other's
    for (const j of joints) {
      if (j.on !== null) continue;
      const changed = [j.part, j.to].filter((p) => traced.includes(p) && !limits.stay?.has(p));
      for (const part of changed.slice(0, 1)) {
        const shape = shapeOf(all, side, part), to = (all[side] ?? []).filter((q) => q.part === (part === j.part ? j.to : j.part) && q.rings.length).map((q) => q.rings[0]);
        if (!shape || shape.mirrored || isRound(shape.rings[0]) || to.some(isRound)) continue;
        const ring = shared(shape.rings[0], to, 0.007 * size);
        if (ring.length > shape.rings[0].length || spoilt(ring, shape.rings[0], size) || !ring.some((p) => !shape.rings[0].some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6))) continue;
        await pause();
        const next = withOutline(all, side, shape, [ring, ...shape.rings.slice(1)]), solid = renewed(rough, next, part);
        if (apartness(next) > apartness(all) + 1e-6 || scoreMeshes(solid.meshes, fine).total > scoreMeshes(rough.meshes, fine).total + 0.0015 || edgeFit(look(solid), part) < edgeFit(look(rough), part) - 0.03) continue;
        all = next; rough = solid;
      }
    }
    for (const part of rough.names) {
      if (limits.stay?.has(part) || (got.areas.get(part) ?? 0) < MAIN) continue;
      await pause();
      const cut = fitSection(all, side, part, rough, look(rough), (r) => scoreMeshes(r.meshes, fine).total);
      if (!cut) continue;
      all = cut.shapes; rough = cut.rough;
      said.push(cut.said); parts.push(part);
    }
    for (const j of details) {
      if (limits.stay?.has(j.part)) continue;
      await pause();
      const got = findDetail(all, side, j, rough, look(rough), large.lab);
      if (!got) continue;
      if (!got.sure) unsure.push({ part: j.part, on: j.to, region: got.region });
      const box = boxOf(outlineOn(all, side, j.part)), { across, up } = sideAxes(side), m: [Move | null, Move | null, Move | null] = [null, null, null];
      ([[across, box[0], box[2], got.by[0]], [up, box[1], box[3], got.by[1]]] as const).forEach(([k, lo, hi, d]) => { const c = (lo + hi) / 2 + d, half = (got.size * (hi - lo)) / 2; m[k] = { lo, hi, to: [c - half, c + half] }; });
      if (Math.hypot(...got.by) < 1e-6 && got.size === 1) continue;
      all = movePart(all, j.part, m);
      rough = renewed(rough, all, j.part);
      if (Math.hypot(...got.by) > 0.008 * size) { said.push(`${j.part}: moved ${r0(Math.hypot(...got.by))} mm to where the picture shows it on ${j.to}`); }
      parts.push(j.part);
    }
    // looked for on whole faces: a hole drawn in the wrong place has no surface to find anything on
    const whole = { ...all, [side]: all[side]!.map((q) => (q.rings.length > 1 ? { ...q, rings: q.rings.slice(0, 1) } : q)) };
    const F = facesOf(all[side]!.some((q) => q.rings.length > 1) ? roughSolid(whole) : rough, side, large, slack / 2);
    const found = F ? openingsIn(side, F, 0.00035 * first.size ** 2) : [];
    for (const shape of found.length ? [...(all[side] ?? [])] : []) {
      if (shape.seam || shape.mirrored || !shape.rings.length) continue;
      const seen = found.filter((o) => o.part === shape.part && !partAt(all, side, shape.part, o.ring));
      const holes = shape.rings.slice(1);
      if (!seen.length) continue;
      const left = [...seen], mid = (p: Vec2[]): Vec2 => { const b = boxOf([p]); return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; };
      if (holes.length) {
        // each drawn one goes to the nearest the picture shows, the surest pairs first
        const put = [...holes], pairs = holes.flatMap((h, i) => { const m = mid(h), b = boxOf([h]); return seen.map((o) => ({ i, o, d: Math.hypot(mid(o.ring)[0] - m[0], mid(o.ring)[1] - m[1]) })).filter((p) => p.d <= 2.5 * Math.max(b[2] - b[0], b[3] - b[1])); }).sort((p, q) => p.d - q.d);
        for (const { i, o } of pairs) if (put[i] === holes[i] && left.includes(o)) { left.splice(left.indexOf(o), 1); put[i] = o.ring; }
        if (put.some((p, i) => p !== holes[i])) {
          all = { ...all, [side]: all[side]!.map((q) => (q === shape ? { ...q, said: true, rings: [q.rings[0], ...put] } : q)) };
          openings.push(shape.part);
        }
      }
      if (left.length) more.push({ part: shape.part, rings: left.sort((p, q) => q.area - p.area).slice(0, 8).map((o) => o.ring) });
    }
    rough = roughSolid(all);
  }
  const F = facesOf(rough, side, large, slack / 2);
  return { shapes: all, said, parts: [...new Set([...parts, ...traced])], traced, openings, unsure, more, fits: F ? partFits(rough, F, look(rough)) : [] };
}

/** Whether a good part of the edge a part shows has nothing behind it: the end of the object, not something on its face. */
function atRim(e: Evidence, part: string): boolean {
  const { id } = e.view, own = e.names.indexOf(part);
  let round = 0, open = 0;
  for (let q = e.w; q < id.length - e.w; q++) if (id[q] === own) for (const p of [q - 1, q + 1, q - e.w, q + e.w]) if (id[p] !== own) { round++; if (id[p] < 0) open++; }
  return round > 0 && open > 0.4 * round;
}

interface Closing {
  /** As it was drawn. */
  drawn: SideShapes;
  side: Side;
  size: number;
  joints: Joint[];
  least: number;
  stay?: Set<string>;
  areas: Map<string, number>;
  /** How well the picture is met with the parts named made again: lower is better. */
  worth: (all: SideShapes, parts: string[]) => number;
  /** Whether the picture shows the background between two points where the two parts of a joint are nearest. */
  air: (from: Vec2, to: Vec2, j: Joint) => boolean;
}

/**
 * Brings parts that came away from each other together again: one is drawn out to
 * meet the other, or the smaller one moved, whichever the picture bears out best.
 * They stay apart only where the picture shows air between them and both hold on
 * to something else.
 */
function closeUp(from: SideShapes, c: Closing): SideShapes {
  const { side, size, joints, least } = c, { across, up, through } = sideAxes(side), done = new Set<Joint>();
  let all = from;
  const by = (a: SideShapes, j: Joint) => strain(j, outlineOn(a, side, j.part), outlineOn(a, side, j.to));
  const shift = (a: SideShapes, part: string, d: Vec2): SideShapes => { const m: [Move | null, Move | null, Move | null] = [null, null, null]; m[across] = { lo: 0, hi: 1, to: [d[0], 1 + d[0]] }; m[up] = { lo: 0, hi: 1, to: [d[1], 1 + d[1]] }; return movePart(a, part, m); };
  for (let k = 0; k < 2 * joints.length; k++) {
    const next = joints.filter((j) => !done.has(j)).map((j) => ({ j, d: by(all, j) })).filter((q) => q.d > least).sort((p, q) => q.d - p.d)[0];
    if (!next) break;
    const { j } = next, tries: SideShapes[] = [];
    done.add(j);
    if (j.on !== null) {
      // back onto what it sits on
      let a = all;
      for (let n = 0; n < 5 && by(a, j) > least; n++) {
        const to = outlineOn(a, side, j.to);
        let far = { d: 0, by: [0, 0] as Vec2 };
        for (const p of outlineOn(a, side, j.part).flat()) { if (to.some((r) => insideRing(p, r))) continue; const q = to.map((r) => nearestOn(p, r)).reduce((m, v) => (v.d < m.d ? v : m)); if (q.d > far.d) far = { d: q.d, by: [q.at[0] - p[0], q.at[1] - p[1]] }; }
        const f = Math.max(0, far.d - j.on) / Math.max(1e-9, far.d);
        a = shift(a, j.part, [f * far.by[0], f * far.by[1]]);
      }
      tries.push(a);
    } else {
      const gap = gapOn(all, side, j.part, j.to), other = (p: string) => joints.some((q) => q !== j && (q.part === p || q.to === p) && by(all, q) <= least);
      if (next.d > 0.012 * size && c.air(gap.from, gap.to, j) && other(j.part) && other(j.to)) continue;
      const pair = [j.part, j.to].filter((p) => !c.stay?.has(p));
      for (const part of pair.length ? pair : [j.part]) {
        const shape = shapeOf(all, side, part), to = outlineOn(all, side, part === j.part ? j.to : j.part);
        if (shape && !shape.mirrored) { const ring = drawnOut(shape.rings[0], to, size); if (ring && !spoilt(ring, shape.rings[0], size)) tries.push(withOutline(all, side, shape, [ring, ...shape.rings.slice(1)])); }
      }
      const d: Vec2 = [gap.to[0] - gap.from[0], gap.to[1] - gap.from[1]], small = (c.areas.get(j.part) ?? 0) < MAIN;
      if (small && !c.stay?.has(j.part)) tries.push(shift(all, j.part, d));
    }
    const best = tries.filter((a) => by(a, j) < 0.6 * next.d).map((a) => ({ a, w: c.worth(a, [j.part, j.to]) })).sort((p, q) => p.w - q.w)[0];
    if (best) all = best.a;
  }
  // a cap still reaches past the end of what it closes, and nothing pokes out of the end it was flush with
  const ends = (a: SideShapes, part: string) => boxOf(outlineOn(a, side, part));
  for (const j of joints) for (const e of [0, 1, 2, 3]) {
    const sign = e < 2 ? -1 : 1, k = e % 2 ? up : across, was = [ends(c.drawn, j.part), ends(c.drawn, j.to)], now = [ends(all, j.part), ends(all, j.to)];
    const by0 = sign * (was[0][e] - was[1][e]), by1 = sign * (now[0][e] - now[1][e]);
    // level, or one a little past the other
    if (Math.abs(by0) > 0.03 * size || Math.abs(by1 - by0) < least || (Math.abs(by0) > least && by0 * by1 > 0)) continue;
    const tries = ([[j.part, now[0], sign * (by0 - by1)], [j.to, now[1], sign * (by1 - by0)]] as const).flatMap(([part, b, d]) => {
      if (c.stay?.has(part)) return [];
      const lo = b[e % 2], hi = b[e % 2 + 2], m: [Move | null, Move | null, Move | null] = [null, null, null];
      if (Math.abs(d) > 0.3 * (hi - lo) || Math.abs(d) > 0.04 * size) return [];
      m[k] = { lo, hi, to: sign < 0 ? [lo + d, hi] : [lo, hi + d] };
      const next = movePart(all, part, m);
      return joints.some((q) => (q.part === part || q.to === part) && by(next, q) > Math.max(least, by(all, q))) ? [] : [{ a: next, w: c.worth(next, [part]) }];
    }).sort((p, q) => p.w - q.w);
    if (tries.length && tries[0].w < c.worth(all, [j.part]) + 0.004) all = tries[0].a;
  }
  // and through the side: a part on the face of another that was made thinner goes in with it
  for (const j of joints) {
    const d = depthGap(c.drawn, all, side, j, size);
    if (!d) continue;
    const m: [Move | null, Move | null, Move | null] = [null, null, null];
    m[through] = { lo: 0, hi: 1, to: [d, 1 + d] };
    all = movePart(all, j.part, m);
  }
  return all;
}

/** Whether the picture shows the background between two points of a side. */
function airBetween(p: Vec2, q: Vec2, side: Side, deep: { lo: number; hi: number } | null, t: Target): boolean {
  if (!t.mask) return false;
  const { across, up, through, axes } = sideAxes(side), d = deep ? (Math.sign(axes.toward[through]) > 0 ? deep.hi : deep.lo) : 0, cam = scaleCamera(t.camera, t.w, t.h);
  let out = 0, n = 0;
  for (let k = 1; k < 12; k++) {
    const at: Vec3 = [0, 0, 0];
    at[across] = p[0] + ((q[0] - p[0]) * k) / 12; at[up] = p[1] + ((q[1] - p[1]) * k) / 12; at[through] = d;
    const [x, y] = project(cam, at).map(Math.floor);
    if (x < 0 || y < 0 || x >= t.w || y >= t.h) continue;
    n++;
    if (!t.mask[y * t.w + x]) out++;
  }
  return n > 0 && out > 0.6 * n;
}

/** The drawn outline at the size and place of the traced one when they are the same shape but for the wobble of tracing; else the traced one. */
function cleaner(drawn: Vec2[], traced: Vec2[], tight: number): Vec2[] {
  const a = boxOf([drawn]), b = boxOf([traced]);
  const put = drawn.map(([x, y]): Vec2 => [moved({ lo: a[0], hi: a[2], to: [b[0], b[2]] }, x), moved({ lo: a[1], hi: a[3], to: [b[1], b[3]] }, y)]);
  const far = (p: Vec2[], q: Vec2[]) => {
    let most = 0;
    p.forEach(([x, y], i) => {
      const [X, Y] = p[(i + 1) % p.length], n = Math.max(1, Math.ceil(Math.hypot(X - x, Y - y) / tight));
      for (let k = 0; k < n; k++) {
        const u = x + ((X - x) * k) / n, v = y + ((Y - y) * k) / n;
        let near = Infinity;
        q.forEach(([cx, cy], j) => { const [dx, dy] = [q[(j + 1) % q.length][0] - cx, q[(j + 1) % q.length][1] - cy], t = Math.max(0, Math.min(1, ((u - cx) * dx + (v - cy) * dy) / (dx * dx + dy * dy || 1))); near = Math.min(near, Math.hypot(u - cx - t * dx, v - cy - t * dy)); });
        most = Math.max(most, near);
      }
    });
    return most;
  };
  return Math.max(far(put, traced), far(traced, put)) <= tight ? put : traced;
}

/** Openings go along when the outline round them is replaced. */
function holesMoved(shape: SideShape, ring: Vec2[]): Vec2[][] {
  const a = boxOf(shape.rings.slice(0, 1)), b = boxOf([ring]);
  return shape.rings.slice(1).map((h) => h.map(([x, y]) => [moved({ lo: a[0], hi: a[2], to: [b[0], b[2]] }, x), moved({ lo: a[1], hi: a[3], to: [b[1], b[3]] }, y)] as Vec2));
}

/** Another part drawn where an opening shows is what is seen there, not a hole. */
function partAt(all: SideShapes, side: Side, own: string, ring: Vec2[]): boolean {
  const b = boxOf([ring]), m: Vec2 = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], list = all[side] ?? [], at = list.findIndex((s) => s.part === own);
  return list.some((s, i) => {
    if (i <= at || s.part === own || !s.rings.length) return false;
    let c = false;
    const r = s.rings[0];
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > m[1]) !== (r[j][1] > m[1]) && m[0] < ((r[j][0] - r[i][0]) * (m[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
    return c;
  });
}

/**
 * A part drawn again on some sides only: its other sides, whose numbers Kerf had
 * changed to fit the picture, are stretched to the ends it has there now.
 */
export function conform(all: SideShapes, part: string, given: Set<Side>): SideShapes {
  const ends = (k: Axis, own: boolean): { lo: number; hi: number } | null => {
    let lo = Infinity, hi = -Infinity;
    for (const side of SIDES) {
      const { across, up } = sideAxes(side), at = across === k ? 0 : up === k ? 1 : -1;
      if (at < 0 || given.has(side) !== own) continue;
      for (const s of all[side] ?? []) if (s.part === part) for (const q of s.rings.flat()) { lo = Math.min(lo, q[at as 0 | 1]); hi = Math.max(hi, q[at as 0 | 1]); }
    }
    return hi > lo ? { lo, hi } : null;
  };
  const by = AXES.map((k): Move | null => { const now = ends(k, true), was = ends(k, false); return now && was && Math.abs(now.lo - was.lo) + Math.abs(now.hi - was.hi) > 1e-6 ? { ...was, to: [now.lo, now.hi] } : null; }) as [Move | null, Move | null, Move | null];
  if (by.every((m) => !m)) return all;
  const moved = movePart(all, part, by), out: SideShapes = {};
  for (const side of SIDES) if (all[side]) out[side] = given.has(side) ? all[side] : moved[side];
  return out;
}

/** Every number of a drawing times `f`, then moved by `d`. */
function shifted(all: SideShapes, f: number, d: Vec3): SideShapes {
  const out: SideShapes = {};
  for (const side of SIDES) {
    if (!all[side]) continue;
    const { across, up } = sideAxes(side), at = ([a, b]: Vec2): Vec2 => [f * a + d[across], f * b + d[up]];
    out[side] = all[side]!.map((s) => ({ ...s, rings: s.rings.map((ring) => ring.map(at)), seam: s.seam?.map(at) ?? null }));
  }
  return out;
}
const lowest = (r: RoughSolid) => Math.min(...r.meshes.map((m) => meshBox(m)[0][2]));

export interface Seated {
  shapes: SideShapes;
  /** The picture's camera: only its place may have changed, never its angle or its scale. */
  camera: PhotoCamera;
  /** Percent of overlap as it was drawn. */
  before: number;
  /** How the whole drawing was out of place, in words, when it was put right. */
  moved: string | null;
  /** All of its numbers changed. */
  resized: boolean;
  laid: Laid | null;
}

/**
 * A drawing brought to its picture. The angle is never touched. When all of it
 * lies beside the object or is of the wrong size, that is put right first; then
 * each part is laid where the picture shows it.
 */
export async function seat(pic: PictureRef, drawn: SideShapes, limits: { ms: number; stay?: Set<string>; signal?: AbortSignal }): Promise<Seated | null> {
  const cam = pic.camera!, rough = roughSolid(drawn), lined = await lineUp(pic, rough, limits);
  if (!lined) return null;
  let shapes = drawn, camera = cam, resized = !!lined.moved;
  if (lined.moved) {
    // the scale of the picture is known, so a drawing that is too large is made smaller
    const f = lined.camera.s / cam.s, now: PhotoCamera = { ...lined.camera, s: cam.s, k: lined.camera.k / f, centre: lined.camera.centre.map((v) => f * v) as Vec3 };
    shapes = shifted(shapes, f, [0, 0, 0]);
    if (!pic.marked) camera = now;
    else {
      // the marked points fix the world: the drawing moves over the side it faces instead
      const side = facingSide(drawn, cam);
      if (side) {
        const { across, up } = sideAxes(side), b = rough.meshes.map(meshBox), c = AXES.map((k) => (f * (Math.min(...b.map((q) => q[0][k])) + Math.max(...b.map((q) => q[1][k])))) / 2) as Vec3;
        const want = project(now, c), d: Vec3 = [0, 0, 0];
        for (let it = 0; it < 4; it++) {
          const at = (x: number, y: number) => { const p: Vec3 = [c[0] + d[0], c[1] + d[1], c[2] + d[2]]; p[across] += x; p[up] += y; return project(cam, p); };
          const o = at(0, 0), a = at(1, 0), e = at(0, 1), A = a[0] - o[0], B = e[0] - o[0], C = a[1] - o[1], D = e[1] - o[1], det = A * D - B * C;
          if (Math.abs(det) < 1e-9) break;
          const X = want[0] - o[0], Y = want[1] - o[1];
          d[across] += (D * X - B * Y) / det; d[up] += (A * Y - C * X) / det;
        }
        shapes = shifted(shapes, 1, d);
      }
    }
  }
  const laid = await layOnPicture(pic, camera, shapes, limits);
  if (laid) {
    shapes = laid.shapes;
    // of the height (or width) it is known to have: how much of it an angled picture shows was only judged before
    const all = roughSolid(shapes).meshes.map(meshBox), long = (k: Axis) => Math.max(...all.map((b) => b[1][k])) - Math.min(...all.map((b) => b[0][k]));
    const want = pic.marked || !pic.known || !all.length ? 1 : pic.known.height ? pic.known.height / long(2) : pic.known.width! / long(0), f = Math.abs(want - 1) > 0.004 && want > 0.6 && want < 1.7 ? want : 1;
    if (f !== 1) {
      resized = true;
      shapes = shifted(shapes, f, [0, 0, 0]);
      camera = { ...camera, s: camera.s / f, k: camera.k / f, centre: camera.centre.map((v) => f * v) as Vec3 };
    }
    // one that stood on the ground still does
    const was = lowest(rough), now = lowest(roughSolid(shapes)), size = Math.max(...AXES.map((k) => Math.max(...rough.meshes.map((m) => meshBox(m)[1][k])) - Math.min(...rough.meshes.map((m) => meshBox(m)[0][k]))));
    const rings = (f: number, d: Vec3) => { const s = facingSide(shapes, camera); if (!s) return; const { across, up } = sideAxes(s); laid.more = laid.more.map((m) => ({ ...m, rings: m.rings.map((q) => q.map(([a, b]) => [f * a + d[across], f * b + d[up]] as Vec2)) })); };
    rings(f, [0, 0, 0]);
    if (!pic.marked && Math.abs(was) < 0.01 * size && Math.abs(now - was) > 1e-3) {
      shapes = shifted(shapes, 1, [0, 0, was - now]);
      rings(1, [0, 0, was - now]);
      resized = true;
      camera = { ...camera, centre: [camera.centre[0], camera.centre[1], camera.centre[2] + was - now] };
    }
  }
  return { shapes, camera, resized, before: lined.before, moved: lined.moved, laid };
}
