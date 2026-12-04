/**
 * A small FDM slicer. Each layer is a cross-section of the plate's solid
 * (Manifold's slice), from which it makes:
 *
 * - walls: the outline shrunk by half a line width, then by a line width for
 *   each further wall, printed inside out;
 * - top and bottom skins: where the layers above or below do not cover this
 *   one, filled solid;
 * - sparse infill elsewhere, straight lines turning 90° each layer;
 * - supports under anything that leans out more than 45°, grown down to the
 *   bed (or onto the part), kept a line width clear of it and a layer below it;
 * - a skirt or brim round the first layer.
 *
 * It aims at parts that print, with honest time and filament figures, not at
 * matching a full slicer's features (no bridges detection, seams or ironing).
 */
import type { CrossSection, Manifold, SimplePolygon } from 'manifold-3d';
import { kernel } from '../kernel';

export type PathKind = 'outer' | 'inner' | 'solid' | 'infill' | 'support' | 'skirt' | 'brim';

export interface Path {
  kind: PathKind;
  /** x, y pairs. */
  pts: number[];
  closed: boolean;
}

export interface Layer {
  /** Top of the layer, mm, and its thickness. */
  z: number;
  height: number;
  paths: Path[];
}

export interface SliceOptions {
  layer: number;
  firstLayer: number;
  lineWidth: number;
  walls: number;
  topLayers: number;
  bottomLayers: number;
  /** 0 to 1. */
  infill: number;
  supports: boolean;
  adhesion: 'skirt' | 'brim';
}

export function sliceOptions(o: { layer: number; nozzle: number; walls: number; infill: number; supports: boolean; adhesion: 'skirt' | 'brim' }): SliceOptions {
  const firstLayer = Math.min(0.3, Math.max(0.2, o.layer));
  return {
    layer: o.layer, firstLayer, lineWidth: +(o.nozzle * 1.05).toFixed(3), walls: Math.max(1, Math.round(o.walls)),
    topLayers: Math.max(3, Math.ceil(0.8 / o.layer)), bottomLayers: Math.max(3, Math.ceil(0.6 / o.layer)),
    infill: Math.min(1, Math.max(0, o.infill)), supports: o.supports, adhesion: o.adhesion,
  };
}

/** Frees every CrossSection made while `fn` runs, except what it returns. */
class Pool {
  private items: CrossSection[] = [];
  keep<T extends CrossSection>(c: T): T { this.items.push(c); return c; }
  free() { for (const c of this.items) c.delete(); this.items = []; }
}

/** An empty cross-section (ofPolygons refuses an empty list). */
const empty = () => {
  const sq = kernel().CrossSection.square(1);
  const e = sq.subtract(sq);
  sq.delete();
  return e;
};

/** Straight fill lines across a region, `spacing` apart, at `angle` degrees. */
export function hatch(polys: SimplePolygon[], spacing: number, angleDeg: number, minLen: number): number[][] {
  if (!polys.length || spacing <= 0) return [];
  const a = (angleDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  // turn the region so the lines run along x
  const rings = polys.map((p) => p.map(([x, y]) => [c * x + s * y, -s * x + c * y] as [number, number]));
  let y0 = Infinity, y1 = -Infinity;
  for (const r of rings) for (const p of r) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  const out: number[][] = [];
  let flip = false;
  // lines on a fixed grid, so layers line up
  for (let y = Math.ceil(y0 / spacing) * spacing + spacing * 1e-3; y <= y1; y += spacing) {
    const xs: number[] = [];
    for (const r of rings) {
      for (let i = 0; i < r.length; i++) {
        const p = r[i], q = r[(i + 1) % r.length];
        if ((p[1] <= y) !== (q[1] <= y)) xs.push(p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]));
      }
    }
    xs.sort((m, n) => m - n);
    const segs: number[][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] < minLen) continue;
      const back = (x: number) => [c * x - s * y, s * x + c * y];
      segs.push([...back(xs[i]), ...back(xs[i + 1])]);
    }
    if (flip) segs.reverse().forEach((g) => g.splice(0, 4, g[2], g[3], g[0], g[1]));
    out.push(...segs);
    flip = !flip;
  }
  return out;
}

const loops = (cs: CrossSection, kind: PathKind): Path[] =>
  cs.toPolygons().filter((p) => p.length >= 3).map((p) => ({ kind, pts: p.flat(), closed: true }));

/** Removes specks and slivers narrower than `w`. */
function clean(pool: Pool, cs: CrossSection, w: number): CrossSection {
  return pool.keep(pool.keep(cs.offset(-w / 2, 'Miter', 2)).offset(w / 2, 'Miter', 2));
}

/** Slices a plate's solid into printable layers. Yields to the page now and then and reports progress, 0 to 1. */
export async function slice(solid: Manifold, o: SliceOptions, onProgress?: (f: number) => void, signal?: AbortSignal): Promise<Layer[]> {
  const bb = solid.boundingBox();
  const top = bb.max[2];
  const zs: Array<{ z: number; h: number }> = [];
  let z = o.firstLayer;
  zs.push({ z, h: o.firstLayer });
  while (z + 1e-6 < top - o.layer * 0.3) {
    z += o.layer;
    zs.push({ z, h: o.layer });
  }
  const w = o.lineWidth;
  const pool = new Pool();
  const CS = kernel().CrossSection;
  const tick = async (i: number, of: number, share: number, from: number) => {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    if (i % 12 === 0) {
      onProgress?.(from + (share * i) / of);
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  try {
    // the part's outline at each layer, and the area inside its walls
    const area: CrossSection[] = [];
    const inner: CrossSection[] = [];
    for (let i = 0; i < zs.length; i++) {
      await tick(i, zs.length, 0.35, 0);
      const cut = pool.keep(solid.slice(zs[i].z - zs[i].h / 2));
      const a = pool.keep(cut.simplify(0.005));
      area.push(a);
      inner.push(pool.keep(a.offset(-(o.walls * w - 0.15 * w), 'Miter', 2)));
    }
    // supports, from the top down: under what leans out past 45°, a layer below and a little clear of the part
    const support: CrossSection[] = zs.map(() => empty());
    for (const s of support) pool.keep(s);
    if (o.supports) {
      let carry = pool.keep(empty());
      for (let i = zs.length - 3; i >= 0; i--) {
        await tick(zs.length - 3 - i, zs.length, 0.15, 0.35);
        const over = clean(pool, pool.keep(area[i + 2].subtract(pool.keep(area[i + 1].offset(zs[i + 1].h, 'Round')))), 1.2);
        // overhangs smaller than a few square millimetres bridge on their own
        const big = over.decompose().filter((p) => { const keep = p.area() > 6; if (!keep) p.delete(); else pool.keep(p); return keep; });
        const grown = big.length ? pool.keep(CS.union([carry, ...big])) : carry;
        carry = pool.keep(grown.subtract(pool.keep(area[i].offset(Math.max(0.6, w), 'Round'))));
        support[i] = carry;
      }
    }
    const layers: Layer[] = [];
    for (let i = 0; i < zs.length; i++) {
      await tick(i, zs.length, 0.5, 0.5);
      const paths: Path[] = [];
      if (i === 0) {
        const base = pool.keep(CS.union([area[0], support[0]]));
        if (o.adhesion === 'brim') {
          for (let k = Math.round(5 / w) - 1; k >= 0; k--) paths.push(...loops(pool.keep(base.offset(w / 2 + k * w, 'Round')), 'brim'));
        } else {
          for (const k of [1, 0]) paths.push(...loops(pool.keep(base.offset(5 + k * w, 'Round')), 'skirt'));
        }
      }
      // skins: what the layers above or below do not cover
      let above = inner[i], below = inner[i];
      for (let k = 1; k <= o.topLayers; k++) above = pool.keep(above.intersect(inner[i + k] ?? pool.keep(empty())));
      for (let k = 1; k <= o.bottomLayers; k++) below = pool.keep(below.intersect(inner[i - k] ?? pool.keep(empty())));
      const covered = pool.keep(above.intersect(below));
      // grown a little into the sparse part so skins anchor
      const solidRegion = pool.keep(pool.keep(pool.keep(inner[i].subtract(covered)).offset(w, 'Miter', 2)).intersect(inner[i]));
      const sparse = pool.keep(inner[i].subtract(solidRegion));
      for (const island of area[i].decompose()) {
        pool.keep(island);
        // walls: innermost first, the outside last for a clean surface
        for (let k = o.walls - 1; k >= 0; k--) {
          const wall = pool.keep(island.offset(-(w / 2 + k * w), 'Miter', 2));
          paths.push(...loops(wall, k === 0 ? 'outer' : 'inner'));
        }
      }
      const odd = i % 2 === 1;
      for (const seg of hatch(solidRegion.toPolygons(), w, odd ? -45 : 45, w * 0.5)) paths.push({ kind: 'solid', pts: seg, closed: false });
      if (o.infill > 0) {
        for (const seg of hatch(sparse.toPolygons(), w / o.infill, odd ? 135 : 45, w)) paths.push({ kind: 'infill', pts: seg, closed: false });
      }
      if (!support[i].isEmpty()) {
        paths.push(...loops(pool.keep(support[i].offset(-w / 2, 'Miter', 2)), 'support'));
        for (const seg of hatch(pool.keep(support[i].offset(-w, 'Miter', 2)).toPolygons(), i === 0 ? w * 1.2 : 2.5, 0, w)) paths.push({ kind: 'support', pts: seg, closed: false });
      }
      layers.push({ z: +zs[i].z.toFixed(4), height: zs[i].h, paths: order(paths) });
    }
    onProgress?.(1);
    return layers;
  } finally {
    pool.free();
  }
}

const RANK: Record<PathKind, number> = { skirt: 0, brim: 0, support: 1, inner: 2, outer: 3, solid: 4, infill: 5 };

/**
 * Prints a layer in a sensible order with short travel: adhesion, supports,
 * then each kind in turn, always going to the nearest unprinted path (a closed
 * loop may start at any of its corners, a line from either end).
 */
function order(paths: Path[]): Path[] {
  const out: Path[] = [];
  let px = 0, py = 0;
  const groups = new Map<number, Path[]>();
  for (const p of paths) {
    const r = RANK[p.kind];
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(p);
  }
  for (const r of [...groups.keys()].sort((a, b) => a - b)) {
    // walls go loop by loop, inner before outer, so keep their order within an island; the rest go nearest first
    const left = groups.get(r)!;
    while (left.length) {
      let bi = 0, bj = 0, bd = Infinity;
      for (let i = 0; i < left.length; i++) {
        const p = left[i];
        const n = p.pts.length / 2;
        const ends = p.closed ? n : 2;
        for (let e = 0; e < ends; e++) {
          const j = p.closed ? e : e === 0 ? 0 : n - 1;
          const d = (p.pts[2 * j] - px) ** 2 + (p.pts[2 * j + 1] - py) ** 2;
          if (d < bd) { bd = d; bi = i; bj = j; }
        }
      }
      const p = left.splice(bi, 1)[0];
      const n = p.pts.length / 2;
      let pts = p.pts;
      if (p.closed && bj) pts = [...p.pts.slice(2 * bj), ...p.pts.slice(0, 2 * bj)];
      else if (!p.closed && bj) {
        pts = [];
        for (let k = n - 1; k >= 0; k--) pts.push(p.pts[2 * k], p.pts[2 * k + 1]);
      }
      out.push({ ...p, pts });
      if (p.closed) { px = pts[0]; py = pts[1]; } else { px = pts[pts.length - 2]; py = pts[pts.length - 1]; }
    }
  }
  return out;
}
