import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, normalizeParams } from '../src/core/doc';
import { Store } from '../src/core/store';
import { executeTool, type ToolContext } from '../src/ai/tools';
import type { Pixels } from '../src/ai/vision';
import type { PictureRef } from '../src/ai/picture';
import { facetBands, facetPhase, splitParts } from '../src/ai/parts';
import { findSubject } from '../src/ai/vision';

beforeAll(async () => { await initKernel(); });

/** A picture coloured pixel by pixel: [r, g, b], or null for the off-white background. */
function painted(w: number, h: number, colour: (x: number, y: number) => number[] | null): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = colour(x + 0.5, y + 0.5) ?? [244, 242, 238], i = (y * w + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}

/** A picture: a dark-blue subject wherever `inside` says, on an off-white background, with soft edges. */
function picture(w: number, h: number, inside: (x: number, y: number) => boolean): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) c += inside(x + (a + 0.5) / 3, y + (b + 0.5) / 3) ? 1 : 0;
    const t = c / 9, i = (y * w + x) * 4;
    data[i] = 244 - t * 204; data[i + 1] = 242 - t * 182; data[i + 2] = 238 - t * 128; data[i + 3] = 255;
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
const volumeOf = (store: Store, engine: GeometryEngine, id: string) => { const m = engine.worldSolid(store.doc, id)!; const v = m.volume(); m.delete(); return v; };

describe('carving with a second picture', () => {
  it('takes the depth from a picture seen from above', async () => {
    // seen from above: 120 long, 20 deep at the left end widening to 40 at the right, centred
    const top = picture(200, 120, (x, y) => x > 40 && x < 160 && Math.abs(y - 60) < 10 + (10 * (x - 40)) / 120);
    const { store, engine, ctx } = setup([ref(top, 'top.png')]);
    const box = store.apply('Add', (d) => addPart(d, { shape: 'box', params: { width: 120, depth: 60, height: 30 }, position: [0, 0, 15] }));
    const res = await executeTool(ctx, 'carve_with_image', { view: 'top' });
    expect(res.isError, String(res.content)).toBe(false);
    const d = JSON.parse(res.content as string);
    expect(d.carved).toHaveLength(1);
    expect(d.picture_size_mm[0]).toBeCloseTo(120, 0);
    const v = volumeOf(store, engine, d.carved[0].id);
    // the trapezoid's area times the height
    expect(v).toBeGreaterThan(0.95 * 120 * 30 * 30);
    expect(v).toBeLessThan(1.05 * 120 * 30 * 30);
    // the wide end is at +x
    expect(d.carved[0].size_mm[1]).toBeCloseTo(40, 0);
    expect(store.doc.nodes[box].parent).toBe(d.carved[0].id);
    engine.dispose();
  });

  it('gives a bar its end-on shape from a picture of its end', async () => {
    // seen from its left end: an octagon 40 across, its middle 30 up
    const oct = (x: number, y: number) => {
      const u = Math.abs(x - 100), v = Math.abs(y - 80);
      return u < 20 && v < 20 && (u + v) / Math.SQRT2 < 20;
    };
    const end = picture(200, 160, oct);
    const { store, engine, ctx } = setup([ref(end, 'end.png')]);
    store.apply('Add', (d) => addPart(d, { shape: 'box', params: { width: 100, depth: 40, height: 40 }, position: [0, 0, 20], name: 'Bar' }));
    const res = await executeTool(ctx, 'carve_with_image', { view: 'left' });
    const d = JSON.parse(res.content as string);
    expect(d.carved).toHaveLength(1);
    const v = volumeOf(store, engine, d.carved[0].id);
    // a regular octagon 40 across the flats has area 2(√2 − 1)·40² = 1325
    expect(v / 100).toBeGreaterThan(1325 * 0.95);
    expect(v / 100).toBeLessThan(1325 * 1.05);
    engine.dispose();
  });

  it("sets a flat traced part's depth from the picture above", async () => {
    const top = picture(200, 120, (x, y) => x > 40 && x < 160 && Math.abs(y - 60) < 15);
    const { store, engine, ctx } = setup([ref(top, 'top.png')]);
    // a flat part stood up 10 deep, as trace_image parts makes them
    store.apply('Add', (d) => addPart(d, { shape: 'extrude', params: normalizeParams('extrude', { points: [[-60, -20], [60, -20], [60, 20], [-60, 20]], height: 10 }), position: [0, 0, 20], rotation: [90, 0, 0] }));
    const d = JSON.parse((await executeTool(ctx, 'carve_with_image', { view: 'top' })).content as string);
    expect(d.carved[0].depth_set_from_picture).toBe(true);
    expect(d.carved[0].size_mm[1]).toBeCloseTo(30, 0);
    engine.dispose();
  });
});

describe('grooves seen on a part', () => {
  it('finds evenly spaced ribs and cuts them in, and leaves a lone paint streak alone', async () => {
    // a grey plate 160 × 60 with six dark ribs across it every 20 px, and one slanted streak
    const px = painted(240, 120, (x, y) => {
      if (x < 40 || x > 200 || y < 30 || y > 90) return null;
      if (y > 40 && y < 80 && [60, 80, 100, 120, 140, 160].some((c) => Math.abs(x - c) < 1.5)) return [70, 70, 75];
      if (Math.abs((y - 50) - 0.6 * (x - 170)) < 1 && x > 170 && x < 190) return [80, 80, 85];
      return [170, 172, 178];
    });
    const subject = findSubject(px, {});
    const parts = splitParts(px, subject.mask);
    expect(parts).toHaveLength(1);
    const g = parts[0].grooves ?? [];
    expect(g).toHaveLength(6);
    for (const k of g) { expect(k.angle).toBeCloseTo(90, -1); expect(k.length).toBeGreaterThan(35); expect(k.width).toBeLessThan(4); }

    const { store, engine, ctx } = setup([ref(px, 'plate.png')]);
    const res = await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 160, create: { depth: 20 } });
    const d = JSON.parse(res.content as string);
    expect(d.made[0].made_as).toContain('6 grooves');
    const id = d.made[0].id;
    expect(store.doc.nodes[id].kind).toBe('combine');
    const v = volumeOf(store, engine, id);
    // the plate less twelve shallow slots (front and back)
    expect(v).toBeLessThan(160 * 60 * 20 * 0.995);
    expect(v).toBeGreaterThan(160 * 60 * 20 * 0.95);
    // and without them when asked
    const plain = setup([ref(px, 'plate.png')]);
    const d2 = JSON.parse((await executeTool(plain.ctx, 'trace_image', { mode: 'parts', width_mm: 160, create: { depth: 20, grooves: false } })).content as string);
    expect(plain.store.doc.nodes[d2.made[0].id].kind).toBe('part');
    engine.dispose(); plain.engine.dispose();
  });

  it('sees no grooves on a plain or mottled part', () => {
    let seed = 3;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const blots = Array.from({ length: 14 }, () => [50 + rnd() * 140, 35 + rnd() * 50, 3 + rnd() * 6]);
    const px = painted(240, 120, (x, y) => {
      if (x < 40 || x > 200 || y < 30 || y > 90) return null;
      return blots.some(([bx, by, br]) => Math.hypot(x - bx, y - by) < br) ? [120, 125, 130] : [170, 172, 178];
    });
    const parts = splitParts(px, findSubject(px, {}).mask);
    for (const p of parts) expect(p.grooves ?? []).toHaveLength(0);
  });
});

describe('flat sides on a round part', () => {
  /** A bar lying along x, 40 px across, shaded as an n-sided prism lit from above, seen from the front. */
  const prism = (n: number, faceOn: boolean) => {
    // where one flat side meets the next, from -1 (top) to 1 (bottom); each side flat in shade, lit from above
    const edges = facetBands(n, facetPhase(n, faceOn));
    const sides = edges.length - 1;
    return painted(260, 120, (x, y) => {
      if (x < 30 || x > 230 || Math.abs(y - 60) > 20) return null;
      const t = (y - 60) / 20;
      const band = Math.max(0, edges.findIndex((e, i) => i > 0 && t <= e) - 1);
      const v = 215 - (band * 135) / Math.max(1, sides - 1);
      return [v, v, v + 6];
    });
  };

  it('finds eight flat sides on an octagonal bar from its shading', () => {
    const parts = splitParts(prism(8, true), findSubject(prism(8, true), {}).mask);
    const bar = parts.find((p) => p.look === 'round');
    expect(bar?.sides).toBe(8);
    expect(bar?.faceOn).toBe(true);
  });

  it('finds none on a smoothly shaded cylinder', () => {
    const px = painted(260, 120, (x, y) => {
      if (x < 30 || x > 230 || Math.abs(y - 60) > 20) return null;
      const v = 60 + 150 * Math.max(0, Math.sqrt(1 - ((y - 60) / 20) ** 2) * 0.6 - ((y - 60) / 20) * 0.8);
      return [v, v, v + 6];
    });
    const parts = splitParts(px, findSubject(px, {}).mask);
    const bar = parts.find((p) => p.look === 'round');
    expect(bar).toBeDefined();
    expect(bar?.sides ?? 0).toBe(0);
  });

  it('builds a round part with the flat sides asked for, as wide as the picture', async () => {
    const px = prism(8, true);
    const { store, engine, ctx } = setup([ref(px, 'bar.png')]);
    const d = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200, create: { sides: { 1: 6 } } })).content as string);
    const node = store.doc.nodes[d.made[0].id] as { shape: string; params: { sides?: number } };
    expect(node.shape).toBe('revolve');
    expect(node.params.sides).toBe(6);
    const m = engine.worldSolid(store.doc, d.made[0].id)!;
    const bb = m.boundingBox();
    m.delete();
    // 40 px across at 1 mm a pixel, top to bottom as in the picture
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(40, -0.5);
    engine.dispose();
  });
});

describe('joining parts the colours split', () => {
  it('measures and builds parts joined by number as one', async () => {
    // a bar whose lower third is much darker (its shaded underside), split by colour into two parts
    const px = painted(260, 120, (x, y) => {
      if (x < 30 || x > 230 || Math.abs(y - 60) > 21) return null;
      return y > 74 ? [40, 45, 60] : [200, 200, 205];
    });
    const split = splitParts(px, findSubject(px, {}).mask);
    expect(split.length).toBeGreaterThanOrEqual(2);
    const joined = splitParts(px, findSubject(px, {}).mask, { join: [split.map((p) => p.n)] });
    expect(joined).toHaveLength(1);
    expect(joined[0].box.y1 - joined[0].box.y0).toBeGreaterThan(40);
    const { store, ctx, engine } = setup([ref(px, 'bar.png')]);
    const d = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200, join: [split.map((p) => p.n)], create: {} })).content as string);
    expect(d.parts).toHaveLength(1);
    expect(store.doc.order).toHaveLength(1);
    engine.dispose();
  });
});

describe('the revolve command with flat sides', () => {
  it('makes an octagonal bar lying along x with a flat facing the front', async () => {
    const { store, engine, ctx } = setup([]);
    const d = JSON.parse((await executeTool(ctx, 'revolve', { profile: [[20, 0], [20, 100]], sides: 8, axis: 'x' })).content as string);
    expect(d.across_flats_mm).toBeCloseTo(40 * Math.cos(Math.PI / 8), 1);
    const m = engine.worldSolid(store.doc, d.id)!;
    const bb = m.boundingBox();
    m.delete();
    // flats face front, back, up and down: it is as deep and as tall as it is across the flats
    expect(bb.max[1] - bb.min[1]).toBeCloseTo(40 * Math.cos(Math.PI / 8), 1);
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(40 * Math.cos(Math.PI / 8), 1);
    expect(bb.max[0] - bb.min[0]).toBeCloseTo(100, 1);
    engine.dispose();
  });
});

describe('rounded and bevelled face edges', () => {
  it('rounds a traced flat part\'s front and back edges when asked', async () => {
    const px = painted(240, 120, (x, y) => (x > 40 && x < 200 && y > 30 && y < 90 ? [90, 95, 110] : null));
    const sq = setup([ref(px, 'plate.png')]);
    const d1 = JSON.parse((await executeTool(sq.ctx, 'trace_image', { mode: 'parts', width_mm: 160, create: { depth: 20 } })).content as string);
    const rd = setup([ref(px, 'plate.png')]);
    const d2 = JSON.parse((await executeTool(rd.ctx, 'trace_image', { mode: 'parts', width_mm: 160, create: { depth: 20, round_edges: { all: 4 } } })).content as string);
    expect(d2.made[0].made_as).toContain('rounded 4 mm');
    const v1 = volumeOf(sq.store, sq.engine, d1.made[0].id), v2 = volumeOf(rd.store, rd.engine, d2.made[0].id);
    // a 4 mm round off each of the eight long edges takes (4 − π) × 4² / 4... about 3.4 mm² of section per mm of edge, both faces
    const outline = 2 * (160 + 60);
    expect(v1 - v2).toBeGreaterThan(0.8 * 2 * outline * (16 - 4 * Math.PI));
    expect(v1 - v2).toBeLessThan(1.25 * 2 * outline * (16 - 4 * Math.PI));
    sq.engine.dispose(); rd.engine.dispose();
  });

  it('bevels exactly, and keeps openings', () => {
    const one = (params: Record<string, unknown>) => {
      const { store, engine } = setup([]);
      const id = store.apply('Add', (d) => addPart(d, { shape: 'extrude', params: normalizeParams('extrude', params) }));
      const v = volumeOf(store, engine, id);
      engine.dispose();
      return v;
    };
    const sq: [number, number][] = [[-20, -10], [20, -10], [20, 10], [-20, 10]];
    // a slab 40 × 20 × 10 with every face edge bevelled 2 mm: 800 × 6 + 2 × ∫₀² (40 − 2u)(20 − 2u) du
    expect(one({ points: sq, height: 10, chamfer: 2 })).toBeCloseTo(4800 + 2 * (1600 - 240 + 32 / 3), 0);
    const holed = one({ points: sq, holes: [[[-5, -3], [-5, 3], [5, 3], [5, -3]]], height: 10, edge_radius: 2 });
    expect(holed).toBeLessThan(7400);
    expect(holed).toBeGreaterThan(7000);
    expect(() => normalizeParams('extrude', { points: sq, height: 10, edge_radius: 5 })).toThrow(/less than half/);
  });
});

describe('fitting to a picture taken at an angle', () => {
  /** An L-shaped bracket stood up facing the front, 30 deep, and a box on top 50 deep. */
  const build = (store: Store, bracketDepth: number, boxDepth: number) => store.apply('Add', (d) => [
    addPart(d, { shape: 'extrude', name: 'Bracket', params: normalizeParams('extrude', { points: [[-60, -30], [60, -30], [60, -10], [-30, -10], [-30, 30], [-60, 30]], height: bracketDepth }), position: [0, 0, 30], rotation: [90, 0, 0] }),
    addPart(d, { shape: 'box', name: 'Block', params: { width: 40, depth: boxDepth, height: 20 }, position: [30, 0, 30] }),
  ]);
  /** The design as a picture from an angle: dark on white. */
  const photoOf = async (store: Store, engine: GeometryEngine, turn: number, above: number): Promise<Pixels> => {
    const { silhouette, turnedView } = await import('../src/ai/vision');
    const meshes = store.doc.order.map((id) => {
      const m = engine.worldSolid(store.doc, id)!;
      const mesh = m.getMesh(); m.delete();
      const P = mesh.vertProperties, n = mesh.numProp, positions = new Float32Array((P.length / n) * 3);
      for (let i = 0, j = 0; i < P.length; i += n, j += 3) { positions[j] = P[i]; positions[j + 1] = P[i + 1]; positions[j + 2] = P[i + 2]; }
      return { positions, indices: mesh.triVerts };
    });
    const sil = silhouette(meshes, turnedView(turn, above), 300);
    const w = sil.mask.width + 40, h = sil.mask.height + 40;
    return painted(w, h, (x, y) => {
      const xx = Math.floor(x) - 20, yy = Math.floor(y) - 20;
      return xx >= 0 && yy >= 0 && xx < sil.mask.width && yy < sil.mask.height && sil.mask.data[yy * sil.mask.width + xx] ? [50, 60, 80] : null;
    });
  };

  it('finds the angle and the depths', async () => {
    const truth = setup([]);
    build(truth.store, 30, 50);
    const px = await photoOf(truth.store, truth.engine, 35, 20);
    truth.engine.dispose();
    const { store, engine, ctx } = setup([ref(px, 'angled.png')]);
    build(store, 10, 90);
    const res = await executeTool(ctx, 'fit_to_image', {});
    expect(res.isError, String(res.content)).toBe(false);
    const d = JSON.parse(res.content as string);
    expect(Math.abs(d.angle.turned_deg - 35)).toBeLessThanOrEqual(4);
    expect(Math.abs(d.angle.from_above_deg - 20)).toBeLessThanOrEqual(4);
    expect(d.overlap_percent_after).toBeGreaterThan(d.overlap_percent_before);
    expect(d.overlap_percent_after).toBeGreaterThan(95);
    const depth = (name: string) => d.depths.find((x: { name: string }) => x.name === name).to_mm;
    expect(Math.abs(depth('Bracket') - 30)).toBeLessThan(5);
    expect(Math.abs(depth('Block') - 50)).toBeLessThan(8);
    // and the design took them
    const bracket = Object.values(store.doc.nodes).find((n) => n.name === 'Bracket') as { params: { height: number } };
    expect(bracket.params.height).toBeCloseTo(depth('Bracket'), 1);
    engine.dispose();
  });

  it('says a square-on picture shows no depth, and changes nothing', async () => {
    const truth = setup([]);
    build(truth.store, 30, 50);
    const px = await photoOf(truth.store, truth.engine, 0, 0);
    truth.engine.dispose();
    const { store, engine, ctx } = setup([ref(px, 'side.png')]);
    build(store, 10, 90);
    const d = JSON.parse((await executeTool(ctx, 'fit_to_image', { turn: [0, 0] })).content as string);
    expect(d.notes.join(' ')).toMatch(/shows next to nothing of the depth/);
    expect(d.depths.every((x: { unchanged?: boolean }) => x.unchanged)).toBe(true);
    engine.dispose();
  });

  it('stretches a turned picture back before tracing it', async () => {
    const px = painted(240, 160, (x, y) => (x > 70 && x < 170 && y > 40 && y < 120 ? [90, 95, 110] : null));
    const { ctx, engine } = setup([ref(px, 'turned.png')]);
    const plain = JSON.parse((await executeTool(ctx, 'trace_image', { height_mm: 80 })).content as string);
    const turned = JSON.parse((await executeTool(ctx, 'trace_image', { height_mm: 80, turned: [60, 0] })).content as string);
    expect(turned.size_mm[0] / plain.size_mm[0]).toBeCloseTo(2, 1);
    expect(turned.notes.join(' ')).toMatch(/brought back to square on from 60° turned toward the right-hand end/);
    engine.dispose();
  });

  /** A box 120 long, 40 deep and 60 tall, as a picture from 35° round toward its left-hand end and 15° above. */
  const angledBox = async () => {
    const truth = setup([]);
    truth.store.apply('Add', (d) => [addPart(d, { shape: 'box', name: 'Box', params: { width: 120, depth: 40, height: 60 }, position: [0, 0, 30] })]);
    const px = await photoOf(truth.store, truth.engine, -35, 15);
    truth.engine.dispose();
    return px;
  };

  it('traces a box seen at an angle as its side alone, without the end and top it shows', async () => {
    const { ctx, engine, store } = setup([ref(await angledBox(), 'angled.png')]);
    const plain = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 120 })).content as string);
    // seen at an angle its long edges slope, and the trace says so
    expect(plain.tilt_deg).toBeGreaterThan(7);
    expect(plain.tilt_deg).toBeLessThan(14);
    expect(plain.notes.join(' ')).toMatch(/slope .* taken at an angle/);
    // taking in the end and the top, it comes out far too tall for its length
    expect(plain.size_mm[1]).toBeGreaterThan(75);
    const res = await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 120, turned: [-35, 15], create: { depth: 40 } });
    expect(res.isError, String(res.content)).toBe(false);
    const d = JSON.parse(res.content as string);
    expect(d.turned).toEqual([-35, 15]);
    expect(Math.abs(d.size_mm[0] - 120)).toBeLessThan(5);
    expect(Math.abs(d.size_mm[1] - 60)).toBeLessThan(5);
    const body = Object.values(store.doc.nodes).find((n) => n.kind === 'part')!;
    const v = volumeOf(store, engine, body.id);
    expect(v / (120 * 40 * 60)).toBeGreaterThan(0.88);
    expect(v / (120 * 40 * 60)).toBeLessThan(1.12);
    engine.dispose();
  });

  it('works out how far from above from the slope when only the turn is given', async () => {
    const { ctx, engine } = setup([ref(await angledBox(), 'angled.png')]);
    const d = JSON.parse((await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 120, turned: [-35] })).content as string);
    expect(d.turned[0]).toBe(-35);
    expect(Math.abs(d.turned[1] - 15)).toBeLessThanOrEqual(4);
    expect(d.notes.join(' ')).toMatch(/worked out from its long edges sloping/);
    engine.dispose();
  });
});

describe('pockets and openings seen on a part', () => {
  it('cuts a dark slot in a little way, and an opening the background shows through right through', async () => {
    // a light plate 200 × 100 with a dark slot 60 × 16 and a see-through hole 24 across
    const px = painted(300, 180, (x, y) => {
      if (!(x > 50 && x < 250 && y > 40 && y < 140)) return null;
      if (Math.hypot(x - 200, y - 90) < 12) return null;
      if (x > 70 && x < 130 && y > 82 && y < 98) return [40, 40, 44];
      return [200, 202, 206];
    });
    const { ctx, engine, store } = setup([ref(px, 'plate.png')]);
    const res = await executeTool(ctx, 'trace_image', { mode: 'parts', width_mm: 200, create: { depth: 20 } });
    expect(res.isError, String(res.content)).toBe(false);
    const d = JSON.parse(res.content as string);
    expect(d.parts).toHaveLength(1);
    expect(d.parts[0].recesses).toBe(1);
    expect(d.parts[0].recesses_cut).toBeTruthy();
    const body = Object.values(store.doc.nodes).find((n) => n.kind !== 'part' || !n.parent)!;
    const v = volumeOf(store, engine, body.id);
    // the plate less the hole right through (about 9,000) and the slot 5 deep front and back (about 9,600)
    const full = 200 * 100 * 20, hole = Math.PI * 12 * 12 * 20, slot = 2 * 60 * 16 * 5;
    expect(v).toBeLessThan(full - hole - 0.6 * slot);
    expect(v).toBeGreaterThan(full - hole - 1.5 * slot);
    // and with recesses false, only the hole
    const { ctx: ctx2, engine: engine2, store: store2 } = setup([ref(px, 'plate.png')]);
    await executeTool(ctx2, 'trace_image', { mode: 'parts', width_mm: 200, create: { depth: 20, recesses: false } });
    const plain = Object.values(store2.doc.nodes).find((n) => n.kind === 'part')!;
    expect(Math.abs(volumeOf(store2, engine2, plain.id) - (full - hole)) / (full - hole)).toBeLessThan(0.03);
    engine.dispose(); engine2.dispose();
  });
});
