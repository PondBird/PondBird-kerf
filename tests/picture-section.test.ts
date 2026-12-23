import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine, buildPart } from '../src/core/kernel';
import { normalizeParams } from '../src/core/doc';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import type { Pixels } from '../src/ai/vision';
import type { PictureRef } from '../src/ai/picture';
import type { PartNode, ShapeParams } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const volume = (params: ShapeParams) => {
  const m = buildPart({ id: 'p', kind: 'part', shape: 'extrude', params: normalizeParams('extrude', params), name: 'p', parent: null, position: [0, 0, 0], rotation: [0, 0, 0], visible: true, material: 'pla' } as PartNode);
  const v = m.volume();
  m.delete();
  return v;
};
const box = [[-50, -20], [50, -20], [50, 20], [-50, 20]] as Array<[number, number]>;

describe('an extrusion with its edges cut by the way they face', () => {
  it('bevels or rounds only the edges facing the way asked, exactly', () => {
    const plain = 100 * 40 * 30;
    expect(volume({ points: box, height: 30 })).toBeCloseTo(plain, 3);
    // the top edges, front and back: two 8 × 8 triangles along 100 mm
    expect(volume({ points: box, height: 30, edge_cuts: { up: { kind: 'bevel', size: 8 } } })).toBeCloseTo(plain - 6400, 0);
    expect(volume({ points: box, height: 30, edge_cuts: { up: { kind: 'bevel', size: 8 }, down: { kind: 'bevel', size: 8 } } })).toBeCloseTo(plain - 12800, 0);
    // 10 in from the edge but only 4 deep
    expect(volume({ points: box, height: 30, edge_cuts: { up: { kind: 'bevel', size: 10, depth: 4 } } })).toBeCloseTo(plain - 4000, 0);
    // a round takes off (1 − π/4)·r² per edge, within the faceting
    const round = volume({ points: box, height: 30, edge_cuts: { up: { kind: 'round', size: 8 } } });
    expect(Math.abs(round - (plain - 2 * (64 - 16 * Math.PI) * 100))).toBeLessThan(150);
    // all four sides alike is the same as a chamfer all round
    const all = { kind: 'bevel' as const, size: 5 };
    expect(volume({ points: box, height: 30, edge_cuts: { up: all, down: all, left: all, right: all } })).toBeCloseTo(volume({ points: box, height: 30, chamfer: 5 }), 0);
    // openings stay straight
    expect(volume({ points: box, holes: [[[-10, -5], [-10, 5], [10, 5], [10, -5]]], height: 30, edge_cuts: { up: { kind: 'bevel', size: 8 } } })).toBeCloseTo(plain - 6400 - 20 * 10 * 30, 0);
  });

  it('checks what it is given', () => {
    expect(() => normalizeParams('extrude', { points: box, height: 30, edge_cuts: { top: { kind: 'bevel', size: 3 } } } as never)).toThrow(/up, down, left and right/);
    expect(() => normalizeParams('extrude', { points: box, height: 10, edge_cuts: { up: { kind: 'bevel', size: 6 } } })).toThrow(/half the height/);
    expect(() => normalizeParams('extrude', { points: box, height: 10, edge_cuts: { up: { kind: 'flat', size: 2 } } } as never)).toThrow(/bevel or round/);
    expect(normalizeParams('extrude', { points: box, height: 10, edge_cuts: { up: { kind: 'bevel', size: 0 } } }).edge_cuts).toBeUndefined();
  });
});

type V3 = [number, number, number];
/** A bar along x with a convex section [up, front] (anticlockwise), seen turned round and from above, lit from the upper left front; drawn without perspective. */
function bar(section: Array<[number, number]>, len: number, turn: number, above: number, w: number, h: number, k: number): Pixels {
  const t = (turn * Math.PI) / 180, a = (above * Math.PI) / 180;
  const c: V3 = [Math.sin(t) * Math.cos(a), Math.sin(a), Math.cos(t) * Math.cos(a)];
  const r: V3 = [Math.cos(t), 0, -Math.sin(t)];
  const u: V3 = [-Math.sin(t) * Math.sin(a), Math.cos(a), -Math.cos(t) * Math.sin(a)];
  const planes: Array<{ n: V3; d: number }> = [{ n: [1, 0, 0], d: len / 2 }, { n: [-1, 0, 0], d: len / 2 }];
  for (let i = 0; i < section.length; i++) {
    const [y1, z1] = section[i], [y2, z2] = section[(i + 1) % section.length];
    let ny = z2 - z1, nz = -(y2 - y1);
    const L = Math.hypot(ny, nz); ny /= L; nz /= L;
    planes.push({ n: [0, ny, nz], d: ny * y1 + nz * z1 });
  }
  const unit = (v: V3) => { const l = Math.hypot(...v); return v.map((x) => x / l) as V3; };
  const key = unit([-0.35, 0.75, 0.6]), fill = unit([0.3, -0.2, 0.93]);
  const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const shade = (sx: number, sy: number): number[] | null => {
    const X = (sx - w / 2) / k, Y = -(sy - h / 2) / k;
    const o: V3 = [X * r[0] + Y * u[0] + 500 * c[0], X * r[1] + Y * u[1] + 500 * c[1], X * r[2] + Y * u[2] + 500 * c[2]];
    const dir: V3 = [-c[0], -c[1], -c[2]];
    let tin = -Infinity, tout = Infinity, nin: V3 = [0, 0, 1];
    for (const p of planes) {
      const den = dot(p.n, dir), num = p.d - dot(p.n, o);
      if (Math.abs(den) < 1e-12) { if (num < 0) return null; continue; }
      const tt = num / den;
      if (den < 0) { if (tt > tin) { tin = tt; nin = p.n; } } else if (tt < tout) tout = tt;
    }
    if (tin > tout) return null;
    const v = 55 + 120 * Math.max(0, dot(nin, key)) + 45 * Math.max(0, dot(nin, fill));
    return [v, v, v * 1.04];
  };
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const acc = [0, 0, 0];
    for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
      const cc = shade(x + (i + 0.5) / 2, y + (j + 0.5) / 2) ?? [236, 236, 234];
      for (let q = 0; q < 3; q++) acc[q] += cc[q] / 4;
    }
    const p = (y * w + x) * 4;
    data[p] = acc[0]; data[p + 1] = acc[1]; data[p + 2] = acc[2]; data[p + 3] = 255;
  }
  return { data, width: w, height: h };
}
/** A regular octagon H across its flats, a flat facing the front. */
const octagon = (H: number) => Array.from({ length: 8 }, (_, i) => { const an = ((22.5 + 45 * i) * Math.PI) / 180, R = H / 2 / Math.cos(Math.PI / 8); return [R * Math.sin(an), R * Math.cos(an)] as [number, number]; }).reverse();
const circle = (H: number) => Array.from({ length: 64 }, (_, i) => { const an = (2 * Math.PI * i) / 64; return [(H / 2) * Math.sin(an), (H / 2) * Math.cos(an)] as [number, number]; }).reverse();
/** A box `H` tall and `D` deep with its four long edges bevelled `b`. */
const bevelled = (H: number, D: number, b: number) => {
  const pts: Array<[number, number]> = [[-H / 2, -D / 2 + b], [-H / 2 + b, -D / 2], [H / 2 - b, -D / 2], [H / 2, -D / 2 + b], [H / 2, D / 2 - b], [H / 2 - b, D / 2], [-H / 2 + b, D / 2], [-H / 2, D / 2 - b]];
  // in the same turning order as octagon()
  return pts.sort((p, q) => Math.atan2(p[0], p[1]) - Math.atan2(q[0], q[1])).reverse();
};
const ref = (px: Pixels): PictureRef => ({ name: 'photo.png', width: px.width, height: px.height, pixels: async () => px });
const setup = (px: Pixels) => {
  const store = new Store();
  const engine = new GeometryEngine();
  const ctx: ToolContext = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')), pictures: () => [ref(px)] };
  return { store, engine, ctx };
};
const made = (store: Store, engine: GeometryEngine, d: { made?: Array<{ id: string }> }) => (d.made ?? []).map((m) => {
  const s = engine.worldSolid(store.doc, m.id)!;
  const v = s.volume();
  s.delete();
  return { v, node: store.doc.nodes[m.id] as PartNode };
});

describe('the shape across a part, from its shading', () => {
  it('reads an octagonal bar from its bands, and keeps a round one round', async () => {
    for (const [sec, want] of [[octagon(40), 0.8284 * 1600 * 200], [circle(40), Math.PI * 400 * 200]] as const) {
      const { store, engine, ctx } = setup(bar(sec as Array<[number, number]>, 200, 0, 0, 360, 220, 1.2));
      const d = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200, create: {} })).content as string);
      expect(d.parts).toHaveLength(1);
      const [m] = made(store, engine, d);
      expect(Math.abs(m.v - want) / want).toBeLessThan(0.02);
      expect(d.parts[0].sides ?? 0).toBe(sec.length === 8 ? 8 : 0);
      engine.dispose();
    }
  });

  it('bevels a box\'s long edges as the bands along them show', async () => {
    // 40 tall, 30 deep, its edges bevelled 7: not a regular shape
    const { store, engine, ctx } = setup(bar(bevelled(40, 30, 7), 200, 0, 0, 360, 220, 1.2));
    const d = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200, create: { depth: 30 } })).content as string);
    const [m] = made(store, engine, d);
    const cuts = m.node.params.edge_cuts!;
    expect(cuts.up!.size).toBeGreaterThan(5.5);
    expect(cuts.up!.size).toBeLessThan(8.5);
    expect(cuts.down!.size).toBeGreaterThan(5.5);
    expect(cuts.down!.size).toBeLessThan(8.5);
    const want = (40 * 30 - 2 * 49) * 200;
    expect(Math.abs(m.v - want) / want).toBeLessThan(0.04);
    engine.dispose();
  });

  it('reads the depth and the section of an octagonal bar from a picture taken at an angle', async () => {
    const { store, engine, ctx } = setup(bar(octagon(40), 200, 35, 13, 360, 220, 1.2));
    const d = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200, turned: [35], create: {} })).content as string);
    expect(d.parts).toHaveLength(1);
    const p = d.parts[0];
    expect(p.look).toBe('flat');
    expect(p.depth_mm).toBeGreaterThan(36);
    expect(p.depth_mm).toBeLessThan(44);
    expect(p.size_mm[1]).toBeGreaterThan(37);
    expect(p.size_mm[1]).toBeLessThan(44);
    const [m] = made(store, engine, d);
    const cuts = m.node.params.edge_cuts!;
    // a regular octagon 40 across has its corners cut 11.7 each way
    for (const side of ['up', 'down'] as const) {
      expect(cuts[side]!.kind).toBe('bevel');
      expect(cuts[side]!.size).toBeGreaterThan(8.5);
      expect(cuts[side]!.size).toBeLessThan(14.5);
    }
    const want = 0.8284 * 1600 * 200;
    expect(Math.abs(m.v - want) / want).toBeLessThan(0.08);
    // and a round bar at that angle stays round
    const round = setup(bar(circle(40), 200, 35, 13, 360, 220, 1.2));
    const r2 = JSON.parse((await executeTool(round.ctx, 'trace_image', { mode: 'parts', width_mm: 200, turned: [35] })).content as string);
    expect(r2.parts[0].look).toBe('round');
    engine.dispose();
    round.engine.dispose();
  });

  it('inspect_part ranks the shapes that would shade like the part', async () => {
    const { ctx, engine } = setup(bar(octagon(40), 200, 0, 0, 360, 220, 1.2));
    await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200 });
    const res = await executeTool(ctx, 'inspect_part', { part: 1 });
    expect(res.isError).toBe(false);
    const d = JSON.parse(res.content as string);
    const names = d.likely_shapes.map((c: { shape: string }) => c.shape);
    const octagonAt = names.indexOf('regular octagon, a flat facing you'), roundAt = names.indexOf('round');
    expect(octagonAt).toBeLessThan(roundAt);
    expect(d.likely_shapes[octagonAt].fit_percent).toBeGreaterThan(95);
    expect(d.bands.up[0].width_mm).toBeCloseTo(11.7, 0);
    expect(d.reading).toMatch(/flat faces/);
    await expect(executeTool(ctx, 'inspect_part', { part: 4 })).resolves.toMatchObject({ isError: true });
    engine.dispose();
  });

  it('builds the section asked for', async () => {
    const px = bar(octagon(40), 200, 0, 0, 360, 220, 1.2);
    const cases: Array<[unknown, number]> = [
      ['octagon', 0.8284 * 1600 * 200],
      ['hexagon', 1.5 * Math.sqrt(3) * (20 / Math.cos(Math.PI / 6)) ** 2 * 200 * Math.cos(Math.PI / 6) ** 2],
      ['round', Math.PI * 400 * 200],
      [{ up: 8, down: { kind: 'round', size: 5 }, depth: 30 }, 40 * 30 * 200 - 2 * 32 * 200 - 2 * (25 - 6.25 * Math.PI) * 200],
      [{ points: [[-20, -20], [20, -20], [20, 10], [10, 20], [-10, 20], [-20, 10]] }, 1500 * 200],
    ];
    for (const [sec, want] of cases) {
      const { store, engine, ctx } = setup(px);
      const res = await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200, create: { sections: { 1: sec } } });
      expect(res.isError, String(res.content)).toBe(false);
      const [m] = made(store, engine, JSON.parse(res.content as string));
      expect(Math.abs(m.v - want) / want, JSON.stringify(sec)).toBeLessThan(0.03);
      engine.dispose();
    }
  });
});
