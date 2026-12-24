import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { axesFor, drawModel, project, type PhotoCamera } from '../src/ai/camera';
import { madePicture, type PictureRef } from '../src/ai/picture';
import { SIDES, checkSides, mergeShapes, pictureOfSide, placeAdded, readShapes, roughSolid, saySides, sizeOf, type SideShapes } from '../src/ai/sides';
import type { Vec3 } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const read = (sides: Record<string, unknown[]>, vars: Record<string, number> = {}): SideShapes =>
  Object.fromEntries(Object.entries(sides).map(([s, l]) => [s, readShapes(l as any, s as any, vars, {})]));

/** A mug: a round body with a handle on the right, drawn from the front, the right and above. */
const MUG = {
  front: [{ part: 'handle', rect: [38, 25, 62, 75], round: 8, holes: [{ rect: [38, 34, 53, 66] }] }, { part: 'body', rect: [-40, 0, 40, 100], seen: true }],
  right: [{ part: 'body', rect: [-40, 0, 40, 100] }, { part: 'handle', rect: [-5, 25, 5, 75] }],
  top: [{ part: 'handle', rect: [38, -5, 62, 5] }, { part: 'body', circle: [0, 0, 80] }],
};

describe('the drawn sides of an object', () => {
  it('reads shapes in named sizes, with openings, mirror images, bars and seams', () => {
    const [box, twin, bar, seam, soft] = readShapes([
      { part: 'foot', rect: ['W/2 - 10', 0, 'W/2', 12], mirror: true },
      { part: 'wire', line: [[0, 0], [0, 40], [30, 40]], width: 4 },
      { part: 'foot', line: [[-5, 6], [5, 6]] },
      { part: 'blob', points: [[0, 0], [20, 0], [20, 20], [0, 20]], smooth: true, color: '#AA3311' },
    ], 'front', { W: 60 }, {});
    expect(box.rings[0].map((q) => q[0]).sort((a, b) => a - b)).toEqual([20, 20, 30, 30]);
    expect(twin.mirrored).toBe(true);
    expect(Math.max(...twin.rings[0].map((q) => q[0]))).toBe(-20);
    expect(Math.max(...bar.rings[0].map((q) => q[0]))).toBeCloseTo(32, 1);
    expect(Math.min(...bar.rings[0].map((q) => q[1]))).toBeCloseTo(-2, 1);
    expect(seam.seam).toHaveLength(2);
    expect(seam.rings).toHaveLength(0);
    expect(soft.rings[0].length).toBeGreaterThan(12);
    expect(soft.color).toBe('#aa3311');
    expect(soft.seen).toBe(false);
  });

  it('says plainly what is wrong with a shape', () => {
    expect(() => readShapes([{ part: 'lid', rect: ['H', 0, 10, 10] }], 'top', {}, {})).toThrow(/top, shape 1 \(lid\), rect/);
    expect(() => readShapes([{ part: 'lid', points: '@front_lid' }], 'top', {}, {})).toThrow(/no saved outline "@front_lid"/);
    expect(() => readShapes([{ part: 'lid' }], 'top', {}, {})).toThrow(/needs one of rect, circle, points or line/);
  });

  it('checks that each part is the same size from every side', () => {
    const good = checkSides(read(MUG));
    expect(good).toEqual({ disagree: [], open: [] });
    const bad = checkSides(read({ ...MUG, right: [{ part: 'body', rect: [-40, 0, 40, 120] }, { part: 'handle', rect: [-5, 25, 5, 75] }] }));
    expect(bad.disagree).toHaveLength(1);
    expect(bad.disagree[0]).toBe('body: z runs from 0 to 100 seen from the front, but from 0 to 120 seen from the side.');
    const flat = checkSides(read({ front: MUG.front }));
    expect(flat.open).toEqual(['handle (its depth)', 'body (its depth)']);
  });

  it('joins the sides into a solid with the right size, place and turn', () => {
    const rough = roughSolid(read(MUG));
    expect([...rough.names].sort()).toEqual(['body', 'handle']);
    const at = (name: string) => {
      const P = rough.meshes[rough.names.indexOf(name)].positions, lo = [9e9, 9e9, 9e9], hi = [-9e9, -9e9, -9e9];
      for (let i = 0; i < P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], P[i]); hi[i % 3] = Math.max(hi[i % 3], P[i]); }
      return [...lo, ...hi].map((v) => Math.round(v));
    };
    expect(at('body')).toEqual([-40, -40, 0, 40, 40, 100]);
    expect(at('handle')).toEqual([38, -5, 25, 62, 5, 75]);
    // a shape off to one side in y must land there, not mirrored
    const wedge = roughSolid(read({ front: [{ part: 'w', rect: [0, 0, 10, 10] }], right: [{ part: 'w', rect: [20, 0, 30, 10] }] }));
    const P = wedge.meshes[0].positions;
    expect(Math.min(...Array.from(P).filter((_, i) => i % 3 === 1))).toBeCloseTo(20, 3);
  });

  it('turns each side into a picture whose camera reads true mm', () => {
    const all = read({ ...MUG, back: [{ part: 'body', rect: [-40, 0, 40, 100] }, { part: 'badge', rect: [10, 20, 30, 40], color: '#ff0000' }], left: MUG.right, bottom: MUG.top });
    for (const side of SIDES) {
      const p = pictureOfSide(side, all[side]!)!;
      expect(p.camera.width).toBe(p.px.width);
      // the subject's edges are where the camera says the shapes are
      let x0 = 9e9, x1 = -9e9, y0 = 9e9, y1 = -9e9;
      p.mask.data.forEach((v, i) => { if (!v) return; const x = i % p.px.width, y = Math.floor(i / p.px.width); x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); });
      const size = sizeOf(all).map((s) => [s!.lo, s!.hi]);
      const corners = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => project(p.camera, [size[0][side === 'back' ? 0 : i], size[1][j], size[2][k]] as Vec3))));
      if (side !== 'back' && side !== 'left') expect(Math.abs(Math.min(...corners.map((c) => c[0])) - x0)).toBeLessThan(2);
      expect(Math.abs(Math.min(...corners.map((c) => c[1])) - y0)).toBeLessThan(2);
      expect(Math.abs(Math.max(...corners.map((c) => c[1])) - y1)).toBeLessThan(2);
    }
    // from behind, +x is on the left: the badge at x 10 to 30 shows left of the middle
    const back = pictureOfSide('back', all.back!)!, mid = project(back.camera, [20, 0, 30]);
    const i = Math.floor(mid[1]) * back.px.width + Math.floor(mid[0]);
    expect(mid[0]).toBeLessThan(back.px.width / 2);
    expect([...back.px.data.slice(4 * i, 4 * i + 3)]).toEqual([255, 0, 0]);
  });

  it('changes only the parts drawn again', () => {
    const old = readShapes(MUG.front as any, 'front', {}, {});
    const now = mergeShapes(old, readShapes([{ part: 'handle', rect: [38, 30, 58, 70] }, { part: 'logo', circle: [0, 50, 20] }], 'front', {}, {}));
    expect(now.map((s) => s.part)).toEqual(['handle', 'body', 'logo']);
    expect(Math.max(...now[0].rings[0].map((q) => q[0]))).toBe(58);
  });
});

it('puts a part added later where it belongs in the pile', () => {
  const all = read({ ...MUG, front: [...MUG.front, { part: 'foot', rect: [-20, -4, 20, 2] }], top: [...MUG.top, { part: 'foot', circle: [0, 0, 40] }], bottom: [{ part: 'body', circle: [0, 0, 80] }, { part: 'foot', circle: [0, 0, 40] }] });
  // from above the foot is under the body, from below it is on it
  expect(placeAdded(all, 'top', new Set(['foot'])).map((s) => s.part)).toEqual(['foot', 'handle', 'body']);
  expect(placeAdded(all, 'bottom', new Set(['foot'])).map((s) => s.part)).toEqual(['body', 'foot']);
});

const cam: PhotoCamera = { ...axesFor(35, 22), centre: [0, 0, 50], u: 300, v: 240, s: 2.4, k: 0.0012, cx: 300, cy: 225, width: 600, height: 450 };

/** A photo of the mug (drawn from its rough solid), and an assistant's context that can take more pictures. */
function photographed() {
  const store = new Store(), engine = new GeometryEngine();
  const rough = roughSolid(read(MUG)), v = drawModel(rough.meshes, cam, 600, 450), data = new Uint8ClampedArray(4 * 600 * 450);
  for (let i = 0; i < 600 * 450; i++) { const c = v.id[i] < 0 ? 250 : 60 + 110 * Math.max(0, 0.4 * v.normal[3 * i] + 0.7 * v.normal[3 * i + 1]); data.set([c, c, c, 255], 4 * i); }
  const pics: PictureRef[] = [madePicture('mug.jpg', { data, width: 600, height: 450 }, { camera: cam, exact: true })];
  const ctx = {
    store, engine, images: false, sides: { now: null }, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')),
    pictures: () => pics, addPicture: (ref: PictureRef, instead?: number) => { if (instead) { pics[instead - 1] = ref; return instead; } return pics.push(ref); },
  } as unknown as ToolContext;
  const run = async (t: string, i: Record<string, unknown>) => {
    const o = await executeTool(ctx, t, i), text = typeof o.content === 'string' ? o.content : JSON.stringify(o.content);
    let d: any = null; try { d = JSON.parse(text); } catch { /* words */ }
    return { d, text, o };
  };
  return { store, ctx, pics, run };
}
const CUP = { model: 'mug', parts: [{ ref: 'body', shape: 'cylinder', from: [0, 0, 0], to: [0, 0, 100], diameter: 80 }] };

describe('draw_sides', () => {
  it('holds the drawing up to the picture, and gives each side a number', async () => {
    const { ctx, pics, run } = photographed();
    const { d, o } = await run('draw_sides', { sides: MUG });
    expect(o.isError).toBeFalsy();
    expect(d.against_the_picture.overlap_percent).toBeGreaterThan(95);
    expect(d.size_mm).toEqual([102, 80, 100]);
    expect(d.not_drawn).toEqual([expect.stringMatching(/^back/)]);
    expect(pics).toHaveLength(4);
    expect(pics.slice(1).every((p) => p.drawn && p.exact)).toBe(true);
    expect(o.answers?.map((a) => a.label)).toEqual(['Build from these', 'Change something']);
    // drawn again, it keeps its number, and a wrong depth is seen in the picture
    const again = await run('draw_sides', { sides: { right: [{ part: 'body', rect: [-70, 0, 70, 100] }] } });
    expect(pics).toHaveLength(4);
    expect(again.d.does_not_add_up[0]).toContain('body: y runs from -70 to 70 seen from the side, but from -40 to 40 seen from above');
    expect(ctx.sides!.now!.pictures).toEqual({ front: 2, right: 3, top: 4 });
  });

  it('builds nothing until the user has looked, but still measures', async () => {
    const { store, ctx, run } = photographed();
    await run('draw_sides', { sides: MUG });
    const held = await run('build_model', CUP);
    expect(held.o.isError).toBe(true);
    expect(held.text).toContain('has not checked the sides');
    expect(store.doc.order).toHaveLength(0);
    expect((await run('look_at_picture', { image: 1 })).text).not.toContain('has not checked');
    ctx.sides!.now!.waiting = false;
    expect((await run('build_model', CUP)).o.isError).toBeFalsy();
    // told to go straight on, it does not wait
    await run('draw_sides', { sides: MUG, ask: false });
    expect(ctx.sides!.now!.waiting).toBe(false);
  });

  it('still means the user\'s own picture when none is named, and uses the drawn outlines in a build', async () => {
    const { store, ctx, run } = photographed();
    await run('draw_sides', { sides: MUG, ask: false });
    await run('build_model', { model: 'mug', parts: [...CUP.parts, { ref: 'handle', shape: 'extrude', points: '@front_handle', plane: 'front', span: [-5, 5] }] });
    expect(Object.keys(store.doc.outlines ?? {})).toEqual(['front_handle']);
    const real = await run('compare_with_image', {});
    expect(real.d.picture).toBe(1);
    expect(real.d.drawn).toBeUndefined();
    const side = await run('compare_with_image', { image: ctx.sides!.now!.pictures.right });
    expect(side.d.drawn).toBeDefined();
    expect(side.d.overlap_percent).toBeGreaterThan(90);
  });

  it('refuses a side that completes another drawn side, and tells an empty drawing', async () => {
    const { run } = photographed();
    expect((await run('draw_sides', {})).text).toContain('Nothing is drawn yet');
    await run('draw_sides', { sides: MUG });
    expect((await run('draw_sides', { image: 2, sides: MUG })).text).toContain('is a side you drew');
  });

  it('marks as measured only what lies on a line of the picture, whatever it is told', async () => {
    const { ctx, run } = photographed();
    // a badge that is not there, said to be measured
    const { d } = await run('draw_sides', { sides: { ...MUG, front: [...MUG.front, { part: 'badge', rect: [-20, 30, 5, 60], seen: true }] } });
    const front = ctx.sides!.now!.shapes.front!;
    expect(front.map((s) => [s.part, s.seen])).toEqual([['handle', true], ['body', true], ['badge', false]]);
    expect(front[2].checked![0].some(Boolean)).toBe(false);
    expect(d.against_the_picture.not_where_the_picture_has_lines[0]).toContain('badge (front)');
    // with no camera there is nothing to check against
    const other = photographed();
    delete other.pics[0].camera;
    await other.run('draw_sides', { sides: MUG });
    expect(other.ctx.sides!.now!.shapes.front!.some((s) => s.seen)).toBe(false);
    expect(other.ctx.sides!.now!.ready).toBe(false);
  });

  it('moves the camera over a drawing that only lies in the wrong place', async () => {
    const { pics, run } = photographed();
    pics[0].camera = { ...cam, u: cam.u + 40, v: cam.v - 25 };
    const { d } = await run('draw_sides', { sides: MUG });
    expect(d.against_the_picture.put_on_the_picture.overlap_as_drawn_percent).toBeLessThan(75);
    expect(d.against_the_picture.put_on_the_picture.all_of_it).toContain('too far to the right');
    // moved, never turned
    expect(pics[0].camera!.toward).toEqual(cam.toward);
    expect(d.against_the_picture.overlap_percent).toBeGreaterThan(95);
  });

  it('takes the end view from the end the picture shows', async () => {
    const { ctx, run } = photographed();
    // the camera sees the right end; the end view is given as the left one
    const { d } = await run('draw_sides', { sides: { front: MUG.front, left: MUG.right, top: MUG.top } });
    expect(Object.keys(ctx.sides!.now!.shapes).sort()).toEqual(['front', 'right', 'top']);
    expect(d.seen_from).toContain('the right');
    expect(d.not_drawn).toEqual([expect.stringMatching(/^back/)]);
  });

  it('gives up holding a drawing back after four tries', async () => {
    const { ctx, run } = photographed(), tall = { front: [{ part: 'body', rect: [-40, 0, 40, 190] }], right: [{ part: 'body', rect: [-40, 0, 40, 190] }], top: MUG.top };
    for (let i = 1; i <= 4; i++) {
      const { o, d } = await run('draw_sides', { sides: tall });
      expect(o.answers?.length).toBe(i < 4 ? undefined : 2);
      expect(d.next).toContain(i < 4 ? `drawing ${i} of 4` : 'with a warning that it does not line up well');
    }
    expect(ctx.sides!.now!.overlap).toBeLessThan(85);
  });

  it('finds the openings of the drawing that a build left out', async () => {
    const { run } = photographed();
    await run('draw_sides', { sides: MUG, ask: false });
    const handle = { ref: 'handle', shape: 'extrude', points: '@front_handle', plane: 'front', span: [-5, 5] };
    const shut = await run('build_model', { model: 'mug', parts: [...CUP.parts, { ...handle, holes: [] }] });
    expect(shut.d.openings_missing).toEqual([expect.stringMatching(/^handle, front: the opening at x 38 to 53, z 34 to 66/)]);
    const open = await run('build_model', { model: 'mug', parts: [handle], remove: ['handle'] });
    expect(open.d.openings_missing).toBeUndefined();
  });

  it('points out a plain box where the picture shows an octagon', async () => {
    const { ctx, pics, run } = photographed();
    const bar = (points: number[][]) => ({ front: [{ part: 'bar', rect: [-80, 30, 80, 70] }], right: [{ part: 'bar', points }], top: [{ part: 'bar', rect: [-80, -20, 80, 20] }] });
    const eight = bar([[-8, 30], [8, 30], [20, 42], [20, 58], [8, 70], [-8, 70], [-20, 58], [-20, 42]]), view = { ...cam, ...axesFor(-25, 18) };
    const v = drawModel(roughSolid(read(eight)).meshes, view, 600, 450), data = new Uint8ClampedArray(4 * 600 * 450);
    for (let i = 0; i < 600 * 450; i++) { const c = v.id[i] < 0 ? 250 : 60 + 110 * Math.max(0, 0.4 * v.normal[3 * i] + 0.7 * v.normal[3 * i + 1]); data.set([c, c, c, 255], 4 * i); }
    pics[0] = madePicture('bar.jpg', { data, width: 600, height: 450 }, { camera: view, exact: true });
    const box = await run('draw_sides', { sides: bar([[-20, 30], [20, 30], [20, 70], [-20, 70]]) });
    expect(box.d.too_plain[0]).toContain('bar is a plain box from every side, but the picture shows');
    expect(ctx.sides!.now!.ready).toBe(false);
    expect((await run('draw_sides', { sides: { left: eight.right } })).d.too_plain).toBeUndefined();
    expect(ctx.sides!.now!.ready).toBe(true);
  });

  it('can be said again in words for a later message', async () => {
    const { ctx, run } = photographed();
    await run('draw_sides', { sides: MUG });
    const text = saySides(ctx.sides!.now!);
    expect(text).toContain('front (picture 2), as [x, z], far to near: handle (measured, @front_handle): x 38 to 62, z 25 to 75');
    expect(text).toContain('handle (guessed, @right_handle)');
    expect(text).toContain('body (measured, @front_body): x -40 to 40, z 0 to 100');
    expect(saySides(ctx.sides!.now!, 120).length).toBeLessThanOrEqual(120);
  });
});
