import { beforeAll, describe, expect, it } from 'vitest';
import { Euler, MathUtils, Vector3 } from 'three';
import { addPart, combine, createDoc, getNode, ungroup, updateNode, worldMatrix } from '../src/core/doc';
import { componentOf, placeComponent } from '../src/core/components';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { mirrorBodies, sidePlane, type MirrorPlane } from '../src/core/mirror';
import { findEdges } from '../src/core/edges';
import { planarFaces } from '../src/sim/faces';
import { Matrix4 } from 'three';
import type { Doc, Vec3 } from '../src/core/types';

beforeAll(async () => { await initKernel(); });
const engine = new GeometryEngine();
const vol = (doc: Doc, id: string) => engine.localSolid(doc, id)!.volume();
const lumps = (doc: Doc, id: string) => { const p = engine.localSolid(doc, id)!.decompose(); const n = p.length; p.forEach((x) => x.delete()); return n; };

/** Half a Ø40 × 30 cylinder: what is left of it past x = 0 in its own frame, stood anywhere. */
function half(doc: Doc, position: Vec3 = [0, 0, 15], rotation: Vec3 = [0, 0, 0]) {
  const cyl = addPart(doc, { shape: 'cylinder', params: { diameter: 40, height: 30 } });
  const box = addPart(doc, { shape: 'box', params: { width: 60, depth: 60, height: 60 }, position: [-30, 0, 0] });
  const id = combine(doc, 'subtract', cyl, [box], 'Half');
  updateNode(doc, id, { position, rotation });
  const e = new Euler(...rotation.map((d) => MathUtils.degToRad(d)) as [number, number, number]);
  const flat: MirrorPlane = { at: position, normal: new Vector3(-1, 0, 0).applyEuler(e).toArray() as Vec3 };
  return { id, flat };
}

describe('mirror', () => {
  it('makes half a cylinder a full one, wherever it stands and however it is turned', () => {
    const whole = createDoc(), w = addPart(whole, { shape: 'cylinder', params: { diameter: 40, height: 30 } });
    const full = vol(whole, w), edges = findEdges(engine.localSolid(whole, w)!), faces = planarFaces(engine.localSolid(whole, w)!).length;
    for (const [p, r] of [[[0, 0, 15], [0, 0, 0]], [[312.4, -87.13, 44.7], [0, 0, 90]], [[-1250.77, 803.21, 96.1], [31.3, -17.9, 122.7]], [[5, 6, 7], [90, 0, 0]]] as [Vec3, Vec3][]) {
      const doc = createDoc(), h = half(doc, p, r);
      expect(vol(doc, h.id)).toBeCloseTo(full / 2, 0);
      const res = mirrorBodies(doc, engine, [h.id], h.flat);
      expect(doc.order).toEqual(res.ids);
      expect(res.message).toMatch(/one body now/);
      const made = res.ids[0];
      expect(Math.abs(vol(doc, made) / full - 1)).toBeLessThan(2e-5);
      expect(lumps(doc, made)).toBe(1);
      // no seam: the same edges to round and flat faces to pick as a cylinder drawn whole
      const e = findEdges(engine.localSolid(doc, made)!);
      expect([e.sharp.length, e.curved.length]).toEqual([edges.sharp.length, edges.curved.length]);
      expect(planarFaces(engine.localSolid(doc, made)!).length).toBe(faces);
    }
  });

  it('goes from a quarter to a half to a whole', () => {
    const doc = createDoc();
    const ball = addPart(doc, { shape: 'sphere', params: { diameter: 50 }, position: [100, 50, 25] });
    const quarter = combine(doc, 'intersect', ball, [addPart(doc, { shape: 'box', params: { width: 100, depth: 100, height: 100 }, position: [150, 100, 25] })]);
    const v = vol(doc, quarter);
    const one = mirrorBodies(doc, engine, [quarter], sidePlane(doc, engine, [quarter], 'left')!).ids[0];
    const two = mirrorBodies(doc, engine, [one], sidePlane(doc, engine, [one], 'front')!).ids[0];
    expect(vol(doc, two) / v).toBeCloseTo(4, 3);
    expect(lumps(doc, two)).toBe(1);
    expect(doc.order).toEqual([two]);
  });

  it('makes a second body when the first stands clear of the plane, or when asked to', () => {
    const doc = createDoc();
    const wedge = addPart(doc, { shape: 'extrude', params: { points: [[0, 0], [30, 0], [0, 12]], height: 8 }, position: [60, 0, 0], color: '#c62828' });
    const clear = mirrorBodies(doc, engine, [wedge], { at: [0, 0, 0], normal: [1, 0, 0] });
    expect(clear.ids).toHaveLength(2);
    expect(clear.message).toMatch(/second body.*not reach/);
    const b = engine.boxIn(doc, clear.ids[1], new Matrix4())!;
    expect([b.min[0], b.max[0]].map((x) => Math.round(x * 1e4) / 1e4)).toEqual([-90, -60]);
    expect(getNode(doc, clear.ids[1]).color).toBe('#c62828');
    const own = mirrorBodies(doc, engine, [wedge], sidePlane(doc, engine, [wedge], 'left')!, 'copy');
    expect(own.ids).toHaveLength(2);
    expect(doc.order).toHaveLength(3);
  });

  it('gives a second real part for what looks the same turned over, and for a bought one', () => {
    const doc = createDoc();
    const gear = addPart(doc, { shape: 'gear', params: { module: 2, teeth: 20, thickness: 10 }, position: [40, 12, 9], rotation: [90, 0, 25] });
    const g = mirrorBodies(doc, engine, [gear], { at: [0, 0, 0], normal: [1, 0, 0] }).ids[1];
    expect(getNode(doc, g)).toMatchObject({ kind: 'part', shape: 'gear' });
    // exactly where the mirror image would be
    const a = engine.worldSolid(doc, gear)!, b = engine.worldSolid(doc, g)!, m = a.mirror([1, 0, 0]), left = b.subtract(m);
    expect(left.volume()).toBeLessThan(1e-3 * b.volume());

    const [screw] = placeComponent(doc, 'socket-head-screw', { size: 'M5', length: '20' }, new Matrix4().makeRotationY(Math.PI / 2).setPosition(30, 5, 7));
    const r = mirrorBodies(doc, engine, [screw], { at: [0, 0, 0], normal: [1, 0, 0] });
    expect(r.message).toMatch(/second.*other way/);
    const c = componentOf(doc, r.ids[1])!;
    expect(c.def.id).toBe('socket-head-screw');
    expect(c.frame.determinant()).toBeCloseTo(1, 6);
    expect(new Vector3().setFromMatrixPosition(c.frame).toArray().map((x) => Math.round(x * 1e3) / 1e3)).toEqual([-30, 5, 7]);
    // its head is on the far side
    expect(new Vector3(0, 0, 1).transformDirection(c.frame).x).toBeCloseTo(-1, 6);
  });

  it('mirrors a hole inside its plate, and leaves cables alone', () => {
    const doc = createDoc();
    const plate = addPart(doc, { shape: 'box', params: { width: 100, depth: 40, height: 6 }, position: [200, 0, 3], rotation: [0, 0, 30] });
    const hole = addPart(doc, { shape: 'cylinder', params: { diameter: 8, height: 20 }, position: [225.98, 15, 3] });
    const cut = combine(doc, 'subtract', plate, [hole]);
    const was = vol(doc, cut);
    const r = mirrorBodies(doc, engine, [hole], { at: [200, 0, 3], normal: [Math.cos(Math.PI / 6), 0.5, 0] });
    expect(doc.order).toEqual([cut]);
    expect(getNode(doc, r.ids[0]).parent).toBe(cut);
    expect(engine.localSolid(doc, cut)!.genus()).toBe(2);
    expect(vol(doc, cut)).toBeLessThan(was - 290);
    const wire = addPart(doc, { shape: 'cylinder', params: {} });
    getNode(doc, wire).route = {} as never;
    expect(() => mirrorBodies(doc, engine, [wire], { at: [0, 0, 0], normal: [1, 0, 0] })).toThrow(/cable/);
  });

  it('comes apart again into the original and its mirror image', () => {
    const doc = createDoc(), h = half(doc, [10, 20, 30], [0, 25, 0]);
    const at = worldMatrix(doc, h.id).elements.map((x) => Math.round(x * 1e4));
    const [made] = mirrorBodies(doc, engine, [h.id], h.flat).ids;
    const parts = ungroup(doc, made);
    expect(parts).toHaveLength(2);
    expect(doc.order).toEqual(parts);
    expect(worldMatrix(doc, h.id).elements.map((x) => Math.round(x * 1e4))).toEqual(at);
    expect(vol(doc, parts[1])).toBeCloseTo(vol(doc, parts[0]), 1);
  });
});
