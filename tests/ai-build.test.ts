import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { Store } from '../src/core/store';
import { executeTool } from '../src/ai/tools';
import type { PartNode } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

const setup = () => {
  const store = new Store();
  const engine = new GeometryEngine();
  const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')) };
  return { store, engine, ctx };
};

describe('assistant building tools', () => {
  it('drills a hole through the top face and rounds the top edges', async () => {
    const { store, engine, ctx } = setup();
    const plate = store.apply('Add', (d) => addPart(d, { shape: 'box', name: 'Plate', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] }));
    const before = engine.worldSolid(store.doc, plate)!.volume();
    const drill = await executeTool(ctx, 'drill_hole', { body: plate, side: '+z', point: [10, 5, 99], size: 'M5' });
    expect(drill.isError, drill.content as string).toBe(false);
    expect(drill.summary).toMatch(/M5 hole .* through 10 mm/);
    const d = JSON.parse(drill.content as string);
    expect(d.at).toEqual([10, 5, 10]);
    const cut = d.body_id as string;
    const after = engine.worldSolid(store.doc, cut)!.volume();
    expect(before - after).toBeGreaterThan(150);
    // a second hole goes into the same cut body
    const again = await executeTool(ctx, 'drill_hole', { body: cut, side: '+z', size: 'CUSTOM', diameter: 8, depth: 4 });
    expect(JSON.parse(again.content as string).body_id).toBe(cut);
    const round = await executeTool(ctx, 'round_edges', { id: cut, which: 'top', size: 2 });
    expect(round.isError, round.content as string).toBe(false);
    // four straight edges, the rims of both holes and the floor of the blind one
    expect(round.summary).toMatch(/Rounded 7 top edges/);
    const tooBig = await executeTool(ctx, 'round_edges', { id: cut, which: 'all', size: 50 });
    expect(tooBig.isError).toBe(true);
    expect(store.doc.nodes[cut].edges).toHaveLength(7);
    engine.dispose();
  });

  it('connects a gear to a motor, adds a meshing gear and lines bodies up', async () => {
    const { store, engine, ctx } = setup();
    const motor = store.apply('Add', (d) => insertComponent(d, 'dc-motor-130', {}, { position: [0, 0, 20] }));
    const gear = store.apply('Add', (d) => addPart(d, { shape: 'gear', name: 'Pinion', params: { module: 1, teeth: 12, thickness: 5, bore_diameter: 5 }, position: [80, 0, 0] }));
    const c = await executeTool(ctx, 'connect_parts', { mover: gear, target: motor });
    expect(c.isError, c.content as string).toBe(false);
    expect(c.summary).toMatch(/bore went from 5 to 2 mm/);
    expect((store.doc.nodes[gear] as PartNode).params.bore_diameter).toBe(2);
    const m = await executeTool(ctx, 'add_meshing_gear', { gear, teeth: 36 });
    expect(m.isError, m.content as string).toBe(false);
    expect(m.summary).toMatch(/24 mm apart/);
    const box = store.apply('Add', (d) => addPart(d, { shape: 'box', name: 'Base', params: { width: 100, depth: 60, height: 4 }, position: [200, 50, 2] }));
    const a = await executeTool(ctx, 'align_bodies', { reference: box, ids: [gear], x: 'centre', y: 'centre', z: 'after' });
    expect(a.isError, a.content as string).toBe(false);
    const g = store.doc.nodes[gear].position;
    expect(g[0]).toBeCloseTo(200, 6);
    expect(g[1]).toBeCloseTo(50, 6);
    const none = await executeTool(ctx, 'align_bodies', { reference: box, ids: [gear] });
    expect(none.isError).toBe(true);
    engine.dispose();
  });
});
