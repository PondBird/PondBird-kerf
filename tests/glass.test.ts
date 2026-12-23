import { beforeAll, describe, expect, it } from 'vitest';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { addPart, createDoc } from '../src/core/doc';
import { estimateCost } from '../src/core/cost';
import { checkBody, makeOf } from '../src/core/dfm';
import { getMaterial, MATERIALS } from '../src/core/materials';
import { buildProgram } from '../src/core/program';
import { materialList } from '../src/ai/tools';
import { gridReach, gridUnit } from '../src/viewport/groundgrid';

let engine: GeometryEngine;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); });

describe('glass', () => {
  it('is a material to pick, see-through, that the assistant knows of', () => {
    expect(getMaterial('glass').opacity).toBeLessThan(0.5);
    expect(getMaterial('glass_tinted').opacity).toBeGreaterThan(0.6);
    expect(MATERIALS.filter((m) => m.opacity).map((m) => m.group)).toEqual(['Glass', 'Glass']);
    expect(materialList()).toMatch(/glass_tinted/);
  });

  it('is weighed and priced, and not checked as if it were milled', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'box', params: { width: 200, depth: 100, height: 4 }, material: 'glass' });
    expect(makeOf(doc, id).process).toBe('none');
    expect(checkBody(doc, engine, id)!.issues).toEqual([]);
    const line = estimateCost(doc, engine).lines[0];
    expect(line.mass).toBeCloseTo(200, 0); // 80 cm³ at 2.5 g/cm³
    expect(line.unit).toBeGreaterThan(0.5); expect(line.unit).toBeLessThan(5);
    expect(line.how).toMatch(/Glass/);
  });

  it('makes the windows of a car body, laid on its skin and left out of the making checks', () => {
    const doc = createDoc();
    const rep = buildProgram(doc, engine, 'car', { parts: [
      { ref: 'body', shape: 'sculpt', items: [{ kind: 'box', at: [0, 0, 40], size: [90, 200, 60], round: 18 }], color: '#eeeeee' },
      { ref: 'window', shape: 'inlay', on: 'body', side: 'left', points: [[-50, 45], [50, 45], [40, 60], [-40, 60]], raise: 0.5, material: 'glass_tinted' },
    ] });
    expect(rep.errors).toEqual([]);
    const id = rep.made[1].ids[0];
    expect(doc.nodes[id].material).toBe('glass_tinted');
    expect(checkBody(doc, engine, id)!.issues).toEqual([]);
    expect(buildProgram(createDoc(), engine, 'x', { parts: [{ ref: 'a', shape: 'box', size: [5, 5, 5], material: 'steel_1018' }, { ref: 'b', shape: 'inlay', on: 'a', side: 'front', points: [[-1, -1], [1, -1], [1, 1]], material: 'galss' }] }).errors.join()).toMatch(/galss/);
  });
});

describe('the ground grid', () => {
  it('has squares to suit any zoom, always in tens, and reaches past the design', () => {
    expect([0.02, 0.2, 2, 20].map(gridUnit)).toEqual([0.5, 5, 50, 500]);
    for (const mm of [0.003, 0.04, 0.7, 9, 60]) expect(gridUnit(mm) / mm).toBeGreaterThanOrEqual(6);
    expect(gridReach(200, 100)).toBeGreaterThanOrEqual(400);
    expect(gridReach(9000, 5000)).toBeGreaterThan(2 * 5000);
  });
});
