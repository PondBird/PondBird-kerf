/** Machines moved by their mechanics: motors with only so much pull, gears, chains, differentials, racks and screws. */
import { beforeAll, describe, expect, it } from 'vitest';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { createDoc, deleteNodes } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { addJointsTo, removeJoints } from '../src/core/jointing';
import { pruneJoints } from '../src/core/joints';
import { sayLink } from '../src/core/links';
import { buildProgram, type ModelChange } from '../src/core/program';
import type { Doc } from '../src/core/types';
import { buildPhysicsModel, trainSpeeds } from '../src/physics/model';
import { aboutAxis } from '../src/physics/mass';
import { tryOut, type TrialStep } from '../src/physics/trial';
import { loadRapier, motorTorque, PhysicsWorld, type Rapier } from '../src/physics/world';
import { goKartDoc } from '../src/templates';
import { pretend } from './pretend';

let R: Rapier;
beforeAll(async () => { await initKernel(); R = await loadRapier(); });

const make = (spec: unknown, name = 'machine') => {
  const doc = createDoc(), engine = new GeometryEngine();
  const report = buildProgram(doc, engine, name, spec as ModelChange);
  return { doc, engine, report };
};
type Any = Record<string, any>;
const run = async (design: Doc, seconds: number, steps: TrialStep[] = []) => {
  const doc = pretend(design);
  const model = buildPhysicsModel(doc, new GeometryEngine()), world = new PhysicsWorld(R, model);
  try {
    const r = await tryOut(model, world, seconds, steps);
    const joint = (name: string) => r.joints.find((j) => j.joint === name) as Any;
    return { model, joint, motor: r.motors?.[0] as Any, machine: r.machines[0] as Any, problems: r.problems };
  } finally { world.dispose(); }
};
const GO: TrialStep[] = [{ from: 0, drive: 1 }];

/** A plain kart: a motor's pinion turns a gear on a solid rear axle. */
const kart = (over: Any = {}) => ({
  vars: { r: 100, m: 3, tp: 14, tg: 42, ...over.vars },
  parts: [
    { ref: 'frame', shape: 'box', from: [-180, -450, 60], to: [180, 450, 100], material: 'steel', weighs: 60 },
    { ref: 'motor', shape: 'cylinder', diameter: 60, from: [20, '300-m*(tp+tg)/2', 'r+35'], to: [90, '300-m*(tp+tg)/2', 'r+35'], material: 'steel', weighs: 4 },
    { ref: 'axle', shape: 'cylinder', diameter: 24, from: [-260, 300, 'r+35'], to: [260, 300, 'r+35'], material: 'steel', weighs: 2 },
    { ref: 'gear', shape: 'gear', module: 'm', teeth: 'tg', thickness: 8, bore: 24, axis: 'x', at: [100, 300, 'r+35'], material: 'steel' },
    { ref: 'pinion', shape: 'gear', module: 'm', teeth: 'tp', thickness: 8, axis: 'x', at: [100, '300-m*(tp+tg)/2', 'r+35'], material: 'steel' },
    { ref: 'rear', shape: 'cylinder', diameter: '2*(r+35)', from: [220, 300, 'r+35'], to: [260, 300, 'r+35'], mirror: 'x', material: 'rubber', weighs: 2 },
    { ref: 'front', shape: 'cylinder', diameter: '2*r', from: [220, -300, 'r'], to: [260, -300, 'r'], mirror: 'x', material: 'rubber', weighs: 1.5 },
  ],
  joints: over.joints ?? [
    { part: 'axle', turns_on: 'frame', toward: '-y' }, { part: ['rear', 'gear'], fixed_to: 'axle' }, { part: 'front', turns_on: 'frame', steer: 25 },
    { part: 'pinion', turns_on: 'motor', motor: over.motor ?? { torque: 5, rpm: 3000 } }, { gears: ['pinion', 'gear'] },
  ],
});

describe('a motor', () => {
  it('pulls hardest at rest and not at all at its top speed, and is held to its power', () => {
    const d = { speed: 100, motor: { torque: 2 } } as never;
    expect(motorTorque(d, 0, 1)).toBeCloseTo(2, 3);
    expect(motorTorque(d, 50, 1)).toBeCloseTo(1, 1);
    expect(Math.abs(motorTorque(d, 100, 1))).toBeLessThan(0.01);
    const p = { speed: 100, motor: { torque: 2, power: 50 } } as never;
    expect(motorTorque(p, 10, 1)).toBeCloseTo(2, 2);
    expect(motorTorque(p, 50, 1)).toBeCloseTo(1, 2);
  });

  it('drives a kart through its gears as fast as the pull, the gearing and the weight make it', { timeout: 60000 }, async () => {
    const { doc, report } = make(kart());
    expect(report.errors).toEqual([]);
    expect(doc.links).toHaveLength(1);
    expect(sayLink(doc, doc.links![0])).toBe('Pinion (14 teeth) meshes with Gear (42 teeth), 3 turns to 1');
    const r = await run(doc, 4, GO);
    expect(r.problems).toEqual([]);
    // forward, straight: v = top·(1 − e^(−t/τ)), with top = 3000/3 rpm of a 270 mm wheel and the pull at rest 5·3/0.135 N
    const top = (3000 / 3 / 60) * Math.PI * 0.27, a = (5 * 3) / 0.135 / (r.machine.mass_kg * 1.06), v = top * (1 - Math.exp((-4 * a) / top));
    expect(r.machine.end_mm_s / 1000).toBeGreaterThan(0.9 * v);
    expect(r.machine.end_mm_s / 1000).toBeLessThan(1.08 * v);
    expect(r.machine.moved_mm[1]).toBeLessThan(-5000);
    expect(Math.abs(r.machine.moved_mm[0])).toBeLessThan(150);
    // the pinion turns three times as fast as the axle, the other way
    expect(r.motor.motor_turns_per_wheel_turn).toBe(3);
    expect(r.motor.top_speed_mm_s / 1000).toBeCloseTo(top, 1);
    expect(r.motor.rpm_now).toBeGreaterThan(1000);
  });

  it('gains pull and loses top speed when geared down', { timeout: 60000 }, async () => {
    const [short, tall] = await Promise.all([make(kart({ vars: { tg: 56 } })), make(kart({ vars: { tg: 28 } }))].map((k) => run(k.doc, 1, GO)));
    expect(short.motor.motor_turns_per_wheel_turn).toBe(4);
    expect(tall.motor.motor_turns_per_wheel_turn).toBe(2);
    expect(short.machine.end_mm_s).toBeGreaterThan(1.5 * tall.machine.end_mm_s);
    expect(tall.motor.top_speed_mm_s).toBeCloseTo(2 * short.motor.top_speed_mm_s, -1);
  });

  it('is told apart when it stalls, and when its wheels spin', { timeout: 60000 }, async () => {
    const weak = await run(make(kart({ motor: { torque: 0.04, rpm: 3000 } })).doc, 2, GO);
    expect(weak.problems.join(' ')).toMatch(/stalled/);
    const strong = await run(make(kart({ motor: { torque: 60, rpm: 3000 } })).doc, 2, GO);
    expect(strong.problems.join(' ')).toMatch(/spins on the ground/);
  });

  it('stops pulling when the throttle is let go, and drives back', { timeout: 60000 }, async () => {
    const { doc } = make(kart());
    const coast = await run(doc, 3, [{ from: 0, drive: 1 }, { from: 1, drive: 0 }]);
    const full = await run(doc, 3, GO);
    expect(coast.machine.end_mm_s).toBeLessThan(0.6 * full.machine.end_mm_s);
    expect((await run(doc, 2, [{ from: 0, drive: -1 }])).machine.moved_mm[1]).toBeGreaterThan(500);
  });

  it('from the library turns the wheels of what it is mounted on, by its gears alone', { timeout: 60000 }, async () => {
    const { doc, engine, report } = make({ parts: [
      { ref: 'chassis', shape: 'box', from: [-30, -75, 20], to: [30, 75, 24], material: 'pla' },
      { ref: 'axle', shape: 'cylinder', diameter: 4, from: [-48, 55, 25], to: [48, 55, 25], material: 'steel' },
      { ref: 'wheels', shape: 'cylinder', diameter: 50, from: [36, 55, 25], to: [48, 55, 25], mirror: 'x', material: 'rubber' },
      { ref: 'front', shape: 'cylinder', diameter: 50, from: [36, -55, 25], to: [48, -55, 25], mirror: 'x', material: 'rubber' },
      { ref: 'gear', shape: 'gear', module: 1, teeth: 48, bore: 4, thickness: 6, at: [10, 55, 25], axis: 'x', material: 'abs' },
      { ref: 'pinion', shape: 'gear', module: 1, teeth: 12, bore: 2, thickness: 6, at: [10, 25, 25], axis: 'x', material: 'abs' },
    ] });
    expect(report.errors).toEqual([]);
    const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [2, 25, 25], rotation: [0, 90, 0] });
    const got = addJointsTo(doc, engine, [{ part: motor, fixed_to: 'chassis' }, { part: 'axle', turns_on: 'chassis' }, { part: ['wheels', 'gear'], fixed_to: 'axle' }, { part: 'front', turns_on: 'chassis' }], true);
    expect(got.errors).toEqual([]);
    const r = await run(doc, 2, GO);
    expect(r.machine.moved_mm[1]).toBeLessThan(-2000);
    expect(r.motor.motor_turns_per_wheel_turn).toBe(4);
  });
});

describe('what drives what', () => {
  it('lets the outer wheel of a differential go faster round a bend', { timeout: 60000 }, async () => {
    const k = kart({ joints: [
      { part: 'rear', turns_on: 'frame', toward: '-y' }, { part: 'gear', turns_on: 'frame' }, { part: 'front', turns_on: 'frame', steer: 25 },
      { part: 'pinion', turns_on: 'motor', motor: { torque: 5, rpm: 3000 } }, { gears: ['pinion', 'gear'] }, { differential: 'gear', to: ['rear'] },
    ] });
    k.parts = k.parts.filter((p) => p.ref !== 'axle');
    const { doc, report } = make(k);
    expect(report.errors).toEqual([]);
    const r = await run(doc, 3, [{ from: 0, drive: 0.6, steer: 1 }]);
    const [a, b] = [r.joint('Rear 1').rpm, r.joint('Rear 2').rpm].map(Math.abs);
    // to the right: the left wheel is the outer one
    expect(Math.max(a, b)).toBeGreaterThan(1.2 * Math.min(a, b));
    expect(Math.abs(r.joint('Gear').rpm)).toBeCloseTo((a + b) / 2, -1);
  });

  it('runs the starter go-kart by its chain', { timeout: 60000 }, async () => {
    const doc = goKartDoc();
    expect(doc.links?.map((l) => sayLink(doc, l))[2]).toBe('Clutch (12 teeth) drives Axle sprocket (60 teeth) by chain, 5 turns to 1');
    const r = await run(doc, 6, GO);
    expect(r.motor.motor_turns_per_wheel_turn).toBe(5);
    // the engine's own pull and speed, with nothing written
    expect(r.motor.most_nm).toBe(12.4);
    expect(r.motor.rpm_no_load).toBe(3850);
    expect(r.machine.mass_kg).toBeGreaterThan(55);
    expect(r.machine.mass_kg).toBeLessThan(80);
    expect(r.machine.end_mm_s).toBeGreaterThan(9000);
    expect(r.machine.end_mm_s).toBeLessThan(13000);
  });

  it('steers the starter go-kart by its wheel, tie rod and knuckles', { timeout: 60000 }, async () => {
    const r = await run(goKartDoc(), 4, [{ from: 0, drive: 0.6 }, { from: 1, drive: 0.4, steer: 1 }]);
    const deg = r.joint;
    expect(deg('Steering knuckle').from_deg).toBeLessThan(-20);
    expect(deg('Steering knuckle 3').from_deg).toBeLessThan(-20);
    expect(deg('Tie rod').to_mm).toBeGreaterThan(25);
    expect(r.machine.turned).toMatch(/to its right/);
  });

  it('is told by a drawn belt or chain alone', { timeout: 60000 }, () => {
    const { doc, report } = make({
      parts: [
        { ref: 'plate', shape: 'box', from: [-100, 5, 0], to: [100, 15, 100], material: 'steel' },
        { ref: 'small', shape: 'cylinder', diameter: 20, axis: 'y', span: [-10, 5], at: [-60, 0, 50] },
        { ref: 'big', shape: 'cylinder', diameter: 60, axis: 'y', span: [-10, 5], at: [50, 0, 50] },
        { ref: 'strap', shape: 'belt', around: ['small', 'big'], width: 8, thickness: 2 },
      ],
      joints: [{ part: 'plate', fixed_to: 'ground' }, { part: 'small', turns_on: 'plate', rpm: 60 }, { part: 'big', turns_on: 'plate' }],
    });
    expect(report.errors).toEqual([]);
    expect(report.links).toHaveLength(1);
    expect(report.links[0].kind).toBe('belt');
    const m = buildPhysicsModel(doc, new GeometryEngine());
    const small = m.joints.find((j) => j.name === 'Small')!, big = m.joints.find((j) => j.name === 'Big')!;
    // the same way round, about three times slower
    expect(trainSpeeds(m.links, small.a, small.axis).get(big.a)!.speed).toBeCloseTo(1 / 3, 1);
  });

  it('pushes a rack to the end of its travel and holds it there', { timeout: 60000 }, async () => {
    const { doc, report } = make({ parts: [
      { ref: 'base', shape: 'box', from: [-100, -30, 0], to: [100, 30, 10], material: 'steel' },
      { ref: 'post', shape: 'box', from: [-10, 12, 10], to: [10, 30, 70], material: 'steel' },
      { ref: 'pinion', shape: 'gear', module: 2, teeth: 20, thickness: 10, at: [0, 0, 40], axis: 'y', material: 'steel' },
      { ref: 'rack', shape: 'box', from: [-60, -5, 10.5], to: [60, 5, 20], material: 'steel' },
    ], joints: [{ part: 'base', fixed_to: 'ground' }, { part: 'pinion', turns_on: 'post', motor: { torque: 1, rpm: 30 } }, { part: 'rack', slides_on: 'base', axis: 'x', range: [-50, 50] }, { rack: ['pinion', 'rack'] }] });
    expect(report.errors).toEqual([]);
    const early = await run(doc, 0.5), late = await run(doc, 3);
    // 30 rpm on a 40 mm pinion: 63 mm/s
    const gone = (j: Any) => j.to_mm - j.from_mm;
    expect(gone(early.joint('Rack'))).toBeGreaterThan(20);
    expect(gone(early.joint('Rack'))).toBeLessThan(35);
    expect(gone(late.joint('Rack'))).toBeCloseTo(50, 0);
    expect(late.problems).toEqual([]);
  });

  it('lifts a weight with a screw, slower for the load on it', { timeout: 60000 }, async () => {
    const { doc, report } = make({ parts: [
      { ref: 'base', shape: 'box', from: [-40, -40, 0], to: [40, 40, 10], material: 'steel' },
      { ref: 'screw', shape: 'cylinder', diameter: 10, from: [0, 0, 10], to: [0, 0, 200], material: 'steel' },
      { ref: 'nut', shape: 'box', from: [-30, -30, 40], to: [30, 30, 60], material: 'steel', weighs: 20 },
    ], joints: [{ part: 'base', fixed_to: 'ground' }, { part: 'screw', turns_on: 'base', motor: { torque: 0.3, rpm: 600 } }, { part: 'nut', slides_on: 'base', axis: 'z', range: [-20, 120] }, { screw: ['screw', 'nut'], lead: 4 }] });
    expect(report.errors).toEqual([]);
    const r = await run(doc, 2);
    // 20 kg on a 4 mm lead asks 0.125 N·m of the 0.3: 600·(1 − 0.42) rpm
    expect(Math.abs(r.motor.rpm_now)).toBeGreaterThan(330);
    expect(Math.abs(r.motor.rpm_now)).toBeLessThan(370);
    expect(r.joint('Nut').to_mm).toBeGreaterThan(40);
  });

  it('goes when its parts or joints go, and says what it cannot link', () => {
    const { doc } = make(kart());
    removeJoints(doc, [doc.links![0].id]);
    expect(doc.links ?? []).toHaveLength(0);
    const two = make(kart()).doc, pinion = Object.values(two.nodes).find((n) => n.name === 'Pinion')!.id;
    deleteNodes(two, [pinion]);
    pruneJoints(two);
    expect(two.links ?? []).toHaveLength(0);
    const bad = kart();
    bad.joints[4] = { gears: ['pinion', 'frame'] };
    expect(make(bad).report.errors.join(' ')).toMatch(/frame/i);
  });
  it('keeps the spin weight of round parts on their own axle', async () => {
    for (const [size, wide] of [[260, 130], [280, 180], [42, 10], [36, 10], [180, 6]] as const) {
      const doc = createDoc(), engine = new GeometryEngine();
      buildProgram(doc, engine, 'm', {
        parts: [
          { ref: 'frame', shape: 'box', size: [100, 400, 40], at: [0, 0, 300], material: 'steel' },
          { ref: 'wheel', shape: 'cylinder', diameter: size, axis: 'x', span: [80, 80 + wide], at: [0, 0, 300], material: 'steel' },
        ],
        joints: [{ part: 'wheel', turns_on: 'frame' }],
      } as never);
      const model = buildPhysicsModel(doc, engine), w = new PhysicsWorld(R, model);
      w.step();
      model.bodies.forEach((b, i) => {
        if (b.fixed) return;
        const m = w.segs[i][0].rb.effectiveWorldInvInertia();
        ([[m.m11, [1, 0, 0]], [m.m22, [0, 1, 0]], [m.m33, [0, 0, 1]]] as const).forEach(([inv, d]) => expect(inv * aboutAxis(b.mass.inertia, [...d]), `${b.name} ${size}`).toBeCloseTo(1, 2));
      });
      w.dispose();
    }
  });
});
