import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { createDoc } from '../src/core/doc';
import { whatWorks } from '../src/core/powered';
import { buildProgram } from '../src/core/program';
import { buildPhysicsModel } from '../src/physics/model';
import { tryOut } from '../src/physics/trial';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import { TEMPLATES } from '../src/templates';
import type { Doc } from '../src/core/types';
import { pretend } from './pretend';

let R: Rapier;
let engine: GeometryEngine;
beforeAll(async () => {
  await initKernel();
  R = await loadRapier();
  engine = new GeometryEngine();
});

/** A throwable two-wheeled drone: a body between two wheels, with more or less of what drives it inside. */
function drone(inside: 'none' | 'motors' | 'all'): Doc {
  const doc = createDoc();
  const { errors } = buildProgram(doc, engine, 'Drone', {
    parts: [
      { ref: 'tube', name: 'Body', shape: 'cylinder', diameter: 60, axis: 'x', span: [-70, 70], at: [0, 0, 60], material: 'abs', cut: [{ shape: 'cylinder', diameter: 52, axis: 'x', span: [-66, 66], at: [0, 0, 60] }, { shape: 'cylinder', diameter: 5, axis: 'x', span: [64, 72], at: [0, 0, 60], mirror: 'x' }] },
      { ref: 'wheel', name: 'Wheel', shape: 'cylinder', diameter: 120, axis: 'x', span: [73, 103], at: [0, 0, 60], mirror: 'x', material: 'rubber', weighs: 0.12, cut: [{ shape: 'cylinder', diameter: 3, axis: 'x', span: [72, 85], at: [0, 0, 60] }] },
      { ref: 'tail', name: 'Tail', shape: 'box', from: [-6, 26, 40], to: [6, 110, 44], material: 'abs' },
      ...(inside === 'none' ? [] : [{ ref: 'motor', name: 'Gear motor', component: 'n20-gear-motor', options: { speed: '150' }, at: [66, 0, 60], axis: 'x', mirror: 'x' }]),
      ...(inside === 'all' ? [{ ref: 'cell', name: '18650 cell', component: 'battery', options: { type: '18650' }, at: [-32, '18.5*(j-0.5)', 44], axis: 'x', repeat: { j: 2 } }, { ref: 'board', name: 'Receiver and motor driver', shape: 'box', size: [40, 28, 10], at: [0, 0, 72] }] : []),
    ],
    joints: [{ part: 'wheel', turns_on: 'tube', rpm: 150, toward: '-y' }],
  } as never);
  expect(errors).toEqual([]);
  return doc;
}

async function go(doc: Doc, controls: { drive: number; steer?: number }, seconds = 2) {
  const model = buildPhysicsModel(doc, engine), world = new PhysicsWorld(R, model);
  const report = await tryOut(model, world, seconds, [{ from: 0, ...controls }]);
  const [x, y] = report.machines[0].moved_mm as number[];
  return { world, report, x, y };
}

describe('a machine needs real parts to move', () => {
  it('stays still with nothing inside, and says what it needs', async () => {
    const { world, report, x, y } = await go(drone('none'), { drive: 1 });
    expect(world.lacks.map((l) => l.kind)).toEqual(['motor']);
    expect(world.lacks[0].text).toMatch(/Wheel 1 and Wheel 2 have nothing to turn them/);
    expect(report.problems[0]).toBe(world.lacks[0].text);
    expect(Math.hypot(x, y)).toBeLessThan(5);
  });

  it('stays still with motors and no battery', async () => {
    const { world, x, y } = await go(drone('motors'), { drive: 1 });
    expect(world.lacks.map((l) => l.kind)).toEqual(['battery']);
    expect(world.lacks[0].text).toMatch(/no battery/);
    // it only settles on to its tail
    expect(Math.hypot(x, y)).toBeLessThan(40);
  });

  it('drives with motors and a battery, and turns by its two sides', async () => {
    const ahead = await go(drone('all'), { drive: 1 });
    expect(ahead.world.lacks).toEqual([]);
    expect(ahead.report.problems).toEqual([]);
    // forward is −Y
    expect(ahead.y).toBeLessThan(-1500);
    expect(Math.abs(ahead.x)).toBeLessThan(150);
    expect(ahead.world.turnsBySides).toBe(true);
    expect((await go(drone('all'), { drive: 0, steer: 1 })).report.machines[0].turned).toMatch(/to its right/);
    expect((await go(drone('all'), { drive: 0, steer: -1 })).report.machines[0].turned).toMatch(/to its left/);
  });

  it('shows the movement without the parts when that is asked for', async () => {
    const { world, y } = await go(pretend(drone('none')), { drive: 1 });
    expect(world.lacks).toEqual([]);
    expect(y).toBeLessThan(-1000);
  });

  it('is the same in Run', () => {
    const speeds = (doc: Doc) => { const w = whatWorks(doc, engine); return { lacks: w.lacks.map((l) => l.kind), turning: w.state.joints.filter((j) => Math.abs(j.speed) > 0.1).length }; };
    expect(speeds(drone('none'))).toMatchObject({ lacks: ['motor'], turning: 0 });
    expect(speeds(drone('motors'))).toMatchObject({ lacks: ['battery'], turning: 0 });
    expect(speeds(drone('all')).lacks).toEqual([]);
    expect(speeds(drone('all')).turning).toBeGreaterThan(0);
  });

  it('counts an engine that is drawn, and a drawn motor only with a battery', async () => {
    const cart = (name: string, more: object[] = []) => {
      const doc = createDoc();
      const { errors } = buildProgram(doc, engine, 'Cart', {
        parts: [
          { ref: 'frame', shape: 'box', from: [-150, -300, 90], to: [150, 300, 110], material: 'steel' },
          { ref: 'power', name, shape: 'box', from: [-60, 120, 110], to: [60, 260, 230], weighs: 8 },
          { ref: 'axle', shape: 'cylinder', diameter: 20, axis: 'x', span: [-200, 200], at: [0, 190, 75], material: 'steel' },
          { ref: 'rear', shape: 'cylinder', diameter: 150, axis: 'x', span: [170, 200], at: [0, 190, 75], mirror: 'x', material: 'rubber' },
          { ref: 'front', shape: 'cylinder', diameter: 150, axis: 'x', span: [170, 200], at: [0, -190, 75], mirror: 'x', material: 'rubber' },
          ...more,
        ],
        joints: [{ part: 'axle', turns_on: 'power', toward: '-y', motor: { torque: 6, rpm: 200 } }, { part: 'rear', fixed_to: 'axle' }, { part: 'front', turns_on: 'frame' }],
      } as never);
      expect(errors).toEqual([]);
      return whatWorks(doc, engine).lacks.map((l) => l.kind);
    };
    expect(cart('Engine')).toEqual([]);
    expect(cart('Crate')).toEqual(['motor']);
    expect(cart('Drive motor')).toEqual(['battery']);
    expect(cart('Drive motor', [{ ref: 'pack', name: 'Battery', shape: 'box', from: [-60, -80, 110], to: [60, 60, 200] }])).toEqual([]);
  });

  it('needs something to steer with', () => {
    const doc = TEMPLATES.find((t) => t.id === 'model-car')!.build();
    expect(whatWorks(doc, engine).lacks).toEqual([]);
    for (const n of Object.values(doc.nodes)) if (n.component?.id === 'sg90-servo') n.visible = false;
    expect(whatWorks(doc, engine).lacks.map((l) => l.kind)).toEqual(['steering']);
  });

  it('every starter that moves has all it needs', () => {
    for (const t of TEMPLATES) expect(whatWorks(t.build(), engine).lacks, t.id).toEqual([]);
  }, 60000);
});
