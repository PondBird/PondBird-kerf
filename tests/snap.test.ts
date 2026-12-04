import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, worldMatrix } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { analyzeMechanism } from '../src/core/mechanism';
import { roundFeatures } from '../src/core/features';
import { autoConnect, nearSnap, snapDropped } from '../src/core/build';
import type { PartNode } from '../src/core/types';
import { Vector3 } from 'three';

beforeAll(async () => { await initKernel(); });

const centre = (doc: ReturnType<typeof createDoc>, id: string) => new Vector3().setFromMatrixPosition(worldMatrix(doc, id));

describe('snapping dropped parts together', () => {
  it('puts a gear dropped next to a motor shaft onto it, gripping', () => {
    const doc = createDoc();
    const motor = insertComponent(doc, 'dc-motor-130', {});
    const shaft = roundFeatures(doc, motor).find((f) => f.kind === 'shaft' && /shaft/i.test(f.label))!;
    const d = new Vector3(...shaft.dir);
    const tip = new Vector3(...shaft.origin).addScaledVector(d, (shaft.t0 + shaft.t1) / 2);
    // dropped 2.5 mm off the shaft's axis
    const gear = addPart(doc, { shape: 'gear', name: 'Pinion', params: { module: 1, teeth: 12, thickness: 4, bore_diameter: 5 }, position: [tip.x + 2.5, tip.y, tip.z] });
    const snap = nearSnap(doc, gear);
    expect(snap?.kind).toBe('shaft');
    const res = snapDropped(doc, gear)!;
    expect(res.message).toMatch(/bore went from 5 to 2 mm so it grips/);
    const c = centre(doc, gear).sub(new Vector3(...shaft.origin));
    expect(c.addScaledVector(d, -c.dot(d)).length()).toBeLessThan(1e-3);
    expect((doc.nodes[gear] as PartNode).params.bore_diameter).toBe(2);
    const m = analyzeMechanism(doc, new GeometryEngine());
    expect(m.groups.find((g) => g.bodies.includes(gear))?.drivers).toContain(motor);
    // now it is on the shaft, it stays put
    expect(nearSnap(doc, gear)).toBeNull();
  });

  it('meshes a gear dropped roughly the right distance from another', () => {
    const doc = createDoc();
    const a = addPart(doc, { shape: 'gear', name: 'A', params: { module: 2, teeth: 20, thickness: 6, bore_diameter: 5 } });
    const b = addPart(doc, { shape: 'gear', name: 'B', params: { module: 2, teeth: 31, thickness: 6, bore_diameter: 5 }, position: [40, 30, 1], rotation: [0, 0, 11] });
    expect(nearSnap(doc, b)?.kind).toBe('mesh');
    const res = snapDropped(doc, b)!;
    expect(res.message).toMatch(/51 mm apart/);
    expect(centre(doc, b).distanceTo(centre(doc, a))).toBeCloseTo(51, 3);
    // stays on the side it was dropped on
    expect(centre(doc, b).y).toBeGreaterThan(20);
    expect(analyzeMechanism(doc, new GeometryEngine()).meshes).toHaveLength(1);
    expect(nearSnap(doc, b)).toBeNull();
  });

  it('puts a new motor\'s shaft into a gear, sizing the gear\'s bore, not the motor', () => {
    const doc = createDoc();
    const gear = addPart(doc, { shape: 'gear', name: 'Wheel', params: { module: 1, teeth: 30, thickness: 5, bore_diameter: 8 }, position: [20, 10, 2.5] });
    const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [0, 0, 30] });
    const res = autoConnect(doc, motor, gear, 'grip');
    expect(res.message).toMatch(/8 to 2 mm/);
    // the gear stays where it was; the motor moved to it
    expect(doc.nodes[gear].position).toEqual([20, 10, 2.5]);
    const shaft = roundFeatures(doc, motor).find((f) => f.kind === 'shaft' && /shaft/i.test(f.label))!;
    const off = new Vector3(20, 10, 2.5).sub(new Vector3(...shaft.origin));
    const d = new Vector3(...shaft.dir);
    expect(off.addScaledVector(d, -off.dot(d)).length()).toBeLessThan(1e-3);
    expect(analyzeMechanism(doc, new GeometryEngine()).groups.find((g) => g.bodies.includes(gear))?.drivers).toContain(motor);
  });

  it('leaves parts alone when nothing is close, or the gears cannot mesh', () => {
    const doc = createDoc();
    addPart(doc, { shape: 'gear', params: { module: 2, teeth: 20, thickness: 6, bore_diameter: 5 } });
    const far = addPart(doc, { shape: 'gear', params: { module: 2, teeth: 20, thickness: 6, bore_diameter: 5 }, position: [90, 0, 0] });
    expect(nearSnap(doc, far)).toBeNull();
    const other = addPart(doc, { shape: 'gear', params: { module: 1, teeth: 40, thickness: 6, bore_diameter: 5 }, position: [0, 61, 0] });
    expect(nearSnap(doc, other)).toBeNull();
    const tilted = addPart(doc, { shape: 'gear', params: { module: 2, teeth: 20, thickness: 6, bore_diameter: 5 }, position: [-41, 0, 0], rotation: [60, 0, 0] });
    expect(nearSnap(doc, tilted)).toBeNull();
  });
});
