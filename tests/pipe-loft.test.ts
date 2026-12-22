import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, buildPart } from '../src/core/kernel';
import { normalizeParams } from '../src/core/doc';
import { bendsThrough, centreLine, pathLength, resampleOutline, smoothProfile, splineThrough, trimPath } from '../src/core/curves';
import type { PartNode, ShapeParams, ShapeType, Vec3 } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const part = (shape: ShapeType, params: ShapeParams = {}): PartNode => ({
  id: 'p', kind: 'part', shape, params: normalizeParams(shape, params), name: 'p', parent: null,
  position: [0, 0, 0], rotation: [0, 0, 0], visible: true, material: 'pla',
});
const measure = (shape: ShapeType, params: ShapeParams = {}) => {
  const m = buildPart(part(shape, params));
  try {
    expect(m.status()).toBe('NoError');
    return { volume: m.volume(), box: m.boundingBox(), genus: m.genus() };
  } finally {
    m.delete();
  }
};
const near = (a: number, b: number, rel: number) => expect(Math.abs(a - b) / b).toBeLessThan(rel);
const L: Vec3[] = [[0, 0, 0], [50, 0, 0], [50, 50, 0]];

describe('routes', () => {
  it('bends straight runs on the radius asked for', () => {
    const { path, tightest } = bendsThrough(L, 10);
    expect(tightest).toBeCloseTo(10, 6);
    // two straight runs of 40 and a quarter circle
    expect(pathLength(path)).toBeCloseTo(80 + (Math.PI / 2) * 10, 1);
    // too little room: the bend is made tighter to fit
    expect(bendsThrough([[0, 0, 0], [6, 0, 0], [6, 6, 0]], 20).tightest).toBeLessThan(6);
  });

  it('runs a smooth curve through every point', () => {
    const pts: Vec3[] = [[0, 0, 0], [30, 10, 5], [60, -10, 20], [90, 0, 0]];
    const path = splineThrough(pts, 4);
    for (const p of pts) expect(path.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-9)).toBe(true);
    expect(pathLength(path)).toBeGreaterThan(pathLength(pts));
  });

  it('trims a route by length from each end', () => {
    const t = trimPath(L, 5, 10);
    expect(t[0]).toEqual([5, 0, 0]);
    expect(t[t.length - 1]).toEqual([50, 40, 0]);
  });

  it('resamples outlines keeping their corners', () => {
    const sq: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const r = resampleOutline(sq, 12);
    expect(r).toHaveLength(12);
    for (const c of sq) expect(r.some((p) => p[0] === c[0] && p[1] === c[1])).toBe(true);
  });

  it('smooths a revolve profile but keeps it on the axis', () => {
    const s = smoothProfile([[0, 0], [20, 0], [12, 20], [18, 40], [0, 40]]);
    expect(s.length).toBeGreaterThan(10);
    expect(s.every(([r]) => r >= 0)).toBe(true);
    expect(s.filter(([r]) => r === 0).length).toBeGreaterThanOrEqual(2);
  });
});

describe('pipes', () => {
  const area = (r: number) => Math.PI * r * r;

  it('makes a straight rod and a straight tube', () => {
    near(measure('pipe', { path: [[0, 0, 0], [100, 0, 0]], diameter: 10, wall: 0 }).volume, area(5) * 100, 0.02);
    const tube = measure('pipe', { path: [[0, 0, 0], [100, 0, 0]], diameter: 10, wall: 1 });
    near(tube.volume, (area(5) - area(4)) * 100, 0.03);
    // open at both ends: a hole right through
    expect(tube.genus).toBe(1);
  });

  it('seals or domes the ends', () => {
    const sealed = measure('pipe', { path: [[0, 0, 0], [100, 0, 0]], diameter: 10, wall: 1, ends: 'closed' });
    near(sealed.volume, area(5) * 100 - area(4) * 98, 0.03);
    // a sealed hollow: a skin outside and one round the cavity inside
    expect(sealed.genus).toBe(-1);
    const domed = measure('pipe', { path: [[0, 0, 0], [100, 0, 0]], diameter: 10, wall: 0, ends: 'round' });
    near(domed.volume, area(5) * 100 + (4 / 3) * Math.PI * 125, 0.03);
    expect(domed.box.min[0]).toBeCloseTo(-5, 1);
    expect(domed.box.max[0]).toBeCloseTo(105, 1);
  });

  it('bends, mitres or curves round corners', () => {
    // Pappus: a round section swept along a line has its area times the line's length
    const bent = measure('pipe', { path: L, diameter: 6, wall: 0, corners: 'bend', bend_radius: 10 });
    near(bent.volume, area(3) * (80 + (Math.PI / 2) * 10), 0.02);
    const mitred = measure('pipe', { path: L, diameter: 6, wall: 0, corners: 'sharp' });
    near(mitred.volume, area(3) * 100, 0.02);
    const hollow = measure('pipe', { path: L, diameter: 10, wall: 1.5, corners: 'smooth' });
    expect(hollow.genus).toBe(1);
    expect(hollow.box.max[1]).toBeCloseTo(50, 0);
  });

  it('follows a route in 3D', () => {
    const r = measure('pipe', { path: [[0, 0, 0], [40, 0, 0], [60, 20, 30], [60, 60, 30]], diameter: 8, wall: 1 });
    expect(r.box.max[2]).toBeGreaterThan(30);
    expect(r.box.max[1]).toBeCloseTo(60, 0);
  });

  it('refuses a route bent tighter than the pipe', () => {
    expect(() => buildPart(part('pipe', { path: [[0, 0, 0], [6, 0, 0], [6, 6, 0], [0, 6, 0]], diameter: 10, wall: 0 }))).toThrow(/bends too tightly/);
    expect(() => normalizeParams('pipe', { path: L, diameter: 10, wall: 5 })).toThrow(/wall/);
    expect(() => normalizeParams('pipe', { path: L, diameter: 10, corners: 'bend', bend_radius: 3 })).toThrow(/bend_radius/);
    expect(() => normalizeParams('pipe', { path: [[1, 1, 1], [1, 1, 1]], diameter: 10 })).toThrow(/two different points/);
  });

  it('works out the centre line for each kind of corner', () => {
    expect(centreLine(L, 'sharp', 10, 6).path).toHaveLength(3);
    expect(centreLine(L, 'bend', 10, 6).tightest).toBeCloseTo(10, 6);
    expect(centreLine(L, 'smooth', 10, 6).path.length).toBeGreaterThan(5);
  });
});

describe('sweeps', () => {
  const rect = [[-6, -3], [6, -3], [6, 3], [-6, 3]] as [number, number][];

  it('carries any outline along a route', () => {
    near(measure('profile_sweep', { points: rect, path: [[0, 0, 0], [100, 0, 0]] }).volume, 72 * 100, 0.001);
    near(measure('profile_sweep', { points: rect, path: L, corners: 'sharp' }).volume, 72 * 100, 0.01);
    // x is to the right looking along the route, y up: a flat bar stays flat along X
    const flat = measure('profile_sweep', { points: rect, path: [[0, 0, 0], [100, 0, 0]] });
    expect(flat.box.max[2] - flat.box.min[2]).toBeCloseTo(6, 3);
    expect(flat.box.max[1] - flat.box.min[1]).toBeCloseTo(12, 3);
  });

  it('leaves openings through it', () => {
    const r = measure('profile_sweep', { points: rect, holes: [[[-2, -1], [-2, 1], [2, 1], [2, -1]]], path: [[0, 0, 0], [0, 0, 50]] });
    near(r.volume, (72 - 8) * 50, 0.001);
    expect(r.genus).toBe(1);
  });
});

describe('lofts', () => {
  const square = (s: number) => [[-s, -s], [s, -s], [s, s], [-s, s]] as [number, number][];

  it('joins sections with straight sides', () => {
    near(measure('loft', { profiles: [{ z: 0, points: square(20) }, { z: 40, points: square(20) }], smooth: false }).volume, 64000, 0.001);
    // a square base to a smaller square top: a frustum
    const f = measure('loft', { profiles: [{ z: 0, points: square(20) }, { z: 30, points: square(10) }], smooth: false });
    near(f.volume, (30 / 3) * (1600 + 400 + Math.sqrt(1600 * 400)), 0.01);
  });

  it('goes from a square to a circle without twisting', () => {
    const circle = Array.from({ length: 32 }, (_, i) => [12 * Math.cos((i * Math.PI) / 16), 12 * Math.sin((i * Math.PI) / 16)] as [number, number]);
    const r = measure('loft', { profiles: [{ z: 0, points: square(20) }, { z: 40, points: circle }] });
    expect(r.volume).toBeGreaterThan(40 * Math.PI * 144);
    expect(r.volume).toBeLessThan(40 * 1600);
  });

  it('curves smoothly through three or more sections', () => {
    const r = measure('loft', { profiles: [{ z: 0, points: square(10) }, { z: 20, points: square(20) }, { z: 40, points: square(8) }], smooth: true });
    expect(r.box.max[0]).toBeGreaterThanOrEqual(19.9);
    expect(r.box.max[2]).toBeCloseTo(40, 6);
  });

  it('can be hollow, open at the top', () => {
    const r = measure('loft', { profiles: [{ z: 0, points: square(20) }, { z: 40, points: square(20) }], smooth: false, wall: 2, open_top: true });
    near(r.volume, 64000 - 36 * 36 * 38, 0.01);
    expect(() => normalizeParams('loft', { profiles: [{ z: 10, points: square(5) }, { z: 0, points: square(5) }] })).toThrow(/go up/);
  });
});

describe('smooth revolve', () => {
  it('turns a few points into a smooth round part', () => {
    const pts = [[0, 0], [20, 0], [12, 20], [18, 40], [0, 40]] as [number, number][];
    const plain = measure('revolve', { points: pts });
    const smooth = measure('revolve', { points: pts, smooth: true });
    expect(smooth.volume).not.toBeCloseTo(plain.volume, 0);
    expect(smooth.box.max[2]).toBeCloseTo(40, 6);
  });
});

describe('assistant modelling tools', () => {
  const setup = async () => {
    const { Store } = await import('../src/core/store');
    const { GeometryEngine } = await import('../src/core/kernel');
    const store = new Store();
    const engine = new GeometryEngine();
    const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')) };
    return { store, engine, ctx };
  };
  const run = async (ctx: Parameters<typeof import('../src/ai/tools').executeTool>[0], name: string, input: unknown) => {
    const { executeTool } = await import('../src/ai/tools');
    const out = await executeTool(ctx, name, input);
    return { ...out, data: out.isError ? null : JSON.parse(out.content as string) };
  };

  it('lays a pipe along world points, from its first point', async () => {
    const { store, engine, ctx } = await setup();
    const res = await run(ctx, 'pipe', { path: [[10, 0, 5], [60, 0, 5], [60, 40, 5]], diameter: 8, wall: 1, corners: 'bend' });
    expect(res.isError, String(res.content)).toBe(false);
    expect(res.data.route_length_mm).toBeCloseTo(38 + 28 + (Math.PI / 2) * 12, 0);
    expect(res.data.tightest_bend_radius_mm).toBeCloseTo(12, 1);
    expect(res.data.bbox.min[0]).toBeCloseTo(10, 0);
    expect(res.data.bbox.max[1]).toBeCloseTo(40, 0);
    const node = store.doc.nodes[res.data.id];
    expect(node.kind === 'part' && node.position).toEqual([10, 0, 5]);
    // a route too tight for the pipe is refused and adds nothing
    const before = store.doc.order.length;
    const tight = await run(ctx, 'pipe', { path: [[0, 0, 0], [5, 0, 0], [5, 5, 0], [0, 5, 0]], diameter: 10 });
    expect(tight.isError).toBe(true);
    expect(String(tight.content)).toMatch(/bends too tightly/);
    expect(store.doc.order.length).toBe(before);
    engine.dispose();
  });

  it('spins a profile, lofts sections and sweeps a section', async () => {
    const { store, engine, ctx } = await setup();
    const vase = await run(ctx, 'revolve', { profile: [[30, 0], [34, 20], [22, 70], [26, 110]], smooth: true });
    expect(vase.isError, String(vase.content)).toBe(false);
    expect(vase.data.height_mm).toBe(110);
    expect(vase.data.bbox.size[2]).toBeCloseTo(110, 3);
    const lying = await run(ctx, 'revolve', { profile: [[10, 0], [10, 50]], axis: 'x' });
    expect(lying.data.bbox.size[0]).toBeCloseTo(50, 3);
    expect(lying.data.volume_mm3).toBeCloseTo(Math.PI * 100 * 50, -2);
    const loft = await run(ctx, 'loft', {
      sections: [{ z: 0, section: { kind: 'rect', width: 40, height: 40, corner_radius: 5 } }, { z: 60, section: { kind: 'circle', diameter: 24 } }],
      wall: 2, open_top: true,
    });
    expect(loft.isError, String(loft.content)).toBe(false);
    expect(loft.data.bbox.size[2]).toBeCloseTo(60, 3);
    const sweep = await run(ctx, 'sweep', { path: [[0, 0, 0], [80, 0, 0]], section: { kind: 'rect', width: 20, height: 8 } });
    expect(sweep.data.volume_mm3).toBeCloseTo(20 * 8 * 80, 0);
    // looking along +X, the section's x runs along -Y and its y up Z
    expect(sweep.data.bbox.size[1]).toBeCloseTo(20, 3);
    expect(sweep.data.bbox.size[2]).toBeCloseTo(8, 3);
    // the design summary sent with each message keeps long point lists short
    const { modelState } = await import('../src/ai/tools');
    const state = modelState(store.doc, engine, []);
    expect(state).toMatch(/points, x/);
    engine.dispose();
  });
});
