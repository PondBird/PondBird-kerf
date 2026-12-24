import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { axesFor, drawModel, project, type PhotoCamera } from '../src/ai/camera';
import type { PictureRef } from '../src/ai/picture';
import type { Pixels } from '../src/ai/vision';
import type { Vec3 } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const cam: PhotoCamera = { ...axesFor(35, 22), centre: [0, 0, 50], u: 300, v: 220, s: 2.4, k: 0.0012, cx: 300, cy: 225, width: 600, height: 450 };

/** A photo of a post (60 wide, 40 deep, 100 tall) with a foot, on a plain background. */
async function photo(): Promise<{ store: Store; ctx: ToolContext; pic: PictureRef; run: (t: string, i: Record<string, unknown>) => Promise<{ data: any; text: string; isError: boolean }> }> {
  const { meshesOf } = await import('../src/ai/toolkit');
  const engine = new GeometryEngine(), truth = new Store();
  const base: ToolContext = { store: truth, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')) } as unknown as ToolContext;
  await executeTool(base, 'build_model', { model: 'real', parts: [{ ref: 'foot', shape: 'box', from: [-40, -30, 0], to: [40, 30, 14] }, { ref: 'post', shape: 'box', from: [-22, -16, 14], to: [22, 16, 100] }] });
  const meshes = truth.doc.order.flatMap((id) => meshesOf(engine, truth.doc, [id]));
  const pixels = async (side: number): Promise<Pixels> => {
    const k = Math.min(1, side / 600), w = Math.round(600 * k), h = Math.round(450 * k), v = drawModel(meshes, cam, w, h);
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const c = v.id[i] < 0 ? 245 : 60 + 90 * Math.max(0, v.normal[3 * i] * 0.3 + v.normal[3 * i + 1] * 0.7 + 0.2);
      data.set([c, c, c, 255], 4 * i);
    }
    return { width: w, height: h, data };
  };
  const pic: PictureRef = { name: 'post.png', width: 600, height: 450, pixels };
  const store = new Store(), engine2 = new GeometryEngine();
  const ctx = { ...base, store, engine: engine2, images: false, pictures: () => [pic], addPicture: () => 2 } as unknown as ToolContext;
  const run = async (t: string, i: Record<string, unknown>) => {
    const o = await executeTool(ctx, t, i), text = typeof o.content === 'string' ? o.content : JSON.stringify(o.content);
    let data: any = null; try { data = JSON.parse(text); } catch { /* words */ }
    return { data, text, isError: !!o.isError };
  };
  return { store, ctx, pic, run };
}
const CORNERS: Vec3[] = [[-40, -30, 0], [40, -30, 0], [40, 30, 0], [-40, -30, 14], [40, -30, 14], [40, 30, 14], [-22, -16, 100], [22, -16, 100], [22, 16, 100], [-22, 16, 100]];
const marks = () => CORNERS.map((at) => { const q = project(cam, at); return { px: [q[0], q[1]], at }; });
const ROUGH = [{ ref: 'foot', shape: 'box', from: [-46, -34, 0], to: [46, 34, 20] }, { ref: 'post', shape: 'box', from: [-27, -19, 20], to: [27, 19, 100] }];

describe('a model tuned to its picture', () => {
  it('keeps the camera found from marked points when the first build is rough', async () => {
    const { pic, run } = await photo();
    expect((await run('match_camera', { image: 1, points: marks() })).isError).toBe(false);
    expect(pic.exact).toBe(true);
    const before = structuredClone(pic.camera);
    await run('build_model', { model: 'post', parts: ROUGH });
    const again = await run('match_camera', { image: 1 });
    expect(pic.camera).toEqual(before);
    expect(again.data.notes.join(' ')).toContain('measured in the picture');
    expect(again.data.overlap_with_design_percent).toBeGreaterThan(70);
  });

  it('tunes everything with nothing named, keeps it centred and as tall as it was', async () => {
    const { store, run } = await photo();
    await run('match_camera', { image: 1, points: marks() });
    await run('build_model', { model: 'post', parts: ROUGH });
    const got = await run('refine_to_image', {});
    expect(got.isError).toBe(false);
    expect(got.data.overlap_percent.after).toBeGreaterThan(95);
    const [foot, post] = store.doc.models!.post.parts as unknown as { from: number[]; to: number[] }[];
    for (const p of [foot, post]) for (const i of [0, 1]) expect(p.from[i]).toBeCloseTo(-p.to[i], 6);
    expect(post.to[2]).toBe(100);
    expect(Math.abs(foot.to[0] - 40)).toBeLessThan(2.5);
    expect(Math.abs(post.to[0] - 22)).toBeLessThan(2.5);
  }, 60000);

  it('is not bent to a camera that does not belong to it', async () => {
    const { store, run } = await photo();
    await run('match_camera', { image: 1, points: marks() });
    await run('build_model', { model: 'post', parts: [{ ref: 'far', shape: 'box', from: [150, 200, 0], to: [190, 240, 30] }] });
    const doc = store.doc, got = await run('refine_to_image', {});
    expect(got.isError).toBe(true);
    expect(got.text).toMatch(/Match the camera again/);
    expect(store.doc).toBe(doc);
  });
});
