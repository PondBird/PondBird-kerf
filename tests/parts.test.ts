import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { findSubject, type Pixels } from '../src/ai/vision';
import { splitParts } from '../src/ai/parts';
import type { PictureRef } from '../src/ai/picture';

beforeAll(async () => { await initKernel(); });

type RGB = [number, number, number];

/** A picture on a white background, coloured wherever `paint` gives a colour, with soft edges. */
function picture(w: number, h: number, paint: (x: number, y: number) => RGB | null): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0];
      for (let a = 0; a < 4; a++) {
        for (let b = 0; b < 4; b++) {
          const c = paint(x + (a + 0.5) / 4, y + (b + 0.5) / 4) ?? [248, 248, 246];
          for (let k = 0; k < 3; k++) sum[k] += c[k] / 16;
        }
      }
      const i = (y * w + x) * 4;
      data[i] = sum[0]; data[i + 1] = sum[1]; data[i + 2] = sum[2]; data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

const shade = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];

/**
 * A tool seen from the side: a round red handle lit from the front (light along
 * its middle, darker towards its top and bottom), a flat grey head, and a thin
 * dark rod sticking out of the head.
 */
const tool = (x: number, y: number): RGB | null => {
  // handle: x 60–300, round, 60 px across
  if (x >= 60 && x <= 300 && Math.abs(y - 200) <= 30) {
    const t = (y - 200) / 30;
    return shade([200, 50, 40], 0.25 + 0.75 * Math.sqrt(Math.max(0, 1 - t * t)));
  }
  // head: a flat block
  if (x > 300 && x <= 380 && y >= 120 && y <= 280) return [120, 124, 128];
  // rod: 8 px thick, out to the right
  if (x > 380 && x <= 470 && Math.abs(y - 150) <= 4) return [40, 40, 44];
  return null;
};

const ref = (px: Pixels, name = 'tool.png'): PictureRef => ({ name, width: px.width, height: px.height, pixels: async () => px });
const setup = (pics: PictureRef[]) => {
  const store = new Store();
  const engine = new GeometryEngine();
  const ctx: ToolContext = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')), pictures: () => pics };
  return { store, engine, ctx };
};

describe('splitting a picture into parts', () => {
  it('tells a round handle, a flat head and a thin rod apart', () => {
    const px = picture(512, 400, tool);
    const parts = splitParts(px, findSubject(px, { holes: true }).mask);
    expect(parts).toHaveLength(3);
    const head = parts.find((p) => p.box.x0 > 290 && p.box.x1 < 390)!;
    const handle = parts.find((p) => p.box.x1 < 310)!;
    const rod = parts.find((p) => p.box.x0 > 370)!;
    expect(handle.look).toBe('round');
    expect(handle.axis).toBe('horizontal');
    expect(handle.axisAt).toBeCloseTo(200, 0);
    expect(Math.max(...handle.profile!.map((q) => q[0]))).toBeCloseTo(30, 0);
    expect(head.look).toBe('flat');
    expect(rod.look).toBe('bar');
    expect(rod.thickness).toBeCloseTo(8, 0);
    // the colours are the picture's
    expect(head.colour).toBe('#787c80');
  });

  it('keeps a ring flat (its middle is not inside it) and a paddle flat (it widens)', () => {
    const ring = picture(400, 300, (x, y) => {
      const d = Math.hypot(x - 200, y - 150);
      return d <= 100 && d >= 88 ? [30, 90, 160] : null;
    });
    const r = splitParts(ring, findSubject(ring, { holes: true }).mask);
    expect(r).toHaveLength(1);
    expect(r[0].look).toBe('flat');
    expect(r[0].holes).toHaveLength(1);
    const paddle = picture(400, 300, (x, y) => (x >= 60 && x <= 340 && Math.abs(y - 150) <= (x < 250 ? 5 : 40) ? [60, 140, 90] : null));
    const p = splitParts(paddle, findSubject(paddle, { holes: true }).mask);
    expect(p.every((q) => q.look !== 'bar' || (q.box.x1 - q.box.x0) < 200)).toBe(true);
  });

  it('handles a patterned subject (camouflage) quickly, in a few parts', () => {
    // blotches of three colours over a body and a barrel
    const hash = (x: number, y: number) => {
      const n = Math.sin(Math.floor(x / 7) * 127.1 + Math.floor(y / 7) * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };
    const camo: RGB[] = [[86, 96, 60], [120, 110, 80], [50, 54, 40]];
    const px = picture(512, 512, (x, y) => {
      const body = x >= 80 && x <= 420 && y >= 180 && y <= 330;
      const barrel = x > 420 && x <= 500 && Math.abs(y - 220) <= 12;
      if (!body && !barrel) return null;
      return camo[Math.floor(hash(x, y) * 3)];
    });
    const t0 = Date.now();
    const parts = splitParts(px, findSubject(px, { holes: true }).mask);
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.length).toBeLessThanOrEqual(12);
  });
});

describe('trace_image mode parts', () => {
  it('lists each part with how to build it, without building', async () => {
    const { ctx, store } = setup([ref(picture(512, 400, tool))]);
    const res = await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 410 });
    expect(res.isError).toBeFalsy();
    const data = JSON.parse(res.content as string);
    expect(store.doc.order).toHaveLength(0);
    expect(data.parts).toHaveLength(3);
    const round = data.parts.find((p: any) => p.look === 'round');
    expect(round.axis).toBe('x');
    expect(round.largest_diameter_mm).toBeCloseTo(60, 0);
    expect(round.profile.length).toBeGreaterThan(2);
    const flat = data.parts.find((p: any) => p.look === 'flat');
    expect(flat.points.length).toBeGreaterThanOrEqual(4);
    expect(flat.depth_mm).toBeGreaterThan(0);
    expect(data.parts.find((p: any) => p.look === 'bar').path_mm.length).toBeGreaterThanOrEqual(2);
  });

  it('builds every part with depth of its own, in its colour, and it matches the picture', async () => {
    const { ctx, store, engine } = setup([ref(picture(512, 400, tool))]);
    const res = await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 410, create: { name: 'Tool', depth: 40 } });
    expect(res.isError).toBeFalsy();
    const data = JSON.parse(res.content as string);
    const nodes = store.doc.order.map((id) => store.doc.nodes[id] as any);
    expect(nodes.map((n) => n.shape).sort()).toEqual(['extrude', 'pipe', 'revolve']);
    const depth = (id: string) => {
      const m = engine.worldSolid(store.doc, id)!;
      const b = m.boundingBox();
      m.delete();
      return { y: b.max[1] - b.min[1], ymid: (b.max[1] + b.min[1]) / 2, zmin: b.min[2] };
    };
    const byShape = (s: string) => nodes.find((n) => n.shape === s);
    // the handle is round: as deep as it is tall (60 px at 1 mm a pixel)
    expect(depth(byShape('revolve').id).y).toBeCloseTo(60, 0);
    // the head is the main flat part: as deep as asked
    expect(depth(byShape('extrude').id).y).toBeCloseTo(40, 1);
    // the rod is as thick as it looks
    expect(depth(byShape('pipe').id).y).toBeCloseTo(8, 0);
    // all on one middle plane, standing on the grid, in the picture's colours
    for (const n of nodes) expect(Math.abs(depth(n.id).ymid)).toBeLessThan(0.01);
    expect(Math.min(...nodes.map((n) => depth(n.id).zmin))).toBeCloseTo(0, 0);
    expect(byShape('extrude').color).toBe('#787c80');
    expect(data.made).toHaveLength(3);
    const cmp = JSON.parse((await executeTool(ctx, 'compare_with_image', {})).content as string);
    expect(cmp.view).toBe('front');
    expect(cmp.pass).toBe(true);
    expect(cmp.overlap_percent).toBeGreaterThan(97);
  });

  it('takes depths for particular parts by number', async () => {
    const { ctx, store, engine } = setup([ref(picture(512, 400, tool))]);
    const list = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 410 })).content as string);
    const head = list.parts.find((p: any) => p.look === 'flat');
    await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 410, create: { depths: { [head.n]: 22 } } });
    const id = store.doc.order.find((i) => (store.doc.nodes[i] as any).shape === 'extrude')!;
    const m = engine.worldSolid(store.doc, id)!;
    const b = m.boundingBox();
    m.delete();
    expect(b.max[1] - b.min[1]).toBeCloseTo(22, 1);
  });
});
