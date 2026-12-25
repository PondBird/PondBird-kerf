import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import { axesFor, cameraWords, drawModel, project, type PhotoCamera } from '../src/ai/camera';
import { readShapes, roughSolid, spanAlong, SIDES, type SideShapes } from '../src/ai/sides';
import { isThin, slimBox } from '../src/ai/sides-thin';
import { PictureCheck } from '../src/ai/picture-check';
import { madePicture, type PictureRef } from '../src/ai/picture';

beforeAll(async () => { await initKernel(); });

const cam: PhotoCamera = { ...axesFor(-32, 18), centre: [0, 0, 60], u: 320, v: 250, s: 2.1, k: 0.0011, cx: 320, cy: 240, width: 640, height: 480 };
type Sides = Record<string, Array<Record<string, unknown>>>;
const read = (sides: Sides) => { const out: SideShapes = {}; for (const s of SIDES) if (sides[s]) out[s] = readShapes(sides[s] as any, s, {}, {}); return out; };

/** A body on a post, with an arm that ends in a slim pad leaning 12° to the right. */
const lean = (mid: number, half: number, thick: number, deg: number, low: number) => { const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t); return [[-thick, -half], [thick, -half], [thick, half], [-thick, half]].map(([a, b]) => [mid + a * c + b * s, low + b * c - a * s]); };
const made = (pad: Record<string, unknown>, deep: number, span: [number, number]): Sides => ({
  front: [
    { part: 'post', rect: [-60, 0, -25, 62], color: '#707478' },
    { part: 'body', rect: [-100, 60, 20, 108], color: '#c8c8c8' },
    { part: 'arm', rect: [20, 80, 82, 88], color: '#c8c8c8' },
    { part: 'pad', color: '#282a2e', ...pad },
  ],
  left: [{ part: 'post', rect: [-12, 0, 12, 62] }, { part: 'body', rect: [-20, 60, 20, 108] }, { part: 'arm', rect: [-4, 80, 4, 88] }, { part: 'pad', rect: [-deep / 2, span[0], deep / 2, span[1]] }],
});
const TRUE = made({ points: lean(86, 42, 5, 12, 82) }, 22, [30, 130]);
const COLOURS: Record<string, number[]> = { post: [112, 116, 120], body: [200, 200, 200], arm: [205, 205, 205], pad: [70, 72, 78], rib: [140, 150, 162] };

function photo(sides: Sides): PictureRef {
  const rough = roughSolid(read(sides)), v = drawModel(rough.meshes, cam, cam.width, cam.height), data = new Uint8ClampedArray(4 * cam.width * cam.height);
  for (let i = 0; i < cam.width * cam.height; i++) {
    const at = v.id[i] < 0 ? null : rough.names[v.id[i]].split(' ')[0];
    const lit = 0.55 + 0.45 * Math.max(0, 0.3 * v.normal[3 * i] + 0.55 * v.normal[3 * i + 1] + 0.4 * v.normal[3 * i + 2]) + (v.normal[3 * i] < -0.5 ? -0.3 : 0);
    const c = !at ? [245, 245, 245] : COLOURS[at].map((q) => q * lit);
    data.set([c[0], c[1], c[2], 255], 4 * i);
  }
  return madePicture('thing.jpg', { data, width: cam.width, height: cam.height }, {});
}
function assistant(pic: PictureRef, known = true) {
  if (known) { pic.camera = cam; pic.exact = pic.marked = pic.cornered = true; }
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

describe('a thin part', () => {
  it('is told by its outline', () => {
    const b = slimBox(lean(0, 40, 4, 12, 0) as any);
    expect(b.long).toBeCloseTo(80, 0); expect(b.short).toBeCloseTo(8, 0); expect((b.turn * 180) / Math.PI).toBeCloseTo(78, 0);
    expect(isThin([[0, 0], [30, 0], [30, 20], [0, 20]])).toBe(false);
  });

  it('gets its lean, its thickness, its depth and its place from the picture', async () => {
    // drawn upright with round corners, too thick, far too deep and a little out of place
    for (const pad of [{ rect: [78, 36, 94, 122], round: 4 }, { rect: [84, 44, 92, 118] }]) {
      const { ctx, run } = assistant(photo(TRUE));
      const { d } = await run('draw_sides', { sides: made(pad, 40, [34, 124]), ask: false });
      const now = ctx.sides!.now!.shapes, b = slimBox(now.front!.find((s) => s.part === 'pad')!.rings[0]), y = spanAlong(now, 1, 'pad')!;
      expect(Math.abs((b.turn * 180) / Math.PI - 78)).toBeLessThan(3);
      expect(Math.abs(b.long - 84)).toBeLessThan(6);
      expect(Math.abs(b.short - 10)).toBeLessThan(3.5);
      expect(Math.abs(y.hi - y.lo - 22)).toBeLessThan(5);
      expect(Math.hypot(b.at[0] - 86, b.at[1] - 82)).toBeLessThan(3);
      expect(d.against_the_picture.put_on_the_picture.parts_moved.join(' ')).toMatch(/pad: lying at 7\d° instead of 90°, 8\d × (9|1\d) mm instead of .* mm deep instead of 40/);
    }
  });

  it('that already fits is left as it was drawn', async () => {
    const { ctx, run } = assistant(photo(TRUE));
    await run('draw_sides', { sides: TRUE, ask: false });
    const b = slimBox(ctx.sides!.now!.shapes.front!.find((s) => s.part === 'pad')!.rings[0]), y = spanAlong(ctx.sides!.now!.shapes, 1, 'pad')!;
    expect(Math.abs((b.turn * 180) / Math.PI - 78)).toBeLessThan(1.5);
    expect(Math.abs(b.short - 10)).toBeLessThan(1);
    expect(Math.abs(y.hi - y.lo - 22)).toBeLessThan(1);
  });
});

describe('marked corners against the picture\'s straight lines', () => {
  const corners = [[-100, -20, 60], [20, -20, 60], [-100, -20, 108], [20, -20, 108], [-100, 20, 108], [20, 20, 108], [-100, 20, 60], [-60, -12, 0], [-25, -12, 0]];
  const px = (q: number[]) => { const p = project(cam, q as any); return [p[0], p[1]]; };

  it('do not turn the picture when the sizes given with them are wrong', async () => {
    const { pic, run } = assistant(photo(TRUE), false);
    // the depth is guessed at nearly twice what it is: these still agree with each other, from a wrong angle
    const { d } = await run('match_camera', { image: 1, points: corners.map((q) => ({ px: px(q), at: [q[0], 1.8 * q[1], q[2]] })) }), w = cameraWords(pic.camera!);
    expect(Math.abs(w.turned_deg + 32)).toBeLessThan(3);
    expect(Math.abs(w.from_above_deg - 18)).toBeLessThan(3);
    expect(d.notes.join(' ')).toContain('does not have');
    // the depth as the picture has it, in proportion to the length
    const at = d.points_at as number[][], k = (at[1][0] - at[0][0]) / 120;
    expect(Math.abs(at[4][1] - at[2][1]) / k).toBeGreaterThan(34);
    expect(Math.abs(at[4][1] - at[2][1]) / k).toBeLessThan(46);
  });

  it('that are right are kept', async () => {
    const { pic, run } = assistant(photo(TRUE), false);
    const { d } = await run('match_camera', { image: 1, points: corners.map((q) => ({ px: px(q), at: q })) }), w = cameraWords(pic.camera!);
    expect(Math.abs(w.turned_deg + 32)).toBeLessThan(1);
    expect(pic.marked).toBe(true);
    expect((d.notes ?? []).join(' ')).not.toContain('instead');
  });
});

describe('details the design has nothing for', () => {
  it('can be left out with a reason, and are not listed again', async () => {
    const ribs = structuredClone(TRUE), box = (ref: string, from: number[], to: number[]) => ({ ref, shape: 'box', from, to });
    for (let k = 0; k < 5; k++) { const x = -40 + 8 * k; ribs.front.push({ part: `rib ${k}`, rect: [x, 74, x + 4, 96], color: '#8c96a2' }); ribs.left.push({ part: `rib ${k}`, rect: [-24, 74, -20, 96] }); }
    const { run } = assistant(photo(ribs));
    const built = await run('build_model', { model: 'thing', parts: [box('post', [-60, -12, 0], [-25, 12, 60]), box('body', [-100, -20, 60], [20, 20, 108]), box('arm', [20, -4, 80], [82, 4, 88]), { ref: 'pad', shape: 'extrude', plane: 'front', points: lean(86, 42, 5, 12, 82), span: [-11, 11] }] });
    expect(built.o.isError).toBeFalsy();
    const first = await run('compare_with_image', { image: 1 });
    expect(first.d.details_missing?.length).toBeGreaterThan(0);
    const looked = await run('look_at_picture', { image: 1, details: true });
    expect(looked.d.details_missing).toEqual(first.d.details_missing);
    const letters = first.d.details_missing.map((t: string) => t[0]);
    const again = await run('compare_with_image', { image: 1, leave_out: [...letters.map((detail: string) => ({ detail, why: 'painted on, nothing to build' })), { detail: 'Z', why: 'there is no such one' }] });
    expect(again.d.details_missing ?? []).toHaveLength(0);
    expect(again.d.left_out).toHaveLength(letters.length);
    expect(again.text).toContain('no detail Z');
    expect((await run('look_at_picture', { image: 1, details: true })).o.isError).toBe(true);
  });

  it('send the assistant back while there get to be fewer', () => {
    const outcome = (missing: string[], more = {}) => ({ content: JSON.stringify({ pass: true, overlap_percent: 97, details_missing: missing, ...more }), isError: false, summary: '' });
    const check = new PictureCheck({}, true), one = {}, two = {}, three = {};
    check.ran('compare_with_image', {}, outcome(['A. ribs', 'B. screw']), one);
    // not once the design has changed since: it compares first
    expect(check.owesDetails(two)).toBe(false);
    expect(check.reminder(one, true)).toMatch(/2 details[\s\S]*A\. ribs[\s\S]*leave_out/);
    expect(check.reminder(one, true)).toBeNull();
    check.ran('compare_with_image', {}, outcome(['A. screw']), two);
    expect(check.reminder(two, true)).toMatch(/a detail/);
    // no fewer than before: it is let go
    check.ran('compare_with_image', {}, outcome(['A. screw']), three);
    expect(check.owesDetails(three)).toBe(false);
    // the list is full both times, but one of it was dealt with
    const long = new PictureCheck({}, true), full = Array.from({ length: 8 }, (_, i) => `${'ABCDEFGH'[i]}. rib`);
    long.ran('compare_with_image', {}, outcome(full, { smaller_details_not_listed: 5 }), one);
    expect(long.reminder(one, true)).toMatch(/8 details/);
    long.ran('compare_with_image', {}, outcome(full, { smaller_details_not_listed: 4 }), two);
    expect(long.owesDetails(two)).toBe(true);
    const purpose = new PictureCheck({}, true);
    purpose.ran('compare_with_image', { differs_on_purpose: true }, outcome(['A. ribs']), one);
    expect(purpose.owesDetails(one)).toBe(false);
  });
});
