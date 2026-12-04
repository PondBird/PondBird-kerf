import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, worldMatrix } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { addEdges, addMeshingGear, autoConnect, buildOutline, drillHole, roundEdges, thicknessAt } from '../src/core/build';
import type { Doc, PartNode } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const volume = (engine: GeometryEngine, doc: Doc, id: string) => {
  const m = engine.worldSolid(doc, id)!;
  const v = m.volume();
  m.delete();
  return v;
};

describe('beginner building tools', () => {
  it('drills through a plate where it is clicked, and keeps one Cut for many holes', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 60, depth: 40, height: 5 }, position: [0, 0, 2.5] });
    expect(thicknessAt(engine, doc, plate, [10, 5, 5], [0, 0, 1])).toBeCloseTo(5, 3);
    const a = drillHole(doc, engine, { body: plate, point: [10, 5, 5], normal: [0, 0, 1], size: 'CUSTOM', diameter: 6, depth: 'through' });
    expect(a.message).toMatch(/Ø6 mm hole through 5 mm/);
    const v1 = volume(engine, doc, a.body);
    expect(60 * 40 * 5 - v1).toBeGreaterThan(Math.PI * 9 * 5 * 0.97);
    expect(60 * 40 * 5 - v1).toBeLessThan(Math.PI * 9 * 5 * 1.01);
    const b = drillHole(doc, engine, { body: a.body, point: [-20, -10, 5], normal: [0, 0, 1], size: 'M3', depth: 'through' });
    expect(b.body).toBe(a.body);
    expect(doc.order).toEqual([a.body]);
    // into the side, blind
    const c = drillHole(doc, engine, { body: a.body, point: [30, 0, 2.5], normal: [1, 0, 0], size: 'CUSTOM', diameter: 2, depth: 8 });
    const hole = new Vector3().setFromMatrixPosition(worldMatrix(doc, c.hole));
    expect(hole.x).toBeCloseTo(30 + 0.5 - (8.5) / 2, 3);
    expect(volume(engine, doc, c.body)).toBeCloseTo(v1 - Math.PI * (3.4 / 2) ** 2 * 5 - Math.PI * 1 * 8, -1);
  });

  it('raises a drawn outline from a face, and cuts one into it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const block = addPart(doc, { shape: 'box', params: { width: 50, depth: 50, height: 10 }, position: [0, 0, 5] });
    const square: [number, number][] = [[0, 0], [20, 0], [20, 10], [0, 10]];
    const up = buildOutline(doc, { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0], points: square, height: 4, mode: 'add' });
    expect(volume(engine, doc, up.id)).toBeCloseTo(800, 3);
    const m = engine.worldSolid(doc, up.id)!.boundingBox();
    expect(m.min).toEqual([0, 0, 10].map((v) => expect.closeTo(v, 4)));
    expect(m.max).toEqual([20, 10, 14].map((v) => expect.closeTo(v, 4)));
    const down = buildOutline(doc, { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0], points: square.map(([x, y]) => [x - 20, y - 20]), height: 3, mode: 'cut', body: block });
    expect(volume(engine, doc, down.body!)).toBeCloseTo(50 * 50 * 10 - 600, 2);
  });

  it('rounds every edge of a plain box with its own setting, and the top edges of anything', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const box = addPart(doc, { shape: 'box', params: { width: 30, depth: 20, height: 10 } });
    expect(roundEdges(doc, engine, box, 'all', 'round', 2)).toMatch(/every edge/);
    expect((doc.nodes[box] as PartNode).params.edge_radius).toBe(2);
    const plate = addPart(doc, { shape: 'box', params: { width: 30, depth: 20, height: 10 }, position: [50, 0, 0] });
    const msg = roundEdges(doc, engine, plate, 'top', 'chamfer', 1);
    expect(msg).toMatch(/4 top edges/);
    expect(volume(engine, doc, plate)).toBeCloseTo(6000 - 0.5 * (2 * 30 + 2 * 20) + 4 / 3, 2);
    expect(roundEdges(doc, engine, plate, 'upright', 'round', 2)).toMatch(/4 upright edges/);
    expect(doc.nodes[plate].edges).toHaveLength(8);
  });

  it('still finds the edges beside one that is already rounded', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const box = addPart(doc, { shape: 'box', params: { width: 40, depth: 40, height: 20 }, position: [0, 0, 10] });
    addEdges(doc, box, [{ kind: 'round', size: 2, n1: [0, -1, 0], n2: [0, 0, 1], at: [0, -20, 10] }]);
    expect(roundEdges(doc, engine, box, 'top', 'round', 2)).toMatch(/3 top edges/);
  });

  it('adds a gear that meshes, and connects a gear to a motor without picking features', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const a = addPart(doc, { shape: 'gear', name: 'Driver', params: { module: 1.5, teeth: 18, thickness: 5, bore_diameter: 4 } });
    const { id, result } = addMeshingGear(doc, a, 30);
    expect(result.message).toMatch(/36 mm apart/);
    const ca = new Vector3().setFromMatrixPosition(worldMatrix(doc, a)), cb = new Vector3().setFromMatrixPosition(worldMatrix(doc, id));
    expect(ca.distanceTo(cb)).toBeCloseTo(36, 3);
    const A = engine.worldSolid(doc, a)!, B = engine.worldSolid(doc, id)!, I = A.intersect(B);
    expect(I.volume()).toBeLessThan(0.5);
    A.delete(); B.delete(); I.delete();

    const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [100, 0, 20] });
    const r = autoConnect(doc, a, motor, 'grip');
    expect(r.message).toMatch(/shaft/);
    expect((doc.nodes[a] as PartNode).params.bore_diameter).toBe(2);
    expect(() => autoConnect(doc, addPart(doc, { shape: 'box' }), motor)).toThrow(/Nothing to connect/);
  });
});
