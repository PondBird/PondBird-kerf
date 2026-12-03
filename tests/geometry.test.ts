import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import {
  addPart, combine, createDoc, createPattern, deleteNodes, duplicate, getNode, ungroup, updateNode, worldTransform,
} from '../src/core/doc';
import { clearance, findInterference, massProperties } from '../src/core/analysis';
import { evalLength } from '../src/core/expr';

beforeAll(async () => {
  await initKernel();
});

const PI = Math.PI;

describe('primitives', () => {
  it('builds a box with exact volume and mass', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'box', params: { width: 80, depth: 40, height: 5 } });
    const eng = new GeometryEngine();
    const r = eng.evaluate(doc);
    const mp = massProperties(doc, id, r.bodies.get(id)!);
    expect(mp.volume).toBeCloseTo(16000, 3);
    expect(mp.mass).toBeCloseTo(16 * 2.7, 3); // 16 cm³ of aluminium
    expect(mp.size).toEqual([80, 40, 5]);
    expect(mp.centerOfMass).toEqual([0, 0, 0]);
  });

  it('builds every shape without errors', () => {
    const doc = createDoc();
    for (const shape of ['box', 'cylinder', 'tube', 'cone', 'sphere', 'torus', 'slot', 'hole', 'gear', 'extrude', 'revolve'] as const) {
      addPart(doc, { shape });
    }
    const rounded = addPart(doc, { shape: 'box', params: { width: 40, depth: 40, height: 20, corner_radius: 5 } });
    addPart(doc, { shape: 'box', params: { edge_radius: 3 } });
    addPart(doc, { shape: 'hole', params: { size: 'M8', head: 'counterbore', depth: 20 } });
    addPart(doc, { shape: 'hole', params: { size: 'M5', head: 'countersink', depth: 12 } });
    addPart(doc, { shape: 'cone', params: { bottom_diameter: 0, top_diameter: 20, height: 10 } });
    const r = new GeometryEngine().evaluate(doc);
    expect([...r.errors.entries()]).toEqual([]);
    expect(r.bodies.size).toBe(doc.order.length);
    for (const m of r.bodies.values()) expect(m.volume()).toBeGreaterThan(0);
    // rounded corners remove (4 - π) r² of area from the footprint
    expect(r.bodies.get(rounded)!.volume() / ((1600 - (4 - PI) * 25) * 20)).toBeCloseTo(1, 2);
  });

  it('gives sensible volumes for round shapes', () => {
    const doc = createDoc();
    const cyl = addPart(doc, { shape: 'cylinder', params: { diameter: 20, height: 10 } });
    const tube = addPart(doc, { shape: 'tube', params: { outer_diameter: 30, inner_diameter: 20, height: 10 } });
    const sph = addPart(doc, { shape: 'sphere', params: { diameter: 30 } });
    const r = new GeometryEngine().evaluate(doc);
    expect(r.bodies.get(cyl)!.volume() / (PI * 100 * 10)).toBeCloseTo(1, 2);
    expect(r.bodies.get(tube)!.volume() / (PI * (225 - 100) * 10)).toBeCloseTo(1, 2);
    expect(r.bodies.get(sph)!.volume() / ((4 / 3) * PI * 15 ** 3)).toBeCloseTo(1, 1);
  });

  it('makes a gear with the right outside diameter', () => {
    const doc = createDoc();
    const g = addPart(doc, { shape: 'gear', params: { module: 2, teeth: 20, thickness: 10, bore_diameter: 8 } });
    const r = new GeometryEngine().evaluate(doc);
    const mp = massProperties(doc, g, r.bodies.get(g)!);
    expect(mp.size[0]).toBeGreaterThan(43.5); // tip diameter = m(z+2) = 44
    expect(mp.size[0]).toBeLessThanOrEqual(44.001);
    expect(mp.size[2]).toBeCloseTo(10, 6);
  });

  it('rejects bad parameters with a clear message', () => {
    const doc = createDoc();
    expect(() => addPart(doc, { shape: 'tube', params: { outer_diameter: 10, inner_diameter: 12 } })).toThrow(/inner_diameter/);
    expect(() => addPart(doc, { shape: 'box', params: { width: -1 } })).toThrow(/width/);
    expect(() => addPart(doc, { shape: 'hole', params: { size: 'M7' } })).toThrow(/size must be one of/);
  });
});

describe('combine, pattern and transforms', () => {
  it('cuts a through hole and keeps parametric edits live', () => {
    const doc = createDoc();
    const plate = addPart(doc, { shape: 'box', params: { width: 80, depth: 40, height: 5 } });
    const hole = addPart(doc, { shape: 'hole', params: { size: 'M6', depth: 7 }, position: [20, 0, 0] });
    const cut = combine(doc, 'subtract', plate, [hole]);
    const eng = new GeometryEngine();
    let r = eng.evaluate(doc);
    const m = r.bodies.get(cut)!;
    expect(m.genus()).toBe(1);
    const expected = 16000 - PI * 3.3 * 3.3 * 5;
    const before = m.volume();
    expect(before / expected).toBeCloseTo(1, 3);

    // the hole is still editable
    updateNode(doc, hole, { params: { size: 'M8' } });
    r = eng.evaluate(doc);
    expect(r.bodies.get(cut)!.volume() / (16000 - PI * 4.5 * 4.5 * 5)).toBeCloseTo(1, 3);
    expect(r.bodies.get(cut)!.volume()).toBeLessThan(before);
    // world position of the nested hole is preserved
    expect(worldTransform(doc, hole).position).toEqual([20, 0, 0]);
  });

  it('moves a nested part using world coordinates', () => {
    const doc = createDoc();
    const plate = addPart(doc, { shape: 'box', params: { width: 80, depth: 40, height: 5 }, position: [10, 10, 2.5] });
    const hole = addPart(doc, { shape: 'cylinder', params: { diameter: 6, height: 10 }, position: [0, 0, 0] });
    const cut = combine(doc, 'subtract', plate, [hole]);
    updateNode(doc, cut, { rotation: [0, 0, 90] });
    updateNode(doc, hole, { position: [5, 20, 2.5] });
    const t = worldTransform(doc, hole);
    expect(t.position[0]).toBeCloseTo(5, 6);
    expect(t.position[1]).toBeCloseTo(20, 6);
    expect(t.position[2]).toBeCloseTo(2.5, 6);
  });

  it('builds a circular bolt pattern and splits it into parts', () => {
    const doc = createDoc();
    const disc = addPart(doc, { shape: 'cylinder', params: { diameter: 100, height: 10 } });
    const hole = addPart(doc, { shape: 'cylinder', params: { diameter: 8, height: 12 }, position: [35, 0, 0] });
    const pat = createPattern(doc, [hole], { type: 'circular', count: 6, axis: 'z', angle: 360 }, [0, 0, 0]);
    const cut = combine(doc, 'subtract', disc, [pat]);
    const eng = new GeometryEngine();
    const r = eng.evaluate(doc);
    expect(r.errors.size).toBe(0);
    expect(r.bodies.get(cut)!.genus()).toBe(6);

    deleteNodes(doc, [cut]);
    expect(Object.keys(doc.nodes)).toHaveLength(0);
  });

  it('mirrors a body without inverting it', () => {
    const doc = createDoc();
    const b = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 10 }, position: [20, 0, 0] });
    const m = createPattern(doc, [b], { type: 'mirror', plane: 'yz' }, [0, 0, 0]);
    const r = new GeometryEngine().evaluate(doc);
    const mp = massProperties(doc, m, r.bodies.get(m)!);
    expect(mp.volume).toBeCloseTo(2000, 3);
    expect(mp.bboxMin[0]).toBeCloseTo(-25, 6);
    expect(mp.bboxMax[0]).toBeCloseTo(25, 6);
  });

  it('ungroups a linear pattern into placed copies', () => {
    const doc = createDoc();
    const b = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 10 } });
    const p = createPattern(doc, [b], { type: 'linear', count: 3, step: [20, 0, 0] });
    const ids = ungroup(doc, p);
    expect(ids).toHaveLength(3);
    expect(ids.map((id) => worldTransform(doc, id).position[0])).toEqual([0, 20, 40]);
    expect(doc.order).toEqual(ids);
  });

  it('duplicates a combined body with fresh ids', () => {
    const doc = createDoc();
    const a = addPart(doc, { shape: 'box' });
    const c = addPart(doc, { shape: 'cylinder', position: [10, 0, 0] });
    const u = combine(doc, 'union', a, [c]);
    const d = duplicate(doc, u, [100, 0, 0]);
    expect(getNode(doc, d).kind).toBe('combine');
    expect(Object.keys(doc.nodes)).toHaveLength(6);
    expect(worldTransform(doc, d).position[0]).toBeCloseTo(worldTransform(doc, u).position[0] + 100, 6);
  });

  it('finds interference and clearance', () => {
    const doc = createDoc();
    const a = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 10 } });
    const b = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 10 }, position: [8, 0, 0] });
    const c = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 10 }, position: [30, 0, 0] });
    const eng = new GeometryEngine();
    eng.evaluate(doc);
    const hits = findInterference(doc, eng, [a, b, c]);
    expect(hits).toHaveLength(1);
    expect(hits[0].volume).toBeCloseTo(200, 3);
    expect(clearance(doc, eng, b, c)).toBeCloseTo(12, 3);
    expect(clearance(doc, eng, a, b)).toBe(0);
  });
});

describe('numeric input', () => {
  it('evaluates expressions and units', () => {
    expect(evalLength('80')).toBe(80);
    expect(evalLength('(80 - 16) / 2')).toBe(32);
    expect(evalLength('1in')).toBeCloseTo(25.4);
    expect(evalLength('2*1.5cm')).toBeCloseTo(30);
    expect(() => evalLength('5 +')).toThrow();
  });
});
