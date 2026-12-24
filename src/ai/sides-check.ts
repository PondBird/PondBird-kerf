/**
 * Holds the sides the assistant drew up to the real picture, before the user is
 * asked to check them: how much of the drawing overlaps the object (with the
 * camera moved over it first), which of its lines really lie on a line of the
 * picture, which end of the object the picture shows, and which plain boxes the
 * picture shows to be something else.
 */
import type { Vec2, Vec3 } from '../core/types';
import { cameraWords, drawModel, modelLines, project, scaleCamera, type ModelView, type PhotoCamera } from './camera';
import { CAMERA_STEPS, centreCamera, distanceTo, fitCamera, lineField, nudgeCamera, scoreMeshes, search, type LineField } from './fit';
import type { PictureRef } from './picture';
import { targetOf } from './picture-tools';
import { SIDES, partsOf, pictureOfSide, reachAt, sideAxes, spanAlong, type RoughSolid, type Side, type SideShape, type SideShapes } from './sides';
import { r } from './toolkit';

/** The overlap with the picture a drawing needs before the user is asked to check it. */
export const LINES_UP = 85;
/** Drawings in a row that may fall short of it; the next is shown as it is, with a warning. */
export const MOST_TRIES = 4;
/** What moving the camera must gain, in points of overlap, to be worth it. */
const GAIN = 2;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The end of the object that the camera sees, or null when it looks at it square on. */
export function endInView(cam: PhotoCamera): 'left' | 'right' | null {
  return Math.abs(cam.toward[0]) < 0.12 ? null : cam.toward[0] < 0 ? 'left' : 'right';
}

export interface Lined {
  camera: PhotoCamera;
  /** Percent, before the camera was moved and after. */
  before: number;
  overlap: number;
  /** How the camera moved, when it did, in words. */
  moved: string | null;
  /** The best overlap found, however little better, and the whole score with it (lower is better). */
  best: number;
  total: number;
}

/**
 * The camera moved to where the drawing lies over the subject best. Where the
 * drawing stands in the world is a free choice, so a drawing that is only out
 * of place is not a wrong one. A camera from marked points keeps its angle, unless `turn` is given.
 */
export async function lineUp(pic: PictureRef, rough: Pick<RoughSolid, 'meshes'>, { turn = !pic.exact, signal }: { turn?: boolean; signal?: AbortSignal } = {}): Promise<Lined | null> {
  const cam = pic.camera!, { target: t } = await targetOf(pic, cam, 260);
  if (!t.mask || !rough.meshes.length) return null;
  const was = scoreMeshes(rough.meshes, t);
  const start = centreCamera(rough.meshes, t, cam);
  // slid and scaled only: over the box of the subject, and from where it was
  let best = { cam, s: was };
  for (const from of [start, cam]) {
    const at = (d: number[]) => nudgeCamera(from, [0, 0, 0, ...d]);
    const got = await search((d) => scoreMeshes(rough.meshes, t, at(d)).total, [0, 0, 0], [CAMERA_STEPS[3], CAMERA_STEPS[4], CAMERA_STEPS[5]], { evals: 90, ms: 2500, signal });
    const s = scoreMeshes(rough.meshes, t, at(got.x));
    if (s.total < best.s.total) best = { cam: at(got.x), s };
  }
  if (turn && 100 * best.s.overlap < 96) {
    const got = await fitCamera(rough.meshes, t, best.cam, { evals: 320, ms: 6000, signal }, false, pic.judged ?? cam.toward);
    if (got.score.total < best.s.total) best = { cam: got.camera, s: got.score };
  }
  const before = r(100 * was.overlap, 1), overlap = r(100 * best.s.overlap, 1), score = { best: overlap, total: best.s.total };
  if (overlap < before + GAIN) return { camera: cam, before, overlap: before, moved: null, ...score };
  return { camera: best.cam, before, overlap, moved: sayMove(rough, cam, best.cam), ...score };
}

/** In world mm, how far off the drawing was from where the picture shows the object. */
function sayMove(rough: Pick<RoughSolid, 'meshes'>, was: PhotoCamera, now: PhotoCamera): string {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { positions: P } of rough.meshes) for (let i = 0; i < P.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], P[i]); hi[k] = Math.max(hi[k], P[i]); }
  const mid = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as Vec3, a = project(was, mid), b = project(now, mid);
  const dx = (b[0] - a[0]) / was.s, dy = (a[1] - b[1]) / was.s, size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const say: string[] = [];
  if (Math.abs(dy) > 0.01 * size) say.push(`${r(Math.abs(dy), 0)} mm too ${dy > 0 ? 'low' : 'high'}`);
  if (Math.abs(dx) > 0.01 * size) say.push(`${r(Math.abs(dx), 0)} mm too far to the ${dx > 0 ? 'left' : 'right'}`);
  const k = now.s / was.s;
  const big = Math.abs(k - 1) > 0.015 ? `${r(100 * Math.abs(1 - 1 / k), 0)}% too ${k > 1 ? 'small' : 'large'}` : '';
  const p = cameraWords(was), q = cameraWords(now);
  const turned = Math.abs(p.turned_deg - q.turned_deg) > 1 || Math.abs(p.from_above_deg - q.from_above_deg) > 1;
  const off = [say.length ? `lay ${say.join(' and ')}` : '', big ? `was ${big}` : ''].filter(Boolean).join(' and ');
  return `${off ? `The drawing ${off} for this camera, so the camera was moved to fit it` : 'The camera was moved to fit the drawing'}${turned ? `; it is now turned ${q.turned_deg}° and ${q.from_above_deg}° from above (it was ${p.turned_deg}° and ${p.from_above_deg}°)` : ''}. Places measured before this belong to the old camera.`;
}

// ---------------------------------------------------------------- which lines lie on the picture

/** The picture's lines and the subject's edge at one size, with the way across each. */
interface Evidence { w: number; h: number; cam: PhotoCamera; lines: LineField; view: ModelView; tol: number; size: number; names: string[]; mask: Uint8Array | null }

/** The subject's edge as lines, with directions, added to the picture's own. */
function withRim(f: LineField, mask: Uint8Array, w: number, h: number): void {
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x] ? 1 : 0);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!mask[i] || (mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w])) continue;
    const d = across((X, Y) => at(X, Y) === 1, x, y);
    if (!d) continue;
    f.on[i] = 1; [f.gx[i], f.gy[i]] = d;
  }
}

export async function evidenceOf(pic: PictureRef, cam: PhotoCamera, rough: RoughSolid): Promise<Evidence> {
  const { target: t, found } = await targetOf(pic, cam, 900);
  // lines inside the object are weaker than its edge against the background, which is added after
  const lines = lineField(t.lab, t.w, t.h, t.mask, 3.5);
  if (t.mask) withRim(lines, t.mask, t.w, t.h);
  const b = found?.clear ? found.box.map((v) => (v * t.w) / pic.width) : [0, 0, t.w, t.h], size = Math.max(b[2] - b[0], b[3] - b[1]);
  return { w: t.w, h: t.h, cam: scaleCamera(cam, t.w, t.h), lines, view: drawModel(rough.meshes, cam, t.w, t.h), tol: Math.max(1.6, 0.0045 * size), size, names: rough.names, mask: t.mask };
}

/** Whether a line of the picture runs through or beside a pixel, across the direction [nx, ny]. */
function lineAt(e: Evidence, x: number, y: number, nx: number, ny: number, tol = e.tol): boolean {
  const R = Math.ceil(tol);
  for (let b = -R; b <= R; b++) for (let a = -R; a <= R; a++) {
    if (a * a + b * b > tol * tol) continue;
    const X = Math.floor(x) + a, Y = Math.floor(y) + b;
    if (X < 0 || Y < 0 || X >= e.w || Y >= e.h) continue;
    const i = Y * e.w + X;
    if (!e.lines.on[i]) continue;
    const gx = e.lines.gx[i], gy = e.lines.gy[i];
    if (Math.abs(gx * nx + gy * ny) >= 0.86 * Math.hypot(gx, gy)) return true;
  }
  return false;
}

/** A side's [a, b] as a point of the world, on the plane at `d` through it. */
function lift(side: Side, d: number, [a, b]: Vec2): Vec3 {
  const { across, up, through } = sideAxes(side), q: Vec3 = [0, 0, 0];
  q[across] = a; q[up] = b; q[through] = d;
  return q;
}

/** Runs of an outline from corner to corner; a long straight stretch is one by itself. */
export function stretches(ring: Vec2[], closed = true): number[][] {
  const n = ring.length, m = closed ? n : n - 1;
  const seg = Array.from({ length: m }, (_, i) => { const a = ring[i], b = ring[(i + 1) % n]; return { l: Math.hypot(b[0] - a[0], b[1] - a[1]), t: Math.atan2(b[1] - a[1], b[0] - a[0]) }; });
  const total = seg.reduce((s, q) => s + q.l, 0), long = 0.1 * total;
  const breaks = (i: number) => {
    const p = seg[(i + m - 1) % m], q = seg[i];
    if (!closed && !i) return true;
    let d = Math.abs(q.t - p.t); if (d > Math.PI) d = 2 * Math.PI - d;
    return d > 0.44 || (p.l > long) !== (q.l > long) || (p.l > long && q.l > long && d > 0.05);
  };
  const from = seg.findIndex((_, i) => breaks(i));
  if (from < 0) return [seg.map((_, i) => i)];
  const out: number[][] = [];
  for (let k = 0; k < m; k++) { const i = (from + k) % m; if (!k || breaks(i)) out.push([i]); else out[out.length - 1].push(i); }
  return out;
}

interface Tally { n: number; seen: number; hit: number }

/** Each stretch of a line held against the picture, on the plane that `depth` gives for it. */
function tally(e: Evidence, side: Side, depth: (mid: Vec2) => number, line: Vec2[], runs: number[][], part: string, slack: number): Tally[] {
  const n = line.length, own = e.names.indexOf(part);
  return runs.map((run) => {
    const out: Tally = { n: 0, seen: 0, hit: 0 };
    const A = line[run[0]], B = line[(run[run.length - 1] + 1) % n], half = line[run[run.length >> 1]], d = depth(run.length > 1 ? half : [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]);
    for (const i of run) {
      const P = line[i], Q = line[(i + 1) % n], l = Math.hypot(Q[0] - P[0], Q[1] - P[1]);
      if (l < 1e-6) continue;
      const a = project(e.cam, lift(side, d, P)), b = project(e.cam, lift(side, d, Q)), dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      // moved sideways by 1 mm on its own side, how far the line would move in the picture: too little, and its place is not shown
      const o = project(e.cam, lift(side, d, [P[0] - (Q[1] - P[1]) / l, P[1] + (Q[0] - P[0]) / l]));
      const shows = len < 1e-6 ? 0 : Math.abs((o[0] - a[0]) * dy - (o[1] - a[1]) * dx) / len / e.cam.s;
      const steps = Math.max(1, Math.round(len / 2));
      for (let k = 0; k < steps; k++) {
        const f = (k + 0.5) / steps, x = a[0] + f * dx, y = a[1] + f * dy, Z = a[2] + f * (b[2] - a[2]);
        out.n++;
        if (shows < 0.3 || x < 0 || y < 0 || x >= e.w || y >= e.h) continue;
        const j = Math.floor(y) * e.w + Math.floor(x);
        if (e.view.id[j] >= 0 && e.view.depth[j] > Z + (e.view.id[j] === own ? 2 * slack : slack)) continue;
        out.seen++;
        if (lineAt(e, x, y, -dy / len, dx / len)) out.hit++;
      }
    }
    return out;
  });
}

/** The way across the edge of a region at a pixel, from the pixels round it. */
function across(inside: (x: number, y: number) => boolean, x: number, y: number): Vec2 | null {
  let gx = 0, gy = 0;
  for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) if (inside(x + a, y + b)) { gx += a; gy += b; }
  const l = Math.hypot(gx, gy);
  return l < 1 ? null : [gx / l, gy / l];
}

/** How much of a part's edge, as the rough solid shows it from the camera, lies on lines of the picture. */
function edgeFit(e: Evidence, part: string): number {
  const own = e.names.indexOf(part), { id } = e.view, { w, h } = e;
  if (own < 0) return 0;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && id[y * w + x] === own;
  let n = 0, hit = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    if (!inside(x, y) || (inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1))) continue;
    const d = across(inside, x, y);
    if (!d) continue;
    n++;
    if (lineAt(e, x + 0.5, y + 0.5, d[0], d[1])) hit++;
  }
  return n < 20 ? 0 : hit / n;
}

/** An outline that is mostly curves, such as a circle. */
const curved = (ring: Vec2[]) => {
  const n = ring.length, len = (i: number) => Math.hypot(ring[(i + 1) % n][0] - ring[i][0], ring[(i + 1) % n][1] - ring[i][1]);
  let all = 0, bent = 0;
  for (const run of stretches(ring)) { const l = run.reduce((s, i) => s + len(i), 0); all += l; if (run.length > 3) bent += l; }
  return bent > 0.5 * all;
};

/** How much of a stretch must lie on the picture's lines: one the assistant says it measured, and one it guessed. */
const CLAIMED = 0.6, GUESSED = 0.8;
/** The same for a drawing that does not line up, where lines meet by chance; nothing guessed counts there. */
const LOOSE = 0.75;

/**
 * Marks every line of the drawing that lies on a line of the picture, seen through
 * the camera (`checked`, a flag for each stretch from point to point). Nothing
 * else counts as measured, whatever the assistant said of it. Returns the parts
 * said to be measured that are not where the picture shows a line.
 */
export function checkLines(all: SideShapes, e: Evidence | null, linedUp = true): string[] {
  const wrong: string[] = [], fits = new Map<string, number>();
  const fitOf = (part: string) => { if (!fits.has(part)) fits.set(part, edgeFit(e!, part)); return fits.get(part)!; };
  for (const side of SIDES) for (const s of all[side] ?? []) {
    const said = s.said, lines = s.seam ? [s.seam] : s.rings;
    s.checked = lines.map((l) => new Array(l.length).fill(false));
    s.seen = false;
    const { axes, through } = sideAxes(side);
    if (!e || dot(axes.toward, e.cam.toward) < 0.1) { if (said && e) wrong.push(`${s.part} (${side}): the picture does not show this side`); continue; }
    // the plane it lies on: where the part's surface is there, or its near face. No other: a line in the wrong place could be excused by its depth
    const span = spanAlong(all, through, s.part) ?? spanAlong(all, through), slack = 0.03 * ((e.size / e.cam.s) || 1);
    const near = Math.sign(axes.toward[through]) > 0;
    const face = span ? (near ? span.hi : span.lo) : 0;
    const planes: Array<(mid: Vec2) => number> = [(m) => reachAt(all, s.part, side, m)?.[near ? 1 : 0] ?? face, () => face];
    const runs = lines.map((l) => stretches(l, !s.seam));
    let best: Tally[][] | null = null, most = -1;
    for (const d of planes) {
      const got = lines.map((l, k) => tally(e, side, d, l, runs[k], s.part, slack)), hit = got.flat().reduce((q, t) => q + t.hit, 0), of = got.flat().reduce((q, t) => q + t.n, 0);
      // the near face first: another plane must be clearly better
      if (hit / Math.max(1, of) > most + (best ? 0.08 : 0)) { most = hit / Math.max(1, of); best = got; }
    }
    const need = linedUp ? (said ? CLAIMED : GUESSED) : said ? LOOSE : 2;
    // a part that is round seen from another side has no line of its own where its surface turns away: its edge as the camera sees it counts
    const round = !s.seam && SIDES.some((q) => sideAxes(q).through !== through && (all[q] ?? []).some((o) => o.part === s.part && o.rings.length && curved(o.rings[0])));
    const turns = round && fitOf(s.part) >= (linedUp ? 0.75 : 0.85);
    let good = 0, whole = 0, visible = 0, hits = 0;
    best!.forEach((list, k) => {
      const yes = list.map((t) => (t.n < 5 ? null : t.seen >= 0.35 * t.n && (turns || t.hit >= need * t.seen)));
      yes.forEach((v, i) => {
        // a short stretch goes with those beside it
        const m = yes.length, ok = v ?? ((yes[(i + 1) % m] ?? false) && (yes[(i + m - 1) % m] ?? false));
        if (ok) for (const j of runs[k][i]) s.checked![k][j] = true;
        good += ok ? list[i].n : 0; whole += list[i].n; visible += list[i].seen; hits += list[i].hit;
      });
    });
    s.seen = good >= 0.5 * whole;
    if (said && !s.seen && visible > 0.4 * whole && hits < need * visible) wrong.push(`${s.part} (${side}): ${r((100 * hits) / Math.max(1, visible), 0)}% of its line lies on a line of the picture`);
  }
  return wrong;
}

// ---------------------------------------------------------------- plain boxes that are something else

const isBox = (s: SideShape) => s.rings.length > 0 && s.rings[0].length === 4 && s.rings[0].every((p, i, l) => { const q = l[(i + 1) % 4]; return Math.abs(p[0] - q[0]) < 1e-6 || Math.abs(p[1] - q[1]) < 1e-6; });

/**
 * Larger parts drawn as plain boxes on every side, where the picture shows long
 * lines running along their face: an octagon, a step, a seam.
 */
export function plainBoxes(all: SideShapes, e: Evidence): Array<{ part: string; text: string }> {
  const out: Array<{ part: string; text: string; size: number }> = [];
  // the long side that faces the camera most
  const side = (['front', 'right', 'left', 'top', 'back'] as Side[]).filter((s) => all[s]?.length).sort((a, b) => dot(sideAxes(b).axes.toward, e.cam.toward) - dot(sideAxes(a).axes.toward, e.cam.toward))[0];
  if (!side || dot(sideAxes(side).axes.toward, e.cam.toward) < 0.5) return [];
  const { axes, through, across, up } = sideAxes(side), near = Math.sign(axes.toward[through]) > 0;
  // a line that the drawing has there itself is no news
  const drawn = distanceTo(modelLines(e.view), e.w, e.h, 5);
  for (const part of partsOf(all)) {
    const every = SIDES.flatMap((q) => (all[q] ?? []).filter((s) => s.part === part && !s.seam));
    const face = (all[side] ?? []).find((s) => s.part === part && s.rings.length);
    const others = SIDES.filter((q) => sideAxes(q).through !== through).flatMap((q) => (all[q] ?? []).filter((s) => s.part === part && s.rings.length));
    if (!face || !others.length || !others.every(isBox) || !every.length) continue;
    const span = spanAlong(all, through, part);
    if (!span) continue;
    const a = face.rings[0].map((q) => q[0]), b = face.rings[0].map((q) => q[1]);
    const box = [Math.min(...a), Math.min(...b), Math.max(...a), Math.max(...b)], wide = box[2] - box[0], tall = box[3] - box[1];
    if (Math.min(wide, tall) * e.cam.s < 0.05 * e.size || Math.max(wide, tall) * e.cam.s < 0.16 * e.size) continue;
    const along = wide >= tall ? 0 : 1, d = near ? span.hi : span.lo, own = e.names.indexOf(part);
    const point = (t: number, v: number): Vec2 => (along ? [box[0] + v * wide, box[1] + t * tall] : [box[0] + t * wide, box[1] + v * tall]);
    const found: number[] = [];
    let last = -1;
    for (let k = 0; k <= 56; k++) {
      const v = 0.12 + (0.76 * k) / 56;
      let seen = 0, hit = 0;
      for (let i = 0; i < 60; i++) {
        const t = 0.08 + (0.84 * (i + 0.5)) / 60, p = project(e.cam, lift(side, d, point(t, v))), q = project(e.cam, lift(side, d, point(t + 0.01, v)));
        const x = Math.floor(p[0]), y = Math.floor(p[1]);
        if (x < 0 || y < 0 || x >= e.w || y >= e.h || (own >= 0 && e.view.id[y * e.w + x] !== own)) continue;
        seen++;
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        if (drawn[y * e.w + x] > 3.5 && lineAt(e, p[0], p[1], -(q[1] - p[1]) / l, (q[0] - p[0]) / l, 1.5)) hit++;
      }
      if (seen < 20 || hit < 0.55 * seen) continue;
      if (last < 0 || k - last > 4) found.push(v);
      last = k;
    }
    if (!found.length) continue;
    const axis = 'xyz'[along ? across : up], end = SIDES.filter((q) => sideAxes(q).through === (along ? up : across) && all[q]?.length)[0] ?? (along ? 'top' : 'left');
    const at = found.map((v) => r(along ? box[0] + v * wide : box[1] + v * tall, 0));
    out.push({ part, size: wide * tall, text: `${part} is a plain box from every side, but the picture shows ${found.length === 1 ? 'a long line' : `${found.length} long lines`} along it (at ${axis} ${at.join(', ')}): faces at an angle, as an octagon has, a step or a seam. Draw its true section on the ${end}${end === 'top' ? '' : ' side'}, or the line on its face.` });
  }
  return out.sort((p, q) => q.size - p.size).slice(0, 5);
}

// ---------------------------------------------------------------- drawn openings in the finished build

/**
 * Openings of the drawing that the built parts do not have: seen from that side,
 * the same body goes on inside the opening at the same depth as round it.
 */
export function openingsNotCut(all: SideShapes, b: Pick<RoughSolid, 'meshes'>): string[] {
  const out: string[] = [];
  for (const side of SIDES) {
    const shapes = all[side] ?? [];
    if (!shapes.some((s) => s.rings.length > 1)) continue;
    const p = pictureOfSide(side, shapes, 900);
    if (!p) continue;
    const { width: w, height: h } = p.px, v = drawModel(b.meshes, p.camera, w, h), { across, up } = sideAxes(side);
    shapes.forEach((s, n) => s.rings.slice(1).forEach((ring) => {
      const px = ring.map((q) => { const [x, y] = project(p.camera, lift(side, 0, q)); return [x, y] as Vec2; });
      const cx = px.reduce((t, q) => t + q[0], 0) / px.length, cy = px.reduce((t, q) => t + q[1], 0) / px.length;
      const area = px.reduce((t, q, i) => { const m = px[(i + 1) % px.length]; return t + q[0] * m[1] - m[0] * q[1]; }, 0) / 2;
      if (Math.abs(area) < 12) return;
      const inside: number[] = [], round: number[] = [], at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : Math.floor(y) * w + Math.floor(x));
      px.forEach((q, i) => {
        const m = px[(i + 1) % px.length], l = Math.hypot(m[0] - q[0], m[1] - q[1]);
        if (l < 1e-6) return;
        const nx = (Math.sign(area) * (m[1] - q[1])) / l, ny = (-Math.sign(area) * (m[0] - q[0])) / l;
        for (let k = 0, steps = Math.max(1, Math.round(l / 3)); k < steps; k++) {
          const f = (k + 0.5) / steps, x = q[0] + f * (m[0] - q[0]), y = q[1] + f * (m[1] - q[1]), o = at(x + 4 * nx, y + 4 * ny);
          if (o >= 0 && p.at[o] === n) round.push(o);
          for (const t of [0.15, 0.4, 0.65]) { const j = at(cx + t * (x - cx), cy + t * (y - cy)); if (j >= 0 && p.at[j] < n) inside.push(j); }
        }
      });
      if (round.length < 6 || inside.length < 6) return;
      const count = new Map<number, number>();
      for (const j of round) count.set(v.id[j], (count.get(v.id[j]) ?? 0) + 1);
      const [body, much] = [...count].sort((a, c) => c[1] - a[1])[0];
      if (body < 0 || much < 0.5 * round.length) return;
      const deep = round.filter((j) => v.id[j] === body).map((j) => v.depth[j]).sort((a, c) => a - c), lo = deep[Math.floor(0.1 * deep.length)], hi = deep[Math.floor(0.9 * deep.length)];
      const solid = inside.filter((j) => v.id[j] === body && v.depth[j] > lo - 0.4 && v.depth[j] < hi + 5).length;
      if (solid < 0.7 * inside.length) return;
      const a = ring.map((q) => q[0]), c = ring.map((q) => q[1]);
      out.push(`${s.part}, ${side}: the opening at ${'xyz'[across]} ${r(Math.min(...a), 1)} to ${r(Math.max(...a), 1)}, ${'xyz'[up]} ${r(Math.min(...c), 1)} to ${r(Math.max(...c), 1)} is drawn but not there: cut it out ("cut" with an extrude of its outline)`);
    }));
  }
  return out;
}
