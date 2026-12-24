/** Screw threads and coil springs: the two shapes that wind round an axis. */
import type { Vec3 } from './types';

/** How deep an ISO metric thread is cut on a screw, as a share of its pitch. */
export const THREAD_DEPTH = 0.6134;

/** Steps round one turn of a thread: fewer on long fine ones, which are seen small. */
export function threadSteps(diameter: number, turns: number): number {
  const fine = diameter < 4 ? 18 : diameter < 7 ? 24 : 30;
  return turns > 90 ? 12 : turns > 45 ? Math.min(fine, 18) : fine;
}

/**
 * The skin of a 60° thread winding up the Z axis from z0 to at least z1 (longer both ways,
 * to be trimmed): a flat crest, a flank in, a flat root and a flank out, once a turn.
 * Returns its corners and triangles, closed at each end by a cone to the axis.
 */
export function threadMesh(diameter: number, pitch: number, z0: number, z1: number, cap: (outline: [number, number][]) => [number, number, number][]): { verts: Float32Array; tris: Uint32Array } {
  const R = diameter / 2, r = R - THREAD_DEPTH * pitch, flank = THREAD_DEPTH * pitch * Math.tan(Math.PI / 6);
  // along the axis: half the crest either side of where it starts, so the profile is [radius, z]
  const prof: [number, number][] = [[R, 0], [R, pitch / 8], [r, pitch / 8 + flank], [r, pitch - flank]];
  const turns = Math.ceil((z1 - z0) / pitch) + 3, n = threadSteps(diameter, turns), N = turns * n, K = prof.length;
  const start = z0 - 1.5 * pitch;
  const verts = new Float32Array(((N + 1) * K + 2) * 3);
  let v = 0;
  for (let j = 0; j <= N; j++) {
    const a = (2 * Math.PI * (j % n)) / n, c = Math.cos(a), s = Math.sin(a), z = start + (pitch * j) / n;
    for (const [rad, dz] of prof) { verts[v++] = rad * c; verts[v++] = rad * s; verts[v++] = z + dz; }
  }
  const low = (N + 1) * K, high = low + 1, zLow = start - 2 * pitch, zHigh = start + pitch * (turns + 1) + 2 * pitch;
  verts[3 * low + 2] = zLow; verts[3 * high + 2] = zHigh;
  const at = (j: number, k: number) => j * K + k, tris: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => tris.push(a, b, c, a, c, d);
  // round the axis one way, up it the other: seen from outside, anticlockwise
  for (let j = 0; j < N; j++) {
    for (let k = 0; k + 1 < K; k++) quad(at(j, k), at(j + 1, k), at(j + 1, k + 1), at(j, k + 1));
    if (j + n < N) quad(at(j, K - 1), at(j + 1, K - 1), at(j + 1 + n, 0), at(j + n, 0));
  }
  for (let j = 0; j < n; j++) tris.push(low, at(j + 1, 0), at(j, 0));
  for (let j = N - n; j < N; j++) tris.push(high, at(j, K - 1), at(j + 1, K - 1));
  // what is left at each end is flat, in the half-plane where the winding starts and stops
  const flat = (ids: number[], flip: boolean) => {
    const pts = ids.map((i) => [verts[3 * i], verts[3 * i + 2]] as [number, number]);
    for (const [a, b, c] of cap(pts)) { if (flip) tris.push(ids[a], ids[c], ids[b]); else tris.push(ids[a], ids[b], ids[c]); }
  };
  flat([low, at(0, 0), at(0, 1), at(0, 2), at(0, 3), at(n, 0)], false);
  flat([high, at(N - n, 3), at(N, 0), at(N, 1), at(N, 2), at(N, 3)], true);
  return { verts, tris: new Uint32Array(tris) };
}

/** A compression spring: outside and wire diameter, free length and turns in all, the end one at each side closed up and ground flat. */
export interface CoilSpec { outer: number; wire: number; length: number; turns: number }

/** Closed coils stand this much further apart than the wire is thick, so they never quite touch as drawn. */
const CLOSED = 1.04;

/** How high the middle of the wire is after `t` turns, from 0 at one end to the free length at the other. */
export function coilHeight(s: CoilSpec, t: number): number {
  const end = CLOSED * s.wire, active = s.turns - 2, rise = s.length - 2 * end;
  if (t <= 1) return end * t;
  if (t >= s.turns - 1) return s.length - end * (s.turns - t);
  // the climb goes from that of the closed coil to that of the open ones and back, a little at a time
  const u = (t - 1) / active, ease = Math.min(0.25, 0.35 / active), p = (end * active) / rise, q = (1 - p * ease) / (1 - ease);
  const half = (x: number) => (x < ease ? p * x + ((q - p) * x * x) / (2 * ease) : (ease * (p + q)) / 2 + q * (x - ease));
  return end + rise * (u <= 0.5 ? half(u) : 1 - half(1 - u));
}

/** The middle of the wire, from one ground end to the other, its axis along Z and its middle at the origin. */
export function coilPath(s: CoilSpec): Vec3[] {
  const r = (s.outer - s.wire) / 2, per = s.turns > 25 ? 20 : 28, n = Math.ceil(s.turns * per), out: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = (s.turns * i) / n, a = 2 * Math.PI * t;
    out.push([r * Math.cos(a), r * Math.sin(a), coilHeight(s, t) - s.length / 2]);
  }
  return out;
}

/** The wire and coils a spring can have, or why not. */
export function coilProblem(s: CoilSpec): string | null {
  if (!(s.turns >= 3)) return 'a spring needs at least 3 coils: one closed at each end, and one to spring';
  if (s.outer < 3.5 * s.wire) return `${s.wire} mm wire cannot be wound as tight as ${s.outer} mm across: make it at least ${Math.ceil(35 * s.wire) / 10} mm, or use thinner wire`;
  const solid = s.turns * s.wire;
  if (s.length < 1.12 * solid + 0.1) return `${s.turns} coils of ${s.wire} mm wire are ${Math.round(solid * 10) / 10} mm long with no gaps: make it longer, or use fewer coils or thinner wire`;
  return null;
}

/** What a spring does: N per mm squashed, how short it goes, and the push there. `G` is its material's stiffness in shear, MPa: steel's unless said. */
export function springFacts(s: CoilSpec, G = 79300): { rate: number; solid: number; travel: number; full: number } {
  const D = s.outer - s.wire, rate = (G * s.wire ** 4) / (8 * D ** 3 * (s.turns - 2)), solid = s.turns * s.wire;
  return { rate, solid, travel: s.length - solid, full: rate * (s.length - solid) };
}

/** How far along the spring's squash a point of it is: 0 moves with the coil at its -Z end, 1 with the one at its +Z end. The point is in the spring's own frame. */
export function coilShare(s: CoilSpec, x: number, y: number, z: number): number {
  const turn = ((Math.atan2(y, x) / (2 * Math.PI)) + 1) % 1, h = z + s.length / 2;
  let best = 0, off = Infinity;
  for (let k = 0; k <= Math.ceil(s.turns); k++) {
    const t = Math.min(s.turns, k + turn), d = Math.abs(coilHeight(s, t) - h);
    if (d < off) { off = d; best = t; }
  }
  const a = coilHeight(s, 1), b = coilHeight(s, s.turns - 1);
  return Math.min(1, Math.max(0, (coilHeight(s, best) - a) / (b - a)));
}
