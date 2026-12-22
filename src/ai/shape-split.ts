/**
 * Telling apart pieces of one colour by their shape, the way a person sees a
 * grip under a body, a magazine in a grip or a handguard in front of a receiver
 * even when it is all one colour: from the inside corners of the outline, where
 * one piece meets another, and from the seams and creases in the shading where
 * one surface meets another. Pure: pixels in, masks out.
 */
import type { Vec2 } from '../core/types';
import { maskBox, regions, simplifyRing, traceOutline } from './vision';

export interface Cut { a: Vec2; b: Vec2; length: number; seam: number }

interface Corner { p: Vec2; turn: number; at: number }

/**
 * The inside corners of a region's outline (pixel corners, y down, the region on
 * the right going round): where the outline turns back on itself by at least
 * `minTurn` degrees, a run of small turns close together counted as one.
 */
function insideCorners(poly: Vec2[], arc: (p: Vec2) => number, minTurn: number, merge: number): Corner[] {
  const n = poly.length;
  const raw: Corner[] = [];
  for (let i = 0; i < n; i++) {
    const p = poly[(i + n - 1) % n], q = poly[i], s = poly[(i + 1) % n];
    const d1 = [q[0] - p[0], q[1] - p[1]], d2 = [s[0] - q[0], s[1] - q[1]];
    const cross = d1[0] * d2[1] - d1[1] * d2[0], dot = d1[0] * d2[0] + d1[1] * d2[1];
    const turn = (Math.atan2(cross, dot) * 180) / Math.PI;
    // turning right goes round the region; turning left is an inside corner
    if (turn < 0) raw.push({ p: q, turn: -turn, at: arc(q) });
  }
  // a rounded inside corner is several small turns: summed, kept at the sharpest
  const out: Corner[] = [];
  for (const c of raw) {
    const last = out[out.length - 1];
    if (last && Math.hypot(c.p[0] - last.p[0], c.p[1] - last.p[1]) <= merge) {
      if (c.turn > last.turn) { last.p = c.p; last.at = c.at; }
      last.turn += c.turn;
    } else out.push({ ...c });
  }
  if (out.length > 1) {
    const f = out[0], l = out[out.length - 1];
    if (Math.hypot(f.p[0] - l.p[0], f.p[1] - l.p[1]) <= merge) { f.turn += l.turn; out.pop(); }
  }
  return out.filter((c) => c.turn >= minTurn);
}

/**
 * Finds the best place to cut a region in two, or null. A cut runs from an
 * inside corner straight across the region to the outline (best to another
 * inside corner), inside it all the way; it must leave a piece on each side
 * that is no bump (at least `minPiece` pixels and bigger than the cut squared),
 * and be where the region narrows: on one side or the other the region is
 * wider, along the cut, than the cut is long. Shorter cuts win, and cuts along
 * a seam or crease (a line where the shading changes sharply) win more often.
 */
export function bestCut(m: Uint8Array, w: number, h: number, Lmap: Float32Array, minPiece: number): { cut: Cut; pieces: [Uint8Array, Uint8Array] } | null {
  const ring = traceOutline({ data: m, width: w, height: h });
  if (ring.length < 8) return null;
  let area = 0;
  for (let i = 0; i < m.length; i++) area += m[i];
  if (area < 2 * minPiece) return null;
  const box = maskBox({ data: m, width: w, height: h });
  const size = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  // the outline as points about 2 px apart, each with its distance round the outline
  const dense: Vec2[] = [], along: number[] = [];
  let run = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const k = Math.max(1, Math.round(L / 2));
    for (let j = 0; j < k; j++) { dense.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]); along.push(run + (L * j) / k); }
    run += L;
  }
  const perimeter = run;
  const arcOf = (p: Vec2) => {
    let best = 0, bd = Infinity;
    for (let k = 0; k < dense.length; k += 1) { const d = (dense[k][0] - p[0]) ** 2 + (dense[k][1] - p[1]) ** 2; if (d < bd) { bd = d; best = k; } }
    return along[best];
  };
  const poly = simplifyRing(ring, Math.max(1.2, 0.012 * size));
  const corners = insideCorners(poly, arcOf, 28, Math.max(3, 0.02 * size));
  if (!corners.length) return null;
  const inM = (x: number, y: number) => { const xi = Math.floor(x), yi = Math.floor(y); return xi >= 0 && yi >= 0 && xi < w && yi < h && m[yi * w + xi] === 1; };
  /** Share of a segment's inside (its ends left out) that is in the region. */
  const insideShare = (a: Vec2, b: Vec2) => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let tot = 0, ok = 0;
    for (let d = 1.5; d <= L - 1.5; d += 1) {
      const t = d / L;
      tot++;
      if (inM(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) ok++;
    }
    return tot ? ok / tot : 0;
  };
  const Lat = (x: number, y: number) => { const xi = Math.max(1, Math.min(w - 2, Math.round(x))), yi = Math.max(1, Math.min(h - 2, Math.round(y))); return m[yi * w + xi] ? Lmap[yi * w + xi] : NaN; };
  /** How sharply the shading changes across a segment, on average along it (CIE L* per pixel): a seam or crease along it. */
  const seamOf = (a: Vec2, b: Vec2) => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
    let sum = 0, cnt = 0;
    for (let d = 3; d <= L - 3; d += 1.5) {
      const x = a[0] + ((b[0] - a[0]) * d) / L, y = a[1] + ((b[1] - a[1]) * d) / L;
      let best = 0;
      for (let o = -2; o <= 2; o++) {
        const p = Lat(x + nx * (o + 1), y + ny * (o + 1)), q = Lat(x + nx * (o - 1), y + ny * (o - 1));
        if (Number.isFinite(p) && Number.isFinite(q)) best = Math.max(best, Math.abs(p - q) / 2);
      }
      sum += best; cnt++;
    }
    return cnt ? sum / cnt : 0;
  };
  // candidate cuts from each inside corner
  const cands: Array<Cut & { score: number; both: boolean }> = [];
  const maxL = Math.min(0.75 * size, 3 * Math.sqrt(area));
  for (const c of corners) {
    const targets: Array<{ p: Vec2; at: number; corner: boolean }> = [
      ...corners.filter((o) => o !== c).map((o) => ({ p: o.p, at: o.at, corner: true })),
      ...dense.map((p, k) => ({ p, at: along[k], corner: false })),
    ];
    for (const t of targets) {
      const L = Math.hypot(t.p[0] - c.p[0], t.p[1] - c.p[1]);
      if (L < 4 || L > maxL) continue;
      // not a corner snipped off: the two ends far apart round the outline both ways
      const da = Math.abs(t.at - c.at), round = Math.min(da, perimeter - da);
      if (round < 2.2 * L) continue;
      if (insideShare(c.p, t.p) < 0.96) continue;
      cands.push({ a: c.p, b: t.p, length: L, seam: 0, score: L * (t.corner ? 0.6 : 1), both: t.corner });
    }
  }
  if (!cands.length) return null;
  cands.sort((u, v) => u.score - v.score);
  // the shading along the likeliest, then the best of them by length and seam
  const short = cands.slice(0, 400);
  for (const c of short) { c.seam = seamOf(c.a, c.b); c.score /= 1 + Math.min(1.5, c.seam / 12); }
  short.sort((u, v) => u.score - v.score);
  // the same cut found from both of its corners counts once
  const tried: Cut[] = [];
  for (const c of short.slice(0, 80)) {
    if (tried.some((t) => Math.hypot(t.a[0] - c.b[0], t.a[1] - c.b[1]) + Math.hypot(t.b[0] - c.a[0], t.b[1] - c.a[1]) < 6)) continue;
    tried.push(c);
    const pieces = split(m, w, h, c.a, c.b);
    if (!pieces) continue;
    const [p1, p2, s1, s2] = pieces;
    if (Math.min(s1, s2) < Math.max(minPiece, 0.6 * c.length * c.length)) continue;
    // where the region narrows: wider along the cut, a little way into one side, than the cut is long
    const wide = Math.max(widthBeyond(p1, w, h, c), widthBeyond(p2, w, h, c));
    if (wide < 1.3 * c.length) continue;
    return { cut: { a: c.a, b: c.b, length: c.length, seam: c.seam }, pieces: [p1, p2] };
  }
  return null;
}

/** The region cut along a segment: its two largest pieces (the line and any crumbs going to the piece beside them), or null. */
function split(m: Uint8Array, w: number, h: number, a: Vec2, b: Vec2): [Uint8Array, Uint8Array, number, number] | null {
  const cutM = m.slice();
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
  const line: number[] = [];
  for (let d = -2; d <= L + 2; d += 0.25) {
    const x = Math.floor(a[0] + ux * d), y = Math.floor(a[1] + uy * d);
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const i = y * w + x;
    if (cutM[i]) { cutM[i] = 0; line.push(i); }
  }
  const comp = regions(cutM, w, h, 1);
  if (comp.sizes.length < 2) return null;
  const order = comp.sizes.map((s, k) => [s, k]).sort((u, v) => v[0] - u[0]);
  const k1 = order[0][1], k2 = order[1][1];
  const p1 = new Uint8Array(m.length), p2 = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) { if (comp.label[i] === k1) p1[i] = 1; else if (comp.label[i] === k2) p2[i] = 1; }
  // the line and the crumbs: to whichever piece is next to them, ring by ring
  let left: number[] = [];
  for (let i = 0; i < m.length; i++) if (m[i] && !p1[i] && !p2[i]) left.push(i);
  for (let guard = 0; left.length && guard < 50; guard++) {
    const still: number[] = [];
    const set: Array<[number, Uint8Array]> = [];
    for (const i of left) {
      const x = i % w;
      let to: Uint8Array | null = null;
      for (const j of [i - w, i + w, x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1]) {
        if (j < 0 || j >= m.length) continue;
        if (p1[j]) { to = p1; break; }
        if (p2[j]) { to = p2; break; }
      }
      if (to) set.push([i, to]); else still.push(i);
    }
    for (const [i, to] of set) to[i] = 1;
    if (!set.length) break;
    left = still;
  }
  void line;
  let s1 = 0, s2 = 0;
  for (let i = 0; i < m.length; i++) { s1 += p1[i]; s2 += p2[i]; }
  return [p1, p2, s1, s2];
}

/**
 * How wide a piece is along a cut a little way into it: the run of the piece
 * along the cut's direction through points 0.4, 0.7 and 1 cut-lengths beyond
 * the cut's middle, the middle one of the three.
 */
function widthBeyond(p: Uint8Array, w: number, h: number, c: Cut): number {
  const L = c.length;
  const ux = (c.b[0] - c.a[0]) / L, uy = (c.b[1] - c.a[1]) / L;
  const mx = (c.a[0] + c.b[0]) / 2, my = (c.a[1] + c.b[1]) / 2;
  const at = (x: number, y: number) => { const xi = Math.floor(x), yi = Math.floor(y); return xi >= 0 && yi >= 0 && xi < w && yi < h && p[yi * w + xi] === 1; };
  // which side the piece is on
  let side = 0;
  for (const s of [1, -1]) if (at(mx - uy * s * 3, my + ux * s * 3)) { side = s; break; }
  if (!side) return 0;
  const widths = [0.4, 0.7, 1].map((f) => {
    const cx = mx - uy * side * f * L, cy = my + ux * side * f * L;
    if (!at(cx, cy)) return 0;
    let run = 1;
    for (const dir of [1, -1]) {
      let gap = 0;
      for (let d = 1; d < 4 * L + 50; d++) {
        if (at(cx + ux * dir * d, cy + uy * dir * d)) { run += 1 + gap; gap = 0; } else if (++gap > 2) break;
      }
    }
    return run;
  });
  return widths.sort((a, b) => a - b)[1];
}

/**
 * A region cut into the pieces its shape is made of, cut by cut (each piece cut
 * again), at most `most` pieces; `whole` says a piece is to stay as it is (a
 * round part, whose steps are its profile). Returns the pieces' masks and the cuts made.
 */
export function cutByShape(m: Uint8Array, w: number, h: number, Lmap: Float32Array, minPiece: number, most = 6, whole?: (m: Uint8Array) => boolean): { pieces: Uint8Array[]; cuts: Cut[] } {
  const done: Uint8Array[] = [], cuts: Cut[] = [];
  const todo: Uint8Array[] = [m];
  while (todo.length) {
    const r = todo.pop()!;
    if (done.length + todo.length + 2 > most || whole?.(r)) { done.push(r); continue; }
    const got = bestCut(r, w, h, Lmap, minPiece);
    if (!got) { done.push(r); continue; }
    cuts.push(got.cut);
    todo.push(got.pieces[0], got.pieces[1]);
  }
  return { pieces: done, cuts };
}
