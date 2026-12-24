import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { analyzeMechanism, solveMechanism } from '../src/core/mechanism';
import { gearDriveDoc } from '../src/templates';
import { meshMass, principal } from '../src/physics/mass';
import { buildPhysicsModel } from '../src/physics/model';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import type { Doc, PhysicsSettings } from '../src/core/types';

let R: Rapier;
beforeAll(async () => {
  await initKernel();
  R = await loadRapier();
});

const physics = (doc: Doc, p: Partial<PhysicsSettings>) => {
  doc.physics = { gravity: 9.81, floor: true, bodies: {}, ...doc.physics, ...p };
};

function simulate(doc: Doc, seconds: number) {
  const engine = new GeometryEngine();
  const model = buildPhysicsModel(doc, engine);
  const world = new PhysicsWorld(R, model);
  const steps = Math.round(seconds / world.dt);
  for (let i = 0; i < steps; i++) world.step();
  return { model, world, engine };
}

/** Where a point of a body (as drawn) is now. */
function now(world: PhysicsWorld, body: number, p: Vector3, seg = 0) {
  return p.clone().applyMatrix4(world.delta(body, seg));
}

describe('mass properties', () => {
  it('weighs and spins a box as its shape says', () => {
    // 10 × 20 × 30 mm of aluminium (2.7 g/cm³), away from the origin
    const P: number[] = [];
    for (const z of [0, 30]) for (const y of [0, 20]) for (const x of [100, 110]) P.push(x, y, z);
    const idx = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
    const m = meshMass(P, idx, 2.7e-6);
    expect(m.mass).toBeCloseTo(6000 * 2.7e-6, 9);
    expect(m.com[0]).toBeCloseTo(105, 6);
    expect(m.com[1]).toBeCloseTo(10, 6);
    expect(m.com[2]).toBeCloseTo(15, 6);
    // I = m(b² + c²)/12 about each axis through the centre
    expect(m.inertia[0]).toBeCloseTo((m.mass * (20 ** 2 + 30 ** 2)) / 12, 9);
    expect(m.inertia[4]).toBeCloseTo((m.mass * (10 ** 2 + 30 ** 2)) / 12, 9);
    expect(m.inertia[8]).toBeCloseTo((m.mass * (10 ** 2 + 20 ** 2)) / 12, 9);
    expect(Math.abs(m.inertia[1])).toBeLessThan(1e-12);
    const p = principal(m.inertia);
    expect([...p.moments].sort((a, b) => a - b)[0]).toBeCloseTo((m.mass * 500) / 12, 9);
  });

  it('gives a part its material’s weight', () => {
    const doc = createDoc();
    addPart(doc, { shape: 'cylinder', name: 'Steel puck', params: { diameter: 40, height: 10 }, material: 'steel_1018' });
    const model = buildPhysicsModel(doc, new GeometryEngine());
    // π·20²·10 mm³ of 7.87 g/cm³ steel, to within the faceting of the circle
    expect(model.bodies[0].mass.mass).toBeCloseTo(Math.PI * 400 * 10 * 7.87e-6, 3);
  });
});

describe('gravity', () => {
  /** A ball 100 mm above a plate, set loose. */
  function drop(g: number) {
    const doc = createDoc();
    addPart(doc, { shape: 'box', name: 'Plate', params: { width: 100, depth: 100, height: 5 }, position: [0, 0, 2.5] });
    const ball = addPart(doc, { shape: 'sphere', name: 'Ball', params: { diameter: 20 }, position: [0, 0, 115], material: 'steel_1018' });
    physics(doc, { gravity: g, bodies: { [ball]: { hold: 'loose' } } });
    return { doc, ball };
  }

  it('drops a ball as fast as Earth’s gravity says', () => {
    const { doc, ball } = drop(9.81);
    const { model, world } = simulate(doc, 0.1);
    const i = model.bodies.findIndex((b) => b.bodies.includes(ball));
    const fell = 115 - now(world, i, new Vector3(0, 0, 115)).z;
    expect(fell).toBeCloseTo(0.5 * 9810 * 0.01, -0.5); // 49 mm
  });

  it('drops it slower on the Moon, and not at all with gravity off', () => {
    const moon = drop(1.62);
    const m = simulate(moon.doc, 0.1);
    const i = m.model.bodies.findIndex((b) => b.bodies.includes(moon.ball));
    expect(115 - now(m.world, i, new Vector3(0, 0, 115)).z).toBeCloseTo(0.5 * 1620 * 0.01, 0);
    const space = drop(0);
    const s = simulate(space.doc, 0.5);
    const k = s.model.bodies.findIndex((b) => b.bodies.includes(space.ball));
    expect(now(s.world, k, new Vector3(0, 0, 115)).z).toBeCloseTo(115, 3);
  });

  it('comes to rest on the floor, and bounces like its material', () => {
    // rubber bounces higher than steel off the same steel plate
    const bounce = (material: string) => {
      const doc = createDoc();
      addPart(doc, { shape: 'box', name: 'Plate', params: { width: 200, depth: 200, height: 5 }, position: [0, 0, 2.5], material: 'steel_1018' });
      const ball = addPart(doc, { shape: 'sphere', name: 'Ball', params: { diameter: 20 }, position: [0, 0, 115], material });
      physics(doc, { bodies: { [ball]: { hold: 'loose' } } });
      const engine = new GeometryEngine();
      const model = buildPhysicsModel(doc, engine);
      const world = new PhysicsWorld(R, model);
      const i = model.bodies.findIndex((b) => b.bodies.includes(ball));
      let top = 0, landed = false;
      for (let k = 0; k < Math.round(0.6 / world.dt); k++) {
        world.step();
        const z = now(world, i, new Vector3(0, 0, 115)).z;
        if (z < 16) landed = true;
        if (landed) top = Math.max(top, z);
      }
      return top - 15;
    };
    const rubber = bounce('rubber'), steel = bounce('steel_1018');
    expect(rubber).toBeGreaterThan(steel + 5);
    expect(rubber).toBeLessThan(100);
  });

  it('uses the grid as the floor: parts drawn in the air fall to it, parts drawn below it start on it', () => {
    const doc = createDoc();
    // nothing else under it: it still falls all the way to the grid, not onto a floor at its own height
    const high = addPart(doc, { shape: 'sphere', name: 'High ball', params: { diameter: 20 }, position: [0, 0, 100] });
    const sunk = addPart(doc, { shape: 'box', name: 'Sunk box', params: { width: 40, depth: 40, height: 20 }, position: [100, 0, -60] });
    const held = addPart(doc, { shape: 'box', name: 'Held box', params: { width: 20, depth: 20, height: 20 }, position: [-100, 0, -30] });
    physics(doc, { bodies: { [held]: { hold: 'fixed' } } });
    const { model, world } = simulate(doc, 0.6);
    expect(model.floor).toBe(0);
    const at = (id: string, p: Vector3) => now(world, model.bodies.findIndex((b) => b.bodies.includes(id)), p);
    expect(at(high, new Vector3(0, 0, 100)).z).toBeCloseTo(10, 0);
    // lifted at the start rather than pushed up slowly through the floor
    expect(at(sunk, new Vector3(100, 0, -60)).z).toBeCloseTo(10, 0);
    expect(model.notes.some((n) => n.startsWith('Sunk box is drawn below the grid'))).toBe(true);
    // a part held in place stays where it is drawn
    expect(at(held, new Vector3(-100, 0, -30)).z).toBeCloseTo(-30, 3);
  });
});

describe('spinning', () => {
  /** A top: a steel disc on a cone standing on its point, leaning 6° over. */
  function top(rpm: number) {
    const doc = createDoc();
    const cone = addPart(doc, { shape: 'cone', name: 'Point', params: { bottom_diameter: 0.5, top_diameter: 16, height: 20 }, position: [0, 0, 10], material: 'steel_1018' });
    const disc = addPart(doc, { shape: 'cylinder', name: 'Disc', params: { diameter: 40, height: 4 }, position: [0, 0, 22], material: 'steel_1018' });
    const t = combine(doc, 'union', cone, [disc], 'Top');
    doc.nodes[t].rotation = [6, 0, 0];
    physics(doc, { bodies: { [t]: { spin: rpm } } });
    return doc;
  }

  const tilt = (world: PhysicsWorld) => {
    const up = new Vector3(0, 0, 1).applyMatrix4(world.delta(0)).sub(new Vector3().applyMatrix4(world.delta(0))).normalize();
    // the top was drawn leaning 6° about X: compare with the world's up
    return (Math.acos(Math.min(1, up.applyAxisAngle(new Vector3(1, 0, 0), (6 * Math.PI) / 180).z)) * 180) / Math.PI;
  };

  it('keeps a fast top up, precessing, and lets a slow one fall', { timeout: 60000 }, () => {
    const fast = simulate(top(3000), 2);
    expect(fast.world.dt).toBeLessThanOrEqual(1 / 1000);
    expect(tilt(fast.world)).toBeLessThan(30);
    expect(fast.world.readout(0).rpm).toBeGreaterThan(2000);
    const still = simulate(top(0), 2);
    expect(tilt(still.world)).toBeGreaterThan(35);
  });
});

describe('motors and gears', () => {
  it('runs the battery gear drive: the motor spins up and the gears keep their ratio', { timeout: 60000 }, () => {
    const doc = gearDriveDoc();
    const engine = new GeometryEngine();
    const mech = analyzeMechanism(doc, engine);
    const steady = solveMechanism(mech, doc.run);
    const model = buildPhysicsModel(doc, engine);
    expect(model.motors).toHaveLength(1);
    expect(model.gears).toHaveLength(1);
    const world = new PhysicsWorld(R, model);
    for (let i = 0; i < Math.round(1 / world.dt); i++) world.step();
    const motorRpm = (world.motorSpeed(0) * 30) / Math.PI;
    const want = [...steady.drivers.values()][0].rpm;
    // spins up to its running speed (the gears add a little friction-free inertia only)
    expect(Math.abs(motorRpm)).toBeGreaterThan(0.8 * Math.abs(want));
    expect(Math.abs(motorRpm)).toBeLessThan(1.2 * Math.abs(want));
    // the wheel turns a third as fast, the other way (both measured against the base they turn in)
    const g = model.gears[0];
    const base = model.bodies.findIndex((b) => b.bodies.some((id) => doc.nodes[id].name === 'Base plate'));
    const w0 = world.segs[base][0].rb.angvel();
    const wa = world.segs[g.a][0].rb.angvel(), wb = world.segs[g.b][0].rb.angvel();
    const about = (w: { x: number; y: number; z: number }, a: number[]) => (w.x - w0.x) * a[0] + (w.y - w0.y) * a[1] + (w.z - w0.z) * a[2];
    expect(about(wb, g.axisB) / about(wa, g.axisA)).toBeCloseTo(g.ratio, 2);
    expect(Math.abs(g.ratio)).toBeCloseTo(12 / 36, 6);
    // and the base stays upright on the floor (the wheel's off-centre peg shakes it a little, as it would)
    const corner = now(world, base, new Vector3(55, 30, 0));
    expect(Math.abs(corner.z)).toBeLessThan(1);
    expect(corner.distanceTo(new Vector3(55, 30, 0))).toBeLessThan(10);
  });

  it('stands a gear drive drawn below the grid on it, all its parts raised together, and it still runs', { timeout: 60000 }, () => {
    const doc = gearDriveDoc();
    for (const id of doc.order) {
      const n = doc.nodes[id];
      n.position = [n.position[0], n.position[1], n.position[2] - 25];
    }
    const engine = new GeometryEngine();
    const model = buildPhysicsModel(doc, engine);
    const base = model.bodies.findIndex((b) => b.bodies.some((id) => doc.nodes[id].name === 'Base plate'));
    expect(model.bodies.filter((b) => b.lift).length).toBe(model.bodies.length);
    expect(model.bodies[base].lift).toBeCloseTo(25, 1);
    const world = new PhysicsWorld(R, model);
    for (let i = 0; i < Math.round(0.4 / world.dt); i++) world.step();
    const corner = now(world, base, new Vector3(55, 30, -25));
    expect(Math.abs(corner.z)).toBeLessThan(1);
    const g = model.gears[0];
    const w0 = world.segs[base][0].rb.angvel();
    const wa = world.segs[g.a][0].rb.angvel(), wb = world.segs[g.b][0].rb.angvel();
    const about = (w: { x: number; y: number; z: number }, a: number[]) => (w.x - w0.x) * a[0] + (w.y - w0.y) * a[1] + (w.z - w0.z) * a[2];
    expect(Math.abs(about(wa, g.axisA))).toBeGreaterThan(100);
    expect(about(wb, g.axisB) / about(wa, g.axisA)).toBeCloseTo(g.ratio, 2);
  });
});

describe('soft materials', () => {
  /** A 100 × 10 × 2 mm strip sticking out of a block held in place. */
  function strip(material: string) {
    const doc = createDoc();
    const block = addPart(doc, { shape: 'box', name: 'Clamp', params: { width: 20, depth: 20, height: 20 }, position: [-10, 0, 50] });
    const s = addPart(doc, { shape: 'box', name: 'Strip', params: { width: 100, depth: 10, height: 2 }, position: [50, 0, 50], material });
    physics(doc, { floor: false, bodies: { [block]: { hold: 'fixed' } } });
    return { doc, s };
  }

  it('bends rubber under its own weight, and not steel', { timeout: 60000 }, () => {
    const tipSag = (material: string) => {
      const { doc, s } = strip(material);
      const { model, world } = simulate(doc, 1.5);
      const i = model.bodies.findIndex((b) => b.bodies.includes(s));
      const b = model.bodies[i];
      const seg = b.soft ? b.soft.segments - 1 : 0;
      return { sag: 50 - now(world, i, new Vector3(98, 0, 50), seg).z, soft: !!b.soft };
    };
    const rubber = tipSag('rubber'), silicone = tipSag('silicone'), steel = tipSag('steel_1018');
    expect(rubber.soft).toBe(true);
    expect(steel.soft).toBe(false);
    // a 2 mm rubber strip droops a lot; silicone, softer still, more; steel stays straight
    expect(rubber.sag).toBeGreaterThan(10);
    expect(silicone.sag).toBeGreaterThan(rubber.sag);
    expect(Math.abs(steel.sag)).toBeLessThan(0.5);
  });
});

describe('conveyor belt', () => {
  it('carries a box along at the belt’s speed', { timeout: 60000 }, () => {
    const doc = createDoc();
    const conveyor = insertComponent(doc, 'conveyor-belt', { length: '300', width: '60' });
    // a box resting on the belt near its start
    const box = addPart(doc, { shape: 'box', name: 'Parcel', params: { width: 20, depth: 20, height: 20 }, position: [-100, 0, 70] });
    physics(doc, { bodies: { [conveyor]: { beltSpeed: 150 } }, pretend: true });
    const { model, world } = simulate(doc, 1);
    const i = model.bodies.findIndex((b) => b.bodies.includes(box));
    expect(model.bodies.find((b) => b.bodies.includes(conveyor))!.fixed).toBe(true);
    const p = now(world, i, new Vector3(-100, 0, 70));
    // it got going within a fraction of a second and then rode at 150 mm/s
    expect(p.x + 100).toBeGreaterThan(120);
    expect(p.x + 100).toBeLessThan(155);
    expect(Math.abs(p.y)).toBeLessThan(2);
    expect(world.readout(i).speed).toBeCloseTo(150, -1);
  });
});
