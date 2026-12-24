/**
 * The angle a picture was taken from, read off the picture itself. Most made
 * things have edges along their length, their depth and their height; seen at an
 * angle, each of the three families runs its own way across the picture, and
 * those three directions together give how far the camera was turned, how high
 * it stood, its roll and its lens. No size or corner has to be known.
 */
import type { Vec2, Vec3 } from '../core/types';
import { axesFor } from './camera';
import { lineField } from './fit';

/** A straight line of the picture, in its pixels, with how long it is. */
export interface Stroke { a: Vec2; b: Vec2; length: number }

/** The straight lines of a picture within the subject: ridges of colour change that run on in one direction. */
export function strokesOf(lab: Float32Array, w: number, h: number, within: Uint8Array | null, shortest: number): Stroke[] {
  const f = lineField(lab, w, h, within, 3), on = f.on, used = new Uint8Array(w * h), out: Stroke[] = [];
  const near = (x: number, y: number) => {
    if (!within) return true;
    // the subject's own edge counts too: a pixel or two outside it
    for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const X = x + a, Y = y + b; if (X >= 0 && Y >= 0 && X < w && Y < h && within[Y * w + X]) return true; }
    return false;
  };
  const order: number[] = [];
  for (let i = 0; i < on.length; i++) if (on[i] && near(i % w, Math.floor(i / w))) order.push(i);
  const mag = (i: number) => Math.hypot(f.gx[i], f.gy[i]);
  order.sort((p, q) => mag(q) - mag(p));
  for (const seed of order) {
    if (used[seed]) continue;
    const run = [seed];
    used[seed] = 1;
    let sx = f.gx[seed] / mag(seed), sy = f.gy[seed] / mag(seed);
    for (let k = 0; k < run.length; k++) {
      const x = run[k] % w, y = Math.floor(run[k] / w), l = Math.hypot(sx, sy) || 1;
      for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
        const X = x + a, Y = y + b, j = Y * w + X;
        if ((!a && !b) || X < 1 || Y < 1 || X >= w - 1 || Y >= h - 1 || used[j] || !on[j]) continue;
        const m = mag(j), c = (f.gx[j] * sx + f.gy[j] * sy) / (m * l);
        if (Math.abs(c) < 0.955) continue;
        used[j] = 1; run.push(j);
        sx += (Math.sign(c) * f.gx[j]) / m; sy += (Math.sign(c) * f.gy[j]) / m;
      }
    }
    if (run.length < 0.7 * shortest) continue;
    let mx = 0, my = 0, xx = 0, xy = 0, yy = 0;
    for (const i of run) { mx += (i % w) + 0.5; my += Math.floor(i / w) + 0.5; }
    mx /= run.length; my /= run.length;
    for (const i of run) { const dx = (i % w) + 0.5 - mx, dy = Math.floor(i / w) + 0.5 - my; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
    const t = 0.5 * Math.atan2(2 * xy, xx - yy), c = Math.cos(t), s = Math.sin(t);
    let lo = Infinity, hi = -Infinity, off = 0;
    for (const i of run) { const dx = (i % w) + 0.5 - mx, dy = Math.floor(i / w) + 0.5 - my, p = dx * c + dy * s; lo = Math.min(lo, p); hi = Math.max(hi, p); off += (dy * c - dx * s) ** 2; }
    const length = hi - lo;
    // straight, and all along
    if (length < shortest || Math.sqrt(off / run.length) > Math.max(0.8, 0.012 * length) || run.length < 0.6 * length) continue;
    out.push({ a: [mx + lo * c, my + lo * s], b: [mx + hi * c, my + hi * s], length });
  }
  return out;
}

/** An angle: turned from the front, from above and rolled, in degrees, and one over the focal length in pixels (0: no perspective). */
export interface Angle { turn: number; above: number; roll: number; lens: number }

/** Which way a line along a world axis runs at a place in the picture, as a unit vector (either way round), or null when it points at the viewer. */
function runs(ax: { right: Vec3; up: Vec3; toward: Vec3 }, lens: number, axis: 0 | 1 | 2, x: number, y: number): Vec2 | null {
  const dx = ax.right[axis] + lens * ax.toward[axis] * x, dy = -ax.up[axis] + lens * ax.toward[axis] * y, l = Math.hypot(dx, dy);
  return l < 0.12 ? null : [dx / l, dy / l];
}

const DEG = 180 / Math.PI;
/** How far off, in degrees, a line may run and still count about half. */
const LOOSE = 1.6;

interface Judged { value: number; along: [number, number, number] }

/** How much of the picture's lines run along the three axes seen from an angle. */
function judge(list: Array<{ x: number; y: number; dx: number; dy: number; w: number; axis?: 0 | 1 | 2 }>, q: Angle): Judged {
  const ax = axesFor(q.turn, q.above, q.roll), along: [number, number, number] = [0, 0, 0];
  let value = 0;
  for (const s of list) {
    let best = 0, which = -1;
    for (const k of [0, 1, 2] as const) {
      if (s.axis !== undefined && s.axis !== k) continue;
      const d = runs(ax, q.lens, k, s.x, s.y);
      if (!d) continue;
      const off = Math.asin(Math.min(1, Math.abs(d[0] * s.dy - d[1] * s.dx))) * DEG, v = 1 / (1 + (off / LOOSE) ** 4);
      if (v > best) { best = v; which = k; }
    }
    value += s.w * best;
    if (which >= 0 && best > 0.5) along[which] += s.w;
  }
  return { value, along };
}

export interface FoundAngle extends Angle {
  /** The share of the lines that run along the three axes. */
  share: number;
  /** The share along each of x, y and z. */
  along: [number, number, number];
  /** How far the turn and the height could be off with the lines still agreeing about as well, in degrees. */
  unsure: number;
  /** The lines fix the angle. */
  sure: boolean;
}

/** An ordinary lens: about 28° across the picture. */
const LENS = 28 / DEG;

/**
 * Finds the angle the picture's lines agree on, near a first estimate (they say
 * which edges run along the depth and which along the length only together with it).
 */
export function angleFromStrokes(strokes: Stroke[], width: number, height: number, guess: { turn: number; above: number }, reach = { turn: 28, above: 18 }): FoundAngle | null {
  if (strokes.length < 4) return null;
  const size = Math.max(width, height), usual = (2 * Math.tan(LENS / 2)) / size;
  const list = strokes.map((s) => ({ x: (s.a[0] + s.b[0]) / 2 - width / 2, y: (s.a[1] + s.b[1]) / 2 - height / 2, dx: (s.b[0] - s.a[0]) / s.length, dy: (s.b[1] - s.a[1]) / s.length, w: Math.min(s.length, 0.25 * size) }));
  const total = list.reduce((t, s) => t + s.w, 0);
  const cost = (q: Angle) => 0.004 * (q.roll / 3) ** 2 + 0.01 * (Math.log(Math.max(q.lens, 0.05 * usual) / usual) / Math.log(2)) ** 2 + 0.004 * (((q.turn - guess.turn) / reach.turn) ** 2 + ((q.above - guess.above) / reach.above) ** 2);
  const value = (q: Angle) => judge(list, q).value / total - cost(q);
  const tried: Array<{ q: Angle; v: number }> = [];
  for (let t = -reach.turn; t <= reach.turn; t += 2) for (let a = -reach.above; a <= reach.above; a += 2) for (const roll of [-2, 0, 2]) for (const lens of [0.4 * usual, usual, 1.8 * usual]) {
    const q = { turn: guess.turn + t, above: guess.above + a, roll, lens };
    tried.push({ q, v: value(q) });
  }
  tried.sort((p, q) => q.v - p.v);
  const polish = (q0: Angle): { q: Angle; v: number } => {
    let q = q0, v = value(q);
    for (const step of [1, 0.4, 0.15]) for (let go = true, n = 0; go && n < 40; n++) {
      go = false;
      for (const [k, d] of [['turn', step], ['above', step], ['roll', 0.6 * step], ['lens', 0.15 * step * usual]] as Array<[keyof Angle, number]>) for (const s of [-1, 1]) {
        const p = { ...q, [k]: Math.max(k === 'lens' ? 0 : -Infinity, q[k] + s * d) }, u = value(p);
        if (u > v + 1e-6) { q = p; v = u; go = true; }
      }
      // turn and height go together along one family of lines
      for (const [dt, da] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { const p = { ...q, turn: q.turn + dt * step, above: q.above + 0.5 * da * step }, u = value(p); if (u > v + 1e-6) { q = p; v = u; go = true; } }
    }
    return { q, v };
  };
  const peaks: Array<{ q: Angle; v: number }> = [];
  for (const { q } of tried) {
    if (peaks.length >= 6) break;
    if (peaks.some((p) => Math.hypot(p.q.turn - q.turn, p.q.above - q.above) < 5)) continue;
    peaks.push(polish(q));
  }
  peaks.sort((p, q) => q.v - p.v);
  const best = peaks[0], j = judge(list, best.q), along = j.along.map((v) => v / total) as [number, number, number];
  // how far away another angle explains the lines nearly as well
  let unsure = 0;
  for (const p of [...tried, ...peaks]) if (p.v > best.v - 0.045) unsure = Math.max(unsure, Math.max(Math.abs(p.q.turn - best.q.turn), Math.abs(p.q.above - best.q.above)));
  const share = j.value / total;
  return { ...best.q, share, along, unsure, sure: share > 0.62 && unsure <= 5.2 && along[0] > 0.06 && along[1] > 0.06 };
}
