import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart } from '../src/core/doc';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { compareSilhouettes, findSubject, sideProfile, silhouette, traceOutline, type Pixels } from '../src/ai/vision';
import { fitEdge, fitProfile, fitShapes } from '../src/ai/shapefit';
import { PictureCheck } from '../src/ai/picture-check';
import { DesignAssistant } from '../src/ai/agent';
import type { PictureRef } from '../src/ai/picture';
import type { AgentEvents } from '../src/ai/types';

beforeAll(async () => { await initKernel(); });

/** A picture with soft (anti-aliased) edges, as a photo or drawing has: a dark subject wherever `inside` says. */
function picture(w: number, h: number, inside: (x: number, y: number) => boolean): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = 0;
      for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) c += inside(x + (a + 0.5) / 4, y + (b + 0.5) / 4) ? 1 : 0;
      const t = c / 16, i = (y * w + x) * 4;
      data[i] = 244 - t * 200; data[i + 1] = 242 - t * 180; data[i + 2] = 238 - t * 130; data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** A rectangle w × h centred at (cx, cy) with corners rounded by r, turned by `angle` radians. */
const rrect = (cx: number, cy: number, w: number, h: number, r: number, angle = 0) => (x: number, y: number) => {
  const c = Math.cos(-angle), s = Math.sin(-angle);
  const u = Math.abs((x - cx) * c - (y - cy) * s), v = Math.abs((x - cx) * s + (y - cy) * c);
  const dx = Math.max(0, u - (w / 2 - r)), dy = Math.max(0, v - (h / 2 - r));
  return u <= w / 2 && v <= h / 2 && dx * dx + dy * dy <= r * r;
};
const hexagon = (x: number, y: number) => {
  const a = Math.atan2(y - 200, x - 256), d = Math.hypot(x - 256, y - 200), step = Math.PI / 3;
  return d < (140 * Math.cos(step / 2)) / Math.cos((((a % step) + step) % step) - step / 2);
};
/** A rounded, lumpy outline that no simple shape matches. */
const blob = (x: number, y: number) => {
  const a = Math.atan2(y - 200, x - 256);
  return Math.hypot(x - 256, y - 200) < 120 + 25 * Math.sin(3 * a) + 10 * Math.cos(5 * a);
};
const lShape = (x: number, y: number) => (x > 100 && x < 400 && y > 250 && y < 330) || (x > 100 && x < 180 && y > 60 && y < 330);

function fit(inside: (x: number, y: number) => boolean) {
  const s = findSubject(picture(512, 400, inside));
  const edge = fitEdge(traceOutline(s.mask), { closed: true, tol: 0.35, most: 300 });
  return { edge, shapes: fitShapes(s.mask, edge) };
}

const ref = (px: Pixels, name = 'photo.jpg'): PictureRef => ({ name, width: px.width, height: px.height, pixels: async () => px });
const setup = (pics: PictureRef[]) => {
  const store = new Store();
  const engine = new GeometryEngine();
  const ctx: ToolContext = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')), pictures: () => pics };
  return { store, engine, ctx };
};

describe('following a traced edge', () => {
  it('keeps sharp corners sharp and straight sides straight', () => {
    const { edge } = fit(rrect(256, 200, 300, 160, 0));
    expect(edge.points).toHaveLength(4);
    expect(edge.corners).toHaveLength(4);
    expect(edge.straight).toBe(true);
    // the corners land on the real ones, to within a pixel
    const xs = edge.points.map((p) => p[0]).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(106, 0);
    expect(xs[3]).toBeCloseTo(406, 0);
    // an L shape has its six corners, and nothing else
    expect(fit(lShape).edge.points).toHaveLength(6);
  });

  it('follows rounded corners as curves and measures their radius', () => {
    const { edge } = fit(rrect(256, 200, 300, 160, 30));
    expect(edge.corners).toHaveLength(0);
    expect(edge.curves.length).toBe(4);
    for (const c of edge.curves) {
      expect(c.turn).toBeGreaterThan(80);
      expect(c.radius).toBeGreaterThan(26);
      expect(c.radius).toBeLessThan(36);
    }
  });

  it('keeps a turned profile\'s step sharp', () => {
    // a knob: a wide base, a step in to a narrower neck, and a dome on top
    const knob = findSubject(picture(300, 420, (x, y) => {
      const r = Math.abs(x - 150), z = 380 - y;
      if (z < 0) return false;
      if (z < 100) return r < 90;
      if (z < 220) return r < 45;
      const d = z - 220;
      return d < 60 && r < Math.sqrt(Math.max(0, 3600 - d * d)) * 0.75;
    }));
    const edge = fitEdge(sideProfile(knob.mask).points, { closed: false, tol: 0.35, most: 150 });
    // the two corners of the step, at the base's radius and the neck's
    expect(edge.corners).toHaveLength(2);
    expect(edge.corners[0][0]).toBeCloseTo(90, 0);
    expect(edge.corners[1][0]).toBeCloseTo(45, 0);
    expect(edge.corners[0][1]).toBeCloseTo(100, -1);
  });
});

describe('finding the subject', () => {
  it('keeps a light part on a light background, a thin strut, and ignores a brighter panel behind', () => {
    // a dark block with a light grey bar on its left and a stock held on by a 2 px strut on its right,
    // on a grey background with a white panel behind part of it, as a game render or product shot often has
    const w = 420, h = 240;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let c = x > 110 && x < 320 && y > 20 && y < 110 ? 252 : 238; // the panel
      if (x >= 150 && x < 260 && y >= 60 && y < 140) c = 60; // the block
      if (x >= 40 && x < 150 && y >= 75 && y < 105) c = x % 17 < 2 ? 175 : 205; // the light bar, with grooves
      if (x >= 260 && x < 330 && y >= 99 && y < 101) c = 90; // the strut
      if (x >= 330 && x < 350 && y >= 70 && y < 130) c = 90; // the stock's butt
      data[i] = data[i + 1] = data[i + 2] = c; data[i + 3] = 255;
    }
    const s = findSubject({ data, width: w, height: h });
    expect(s.box).toEqual({ x0: 40, y0: 60, x1: 350, y1: 140 });
    expect(s.holes).toHaveLength(0);
    // the strut is still there, so the stock is part of the outline
    expect(s.mask.data[100 * w + 290]).toBe(1);
    expect(s.mask.data[30 * w + 200]).toBe(0);
  });

  it('follows an outline with a single sharp corner (a teardrop)', () => {
    const tear = (x: number, y: number) => {
      const dx = x - 200, dy = y - 200;
      if (dx >= 0) return Math.hypot(dx, dy) < 80;
      return Math.abs(dy) < 80 + dx * 0.55 && dx > -145;
    };
    const { edge } = fit(tear);
    expect(edge.points.length).toBeGreaterThan(10);
    expect(edge.corners).toHaveLength(1);
    expect(edge.corners[0][0]).toBeCloseTo(55, -1);
  });
});

describe('which simple shape fits', () => {
  it('names the shape that matches, with its sizes', () => {
    expect(fit(rrect(256, 200, 300, 160, 0)).shapes.best?.shape).toBe('rectangle');
    expect(fit((x, y) => Math.hypot(x - 256, y - 200) < 140).shapes.best).toMatchObject({ shape: 'circle', r: expect.closeTo(140, 0) });
    expect(fit((x, y) => ((x - 256) / 180) ** 2 + ((y - 200) / 100) ** 2 < 1).shapes.best?.shape).toBe('ellipse');
    expect(fit(hexagon).shapes.best).toMatchObject({ shape: 'regular polygon', sides: 6 });
    const rounded = fit(rrect(256, 200, 300, 160, 30)).shapes.best!;
    expect(rounded.shape).toBe('rounded rectangle');
    expect(rounded.r).toBeCloseTo(30, 0);
    expect(rounded.w).toBeCloseTo(300, 0);
    expect(fit(rrect(256, 200, 300, 100, 50)).shapes.best?.shape).toBe('slot');
    // a turned rectangle is still a rectangle, at its angle
    const turned = fit(rrect(256, 200, 300, 160, 0, 0.3)).shapes.best!;
    expect(turned.shape).toBe('rectangle');
    expect(turned.angle).toBeCloseTo(17.2, 0);
    // straight sides with a notch: an outline of straight sides, not a rectangle
    expect(fit((x, y) => rrect(256, 200, 300, 160, 0)(x, y) && !(x > 230 && x < 282 && y < 150)).shapes.best?.shape).toBe('polygon');
  });

  it('says when nothing simple fits, instead of rounding it to a circle', () => {
    const { shapes } = fit(blob);
    expect(shapes.best).toBeNull();
    expect(shapes.all.every((f) => !f.fits || f.shape === 'polygon')).toBe(true);
    // a rounded rectangle is not a rectangle, though it is close
    const rect = fit(rrect(256, 200, 300, 160, 30)).shapes.all.find((f) => f.shape === 'rectangle')!;
    expect(rect.fits).toBe(false);
  });

  it('fits a cylinder or cone to a turned profile only when it matches', () => {
    const profileOf = (radius: (z: number) => number) => sideProfile(findSubject(picture(300, 400, (x, y) => y > 40 && y < 360 && Math.abs(x - 150) < radius(360 - y))).mask).points;
    expect(fitProfile(profileOf(() => 60)).best?.shape).toBe('cylinder');
    const cone = fitProfile(profileOf((z) => 80 - z / 8)).best!;
    expect(cone.shape).toBe('cone');
    expect(cone.bottom).toBeCloseTo(80, -1);
    expect(cone.top).toBeCloseTo(40, -1);
    // a vase bulges: neither fits
    expect(fitProfile(profileOf((z) => 40 + 25 * Math.sin((Math.PI * z) / 320))).best).toBeNull();
  });
});

describe('trace_image with the fit', () => {
  it('makes a box with rounded corners from a rounded rectangle', async () => {
    const { store, ctx } = setup([ref(picture(512, 400, rrect(256, 200, 300, 160, 30)))]);
    const res = await executeTool(ctx, 'trace_image', { width_mm: 150, create: { thickness: 4, name: 'Plate' } });
    expect(res.isError).toBe(false);
    const data = JSON.parse(res.content as string);
    expect(data.shape_fit.fits).toBe(true);
    expect(data.shape_fit.matches).toMatch(/r 1(4\.[89]|5|5\.[12]) mm rounded corners/);
    const part = store.doc.nodes[data.id] as any;
    expect(part.shape).toBe('box');
    expect(part.params.width).toBeCloseTo(150, 0);
    expect(part.params.depth).toBeCloseTo(80, 0);
    expect(part.params.corner_radius).toBeCloseTo(15, 0);
  });

  it('keeps the traced outline when nothing simple fits, and says so', async () => {
    const { store, ctx } = setup([ref(picture(512, 400, blob))]);
    const res = await executeTool(ctx, 'trace_image', { width_mm: 100, create: { thickness: 5 } });
    const data = JSON.parse(res.content as string);
    expect(data.shape_fit.fits).toBe(false);
    expect(data.shape_fit.advice).toMatch(/No simple shape matches/);
    expect((store.doc.nodes[data.id] as any).shape).toBe('extrude');
    expect(data.made.made_as).toBe('an extrude of the traced outline');
  });

  it('names a round hole and makes its outline exact', async () => {
    const { ctx } = setup([ref(picture(512, 400, (x, y) => rrect(256, 200, 300, 160, 0)(x, y) && Math.hypot(x - 180, y - 200) > 30))]);
    const data = JSON.parse((await executeTool(ctx, 'trace_image', { width_mm: 150 })).content as string);
    expect(data.hole_shapes).toHaveLength(1);
    expect(data.hole_shapes[0].shape).toBe('circle');
    expect(data.hole_shapes[0].diameter_mm).toBeCloseTo(30, 0);
    expect(data.hole_shapes[0].centre_mm[0]).toBeCloseTo(-38, 0);
    // the outside has straight sides and four sharp corners
    expect(data.features.sharp_corners).toBe(4);
  });

  it('makes a cone from a tapered profile, standing on its position', async () => {
    const { store, engine, ctx } = setup([ref(picture(300, 400, (x, y) => y > 40 && y < 360 && Math.abs(x - 150) < 80 - (360 - y) / 8))]);
    const data = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'revolve', height_mm: 160, create: { name: 'Cup' } })).content as string);
    expect(data.shape_fit.matches).toMatch(/^a cone/);
    const part = store.doc.nodes[data.id] as any;
    expect(part.shape).toBe('cone');
    const solid = engine.worldSolid(store.doc, data.id)!;
    const box = solid.boundingBox();
    solid.delete();
    expect(box.min[2]).toBeCloseTo(0, 0);
    expect(box.max[2]).toBeCloseTo(160, 0);
  });
});

describe('the stricter comparison', () => {
  /** The design: a plain plate 150 × 80 standing up, facing the front. */
  const plateDesign = (store: Store) => store.apply('add', (d) => addPart(d, { shape: 'box', params: { width: 150, depth: 4, height: 80 } }));

  it('passes a close match and finds the best view by itself', async () => {
    const { store, ctx } = setup([ref(picture(512, 400, rrect(256, 200, 300, 160, 0)))]);
    plateDesign(store);
    const data = JSON.parse((await executeTool(ctx, 'compare_with_image', {})).content as string);
    expect(data.view).toMatch(/front|back/);
    expect(data.pass).toBe(true);
    expect(data.verdict).toBe('a close match');
    expect(data.differences).toHaveLength(0);
  });

  it('names a missing opening and rounded corners, with where and how big', async () => {
    const { store, ctx } = setup([ref(picture(512, 400, (x, y) => rrect(256, 200, 300, 160, 40)(x, y) && Math.hypot(x - 340, y - 200) > 36))]);
    plateDesign(store);
    const data = JSON.parse((await executeTool(ctx, 'compare_with_image', { view: 'front' })).content as string);
    expect(data.pass).toBe(false);
    const text = data.differences.join('\n');
    expect(text).toMatch(/The picture has an opening about 3\d(\.\d)? × 3\d(\.\d)? mm at the (middle|right) .* that the design fills in/);
    expect(text).toMatch(/top-left corner the picture is rounded or cut off \(about r \d+(\.\d)? mm if round\) and the design is squarer/);
    expect(data.differences.filter((d: string) => /corner/.test(d))).toHaveLength(4);
    expect(data.differences[0]).toMatch(/^1\. /);
  });

  it('says which side sticks out and by how much', () => {
    // the picture's top half reaches 10% further right than the design's
    const P = findSubject(picture(300, 220, (x, y) => (x > 50 && x < 250 && y > 10 && y < 210) || (x > 50 && x < 270 && y > 10 && y < 110))).mask;
    const store = new Store();
    const engine = new GeometryEngine();
    const id = store.apply('add', (d) => addPart(d, { shape: 'box', params: { width: 100, depth: 10, height: 100 } }));
    const m = engine.worldSolid(store.doc, id)!;
    const mesh = m.getMesh();
    const pos = new Float32Array((mesh.vertProperties.length / mesh.numProp) * 3);
    for (let i = 0, j = 0; i < mesh.vertProperties.length; i += mesh.numProp, j += 3) pos.set(mesh.vertProperties.subarray(i, i + 3), j);
    m.delete();
    const cmp = compareSilhouettes(P, silhouette([{ positions: pos, indices: mesh.triVerts }], 'front'));
    const side = cmp.spots.find((s) => /right side/.test(s.text))!;
    expect(side.kind).toBe('picture');
    expect(side.text).toMatch(/from 5\d% to 100% of the height/);
    // both outlines are centred on their width, so the extra 20 px shows as 10 px on this side: 5 mm
    expect(side.depth_mm).toBeCloseTo(5, 0);
    expect(cmp.diff.data.some((v) => v === 1)).toBe(true);
  });
});

describe('measuring every time', () => {
  const outcome = (data: object) => ({ content: JSON.stringify(data), isError: false, summary: '' });

  it('sends the assistant back to compare after it builds from a picture', () => {
    const before = {}, after = {};
    const check = new PictureCheck(before, true);
    // nothing built: nothing to compare
    expect(check.reminder(before, true)).toBeNull();
    expect(check.reminder(after, true)).toMatch(/have not compared it since/);
    // once only, for the same design
    expect(check.reminder(after, true)).toBeNull();
    // a comparison that fails straight after is sent back once to fix
    check.ran('compare_with_image', { view: 'front' }, outcome({ pass: false, overlap_percent: 91, differences: ['1. x'] }), after);
    expect(check.reminder(after, true)).toMatch(/did not pass \(91% overlap\)/);
    // and again only while each round makes it better
    expect(check.reminder(after, true)).toBeNull();
    const better = {};
    check.ran('compare_with_image', { view: 'front' }, outcome({ pass: false, overlap_percent: 95, differences: ['1. y'] }), better);
    expect(check.reminder(better, true)).toMatch(/95% overlap/);
    check.ran('compare_with_image', { view: 'front' }, outcome({ pass: false, overlap_percent: 95.1 }), better);
    expect(check.reminder(better, true)).toBeNull();
    // a reply with no picture is left alone
    expect(new PictureCheck(before, false).reminder(after, true)).toBeNull();
    const passed = new PictureCheck(before, true);
    passed.ran('compare_with_image', {}, outcome({ pass: true, overlap_percent: 99 }), after);
    expect(passed.reminder(after, true)).toBeNull();
  });

  it('the assistant with an API key compares before it finishes', async () => {
    const sent: any[] = [];
    const replies: any[] = [
      { content: [{ type: 'tool_use', id: 't1', name: 'create_part', input: { shape: 'box', params: { width: 150, depth: 4, height: 80 } } }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Built it.' }], stop_reason: 'end_turn' },
      { content: [{ type: 'tool_use', id: 't2', name: 'compare_with_image', input: { view: 'front' } }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'It matches.' }], stop_reason: 'end_turn' },
    ];
    const client = {
      beta: {
        messages: {
          stream(params: any) {
            sent.push(structuredClone(params.messages));
            const r = replies[sent.length - 1];
            return { on() {}, finalMessage: async () => ({ ...r, usage: { input_tokens: 1, output_tokens: 1 } }) };
          },
        },
      },
    };
    const { ctx } = setup([]);
    const agent = new DesignAssistant(ctx as any, () => ({ apiKey: 'test', model: 'claude-opus-5-5', effort: 'medium' }), () => client as any);
    const img = { blob: new Blob(['x']), mediaType: 'image/jpeg' as const, base64: 'eA==', url: '', name: 'plate.png', width: 512, height: 400 };
    let text = '';
    const events: AgentEvents = { onText: (t) => { text += t; }, onProgress() {}, onStep() {}, onToolStart() {}, onToolDone() {} };
    await agent.send('Make this plate', events, new AbortController().signal, [img]);
    expect(sent).toHaveLength(4);
    // the third request carries the reminder after the first "Built it."
    const reminder = sent[2][sent[2].length - 1].content[0].text;
    expect(reminder).toMatch(/\[Kerf check\].*have not compared it since/);
    // the two parts of the reply are kept apart
    expect(text).toBe('\n\n');
  });
});
