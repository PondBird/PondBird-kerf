import { beforeAll, describe, expect, it } from 'vitest';
import { addPart, combine, createDoc } from '../src/core/doc';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { CLEAR_AT, explodePieces, takeApartByDefault, type ExplodePiece } from '../src/core/explode';
import { goKartDoc } from '../src/templates';
import type { Doc } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const span = (p: ExplodePiece, t = 0) => [0, 1, 2].map((k) => {
  let lo = Infinity, hi = -Infinity;
  for (let i = k; i < p.world.length; i += 3) { lo = Math.min(lo, p.world[i]); hi = Math.max(hi, p.world[i]); }
  return [lo + t * p.offset[k], hi + t * p.offset[k]];
});
const apart = (a: ExplodePiece, b: ExplodePiece, t: number) => { const A = span(a, t), B = span(b, t); return [0, 1, 2].some((k) => A[k][1] <= B[k][0] + 1e-6 || B[k][1] <= A[k][0] + 1e-6); };
const pieces = (doc: Doc, joined = false) => explodePieces(doc, new GeometryEngine(), joined);

describe('exploded view', () => {
  it('moves parts straight out from the middle, both sides alike', () => {
    const doc = createDoc();
    for (const x of [-30, 0, 30]) addPart(doc, { shape: 'box', name: `Box ${x}`, params: { width: 20, depth: 20, height: 20 }, position: [x, 0, 10] });
    const [l, m, r] = pieces(doc);
    expect(m.offset).toEqual([0, 0, 0]);
    expect(l.offset[0]).toBeLessThan(-40);
    expect(r.offset[0]).toBeCloseTo(-l.offset[0], 6);
    expect([l.offset[1], l.offset[2], r.offset[1], r.offset[2]].every((v) => Math.abs(v) < 1e-9)).toBe(true);
  });

  it('draws a shaft out of its bearing and a board out of its housing, along the clear way', () => {
    const doc = createDoc();
    addPart(doc, { shape: 'tube', name: 'Bearing', params: { outer_diameter: 40, inner_diameter: 20, height: 12 }, position: [0, 0, 60] });
    addPart(doc, { shape: 'cylinder', name: 'Shaft', params: { diameter: 20, height: 80 }, position: [0, 0, 60] });
    const [a, b] = pieces(doc);
    expect(apart(a, b, CLEAR_AT)).toBe(true);
    expect(Math.hypot(a.offset[0] - b.offset[0], a.offset[1] - b.offset[1])).toBeLessThan(1e-6);
    const box = createDoc();
    addPart(box, { shape: 'box', name: 'Housing', params: { width: 100, depth: 60, height: 40, wall: 3 }, position: [0, 0, 20] });
    addPart(box, { shape: 'box', name: 'Board', params: { width: 80, depth: 40, height: 2 }, position: [0, 0, 20] });
    const [h, c] = pieces(box);
    expect(apart(h, c, CLEAR_AT)).toBe(true);
  });

  it('never goes below where the design stands, at any spread', () => {
    const list = pieces(goKartDoc());
    const floor = Math.min(...list.map((p) => span(p)[2][0]));
    for (const t of [0.2, 0.5, 1]) expect(Math.min(...list.map((p) => span(p, t)[2][0]))).toBeGreaterThan(floor - 1e-3);
  });

  it('takes joined bodies back to their parts when asked, as they look in the body', () => {
    const doc = createDoc();
    const a = addPart(doc, { shape: 'box', name: 'Base', params: { width: 60, depth: 60, height: 10 }, position: [0, 0, 5] });
    const b = addPart(doc, { shape: 'cylinder', name: 'Post', params: { diameter: 20, height: 40 }, position: [0, 0, 30] });
    const u = combine(doc, 'union', a, [b], 'Stand');
    const hole = addPart(doc, { shape: 'cylinder', name: 'Bore', params: { diameter: 8, height: 100 }, position: [0, 0, 20] });
    combine(doc, 'subtract', u, [hole], 'Drilled stand');
    expect(takeApartByDefault(doc)).toBe(true);
    expect(pieces(doc)).toHaveLength(1);
    const two = pieces(doc, true);
    expect(two).toHaveLength(2);
    // the bore goes through both
    expect(two.every((p) => p.mesh.indices.length / 3 > 40)).toBe(true);
    expect(apart(two[0], two[1], CLEAR_AT)).toBe(true);
  });

  it('spreads the kart quickly, most of it clear of the rest', () => {
    const doc = goKartDoc(), engine = new GeometryEngine();
    explodePieces(doc, engine);
    const t0 = performance.now(), list = explodePieces(doc, engine), ms = performance.now() - t0;
    expect(list.length).toBeGreaterThan(20);
    let close = 0;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (!apart(list[i], list[j], CLEAR_AT)) close++;
    let before = 0;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (!apart(list[i], list[j], 0)) before++;
    expect(ms).toBeLessThan(2500);
    expect(close).toBeLessThan(0.35 * before);
  });
});
