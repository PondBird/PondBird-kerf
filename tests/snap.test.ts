import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, cutInto, worldMatrix } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { analyzeMechanism } from '../src/core/mechanism';
import { boreSlide, roundFeatures } from '../src/core/features';
import { attachAll, autoConnect, nearSnap, placeOffTip, snapDropped } from '../src/core/build';
import { combineBodies } from '../src/core/join';
import type { PartNode } from '../src/core/types';
import { Vector3 } from 'three';

beforeAll(async () => { await initKernel(); });

const centre = (doc: ReturnType<typeof createDoc>, id: string) => new Vector3().setFromMatrixPosition(worldMatrix(doc, id));

describe('attaching parts moved close together', () => {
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

/** A body's world box along Z, rounded to 0.01 mm. */
function zRange(e: GeometryEngine, doc: ReturnType<typeof createDoc>, id: string): [number, number] {
  const m = e.worldSolid(doc, id)!;
  const b = m.boundingBox();
  m.delete();
  return [Math.round(b.min[2] * 100) / 100, Math.round(b.max[2] * 100) / 100];
}

describe('where attached parts go', () => {
  it('slides a bore to the nearer end of the room on a shaft, keeping it where it is in the middle', () => {
    // a 5 mm bore near the top of a 0..40 shaft goes flush with the top
    expect(boreSlide([0, 40], [[0, 40]], [33.5, 38.5]).u).toBeCloseTo(1.5);
    // one near the bottom goes flush with the bottom, one in the middle stays
    expect(boreSlide([0, 40], [[0, 40]], [1, 6]).u).toBeCloseTo(-1);
    expect(boreSlide([0, 40], [[0, 40]], [18, 23]).u).toBeCloseTo(0);
    // only the bare stretch counts: 1.5..9.5 of a motor shaft that starts inside the motor at −2
    expect(boreSlide([-2, 9.5], [[1.5, 9.5]], [-1, 3]).u).toBeCloseTo(2.5);
    // too long for the bare stretch: against the motor, out past the tip
    const long = boreSlide([-2, 9.5], [[1.5, 9.5]], [20, 30]);
    expect(long.u).toBeCloseTo(-18.5);
    expect(long.fits).toBe(false);
  });

  it('puts a gear on the end of a plain axle nearer where it was left, not the bottom', () => {
    const e = new GeometryEngine();
    const doc = createDoc();
    addPart(doc, { shape: 'cylinder', name: 'Axle', params: { diameter: 5, height: 40 }, position: [0, 0, 20] });
    const gear = addPart(doc, { shape: 'gear', name: 'G', params: { module: 1, teeth: 20, thickness: 5, bore_diameter: 5 }, position: [1, 0, 36] });
    expect(nearSnap(doc, gear)?.kind).toBe('shaft');
    snapDropped(doc, gear, e);
    expect(zRange(e, doc, gear)).toEqual([35, 40]);
  });

  it('puts a gear on a motor shaft outside the motor: against its face or flush with the tip, whichever is nearer', () => {
    const e = new GeometryEngine();
    for (const [z, want] of [[2.5, [1.5, 5.5]], [12, [5.5, 9.5]]] as const) {
      const doc = createDoc();
      const motor = insertComponent(doc, 'dc-motor-130');
      const gear = addPart(doc, { shape: 'gear', name: 'G', params: { module: 1, teeth: 15, thickness: 4, bore_diameter: 2 }, position: [0, 0, z] });
      autoConnect(doc, gear, motor, 'grip', e);
      // the motor's front boss ends at 1.5 and its shaft at 9.5
      expect(zRange(e, doc, gear)).toEqual(want);
    }
  });

  it('turns a motor brought to a gear so the gear sits on the bare shaft, not in the motor', () => {
    const e = new GeometryEngine();
    const doc = createDoc();
    const gear = addPart(doc, { shape: 'gear', name: 'G', params: { module: 1, teeth: 15, thickness: 6, bore_diameter: 2 }, position: [0, 0, 3] });
    const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [0, 0, 40] });
    autoConnect(doc, motor, gear, 'grip', e);
    // the gear (0..6) is against the motor's face, below which the motor is
    const [, top] = zRange(e, doc, motor);
    expect(top).toBeCloseTo(8);
    expect(zRange(e, doc, gear)).toEqual([0, 6]);
  });

  it('waits a new gear just past the shaft tip, then attaches it flush with the tip', () => {
    const e = new GeometryEngine();
    const doc = createDoc();
    const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [10, 0, 0], rotation: [0, 90, 0] });
    const shaft = roundFeatures(doc, motor).find((f) => f.kind === 'shaft' && /shaft/i.test(f.label))!;
    const gear = addPart(doc, { shape: 'gear', name: 'G', params: { module: 1, teeth: 15, thickness: 6, bore_diameter: 2 } });
    placeOffTip(doc, gear, shaft, e);
    const g = roundFeatures(doc, gear).find((f) => f.kind === 'gear')!;
    // on the shaft's line, square to it, beyond the tip (the shaft points along +X here)
    expect(Math.abs(new Vector3(...g.dir).dot(new Vector3(...shaft.dir)))).toBeCloseTo(1);
    expect(g.origin[0]).toBeCloseTo(10 + 9.5 + 2 + 3);
    expect(nearSnap(doc, gear)?.kind).toBe('shaft');
    autoConnect(doc, gear, motor, 'grip', e);
    const m = e.worldSolid(doc, gear)!;
    const b = m.boundingBox();
    m.delete();
    expect(b.min[0]).toBeCloseTo(10 + 3.5);
    expect(b.max[0]).toBeCloseTo(10 + 9.5);
  });

  it('puts a pin through a hole from the side it is on, and stops it at the bottom of a blind hole', () => {
    const e = new GeometryEngine();
    // through: a 5 mm plate, the pin above it
    let doc = createDoc();
    let plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 40, depth: 40, height: 5 }, position: [0, 0, 2.5] });
    plate = cutInto(doc, plate, [addPart(doc, { shape: 'cylinder', name: 'Hole', params: { diameter: 5, height: 6 }, position: [0, 0, 2.5] })]);
    let pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 4.7, height: 20 }, position: [0.5, 0, 15] });
    snapDropped(doc, pin, e);
    expect(zRange(e, doc, pin)).toEqual([0, 20]);
    // blind: a 6 mm deep hole from the top of a 10 mm block
    doc = createDoc();
    plate = addPart(doc, { shape: 'box', name: 'Block', params: { width: 40, depth: 40, height: 10 }, position: [0, 0, 5] });
    cutInto(doc, plate, [addPart(doc, { shape: 'cylinder', name: 'Hole', params: { diameter: 5, height: 6.5 }, position: [0, 0, 7.25] })]);
    pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 4.7, height: 20 }, position: [0, 0, 21] });
    snapDropped(doc, pin, e);
    expect(zRange(e, doc, pin)).toEqual([4, 24]);
  });

  it('never fills a tube when a joined cylinder and gear are moved inside it', () => {
    const e = new GeometryEngine();
    const doc = createDoc();
    const tube = addPart(doc, { shape: 'tube', name: 'Tube', params: { outer_diameter: 30, inner_diameter: 24, height: 40 }, position: [0, 0, 20] });
    const rod = addPart(doc, { shape: 'cylinder', name: 'Rod', params: { diameter: 6, height: 30 }, position: [40, 0, 15] });
    const gear = addPart(doc, { shape: 'gear', name: 'G', params: { module: 1, teeth: 16, thickness: 4, bore_diameter: 6 }, position: [40, 0, 28] });
    const joined = combineBodies(doc, e, 'union', [rod, gear]);
    // only the two picked bodies were joined
    expect(doc.order).toContain(tube);
    expect(doc.order).toHaveLength(2);
    // moved into the tube
    const id = joined.id;
    doc.nodes[id].position = [2, 0, 5];
    expect(nearSnap(doc, id)).toBeNull();
    attachAll(doc, e);
    expect((doc.nodes[tube] as PartNode).params).toMatchObject({ outer_diameter: 30, inner_diameter: 24, height: 40 });
    // a thin rod lying in the tube is not offered either
    const loose = addPart(doc, { shape: 'cylinder', name: 'Loose', params: { diameter: 6, height: 30 }, position: [-3, 0, 20] });
    expect(nearSnap(doc, loose)).toBeNull();
  });
});
