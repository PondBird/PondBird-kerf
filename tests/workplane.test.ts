import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, combine } from '../src/core/doc';
import { gridSpacing, workPlaneFor } from '../src/core/workplane';

beforeAll(async () => { await initKernel(); });

describe('drawing grid on a face', () => {
  it('sits on the top, front and right faces of a box, starting at the lower-left corner as seen', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const box = addPart(doc, { shape: 'box', name: 'Box', params: { width: 40, depth: 20, height: 10 }, position: [0, 0, 5] });
    const top = workPlaneFor(doc, engine, box, 'top')!;
    expect(top.label).toBe('the top of Box');
    expect(top.origin).toEqual([-20, -10, 10]);
    expect([top.width, top.height]).toEqual([40, 20]);
    expect([top.step, top.major]).toEqual([1, 10]);
    expect(top.flat).toBe(true);
    // the grid reaches past the part, on whole squares
    expect(top.extent.u0).toBeLessThan(0);
    expect(top.extent.u1).toBeGreaterThan(40);
    expect(Number.isInteger(top.extent.u0 / top.step)).toBe(true);
    const front = workPlaneFor(doc, engine, box, 'front')!;
    expect(front.origin).toEqual([-20, -10, 0]);
    expect([front.width, front.height]).toEqual([40, 10]);
    expect(front.normal).toEqual([0, -1, 0]);
    const right = workPlaneFor(doc, engine, box, 'right')!;
    expect(right.origin).toEqual([20, -10, 0]);
    expect([right.width, right.height]).toEqual([20, 10]);
    engine.dispose();
  });

  it('picks the main face of a stepped part, and touches a cylinder from the side', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = addPart(doc, { shape: 'box', params: { width: 100, depth: 60, height: 10 }, position: [0, 0, 5] });
    const boss = addPart(doc, { shape: 'cylinder', params: { diameter: 12, height: 8 }, position: [30, 0, 14] });
    const part = combine(doc, 'union', base, [boss], 'Base');
    const top = workPlaneFor(doc, engine, part, 'top')!;
    expect(top.origin[2]).toBeCloseTo(10, 6);
    expect(top.width).toBeCloseTo(100, 4);
    expect(top.step).toBe(2);
    const rod = addPart(doc, { shape: 'cylinder', name: 'Rod', params: { diameter: 20, height: 50 }, position: [0, 200, 25] });
    const side = workPlaneFor(doc, engine, rod, 'front')!;
    expect(side.flat).toBe(false);
    expect(side.origin[1]).toBeCloseTo(190, 1);
    expect(side.height).toBeCloseTo(50, 4);
    engine.dispose();
  });

  it('chooses a spacing to suit the size', () => {
    expect(gridSpacing(20)).toEqual({ step: 0.5, major: 5 });
    expect(gridSpacing(40)).toEqual({ step: 1, major: 10 });
    expect(gridSpacing(250)).toEqual({ step: 5, major: 50 });
    expect(gridSpacing(900)).toEqual({ step: 20, major: 100 });
  });
});
