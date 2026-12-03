import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc, createPattern, getNode, worldMatrix } from '../src/core/doc';
import { applyPushPull, findPushPull, pushPullLabel, resetDoc } from '../src/core/pushpull';
import { faceBySide, planarFaces, type Side } from '../src/sim/faces';
import type { Doc } from '../src/core/types';

beforeAll(async () => {
  await initKernel();
});

/** The face of a top-level body on one side, and a world point on it (the centre unless `at` is given). */
function face(doc: Doc, engine: GeometryEngine, id: string, side: Side, at?: [number, number, number]) {
  const solid = engine.localSolid(doc, id)!;
  const axis = 'xyz'.indexOf(side[1]);
  const f = faceBySide(planarFaces(solid), worldMatrix(doc, id), side, at?.[axis]);
  const p = at ? new Vector3(...at) : f.centroid.clone().applyMatrix4(worldMatrix(doc, id));
  return { f, p };
}

function bounds(doc: Doc, engine: GeometryEngine, id: string) {
  const m = engine.worldSolid(doc, id)!;
  const b = m.boundingBox();
  const v = m.volume();
  m.delete();
  return { min: b.min, max: b.max, volume: v };
}

describe('push/pull', () => {
  it('pulls the top of a box: taller, bottom stays put', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const box = addPart(doc, { shape: 'box', params: { width: 40, depth: 30, height: 10 }, position: [0, 0, 5] });
    const { f, p } = face(doc, engine, box, '+z');
    const pp = findPushPull(doc, engine, box, f, p)!;
    expect(pp).toMatchObject({ kind: 'resize', partId: box, param: 'height', start: 10, sign: 1 });
    applyPushPull(doc, pp, 6);
    expect(getNode(doc, box)).toMatchObject({ params: { height: 16 }, position: [0, 0, 8] });
    const b = bounds(doc, engine, box);
    expect(b.min[2]).toBeCloseTo(0);
    expect(b.max[2]).toBeCloseTo(16);
    expect(pushPullLabel(pp, 6)).toBe('Height 16 mm');
  });

  it('pushes a side of a rotated box: narrower, the far side stays put', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    // rotated 90° about Z, so the part's width runs along world Y
    const box = addPart(doc, { shape: 'box', params: { width: 40, depth: 30, height: 10 }, position: [0, 0, 5], rotation: [0, 0, 90] });
    const { f, p } = face(doc, engine, box, '+y');
    const pp = findPushPull(doc, engine, box, f, p)!;
    expect(pp).toMatchObject({ kind: 'resize', param: 'width', start: 40 });
    applyPushPull(doc, pp, -15);
    const b = bounds(doc, engine, box);
    expect(b.min[1]).toBeCloseTo(-20);
    expect(b.max[1]).toBeCloseTo(5);
  });

  it('resizes a part inside a joined body and keeps the others', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 8 }, position: [0, 0, 4] });
    const boss = addPart(doc, { shape: 'cylinder', params: { diameter: 16, height: 12 }, position: [0, 0, 14] });
    const body = combine(doc, 'union', base, [boss]);
    const { f, p } = face(doc, engine, body, '+z');
    const pp = findPushPull(doc, engine, body, f, p)!;
    expect(pp).toMatchObject({ kind: 'resize', partId: boss, param: 'height', start: 12 });
    applyPushPull(doc, pp, 10);
    const b = bounds(doc, engine, body);
    expect(b.max[2]).toBeCloseTo(30);
    expect(b.min[2]).toBeCloseTo(0);
    expect(getNode(doc, base)).toMatchObject({ params: { height: 8 } });
  });

  it('pulling the floor of a pocket makes the pocket shallower', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    // a 20 × 20 pocket 4 mm deep: the cutter runs from z = 6 to z = 12
    const cutter = addPart(doc, { shape: 'box', params: { width: 20, depth: 20, height: 6 }, position: [0, 0, 9] });
    const body = combine(doc, 'subtract', plate, [cutter]);
    const before = bounds(doc, engine, body).volume;
    const { f, p } = face(doc, engine, body, '+z', [0, 0, 6]);
    expect(f.offset).toBeCloseTo(1); // the cut body's frame sits at z = 5
    const pp = findPushPull(doc, engine, body, f, p)!;
    expect(pp).toMatchObject({ kind: 'resize', partId: cutter, param: 'height', sign: -1 });
    applyPushPull(doc, pp, 2); // floor up 2 mm
    const after = bounds(doc, engine, body).volume;
    expect(after - before).toBeCloseTo(20 * 20 * 2, 0);
    expect(pushPullLabel(pp, 2)).toBe('Height 4 mm');
  });

  it('moves every copy in a pattern the same way', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 80, depth: 20, height: 6 }, position: [0, 0, 3] });
    const rib = addPart(doc, { shape: 'box', params: { width: 4, depth: 20, height: 10 }, position: [-30, 0, 11] });
    const ribs = createPattern(doc, [rib], { type: 'linear', count: 3, step: [30, 0, 0] });
    const body = combine(doc, 'union', plate, [ribs]);
    // the top of the third rib, at x = 30
    const { f, p } = face(doc, engine, body, '+z', [30, 0, 16]);
    const pp = findPushPull(doc, engine, body, f, p)!;
    expect(pp).toMatchObject({ kind: 'resize', partId: rib, param: 'height' });
    applyPushPull(doc, pp, 4);
    const b = bounds(doc, engine, body);
    expect(b.max[2]).toBeCloseTo(20);
    expect(b.volume).toBeCloseTo(80 * 20 * 6 + 3 * 4 * 20 * 14, 0);
  });

  it('extrudes a face that is not the end of a simple part, and cuts when pushed in', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    // an L-shaped extrusion lying on its side: its long flat sides are not "ends"
    const l = addPart(doc, {
      shape: 'extrude',
      params: { points: [[0, 0], [30, 0], [30, 8], [8, 8], [8, 30], [0, 30]], height: 20 },
      position: [0, 0, 10],
    });
    const v0 = bounds(doc, engine, l).volume;
    const { f, p } = face(doc, engine, l, '+x', [30, 4, 10]);
    const pp = findPushPull(doc, engine, l, f, p)!;
    expect(pp.kind).toBe('extrude');
    const start = structuredClone(doc);
    applyPushPull(doc, pp, 5);
    const top = doc.order[0];
    expect(getNode(doc, top).kind).toBe('combine');
    const grown = bounds(doc, engine, top);
    expect(grown.max[0]).toBeCloseTo(35, 1);
    expect(grown.volume - v0).toBeCloseTo(8 * 20 * 5, -1);
    expect(pushPullLabel(pp, 5, true)).toBe('Extruded the face by 5 mm');

    resetDoc(doc, start);
    applyPushPull(doc, pp, -10);
    const cut = bounds(doc, engine, doc.order[0]);
    expect(cut.max[0]).toBeCloseTo(20, 1);
    expect(v0 - cut.volume).toBeCloseTo(8 * 20 * 10, -1);
  });

  it('always extrudes when asked, keeping holes in the face', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const tube = addPart(doc, { shape: 'tube', params: { outer_diameter: 30, inner_diameter: 20, height: 10 }, position: [0, 0, 5] });
    const { f } = face(doc, engine, tube, '+z');
    const pp = findPushPull(doc, engine, tube, f, new Vector3(12.5, 0, 10), { extrude: true })!;
    expect(pp.kind).toBe('extrude');
    if (pp.kind !== 'extrude') return;
    expect(pp.holes).toHaveLength(1);
    applyPushPull(doc, pp, 10);
    const b = bounds(doc, engine, doc.order[0]);
    expect(b.max[2]).toBeCloseTo(20, 1);
    const ring = Math.PI * (15 * 15 - 10 * 10);
    expect(b.volume / (ring * 20)).toBeGreaterThan(0.97);
    expect(b.volume / (ring * 20)).toBeLessThan(1.01);
  });

  it('never makes a part thinner than 0.1 mm', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const gear = addPart(doc, { shape: 'gear', params: { module: 2, teeth: 20, thickness: 8 }, position: [0, 0, 4] });
    const { f, p } = face(doc, engine, gear, '+z');
    const pp = findPushPull(doc, engine, gear, f, p)!;
    expect(pp).toMatchObject({ kind: 'resize', param: 'thickness' });
    applyPushPull(doc, pp, -50);
    expect(getNode(doc, gear)).toMatchObject({ params: { thickness: 0.1 } });
    expect(bounds(doc, engine, gear).min[2]).toBeCloseTo(0);
  });
});
