/** Machines that move: joints made with a model or by hand, run in the physics. */
import { beforeAll, describe, expect, it } from 'vitest';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { addPart, createDoc, deleteNodes } from '../src/core/doc';
import { addJointsTo } from '../src/core/jointing';
import { buildProgram } from '../src/core/program';
import type { Doc } from '../src/core/types';
import { executeTool } from '../src/ai/tools';
import { buildPhysicsModel } from '../src/physics/model';
import { tryOut, type TrialStep } from '../src/physics/trial';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import { modelCarDoc } from '../src/templates';
import { pretend } from './pretend';

let R: Rapier;
beforeAll(async () => { await initKernel(); R = await loadRapier(); });

const lab = (doc: Doc = pretend(createDoc())) => {
  const store = new Store(doc), engine = new GeometryEngine();
  const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: async () => { throw new Error('no'); } } as never;
  return { store, engine, call: async (tool: string, input: unknown) => { const o = await executeTool(ctx, tool, input); return { ...o, said: JSON.parse(String(o.content)) }; } };
};
const run = async (doc: Doc, seconds: number, steps: TrialStep[] = []) => {
  const model = buildPhysicsModel(doc, new GeometryEngine()), world = new PhysicsWorld(R, model);
  try { return { model, ...(await tryOut(model, world, seconds, steps)) }; } finally { world.dispose(); }
};
const show = (doc: Doc, seconds: number, steps: TrialStep[] = []) => run(pretend(doc), seconds, steps);
const went = (r: { machines: Record<string, unknown>[] }) => r.machines[0].moved_mm as number[];

const CAR = {
  model: 'cart', vars: { R: 20 },
  parts: [
    { ref: 'chassis', shape: 'box', size: [70, 160, 24], at: [0, 0, 30], material: 'pla' },
    { ref: 'lamp', shape: 'sphere', diameter: 12, at: [20, -80, 32], mirror: 'x', color: '#ffee88' },
    { ref: 'wheel', shape: 'cylinder', diameter: '2*R', axis: 'x', span: [37, 49], at: [0, '(2*j-1)*52', 'R'], mirror: 'x', repeat: { j: 2 }, material: 'rubber' },
  ],
  joints: [{ part: 'wheel', turns_on: 'chassis', rpm: 120, toward: '-y' }],
};

describe('machines built with joints', () => {
  it('drives a car straight ahead, steers it, and keeps its trim on', { timeout: 60000 }, async () => {
    const doc = modelCarDoc();
    const ahead = await run(doc, 3);
    expect(ahead.problems).toEqual([]);
    // 300 rpm motors on 68 mm wheels: about a metre a second
    expect(went(ahead)[1]).toBeLessThan(-2000);
    expect(Math.abs(went(ahead)[0])).toBeLessThan(40);
    // one body with everything fixed to it, four wheels, and the servo's shaft
    expect(ahead.model.bodies).toHaveLength(6);
    expect(ahead.model.driven).not.toBeNull();
    const right = await run(doc, 3, [{ from: 0, drive: 1, steer: 1 }]);
    expect(went(right)[0]).toBeLessThan(-300);
    expect(String(right.machines[0].turned)).toContain('right');
    const back = await run(doc, 3, [{ from: 0, drive: -1 }]);
    expect(went(back)[1]).toBeGreaterThan(2000);
    const stop = await run(doc, 1, [{ from: 0, drive: 0 }]);
    expect(Math.hypot(went(stop)[0], went(stop)[1])).toBeLessThan(5);
  });

  it('gives every copy of a repeated and mirrored wheel its own joint', { timeout: 60000 }, async () => {
    const { store, call } = lab();
    const built = await call('build_model', CAR);
    expect(built.isError).toBeFalsy();
    const turning = store.doc.joints!.filter((j) => j.kind === 'turn');
    expect(turning).toHaveLength(4);
    expect(new Set(turning.flatMap((j) => j.parts)).size).toBe(4);
    const tested = await call('test_motion', { seconds: 3 });
    expect(tested.said.problems).toEqual([]);
    // 120 rpm on 40 mm wheels: 251 mm/s
    expect(tested.said.machines[0].moved_mm[1]).toBeLessThan(-600);
  });

  it('runs a crank, rod and piston', { timeout: 60000 }, async () => {
    const { call } = lab();
    await call('build_model', {
      model: 'engine', vars: { r: 20, L: 70 },
      parts: [
        { ref: 'stand', shape: 'box', size: [60, 10, 125], at: [0, 28, 62.5] },
        { ref: 'crank', parts: [{ shape: 'cylinder', diameter: 60, axis: 'y', span: [8, 14], at: [0, 0, 50] }, { shape: 'cylinder', diameter: 8, axis: 'y', span: [-6, 10], at: ['r', 0, 50] }, { shape: 'cylinder', diameter: 10, axis: 'y', span: [12, 24], at: [0, 0, 50] }] },
        { ref: 'rod', shape: 'cylinder', diameter: 8, from: ['r', -2, 50], to: [0, -2, '50+sqrt(L^2-r^2)'] },
        { ref: 'piston', shape: 'cylinder', diameter: 40, span: ['50+sqrt(L^2-r^2)-8', '50+sqrt(L^2-r^2)+20'], material: 'aluminum_6061' },
      ],
      joints: [
        { part: 'crank', turns_on: 'stand', axis: 'y', at: [0, 0, 50], rpm: 120 },
        { part: 'rod', turns_on: 'crank', axis: 'y', at: ['r', 0, 50] },
        { part: 'piston', turns_on: 'rod', axis: 'y', at: [0, 0, '50+sqrt(L^2-r^2)'] },
        { ref: 'bore', part: 'piston', slides_on: 'stand', axis: 'z' },
        { part: 'stand', fixed_to: 'ground' },
      ],
    });
    const { said } = await call('test_motion', { seconds: 2 });
    expect(said.problems).toEqual([]);
    const by = (k: string) => said.joints.find((j: { id: string }) => j.id.endsWith(k));
    expect(by('crank').rpm).toBeCloseTo(120, -1);
    // the stroke is twice the crank's throw
    expect(by('bore').to_mm - by('bore').from_mm).toBeGreaterThan(38);
    expect(by('bore').to_mm - by('bore').from_mm).toBeLessThan(42);
  });

  it('holds limits, goes to a place, swings, and moves by keys', { timeout: 60000 }, async () => {
    const { store, call } = lab();
    await call('build_model', {
      model: 'crane',
      parts: [
        { ref: 'base', shape: 'box', size: [200, 200, 40], at: [0, 0, 20], material: 'steel_1018' },
        { ref: 'mast', shape: 'cylinder', diameter: 40, span: [40, 300] },
        { ref: 'arm', shape: 'box', size: [300, 30, 30], at: [140, 0, 315] },
        { ref: 'hook', shape: 'box', size: [20, 20, 40], at: [280, 0, 270] },
      ],
      joints: [
        { part: 'mast', turns_on: 'base', range: [-60, 60], swing: true, rpm: 10 },
        { part: 'arm', turns_on: 'mast', axis: 'y', at: [0, 0, 315], range: [-45, 10], to: -30, rpm: 10 },
        { part: 'hook', slides_on: 'arm', axis: 'z', range: [-80, 0], keys: ['q', 'a'], mm_s: 60 },
      ],
    });
    const held = await show(store.doc, 4, [{ from: 0.5, keys: ['A'] }]);
    const j = (k: string) => held.joints.find((x) => String(x.id).endsWith(k)) as Record<string, number>;
    expect(j('mast').to_deg).toBeGreaterThan(50);
    expect(j('mast').to_deg).toBeLessThan(63);
    expect(j('arm').from_deg).toBeGreaterThan(-34);
    expect(j('arm').from_deg).toBeLessThan(-27);
    expect(j('hook').from_mm).toBeGreaterThan(-83);
    expect(j('hook').from_mm).toBeLessThan(-75);
    // with no key held it stays put
    const still = await show(store.doc, 1);
    expect(Math.abs(Number(still.joints.find((x) => String(x.id).endsWith('hook'))!.from_mm))).toBeLessThan(3);
  });

  it('keeps one joint in step with another', { timeout: 60000 }, async () => {
    const { store, call } = lab();
    await call('build_model', {
      model: 'clock',
      parts: [
        { ref: 'face', shape: 'cylinder', diameter: 200, axis: 'y', span: [0, 10], at: [0, 0, 110] },
        { ref: 'foot', shape: 'box', size: [120, 60, 12], at: [0, 5, 6] },
        { ref: 'minute', shape: 'box', size: [6, 2, 80], at: [0, -4, 145] },
        { ref: 'hour', shape: 'box', size: [8, 2, 55], at: [0, -7, 132] },
      ],
      joints: [{ part: 'minute', turns_on: 'face', axis: '-y', at: [0, 0, 110], rpm: 60 }, { part: 'hour', turns_on: 'face', axis: '-y', at: [0, 0, 110], follows: 'minute', ratio: 1 / 12 }],
    });
    const r = await show(store.doc, 3);
    const most = (k: string) => { const x = r.joints.find((j) => String(j.id).endsWith(k)) as Record<string, number>; return x; };
    const model = buildPhysicsModel(pretend(store.doc), new GeometryEngine()), world = new PhysicsWorld(R, model);
    for (let i = 0; i < 3 / world.dt; i++) world.step();
    const at = (k: string) => world.jointReadout(store.doc.joints!.find((j) => j.id.endsWith(k))!.id)!.place;
    expect(at('hour') / at('minute')).toBeCloseTo(1 / 12, 2);
    expect(at('minute')).toBeGreaterThan(900);
    expect(most('minute')).toBeTruthy();
    world.dispose();
  });

  it('counts what a hollow body really weighs, and builds a model again without losing its joints or changed speeds', async () => {
    const { store, call } = lab();
    await call('build_model', { ...CAR, parts: CAR.parts.map((p) => (p.ref === 'chassis' ? { ...p, weighs: 0.5 } : p)) });
    const chassis = store.doc.models!.cart.made.chassis.ids[0];
    expect(store.doc.physics!.bodies[chassis].mass).toBeCloseTo(0.5);
    const model = buildPhysicsModel(store.doc, new GeometryEngine());
    expect(model.bodies.find((b) => b.bodies.includes(chassis))!.mass.mass).toBeGreaterThan(0.49);
    await call('build_model', { model: 'cart', vars: { R: 22 } });
    const turning = store.doc.joints!.filter((j) => j.kind === 'turn');
    expect(turning).toHaveLength(4);
    expect(turning.every((j) => store.doc.nodes[j.parts[0]] && store.doc.nodes[j.on!])).toBe(true);
    expect(turning[0].drive!.speed).toBeCloseTo(120);
  });
});

describe('joints added to parts already there', () => {
  const door = () => {
    const doc = createDoc();
    const frame = addPart(doc, { shape: 'box', name: 'Frame', params: { width: 20, depth: 60, height: 200 }, position: [-60, 0, 100], material: 'pla' });
    const leaf = addPart(doc, { shape: 'box', name: 'Door', params: { width: 100, depth: 8, height: 180 }, position: [0, 0, 100], material: 'pla' });
    const knob = addPart(doc, { shape: 'sphere', name: 'Knob', params: { diameter: 14 }, position: [40, -8, 100], material: 'pla' });
    return { doc, frame, leaf, knob };
  };

  it('hinges a door by name, with its knob, and takes the joint away again', { timeout: 60000 }, async () => {
    const { doc, leaf, knob } = door();
    const { store, call } = lab(pretend(doc));
    const added = await call('add_joints', { joints: [{ part: 'Door', turns_on: 'Frame', axis: 'z', at: [-50, 0, 0], range: [0, 90], to: 80, rpm: 10 }, { part: 'Knob', fixed_to: 'Door' }, { part: 'Frame', fixed_to: 'ground' }] });
    expect(added.isError).toBeFalsy();
    const model = buildPhysicsModel(store.doc, new GeometryEngine());
    expect(model.bodies.find((b) => b.bodies.includes(leaf))!.bodies).toContain(knob);
    const { said } = await call('test_motion', { seconds: 3 });
    expect(said.joints[0].to_deg).toBeGreaterThan(75);
    await call('add_joints', { remove: ['all'] });
    expect(store.doc.joints).toBeUndefined();
    expect((await call('test_motion', { seconds: 1 })).said.problems[0]).toContain('no joints and no motors');
  });

  it('says what is wrong with a joint it cannot make', async () => {
    const { doc } = door();
    const { call } = lab(doc);
    const o = await call('add_joints', { joints: [{ part: 'Dor', turns_on: 'Frame' }] }).catch((e: Error) => ({ said: e.message, isError: true }));
    expect(o.isError).toBe(true);
    expect(JSON.stringify(o.said)).toContain('Dor');
  });

  it('lets go of joints and settings of parts that are deleted', () => {
    const { doc, frame, leaf } = door();
    const store = new Store(doc), engine = new GeometryEngine();
    store.apply('join', (d) => { addJointsTo(d, engine, [{ part: leaf, turns_on: frame, axis: 'z', at: [-50, 0, 0], rpm: 5 }], true); });
    expect(store.doc.joints!.some((j) => j.kind === 'turn')).toBe(true);
    store.apply('delete', (d) => { deleteNodes(d, [leaf]); });
    expect((store.doc.joints ?? []).some((j) => j.kind === 'turn')).toBe(false);
  });
});

describe('collision shapes', () => {
  it('sets up a hollow body whose convex pieces include a flat sliver', { timeout: 60000 }, () => {
    // car bodies like these used to stop Simulate with "array contains a value of the wrong type"
    let seed = 11, slivers = 0;
    const u = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + ((b - a) * seed) / 2147483647; };
    for (let n = 0; n < 10 && slivers < 2; n++) {
      const wb = u(2400, 2900), W = u(1650, 1900);
      const parts = [{
        ref: 'body', shape: 'sculpt', blend: u(20, 160),
        items: [{ kind: 'box', at: [0, 0, 560], size: [W, 4500, 520], round: u(60, 200) }, { kind: 'box', at: [0, 250, 980], size: [W - 300, 2300, 620], round: 240 }],
        cut: [-1, 1].flatMap((s) => [{ shape: 'cylinder', diameter: u(700, 800), from: [-1000, (s * wb) / 2, 330], to: [1000, (s * wb) / 2, 330] }, { shape: 'box', size: [u(200, 900), u(100, 600), u(60, 300)], at: [0, s * u(300, 1500), u(300, 500)] }, { shape: 'cylinder', diameter: u(30, 90), from: [-1000, (s * wb) / 2 + u(-3, 3), 330], to: [1000, (s * wb) / 2, 330] }]),
        add: [{ shape: 'box', size: [500, u(4, 40), 110], at: [0, -2250, 420] }, { shape: 'box', size: [u(800, 1500), u(3, 30), 60], at: [0, -2240, 560] }, { shape: 'box', size: [u(2, 20), 1800, 90], at: [W / 2, 0, 330], mirror: 'x' }],
      }];
      const doc = createDoc(), engine = new GeometryEngine();
      buildProgram(doc, engine, 'm', { parts } as never);
      const model = buildPhysicsModel(doc, engine);
      for (const p of model.bodies.flatMap((b) => b.pieces)) {
        if (p.convex) continue;
        const whole = new R.World({ x: 0, y: 0, z: 0 });
        try { whole.createCollider(R.ColliderDesc.convexDecomposition(p.mesh.positions, p.mesh.indices)!); } catch { slivers++; }
        whole.free();
      }
      const world = new PhysicsWorld(R, model);
      world.step();
      world.dispose();
    }
    // some of them do have a sliver the engine refuses, or this proves nothing
    expect(slivers).toBeGreaterThan(0);
  });
});
