import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { Vector3 } from 'three';
import { analyzeMechanism, beltSpeed, solveMechanism } from '../src/core/mechanism';
import { worldTransform } from '../src/core/doc';
import { buildPhysicsModel } from '../src/physics/model';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import { beltConveyorDoc, gearDriveDoc } from '../src/templates';

let R: Rapier;
beforeAll(async () => {
  await initKernel();
  R = await loadRapier();
});

describe('battery gear drive template', () => {
  it('turns the output wheel a third as fast as the motor, on the battery pack', () => {
    const doc = gearDriveDoc();
    const m = analyzeMechanism(doc, new GeometryEngine());
    expect(m.notes).toEqual([]);
    expect(m.packs.map((p) => p.name)).toEqual(['2 × AA']);
    expect(m.meshes).toHaveLength(1);
    const names = m.groups.map((g) => g.bodies.map((b) => doc.nodes[b].name).sort().join(' + '));
    expect(names).toEqual(['Pinion (12 teeth)', 'Axle + Output wheel']);
    const s = solveMechanism(m, doc.run);
    const motor = s.drivers.get(m.drivers[0].id)!;
    expect(motor.status).toBe('running');
    expect(motor.source).toBe('2 × AA');
    expect(s.groups[1].rpm / s.groups[0].rpm).toBeCloseTo(-1 / 3);
  });
});

describe('belt conveyor template', () => {
  it('turns both rollers at 100 rpm in Run and carries the parcels along in Simulate', { timeout: 60000 }, () => {
    const doc = beltConveyorDoc();
    const engine = new GeometryEngine();
    const m = analyzeMechanism(doc, engine);
    expect(m.notes).toEqual([]);
    const s = solveMechanism(m, doc.run);
    expect(m.groups).toHaveLength(2);
    for (const g of m.groups) expect(Math.abs(s.groups[g.index].rpm)).toBeCloseTo(100, 0);
    const v = (100 * Math.PI / 30) * 16;
    expect(Math.abs(beltSpeed(m.belts[0], s))).toBeCloseTo(v, 0);
    const model = buildPhysicsModel(doc, engine);
    expect(model.notes).toEqual([]);
    // the frame, motor and belt are one body standing on the floor; the rollers turn in it
    const names = (i: number) => model.bodies[i].bodies.map((id) => doc.nodes[id].name);
    expect(names(model.belts[0].body)).toEqual(expect.arrayContaining(['Base plate', 'N20 gear motor', 'Belt']));
    expect(model.joints.filter((j) => j.kind === 'hinge')).toHaveLength(2);
    const world = new PhysicsWorld(R, model);
    world.advance(0.5, 1e9);
    const parcel = Object.values(doc.nodes).find((n) => n.name === 'Parcel 1')!.id;
    const i = model.bodies.findIndex((b) => b.bodies.includes(parcel));
    const p0 = new Vector3(...worldTransform(doc, parcel).position);
    const p = p0.clone().applyMatrix4(world.delta(i));
    // toward the idler end, at the belt's speed once it got going
    expect(p.x - p0.x).toBeGreaterThan(0.5 * v * 0.8);
    expect(p.x - p0.x).toBeLessThan(0.5 * v * 1.05);
    expect(Math.abs(p.z - p0.z)).toBeLessThan(2);
  });
});
