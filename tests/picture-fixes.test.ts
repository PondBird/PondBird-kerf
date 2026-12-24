import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { axesFor, cameraWords, drawModel, project, type PhotoCamera } from '../src/ai/camera';
import { readShapes, roughSolid, SIDES, type SideShapes } from '../src/ai/sides';
import { madePicture, type PictureRef } from '../src/ai/picture';

beforeAll(async () => { await initKernel(); });

const cam: PhotoCamera = { ...axesFor(-32, 18), centre: [0, 0, 60], u: 320, v: 250, s: 2.1, k: 0.0011, cx: 320, cy: 240, width: 640, height: 480 };
type Sides = Record<string, Array<Record<string, unknown>>>;
const read = (sides: Sides) => { const out: SideShapes = {}; for (const s of SIDES) if (sides[s]) out[s] = readShapes(sides[s] as any, s, {}, {}); return out; };

/** A made thing seen from its left: a long body with a slot in it, a post under it and a sloped cap on top. */
const THING: Sides = {
  front: [
    { part: 'post', rect: [-20, 0, 15, 70], color: '#707478' },
    { part: 'body', rect: [-90, 60, 90, 105], color: '#c8c8c8', holes: [{ rect: [-70, 78, -30, 90] }] },
    { part: 'cap', points: [[20, 105], [90, 105], [70, 132], [35, 132]], color: '#8a5a3a' },
  ],
  left: [{ part: 'post', rect: [-12, 0, 12, 70] }, { part: 'body', rect: [-20, 60, 20, 105] }, { part: 'cap', rect: [-15, 105, 15, 132] }],
  top: [{ part: 'post', rect: [-20, -12, 15, 12] }, { part: 'body', rect: [-90, -20, 90, 20] }, { part: 'cap', rect: [20, -15, 90, 15] }],
};
const COLOURS: Record<string, number[]> = { post: [112, 116, 120], body: [200, 200, 200], cap: [138, 90, 58] };

/** A photo of drawn sides through a camera; behind the slot it is dark. */
function photo(sides: Sides, view = cam): PictureRef {
  const rough = roughSolid(read(sides)), v = drawModel(rough.meshes, view, view.width, view.height), data = new Uint8ClampedArray(4 * view.width * view.height);
  // the slot goes only some way in, so its bottom shows, dark
  const shut = roughSolid(read({ ...sides, front: sides.front.map((s) => ({ ...s, holes: undefined })) })), all = drawModel(shut.meshes, view, view.width, view.height);
  for (let i = 0; i < view.width * view.height; i++) {
    const at = all.id[i] < 0 ? null : shut.names[all.id[i]], slot = at && (v.id[i] < 0 || v.depth[i] < all.depth[i] - 1);
    const lit = 0.55 + 0.45 * Math.max(0, 0.3 * all.normal[3 * i] + 0.55 * all.normal[3 * i + 1] + 0.4 * all.normal[3 * i + 2]);
    const c = !at ? [245, 245, 245] : slot ? [28, 28, 30] : (COLOURS[at] ?? [150, 150, 150]).map((q) => q * lit);
    data.set([c[0], c[1], c[2], 255], 4 * i);
  }
  return madePicture('thing.jpg', { data, width: view.width, height: view.height }, {});
}

function assistant(pic: PictureRef) {
  const pics = [pic], ctx = {
    store: new Store(), engine: new GeometryEngine(), images: false, sides: { now: null }, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')),
    pictures: () => pics, addPicture: (ref: PictureRef, instead?: number) => { if (instead) { pics[instead - 1] = ref; return instead; } return pics.push(ref); },
  } as unknown as ToolContext;
  const run = async (t: string, i: Record<string, unknown>) => {
    const o = await executeTool(ctx, t, i), text = typeof o.content === 'string' ? o.content : JSON.stringify(o.content);
    let d: any = null; try { d = JSON.parse(text); } catch { /* words */ }
    return { d, text, o };
  };
  return { ctx, pic, run };
}
const box = (all: SideShapes, side: 'front' | 'left' | 'top', part: string) => {
  const q = all[side]!.filter((s) => s.part === part).flatMap((s) => s.rings[0]);
  return [Math.min(...q.map((v) => v[0])), Math.min(...q.map((v) => v[1])), Math.max(...q.map((v) => v[0])), Math.max(...q.map((v) => v[1]))];
};

describe('the angle of a picture', () => {
  it('is measured from its straight lines, not taken from the estimate', async () => {
    for (const guess of [[-20, 10], [-45, 28]]) {
      const { pic, run } = assistant(photo(THING));
      const { d } = await run('match_camera', { image: 1, turn: guess, height_mm: 132 }), w = cameraWords(pic.camera!);
      expect(Math.abs(w.turned_deg + 32)).toBeLessThan(3);
      expect(Math.abs(w.from_above_deg - 18)).toBeLessThan(3);
      expect(pic.exact).toBe(true);
      expect(d.notes.join(' ')).toContain('measured from the straight lines');
    }
  });

  it('comes from the straight lines when the marked points were read badly', async () => {
    const { pic, run } = assistant(photo(THING));
    const at = [[-90, -20, 60], [90, -20, 60], [-90, -20, 105], [90, -20, 105], [-90, 20, 105], [-20, -12, 0], [15, -12, 0], [35, -15, 132]] as const;
    const off = [[14, -9], [-12, 11], [-16, 6], [10, 13], [13, -14], [-15, -8], [12, -12], [-9, 15]];
    const { d } = await run('match_camera', { image: 1, points: at.map((q, i) => { const p = project(cam, q); return { px: [p[0] + off[i][0], p[1] + off[i][1]], at: [...q] }; }) });
    const w = cameraWords(pic.camera!);
    expect(d.notes.join(' ')).toContain('straight lines in the picture instead');
    expect(pic.exact).toBe(true);
    expect(Math.abs(w.turned_deg + 32)).toBeLessThan(3);
    expect(Math.abs(w.from_above_deg - 18)).toBeLessThan(3);
    // and a drawing with the right sizes lands on the picture
    expect((await run('draw_sides', { sides: THING })).d.against_the_picture.overlap_percent).toBeGreaterThan(94);
  });

  it('stays an estimate where the object has no straight lines', async () => {
    const round = photo({ front: [{ part: 'ball', circle: [0, 60, 120] }], left: [{ part: 'ball', circle: [0, 60, 120] }], top: [{ part: 'ball', circle: [0, 0, 120] }] });
    const { pic, run } = assistant(round);
    await run('match_camera', { image: 1, turn: [-20, 15], height_mm: 120 });
    expect(pic.exact).toBeFalsy();
    expect(cameraWords(pic.camera!).turned_deg).toBeCloseTo(-20, 0);
  });
});

describe('a drawing put on its picture', () => {
  const known = () => { const pic = photo(THING); pic.camera = cam; pic.exact = pic.marked = pic.cornered = true; return assistant(pic); };

  it('moves and sizes a part that is out of place, and never turns the camera', async () => {
    const { ctx, pic, run } = known();
    const wrong = structuredClone(THING);
    // the post drawn 25 mm too far right and much too thin
    wrong.front[0].rect = [12, 0, 34, 70]; wrong.top[0].rect = [12, -12, 34, 12];
    const { d } = await run('draw_sides', { sides: wrong }), now = ctx.sides!.now!;
    const post = box(now.shapes, 'front', 'post');
    expect(Math.abs(post[0] + 20)).toBeLessThan(4);
    expect(Math.abs(post[2] - 15)).toBeLessThan(4);
    // the other sides follow it
    expect(box(now.shapes, 'top', 'post')[0]).toBeCloseTo(post[0], 0);
    expect(d.against_the_picture.put_on_the_picture.parts_moved.join(' ')).toContain('post');
    expect(d.against_the_picture.overlap_percent).toBeGreaterThan(95);
    expect(pic.camera!.toward).toEqual(cam.toward);
  });

  it('takes an outline from the picture when it was drawn as a plain box', async () => {
    const { ctx, run } = known();
    const plain = structuredClone(THING);
    plain.front[2] = { part: 'cap', rect: [20, 105, 90, 132], color: '#8a5a3a' };
    const { d } = await run('draw_sides', { sides: plain });
    expect(d.against_the_picture.put_on_the_picture.outlines_taken_from_picture).toContain('cap');
    const ring = ctx.sides!.now!.shapes.front!.find((s) => s.part === 'cap')!.rings[0];
    const top = ring.filter((q) => q[1] > 126).map((q) => q[0]);
    // sloped at both ends, as in the picture
    expect(Math.min(...top)).toBeGreaterThan(29);
    expect(Math.max(...top)).toBeLessThan(77);
  });

  it('names a dark slot that was left out, with its outline ready to cut', async () => {
    const { ctx, run } = known();
    const shut = structuredClone(THING);
    delete shut.front[1].holes;
    const { d, o } = await run('draw_sides', { sides: shut });
    expect(d.against_the_picture.dark_patches_that_are_not_drawn.body).toContain('@body_opening_1');
    expect(o.answers).toBeUndefined();
    const again = await run('draw_sides', { sides: { front: [{ ...shut.front[1], holes: [{ points: '@body_opening_1' }] }] } });
    expect(again.d.against_the_picture.dark_patches_that_are_not_drawn).toBeUndefined();
    const hole = ctx.sides!.now!.shapes.front!.find((s) => s.part === 'body')!.rings[1];
    expect(Math.abs(Math.min(...hole.map((q) => q[0])) + 70)).toBeLessThan(5);
    expect(again.o.answers).toHaveLength(2);
  });

  it('does not show the user a drawing with a main part that does not fit, though the whole overlaps well', async () => {
    const { run } = known();
    // one sloped cap drawn as two pegs: no moving, sizing or tracing makes that right
    const wrong = structuredClone(THING), peg = (a: number) => ({ part: 'cap', rect: [a, 105, a + 14, 132], color: '#8a5a3a' });
    wrong.front.splice(2, 1, peg(24), peg(70));
    const { d, o } = await run('draw_sides', { sides: wrong });
    expect(o.answers).toBeUndefined();
    expect(d.against_the_picture.overlap_percent).toBeGreaterThan(85);
    expect(d.against_the_picture.parts_that_do_not_fit).toEqual([expect.stringMatching(/^cap: only \d+% of its edge/)]);
    expect(d.next).toContain('has not been shown');
  });

  it('does not accept a drawing over an angle that is only an estimate', async () => {
    const { ctx, pic, run } = assistant(photo(THING));
    pic.camera = cam; pic.exact = false; pic.cornered = true;
    const { d, o } = await run('draw_sides', { sides: THING });
    expect(o.answers).toBeUndefined();
    expect(d.next).toContain('match_camera');
    // when the assistant leaves it at that, the user still gets it put on the picture, with a warning
    const { showAsItIs } = await import('../src/ai/sides-tool'), shown = await showAsItIs(ctx);
    expect(shown!.answers).toHaveLength(2);
    expect(ctx.sides!.now!.ready).toBe(true);
  });
});
