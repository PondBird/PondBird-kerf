import { beforeAll, describe, expect, it } from 'vitest';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { addPart, createDoc, normalizeParams } from '../src/core/doc';
import type { SculptItem, Vec2 } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const ring = (r: number, cx = 0, cy = 0, sx = 1, sy = 1): Vec2[] => Array.from({ length: 64 }, (_, i) => [cx + r * sx * Math.cos((i * Math.PI) / 32), cy + r * sy * Math.sin((i * Math.PI) / 32)]);
function make(items: SculptItem[], blend = 0, detail = 0) {
  const doc = createDoc(), engine = new GeometryEngine();
  const id = addPart(doc, { shape: 'sculpt', params: { items, blend, detail } });
  const t = performance.now();
  const m = engine.localSolid(doc, id);
  if (!m) throw new Error([...engine.evaluate(doc).errors.values()].join('; '));
  const b = m.boundingBox();
  return { m, v: m.volume(), size: b.max.map((x, i) => x - b.min[i]), min: b.min, max: b.max, pieces: m.decompose().length, ms: performance.now() - t, tris: m.numTri() };
}
const near = (got: number, want: number, pct: number) => { expect(got).toBeGreaterThan(want * (1 - pct / 100)); expect(got).toBeLessThan(want * (1 + pct / 100)); };

describe('sculpt', () => {
  it('makes each form its true size', () => {
    near(make([{ kind: 'ball', size: [60, 40, 30] }]).v, (Math.PI / 6) * 60 * 40 * 30, 1);
    const box = make([{ kind: 'box', size: [50, 30, 20], round: 4 }]);
    near(box.v, 50 * 30 * 20 - (4 - Math.PI) * 16 * (50 + 30 + 20 - 24) - (1 - Math.PI / 6) * 512, 1);
    near(box.size[0], 50, 0.6);
    near(make([{ kind: 'cylinder', size: [30, 30, 50], taper: 0.5 }]).v, (Math.PI * 50 * (15 ** 2 + 15 * 7.5 + 7.5 ** 2)) / 3, 1.5);
    near(make([{ kind: 'torus', size: [60, 60, 12] }]).v, 2 * Math.PI ** 2 * 24 * 36, 1.5);
    // a rod with round ends
    near(make([{ kind: 'limb', path: [[0, 0, 0, 20], [0, 0, 60, 20]] }]).v, Math.PI * 100 * 60 + (4 / 3) * Math.PI * 1000, 1);
    // a flat outline with an opening
    near(make([{ kind: 'outline', rings: [ring(25), ring(10)], depth: 12 }]).v, Math.PI * (625 - 100) * 12, 1.5);
  });

  it('puffs a disc into a ball, and shapes a body from its views', () => {
    const ball = make([{ kind: 'outline', rings: [ring(25)], depth: 50, puff: 1 }]);
    near(ball.v, (4 / 3) * Math.PI * 25 ** 3, 2);
    // an egg 60 long, 40 deep and 30 high, from its three outlines
    const items: SculptItem[] = [{ kind: 'views', front: [ring(1, 0, 0, 30, 15)], side: [ring(1, 0, 0, 20, 15)], squareness: 0 }];
    const egg = make(items);
    near(egg.v, (Math.PI / 6) * 60 * 40 * 30, 4);
    near(egg.size[1], 40, 2);
    const three = make([{ ...items[0], top: [ring(1, 0, 0, 30, 20)] }]);
    near(three.v, (Math.PI / 6) * 60 * 40 * 30, 8);
    // squarer sections hold more
    expect(make([{ ...items[0], squareness: 0.8 }]).v).toBeGreaterThan(1.15 * egg.v);
    // off centre in the side view: the body is too
    expect(make([{ kind: 'views', front: [ring(20)], side: [ring(20, 8, 0, 0.5, 1)], squareness: 0 }]).max[1]).toBeCloseTo(18, 0);
  });

  it('gives a body from its views the outline each side shows', () => {
    // a head on a body, seen from the front and the side: a neck, and the head forward of the middle
    const stack = (dx: number, sx: number): Vec2[] => {
      const out: Vec2[] = [];
      const half = (z: number) => { const a = z < 34 ? 20 * Math.sqrt(Math.max(0, 1 - ((z - 20) / 20) ** 2)) : 0, b = 14 * Math.sqrt(Math.max(0, 1 - ((z - 46) / 14) ** 2)); return a > b ? { c: 0, r: a * sx } : { c: dx, r: b }; };
      for (let z = 0.5; z < 60; z += 1) { const h = half(z); out.push([h.c + h.r, z]); }
      return [...out, ...out.map(([, z]) => { const h = half(z); return [h.c - h.r, z] as Vec2; }).reverse()];
    };
    const body = make([{ kind: 'views', front: [stack(0, 1)], side: [stack(8, 1.5)] }]);
    expect(body.pieces).toBe(1);
    near(body.size[0], 40, 4);
    near(body.size[1], 60, 4);
    near(body.size[2], 59, 4);
    // the head is where the side view has it
    const cut = body.m.trimByPlane([0, 0, 1], 45).boundingBox();
    expect((cut.min[1] + cut.max[1]) / 2).toBeCloseTo(8, 0);
    near(cut.max[0] - cut.min[0], 28, 6);
  });

  it('melts, cuts, mirrors and turns', () => {
    const two = [{ kind: 'ball', at: [-14, 0, 0], size: [30, 30, 30] }, { kind: 'ball', at: [14, 0, 0], size: [30, 30, 30] }] as SculptItem[];
    const plain = make(two), melted = make(two, 12);
    expect(plain.pieces).toBe(1);
    expect(melted.v).toBeGreaterThan(plain.v * 1.01);
    expect(melted.v).toBeLessThan(plain.v * 1.12);
    near(make([{ kind: 'ball', at: [14, 0, 0], size: [30, 30, 30], mirror: 'x' }]).v, plain.v, 1);
    const cup = make([{ kind: 'cylinder', at: [0, 0, 20], size: [40, 40, 40] }, { kind: 'cylinder', at: [0, 0, 25], size: [34, 34, 40], op: 'cut' }]);
    near(cup.v, Math.PI * 400 * 40 - Math.PI * 289 * 35, 2);
    const kept = make([{ kind: 'ball', size: [40, 40, 40] }, { kind: 'box', at: [0, 0, 20], size: [60, 60, 40], op: 'keep' }]);
    near(kept.v, (2 / 3) * Math.PI * 8000, 1.5);
    const turned = make([{ kind: 'box', size: [40, 10, 10], turn: [0, -90, 0] }]);
    near(turned.size[2], 40, 1);
    near(make([{ kind: 'ball', size: [20, 20, 20], stretch: [2, 1, 1] }]).size[0], 40, 1);
  });

  it('is quick enough, and says what is wrong', () => {
    const body = make([
      { kind: 'ball', at: [0, 0, 20], size: [80, 50, 40] }, { kind: 'ball', at: [30, 0, 50], size: [36, 34, 34] },
      ...Array.from({ length: 12 }, (_, i) => ({ kind: 'limb', path: [[i * 5 - 30, 10, 10, 8], [i * 5 - 30, 25, 0, 6], [i * 5 - 28, 30, -10, 4]], mirror: 'y' }) as SculptItem),
    ], 5);
    expect(body.ms).toBeLessThan(6000);
    console.log(`sculpt of 14 items: ${Math.round(body.ms)} ms, ${body.tris} triangles`);
    expect(() => normalizeParams('sculpt', { items: [] })).toThrow(/at least 1/);
    expect(() => normalizeParams('sculpt', { items: [{ kind: 'ball', size: [1, 2, 0] }] })).toThrow(/greater than 0/);
    expect(() => normalizeParams('sculpt', { items: [{ kind: 'ball', size: [1, 2, 3], op: 'cut' }] })).toThrow(/must add/);
    expect(() => normalizeParams('sculpt', { items: [{ kind: 'limb', path: [[0, 0, 0]] }] })).toThrow(/at least 2/);
    expect(() => normalizeParams('sculpt', { items: [{ kind: 'views', front: [ring(10)] }] })).toThrow(/depth/);
  });
});
