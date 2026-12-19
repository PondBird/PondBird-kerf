import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, duplicate, getNode } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { analyzeMechanism, dcModel, solveMechanism } from '../src/core/mechanism';
import { Motion } from '../src/core/motion';
import { toMat4 } from '../src/core/kernel';
import type { Doc, RunSettings } from '../src/core/types';

beforeAll(async () => {
  await initKernel();
});

/** A 130 motor standing at the origin (shaft up to z = 9.5) with a 20-tooth gear on its shaft. */
function motorWithGear(doc: Doc) {
  const motor = insertComponent(doc, 'dc-motor-130');
  const pinion = addPart(doc, { shape: 'gear', name: 'Pinion', params: { module: 0.5, teeth: 20, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
  return { motor, pinion };
}

const run = (doc: Doc, settings?: Partial<RunSettings>) => {
  const engine = new GeometryEngine();
  const m = analyzeMechanism(doc, engine);
  return { m, s: solveMechanism(m, { drives: {}, loads: {}, ...settings }) };
};

describe('mechanism', () => {
  it('tags components so they can run after being moved or copied', () => {
    const doc = createDoc();
    const motor = insertComponent(doc, 'nema-17', { length: '48' }, { position: [10, 0, 0], rotation: [90, 0, 0] });
    expect(getNode(doc, motor).component).toMatchObject({ id: 'nema-17', options: { length: '48' } });
    const copy = duplicate(doc, motor, [100, 0, 0]);
    const { m } = run(doc);
    expect(m.drivers.map((d) => d.id)).toEqual([motor, copy]);
    // the shaft points along the component's +Z, turned 90° about X: world -Y
    expect(m.drivers[0].axis.dir.y).toBeCloseTo(-1);
    expect(m.drivers[1].axis.origin.x).toBeCloseTo(110);
    expect(m.drivers[0].rotors.length).toBe(1);
  });

  it('turns a gear on the shaft and the gear it meshes with', () => {
    const doc = createDoc();
    const { motor, pinion } = motorWithGear(doc);
    // 40 teeth at module 0.5: centres (20 + 40) × 0.5 / 2 = 15 mm apart
    const wheel = addPart(doc, { shape: 'gear', name: 'Wheel', params: { module: 0.5, teeth: 40, thickness: 4, bore_diameter: 3 }, position: [15, 0, 6] });
    const { m, s } = run(doc);
    expect(m.groups).toHaveLength(2);
    expect(m.groups[0].bodies).toEqual([pinion]);
    expect(m.groups[1].bodies).toEqual([wheel]);
    expect(m.meshes).toHaveLength(1);
    expect(m.notes).toEqual([]);
    const d = s.drivers.get(motor)!;
    expect(d.status).toBe('running');
    expect(d.rpm).toBeGreaterThan(11000);
    expect(d.rpm).toBeLessThanOrEqual(11500);
    expect(s.groups[1].rpm / s.groups[0].rpm).toBeCloseTo(-0.5);
    // torque doubles at the bigger gear
    expect(s.groups[1].maxLoad! / s.groups[0].maxLoad!).toBeCloseTo(2);
  });

  it('starts gears placed tooth on tooth with a tooth in a gap, so they never turn through each other', () => {
    const overlapAt = (doc: Doc, angles: number[], pinion: string, wheel: string) => {
      const engine = new GeometryEngine();
      const m = analyzeMechanism(doc, engine);
      const s = solveMechanism(m, { drives: {}, loads: {} });
      const motion = new Motion(m);
      motion.setState(s);
      const gi = (id: string) => m.groups.findIndex((g) => g.bodies.includes(id));
      return angles.map((a) => {
        motion.angles[m.groups[gi(pinion)].train] = a;
        const p = engine.worldSolid(doc, pinion)!, w = engine.worldSolid(doc, wheel)!;
        const pt = p.transform(toMat4(motion.rotation(gi(pinion))));
        const wt = w.transform(toMat4(motion.rotation(gi(wheel))));
        const both = pt.intersect(wt);
        const v = both.volume();
        for (const x of [p, w, pt, wt, both]) x.delete();
        return v;
      });
    };
    const turns = [0, 0.05, 0.11, 0.4, 1.3, 2.9];
    let worst = 0;
    // the wheel turned by different amounts by hand, some putting a tooth right on a tooth
    for (const spin of [0, 2.25, 4.5, 6.75]) {
      const doc = createDoc();
      const { pinion } = motorWithGear(doc);
      const wheel = addPart(doc, { shape: 'gear', name: 'Wheel', params: { module: 0.5, teeth: 40, thickness: 4, bore_diameter: 3 }, position: [15, 0, 6], rotation: [0, 0, spin] });
      const v = overlapAt(doc, turns, pinion, wheel);
      worst = Math.max(worst, ...v);
    }
    // one tooth overlapping another would be about 0.3 mm³ at this size
    expect(worst).toBeLessThan(0.02);
  });

  it('jams gears whose teeth overlap without meshing, instead of turning them through each other', () => {
    const doc = createDoc();
    const { motor } = motorWithGear(doc);
    addPart(doc, { shape: 'gear', name: 'Wheel', params: { module: 0.5, teeth: 40, thickness: 4 }, position: [14.2, 0, 6] });
    const { m, s } = run(doc);
    expect(m.meshes).toHaveLength(0);
    expect(m.trains[0].jammed).toMatch(/Pinion and Wheel jam: their teeth overlap/);
    expect(s.drivers.get(motor)!.status).toBe('jammed');
  });

  it('says when gears are too far apart to mesh', () => {
    const doc = createDoc();
    motorWithGear(doc);
    addPart(doc, { shape: 'gear', name: 'Wheel', params: { module: 0.5, teeth: 40, thickness: 4 }, position: [15.6, 0, 6] });
    const { m } = run(doc);
    expect(m.meshes).toHaveLength(0);
    expect(m.notes.join(' ')).toMatch(/Pinion and Wheel nearly mesh: their centres are 15.6 mm apart and need to be 15 mm/);
  });

  it('runs slower on a sagging battery pack and stalls under too much load', () => {
    const doc = createDoc();
    const { motor, pinion } = motorWithGear(doc);
    // two AA cells side by side, touching: one 3 V pack
    const a = insertComponent(doc, 'battery', { type: 'AA' }, { position: [40, 0, 0] });
    insertComponent(doc, 'battery', { type: 'AA' }, { position: [54.5, 0, 0] });
    const { m } = run(doc);
    expect(m.packs).toHaveLength(1);
    expect(m.packs[0]).toMatchObject({ name: '2 × AA', volts: 3 });

    const onSupply = solveMechanism(m, { drives: {}, loads: {} }).drivers.get(motor)!;
    const onPack = solveMechanism(m, { drives: { [motor]: { power: a } }, loads: {} });
    const d = onPack.drivers.get(motor)!;
    expect(d.source).toBe('2 × AA');
    expect(d.volts).toBeLessThan(3);
    expect(d.volts).toBeCloseTo(3 - 0.3 * d.amps, 3);
    expect(d.rpm).toBeLessThan(onSupply.rpm);
    expect(onPack.packs[0].hours).toBeGreaterThan(5);

    // a load slows it and raises the current
    const loaded = solveMechanism(m, { drives: { [motor]: { power: a } }, loads: { [pinion]: 0.001 } }).drivers.get(motor)!;
    expect(loaded.rpm).toBeLessThan(d.rpm);
    expect(loaded.amps).toBeGreaterThan(d.amps);
    expect(loaded.torque).toBeCloseTo(0.001, 4);

    // more than its stall torque stops it
    const stalled = solveMechanism(m, { drives: { [motor]: { power: a } }, loads: { [pinion]: 0.01 } }).drivers.get(motor)!;
    expect(stalled.status).toBe('stalled');
    expect(stalled.rpm).toBe(0);
    expect(stalled.amps).toBeGreaterThan(1);
  });

  it('reverses when the wires are swapped, and stops when off', () => {
    const doc = createDoc();
    const { motor } = motorWithGear(doc);
    const { m } = run(doc);
    expect(solveMechanism(m, { drives: { [motor]: { reverse: true } }, loads: {} }).drivers.get(motor)!.rpm).toBeLessThan(-11000);
    const off = solveMechanism(m, { drives: { [motor]: { power: 'off' } }, loads: {} });
    expect(off.drivers.get(motor)!).toMatchObject({ status: 'off', rpm: 0, amps: 0 });
  });

  it('runs a PWM-driven motor on its average voltage', () => {
    const doc = createDoc();
    const { motor } = motorWithGear(doc);
    const { m, s: full } = run(doc);
    const half = solveMechanism(m, { drives: { [motor]: { duty: 0.5 } }, loads: {} }).drivers.get(motor)!;
    const fullRpm = full.drivers.get(motor)!.rpm;
    expect(half.volts).toBeCloseTo(1.5, 6);
    // the no-load speed follows the voltage, less a little for friction
    expect(half.rpm).toBeGreaterThan(0.4 * fullRpm);
    expect(half.rpm).toBeLessThan(0.5 * fullRpm);
    const zero = solveMechanism(m, { drives: { [motor]: { duty: 0 } }, loads: {} }).drivers.get(motor)!;
    expect(zero).toMatchObject({ status: 'off', rpm: 0 });
  });

  it('derives a DC motor model that matches its datasheet', () => {
    const mdl = dcModel({ volts: 3, rpm: 11500, noLoadAmps: 0.15, stallAmps: 1.5 });
    expect(mdl.R).toBeCloseTo(2);
    // no-load speed comes back out
    const w = (3 / mdl.R * mdl.kt - mdl.friction) / (mdl.kt * mdl.ke / mdl.R);
    expect(w * 60 / (2 * Math.PI)).toBeCloseTo(11500, 0);
  });

  it('turns a stepper at its set speed until the load is too much', () => {
    const doc = createDoc();
    const motor = insertComponent(doc, 'nema-17', { length: '40' });
    const hub = addPart(doc, { shape: 'tube', name: 'Hub', params: { outer_diameter: 20, inner_diameter: 5, height: 10 }, position: [0, 0, 15] });
    const { m } = run(doc);
    expect(m.groups[0].bodies).toEqual([hub]);
    const ok = solveMechanism(m, { drives: { [motor]: { rpm: 120 } }, loads: { [hub]: 0.1 } });
    expect(ok.drivers.get(motor)!).toMatchObject({ status: 'running', rpm: 120 });
    expect(ok.groups[0].rpm).toBeCloseTo(120);
    const slip = solveMechanism(m, { drives: { [motor]: { rpm: 1500 } }, loads: { [hub]: 0.3 } });
    expect(slip.drivers.get(motor)!.status).toBe('stalled');
    expect(slip.drivers.get(motor)!.message).toMatch(/Skips steps/);
  });

  it('moves a servo toward its angle and spins a fan from its voltage', () => {
    const doc = createDoc();
    const servo = insertComponent(doc, 'sg90-servo');
    const fan = insertComponent(doc, 'cooling-fan', { size: '40' }, { position: [80, 0, 0] });
    const { m } = run(doc);
    expect(m.trains).toHaveLength(2);
    const s = solveMechanism(m, { drives: { [servo]: { angle: 30, sweep: true }, [fan]: {} }, loads: {} });
    const sv = s.drivers.get(servo)!;
    expect(sv.status).toBe('servo');
    expect(sv.servo).toMatchObject({ target: 30, sweep: true, canMove: true });
    expect(sv.servo!.rpm).toBeGreaterThan(80);
    expect(s.trains.find((t) => t.servo)!.servo!.target).toBe(30);
    expect(s.drivers.get(fan)!).toMatchObject({ status: 'running', rpm: 6000 });
    expect(m.drivers.find((d) => d.id === fan)!.rotors.length).toBe(2);
  });
});
