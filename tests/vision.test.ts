import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart } from '../src/core/doc';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { compareSilhouettes, findSubject, sideProfile, silhouette, simplifyTo, traceOutline, type Pixels } from '../src/ai/vision';
import { signedArea2 } from '../src/core/curves';
import type { PictureRef } from '../src/ai/picture';

beforeAll(async () => { await initKernel(); });

/** A picture: a dark-blue subject wherever `inside` says, on an off-white background with a little noise. */
function picture(w: number, h: number, inside: (x: number, y: number) => boolean): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 7;
  const noise = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed % 9) - 4; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = inside(x + 0.5, y + 0.5) ? [40, 60, 110] : [244, 242, 238];
      data[i] = c[0] + noise(); data[i + 1] = c[1] + noise(); data[i + 2] = c[2] + noise(); data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

const ref = (px: Pixels, name = 'photo.jpg'): PictureRef => ({ name, width: px.width, height: px.height, pixels: async () => px });

const setup = (pics: PictureRef[]) => {
  const store = new Store();
  const engine = new GeometryEngine();
  const ctx: ToolContext = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')), pictures: () => pics };
  return { store, engine, ctx };
};

/** A plate 120 × 60 px with a round opening, on a 200 × 160 picture. */
const plate = picture(200, 160, (x, y) => x > 40 && x < 160 && y > 50 && y < 110 && Math.hypot(x - 70, y - 80) > 12);
/** A vase standing up: radius 20 to 32 px, 120 px tall, centred at x = 80. */
const vaseRadius = (t: number) => 20 + 12 * Math.sin(Math.PI * t);
const vase = picture(160, 160, (x, y) => y > 20 && y < 140 && Math.abs(x - 80) < vaseRadius((140 - y) / 120));

describe('reading pictures', () => {
  it('finds the subject, its outline and the opening through it', () => {
    const s = findSubject(plate);
    expect(s.box).toEqual({ x0: 40, y0: 50, x1: 160, y1: 110 });
    expect(s.holes).toHaveLength(1);
    expect(s.touchesEdge).toBe(false);
    expect(s.separation).toBeGreaterThan(0.8);
    const outer = simplifyTo(traceOutline(s.mask), 1.2, 90);
    // a rectangle traces to its four corners
    expect(outer).toHaveLength(4);
    expect(Math.abs(signedArea2(outer)) / 2).toBe(120 * 60);
    const hole = simplifyTo(traceOutline(s.holes[0]), 1.2, 45);
    expect(Math.abs(signedArea2(hole)) / 2).toBeGreaterThan(Math.PI * 11 * 11);
    expect(Math.abs(signedArea2(hole)) / 2).toBeLessThan(Math.PI * 13.5 * 13.5);
  });

  it('measures the side profile of a round object', () => {
    const p = sideProfile(findSubject(vase).mask);
    expect(p.axis).toBeCloseTo(80, 0);
    expect(p.lopsided).toBeLessThan(0.05);
    const mid = p.points.find((q) => Math.abs(q[1] - 60) < 1)!;
    expect(mid[0]).toBeCloseTo(32, 0);
    expect(p.points[p.points.length - 1][1]).toBe(120);
  });

  it('draws the design from a view, and compares silhouettes', () => {
    const square = { positions: [0, 0, 0, 40, 0, 0, 40, 0, 20, 0, 0, 20], indices: [0, 1, 2, 0, 2, 3] };
    const sil = silhouette([square], 'front', 200);
    expect(sil.mask.width / sil.mask.height).toBeCloseTo(2, 1);
    const wide = findSubject(picture(200, 120, (x, y) => x > 20 && x < 180 && y > 20 && y < 100)).mask;
    expect(compareSilhouettes(wide, sil).overlap).toBeGreaterThan(0.95);
    const tall = findSubject(picture(200, 120, (x, y) => x > 60 && x < 140 && y > 20 && y < 100)).mask;
    const c = compareSilhouettes(tall, sil);
    expect(c.overlap).toBeLessThan(0.6);
    expect(c.differences[0]).toMatch(/narrower for its height/);
  });
});

describe('assistant picture tools', () => {
  it('traces an outline to size and can make the part at once', async () => {
    const { store, engine, ctx } = setup([ref(plate, 'bracket.jpg')]);
    const res = await executeTool(ctx, 'trace_image', { width_mm: 120 });
    expect(res.isError, String(res.content)).toBe(false);
    const d = JSON.parse(res.content as string);
    expect(d.size_mm).toEqual([120, 60]);
    expect(d.points).toHaveLength(4);
    expect(d.holes).toHaveLength(1);
    expect(d.notes).toEqual([]);
    const made = await executeTool(ctx, 'trace_image', { width_mm: 120, create: { thickness: 5, name: 'Bracket' } });
    const m = JSON.parse(made.content as string);
    expect(m.made.name).toBe('Bracket');
    expect(m.made.bbox.size).toEqual([120, 60, 5]);
    expect(store.doc.nodes[m.id]).toBeTruthy();
    // the plate less the round opening, about 12 mm across
    expect(m.made.volume_mm3).toBeGreaterThan(120 * 60 * 5 - Math.PI * 14 * 14 * 5);
    expect(m.made.volume_mm3).toBeLessThan(120 * 60 * 5 - Math.PI * 10 * 10 * 5);
    engine.dispose();
  });

  it('traces a round object and turns it', async () => {
    const { engine, ctx } = setup([ref(plate), ref(vase, 'vase.jpg')]);
    const res = await executeTool(ctx, 'trace_image', { mode: 'revolve', height_mm: 120, create: { name: 'Vase' } });
    expect(res.isError, String(res.content)).toBe(false);
    const d = JSON.parse(res.content as string);
    expect(d.picture).toEqual({ number: 2, name: 'vase.jpg' });
    expect(d.made.bbox.size[2]).toBeCloseTo(120, 0);
    expect(d.made.bbox.size[0]).toBeGreaterThan(62);
    expect(d.made.bbox.size[0]).toBeLessThan(66);
    // the first picture is still there by number
    const first = await executeTool(ctx, 'trace_image', { image: 1 });
    expect(JSON.parse(first.content as string).picture.name).toBe('photo.jpg');
    const none = await executeTool(ctx, 'trace_image', { image: 3 });
    expect(none.isError).toBe(true);
    expect(String(none.content)).toMatch(/must be 1 to 2/);
    engine.dispose();
  });

  it('compares the design with a picture, and says where they differ', async () => {
    const wide = picture(200, 120, (x, y) => x > 20 && x < 180 && y > 20 && y < 100);
    const { store, engine, ctx } = setup([ref(wide)]);
    const box = store.apply('Add', (d) => addPart(d, { shape: 'box', params: { width: 40, depth: 10, height: 20 }, position: [0, 0, 10] }));
    const good = JSON.parse((await executeTool(ctx, 'compare_with_image', { view: 'front' })).content as string);
    expect(good.overlap_percent).toBeGreaterThan(95);
    expect(good.verdict).toBe('a close match');
    expect(good.model_size_mm).toEqual([40, 20]);
    // from the side the box is 10 wide and 20 tall: nothing like the picture
    const side = JSON.parse((await executeTool(ctx, 'compare_with_image', { view: 'right', focus_ids: [box] })).content as string);
    expect(side.overlap_percent).toBeLessThan(40);
    expect(side.differences.length).toBeGreaterThan(0);
    const empty = setup([ref(wide)]);
    const nothing = await executeTool(empty.ctx, 'compare_with_image', {});
    expect(nothing.isError).toBe(true);
    engine.dispose();
    empty.engine.dispose();
  });

  it('says when there is no picture', async () => {
    const { engine, ctx } = setup([]);
    const res = await executeTool(ctx, 'trace_image', {});
    expect(res.isError).toBe(true);
    expect(String(res.content)).toMatch(/No picture/);
    engine.dispose();
  });
});
