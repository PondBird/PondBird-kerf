import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, worldMatrix } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { addEdges, addMeshingGear, autoConnect, buildOutline, buildSpun, drillHole, roundEdges, sliceBodies, thicknessAt } from '../src/core/build';
import { combineBodies } from '../src/core/join';
import { smoothPath, smoothRing } from '../src/tools/draw-tool';
import { Vector2 } from 'three';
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

  it('makes a drawn rectangle a box and a drawn circle a cylinder, so their sizes stay editable', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    // on an upright plane facing -Y, 10 mm in front of the origin
    const rect = buildOutline(doc, { origin: [0, -10, 0], normal: [0, -1, 0], xAxis: [1, 0, 0], points: [[0, 0], [40, 0], [40, 20], [0, 20]], height: 5, mode: 'add', as: 'rect', corner_radius: 3 });
    const box = doc.nodes[rect.id];
    expect(box.kind === 'part' && box.shape).toBe('box');
    expect(box.kind === 'part' && box.params).toMatchObject({ width: 40, depth: 20, height: 5, corner_radius: 3 });
    const b = engine.worldSolid(doc, rect.id)!.boundingBox();
    expect(b.min).toEqual([0, -15, 0].map((v) => expect.closeTo(v, 3)));
    expect(b.max).toEqual([40, -10, 20].map((v) => expect.closeTo(v, 3)));
    const disc = buildOutline(doc, { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], points: [[90, -15], [120, -15], [120, 15], [90, 15]], height: 8, mode: 'add', as: 'circle' });
    const cyl = doc.nodes[disc.id];
    expect(cyl.kind === 'part' && cyl.shape).toBe('cylinder');
    expect(cyl.kind === 'part' && cyl.params).toMatchObject({ diameter: 30, height: 8 });
    expect(volume(engine, doc, disc.id)).toBeCloseTo(Math.PI * 15 * 15 * 8, -1);
    const c = engine.worldSolid(doc, disc.id)!.boundingBox();
    expect(c.min).toEqual([90, -15, 0].map((v) => expect.closeTo(v, 2)));
  });

  it('adds a drawn outline onto the part it was drawn on, as one solid', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const block = addPart(doc, { shape: 'box', name: 'Base', params: { width: 50, depth: 50, height: 10 }, position: [0, 0, 5] });
    const made = buildOutline(doc, { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0], points: [[-5, -5], [5, -5], [5, 5], [-5, 5]], height: 8, mode: 'add', body: block });
    const joined = combineBodies(doc, engine, 'union', [block, made.id]);
    expect(doc.order).toEqual([joined.id]);
    expect(volume(engine, doc, joined.id)).toBeCloseTo(50 * 50 * 10 + 10 * 10 * 8, 2);
    const s = engine.worldSolid(doc, joined.id)!;
    // one piece, not two touching
    expect(s.decompose().length).toBe(1);
    s.delete();
  });

  it('draws a smooth closed curve through every clicked point', () => {
    const pts = [new Vector2(0, 0), new Vector2(30, -5), new Vector2(40, 20), new Vector2(10, 30)];
    const ring = smoothRing(pts);
    expect(ring.length).toBeGreaterThan(40);
    for (const p of pts) expect(Math.min(...ring.map((q) => q.distanceTo(p)))).toBeLessThan(1e-9);
    // no corners: neighbouring steps turn by only a little
    let worst = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[(i + ring.length - 1) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length];
      const d1 = b.clone().sub(a).normalize(), d2 = c.clone().sub(b).normalize();
      worst = Math.max(worst, Math.acos(Math.min(1, d1.dot(d2))));
    }
    expect((worst * 180) / Math.PI).toBeLessThan(25);
  });

  it('spins a drawn side view into a round part: standing up from the ground, against an upright plane', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    // half a cup's side, drawn on the ground: 20 mm out from its axis at x = 10, 30 mm tall (drawn along Y)
    const side: [number, number][] = [[10, 0], [30, 0], [30, 30], [10, 30]];
    const up = buildSpun(doc, { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], points: side });
    let s = engine.worldSolid(doc, up.id)!;
    let b = s.boundingBox();
    // a cylinder of radius 20 standing on the ground, its axis upright through (10, 0)
    expect(s.volume()).toBeCloseTo(Math.PI * 400 * 30, -2);
    expect(b.min).toEqual([-10, -20, 0].map((v) => expect.closeTo(v, 1)));
    expect(b.max).toEqual([30, 20, 30].map((v) => expect.closeTo(v, 1)));
    s.delete();
    // the same drawn on the front view (looking along +Y, so the drawing's Y is up): it turns about an upright line too, in front of the plane
    const front = buildSpun(doc, { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0], points: side });
    s = engine.worldSolid(doc, front.id)!;
    b = s.boundingBox();
    expect(b.min).toEqual([-10, -40, 0].map((v) => expect.closeTo(v, 1)));
    expect(b.max).toEqual([30, 0, 30].map((v) => expect.closeTo(v, 1)));
    s.delete();
    expect(() => buildSpun(doc, { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], points: [[5, 0], [5, 10], [5, 20]] })).toThrow(/no width/);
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

describe('slicing with a drawn line or shape', () => {
  const ground = { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };

  it('cuts a block in two along a straight line drawn part way across it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const block = addPart(doc, { shape: 'box', name: 'Block', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    // a short line: it is carried on past its ends, so it still cuts right across
    const res = sliceBodies(doc, engine, { ...ground, points: [[10, -5], [10, 5]], closed: false });
    expect(res.sliced).toHaveLength(1);
    const [a, b] = res.sliced[0].pieces;
    expect(doc.nodes[a].name).toBe('Block (piece 1)');
    expect(doc.nodes[b].name).toBe('Block (piece 2)');
    const va = volume(engine, doc, a), vb = volume(engine, doc, b);
    expect(va + vb).toBeCloseTo(60 * 40 * 10, 0);
    expect(Math.min(va, vb)).toBeCloseTo(20 * 40 * 10, 0);
    // the two pieces are top-level bodies, and nothing else is left behind
    expect(doc.order).toEqual(expect.arrayContaining([a, b]));
    expect(doc.order).toHaveLength(2);
    expect(Object.values(doc.nodes).some((n) => n.name === 'Slice' && n.parent === null)).toBe(false);
    expect(block in doc.nodes).toBe(true);
  });

  it('cuts along a bent line, and a circle cuts out a disc', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    addPart(doc, { shape: 'box', name: 'Plate', params: { width: 100, depth: 100, height: 4 }, position: [0, 0, 2] });
    // an L-shaped line from the left edge to the bottom edge: cuts off a 50 × 50 corner
    const l = sliceBodies(doc, engine, { ...ground, points: [[-60, 0], [0, 0], [0, -60]], closed: false });
    const vols = l.sliced[0].pieces.map((p) => volume(engine, doc, p)).sort((x, y) => x - y);
    expect(vols[0]).toBeCloseTo(50 * 50 * 4, 0);
    expect(vols[1]).toBeCloseTo(100 * 100 * 4 - 50 * 50 * 4, 0);
    // a circle inside the larger piece, drawn on its top: a disc and a plate with a hole
    const big = l.sliced[0].pieces.find((p) => volume(engine, doc, p) > 30000)!;
    const ring = Array.from({ length: 64 }, (_, i) => [20 + 10 * Math.cos((i / 64) * 2 * Math.PI), 20 + 10 * Math.sin((i / 64) * 2 * Math.PI)] as [number, number]);
    const c = sliceBodies(doc, engine, { origin: [0, 0, 4], normal: [0, 0, 1], xAxis: [1, 0, 0], points: ring, closed: true, bodies: [big] });
    expect(c.sliced).toHaveLength(1);
    const [disc, holed] = c.sliced[0].pieces;
    expect(volume(engine, doc, disc)).toBeCloseTo(Math.PI * 100 * 4, -1);
    expect(volume(engine, doc, disc) + volume(engine, doc, holed)).toBeCloseTo(vols[1], 0);
  });

  it('slices only the chosen part when it crosses it, and says when it misses', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const a = addPart(doc, { shape: 'box', name: 'Left', params: { width: 20, depth: 20, height: 10 }, position: [0, 0, 5] });
    addPart(doc, { shape: 'box', name: 'Right', params: { width: 20, depth: 20, height: 10 }, position: [0, 40, 5] });
    // the line crosses both, but only the chosen one is cut
    const one = sliceBodies(doc, engine, { ...ground, points: [[0, -20], [0, 60]], closed: false, bodies: [a] });
    expect(one.sliced.map((s) => s.name)).toEqual(['Left']);
    // with none chosen, it cuts everything it crosses
    const both = sliceBodies(doc, engine, { ...ground, points: [[5, -20], [5, 60]], closed: false });
    expect(both.sliced.map((s) => s.name).sort()).toEqual(['Left (piece 2)', 'Right']);
    // a piece cut again goes on numbering
    const again = both.sliced.find((s) => s.name === 'Left (piece 2)')!.pieces.map((p) => doc.nodes[p].name);
    expect(again).toEqual(['Left (piece 3)', 'Left (piece 4)']);
    expect(() => sliceBodies(doc, engine, { ...ground, points: [[200, 0], [200, 10]], closed: false })).toThrow(/does not cross any part/);
    // a shape round the whole part leaves nothing outside: no cut
    expect(() => sliceBodies(doc, engine, { ...ground, points: [[-500, -500], [500, -500], [500, 500], [-500, 500]], closed: true })).toThrow(/does not cut through any part/);
  });
});

describe('drawn curves', () => {
  it('an open curve runs from the first point to the last through each one, with no closing side', () => {
    const pts = [new Vector2(0, 0), new Vector2(20, 15), new Vector2(40, 0), new Vector2(60, 10)];
    const path = smoothPath(pts);
    expect(path[0].distanceTo(pts[0])).toBeLessThan(1e-9);
    expect(path[path.length - 1].distanceTo(pts[3])).toBeLessThan(1e-9);
    for (const p of pts) expect(Math.min(...path.map((q) => q.distanceTo(p)))).toBeLessThan(1e-6);
    // it never comes back towards the start: no closing side
    expect(Math.min(...path.slice(path.length / 2).map((q) => q.x))).toBeGreaterThan(20);
    // two points: a straight line
    expect(smoothPath(pts.slice(0, 2))).toHaveLength(2);
  });
});
