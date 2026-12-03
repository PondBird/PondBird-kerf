import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, worldMatrix } from '../src/core/doc';
import { faceBySide, planarFaces, toFaceRef } from '../src/sim/faces';
import { finishResult, prepareSimulation, runSimulation, sampleField, SimError } from '../src/sim/run';
import { solve } from '../src/sim/fea';
import type { Doc } from '../src/core/types';

beforeAll(async () => {
  await initKernel();
});

function beamDoc(rotZ = 0) {
  const doc = createDoc();
  const id = addPart(doc, { shape: 'box', params: { width: 100, depth: 10, height: 10 }, rotation: [0, 0, rotZ], material: 'steel_1018' });
  return { doc, id };
}

function setup(doc: Doc, engine: GeometryEngine, id: string, fixedSide: '-x' | '-y', loadSide: '+x' | '+y') {
  const solid = engine.localSolid(doc, id)!;
  const faces = planarFaces(solid);
  const W = worldMatrix(doc, id);
  doc.sim = {
    body: id,
    fixed: [toFaceRef(faceBySide(faces, W, fixedSide))],
    loads: [{ face: toFaceRef(faceBySide(faces, W, loadSide)), force: [0, 0, -100] }],
    resolution: 'coarse',
  };
}

describe('stress simulation', () => {
  it('finds the six flat faces of a box', () => {
    const { doc, id } = beamDoc();
    const engine = new GeometryEngine();
    const faces = planarFaces(engine.localSolid(doc, id)!);
    expect(faces.length).toBe(6);
    expect(faces.reduce((s, f) => s + f.area, 0)).toBeCloseTo(2 * (1000 + 1000 + 100), 3);
  });

  it('cantilever beam matches beam theory', async () => {
    const { doc, id } = beamDoc();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    setup(doc, engine, id, '-x', '+x');
    const r = await runSimulation(doc, engine);
    const E = 205000, I = 10 ** 4 / 12;
    const theory = (100 * 100 ** 3) / (3 * E * I); // 0.195 mm
    expect(r.converged).toBe(true);
    expect(r.maxDisplacement / theory).toBeGreaterThan(0.9);
    expect(r.maxDisplacement / theory).toBeLessThan(1.12);
    // root bending stress M c / I = 60 MPa; the voxel model reads a little lower at element centres
    expect(r.maxStress).toBeGreaterThan(40);
    expect(r.maxStress).toBeLessThan(90);
    expect(r.safetyFactor).toBeCloseTo(370 / r.maxStress, 6);
    expect(r.maxStressAt[0]).toBeLessThan(-35); // near the fixed end
    expect(r.maxDisplacementAt[0]).toBeGreaterThan(45); // at the free end
    // sampling at the tip returns the tip deflection
    const s = sampleField(r, [50, 0, 0, -50, 0, 0]);
    expect(-s.displacement[2]).toBeCloseTo(r.maxDisplacement, 1);
    expect(Math.abs(s.displacement[5])).toBeLessThan(1e-3);
  });

  it('applies world-axis loads to a rotated body', async () => {
    const { doc, id } = beamDoc(90); // beam now runs along world Y
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    setup(doc, engine, id, '-y', '+y');
    const r = await runSimulation(doc, engine);
    expect(r.maxDisplacement).toBeGreaterThan(0.17);
    expect(r.maxDisplacement).toBeLessThan(0.22);
    expect(r.maxDisplacementAt[1]).toBeGreaterThan(45);
  });

  it('reports setup problems in plain language', () => {
    const { doc, id } = beamDoc();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    doc.sim = { body: id, fixed: [], loads: [], resolution: 'coarse' };
    expect(() => prepareSimulation(doc, engine)).toThrow(SimError);
    expect(() => prepareSimulation(doc, engine)).toThrow(/fixed face/);
    setup(doc, engine, id, '-x', '+x');
    doc.sim!.fixed = [{ normal: [0, 1, 0], offset: 99 }];
    expect(() => prepareSimulation(doc, engine)).toThrow(/no longer on the body/);
  });

  it('captures plate thickness exactly (no voxel rounding)', async () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'box', params: { width: 100, depth: 20, height: 6 }, material: 'aluminum_6061' });
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    setup(doc, engine, id, '-x', '+x');
    doc.sim!.loads[0].force = [0, 0, -150];
    const r = await runSimulation(doc, engine);
    const theory = (150 * 100 ** 3) / (3 * 68900 * ((20 * 6 ** 3) / 12)); // 2.02 mm
    expect(r.maxDisplacement / theory).toBeGreaterThan(0.93);
    expect(r.maxDisplacement / theory).toBeLessThan(1.07);
  });

  it('solves inline with the prepared problem', () => {
    const { doc, id } = beamDoc();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    setup(doc, engine, id, '-x', '+x');
    const prep = prepareSimulation(doc, engine);
    const r = finishResult(prep, solve(prep.problem), 0);
    expect(r.elements).toBeGreaterThan(3000);
    expect(r.elements).toBeLessThan(8000);
  });
});

describe('example design', () => {
  it('builds the motor mount and runs its stress test', async () => {
    const { exampleDoc } = await import('../src/templates');
    const doc = exampleDoc();
    const engine = new GeometryEngine();
    const r = engine.evaluate(doc);
    expect([...r.errors.entries()]).toEqual([]);
    expect(doc.order.length).toBe(1);
    const solid = r.bodies.get(doc.order[0])!;
    expect(solid.genus()).toBe(7); // bore + 4 screw holes + 2 slots
    doc.sim!.resolution = 'coarse';
    const res = await runSimulation(doc, engine);
    expect(res.converged).toBe(true);
    expect(res.maxStress).toBeGreaterThan(2);
    expect(res.safetyFactor).toBeGreaterThan(3);
    expect(res.maxDisplacementAt[2]).toBeGreaterThan(40); // top of the upright moves most
  });
});

describe('templates', () => {
  it('builds the shelf bracket and runs its stress test', async () => {
    const { shelfBracketDoc } = await import('../src/templates');
    const doc = shelfBracketDoc();
    const engine = new GeometryEngine();
    const r = engine.evaluate(doc);
    expect([...r.errors.entries()]).toEqual([]);
    expect(doc.order.length).toBe(1);
    const solid = r.bodies.get(doc.order[0])!;
    expect(solid.genus()).toBe(4); // two wall screws, two shelf screws
    const world = engine.worldSolid(doc, doc.order[0])!;
    const box = world.boundingBox();
    world.delete();
    expect(box.min[1]).toBeCloseTo(0, 6); // flat against the wall
    expect(box.max[2]).toBeCloseTo(90, 6);
    doc.sim!.resolution = 'coarse';
    const res = await runSimulation(doc, engine);
    expect(res.converged).toBe(true);
    expect(res.warnings).toEqual([]);
    expect(res.safetyFactor).toBeGreaterThan(1.5);
    expect(res.maxDisplacementAt[1]).toBeGreaterThan(80); // the free end of the arm moves most
  });

  it('meshes the gear pair without overlap', async () => {
    const { gearPairDoc } = await import('../src/templates');
    const { findInterference } = await import('../src/core/analysis');
    const doc = gearPairDoc();
    const engine = new GeometryEngine();
    const r = engine.evaluate(doc);
    expect([...r.errors.entries()]).toEqual([]);
    expect(findInterference(doc, engine, doc.order)).toEqual([]);
    // without the half-tooth turn the teeth would collide, so the check above is meaningful
    const wheel = doc.nodes[doc.order[1]];
    wheel.rotation = [0, 0, 0];
    expect(findInterference(doc, new GeometryEngine(), doc.order).length).toBe(1);
  });
});
