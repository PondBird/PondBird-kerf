import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc, decompose, setWorldTransform, worldMatrix } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { analyzeMechanism } from '../src/core/mechanism';
import { alignBodies, connect, featureAt, roundFeatures } from '../src/core/features';
import type { Doc, PartNode } from '../src/core/types';
import { Matrix4, Quaternion, Vector3 } from 'three';

beforeAll(async () => { await initKernel(); });

const centre = (doc: Doc, id: string) => new Vector3().setFromMatrixPosition(worldMatrix(doc, id));
const axisOf = (doc: Doc, id: string) => new Vector3(0, 0, 1).transformDirection(worldMatrix(doc, id));

describe('connecting parts', () => {
  it('puts a gear on a motor shaft, sized to grip it, so the motor turns it', () => {
    const doc = createDoc();
    const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [0, 0, 20], rotation: [90, 0, 0] });
    const gear = addPart(doc, { shape: 'gear', name: 'Pinion', params: { module: 1, teeth: 15, thickness: 4, bore_diameter: 6 }, position: [60, 30, 0], rotation: [0, 30, 0] });
    const feats = roundFeatures(doc);
    const shaft = feats.find((f) => f.body === motor && f.kind === 'shaft' && Math.abs(f.radius - 1) < 1e-6)!;
    expect(shaft).toBeDefined();
    const teeth = featureAt(feats, gear, [60 + 3, 30, 0])!;
    expect(teeth.kind).toBe('gear');
    const r = connect(doc, teeth, shaft);
    expect(r.message).toMatch(/bore went from 6 to 2 mm so it grips/);
    expect((doc.nodes[gear] as PartNode).params.bore_diameter).toBe(2);
    // on the shaft's axis, which points along -Y after the motor's turn
    const c = centre(doc, gear), s = new Vector3(...shaft.origin), d = new Vector3(...shaft.dir);
    const off = c.clone().sub(s);
    expect(off.clone().addScaledVector(d, -off.dot(d)).length()).toBeLessThan(1e-3);
    expect(Math.abs(axisOf(doc, gear).dot(d))).toBeCloseTo(1, 6);
    // the motor drives it
    const m = analyzeMechanism(doc, new GeometryEngine());
    expect(m.groups.find((g) => g.bodies.includes(gear))?.drivers).toContain(motor);
  });

  it('meshes two gears: right centre distance, a tooth in a gap', () => {
    const doc = createDoc();
    const a = addPart(doc, { shape: 'gear', name: 'A', params: { module: 2, teeth: 20, thickness: 6, bore_diameter: 5 }, rotation: [0, 0, 7] });
    const b = addPart(doc, { shape: 'gear', name: 'B', params: { module: 2, teeth: 31, thickness: 6, bore_diameter: 5 }, position: [10, 70, 30], rotation: [20, 0, 0] });
    const feats = roundFeatures(doc);
    const ga = feats.find((f) => f.body === a && f.kind === 'gear')!;
    const gb = feats.find((f) => f.body === b && f.kind === 'gear')!;
    expect(connect(doc, gb, ga).message).toMatch(/51 mm apart/);
    expect(centre(doc, b).distanceTo(centre(doc, a))).toBeCloseTo(51, 3);
    const engine = new GeometryEngine();
    const overlap = (d: Doc) => {
      const A = engine.worldSolid(d, a)!, B = engine.worldSolid(d, b)!;
      const i = A.intersect(B);
      const v = i.volume();
      A.delete(); B.delete(); i.delete();
      return v;
    };
    expect(overlap(doc)).toBeLessThan(0.5);
    const m = analyzeMechanism(doc, engine);
    expect(m.meshes).toHaveLength(1);
    expect(m.notes.join(' ')).not.toMatch(/nearly|lock/i);
    // half a tooth round, the teeth clash: so the check above means something
    const wrong = structuredClone(doc);
    wrong.nodes[b].rotation = [...wrong.nodes[b].rotation];
    const turned = worldMatrix(wrong, b).clone();
    const half = new Vector3(0, 0, 1).transformDirection(turned);
    const c = centre(wrong, b);
    const q = new Quaternion().setFromAxisAngle(half, Math.PI / 31);
    const by = new Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new Matrix4().makeRotationFromQuaternion(q)).multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
    const t = decompose(by.multiply(turned));
    setWorldTransform(wrong, b, t.position, t.rotation);
    expect(overlap(wrong)).toBeGreaterThan(5);
  });

  it('puts a pin through a hole with room to turn, and keeps component sizes', () => {
    const doc = createDoc();
    const plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 40, depth: 40, height: 6 } });
    const drill = addPart(doc, { shape: 'cylinder', name: 'Bore', params: { diameter: 6, height: 8 } });
    const cut = combine(doc, 'subtract', plate, [drill], 'Plate');
    const pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 5, height: 20 }, position: [50, 0, 0], rotation: [0, 90, 0] });
    const feats = roundFeatures(doc);
    const hole = featureAt(feats, cut, [3, 0, 0])!;
    expect(hole.kind).toBe('bore');
    const r = connect(doc, featureAt(feats, pin, [50, 2.5, 0])!, hole);
    expect(r.message).toMatch(/went from 6 to 5.3 mm so it turns freely/);
    expect(centre(doc, pin).length()).toBeLessThan(1e-3);
    // into a bearing (a component): the shaft is sized to the bearing, not the other way round
    const doc2 = createDoc();
    const bearing = insertComponent(doc2, 'ball-bearing', { size: '608' });
    const axle = addPart(doc2, { shape: 'cylinder', name: 'Axle', params: { diameter: 10, height: 30 }, position: [40, 0, 0] });
    const f2 = roundFeatures(doc2);
    const bore = f2.filter((f) => f.body === bearing && f.kind === 'bore').sort((x, y) => x.radius - y.radius)[0];
    expect(bore.radius).toBeCloseTo(4, 6);
    const r2 = connect(doc2, f2.find((f) => f.body === axle)!, bore, 'grip');
    expect(r2.message).toMatch(/shaft went from 10 to 8 mm/);
    expect((doc2.nodes[axle] as PartNode).params.diameter).toBe(8);
  });

  it('lines bodies up by their boxes', () => {
    const doc = createDoc();
    const a = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 }, position: [5, 5, 5] });
    const b = addPart(doc, { shape: 'cylinder', params: { diameter: 10, height: 30 }, position: [100, -20, 50] });
    const boxes = new Map([[a, { min: [-25, -15, 0] as [number, number, number], max: [35, 25, 10] as [number, number, number] }], [b, { min: [95, -25, 35] as [number, number, number], max: [105, -15, 65] as [number, number, number] }]]);
    alignBodies(doc, boxes, a, [b], [{ axis: 0, how: 'centre' }, { axis: 1, how: 'centre' }, { axis: 2, how: 'after' }]);
    expect(doc.nodes[b].position).toEqual([5, 5, 25]);
  });
});
