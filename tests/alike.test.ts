/** Telling copies of a part from its mirror image and from parts that only look like it. */
import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc } from '../src/core/doc';
import { compareShapes, shapePrint } from '../src/core/alike';
import type { Vec2, Vec3 } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

type Build = (doc: ReturnType<typeof createDoc>) => string;
const solid = (build: Build) => { const doc = createDoc(), engine = new GeometryEngine(); return engine.worldSolid(doc, build(doc))!; };
/** Compares a part with itself turned and moved, and with its mirror image turned and moved. */
const both = (build: Build) => {
  const s = solid(build), turned = s.rotate([31, 57, 113]).translate([400, -90, 35]), other = s.mirror([1, 0, 0]).rotate([-20, 75, 10]).translate([0, 800, 5]);
  const a = shapePrint(s);
  return [compareShapes(a, shapePrint(turned)), compareShapes(a, shapePrint(other))];
};
const box = (size: Vec3, position: Vec3 = [0, 0, 0]) => ({ shape: 'box' as const, name: 'Box', params: { width: size[0], depth: size[1], height: size[2] }, position });

describe('the same part', () => {
  it('is found however it is turned, and a part that is its own mirror image is one part', () => {
    expect(both((d) => addPart(d, box([40, 30, 20])))).toEqual(['same', 'same']);
    expect(both((d) => addPart(d, { shape: 'cylinder', name: 'Wheel', params: { diameter: 120, height: 30 }, position: [0, 0, 0] }))).toEqual(['same', 'same']);
    // a wheel with a hub on one side only
    expect(both((d) => combine(d, 'union', addPart(d, { shape: 'cylinder', name: 'Wheel', params: { diameter: 90, height: 20 }, position: [0, 0, 0] }), [addPart(d, { shape: 'cylinder', name: 'Hub', params: { diameter: 30, height: 18 }, position: [0, 0, 15] })], 'Wheel'))).toEqual(['same', 'same']);
    // a flat bracket turned over is its own mirror image
    const L: Vec2[] = [[0, 0], [80, 0], [80, 12], [12, 12], [12, 50], [0, 50]];
    expect(both((d) => addPart(d, { shape: 'extrude', name: 'Bracket', params: { points: L, height: 6 }, position: [0, 0, 0] }))).toEqual(['same', 'same']);
  });

  it('is not its left-hand twin', () => {
    // a corner block with three different arms
    expect(both((d) => combine(d, 'union', addPart(d, box([60, 10, 10], [25, 0, 0])), [addPart(d, box([10, 40, 10], [0, 15, 0])), addPart(d, box([10, 10, 25], [0, 0, 7.5]))], 'Corner'))).toEqual(['same', 'mirrored']);
    // two blades set at an angle, the same from either end
    expect(both((d) => combine(d, 'union', addPart(d, { shape: 'cylinder', name: 'Hub', params: { diameter: 12, height: 14 }, position: [0, 0, 0] }), [-1, 1].map((k) => addPart(d, { ...box([50, 12, 2], [k * 28, 0, 0]), rotation: [k * 25, 0, 0] })), 'Propeller'))).toEqual(['same', 'mirrored']);
  });

  it('is not one of nearly the same size', () => {
    const print = (h: number, d = 10) => shapePrint(solid((doc) => addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: d, height: h }, position: [0, 0, 0] })));
    expect(compareShapes(print(40), print(40.1))).toBe(null);
    expect(compareShapes(print(40), print(10, 20))).toBe(null);
  });
});
