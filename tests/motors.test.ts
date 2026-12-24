import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc } from '../src/core/doc';
import { CHAINS, linkOver, linksAt } from '../src/core/chain';
import { COMPONENTS, componentInfo, componentOptions, insertComponent } from '../src/core/components';
import { addJointsTo } from '../src/core/jointing';
import { saySpeed } from '../src/core/jointmotion';
import { analyzeMechanism, solveMechanism, type Mechanism, type RunState } from '../src/core/mechanism';
import { Motion } from '../src/core/motion';
import type { Doc, JointSpec, Vec2, Vec3 } from '../src/core/types';
import { buildPhysicsModel } from '../src/physics/model';
import { loadRapier, PhysicsWorld } from '../src/physics/world';
import { TEMPLATES } from '../src/templates';

let engine: GeometryEngine;
let R: Awaited<ReturnType<typeof loadRapier>>;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); R = await loadRapier(); });

const run = (doc: Doc): { m: Mechanism; s: RunState } => { const m = analyzeMechanism(doc, engine); return { m, s: solveMechanism(m, doc.run) }; };
const rpmOf = (r: { m: Mechanism; s: RunState }, id: string) => r.s.groups[r.m.groups.find((g) => g.bodies.includes(id))?.index ?? -1]?.rpm;
const box = (doc: Doc, name: string, size: Vec3, position: Vec3, rotation: Vec3 = [0, 0, 0]) => addPart(doc, { shape: 'box', name, params: { width: size[0], depth: size[1], height: size[2] }, position, rotation });
const joints = (doc: Doc, specs: JointSpec[]) => { const r = addJointsTo(doc, engine, specs, true); expect(r.errors).toEqual([]); };
/** Where a point of the design has gone, carried by the joint piece a body belongs to. */
const moved = (mo: Motion, m: Mechanism, id: string, p: Vec3) => new Vector3(...p).applyMatrix4(mo.pieceTransform(m.joints.of.get(id)!));

// everything in the library that turns a shaft
const motors = COMPONENTS.flatMap((c) => {
  const o = componentOptions(c), b = typeof c.behaviour === 'function' ? c.behaviour(o) : null;
  return c.power?.(o) || (b && b.kind !== 'battery') ? [{ c, o, axis: b && b.kind !== 'battery' ? b.axis : { at: [0, 0, 0] as Vec3, dir: (c.along === 'x' ? [1, 0, 0] : [0, 0, 1]) as Vec3 }, holds: b?.kind === 'servo' }] : [];
});

describe('every component that gives a turning force', () => {
  it('there are some', () => expect(motors.map((m) => m.c.id)).toEqual(expect.arrayContaining(['petrol-engine', 'electric-kart-motor', 'nema-17', 'cooling-fan', 'sg90-servo'])));
  for (const { c, o, axis, holds } of motors) for (const jointed of [false, true]) {
    it(`${c.id} turns what is on its shaft${jointed ? ' by a joint' : ''}, as fast in Simulate as in Run`, () => {
      const doc = createDoc('t'), id = insertComponent(doc, c.id, o), frame = componentInfo(doc, id)!.frame;
      const s = engine.worldSolid(doc, id)!, b = s.boundingBox();
      s.delete();
      const dir = new Vector3(...axis.dir).transformDirection(frame), at = new Vector3(...axis.at).applyMatrix4(frame);
      const k = [0, 1, 2].find((i) => Math.abs(dir.getComponent(i)) > 0.5)!, up = dir.getComponent(k) > 0;
      const p = at.addScaledVector(dir, Math.abs((up ? b.max : b.min)[k] - at.getComponent(k)) - 2);
      const bar = box(doc, 'Bar', [40, 10, 6], [p.x, p.y, p.z], k === 0 ? [0, 90, 0] : k === 1 ? [90, 0, 0] : [0, 0, 0]);
      if (jointed) joints(doc, [{ part: bar, turns_on: id, axis: [dir.x, dir.y, dir.z], at: [p.x, p.y, p.z] }]);
      doc.run = { drives: { [id]: { power: 'supply' } }, loads: {} };
      // Run knows nothing of the air
      doc.physics = { gravity: 0, floor: false, air: false, bodies: { [id]: { hold: 'fixed' } } };
      const rpm = rpmOf(run(doc), bar)!;
      expect(Math.abs(rpm)).toBeGreaterThan(10);
      const world = new PhysicsWorld(R, buildPhysicsModel(doc, engine)), i = world.model.bodies.findIndex((x) => x.bodies.includes(bar));
      for (let t = 0; t < 40; t++) world.advance(0.05, 1e6);
      const now = world.readout(i).rpm;
      world.dispose();
      // a servo goes to its angle and holds it
      if (holds) expect(now).toBeLessThan(1); else expect(now / Math.abs(rpm)).toBeCloseTo(1, 1);
    }, 60000);
  }

  it('an engine switched off turns nothing', () => {
    const doc = createDoc('t'), id = insertComponent(doc, 'petrol-engine');
    doc.run = { drives: { [id]: { power: 'off' } }, loads: {} };
    const { s } = run(doc);
    expect(s.drivers.get(id)).toMatchObject({ status: 'off', rpm: 0 });
  });
});

describe('the go-kart in Run', () => {
  it('turns its clutch, chain, axle and wheels', () => {
    const doc = TEMPLATES.find((t) => t.id === 'go-kart')!.build(), { m, s } = run(doc);
    const by = (name: string) => m.joints.pieces.find((p) => p.name === name)!;
    const engineAt = [...s.drivers.values()][0];
    expect(engineAt.status).toBe('running');
    expect(engineAt.rpm).toBeCloseTo(3850, -1);
    const axle = by('Rear axle');
    expect(s.joints[axle.index]).toMatchObject({ by: 'motor', slides: false });
    expect(Math.abs(s.joints[axle.index].speed)).toBeCloseTo(770, 0);
    // both back wheels, their tyres and the sprocket go with the axle
    const on = axle.bodies.map((b) => doc.nodes[b].name);
    expect(on.filter((n) => /wheel/i.test(n)).length).toBe(2);
    expect(on.some((n) => /sprocket/i.test(n))).toBe(true);
    // a tenth of a turn of the axle, and the chain's links go with the teeth
    const mo = new Motion(m);
    mo.setState(s);
    const wheel = axle.bodies.find((b) => /wheel/i.test(doc.nodes[b].name))!, rim = axle.at.clone().add(new Vector3(0, 0, 100));
    const at = rim.clone();
    mo.tick(60 / 770 / 10);
    const gone = moved(mo, m, wheel, [at.x, at.y, at.z]).distanceTo(rim);
    expect(gone).toBeCloseTo(2 * 100 * Math.sin(Math.PI / 10), 0);
    const chain = m.belts.find((b) => b.pitch)!, teeth = (2 * Math.PI * chain.pulleys[1].radius) / chain.pitch!;
    expect(Math.abs(mo.beltTravel(chain)) / chain.pitch!).toBeCloseTo(teeth / 10, 1);
    // back to where it was drawn
    mo.restart();
    expect(moved(mo, m, wheel, [at.x, at.y, at.z]).distanceTo(rim)).toBeLessThan(1e-6);
  }, 60000);
});

describe('joints in Run', () => {
  it('a wheel turns at the speed of its joint', () => {
    const doc = createDoc('t');
    const base = box(doc, 'Base', [100, 100, 10], [0, 0, 0]), arm = box(doc, 'Arm', [80, 10, 10], [0, 0, 20]);
    joints(doc, [{ part: arm, turns_on: base, axis: 'z', at: [0, 0, 20], rpm: 30 }]);
    const { m, s } = run(doc);
    expect(saySpeed(s.joints[0])).toBe('30 rpm');
    const mo = new Motion(m);
    mo.setState(s);
    mo.tick(0.5);
    // a quarter turn
    const p = moved(mo, m, arm, [40, 0, 20]);
    expect(p.x).toBeCloseTo(0, 3);
    expect(Math.abs(p.y)).toBeCloseTo(40, 3);
  });

  it('a crank carries its rod, and the rod pushes the piston', () => {
    const doc = createDoc('t');
    const bed = box(doc, 'Bed', [300, 60, 10], [80, 0, -30]);
    const crank = box(doc, 'Crank', [40, 10, 6], [10, 0, 0]), rod = box(doc, 'Rod', [120, 8, 6], [80, 0, 8]), piston = box(doc, 'Piston', [30, 30, 20], [145, 0, 20]);
    joints(doc, [
      { part: crank, turns_on: bed, axis: 'z', at: [0, 0, 0], rpm: 60 },
      { part: rod, turns_on: crank, axis: 'z', at: [25, 0, 4] },
      { part: piston, slides_on: bed, axis: 'x' },
      { part: rod, turns_on: piston, axis: 'z', at: [135, 0, 8] },
    ]);
    const { m, s } = run(doc);
    expect(m.joints.loops).toHaveLength(1);
    const mo = new Motion(m);
    mo.setState(s);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 100; i++) {
      mo.tick(0.01);
      const pin = moved(mo, m, rod, [135, 0, 8]), end = moved(mo, m, piston, [135, 0, 8]);
      expect(pin.distanceTo(end)).toBeLessThan(0.2);
      expect(Math.abs(end.y)).toBeLessThan(1e-6);
      lo = Math.min(lo, end.x); hi = Math.max(hi, end.x);
    }
    // it goes twice the crank's 25 mm
    expect(hi - lo).toBeCloseTo(50, 0);
  });
});

describe('a chain going round', () => {
  const p = CHAINS['#35'].pitch, n = 40, r = p / (2 * Math.sin(Math.PI / n));
  const rollers = Array.from({ length: n }, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)] as Vec2);
  it('every link goes on along it, and keeps its place in the chain', () => {
    for (const gone of [0, 0.5, 1, 7.25, -3]) linksAt(rollers, gone).forEach(([c, s, x, y], k) => {
      const [ax, ay] = rollers[k], a = (2 * Math.PI * (k + gone)) / n;
      expect(Math.hypot(c * ax - s * ay + x - r * Math.cos(a), s * ax + c * ay + y - r * Math.sin(a))).toBeLessThan(0.02);
    });
  });
  it('rollers belong to inner links, pins to outer ones', () => {
    const near = linkOver('#35', rollers), c = CHAINS['#35'];
    for (const k of [0, 1, 2, 7]) {
      const [x, y] = rollers[k];
      expect(near(x, y, 0) % 2).toBe(0);
      expect(near(x, y, c.inner / 2 + 2 * c.gauge) % 2).toBe(1);
    }
  });
});
