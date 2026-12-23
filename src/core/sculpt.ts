/**
 * Sculpted bodies: simple forms (balls, boxes, tapering limbs, puffed
 * outlines, bodies shaped by their front, side and top views) melted together
 * where they meet, for things with no flat faces or straight axes: animals,
 * characters, grips, shoes, cushions, shells. Each form is a distance
 * (negative inside), the distances are blended, and the surface is where the
 * blend is zero.
 */
import { Euler, Matrix4 } from 'three';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { SculptItem, Vec2, Vec3 } from './types';

const RAD = Math.PI / 180;
type Field = (x: number, y: number, z: number) => number;
interface Form { f: Field; lo: Vec3; hi: Vec3; op: 'add' | 'cut' | 'keep'; k: number }

/** The smaller of two distances, melted together over about `k` mm. */
function smin(a: number, b: number, k: number): number {
  if (!(k > 0)) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * h * k) / 6;
}
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);

/** Signed distance from a point to outlines (negative inside; an outline inside another is an opening). */
export function ringsDistance(rings: Vec2[][], x: number, y: number): number {
  let d2 = Infinity, inside = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const ax = r[j][0], ay = r[j][1], bx = r[i][0], by = r[i][1];
      const ex = bx - ax, ey = by - ay, wx = x - ax, wy = y - ay;
      const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey || 1)));
      const dx = wx - t * ex, dy = wy - t * ey;
      d2 = Math.min(d2, dx * dx + dy * dy);
      if ((ay > y) !== (by > y) && x < ax + ((y - ay) / (by - ay)) * ex) inside = !inside;
    }
  }
  return (inside ? -1 : 1) * Math.sqrt(d2);
}

/** Outlines as a grid of distances and a soap-film height: 0 at the edge, highest in the middle of the widest place. */
interface Puff { x0: number; y0: number; h: number; nx: number; ny: number; d: Float32Array; g: Float32Array; most: number }

/**
 * A soap film blown up over the outlines (Poisson's equation, with the edge
 * where it truly is between grid points). Its height's square root is a round
 * body: a disc gives a ball, a strip a rod, and wide places stand out more
 * than narrow ones.
 */
function puffed(rings: Vec2[][], cells = 150): Puff {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const h = Math.max(x1 - x0, y1 - y0, 1e-3) / cells, pad = 4;
  x0 -= pad * h; y0 -= pad * h;
  const nx = Math.ceil((x1 - x0) / h) + pad + 1, ny = Math.ceil((y1 - y0) / h) + pad + 1;
  const d = new Float32Array(nx * ny), g = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) d[j * nx + i] = ringsDistance(rings, x0 + i * h, y0 + j * h);
  const inside: number[] = [];
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) if (d[j * nx + i] < 0) inside.push(j * nx + i);
  // red and black in turn, over-relaxed
  const red = inside.filter((c) => ((c % nx) + Math.floor(c / nx)) % 2 === 0), black = inside.filter((c) => ((c % nx) + Math.floor(c / nx)) % 2 === 1);
  const w = 2 / (1 + Math.sin(Math.PI / Math.max(nx, ny)));
  const src = 4 * h * h;
  for (let it = 0; it < 260; it++) for (const set of [red, black]) for (const c of set) {
    let sum = 0, diag = 4;
    for (const o of [c - 1, c + 1, c - nx, c + nx]) {
      if (d[o] < 0) sum += g[o];
      // the edge lies part way to that point: the film is 0 there
      else diag += Math.min(9, d[o] / Math.max(1e-9, -d[c]));
    }
    g[c] += w * ((sum + src) / diag - g[c]);
  }
  let most = 1e-9;
  for (const c of inside) most = Math.max(most, g[c]);
  // carried on below zero outside, so the surface passes the edge smoothly
  let slope = 0, count = 0;
  for (const c of inside) if (d[c] > -1.5 * h) { slope += g[c] / Math.max(0.3 * h, -d[c]); count++; }
  slope = count ? slope / count : 1;
  for (let c = 0; c < g.length; c++) if (d[c] >= 0) {
    let near = 0, n = 0;
    for (const o of [c - 1, c + 1, c - nx, c + nx]) if (o >= 0 && o < d.length && d[o] < 0) { near += (g[o] * d[c]) / Math.max(0.12 * h, -d[o]); n++; }
    g[c] = -(n ? near / n : slope * d[c]);
  }
  return { x0, y0, h, nx, ny, d, g, most };
}

/** A grid's value between its points. */
function lookup(p: Puff, a: Float32Array, x: number, y: number): number {
  const fx = Math.max(0, Math.min(p.nx - 1.001, (x - p.x0) / p.h)), fy = Math.max(0, Math.min(p.ny - 1.001, (y - p.y0) / p.h));
  const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j, c = j * p.nx + i;
  return (a[c] * (1 - tx) + a[c + 1] * tx) * (1 - ty) + (a[c + p.nx] * (1 - tx) + a[c + p.nx + 1] * tx) * ty;
}

/**
 * An outline taken from a picture as a flowing curve: evenly spaced points, the
 * small steps along it evened out, its real corners left where they are.
 */
function flowing(ring: Vec2[]): Vec2[] {
  const n0 = ring.length;
  const at = [0];
  for (let i = 0; i < n0; i++) { const a = ring[i], b = ring[(i + 1) % n0]; at.push(at[i] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const total = at[n0];
  if (n0 < 8 || !(total > 0)) return ring;
  const n = 480, step = total / n;
  let pts: Vec2[] = [];
  for (let k = 0, i = 0; k < n; k++) {
    const t = k * step;
    while (at[i + 1] < t) i++;
    const f = (t - at[i]) / Math.max(1e-9, at[i + 1] - at[i]), a = ring[i], b = ring[(i + 1) % n0];
    pts.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]);
  }
  const P = (k: number) => pts[((k % n) + n) % n];
  // how sharply it turns within a short stretch: a corner keeps its place
  const R = 5;
  const hold = pts.map((q, k) => {
    const a = P(k - R), b = P(k + R), u = [q[0] - a[0], q[1] - a[1]], v = [b[0] - q[0], b[1] - q[1]];
    const turn = Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
    return Math.max(0, Math.min(1, (turn - 0.6) / 0.5));
  });
  const loose = hold.map((_, k) => { let m = 0; for (let d = -3; d <= 3; d++) m = Math.max(m, hold[(((k + d) % n) + n) % n]); return 1 - m; });
  // evened out both ways in turn, which takes the steps out without shrinking it
  for (let pass = 0; pass < 24; pass++) {
    const f = pass % 2 ? -0.53 : 0.5;
    const next = pts.map((q, k) => { const a = P(k - 1), b = P(k + 1), w = f * loose[k]; return [q[0] + w * ((a[0] + b[0]) / 2 - q[0]), q[1] + w * ((a[1] + b[1]) / 2 - q[1])] as Vec2; });
    pts = next;
  }
  return pts;
}

/** Where an outline has a gap or an opening across it at each step along an axis: 0 none, 1 there. Eased in and out. */
function gapTable(rings: Vec2[][], along: 0 | 1, least: number, most: number, n = 240) {
  const across = 1 - along, b = boxOf(rings);
  const lo = along ? b.y0 : b.x0, hi = along ? b.y1 : b.x1, wide = along ? b.x1 - b.x0 : b.y1 - b.y0;
  const a = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const t = lo + ((k + 0.5) / n) * (hi - lo), cuts: number[] = [];
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const p = r[j], q = r[i];
      if ((p[along] > t) !== (q[along] > t)) cuts.push(p[across] + ((t - p[along]) / (q[along] - p[along])) * (q[across] - p[across]));
    }
    cuts.sort((x, y) => x - y);
    let gap = 0;
    for (let i = 1; i + 1 < cuts.length; i += 2) gap = Math.max(gap, cuts[i + 1] - cuts[i]);
    if (gap > least * wide && gap <= most * wide) a[k] = 1;
  }
  if (!a.some((v) => v)) return null;
  const c = Float32Array.from(a), reach = Math.round(0.04 * n);
  for (let k = 0; k < n; k++) if (c[k]) for (let d = -reach; d <= reach; d++) { const i = k + d; if (i >= 0 && i < n) a[i] = Math.max(a[i], 1 - Math.abs(d) / (reach + 1)); }
  return (t: number) => { const f = Math.max(0, Math.min(n - 1.001, ((t - lo) / Math.max(1e-9, hi - lo)) * n - 0.5)), i = Math.floor(f); return a[i] + (f - i) * (a[i + 1] - a[i]); };
}

/**
 * A smooth body with the given outlines from the front, the side and (if known)
 * above. At each height its section is as wide as the front shows and as deep as
 * the side shows; its shape is the outline from above where the body is about that
 * big, and rounder where it is much smaller (a head above a body). So all the
 * outlines come out as drawn, with no ridges where they meet.
 */
function bodyFromViews(frontRings: Vec2[][], sideRings: Vec2[][], topRings: Vec2[][] | null, squareness: number): { f: Field; lo: Vec3; hi: Vec3 } {
  const front = frontRings.map(flowing), side = sideRings.map(flowing), top = topRings?.map(flowing) ?? null;
  const b = boxOf(front), sb = boxOf(side);
  const wide = spanTable(front, 1, 320, 2), deep = spanTable(side, 1, 320, 2);
  // the heights both show; one taken from another picture may differ a little, so the side is stretched to the front's
  const toSide = (z: number) => sb.y0 + ((z - b.y0) / Math.max(1e-9, b.y1 - b.y0)) * (sb.y1 - sb.y0);
  const W = b.x1 - b.x0, D = sb.x1 - sb.x0;
  const p = 2 / Math.max(0.12, 1 - 0.88 * Math.max(0, Math.min(1, squareness)));
  // the outline from above, stretched to a square from −1 to 1: distances to it
  let above: Puff | null = null;
  if (top) {
    const t = boxOf(top), n = 160, h = 2.6 / n;
    const rings = top.map((r) => r.map(([x, y]) => [(2 * (x - t.x0)) / Math.max(1e-9, t.x1 - t.x0) - 1, (2 * (y - t.y0)) / Math.max(1e-9, t.y1 - t.y0) - 1] as Vec2));
    const d = new Float32Array((n + 1) * (n + 1));
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) d[j * (n + 1) + i] = ringsDistance(rings, -1.3 + i * h, -1.3 + j * h);
    above = { x0: -1.3, y0: -1.3, h, nx: n + 1, ny: n + 1, d, g: d, most: 1 };
  }
  // legs and openings in the front or side outline
  const wideGap = 0.1;
  const gapF = gapTable(front, 1, wideGap, 1), gapS = gapTable(side, 1, wideGap, 1);
  // a slit or small opening is only cut through
  const slitF = gapTable(front, 1, 0.012, wideGap), slitS = gapTable(side, 1, 0.012, wideGap);
  const flatF = slitF ? puffed(front) : null, flatS = slitS ? puffed(side) : null;
  const pieces = (rings: Vec2[][]) => {
    // a round section for each piece at a height, as wide as the film blows up there, the fullest one as deep as can be
    const film = puffed(rings), most = new Float32Array(film.ny).fill(1e-9);
    for (let j = 0; j < film.ny; j++) for (let i = 0; i < film.nx; i++) most[j] = Math.max(most[j], film.g[j * film.nx + i]);
    for (let k = 0; k < 4; k++) { const c = Float32Array.from(most); for (let j = 1; j + 1 < film.ny; j++) if (c[j - 1] > 1e-8 && c[j + 1] > 1e-8) most[j] = (c[j - 1] + 2 * c[j] + c[j + 1]) / 4; }
    return (a: number, z: number) => { const q = Math.max(0, Math.min(film.ny - 1.001, (z - film.y0) / film.h)), j = Math.floor(q); return lookup(film, film.g, a, z) / (most[j] + (q - j) * (most[j + 1] - most[j])); };
  };
  const fullF = gapF ? pieces(front) : null, fullS = gapS ? pieces(side) : null;
  const least = Math.min(W, D) / 2;
  const e = 0.004 * Math.max(W, D, b.y1 - b.y0), reach = Math.max(W, D) / 2;
  const F = (x: number, y: number, z: number): number => {
    const zs = toSide(z);
    const x0 = wide.near(z), x1 = wide.far(z), y0 = deep.near(zs), y1 = deep.far(zs);
    const w = Math.max(1e-3 * W, x1 - x0) / 2, d = Math.max(1e-3 * D, y1 - y0) / 2;
    const u = (x - (x0 + x1) / 2) / w, v = (y - (y0 + y1) / 2) / d;
    const U = Math.abs(u), V = Math.abs(v), m = Math.max(U, V);
    let f = m > 0 ? m * ((U / m) ** p + (V / m) ** p) ** (1 / p) - 1 : -1;
    if (above) {
      const full = Math.max(0, Math.min(1, (Math.min(w / (W / 2), d / (D / 2)) - 0.35) / 0.4)), t = full * full * (3 - 2 * full);
      if (t > 0) {
        const over = Math.max(0, m - 1.28);
        f += t * (lookup(above, above.d, Math.max(-1.28, Math.min(1.28, u)), Math.max(-1.28, Math.min(1.28, v))) + over - f);
      }
    }
    const gf = gapF ? gapF(z) : 0, gs = gapS ? gapS(zs) : 0;
    if (gf > 0) f += gf * (0.5 * (Math.min(V, 3) ** 2 - fullF!(x, z)) - f);
    if (gs > 0) { const own = 0.5 * (Math.min(U, 3) ** 2 - fullS!(y, zs)); f += gs * ((gf > 0 ? Math.max(f, own) : own) - f); }
    if (slitF) { const k = slitF(z); if (k > 0) f = Math.max(f, lookup(flatF!, flatF!.d, x, z) / w - 2 * (1 - k)); }
    if (slitS) { const k = slitS(zs); if (k > 0) f = Math.max(f, lookup(flatS!, flatS!.d, y, zs) / d - 2 * (1 - k)); }
    return f;
  };
  return {
    lo: [b.x0, sb.x0, b.y0], hi: [b.x1, sb.x1, b.y1],
    f: (x, y, z) => {
      const cap = Math.max(z - b.y1, b.y0 - z);
      if (cap > 4 * e) return cap;
      const f = F(x, y, z);
      // far from the surface only the side of it counts
      if (f > 0.15) return Math.max(cap, 0.5 * f * least);
      if (f < -0.15) return Math.max(-reach, cap, 0.5 * f * least);
      const gx = (F(x + e, y, z) - f) / e, gy = (F(x, y + e, z) - f) / e, gz = (F(x, y, z + e) - f) / e;
      return Math.max(-reach, cap, f / Math.max(Math.hypot(gx, gy, gz), 0.7 / reach));
    },
  };
}

/** For each step along an axis, the nearest and farthest of the outlines across it, with the gaps filled and the ends carried on. */
function spanTable(rings: Vec2[][], along: 0 | 1, n = 240, ease = 0) {
  const across = 1 - along;
  let lo = Infinity, hi = -Infinity;
  for (const r of rings) for (const p of r) { lo = Math.min(lo, p[along]); hi = Math.max(hi, p[along]); }
  const a = new Float32Array(n).fill(NaN), b = new Float32Array(n).fill(NaN);
  for (let k = 0; k < n; k++) {
    const t = lo + ((k + 0.5) / n) * (hi - lo);
    let m = Infinity, M = -Infinity;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const p = r[j], q = r[i];
      if ((p[along] > t) === (q[along] > t)) continue;
      const v = p[across] + ((t - p[along]) / (q[along] - p[along])) * (q[across] - p[across]);
      m = Math.min(m, v); M = Math.max(M, v);
    }
    if (M > m) { a[k] = m; b[k] = M; }
  }
  for (const arr of [a, b]) {
    for (let k = 1; k < n; k++) if (Number.isNaN(arr[k])) arr[k] = arr[k - 1];
    for (let k = n - 2; k >= 0; k--) if (Number.isNaN(arr[k])) arr[k] = arr[k + 1];
  }
  // the picture's pixel steps taken out, but not real corners
  for (const arr of [a, b]) for (let pass = 0; pass < ease; pass++) {
    const c = Float32Array.from(arr), most = 0.012 * (hi - lo);
    for (let k = 1; k + 1 < n; k++) { const v = (c[k - 1] + 2 * c[k] + c[k + 1]) / 4; if (Math.abs(v - c[k]) < most) arr[k] = v; }
  }
  const at = (arr: Float32Array, t: number) => {
    const f = Math.max(0, Math.min(n - 1.001, ((t - lo) / Math.max(1e-9, hi - lo)) * n - 0.5)), i = Math.floor(f);
    return arr[i] + (f - i) * (arr[i + 1] - arr[i]);
  };
  return { lo, hi, near: (t: number) => at(a, t), far: (t: number) => at(b, t) };
}

const boxOf = (rings: Vec2[][]) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};

/** A smooth route through limb points, each with its thickness. */
function limbLine(points: number[][]): number[][] {
  if (points.length < 3) return points.map((p) => p.slice(0, 4));
  const out: number[][] = [];
  const P = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))];
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b, c, d] = [P(i - 1), P(i), P(i + 1), P(i + 2)];
    const n = 7;
    for (let s = 0; s < n; s++) {
      const t = s / n;
      out.push([0, 1, 2, 3].map((k) => {
        const v = 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3);
        // a thickness stays between its neighbours'
        return k === 3 ? Math.max(Math.min(b[3], c[3]) * 0.9, Math.min(Math.max(b[3], c[3]) * 1.08, v)) : v;
      }));
    }
  }
  out.push(points[points.length - 1].slice(0, 4));
  return out;
}

/** The distance to a limb: a rod between each pair of points, its radius running from one to the next, round at the ends. */
function limbField(line: number[][]): Field {
  const segs = line.slice(1).map((b, i) => {
    const a = line[i];
    const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l2 = e[0] ** 2 + e[1] ** 2 + e[2] ** 2;
    const rr = a[3] / 2 - b[3] / 2, a2 = l2 - rr * rr;
    return { a, e, r1: a[3] / 2, r2: b[3] / 2, l2, rr, a2, il2: 1 / Math.max(1e-12, l2) };
  });
  return (x, y, z) => {
    let best = Infinity;
    for (const s of segs) {
      const px = x - s.a[0], py = y - s.a[1], pz = z - s.a[2];
      let d: number;
      if (s.a2 <= 1e-9) {
        // one end swallows the other
        const big = s.r1 >= s.r2;
        d = Math.hypot(px - (big ? 0 : s.e[0]), py - (big ? 0 : s.e[1]), pz - (big ? 0 : s.e[2])) - Math.max(s.r1, s.r2);
      } else {
        const yy = px * s.e[0] + py * s.e[1] + pz * s.e[2], zz = yy - s.l2;
        const qx = px * s.l2 - s.e[0] * yy, qy = py * s.l2 - s.e[1] * yy, qz = pz * s.l2 - s.e[2] * yy;
        const x2 = qx * qx + qy * qy + qz * qz, y2 = yy * yy * s.l2, z2 = zz * zz * s.l2, k = Math.sign(s.rr) * s.rr * s.rr * x2;
        if (Math.sign(zz) * s.a2 * z2 > k) d = Math.sqrt(x2 + z2) * s.il2 - s.r2;
        else if (Math.sign(yy) * s.a2 * y2 < k) d = Math.sqrt(x2 + y2) * s.il2 - s.r1;
        else d = (Math.sqrt(x2 * s.a2 * s.il2) + yy * s.rr) * s.il2 - s.r1;
      }
      if (d < best) best = d;
    }
    return best;
  };
}

/** An item's distance in its own frame, and its box there. */
function formOf(it: SculptItem): { f: Field; lo: Vec3; hi: Vec3 } {
  const s = it.size ?? [10, 10, 10];
  const half: Vec3 = [s[0] / 2, s[1] / 2, s[2] / 2];
  const all = { lo: half.map((v) => -v) as Vec3, hi: half };
  switch (it.kind) {
    case 'ball': {
      const [a, b, c] = half;
      const small = Math.min(a, b, c);
      return {
        ...all,
        f: (x, y, z) => {
          const k0 = Math.hypot(x / a, y / b, z / c), k1 = Math.hypot(x / (a * a), y / (b * b), z / (c * c));
          return k1 < 1e-9 ? -small : (k0 * (k0 - 1)) / k1;
        },
      };
    }
    case 'box':
    case 'cylinder': {
      const top = it.taper ?? 1, big = Math.max(1, top);
      const r = Math.min(it.round ?? 0, 0.98 * Math.min(...half) * Math.min(1, top));
      const [a, b, c] = half;
      const oval = it.kind === 'cylinder';
      // a taper leans the sides over: their distance is a little shorter than straight across
      const lean = Math.cos(Math.atan((Math.abs(1 - top) * Math.max(a, b)) / (2 * c)));
      return {
        lo: [-a * big, -b * big, -c], hi: [a * big, b * big, c],
        f: (x, y, z) => {
          const t = Math.max(0, Math.min(1, z / (2 * c) + 0.5)), m = 1 + (top - 1) * t;
          const A = a * m, B = b * m, qz = Math.abs(z) - c + r;
          let q: number;
          if (oval) {
            const k0 = Math.hypot(x / A, y / B), k1 = Math.hypot(x / (A * A), y / (B * B));
            q = (k1 < 1e-9 ? -Math.min(A, B) : (k0 * (k0 - 1)) / k1) * lean + r;
          } else {
            const qx = Math.abs(x) - A + r, qy = Math.abs(y) - B + r;
            q = (Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0))) * lean;
          }
          return Math.min(Math.max(q, qz), 0) + Math.hypot(Math.max(q, 0), Math.max(qz, 0)) - r;
        },
      };
    }
    case 'torus': {
      const [a, b] = half, r = half[2];
      return {
        lo: [-a, -b, -r], hi: [a, b, r],
        f: (x, y, z) => {
          const A = a - r, B = b - r;
          const k0 = Math.hypot(x / A, y / B), k1 = Math.hypot(x / (A * A), y / (B * B));
          return Math.hypot(k1 < 1e-9 ? Math.min(A, B) : (k0 * (k0 - 1)) / k1, z) - r;
        },
      };
    }
    case 'limb': {
      const line = limbLine(it.path ?? [[0, 0, 0, 10], [0, 0, 30, 10]]);
      const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const p of line) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k] - p[3] / 2); hi[k] = Math.max(hi[k], p[k] + p[3] / 2); }
      return { lo, hi, f: limbField(line) };
    }
    case 'outline': {
      const rings = it.rings!, D = (it.depth ?? 10) / 2;
      const b = boxOf(rings), puff = it.puff ?? 0;
      const film = puffed(rings);
      const lo: Vec3 = [b.x0, -D, b.y0], hi: Vec3 = [b.x1, D, b.y1];
      if (!(puff > 0)) {
        const r = Math.min(it.round ?? 0, 0.98 * D);
        return {
          lo, hi,
          f: (x, y, z) => {
            const q = lookup(film, film.d, x, z) + r, qy = Math.abs(y) - D + r;
            return Math.min(Math.max(q, qy), 0) + Math.hypot(Math.max(q, 0), Math.max(qy, 0)) - r;
          },
        };
      }
      return { lo, hi, f: filmField(film, 2 / Math.max(0.12, Math.min(1, puff)), (x, z) => lookup(film, film.g, x, z) / film.most, () => 0, () => D, D) };
    }
    case 'views': {
      if (it.front && it.side) return bodyFromViews(it.front, it.side, it.top ?? null, it.squareness ?? (it.top ? 0.1 : 0.25));
      const front = it.front!, film = puffed(front), b = boxOf(front);
      // rows and columns as wide as the film gets there
      const rowMost = new Float32Array(film.ny).fill(1e-9), colMost = new Float32Array(film.nx).fill(1e-9);
      for (let j = 0; j < film.ny; j++) for (let i = 0; i < film.nx; i++) { const g = film.g[j * film.nx + i]; rowMost[j] = Math.max(rowMost[j], g); colMost[i] = Math.max(colMost[i], g); }
      const soften = (a: Float32Array) => { const c = Float32Array.from(a); for (let i = 1; i + 1 < a.length; i++) if (c[i - 1] > 1e-8 && c[i + 1] > 1e-8 && c[i] > 1e-8) a[i] = (c[i - 1] + 2 * c[i] + c[i + 1]) / 4; };
      for (let k = 0; k < 3; k++) { soften(rowMost); soften(colMost); }
      const at = (a: Float32Array, v: number, o: number) => { const f = Math.max(0, Math.min(a.length - 1.001, (v - o) / film.h)), i = Math.floor(f); return a[i] + (f - i) * (a[i + 1] - a[i]); };
      const side = it.side ? spanTable(it.side, 1) : null, top = it.top ? spanTable(it.top, 0) : null;
      const D = (it.depth ?? (side || top ? 0 : 0.6 * Math.min(b.x1 - b.x0, b.y1 - b.y0))) / 2;
      // where the body runs front to back: from the side at each height, and from above at each place along
      const spanAt = (x: number, z: number): [number, number] => {
        const s: [number, number] | null = side ? [side.near(z), side.far(z)] : null, t: [number, number] | null = top ? [top.near(x), top.far(x)] : null;
        if (s && t) { const lo = Math.max(s[0], t[0]), hi = Math.min(s[1], t[1]); return hi - lo > 0.05 * Math.min(s[1] - s[0], t[1] - t[0]) ? [lo, hi] : t; }
        return s ?? t ?? [-D, D];
      };
      const p = 2 / Math.max(0.12, 1 - 0.88 * Math.max(0, Math.min(1, it.squareness ?? 0.25)));
      let y0 = Infinity, y1 = -Infinity;
      for (const r of it.side ?? []) for (const q of r) { y0 = Math.min(y0, q[0]); y1 = Math.max(y1, q[0]); }
      if (!side) for (const r of it.top ?? []) for (const q of r) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
      if (!Number.isFinite(y0)) { y0 = -D; y1 = D; }
      const reach = (y1 - y0) / 2;
      const G = (x: number, z: number) => {
        const g = lookup(film, film.g, x, z);
        // how full it is here, of the fullest at this height (and, seen from above too, along here)
        if (g <= 0 || !(side || top)) return g / film.most;
        const row = side ? g / at(rowMost, z, film.y0) : 1, col = top ? g / at(colMost, x, film.x0) : 1;
        if (!side || !top) return row * col;
        // what the side allows here and what the view from above does, whichever is less
        const S = (side.far(z) - side.near(z)) / 2, T = (top.far(x) - top.near(x)) / 2, m = Math.max(1e-6, Math.min(S, T) ** 2);
        return smin(row * S * S, col * T * T, 0.1 * m) / m;
      };
      return {
        lo: [b.x0, y0, b.y0], hi: [b.x1, y1, b.y1],
        f: filmField(film, p, G, (x, z) => { const q = spanAt(x, z); return (q[0] + q[1]) / 2; }, (x, z) => { const q = spanAt(x, z); return Math.max(0.02 * reach, (q[1] - q[0]) / 2); }, reach),
      };
    }
  }
}

/**
 * The distance to a body puffed out over outlines in its x–z plane: inside
 * where |y − mid| / half to the power p is under the film's fullness G there.
 */
function filmField(film: Puff, p: number, G: (x: number, z: number) => number, mid: (x: number, z: number) => number, half: (x: number, z: number) => number, reach: number): Field {
  const e = 0.75 * film.h;
  const F = (x: number, y: number, z: number) => {
    const v = Math.abs(y - mid(x, z)) / half(x, z);
    return (v < 3 ? v ** p : 3 ** p * (v / 3)) - G(x, z);
  };
  return (x, y, z) => {
    const f = F(x, y, z);
    const out = lookup(film, film.d, x, z);
    // well outside its outline, or in front of or behind it: that distance is enough
    if (out > 3 * film.h) return Math.hypot(out, Math.max(0, Math.abs(y - mid(x, z)) - half(x, z)));
    const gx = (F(x + e, y, z) - F(x - e, y, z)) / (2 * e), gy = (F(x, y + e, z) - F(x, y - e, z)) / (2 * e), gz = (F(x, y, z + e) - F(x, y, z - e)) / (2 * e);
    const m = Math.max(Math.hypot(gx, gy, gz), 0.7 / reach);
    return Math.max(-reach, f / m);
  };
}

/** Every item placed in the body's frame, with its mirror image. */
function forms(items: SculptItem[], blend: number): Form[] {
  return items.map((it) => {
    const own = formOf(it);
    const at = it.at ?? [0, 0, 0], turn = it.turn ?? [0, 0, 0], st = it.stretch ?? [1, 1, 1];
    const m = new Matrix4().makeRotationFromEuler(new Euler(turn[0] * RAD, turn[1] * RAD, turn[2] * RAD, 'XYZ')).elements;
    const plain = turn.every((v) => !v);
    const least = Math.min(...st);
    const place: Field = (x, y, z) => {
      const X = x - at[0], Y = y - at[1], Z = z - at[2];
      const a = plain ? X : m[0] * X + m[1] * Y + m[2] * Z, b = plain ? Y : m[4] * X + m[5] * Y + m[6] * Z, c = plain ? Z : m[8] * X + m[9] * Y + m[10] * Z;
      return own.f(a / st[0], b / st[1], c / st[2]) * least;
    };
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 8; c++) {
      const q = [0, 1, 2].map((k) => ((c >> k) & 1 ? own.hi[k] : own.lo[k]) * st[k]);
      for (let k = 0; k < 3; k++) { const v = m[k] * q[0] + m[4 + k] * q[1] + m[8 + k] * q[2] + at[k]; lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); }
    }
    const k = it.blend ?? blend;
    let f = place;
    if (it.mirror) {
      const ax = it.mirror === 'x' ? 0 : it.mirror === 'y' ? 1 : 2;
      f = (x, y, z) => smin(place(x, y, z), place(ax === 0 ? -x : x, ax === 1 ? -y : y, ax === 2 ? -z : z), k);
      const l = lo[ax], h = hi[ax];
      lo[ax] = Math.min(l, -h); hi[ax] = Math.max(h, -l);
    }
    return { f, lo, hi, op: it.op ?? 'add', k };
  });
}

/** The size of grid a sculpted body is made on when none is asked for: a ninetieth of its length. */
export function sculptDetail(items: SculptItem[], blend: number): number {
  const b = sculptBox(forms(items, blend));
  return Math.max(...b.hi.map((v, i) => v - b.lo[i])) / 90;
}

function sculptBox(fs: Form[]): { lo: Vec3; hi: Vec3 } {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const f of fs) if (f.op === 'add') for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], f.lo[k] - f.k / 6); hi[k] = Math.max(hi[k], f.hi[k] + f.k / 6); }
  return { lo, hi };
}

/** The blended distance to everything, in order: what is added melts in, what is cut is taken from all before it. */
export function sculptField(items: SculptItem[], blend: number): { f: Field; lo: Vec3; hi: Vec3 } {
  const fs = forms(items, blend);
  if (fs[0]?.op !== 'add') throw new Error('The first item of a sculpt must add material: there is nothing to cut yet.');
  const { lo, hi } = sculptBox(fs);
  const f: Field = (x, y, z) => {
    let d = Infinity;
    for (const q of fs) {
      // farther than its box: no nearer than that
      const bx = Math.max(q.lo[0] - x, x - q.hi[0], 0), by = Math.max(q.lo[1] - y, y - q.hi[1], 0), bz = Math.max(q.lo[2] - z, z - q.hi[2], 0);
      const off = bx + by + bz > 0 ? Math.hypot(bx, by, bz) : 0;
      if (q.op === 'add') { if (off < d + q.k) d = smin(d, off > 2 * q.k + 5 ? Math.max(off, q.f(x, y, z)) : q.f(x, y, z), q.k); }
      else if (q.op === 'cut') { if (off < q.k + 1e-6 || -off > d) d = smax(d, -q.f(x, y, z), q.k); }
      else d = smax(d, q.f(x, y, z), q.k);
    }
    return d;
  };
  return { f, lo, hi };
}

/** The sculpted body as a solid. */
export function sculptSolid(M: ManifoldToplevel, items: SculptItem[], blend: number, detail: number): Manifold {
  const { f, lo, hi } = sculptField(items, blend);
  const size = hi.map((v, i) => v - lo[i]);
  let edge = detail > 0 ? detail : Math.max(...size) / 90;
  // no more grid points than a second or two of work
  const count = (e: number) => size.reduce((n, v) => n * (v / e + 3), 2);
  while (count(edge) > 2_200_000) edge *= 1.08;
  const pad = 1.5 * edge;
  const solid = M.Manifold.levelSet((p) => -f(p[0], p[1], p[2]), { min: lo.map((v) => v - pad) as Vec3, max: hi.map((v) => v + pad) as Vec3 }, edge, 0, 0.06 * edge);
  if (solid.isEmpty()) { solid.delete(); throw new Error('Nothing is left of this sculpt: a cut takes all of it away, or its parts are thinner than the detail.'); }
  const simple = solid.simplify(0.015 * edge);
  solid.delete();
  return simple;
}
