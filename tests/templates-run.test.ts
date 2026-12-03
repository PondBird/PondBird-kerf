import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { analyzeMechanism, solveMechanism } from '../src/core/mechanism';
import { gearDriveDoc } from '../src/templates';

beforeAll(async () => {
  await initKernel();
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
