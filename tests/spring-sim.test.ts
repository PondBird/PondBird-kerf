import { beforeAll, describe, expect, it } from 'vitest';
import { addPart, createDoc } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { buildPhysicsModel } from '../src/physics/model';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import type { Doc } from '../src/core/types';

let R: Rapier;
beforeAll(async () => { await initKernel(); R = await loadRapier(); });

const run = (doc: Doc) => { const model = buildPhysicsModel(doc, new GeometryEngine()); return { model, world: new PhysicsWorld(R, model) }; };
const go = (w: PhysicsWorld, s: number) => { for (let i = Math.round(s / w.dt); i > 0; i--) w.step(); };
const G = 9.81;

/** A steel block on a spring on a plate held in place. Standing height of the spring: 40 mm. */
function weightOnSpring(kg: number, base = true) {
  const doc = createDoc();
  const side = 60, h = (kg / 7.87e-6) / (side * side);
  const id = insertComponent(doc, 'spring', {}, { position: [0, 0, 30] });
  const block = addPart(doc, { shape: 'box', name: 'Weight', params: { width: side, depth: side, height: h }, position: [0, 0, 50 + h / 2], material: 'steel_1018' });
  const plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 80, depth: 80, height: 10 }, position: [0, 0, 5], material: 'steel_1018' });
  doc.physics = { gravity: G, floor: true, bodies: base ? { [plate]: { hold: 'fixed' } } : {}, speed: 1 };
  // guided, as a piston is: a tall weight on one thin spring falls over
  doc.joints = [{ id: 'j1', name: 'Guide', kind: 'slide', parts: [block], on: plate, at: [0, 0, 0], axis: [0, 0, 1] }];
  return { doc, id, block, plate };
}

describe('springs in Simulate', () => {
  it('a weight on a spring settles where its push equals the weight', () => {
    for (const kg of [0.5, 3]) {
      const { doc, id } = weightOnSpring(kg);
      const { model, world } = run(doc);
      const i = model.bodies.findIndex((b) => b.bodies.includes(id)), coil = model.bodies[i].soft!.coil!;
      expect(coil.ends.every((e) => e >= 0)).toBe(true);
      expect(coil.rate).toBeCloseTo(3.4, 1);
      go(world, 6);
      const r = world.coilReadout(i)!;
      expect(r.squash, `${kg} kg`).toBeCloseTo((kg * G) / coil.rate, 1);
      expect(r.push).toBeCloseTo(kg * G, 0);
    }
  });

  it('bounces as often as its stiffness and the weight say', () => {
    const { doc, id } = weightOnSpring(2);
    const { model, world } = run(doc);
    const i = model.bodies.findIndex((b) => b.bodies.includes(id)), k = model.bodies[i].soft!.coil!.rate * 1000;
    let crossings = 0, last = 0;
    const rest = (2 * G) / (k / 1000), t0 = world.time;
    while (world.time - t0 < 1.5) { world.step(); const s = Math.sign(world.coilReadout(i)!.squash - rest); if (last && s !== last) crossings++; last = s; }
    expect(crossings / 2 / 1.5).toBeCloseTo(Math.sqrt(k / 2) / (2 * Math.PI), 0);
  });

  it('stops when its coils touch, however heavy the load', () => {
    const { doc, id } = weightOnSpring(20);
    const { model, world } = run(doc);
    const i = model.bodies.findIndex((b) => b.bodies.includes(id));
    go(world, 3);
    expect(world.coilReadout(i)!.squash).toBeGreaterThan(27);
    expect(world.coilReadout(i)!.squash).toBeLessThan(28.6);
  });

  it('stands on the floor by itself, and holds up what sits on it', () => {
    const doc = createDoc();
    const id = insertComponent(doc, 'spring', {}, { position: [0, 0, 20] });
    const alone = run(doc);
    go(alone.world, 1);
    expect(Math.abs(alone.world.coilReadout(0)!.squash)).toBeLessThan(0.2);
    expect(alone.world.readout(0).speed).toBeLessThan(5);
    addPart(doc, { shape: 'cylinder', name: 'Lid', params: { diameter: 30, height: 10 }, position: [0, 0, 45], material: 'steel_1018' });
    const { model, world } = run(doc), i = model.bodies.findIndex((b) => b.bodies.includes(id));
    go(world, 2);
    expect(world.coilReadout(i)!.push).toBeCloseTo(0.0556 * G, 1);
  });

  it('pushes a hinged part back to its stop', () => {
    const doc = createDoc();
    const base = addPart(doc, { shape: 'box', name: 'Base', params: { width: 120, depth: 30, height: 10 }, position: [0, 0, 5], material: 'steel_1018' });
    const lever = addPart(doc, { shape: 'box', name: 'Lever', params: { width: 100, depth: 20, height: 6 }, position: [0, 0, 53], material: 'steel_1018' });
    const id = insertComponent(doc, 'spring', {}, { position: [40, 0, 30] });
    doc.joints = [{ id: 'j1', name: 'Lever hinge', kind: 'turn', parts: [lever], on: base, at: [-50, 0, 0], axis: [0, 1, 0], range: [-5, 30] }, { id: 'j2', name: 'Base', kind: 'fixed', parts: [base], on: null, at: [0, 0, 0], axis: [0, 0, 1] }];
    const { model, world } = run(doc), i = model.bodies.findIndex((b) => b.bodies.includes(id));
    const l = model.bodies.findIndex((b) => b.bodies.includes(lever));
    expect(new Set(model.bodies[i].soft!.coil!.ends)).toEqual(new Set([l, model.bodies.findIndex((b) => b.bodies.includes(base))]));
    go(world, 2);
    // the lever's weight, 0.094 kg, is carried half by the hinge: the spring barely gives
    expect(world.coilReadout(i)!.squash).toBeGreaterThan(0);
    expect(world.coilReadout(i)!.squash).toBeLessThan(0.5);
  });
});
