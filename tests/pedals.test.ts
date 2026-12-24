import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { createDoc } from '../src/core/doc';
import { buildProgram } from '../src/core/program';
import { analyzeMechanism, solveMechanism } from '../src/core/mechanism';
import { saySpeed } from '../src/core/jointmotion';
import type { ModelChange } from '../src/core/program';
import { buildPhysicsModel } from '../src/physics/model';
import { loadRapier, PhysicsWorld } from '../src/physics/world';
import { goKartDoc } from '../src/templates';

let engine: GeometryEngine;
let R: Awaited<ReturnType<typeof loadRapier>>;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); R = await loadRapier(); });

const start = () => {
  const doc = goKartDoc(), model = buildPhysicsModel(doc, engine), world = new PhysicsWorld(R, model);
  const joint = (name: string) => model.joints.find((j) => j.name === name)!;
  const go = (drive: number | null, seconds: number) => { world.controls.drive = drive; for (let t = 0; t < seconds; t += 0.05) world.advance(0.05, 1e6); };
  const speed = () => world.readout(model.driven!).speed;
  return { doc, model, world, joint, go, speed };
};

describe('the pedals of the go-kart', () => {
  it('press toward the front, and work the throttle and the brake', { timeout: 120000 }, () => {
    const { model, world, joint, go, speed } = start();
    const foot = (name: string) => { const j = joint(name), c = new Vector3(...model.bodies[j.a].mass.com); return c.clone().applyMatrix4(world.moved(j.a)).applyMatrix4(world.moved(j.b).invert()).sub(c); };
    // nobody presses anything: it stays where it is
    go(0, 1);
    expect(world.pedal('throttle')).toBeLessThan(0.05);
    expect(speed()).toBeLessThan(150);
    // the right foot goes down: the pedal tips forward and the kart pulls away
    go(1, 3);
    expect(world.pedal('throttle')).toBeGreaterThan(0.9);
    expect(world.pedal('brake')).toBeLessThan(0.1);
    expect(foot('Throttle pedal').y).toBeLessThan(-15);
    const fast = speed();
    expect(fast).toBeGreaterThan(4000);
    // the brake: the throttle comes up, and it stops without going backwards
    go(-1, 1.5);
    expect(world.pedal('throttle')).toBeLessThan(0.1);
    expect(world.pedal('brake')).toBeGreaterThan(0.9);
    const slowed = speed();
    expect(slowed).toBeLessThan(0.7 * fast);
    go(-1, 4);
    expect(speed()).toBeLessThan(150);
    // let go, both come back up
    go(0, 0.6);
    expect(world.pedal('brake')).toBeLessThan(0.05);
    world.dispose();
  });

  it('pull as hard as they are pressed, and by themselves with nobody at the controls', { timeout: 120000 }, () => {
    const half = start(), full = start(), alone = start();
    half.go(0.5, 4); full.go(1, 4); alone.go(null, 4);
    expect(half.speed()).toBeGreaterThan(1000);
    expect(half.speed()).toBeLessThan(0.8 * full.speed());
    expect(alone.speed() / full.speed()).toBeCloseTo(1, 1);
    for (const s of [half, full, alone]) s.world.dispose();
  });

  it('are down in Run while the engine runs', () => {
    const doc = goKartDoc(), m = analyzeMechanism(doc, engine), s = solveMechanism(m, doc.run);
    expect(saySpeed(s.joints[m.joints.pieces.find((p) => p.name === 'Throttle pedal')!.index])).toBe('pressed');
    expect(s.joints[m.joints.pieces.find((p) => p.name === 'Brake pedal')!.index].by).toBe('none');
  });
});

describe('what a pedal needs', () => {
  const build = (joint: object) => {
    const doc = createDoc('t');
    return { doc, ...buildProgram(doc, engine, 'm', {
      parts: [{ ref: 'base', shape: 'box', from: [-50, -50, 0], to: [50, 50, 10] }, { ref: 'lever', shape: 'box', from: [-10, -5, 12], to: [10, 5, 80] }],
      joints: [{ part: 'lever', turns_on: 'base', axis: 'x', at: [0, 0, 12], ...joint }],
    } as unknown as ModelChange) };
  };
  it('goes toward the front unless told how far', () => {
    const r = build({ pedal: 'throttle' });
    expect(r.errors).toEqual([]);
    expect(r.doc.joints![0]).toMatchObject({ pedal: { does: 'throttle' }, range: [0, 18] });
    expect(r.doc.joints![0].drive).toBeUndefined();
  });
  it('says what is wrong', () => {
    expect(build({ pedal: 'clutch' }).errors.join()).toMatch(/throttle" or "brake/);
    expect(build({ pedal: 'throttle', rpm: 20 }).errors.join()).toMatch(/pressed by whoever drives/);
    expect(build({ pedal: 'brake', brakes: 'base' }).errors.join()).toMatch(/does not turn on any joint/);
    expect(build({ brakes: 'base' }).errors.join()).toMatch(/goes with "pedal"/);
  });
});
