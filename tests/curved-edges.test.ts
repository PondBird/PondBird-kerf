import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine, kernel } from '../src/core/kernel';
import { addPart, createDoc, combine } from '../src/core/doc';
import { findEdges, sharpTooBig } from '../src/core/edges';
import { roundEdges } from '../src/core/build';

beforeAll(async () => { await initKernel(); });

describe('rounding curved edges', () => {
  it('finds the rims of a tube and the edge of a hole as curved edges', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 40, depth: 40, height: 10 }, position: [0, 0, 5] });
    const hole = addPart(doc, { shape: 'cylinder', params: { diameter: 10, height: 30 }, position: [0, 0, 5] });
    const cut = combine(doc, 'subtract', plate, [hole], 'Plate');
    const { sharp, curved } = findEdges(engine.localSolid(doc, cut)!);
    expect(sharp).toHaveLength(12);
    expect(curved).toHaveLength(2);
    for (const c of curved) {
      expect(c.closed).toBe(true);
      expect(c.convex).toBe(true);
      expect(c.length).toBeGreaterThan(30);
      expect(c.length).toBeLessThan(31.5);
      expect(c.limit).toBe(Infinity);
    }
    engine.dispose();
  });

  it('rounds the hole edge on top, the rim of a boss and the corner where the boss meets the plate', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const boss = addPart(doc, { shape: 'cylinder', params: { diameter: 16, height: 10 }, position: [15, 0, 15] });
    const hole = addPart(doc, { shape: 'cylinder', params: { diameter: 8, height: 30 }, position: [-15, 0, 5] });
    const joined = combine(doc, 'union', plate, [boss], 'Joined');
    const part = combine(doc, 'subtract', joined, [hole], 'Part');
    const vol = () => engine.worldSolid(doc, part)!.volume();
    const before = vol();
    const { curved } = findEdges(engine.localSolid(doc, part)!);
    // hole top and bottom, boss rim, boss base (inside corner)
    expect(curved).toHaveLength(4);
    expect(curved.filter((c) => !c.convex)).toHaveLength(1);
    const rim = curved.find((c) => c.convex && c.limit < Infinity)!;
    expect(rim.limit).toBeGreaterThan(7.5);
    expect(rim.limit).toBeLessThan(8.5);
    const msg = roundEdges(doc, engine, part, 'top', 'round', 2);
    expect(msg).toMatch(/Rounded 7 top edges/);
    const errs = engine.evaluate(doc).errors;
    expect(errs.get(part)).toBeUndefined();
    const after = vol();
    // cut from 4 box edges, the hole edge and the boss rim; added at the boss's foot
    const removed = before - after;
    expect(removed).toBeGreaterThan(50);
    // solid where the boss meets the plate (the inside round), gone at the boss's rim and the hole's edge
    const s = engine.worldSolid(doc, part)!;
    const has = (x: number, y: number, z: number) => {
      const c = kernel().Manifold.cube([0.05, 0.05, 0.05], true).translate([x, y, z]);
      const i = s.intersect(c);
      const v = i.volume();
      c.delete(); i.delete();
      return v > 1e-6;
    };
    expect(has(15 + 8 + 0.3, 0, 10.2)).toBe(true);
    expect(has(15 + 8 - 0.1, 0, 19.9)).toBe(false);
    expect(has(-15 - 4 - 0.1, 0, 9.9)).toBe(false);
    expect(has(-15 - 4 - 0.1, 0, 0.1)).toBe(true);
    expect(has(15, 0, 19.9)).toBe(true);
    s.delete();
    engine.dispose();
  });

  it('refuses a round bigger than a cylinder end', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 40, depth: 40, height: 4 }, position: [0, 0, 2] });
    const peg = addPart(doc, { shape: 'cylinder', params: { diameter: 6, height: 10 }, position: [0, 0, 9] });
    const part = combine(doc, 'union', plate, [peg], 'Peg plate');
    roundEdges(doc, engine, part, 'outside', 'round', 1);
    expect(engine.evaluate(doc).errors.get(part)).toBeUndefined();
    const n = doc.nodes[part];
    n.edges = n.edges!.map((e) => ({ ...e, size: 4 }));
    expect(engine.evaluate(doc).errors.get(part)).toMatch(/bigger than the curve it follows \(radius 3 mm\)/);
    engine.dispose();
  });

  it('rounds the top of a box with rounded corners all the way round, corners included', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const box = addPart(doc, { shape: 'box', params: { width: 50, depth: 30, height: 12, corner_radius: 6 }, position: [0, 0, 6] });
    const before = engine.worldSolid(doc, box)!.volume();
    const msg = roundEdges(doc, engine, box, 'top', 'round', 2);
    // four straight edges and four corner arcs
    expect(msg).toMatch(/Rounded 8 top edges/);
    expect(engine.evaluate(doc).errors.get(box)).toBeUndefined();
    const s = engine.worldSolid(doc, box)!;
    // a quarter-round of 2 mm all round the top: (1 - pi/4) * 4 mm² of section along the perimeter
    const perimeter = 2 * (50 - 12) + 2 * (30 - 12) + 2 * Math.PI * 6;
    const expected = (1 - Math.PI / 4) * 4 * perimeter;
    expect(before - s.volume()).toBeGreaterThan(expected * 0.85);
    expect(before - s.volume()).toBeLessThan(expected * 1.15);
    s.delete();
    engine.dispose();
  });

  it('refuses a straight-edge round wider than the face beside it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const { sharp } = findEdges(engine.localSolid(doc, plate)!);
    const long = sharp.find((e) => Math.abs(e.length - 60) < 1e-6 && Math.abs(e.n1[2]) + Math.abs(e.n2[2]) > 0.5)!;
    expect(Math.min(long.w1!, long.w2!)).toBeCloseTo(10, 6);
    expect(sharpTooBig(long, 'round', 8)).toBeNull();
    expect(sharpTooBig(long, 'round', 12)).toMatch(/wider than the face beside the edge \(10 mm\): use 9\.9\d mm or less/);
    expect(() => roundEdges(doc, engine, plate, 'top', 'round', 50)).toThrow(/no top edges long enough/);
    engine.dispose();
  });
});
