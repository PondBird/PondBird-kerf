import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine, sweepSolid } from '../src/core/kernel';
import { addPart, createDoc, deleteNodes, getNode, worldMatrix } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { TriangleBVH } from '../src/core/bvh';
import { gearDriveDoc } from '../src/templates';
import {
  GAP, cableEnd, cableType, rerouteCable, routeCable, routeIsStale, routeSummary, routedWires, runWirePaths,
} from '../src/core/route';
import { analyzeMechanism, solveMechanism } from '../src/core/mechanism';
import type { Doc, Vec3 } from '../src/core/types';

beforeAll(async () => {
  await initKernel();
});

/** The cable's centreline in world coordinates. */
function worldPath(doc: Doc, id: string): Vec3[] {
  const n = getNode(doc, id);
  if (n.kind !== 'part') throw new Error('not a part');
  const m = worldMatrix(doc, id);
  return n.params.path!.map((p) => new Vector3(...p).applyMatrix4(m).toArray() as Vec3);
}

/** How close the cable's surface comes to a body, mm (negative inside it). */
function closest(doc: Doc, engine: GeometryEngine, cable: string, body: string): number {
  const solid = engine.worldSolid(doc, body)!;
  const bvh = TriangleBVH.fromSolid(solid);
  solid.delete();
  const r = getNode(doc, cable).kind === 'part' ? (getNode(doc, cable) as { params: { diameter?: number } }).params.diameter! / 2 : 0;
  let best = Infinity;
  for (const p of worldPath(doc, cable)) best = Math.min(best, bvh.inside(p) ? -1 : bvh.nearest(p) - r);
  return best;
}

/** A plate with a block in the middle and two ports either side of it. */
function blockScene() {
  const doc = createDoc();
  addPart(doc, { shape: 'box', name: 'Plate', params: { width: 200, depth: 120, height: 5 }, position: [0, 0, 2.5] });
  const block = addPart(doc, { shape: 'box', name: 'Block', params: { width: 30, depth: 60, height: 40 }, position: [0, 0, 25] });
  const valve = addPart(doc, { shape: 'box', name: 'Valve', params: { width: 20, depth: 20, height: 20 }, position: [-70, 0, 15] });
  const ram = addPart(doc, { shape: 'box', name: 'Ram', params: { width: 20, depth: 20, height: 20 }, position: [70, 0, 15] });
  return { doc, block, valve, ram };
}

describe('cable solids', () => {
  it('sweeps a round section along a straight path', () => {
    const s = sweepSolid([[0, 0, 0], [0, 0, 50]], 2);
    // a 14-sided section is a little smaller than the circle
    expect(s.volume()).toBeGreaterThan(Math.PI * 4 * 50 * 0.95);
    expect(s.volume()).toBeLessThan(Math.PI * 4 * 50 * 1.001);
    s.delete();
  });

  it('sweeps around a bend as one closed solid', () => {
    const path: Vec3[] = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * Math.PI / 2;
      path.push([20 - 20 * Math.cos(a), 0, 20 * Math.sin(a)]);
    }
    const s = sweepSolid(path, 1.5);
    const arc = 20 * Math.PI / 2;
    expect(s.volume()).toBeGreaterThan(Math.PI * 2.25 * arc * 0.95);
    expect(s.volume()).toBeLessThan(Math.PI * 2.25 * arc * 1.05);
    s.delete();
  });
});

describe('routing', () => {
  it('runs an air tube round a block, within its bend radius, with clips', () => {
    const { doc, block, valve, ram } = blockScene();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const r = routeCable(doc, engine, { from: valve, to: ram, cable: 'pu-6', fromPoint: [-60, 0, 15], toPoint: [60, 0, 15] });
    expect(r.routes).toHaveLength(1);
    const route = r.routes[0];
    const tube = cableType('pu-6');
    expect(route.length).toBeGreaterThan(120);
    expect(route.minBend).toBeGreaterThanOrEqual(tube.bend * 0.95);
    expect(route.notes).toEqual([]);
    // it goes round the block, not through it
    expect(closest(doc, engine, route.id, block)).toBeGreaterThan(GAP.part * 0.5);
    // longer than its support spacing, so it is clipped down, and the clips know their cable
    expect(r.clips.length).toBeGreaterThanOrEqual(1);
    for (const c of r.clips) expect(doc.nodes[c].clip?.route).toBe(route.id);
    expect(getNode(doc, route.id).route!.clips).toEqual(r.clips);
    const ev = engine.evaluate(doc);
    expect([...ev.errors.values()]).toEqual([]);
    expect(routeSummary(doc, r)).toMatch(/^Routed a 6 mm air tube from Valve to Ram: \d+ mm long/);
  });

  it('leaves fittings straight and still bends gently when the runs do not line up', () => {
    const { doc, valve, ram } = blockScene();
    getNode(doc, ram).position = [70, 30, 15];
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    // ports on the top faces, pointing up: the tube climbs over the block and comes down at an angle
    const r = routeCable(doc, engine, { from: valve, to: ram, cable: 'pu-6', fromPoint: [-62, 0, 25], fromDir: [0, 0, 1], toPoint: [62, 30, 25], toDir: [0, 0, 1] });
    expect(r.routes[0].minBend).toBeGreaterThanOrEqual(cableType('pu-6').bend * 0.95);
    expect(r.routes[0].notes).toEqual([]);
    const P = worldPath(doc, r.routes[0].id);
    // the first and last 6 mm run straight out of the fittings
    for (const [end, near] of [[P[0], P[1]], [P[P.length - 1], P[P.length - 2]]]) {
      expect(near[0]).toBeCloseTo(end[0], 1);
      expect(near[1]).toBeCloseTo(end[1], 1);
    }
  });

  it('wires a battery pack to a motor as a red and black pair and powers it', () => {
    const doc = gearDriveDoc();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const motor = doc.order.find((id) => doc.nodes[id].component?.id === 'dc-motor-130')!;
    const cells = doc.order.filter((id) => doc.nodes[id].component?.id === 'battery');
    const r = routeCable(doc, engine, { from: cells[0], to: motor });
    expect(r.routes).toHaveLength(2);
    const [red, black] = r.routes.map((x) => getNode(doc, x.id));
    expect(red.route!.from.terminal).toBe('+');
    expect(black.route!.from.terminal).toBe('-');
    expect(red.route!.pair).toBe(black.id);
    expect(black.route!.pair).toBe(red.id);
    for (const x of r.routes) {
      expect(x.notes).toEqual([]);
      expect(x.minBend === 0 || x.minBend >= cableType('wire-22').bend * 0.95).toBe(true);
    }
    expect(r.connected).toEqual({ driver: motor, battery: cells[0] });
    expect(doc.run?.drives?.[motor]?.power).toBe(cells[0]);
    expect(routedWires(doc, motor, cells)).toEqual({ plus: true, minus: true });
    const ev = engine.evaluate(doc);
    expect([...ev.errors.values()]).toEqual([]);
  });

  it('stops the motor when the battery is moved away from its wires, until they are routed again', () => {
    const doc = gearDriveDoc();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const motor = doc.order.find((id) => doc.nodes[id].component?.id === 'dc-motor-130')!;
    const cells = doc.order.filter((id) => doc.nodes[id].component?.id === 'battery');
    const r = routeCable(doc, engine, { from: cells[0], to: motor });
    const status = () => {
      engine.evaluate(doc);
      return solveMechanism(analyzeMechanism(doc, engine), doc.run).drivers.get(motor)!;
    };
    expect(status().status).toBe('running');
    // the battery holder slides away; the wires stay where they were laid
    for (const c of cells) doc.nodes[c].position = [doc.nodes[c].position[0] + 60, doc.nodes[c].position[1], doc.nodes[c].position[2]];
    const loose = status();
    expect(loose.status).toBe('off');
    expect(loose.rpm).toBe(0);
    expect(loose.message).toMatch(/no longer reach/);
    expect(loose.looseWires?.sort()).toEqual(r.routes.map((x) => x.id).sort());
    // routed again from where the battery is now, it runs
    rerouteCable(doc, engine, loose.looseWires![0]);
    expect(status().status).toBe('running');
  });

  it('never fixes a cable to a part that turns', () => {
    const doc = gearDriveDoc();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const motor = doc.order.find((id) => doc.nodes[id].component?.id === 'dc-motor-130')!;
    const cell = doc.order.find((id) => doc.nodes[id].component?.id === 'battery')!;
    const pinion = doc.order.find((id) => /Pinion/.test(doc.nodes[id].name))!;
    const gear = doc.order.find((id) => doc.nodes[id].name === 'Output wheel')!;
    expect(cableEnd(doc, engine, pinion, 'wire-22').body).toBe(motor);
    // a gear driven through the mesh is wired to the motor that drives its train
    expect(cableEnd(doc, engine, gear, 'wire-22').body).toBe(motor);
    expect(() => cableEnd(doc, engine, pinion, 'pu-4')).toThrow(/turns/);
    const r = routeCable(doc, engine, { from: cell, to: pinion });
    expect(r.connected?.driver).toBe(motor);
  });

  it('keeps a wire away from a hot motor', () => {
    const doc = createDoc();
    addPart(doc, { shape: 'box', name: 'Plate', params: { width: 160, depth: 100, height: 4 }, position: [0, 0, 2] });
    const motor = insertComponent(doc, 'dc-motor-540', {}, { position: [0, 0, 60], rotation: [0, 0, 0] });
    const a = addPart(doc, { shape: 'box', name: 'Switch', params: { width: 15, depth: 15, height: 10 }, position: [-60, 0, 9] });
    const b = addPart(doc, { shape: 'box', name: 'Board', params: { width: 15, depth: 15, height: 10 }, position: [60, 0, 9] });
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const r = routeCable(doc, engine, { from: a, to: b, cable: 'wire-18' });
    expect(r.routes[0].notes).toEqual([]);
    expect(closest(doc, engine, r.routes[0].id, motor)).toBeGreaterThan(GAP.hot - 1);
  });

  it('flags a hose that cannot bend gently enough', () => {
    const doc = createDoc();
    addPart(doc, { shape: 'box', name: 'Plate', params: { width: 200, depth: 120, height: 5 }, position: [0, 0, 2.5] });
    const a = addPart(doc, { shape: 'box', name: 'Pump', params: { width: 40, depth: 40, height: 40 }, position: [-60, 0, 25] });
    const b = addPart(doc, { shape: 'box', name: 'Ram', params: { width: 40, depth: 40, height: 40 }, position: [60, 0, 25] });
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const r = routeCable(doc, engine, { from: a, to: b, cable: 'hose-4', fromPoint: [-40, 0, 25], toPoint: [40, 0, 45] });
    expect(r.routes[0].minBend).toBeLessThan(cableType('hose-4').bend);
    expect(r.routes[0].notes.join(' ')).toMatch(/bend/i);
  });
});

describe('editing routed cables', () => {
  it('deletes the clips with their cable', () => {
    const { doc, valve, ram } = blockScene();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const r = routeCable(doc, engine, { from: valve, to: ram, cable: 'pu-6', fromPoint: [-60, 0, 15], toPoint: [60, 0, 15] });
    expect(r.clips.length).toBeGreaterThan(0);
    // deleting a clip on its own leaves the cable, without that clip
    deleteNodes(doc, [r.clips[0]]);
    expect(getNode(doc, r.routes[0].id).route!.clips).not.toContain(r.clips[0]);
    deleteNodes(doc, [r.routes[0].id]);
    for (const c of r.clips) expect(doc.nodes[c]).toBeUndefined();
    expect(doc.order.some((id) => doc.nodes[id].route || doc.nodes[id].clip)).toBe(false);
  });

  it('notices when an end moves and routes it again', () => {
    const { doc, valve, ram } = blockScene();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const r = routeCable(doc, engine, { from: valve, to: ram, cable: 'pu-6', fromPoint: [-60, 0, 15], toPoint: [60, 0, 15] });
    const id = r.routes[0].id;
    getNode(doc, id).name = 'Supply line';
    expect(routeIsStale(doc, id)).toBe(false);
    getNode(doc, ram).position = [70, 30, 15];
    engine.evaluate(doc);
    expect(routeIsStale(doc, id)).toBe(true);
    const again = rerouteCable(doc, engine, id);
    const fresh = again.routes[0].id;
    // the old cable and clips are replaced, not added to
    expect(doc.order.filter((x) => doc.nodes[x].route)).toEqual([fresh]);
    expect(doc.order.filter((x) => doc.nodes[x].clip).sort()).toEqual([...again.clips].sort());
    expect(again.clips.length).toBeGreaterThan(0);
    expect(again.routes[0].notes).toEqual([]);
    expect(routeIsStale(doc, fresh)).toBe(false);
    expect(getNode(doc, fresh).name).toBe('Supply line');
    const end = worldPath(doc, fresh).at(-1)!;
    expect(end[1]).toBeCloseTo(30, 0);
  });

  it('changes a pair of wires to a heavier gauge together', () => {
    const doc = gearDriveDoc();
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const motor = doc.order.find((id) => doc.nodes[id].component?.id === 'dc-motor-130')!;
    const cell = doc.order.find((id) => doc.nodes[id].component?.id === 'battery')!;
    const r = routeCable(doc, engine, { from: cell, to: motor });
    const again = rerouteCable(doc, engine, r.routes[1].id, 'wire-18');
    expect(again.routes).toHaveLength(2);
    for (const x of again.routes) expect(getNode(doc, x.id).route!.cable).toBe('wire-18');
    expect(doc.order.filter((id) => doc.nodes[id].route)).toHaveLength(2);
  });
});

describe('wires drawn in Run', () => {
  it('go around a plate between a fan and its battery instead of through it', () => {
    const doc = createDoc();
    // an upright plate, a fan on its front face and a battery behind it
    const plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 80, depth: 4, height: 120 }, position: [0, 0, 60] });
    const fan = insertComponent(doc, 'cooling-fan', { size: '40' }, { position: [0, -12, 70], rotation: [90, 0, 0] });
    const cell = insertComponent(doc, 'battery', { type: 'AA' }, { position: [0, 30, 10] });
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const t0 = performance.now();
    const [paths] = runWirePaths(doc, engine, [{ driver: fan, battery: cell, plus: true, minus: true }]);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(4000);
    const solid = engine.worldSolid(doc, plate)!;
    const bvh = TriangleBVH.fromSolid(solid);
    solid.delete();
    for (const p of [paths.plus, paths.minus]) {
      expect(p).not.toBeNull();
      expect(p!.length).toBeGreaterThan(2);
      // it gets from the front of the plate to the back without passing through it
      expect(p!.some((q) => bvh.inside(q))).toBe(false);
      expect(Math.min(...p!.map((q) => bvh.nearest(q)))).toBeGreaterThan(0.5);
      // nor under the floor the plate stands on, away from the battery's bottom terminal
      expect(p!.filter((q) => q[2] < -0.01 && Math.hypot(q[0], q[1] - 30) > 12)).toEqual([]);
    }
    engine.dispose();
  });
});
