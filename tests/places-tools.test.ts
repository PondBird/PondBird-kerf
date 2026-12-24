/** The assistant's side of the places: choosing one, the air and wind, and what a test run says about flying and floating. */
import { beforeAll, describe, expect, it } from 'vitest';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { Store } from '../src/core/store';
import { createDoc } from '../src/core/doc';
import { executeTool } from '../src/ai/tools';
import { airboatDoc, quadcopterDoc } from '../src/flyers';
import type { Doc } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const lab = (doc: Doc) => {
  const store = new Store(doc), engine = new GeometryEngine();
  const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: async () => { throw new Error('no'); } } as never;
  return { store, call: async (tool: string, input: unknown) => JSON.parse(String((await executeTool(ctx, tool, input)).content)) };
};

const CART = {
  model: 'Cart',
  parts: [
    { ref: 'frame', shape: 'box', from: [-60, -90, 30], to: [60, 90, 40], material: 'abs' },
    { ref: 'wheel', shape: 'cylinder', diameter: 60, axis: 'x', span: [62, 82], at: [0, 60, 30], mirror: 'x', material: 'rubber' },
    { ref: 'front', shape: 'cylinder', diameter: 60, axis: 'x', span: [62, 82], at: [0, -60, 30], mirror: 'x', material: 'rubber' },
  ],
  joints: [{ part: 'wheel', turns_on: 'frame', toward: '-y', rpm: 200 }, { part: 'front', turns_on: 'frame' }],
};

describe('the assistant', () => {
  it('chooses the place, which brings its gravity, and the wind', async () => {
    const { store, call } = lab(quadcopterDoc());
    const moon = await call('set_physics', { environment: 'moon' });
    expect(moon.gravity_m_s2).toBe(1.62);
    expect(store.doc.physics).toMatchObject({ environment: 'moon', gravity: 1.62, floor: true });
    const windy = await call('set_physics', { environment: 'grid', wind_m_s: 6, wind_to: '-y' });
    expect(windy.wind).toBe('6 m/s to -y');
    expect(windy.gravity_m_s2).toBe(9.81);
    expect(store.doc.physics!.environment).toBeUndefined();
    await call('set_physics', { wind_m_s: 0, air: false });
    expect(store.doc.physics).toMatchObject({ air: false });
    expect(store.doc.physics!.wind).toBeUndefined();
  });

  it('is told what a machine lacks as soon as it is built, and can leave it out only on purpose', async () => {
    const { call } = lab(createDoc());
    const built = await call('build_model', CART);
    expect(built.cannot_move_until[0]).toMatch(/nothing to turn/);
    const still = await call('test_motion', { seconds: 2, controls: [{ at: 0, drive: 1 }] });
    expect(Math.abs(still.machines?.[0]?.moved_mm?.[1] ?? 0)).toBeLessThan(20);
    expect(still.problems.join(' ')).toMatch(/nothing to turn/);
    const set = await call('set_physics', { pretend: true });
    expect(set.cannot_move_until).toBeUndefined();
    expect(set.pretending).toBeTruthy();
    const moves = await call('test_motion', { seconds: 2, controls: [{ at: 0, drive: 1 }] });
    expect(moves.machines[0].moved_mm[1]).toBeLessThan(-300);
  });

  it('is told how a drone flies, and why it does not on the Moon', async () => {
    const { store, call } = lab(quadcopterDoc());
    const up = await call('test_motion', { seconds: 4 });
    expect(up.flying[0]).toMatchObject({ state: 'flying' });
    expect(up.flying[0].lifts_times_its_weight).toBeGreaterThan(2);
    const moon = await call('test_motion', { seconds: 2, environment: 'moon' });
    expect(moon.problems.join(' ')).toMatch(/no air/);
    // tried there, not moved there
    expect(store.doc.physics!.environment).toBeUndefined();
  });

  it('is told whether a boat floats', async () => {
    const { call } = lab(airboatDoc());
    const r = await call('test_motion', { seconds: 3, controls: [{ at: 0, drive: 1 }] });
    expect(r.floating[0].floats).toBe(true);
    const sunk = lab(createDoc());
    await sunk.call('build_model', { model: 'Block', parts: [{ ref: 'block', name: 'Steel block', shape: 'box', from: [-40, -40, 0], to: [40, 40, 40], material: 'steel' }] });
    await sunk.call('set_physics', { environment: 'water', bodies: [{ id: sunk.store.doc.order[0], hold: 'loose' }] });
    const down = await sunk.call('test_motion', { seconds: 4 });
    expect(down.floating[0]).toMatchObject({ body: 'Steel block', floats: false });
    expect(down.problems).toHaveLength(1);
    expect(down.problems[0]).toMatch(/Steel block sinks/);
  });
});
