/**
 * Thin parts at the edge of the object, such as a butt pad, a fin or a lever.
 * They lean, and how thick they are and how far they reach into the depth is hard
 * to judge by eye: moving and stretching never finds a lean, and an outline traced
 * from a picture taken at an angle runs round both faces that show. Here the
 * drawn outline is leant, sized and moved, and its depth too, until its faces
 * cover what the picture shows, each in one colour, with their edges and the
 * crease between them on the picture's lines.
 */
import type { Vec2, Vec3 } from '../core/types';
import { drawModel, project, scaleCamera, type DrawnMesh, type ModelView } from './camera';
import { pause, search } from './fit';
import { sideAxes, spanAlong, type RoughSolid, type Side, type SideShapes } from './sides';
import { lineAt, wayAcross, type Evidence } from './sides-check';
import { outlineOn, strain, type Joint } from './sides-join';

/** The narrowest box round an outline: its middle, the way its long side runs (radians), and how long and wide it is. */
export function slimBox(ring: Vec2[]): { at: Vec2; turn: number; long: number; short: number } {
  let best = { at: [0, 0] as Vec2, turn: 0, long: 0, short: Infinity };
  for (let k = 0; k < 180; k++) {
    const t = (k * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, y] of ring) { const a = c * x + s * y, b = c * y - s * x; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
    if (b1 - b0 < best.short - 1e-9) { const a = (a0 + a1) / 2, b = (b0 + b1) / 2; best = { at: [c * a - s * b, s * a + c * b], turn: t, long: a1 - a0, short: b1 - b0 }; }
  }
  return best;
}

/** At least this many times longer than wide. */
const SLIM = 3;
export const isThin = (ring: Vec2[]) => { const b = slimBox(ring); return b.short > 1e-6 && b.long >= SLIM * b.short; };

/** How far a colour may be from its face's own and still belong to it. */
const NEAR = 15;

/** The share of its edges on the picture's lines from which a part needs nothing. */
const FITS = 0.85;
/** The least of a depth that must show, as a share of its length, for it to be read off the picture: about 20° off the straight view. */
const DEEP = 0.34;
/** A lean of less than this (radians) is as likely the pixels' as the part's. */
const LEANS = 0.1;

export interface Thin { shapes: SideShapes; said: string; before: number; after: number }

interface Job {
  all: SideShapes;
  side: Side;
  part: string;
  /** The outline to start from, as it was drawn; and how deep it was drawn. */
  from: Vec2[];
  deep: number;
  rough: RoughSolid;
  e: Evidence;
  lab: Float32Array;
  joints: Joint[];
  size: number;
  /** The part with a new outline, and its depth times `deep`. */
  remake: (ring: Vec2[], deep: number) => SideShapes;
  solid: (all: SideShapes) => DrawnMesh | null;
  ms: number;
  signal?: AbortSignal;
}

/** Leans, sizes and moves one thin part; null when that finds nothing clearly better. */
export async function fitThin(job: Job): Promise<Thin | null> {
  const { all, side, part, e, lab, size } = job, own = job.rough.names.indexOf(part), rings = outlineOn(all, side, part);
  if (own < 0 || rings.length !== 1) return null;
  const { through } = sideAxes(side), now = slimBox(rings[0]), deep = spanAlong(all, through, part);
  if (!deep || deep.hi - deep.lo < 1e-6) return null;
  // only the picture round it is looked at
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < e.view.id.length; i++) if (e.view.id[i] === own) { const x = i % e.w, y = Math.floor(i / e.w); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < x0) return null;
  const pad = Math.round(0.35 * Math.max(x1 - x0, y1 - y0)) + 8;
  x0 = Math.max(2, x0 - pad); y0 = Math.max(2, y0 - pad); x1 = Math.min(e.w - 3, x1 + pad); y1 = Math.min(e.h - 3, y1 + pad);
  const w = x1 - x0 + 1, h = y1 - y0 + 1, full = scaleCamera(e.cam, e.w, e.h), cam = { ...full, u: full.u - x0, v: full.v - y0, cx: full.cx - x0, cy: full.cy - y0, width: w, height: h };
  const rest = drawModel(job.rough.meshes.filter((_, i) => i !== own), cam, w, h), scale = full.s;
  const touching = job.joints.filter((j) => j.part === part || j.to === part);

  /** What is wrong with the part as it stands, in shares of its own area; and how much of its edges and creases lie on lines. */
  const judge = (shapes: SideShapes): { v: number; edge: number } | null => {
    const mesh = job.solid(shapes);
    if (!mesh) return null;
    const v: ModelView = drawModel([mesh], cam, w, h), face = new Int16Array(w * h).fill(-1), faces = new Map<number, number[]>();
    let area = 0, over = 0;
    for (let i = 0; i < face.length; i++) {
      if (v.id[i] < 0 || (rest.id[i] >= 0 && rest.depth[i] >= v.depth[i])) continue;
      area++;
      const at = (y0 + Math.floor(i / w)) * e.w + x0 + (i % w);
      face[i] = Math.round(2 * v.normal[3 * i]) + 3 + 7 * (Math.round(2 * v.normal[3 * i + 1]) + 3) + 49 * (Math.round(2 * v.normal[3 * i + 2]) + 3);
      if (e.mask && !e.mask[at]) { over++; continue; }
      const list = faces.get(face[i]);
      if (list) list.push(at); else faces.set(face[i], [at]);
    }
    if (area < 30) return null;
    // the colour of each face, and what lies on it that has another one
    const tones: number[][] = [];
    let odd = 0;
    for (const list of faces.values()) {
      const step = Math.max(1, Math.floor(list.length / 150)), some = list.filter((_, i) => i % step === 0), tone = [0, 1, 2].map((k) => some.map((i) => lab[3 * i + k]).sort((a, b) => a - b)[some.length >> 1]);
      if (list.length > 0.04 * area) tones.push(tone);
      for (const i of list) if (Math.hypot(lab[3 * i] - tone[0], lab[3 * i + 1] - tone[1], lab[3 * i + 2] - tone[2]) > NEAR) odd++;
    }
    // what no part covers, and has its colour, is most likely it
    let left = 0;
    for (let i = 0; i < face.length; i++) {
      if (face[i] >= 0 || rest.id[i] >= 0) continue;
      const at = (y0 + Math.floor(i / w)) * e.w + x0 + (i % w);
      if (!e.mask?.[at]) continue;
      left += tones.some((t) => Math.hypot(lab[3 * at] - t[0], lab[3 * at + 1] - t[1], lab[3 * at + 2] - t[2]) < NEAR) ? 1 : 0.25;
    }
    let n = 0, hit = 0;
    const same = (f: number) => (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && face[y * w + x] === f;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const f = face[y * w + x], inside = same(f);
      if (f < 0 || (inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1))) continue;
      const d = wayAcross(inside, x, y);
      if (!d) continue;
      n++;
      if (lineAt(e, x0 + x + 0.5, y0 + y + 0.5, d[0], d[1])) hit++;
    }
    const edge = n ? hit / n : 0, seen = now.long * Math.max(now.short, 1) * scale * scale * 0.5 + 0.5 * area;
    let loose = 0;
    for (const j of touching) loose += Math.min(0.06, strain(j, outlineOn(shapes, side, j.part), outlineOn(shapes, side, j.to)) / size);
    return { v: (over + left + 0.7 * odd) / seen + 0.8 * (1 - edge) + 2 * loose, edge };
  };

  const first = judge(all);
  // one that fits is left alone
  if (!first || first.edge >= FITS) return null;
  let best: { v: number; edge: number; shapes: SideShapes; box: ReturnType<typeof slimBox>; deep: number } | null = null;
  const started = Date.now(), left = () => job.ms - (Date.now() - started);
  const half = (deep.hi - deep.lo) / 2, mid = (deep.lo + deep.hi) / 2, { across, up } = sideAxes(side);
  const seenAt = (q: Vec2, y: number) => { const v: Vec3 = [0, 0, 0]; v[across] = q[0]; v[up] = q[1]; v[through] = y; return project(full, v); };
  const ring = job.from;
  const b = slimBox(ring), to = b.long >= SLIM * b.short ? now.at : b.at;
  // how far apart its two long edges come to lie in the picture, for each millimetre sideways and into the depth
  const wide = (turn: number) => {
    const c = Math.cos(turn), s = Math.sin(turn), o = seenAt(to, mid), l = seenAt([to[0] + 10 * c, to[1] + 10 * s], mid), n = seenAt([to[0] - 10 * s, to[1] + 10 * c], mid), d = seenAt(to, mid + 10), len = Math.hypot(l[0] - o[0], l[1] - o[1]) || 1;
    const off = (q: number[]) => ((l[0] - o[0]) * (q[1] - o[1]) - (l[1] - o[1]) * (q[0] - o[0])) / len / 10;
    return { n: off(n) / scale, d: Math.abs(off(d)) / scale };
  };
  const flat = wide(b.turn), sees = Math.abs(flat.n) > 0.3 && flat.d > DEEP;
  // one long edge as it shows, the other, along it, leant, longer, thicker: the depth follows from the two edges, where it can be seen
  const make = (x: number[]) => {
    const turn = b.turn + x[3], w = sees ? wide(turn) : flat, c = Math.cos(b.turn), s = Math.sin(b.turn), C = Math.cos(turn), S = Math.sin(turn);
    const side = (((x[0] + x[1]) / 2) * size) / (Math.abs(w.n) > 0.3 ? w.n : 1), factor = sees ? Math.max(0.12, 1 + ((x[1] - x[0]) * size) / Math.max(0.2, w.d) / (2 * half)) : 1, on = x[2] * size;
    const out = ring.map(([p, q]): Vec2 => {
      const u = ((p - b.at[0]) * c + (q - b.at[1]) * s) * Math.exp(x[4]) + on, v = ((q - b.at[1]) * c - (p - b.at[0]) * s) * Math.exp(x[5]) + side;
      return [to[0] + u * C - v * S, to[1] + u * S + v * C];
    });
    return { ring: out, shapes: job.remake(out, factor), factor };
  };
  const value = (x: number[]) => {
    const m = make(x), got = judge(m.shapes);
    // held to what was drawn, but lightly
    return got ? got.v + 0.07 * ((x[3] / 0.5) ** 2 + (x[4] / 0.5) ** 2 + (x[5] / 0.7) ** 2 + (Math.log(m.factor) / 0.8) ** 2) : 9;
  };
  // neither a lean nor a depth is found step by step from far off: several are tried, and the best few followed
  const inward = sees ? (half * flat.d) / size : 0, starts: Array<{ x: number[]; v: number }> = [];
  for (const r of [-0.42, -0.28, -0.14, 0, 0.14, 0.28, 0.42]) {
    if (left() <= 0 || job.signal?.aborted) break;
    await pause();
    for (const [e, f] of sees ? [[0, 0], [1, 0], [0, -1], [0.5, -0.5], [-0.5, 0.5]] : [[0, 0], [1, 1], [-1, -1]]) { const x = [e * (sees ? inward : 0.02), f * (sees ? inward : 0.02), 0, r, 0, 0]; starts.push({ x, v: value(x) }); }
  }
  starts.sort((p, q) => p.v - q.v);
  for (const { x: from } of starts.slice(0, 3)) {
    if (left() <= 0 || job.signal?.aborted) break;
    let got = await search(value, from, [0.02, 0.02, 0.02, 0.07, 0.12, 0.2], { evals: 200, ms: left() / 2, signal: job.signal });
    got = await search(value, got.x, [0.006, 0.006, 0.006, 0.03, 0.05, 0.12], { evals: 120, ms: left() / 2, signal: job.signal });
    let x = got.x;
    // drawn straight, it stays straight unless the picture plainly shows a lean
    if (Math.abs(x[3]) < LEANS) {
      const flat = await search((y) => value([y[0], y[1], y[2], 0, y[3], y[4]]), [x[0], x[1], x[2], x[4], x[5]], [0.006, 0.006, 0.006, 0.05, 0.12], { evals: 80, ms: Math.max(100, left() / 2), signal: job.signal }), y = flat.x;
      if (flat.value < got.value + 0.05) x = [y[0], y[1], y[2], 0, y[3], y[4]];
    }
    const { ring: r, shapes, factor } = make(x), j = judge(shapes);
    if (j && (!best || j.v < best.v)) best = { ...j, shapes, box: slimBox(r), deep: factor };
  }
  if (!best || best.v > 0.8 * first.v || best.edge < first.edge + 0.05) return null;
  const lean = (b: { turn: number }, near = 0) => { let t = (b.turn * 180) / Math.PI; while (t - near > 90) t -= 180; while (t - near < -90) t += 180; return Math.round(t); };
  // said against what was drawn, which is what the assistant knows
  const m = (v: number) => Math.round(v), d = m(job.deep), was = slimBox(job.from), depth = m(best.deep * (deep.hi - deep.lo)), at = lean(best.box), from = lean(was, at), words = [...(Math.abs(at - from) > 2 ? [`lying at ${at}° instead of ${from}°`] : []), `${m(best.box.long)} × ${m(best.box.short)} mm instead of ${m(was.long)} × ${m(was.short)}`, ...(depth !== d ? [`${depth} mm deep instead of ${d}`] : [])];
  return { shapes: best.shapes, said: `${part}: ${words.join(', ')}, as its faces show in the picture`, before: first.v, after: best.v };
}
