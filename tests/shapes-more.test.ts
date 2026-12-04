import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine, buildPart } from '../src/core/kernel';
import { addPart, createDoc, normalizeParams } from '../src/core/doc';
import { sharpEdges } from '../src/core/edges';
import type { PartNode, ShapeParams, ShapeType } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const part = (shape: ShapeType, params: ShapeParams = {}): PartNode => ({
  id: 'p', kind: 'part', shape, params: normalizeParams(shape, params), name: 'p', parent: null,
  position: [0, 0, 0], rotation: [0, 0, 0], visible: true, material: 'pla',
});
const measure = (shape: ShapeType, params: ShapeParams = {}) => {
  const m = buildPart(part(shape, params));
  const r = { volume: m.volume(), box: m.boundingBox() };
  m.delete();
  return r;
};
const size = (b: { min: number[]; max: number[] }) => b.max.map((v, i) => v - b.min[i]);

describe('more shapes', () => {
  it('builds wedges, pyramids, polygons and stars to size', () => {
    expect(measure('wedge', { width: 30, depth: 40, height: 20 }).volume).toBeCloseTo(30 * 40 * 20 / 2, 1);
    expect(measure('pyramid', { width: 30, depth: 30, height: 25 }).volume).toBeCloseTo(30 * 30 * 25 / 3, 1);
    expect(measure('polygon', { sides: 6, diameter: 30, height: 10 }).volume).toBeCloseTo(1.5 * Math.sqrt(3) * 15 * 15 * 10, 0);
    const star = measure('star', { sides: 5, outer_diameter: 40, inner_diameter: 18, height: 5 });
    expect(size(star.box)[1]).toBeGreaterThan(36);
    expect(star.volume).toBeGreaterThan(0);
  });

  it('writes text in raised letters', () => {
    const t = measure('text', { text: 'Kerf 1', letter_height: 10, height: 2 });
    const [w, h, d] = size(t.box);
    // six characters 5.6 units apart at 10/6 mm a unit, from the K's stem to the 1's foot (x = 3), plus the stroke
    expect(w).toBeCloseTo((5 * 5.6 + 3) * 10 / 6 + 0.9 * 10 / 6, 1);
    expect(h).toBeGreaterThan(10);
    expect(h).toBeLessThan(12);
    expect(d).toBeCloseTo(2, 5);
    expect(() => normalizeParams('text', { text: 'a~b' })).toThrow(/"~"/);
  });

  it('makes structural sections', () => {
    expect(measure('section', { section: 'angle', width: 20, height: 20, thickness: 3, length: 100 }).volume).toBeCloseTo((20 * 3 + 17 * 3) * 100, 0);
    expect(measure('section', { section: 'box', width: 20, height: 30, thickness: 2, length: 50 }).volume).toBeCloseTo((20 * 30 - 16 * 26) * 50, 0);
    const ch = measure('section', { section: 'channel', width: 30, height: 15, thickness: 2, length: 10 });
    expect(size(ch.box)).toEqual([10, 30, 15].map((x) => expect.closeTo(x, 5)));
  });

  it('hollows boxes, cylinders, polygons and outlines', () => {
    expect(measure('box', { width: 40, depth: 40, height: 20, wall: 2, open_top: true }).volume).toBeCloseTo(40 * 40 * 20 - 36 * 36 * 18, 0);
    expect(measure('box', { width: 40, depth: 40, height: 20, wall: 2 }).volume).toBeCloseTo(40 * 40 * 20 - 36 * 36 * 16, 0);
    const cup = measure('cylinder', { diameter: 30, height: 40, wall: 2, open_top: true }).volume;
    expect(cup).toBeCloseTo(Math.PI * (15 * 15 * 40 - 13 * 13 * 38), -2);
    expect(measure('polygon', { sides: 4, diameter: 20 * Math.SQRT2, height: 10, wall: 1, open_top: true }).volume).toBeCloseTo(20 * 20 * 10 - 18 * 18 * 9, 0);
    expect(() => normalizeParams('box', { width: 10, depth: 10, height: 10, wall: 5 })).toThrow(/wall/);
  });

  it('rounds and bevels primitives', () => {
    const plain = 40 * 30 * 10;
    const ch = measure('box', { width: 40, depth: 30, height: 10, chamfer: 1 }).volume;
    expect(ch).toBeLessThan(plain);
    expect(ch).toBeGreaterThan(plain - 1 * 1 / 2 * (4 * 40 + 4 * 30 + 4 * 10) - 1);
    const r = 2, cyl = measure('cylinder', { diameter: 20, height: 10, edge_radius: r }).volume;
    const sharp = measure('cylinder', { diameter: 20, height: 10 }).volume;
    // each rounded end loses a ring of (r² − πr²/4) section, a little inside the rim (Pappus)
    const ring = (r * r - Math.PI * r * r / 4) * 2 * Math.PI * (10 - r + 4 * r / (3 * (4 - Math.PI)) * 0);
    expect(sharp - cyl).toBeGreaterThan(ring * 2 * 0.9);
    expect(sharp - cyl).toBeLessThan(2 * (r * r - Math.PI * r * r / 4) * 2 * Math.PI * 10);
    const rounded = measure('extrude', { points: [[0, 0], [40, 0], [40, 20], [0, 20]], height: 5, corner_radius: 4 }).volume;
    // four corners, each losing r² − πr²/4
    expect(rounded).toBeCloseTo((40 * 20 - 4 * (16 - 4 * Math.PI)) * 5, -1);
    expect(measure('hole', { size: 'custom', diameter: 5, depth: 10 }).volume).toBeCloseTo(Math.PI * 2.5 * 2.5 * 10, -1);
  });
});

describe('rounding edges', () => {
  it('finds the twelve edges of a box', () => {
    const m = buildPart(part('box', { width: 40, depth: 30, height: 10 }));
    const edges = sharpEdges(m);
    m.delete();
    expect(edges).toHaveLength(12);
    expect(edges.every((e) => e.convex)).toBe(true);
    expect(edges.map((e) => Math.round(e.length)).sort((a, b) => a - b)).toEqual([10, 10, 10, 10, 30, 30, 30, 30, 40, 40, 40, 40]);
  });

  it('rounds and bevels an outside edge, and follows it when the body changes size', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'box', params: { width: 40, depth: 30, height: 10 } });
    const engine = new GeometryEngine();
    const vol = () => engine.evaluate(doc).bodies.get(id)!.volume();
    // the edge between the top and the +X end, 30 long
    doc.nodes[id].edges = [{ kind: 'round', size: 3, n1: [1, 0, 0], n2: [0, 0, 1], at: [20, 0, 5] }];
    expect(vol()).toBeCloseTo(40 * 30 * 10 - 30 * (9 - 9 * Math.PI / 4), 0);
    doc.nodes[id].edges = [{ kind: 'chamfer', size: 2, n1: [1, 0, 0], n2: [0, 0, 1], at: [20, 0, 5] }];
    expect(vol()).toBeCloseTo(40 * 30 * 10 - 30 * 2, 1);
    // longer box: the edge moved 10 mm, the bevel goes with it
    (doc.nodes[id] as PartNode).params.width = 60;
    const r = engine.evaluate(doc);
    expect(r.errors.get(id)).toBeUndefined();
    expect(r.bodies.get(id)!.volume()).toBeCloseTo(60 * 30 * 10 - 30 * 2, 1);
  });

  it('fills an inside corner and rounds edges of joined bodies', () => {
    const doc = createDoc();
    // an L: a 40 × 20 × 5 base with a 5 × 20 × 25 upright on its left end
    const id = addPart(doc, { shape: 'extrude', params: { points: [[0, 0], [40, 0], [40, 5], [5, 5], [5, 30], [0, 30]], height: 20 } });
    const engine = new GeometryEngine();
    const before = engine.evaluate(doc).bodies.get(id)!.volume();
    // the inside corner: base top (+Y in the outline's frame) meets the upright's face (+X)
    doc.nodes[id].edges = [{ kind: 'round', size: 2, n1: [1, 0, 0], n2: [0, 1, 0], at: [5, 5, 0] }];
    const after = engine.evaluate(doc).bodies.get(id)!.volume();
    expect(after - before).toBeCloseTo(20 * (4 - Math.PI), 1);
  });

  it('says when a rounded edge has gone', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'box' });
    doc.nodes[id].edges = [{ kind: 'round', size: 1, n1: [0, 0, 1], n2: [0.7071, 0, 0.7071], at: [0, 0, 0] }];
    const r = new GeometryEngine().evaluate(doc);
    expect(r.errors.get(id)).toMatch(/no longer there/);
    expect(r.bodies.get(id)).toBeDefined();
  });
});
