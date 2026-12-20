import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc, createPattern, getNode, worldMatrix } from '../src/core/doc';
import { applyPushPull, findPushPull, findRound, holeName, pushPullLabel, resetDoc, snapPushPull } from '../src/core/pushpull';
import { faceBySide, planarFaces, type Side } from '../src/sim/faces';
import type { Doc } from '../src/core/types';
import { drillHole, sliceBodies } from '../src/core/build';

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

describe('push/pull on round faces', () => {
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

  it('pushes the wall of a hole in a plate: the hole gets wider', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const hole = addPart(doc, { shape: 'hole', params: { size: 'CUSTOM', diameter: 20, depth: 12 }, position: [0, 0, 5] });
    const body = combine(doc, 'subtract', plate, [hole]);
    // a point on the wall: the body's outward normal there points into the hole
    const pp = findRound(doc, engine, body, v(10, 0, 5), v(-1, 0, 0))!;
    expect(pp).toMatchObject({ kind: 'resize', partId: hole, param: 'diameter', start: 20, sign: -1, rate: 2, hole: { mode: 'custom' } });
    expect(pp.axis![0]).toBeCloseTo(-1);
    // the highlight covers the wall inside the plate only (in the body's frame, whose origin is the plate's centre)
    const zs = pp.round!.tris.filter((_, i) => i % 3 === 2);
    expect(zs.length).toBeGreaterThan(0);
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(-5.01);
    expect(Math.max(...zs)).toBeLessThanOrEqual(5.01);
    // pushing the wall 3 mm into the plate
    applyPushPull(doc, pp, -3);
    expect(getNode(doc, hole)).toMatchObject({ params: { size: 'CUSTOM', diameter: 26 }, position: [0, 0, 0] });
    expect(pushPullLabel(pp, -3)).toBe('Hole diameter 26 mm');
    const b = bounds(doc, engine, body);
    expect(b.volume).toBeCloseTo(60 * 40 * 10 - Math.PI * 13 * 13 * 10, -1);
    // pulling it out of the plate makes it narrower
    resetDoc(doc, structuredClone(doc));
    const pp2 = findRound(doc, engine, body, v(0, 13, 5), v(0, -1, 0))!;
    applyPushPull(doc, pp2, 4);
    expect(getNode(doc, hole)).toMatchObject({ params: { diameter: 18 } });
  });

  it('a hole cut with a cylinder works the same way', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const cutter = addPart(doc, { shape: 'cylinder', params: { diameter: 16, height: 14 }, position: [10, 0, 5] });
    const body = combine(doc, 'subtract', plate, [cutter]);
    const c = Math.SQRT1_2;
    const pp = findRound(doc, engine, body, v(10 + 8 * c, 8 * c, 3), v(-c, -c, 0))!;
    expect(pp).toMatchObject({ partId: cutter, param: 'diameter', sign: -1, rate: 2 });
    applyPushPull(doc, pp, -1);
    expect(getNode(doc, cutter)).toMatchObject({ params: { diameter: 18 }, position: [10, 0, 0] });
  });

  it('a plain screw hole takes any diameter; one with a counterbore steps through screw sizes', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const plain = addPart(doc, { shape: 'hole', params: { size: 'M5', depth: 10 }, position: [-15, 0, 5] });
    const cbore = addPart(doc, { shape: 'hole', params: { size: 'M5', head: 'counterbore', depth: 10 }, position: [15, 0, 5] });
    const body = combine(doc, 'subtract', plate, [plain, cbore]);

    const a = findRound(doc, engine, body, v(-15 + 2.75, 0, 5), v(-1, 0, 0))!;
    expect(a).toMatchObject({ partId: plain, start: 5.5, hole: { mode: 'custom' } });
    applyPushPull(doc, a, -1);
    expect(getNode(doc, plain)).toMatchObject({ name: 'Ø7.5 mm hole', params: { size: 'CUSTOM', diameter: 7.5 } });

    // the bore, below the counterbore
    const b = findRound(doc, engine, body, v(15 + 2.75, 0, 2), v(-1, 0, 0))!;
    expect(b).toMatchObject({ partId: cbore, start: 5.5, hole: { mode: 'screw', head: 'counterbore' } });
    expect(snapPushPull(b, -0.63, 1)).toBe(-0.63);
    expect(pushPullLabel(b, -0.6)).toBe('Hole for M6 (6.6 mm)');
    applyPushPull(doc, b, -0.6);
    expect(getNode(doc, cbore)).toMatchObject({ name: 'M6 clearance hole, counterbored', params: { size: 'M6', head: 'counterbore' } });

    // the counterbore wall (now M6: 11 mm across, 6.5 mm deep from the top at z = 10) picks the screw by its head
    const c = findRound(doc, engine, body, v(15 + 5.5, 0, 7), v(-1, 0, 0))!;
    expect(c).toMatchObject({ hole: { mode: 'head' }, start: 11 });
    expect(pushPullLabel(c, -1.5)).toBe('Hole for M8 (counterbore 14 mm)');
  });

  it('pulls the side of a cylinder and pushes the bore of a tube', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const cyl = addPart(doc, { shape: 'cylinder', params: { diameter: 20, height: 10 }, position: [0, 0, 5] });
    const pp = findRound(doc, engine, cyl, v(0, -10, 3), v(0, -1, 0))!;
    expect(pp).toMatchObject({ param: 'diameter', sign: 1, rate: 2, label: 'Diameter' });
    applyPushPull(doc, pp, 2.5);
    expect(getNode(doc, cyl)).toMatchObject({ params: { diameter: 25, height: 10 }, position: [0, 0, 5] });

    const tube = addPart(doc, { shape: 'tube', params: { outer_diameter: 30, inner_diameter: 20, height: 10 }, position: [50, 0, 5] });
    const inner = findRound(doc, engine, tube, v(60, 0, 5), v(-1, 0, 0))!;
    expect(inner).toMatchObject({ param: 'inner_diameter', sign: 1, rate: -2 });
    applyPushPull(doc, inner, 1); // the wall grows into the bore
    expect(getNode(doc, tube)).toMatchObject({ params: { inner_diameter: 18, outer_diameter: 30 } });
    const outer = findRound(doc, engine, tube, v(50, 15, 5), v(0, 1, 0))!;
    expect(outer).toMatchObject({ param: 'outer_diameter', rate: 2 });
  });

  it('drags the round end of a slot: longer, the other end stays put', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const slot = addPart(doc, { shape: 'slot', params: { length: 30, width: 10, height: 14 }, position: [0, 0, 5] });
    const body = combine(doc, 'subtract', plate, [slot]);
    const c = Math.SQRT1_2;
    // off the tip of the right end, at 45°
    const pp = findRound(doc, engine, body, v(10 + 5 * c, 5 * c, 5), v(-c, -c, 0))!;
    expect(pp).toMatchObject({ partId: slot, param: 'length', sign: -1, rate: 1 });
    expect(pp.axis![0]).toBeCloseTo(-1);
    applyPushPull(doc, pp, -4);
    expect(getNode(doc, slot)).toMatchObject({ params: { length: 34, width: 10 }, position: [2, 0, 0] });
  });

  it('balls, cones, gear bores and rings', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const ball = addPart(doc, { shape: 'sphere', params: { diameter: 20 }, position: [0, 0, 10] });
    const b = findRound(doc, engine, ball, v(0, 0, 20), v(0, 0, 1))!;
    expect(b).toMatchObject({ param: 'diameter', rate: 2 });
    applyPushPull(doc, b, 1);
    expect(getNode(doc, ball)).toMatchObject({ params: { diameter: 22 } });

    const cone = addPart(doc, { shape: 'cone', params: { bottom_diameter: 20, top_diameter: 0, height: 20 }, position: [40, 0, 10] });
    // halfway up, the radius is 5; the side leans in by atan(10/20)
    const n = v(20, 0, 10).normalize();
    const k = findRound(doc, engine, cone, v(45, 0, 10), n)!;
    expect(k).toMatchObject({ param: 'bottom_diameter' });
    expect(k.linked).toBeUndefined(); // a point stays a point
    applyPushPull(doc, k, 1);
    expect((getNode(doc, cone) as { params: { bottom_diameter: number } }).params.bottom_diameter).toBeCloseTo(20 + 2 * Math.hypot(1, 0.5), 3);

    const gear = addPart(doc, { shape: 'gear', params: { module: 2, teeth: 20, thickness: 10, bore_diameter: 8 }, position: [-40, 0, 5] });
    const g = findRound(doc, engine, gear, v(-36, 0, 5), v(-1, 0, 0))!;
    expect(g).toMatchObject({ param: 'bore_diameter', rate: -2, label: 'Bore' });
    applyPushPull(doc, g, -1);
    expect(getNode(doc, gear)).toMatchObject({ params: { bore_diameter: 10 } });

    const ring = addPart(doc, { shape: 'torus', params: { major_diameter: 40, minor_diameter: 6 }, position: [0, 60, 3] });
    const r = findRound(doc, engine, ring, v(0, 60 + 23, 3), v(0, 1, 0))!;
    expect(r).toMatchObject({ param: 'minor_diameter', rate: 2 });
  });

  it('keeps the names Kerf gave holes in step with their size, and leaves typed names alone', () => {
    expect(holeName('Ø30 mm hole', null, 22)).toBe('Ø22 mm hole');
    expect(holeName('Ø30 mm hole 2', null, 22)).toBe('Ø22 mm hole 2');
    expect(holeName('M5 clearance hole', null, 7.5)).toBe('Ø7.5 mm hole');
    expect(holeName('M5 hole (Ø5.5 mm)', 'M6', 6.6)).toBe('M6 hole (Ø6.6 mm)');
    expect(holeName('M5 clearance hole, counterbored', 'M8', 9)).toBe('M8 clearance hole, counterbored');
    expect(holeName('Bearing seat', null, 22)).toBe('Bearing seat');
  });

  it('resizes every copy of a hole in a pattern', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', params: { width: 80, depth: 20, height: 6 }, position: [0, 0, 3] });
    const hole = addPart(doc, { shape: 'hole', params: { size: 'CUSTOM', diameter: 6, depth: 8 }, position: [-30, 0, 3] });
    const row = createPattern(doc, [hole], { type: 'linear', count: 3, step: [30, 0, 0] });
    const body = combine(doc, 'subtract', plate, [row]);
    // the third copy, at x = 30
    const pp = findRound(doc, engine, body, v(33, 0, 3), v(-1, 0, 0))!;
    expect(pp).toMatchObject({ partId: hole, param: 'diameter', sign: -1 });
    applyPushPull(doc, pp, -1);
    expect(getNode(doc, hole)).toMatchObject({ params: { diameter: 8 } });
  });

  it('snaps the size a round drag leaves, and finds nothing on a face it cannot resize', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const cyl = addPart(doc, { shape: 'cylinder', params: { diameter: 20.4, height: 10 } });
    const pp = findRound(doc, engine, cyl, v(10.2, 0, 0), v(1, 0, 0))!;
    // 20.4 + 2·0.5 = 21.4 → snaps to 21
    expect(snapPushPull(pp, 0.5, 1)).toBeCloseTo(0.3);
    const box = addPart(doc, { shape: 'box', params: { width: 20, depth: 20, height: 20, corner_radius: 4 } });
    expect(findRound(doc, engine, box, v(10, 0, 0), v(1, 0, 0))).toBeNull();
    // a point off the surface
    expect(findRound(doc, engine, cyl, v(9, 0, 0), v(1, 0, 0))).toBeNull();
  });
});

describe('push/pull keeps cuts open', () => {
  it('pulls the top of a sliced piece: only that piece grows, in its own shape', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    addPart(doc, { shape: 'box', name: 'Box', params: { width: 100, depth: 100, height: 40 }, position: [0, 0, 20] });
    // sliced from corner to corner, drawn on the top
    const res = sliceBodies(doc, engine, { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0], points: [[-50, -50], [50, 50]], closed: false });
    const [a, b] = res.sliced[0].pieces;
    const half = 100 * 100 / 2;
    expect(bounds(doc, engine, a).volume).toBeCloseTo(half * 40, 0);
    // pull the top of one piece up 25 mm
    const { f, p } = face(doc, engine, b, '+z');
    const pp = findPushPull(doc, engine, b, f, p)!;
    expect(pp.kind).toBe('resize');
    applyPushPull(doc, pp, 25);
    const grown = bounds(doc, engine, b);
    expect(grown.max[2]).toBeCloseTo(65, 3);
    expect(grown.volume).toBeCloseTo(half * 65, 0);
    // the other piece is untouched
    expect(bounds(doc, engine, a).volume).toBeCloseTo(half * 40, 0);
    // and the other piece's top pushed down 10 mm
    const fa = face(doc, engine, a, '+z');
    const down = findPushPull(doc, engine, a, fa.f, fa.p)!;
    applyPushPull(doc, down, -10);
    expect(bounds(doc, engine, a).volume).toBeCloseTo(half * 30, 0);
    expect(bounds(doc, engine, b).volume).toBeCloseTo(half * 65, 0);
  });

  it('keeps a hole through when the top is pulled, and leaves cuts that do not reach the face alone', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const through = drillHole(doc, engine, { body: plate, point: [10, 0, 10], normal: [0, 0, 1], size: 'CUSTOM', diameter: 6, depth: 'through' });
    // a blind hole from underneath, and one into the side just under the top
    drillHole(doc, engine, { body: through.body, point: [-15, 0, 0], normal: [0, 0, -1], size: 'CUSTOM', diameter: 4, depth: 5 });
    drillHole(doc, engine, { body: through.body, point: [30, 10, 7], normal: [1, 0, 0], size: 'CUSTOM', diameter: 6, depth: 8 });
    const body = through.body;
    const before = bounds(doc, engine, body).volume;
    const { f, p } = face(doc, engine, body, '+z', [-20, -10, 10]);
    const pp = findPushPull(doc, engine, body, f, p)!;
    expect(pp).toMatchObject({ kind: 'resize', param: 'height' });
    expect(pp.kind === 'resize' && pp.follow?.map((x) => getNode(doc, x.partId).name)).toEqual(['Ø6 mm hole']);
    applyPushPull(doc, pp, 20);
    // 20 mm more plate, less a Ø6 hole 20 mm longer
    expect(bounds(doc, engine, body).volume - before).toBeCloseTo(60 * 40 * 20 - Math.PI * 9 * 20, -1);
  });
});
