import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc } from '../src/core/doc';
import { buildBelt } from '../src/core/build';
import { insertComponent } from '../src/core/components';
import { analyzeMechanism, beltSpeed, solveMechanism } from '../src/core/mechanism';
import { buildPhysicsModel } from '../src/physics/model';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import { Store } from '../src/core/store';
import { executeTool } from '../src/ai/tools';
import type { Doc } from '../src/core/types';

let R: Rapier;
beforeAll(async () => {
  await initKernel();
  R = await loadRapier();
});

/** Runs Simulate for `seconds`, then says where a point of `id`'s body (as drawn) is. */
function simulate(doc: Doc, seconds: number) {
  const model = buildPhysicsModel(doc, new GeometryEngine());
  const world = new PhysicsWorld(R, model);
  world.advance(seconds, 1e9);
  const at = (id: string, p: Vector3) => p.clone().applyMatrix4(world.delta(model.bodies.findIndex((b) => b.bodies.includes(id))));
  return { model, world, at };
}

/** Two Ø30 rollers 60 mm long, their axles along Y, 200 mm apart, 40 mm up. */
function rollers(doc: Doc, gap = 200) {
  const a = addPart(doc, { shape: 'cylinder', name: 'Drive roller', params: { diameter: 30, height: 60 }, position: [0, 0, 40], rotation: [90, 0, 0] });
  const b = addPart(doc, { shape: 'cylinder', name: 'Idler roller', params: { diameter: 30, height: 60 }, position: [gap, 0, 40], rotation: [90, 0, 0] });
  return { a, b };
}

describe('belts', () => {
  it('wraps a belt round two rollers: a 2 mm band as wide as they are, resting on both', () => {
    const doc = createDoc();
    const { a, b } = rollers(doc);
    const { id, left } = buildBelt(doc, { bodies: [a, b] });
    expect(left).toEqual([]);
    const n = doc.nodes[id];
    expect(n.kind === 'part' && n.shape).toBe('belt');
    expect(n.kind === 'part' && n.material).toBe('rubber');
    const engine = new GeometryEngine();
    const s = engine.worldSolid(doc, id)!;
    const box = s.boundingBox();
    // the band's middle runs 400 mm straight and round two Ø32 half-turns
    expect(s.volume()).toBeCloseTo((400 + 2 * Math.PI * 16) * 2 * 60, -2);
    expect(box.min).toEqual([-17, -30, 23].map((v) => expect.closeTo(v, 0)));
    expect(box.max).toEqual([217, 30, 57].map((v) => expect.closeTo(v, 0)));
    expect(s.decompose().length).toBe(1);
    s.delete();
  });

  it('says why when the parts cannot take a belt', () => {
    const doc = createDoc();
    const { a, b } = rollers(doc, 25);
    expect(() => buildBelt(doc, { bodies: [a] })).toThrow(/two or more/);
    expect(() => buildBelt(doc, { bodies: [a, b] })).toThrow(/overlap/);
    const c = addPart(doc, { shape: 'cylinder', name: 'Upright', params: { diameter: 20, height: 20 }, position: [100, 0, 40] });
    expect(() => buildBelt(doc, { bodies: [a, c] })).toThrow(/different direction/);
    const box = addPart(doc, { shape: 'box', name: 'Block', params: { width: 20, depth: 20, height: 20 }, position: [100, 100, 40] });
    expect(() => buildBelt(doc, { bodies: [a, box] })).toThrow(/nothing round/);
  });

  it('runs: a motor turns the roller on its shaft, the belt turns the other roller the same way', () => {
    const doc = createDoc();
    insertComponent(doc, 'dc-motor-130');
    // Ø20 on the shaft (z 3 to 9), Ø40 idler 150 mm away on a parallel axle
    const drive = addPart(doc, { shape: 'cylinder', name: 'Drive roller', params: { diameter: 20, height: 6 }, position: [0, 0, 6] });
    const idler = addPart(doc, { shape: 'cylinder', name: 'Idler roller', params: { diameter: 40, height: 6 }, position: [150, 0, 6] });
    const { id: belt } = buildBelt(doc, { bodies: [drive, idler] });
    const m = analyzeMechanism(doc, new GeometryEngine());
    const s = solveMechanism(m, { drives: {}, loads: {} });
    const gd = m.groups.find((g) => g.bodies.includes(drive))!;
    const gi = m.groups.find((g) => g.bodies.includes(idler))!;
    expect(gd).toBeTruthy();
    expect(gi).toBeTruthy();
    expect(m.groups.some((g) => g.bodies.includes(belt))).toBe(false);
    expect(m.belts).toHaveLength(1);
    expect(gi.train).toBe(gd.train);
    const rd = s.groups[gd.index].rpm, ri = s.groups[gi.index].rpm;
    expect(Math.abs(rd)).toBeGreaterThan(10000);
    // same way round (seen along the same axis), at r_drive / r_idler with the belt's middle as the radius
    const same = Math.sign(gd.axis.dir.dot(gi.axis.dir));
    expect((ri * same) / rd).toBeCloseTo(11 / 21, 3);
    // belt speed = ω r at the drive roller
    const v = Math.abs(beltSpeed(m.belts[0], s));
    expect(v).toBeCloseTo((Math.abs(rd) * 2 * Math.PI / 60) * 11, 0);
    expect(m.notes).toEqual([]);
  });

  it('stops a belt that bends round something that cannot turn', () => {
    const doc = createDoc();
    insertComponent(doc, 'dc-motor-130');
    const drive = addPart(doc, { shape: 'cylinder', name: 'Drive roller', params: { diameter: 20, height: 6 }, position: [0, 0, 6] });
    // a post joined to a plate that sticks out to one side: one body, not centred on the post, so it cannot turn
    const post = addPart(doc, { shape: 'cylinder', name: 'Post', params: { diameter: 40, height: 6 }, position: [150, 0, 6] });
    const plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 120, depth: 60, height: 4 }, position: [190, 0, 1] });
    const stand = combine(doc, 'union', post, [plate], 'Stand');
    buildBelt(doc, { bodies: [drive, stand] });
    const m = analyzeMechanism(doc, new GeometryEngine());
    const s = solveMechanism(m, { drives: {}, loads: {} });
    const gd = m.groups.find((g) => g.bodies.includes(drive))!;
    expect(s.groups[gd.index].rpm).toBe(0);
    expect(m.trains[gd.train].jammed).toMatch(/no roller that turns/);
  });

  it('drives a conveyor from a motor on the end of a roller axle', () => {
    const doc = createDoc();
    const conveyor = insertComponent(doc, 'conveyor-belt');
    // the axles stick out to y = ±38; the shaft (along -Y once turned 90° about X) overlaps the +Y end by 0.5 mm
    const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [150, 38 + 9.5 - 0.5, 43], rotation: [90, 0, 0] });
    const m = analyzeMechanism(doc, new GeometryEngine());
    const s = solveMechanism(m, { drives: {}, loads: {} });
    expect(m.groups.some((g) => g.bodies.includes(conveyor))).toBe(false);
    expect(m.belts).toHaveLength(1);
    expect(m.belts[0]).toMatchObject({ id: conveyor, kind: 'conveyor' });
    const rpm = s.drivers.get(motor)!.rpm;
    expect(rpm).toBeGreaterThan(10000);
    expect(Math.abs(beltSpeed(m.belts[0], s))).toBeCloseTo((rpm * 2 * Math.PI / 60) * 16, -1);
  });
});

describe('belts in Simulate', () => {
  it('a gear motor turns a roller, the belt turns the other and carries a parcel at the rim speed', { timeout: 60000 }, () => {
    const doc = createDoc();
    // a 100 rpm gear motor, its shaft along -Y into a Ø30 roller; another roller 200 mm on; both 40 mm up
    const motor = insertComponent(doc, 'n20-gear-motor', { speed: '100' }, { position: [0, 28, 40], rotation: [90, 0, 0] });
    const drive = addPart(doc, { shape: 'cylinder', name: 'Drive roller', params: { diameter: 30, height: 40 }, position: [0, 0, 40], rotation: [90, 0, 0] });
    const idler = addPart(doc, { shape: 'cylinder', name: 'Idler roller', params: { diameter: 30, height: 40 }, position: [200, 0, 40], rotation: [90, 0, 0] });
    const { id: belt } = buildBelt(doc, { bodies: [drive, idler] });
    // the belt's top is 57 mm up
    const parcel = addPart(doc, { shape: 'box', name: 'Parcel', params: { width: 20, depth: 20, height: 20 }, position: [150, 0, 67.5] });
    doc.physics = { gravity: 9.81, floor: true, bodies: { [motor]: { hold: 'fixed' } }, speed: 1 };
    doc.run = { drives: { [motor]: { power: 'supply' } }, loads: {} };
    const { model, world, at } = simulate(doc, 0.5);
    expect(model.notes).toEqual([]);
    expect(model.belts).toHaveLength(1);
    expect(model.belts[0].id).toBe(belt);
    // the belt is held with the motor, which holds both rollers
    const host = model.bodies[model.belts[0].body];
    expect(host.bodies).toEqual(expect.arrayContaining([motor, belt]));
    // 100 rpm on a Ø32 belt line: 167 mm/s
    const v = (100 * Math.PI / 30) * 16;
    expect(Math.abs(world.beltSpeed(0))).toBeCloseTo(v, -1);
    const i = (id: string) => model.bodies.findIndex((b) => b.bodies.includes(id));
    expect(world.readout(i(idler)).rpm).toBeCloseTo(world.readout(i(drive)).rpm, 0);
    // it got going and rode along the top
    const p = at(parcel, new Vector3(150, 0, 67.5));
    expect(Math.abs(p.x - 150)).toBeGreaterThan(0.5 * v * 0.8);
    expect(Math.abs(p.x - 150)).toBeLessThan(0.5 * v * 1.05);
    expect(p.z).toBeCloseTo(67.3, 0);
    expect(Math.abs(p.y)).toBeLessThan(1);
  });

  it('a motor on a conveyor\'s roller axle is mounted on it and sets its belt speed', { timeout: 60000 }, () => {
    const doc = createDoc();
    const conveyor = insertComponent(doc, 'conveyor-belt', { length: '300', width: '60' });
    // the axles end at y = 38: the shaft (along -Y) reaches 0.5 mm into the +X one
    const motor = insertComponent(doc, 'n20-gear-motor', { speed: '100' }, { position: [150, 38 + 10 - 0.5, 43], rotation: [90, 0, 0] });
    const parcel = addPart(doc, { shape: 'box', name: 'Parcel', params: { width: 20, depth: 20, height: 20 }, position: [0, 0, 70] });
    // the speed typed in is for when nothing drives it
    doc.physics = { gravity: 9.81, floor: true, bodies: { [conveyor]: { beltSpeed: 40 } }, speed: 1 };
    doc.run = { drives: { [motor]: { power: 'supply' } }, loads: {} };
    const { model, world, at } = simulate(doc, 0.5);
    const body = model.bodies.find((b) => b.bodies.includes(conveyor))!;
    expect(body.bodies).toContain(motor);
    expect(body.fixed).toBe(true);
    const v = (100 * Math.PI / 30) * 16;
    expect(Math.abs(world.beltSpeed(0))).toBeCloseTo(v, -1);
    const p = at(parcel, new Vector3(0, 0, 70));
    expect(Math.abs(p.x)).toBeGreaterThan(0.5 * v * 0.8);
    expect(Math.abs(p.x)).toBeLessThan(0.5 * v * 1.05);
  });
});

describe('belts for the assistant', () => {
  it('adds a belt round a motor roller and an idler, then sets up Simulate with a loose parcel', async () => {
    const store = new Store();
    const engine = new GeometryEngine();
    let shown = 0;
    const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')), showPhysics: () => { shown++; } };
    const motor = store.apply('Add', (d) => insertComponent(d, 'n20-gear-motor', { speed: '100' }, { position: [0, 28, 40], rotation: [90, 0, 0] }));
    const drive = store.apply('Add', (d) => addPart(d, { shape: 'cylinder', name: 'Drive roller', params: { diameter: 30, height: 40 }, position: [0, 0, 40], rotation: [90, 0, 0] }));
    const idler = store.apply('Add', (d) => addPart(d, { shape: 'cylinder', name: 'Idler roller', params: { diameter: 30, height: 40 }, position: [200, 0, 40], rotation: [90, 0, 0] }));
    const parcel = store.apply('Add', (d) => addPart(d, { shape: 'box', name: 'Parcel', params: { width: 20, depth: 20, height: 20 }, position: [150, 0, 68] }));
    store.apply('Power', (d) => { d.run = { drives: { [motor]: { power: 'supply' } }, loads: {} }; });
    const add = await executeTool(ctx, 'add_belt', { ids: [drive, idler] });
    expect(add.isError, add.content as string).toBe(false);
    const a = JSON.parse(add.content as string);
    expect(a.rollers).toHaveLength(2);
    expect(a.rollers.every((r: { turns: boolean }) => r.turns)).toBe(true);
    // 100 rpm at a 16 mm radius
    expect(a.belt_speed_mm_s).toBeCloseTo((100 * Math.PI / 30) * 16, -1);
    const bad = await executeTool(ctx, 'add_belt', { ids: [drive, motor] });
    expect(bad.isError).toBe(true);
    const set = await executeTool(ctx, 'set_physics', { gravity: 9.81, bodies: [{ id: parcel, hold: 'loose' }, { id: motor, hold: 'fixed' }] });
    expect(set.isError, set.content as string).toBe(false);
    expect(shown).toBe(1);
    const p = JSON.parse(set.content as string);
    expect(p.belts).toHaveLength(1);
    expect(p.belts[0].id).toBe(a.id);
    expect(p.belts[0].carrying_runs).toBe(1);
    expect(store.doc.physics?.bodies[parcel]).toEqual({ hold: 'loose' });
    expect(store.doc.physics?.bodies[motor]).toEqual({ hold: 'fixed' });
    engine.dispose();
  });
});
