import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { axesFor, drawModel, type PhotoCamera } from '../src/ai/camera';
import { readShapes, roughSolid, SIDES, type SideShapes } from '../src/ai/sides';
import { drawnOut, gapOn, jointsOf, neck, shared, spoilt, strain, outlineOn } from '../src/ai/sides-join';
import { drawCut, readCut } from '../src/ai/sides-section';
import { withoutSteps } from '../src/ai/sides-snap';
import { plainShape } from '../src/ai/sides-trace';
import { madePicture, type PictureRef } from '../src/ai/picture';
import type { Vec2 } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const cam: PhotoCamera = { ...axesFor(-32, 18), centre: [0, 0, 60], u: 320, v: 250, s: 2.1, k: 0.0011, cx: 320, cy: 240, width: 640, height: 480 };
type Sides = Record<string, Array<Record<string, unknown>>>;
const read = (sides: Sides) => { const out: SideShapes = {}; for (const s of SIDES) if (sides[s]) out[s] = readShapes(sides[s] as any, s, {}, {}); return out; };

/** A body in two halves that meet, a post under one of them, and a dark knob on the face. */
const THING: Sides = {
  front: [
    { part: 'post', rect: [30, 0, 60, 62], color: '#707478' },
    { part: 'nose', rect: [-95, 62, -20, 100], color: '#c8c8c8' },
    { part: 'body', rect: [-20, 60, 95, 108], color: '#a9b4c0' },
    { part: 'knob', circle: [10, 88, 13], color: '#1e1e20' },
  ],
  left: [{ part: 'post', rect: [-12, 0, 12, 62] }, { part: 'nose', rect: [-17, 62, 17, 100] }, { part: 'body', rect: [-20, 60, 20, 108] }, { part: 'knob', rect: [-32, 81.5, -20, 94.5] }],
  top: [{ part: 'post', rect: [30, -12, 60, 12] }, { part: 'nose', rect: [-95, -17, -20, 17] }, { part: 'body', rect: [-20, -20, 95, 20] }, { part: 'knob', rect: [3.5, -32, 16.5, -20] }],
};
const COLOURS: Record<string, number[]> = { post: [112, 116, 120], nose: [205, 205, 205], body: [165, 176, 188], knob: [30, 30, 32], rib: [140, 150, 162], pin: [140, 150, 162] };

function photo(sides: Sides): PictureRef {
  const rough = roughSolid(read(sides)), v = drawModel(rough.meshes, cam, cam.width, cam.height), data = new Uint8ClampedArray(4 * cam.width * cam.height);
  for (let i = 0; i < cam.width * cam.height; i++) {
    const at = v.id[i] < 0 ? null : rough.names[v.id[i]].split(' ')[0];
    const lit = 0.55 + 0.45 * Math.max(0, 0.3 * v.normal[3 * i] + 0.55 * v.normal[3 * i + 1] + 0.4 * v.normal[3 * i + 2]);
    const c = !at ? [245, 245, 245] : COLOURS[at].map((q) => q * lit);
    data.set([c[0], c[1], c[2], 255], 4 * i);
  }
  return madePicture('thing.jpg', { data, width: cam.width, height: cam.height }, { camera: cam, exact: true, marked: true, cornered: true } as any);
}
function assistant(pic: PictureRef) {
  pic.camera = cam; pic.exact = pic.marked = pic.cornered = true;
  const pics = [pic], ctx = {
    store: new Store(), engine: new GeometryEngine(), images: false, sides: { now: null }, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')),
    pictures: () => pics, addPicture: (ref: PictureRef, instead?: number) => { if (instead) { pics[instead - 1] = ref; return instead; } return pics.push(ref); },
  } as unknown as ToolContext;
  const run = async (t: string, i: Record<string, unknown>) => {
    const o = await executeTool(ctx, t, i), text = typeof o.content === 'string' ? o.content : JSON.stringify(o.content);
    let d: any = null; try { d = JSON.parse(text); } catch { /* words */ }
    return { d, text, o };
  };
  return { ctx, run };
}
const box = (all: SideShapes, part: string) => { const q = all.front!.filter((s) => s.part === part).flatMap((s) => s.rings[0]); return [Math.min(...q.map((v) => v[0])), Math.min(...q.map((v) => v[1])), Math.max(...q.map((v) => v[0])), Math.max(...q.map((v) => v[1]))]; };
const rect = (a: number, b: number, c: number, d: number): Vec2[] => [[a, b], [c, b], [c, d], [a, d]];

describe('parts that touch', () => {
  it('are found, with what sits on the face of what', () => {
    const j = jointsOf(read(THING), 'front', 190);
    expect(j.map((q) => `${q.part}-${q.to}${q.on === null ? '' : ' on'}`).sort()).toEqual(['knob-body on', 'nose-body', 'post-body']);
    // one behind the other with air between them does not touch
    const behind = structuredClone(THING);
    behind.left[0].rect = [40, 0, 60, 62]; behind.top[0].rect = [30, 40, 60, 60];
    expect(jointsOf(read(behind), 'front', 190).some((q) => q.part === 'post')).toBe(false);
  });

  it('an end is drawn out to meet its neighbour, in the shape of it, and a thin part keeps its thickness', () => {
    const out = drawnOut(rect(0, 0, 50, 20), [[[60, -10], [90, -10], [90, 30], [64, 30]]], 100)!;
    expect(Math.min(...[0, 1].map((k) => Math.abs(Math.max(...out.filter((p) => (k ? p[1] > 10 : p[1] < 10)).map((p) => p[0])) - (k ? 63 : 61))))).toBeLessThan(0.6);
    expect(Math.min(...out.map((p) => p[0]))).toBe(0);
    const strip = drawnOut(rect(0, 0, 80, 4), [rect(0, 9, 80, 40)], 100)!;
    expect(Math.min(...strip.map((p) => p[1]))).toBe(0);
    expect(Math.max(...strip.map((p) => p[1]))).toBeCloseTo(9, 1);
  });

  it('share one edge instead of two lines beside each other', () => {
    expect(shared([[0, 0], [49.4, 0.2], [50.6, 20.3], [0, 20]], [rect(50, -10, 90, 40)], 1).map((p) => p.map((v) => Math.round(100 * v) / 100))).toEqual([[0, 0], [50, 0.2], [50, 20.3], [0, 20]]);
  });

  it('an outline that folds or pinches is not taken', () => {
    expect(neck([[0, 0], [30, 0], [0, 20], [30, 20]])).toBe(0);
    expect(neck(rect(0, 0, 60, 10))).toBeCloseTo(10, 5);
    const pinched: Vec2[] = [[0, 0], [30, 9.9], [60, 0], [60, 20], [30, 10.1], [0, 20]];
    expect(neck(pinched)).toBeLessThan(0.3);
    expect(spoilt(pinched, rect(0, 0, 60, 20), 100)).toBe(true);
    expect(spoilt(rect(0, 0, 60, 18), rect(0, 0, 60, 20), 100)).toBe(false);
  });

  it('still touch when each has been put where the picture shows it', async () => {
    const { ctx, run } = assistant(photo(THING)), wrong = structuredClone(THING);
    // the halves meet 14 mm too far right, and the post is too short and beside its place
    wrong.front[1].rect = [-88, 62, -6, 100]; wrong.front[2].rect = [-6, 60, 88, 108]; wrong.front[0].rect = [40, 6, 74, 60];
    wrong.top[1].rect = [-88, -17, -6, 17]; wrong.top[2].rect = [-6, -20, 88, 20]; wrong.top[0].rect = [40, -12, 74, 12]; wrong.left[0].rect = [-12, 6, 12, 60];
    const { d } = await run('draw_sides', { sides: wrong }), now = ctx.sides!.now!.shapes;
    expect(d.against_the_picture.overlap_percent).toBeGreaterThan(95);
    for (const j of jointsOf(read(wrong), 'front', 190).filter((q) => q.on === null)) expect(gapOn(now, 'front', j.part, j.to).d).toBeLessThan(0.6);
    expect(Math.abs(box(now, 'nose')[2] + 20)).toBeLessThan(4);
  });
});

describe('a small part on the face of another', () => {
  it('is found by itself, and stays on what it is fixed to', async () => {
    const { ctx, run } = assistant(photo(THING)), wrong = structuredClone(THING);
    wrong.front[3].circle = [19, 80, 13]; wrong.left[3].rect = [-32, 73.5, -20, 86.5]; wrong.top[3].rect = [12.5, -32, 25.5, -20];
    const { d } = await run('draw_sides', { sides: wrong }), now = ctx.sides!.now!, k = box(now.shapes, 'knob');
    expect(Math.hypot((k[0] + k[2]) / 2 - 10, (k[1] + k[3]) / 2 - 88)).toBeLessThan(2.5);
    const on = jointsOf(read(THING), 'front', 190).find((q) => q.part === 'knob')!;
    expect(strain(on, outlineOn(now.shapes, 'front', 'knob'), outlineOn(now.shapes, 'front', 'body'))).toBeLessThan(0.6);
    expect(d.against_the_picture.small_parts_not_clearly_found).toBeUndefined();
    expect(now.unsure).toEqual([]);
  });

  it('is pointed out when the picture does not show it, once, and then on the sheet', async () => {
    const bare = structuredClone(THING);
    for (const s of ['front', 'left', 'top']) bare[s] = bare[s].filter((q) => q.part !== 'knob');
    const { ctx, run } = assistant(photo(bare)), { d, o } = await run('draw_sides', { sides: THING });
    expect(d.against_the_picture.small_parts_not_clearly_found.list[0]).toMatch(/^knob \(drawn on body\): .*region \[\d+,\d+,\d+,\d+\]/);
    expect(d.next).toContain('small parts that the picture does not clearly show where they are drawn: knob');
    expect(o.answers).toBeUndefined();
    await run('draw_sides', {});
    expect(ctx.sides!.now!.ready).toBe(true);
    expect(ctx.sides!.now!.unsure).toEqual(['knob']);
  });
});

describe('clean shapes', () => {
  it('loses the steps of tracing and keeps its corners', () => {
    const out = withoutSteps([[0, 0], [40, 0], [40, 0.8], [80, 0.8], [80, 30], [0, 30]], 2);
    expect(out.length).toBeLessThanOrEqual(5);
    expect(Math.max(...out.map((p) => p[0])) - Math.min(...out.map((p) => p[0]))).toBeCloseTo(80, 0);
  });

  it('reads a box with cut corners and draws it again', () => {
    const eight: Vec2[] = [[-8, 0], [8, 0], [20, 6], [20, 25], [10, 40], [-10, 40], [-20, 25], [-20, 6]], cut = readCut(eight)!;
    expect(cut.box).toEqual([-20, 0, 20, 40]);
    expect([...drawCut(cut)].map((p) => p.join()).sort()).toEqual([...eight].map((p) => p.join()).sort());
    expect(readCut(rect(0, 0, 9, 9))).toBeNull();
  });

  it('reads a slanted slot as a slot with round ends', () => {
    const w = 120, a = 0.4, px: number[] = [];
    for (let y = 0; y < 90; y++) for (let x = 0; x < w; x++) { const dx = x + 0.5 - 60, dy = y + 0.5 - 45, u = Math.cos(a) * dx + Math.sin(a) * dy, v = -Math.sin(a) * dx + Math.cos(a) * dy; if (Math.hypot(Math.max(0, Math.abs(u) - 20), v) < 9) px.push(y * w + x); }
    const ring = plainShape(px, w)!, u = ring.map(([x, y]) => Math.cos(a) * (x - 60) + Math.sin(a) * (y - 45)), v = ring.map(([x, y]) => -Math.sin(a) * (x - 60) + Math.cos(a) * (y - 45));
    expect(Math.max(...u)).toBeCloseTo(29, 0);
    expect(Math.max(...v)).toBeCloseTo(9, 0);
  });
});

describe('the finished model', () => {
  const box3 = (ref: string, from: number[], to: number[]) => ({ ref, shape: 'box', from, to });
  const whole = [box3('post', [30, -12, 0], [60, 12, 61]), box3('nose', [-95, -17, 62], [-20, 17, 100]), box3('body', [-20, -20, 60], [95, 20, 108]), { ref: 'knob', shape: 'cylinder', from: [10, -20, 88], to: [10, -32, 88], diameter: 13 }];

  it('is told of parts that stand apart though they touch in the drawing, and does not pass with them', async () => {
    const { run } = assistant(photo(THING));
    await run('draw_sides', { sides: THING, ask: false });
    const bad = structuredClone(whole);
    bad[1] = box3('nose', [-95, -17, 62], [-26, 17, 100]);
    const { d, o } = await run('build_model', { model: 'thing', parts: bad });
    expect(d.gaps_to_close).toEqual([expect.stringMatching(/^nose and body touch in the drawing, but in the model there is a gap of 6 mm between them \(near x -2\d/)]);
    expect(o.summary).toContain('to put right');
    const c = await run('compare_with_image', { image: 1 });
    expect(c.d.pass).toBe(false);
    expect(c.d.gaps_to_close[0]).toContain('nose and body');
    // a sleeve from one to the other closes it, a strip along the top does not
    expect((await run('build_model', { model: 'thing', parts: [box3('strip', [-60, -5, 108], [40, 5, 112])] })).d.gaps_to_close?.[0]).toContain('nose and body');
    expect((await run('build_model', { model: 'thing', parts: [box3('sleeve', [-28, -10, 70], [-18, 10, 92])] })).d.gaps_to_close).toBeUndefined();
  });

  it('is told of a part that came out in pieces', async () => {
    const { run } = assistant(photo(THING));
    await run('draw_sides', { sides: THING, ask: false });
    const { d } = await run('build_model', { model: 'thing', parts: [...whole.slice(1), { ...box3('post', [30, -12, 0], [60, 12, 61]), cut: [{ shape: 'box', from: [20, -30, 30], to: [70, 30, 32] }] }] });
    expect(d.gaps_to_close).toEqual([expect.stringMatching(/^Post \(\w+\) is in 2 separate pieces, one near .*, 2 mm from the rest/)]);
  });

  it('is told of the details it has nothing for, with their place', async () => {
    const ribs = structuredClone(THING);
    for (let k = 0; k < 5; k++) { const x = 44 + 8 * k; ribs.front.push({ part: `rib ${k}`, rect: [x, 74, x + 4, 96] }); ribs.left.push({ part: `rib ${k}`, rect: [-24, 74, -20, 96] }); ribs.top.push({ part: `rib ${k}`, rect: [x, -24, x + 4, -20] }); }
    const { run } = assistant(photo(ribs));
    await run('build_model', { model: 'thing', parts: whole });
    const { d } = await run('compare_with_image', { image: 1 });
    expect(d.details_missing[0]).toMatch(/^A\. on Body \(\w+\): about \d+ × \d+ mm of detail round \[[56]\d,/);
    // built, there is nothing more to say
    await run('build_model', { model: 'thing', parts: [{ ref: 'rib', shape: 'box', from: ['44 + 8*i', -24, 74], to: ['48 + 8*i', -20, 96], repeat: 5 }] });
    expect((await run('compare_with_image', { image: 1 })).d.details_missing).toBeUndefined();
  });
});
