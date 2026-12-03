import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc, getNode } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { analyzeMechanism } from '../src/core/mechanism';
import {
  applySuggestion, chooseTapped, chooseThrough, mountComponent, rebuildComponent, suggestionsFor, unmountComponent,
} from '../src/core/mount';
import type { Doc } from '../src/core/types';

beforeAll(async () => {
  await initKernel();
});

/** A 120 × 80 plate, `t` thick, with its top face at z = 20. */
function plate(doc: Doc, t = 3) {
  return addPart(doc, { shape: 'box', name: 'Base plate', params: { width: 120, depth: 80, height: t }, position: [0, 0, 20 - t / 2] });
}

const top = (body: string, point: [number, number, number] = [0, 0, 20]) => ({ body, point, normal: [0, 0, 1] as [number, number, number] });

function overlap(engine: GeometryEngine, doc: Doc, a: string, b: string): number {
  const A = engine.worldSolid(doc, a)!, B = engine.worldSolid(doc, b)!;
  const I = A.intersect(B);
  const v = I.volume();
  A.delete(); B.delete(); I.delete();
  return v;
}

describe('screw lengths', () => {
  it('picks stock screws that grip the thread without bottoming out', () => {
    // NEMA 17 on a 3 mm plate: M3 × 8 with a washer is the usual choice
    expect(chooseTapped('M3', 3, 4.5)).toEqual({ length: 8, washer: true, counterbore: 0, engagement: 4.5 });
    // 540 motor with 4 mm threads: M3 × 6
    expect(chooseTapped('M3', 3, 4)).toMatchObject({ length: 6, washer: true });
    // a thick plate between stock lengths: the heads are sunk in counterbores
    const deep = chooseTapped('M3', 18, 4.5)!;
    expect(deep.counterbore).toBeGreaterThan(3);
    expect(deep.engagement).toBeGreaterThanOrEqual(2.4);
    expect(deep.engagement).toBeLessThanOrEqual(4.5);
    expect(18 - deep.counterbore + deep.engagement).toBeCloseTo(deep.length);
    // a fan's long screws through the frame, plate, two washers and a nut
    expect(chooseThrough('M3', 10, 3)).toEqual({ length: 20, spare: 3.6 });
  });
});

describe('mount', () => {
  it('fastens a stepper to a plate: holes, screws, washers, and the shaft through the plate', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = plate(doc);
    const motor = insertComponent(doc, 'nema-17', { length: '40' });
    const r = mountComponent(doc, engine, motor, top(base, [10, 5, 20]));
    expect(r.thickness).toBeCloseTo(3);
    expect(r.hardware).toEqual([
      { kind: 'washer', size: 'M3', count: 4 },
      { kind: 'screw', size: 'M3', length: 8, count: 4 },
    ]);
    expect(r.summary).toMatch(/Mounted NEMA 17 stepper, 40 mm on Base plate \(3 mm thick\) with 4 × M3 washers and 4 × M3 × 8 socket head screws into its tapped holes/);
    // the plate is now a cut body with the same name
    const cut = getNode(doc, r.plate);
    expect(cut).toMatchObject({ kind: 'combine', op: 'subtract', name: 'Base plate' });
    expect(doc.order).not.toContain(base);
    // the motor sits on top, body up, shaft through the plate
    const box = engine.worldSolid(doc, motor)!;
    const bb = box.boundingBox();
    box.delete();
    expect(bb.max[2]).toBeCloseTo(60);
    expect(bb.min[2]).toBeCloseTo(20 - 24);
    expect((bb.min[0] + bb.max[0]) / 2).toBeCloseTo(10);
    expect(overlap(engine, doc, motor, r.plate)).toBeLessThan(1e-3);
    // screws do not run into the plate
    const screws = getNode(doc, motor).mount!.hardware.find((h) => getNode(doc, h).hardware?.kind === 'screw')!;
    expect(overlap(engine, doc, screws, r.plate)).toBeLessThan(1e-3);
    engine.dispose();
  });

  it('comes off again and leaves the plate as it was', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = plate(doc);
    const before = structuredClone(doc.nodes[base]);
    doc.sim = { body: base, fixed: [{ normal: [0, 0, -1], offset: 1.5 }], loads: [], resolution: 'coarse' };
    const motor = insertComponent(doc, 'nema-17');
    const r = mountComponent(doc, engine, motor, top(base));
    expect(doc.sim.body).toBe(r.plate); // the stress test follows the plate
    unmountComponent(doc, motor);
    expect(doc.order).toEqual([base, motor]);
    expect(doc.nodes[base]).toEqual(before);
    expect(doc.sim!.body).toBe(base);
    expect(getNode(doc, motor).mount).toBeUndefined();
    engine.dispose();
  });

  it('uses nuts for through holes and standoffs for boards', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = plate(doc, 4);
    const fan = insertComponent(doc, 'cooling-fan', { size: '40' });
    const rf = mountComponent(doc, engine, fan, top(base, [-30, 0, 20]));
    expect(rf.hardware.map((h) => `${h.count} ${h.kind} ${h.size}${h.length ? ` ${h.length}` : ''}`).sort())
      .toEqual(['4 nut M3', '4 screw M3 20', '8 washer M3']);
    const uno = insertComponent(doc, 'arduino-uno');
    const ru = mountComponent(doc, engine, uno, top(rf.plate, [25, 0, 20]));
    expect(ru.hardware.map((h) => `${h.count} ${h.kind}${h.length ? ` ${h.length}` : ''}`).sort())
      .toEqual(['4 screw 6', '4 screw 8', '4 standoff 10', '4 washer']);
    // both cut into the same plate body
    expect(ru.plate).toBe(rf.plate);
    const b = engine.worldSolid(doc, uno)!.boundingBox();
    expect(b.min[2]).toBeCloseTo(30); // raised on 10 mm standoffs
    engine.dispose();
  });

  it('presses a bearing into a pocket and warns about holes off the edge', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = plate(doc, 10);
    const brg = insertComponent(doc, 'ball-bearing', { size: '608' });
    const r = mountComponent(doc, engine, brg, top(base, [40, 0, 20]));
    expect(r.holes.join(' ')).toMatch(/Ø22 mm pocket 7 mm deep.*Ø12\.9 mm hole through/);
    const b = engine.worldSolid(doc, brg)!.boundingBox();
    expect(b.max[2]).toBeCloseTo(20);
    // a fan hanging over the edge: two of its screws have no plate under them
    const fan = insertComponent(doc, 'cooling-fan', { size: '40' });
    const rf = mountComponent(doc, engine, fan, top(r.plate, [-55, 0, 20]));
    expect(rf.warnings.filter((w) => /off the edge/.test(w))).toHaveLength(2);
    expect(rf.hardware.find((h) => h.kind === 'screw')!.count).toBe(2);
    engine.dispose();
  });

  it('changes to a gearbox in place and mounts again with its screws', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = plate(doc);
    const motor = insertComponent(doc, 'nema-17');
    mountComponent(doc, engine, motor, top(base));
    doc.run = { drives: { [motor]: { rpm: 30 } }, loads: {} };
    const ideas = suggestionsFor(doc, motor);
    expect(ideas.map((s) => s.id)).toEqual(expect.arrayContaining(['gearbox-5.18:1', 'coupling-5-5', 'coupling-5-8']));
    const res = applySuggestion(doc, engine, motor, 'gearbox-5.18:1');
    expect(res.summary).toMatch(/5\.18:1 gearbox/);
    const n = getNode(doc, motor);
    expect(n.component!.options.gearbox).toBe('5.18:1');
    expect(n.mount).toBeDefined();
    const screws = n.mount!.hardware.map((h) => getNode(doc, h).hardware!).find((h) => h.kind === 'screw')!;
    expect(screws).toMatchObject({ size: 'M4', count: 4 });
    // still one motor, still driven
    const m = analyzeMechanism(doc, engine);
    expect(m.drivers.map((d) => d.id)).toEqual([motor]);
    expect(doc.run.drives[motor]).toEqual({ rpm: 30 });
    // and back again without leaving anything behind
    rebuildComponent(doc, engine, motor, { gearbox: 'None' });
    expect(Object.values(doc.nodes).filter((x) => x.hardware?.kind === 'screw')).toHaveLength(1);
    engine.dispose();
  });

  it('adds a coupling and a gear stage that turn with the motor', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const base = plate(doc);
    const motor = insertComponent(doc, 'dc-motor-775');
    mountComponent(doc, engine, motor, top(base));
    const ids = suggestionsFor(doc, motor).map((s) => s.id);
    expect(ids).toEqual(['gears-12-36', 'gears-12-60', 'coupling-5-5', 'coupling-5-8']);
    const g = applySuggestion(doc, engine, motor, 'gears-12-36');
    expect(g.warnings).toEqual([]);
    const m = analyzeMechanism(doc, engine);
    expect(m.notes).toEqual([]);
    expect(m.meshes).toHaveLength(1);
    expect(m.groups[0].bodies).toEqual([g.added[0]]);
    expect(m.groups[1].bodies.sort()).toEqual([g.added[1], g.added[2]].sort());

    const doc2 = createDoc();
    const b2 = plate(doc2);
    const stepper = insertComponent(doc2, 'nema-17');
    mountComponent(doc2, engine, stepper, top(b2));
    const c = applySuggestion(doc2, engine, stepper, 'coupling-5-8');
    const m2 = analyzeMechanism(doc2, engine);
    expect(m2.groups[0].bodies).toEqual(c.added);
    expect(overlap(engine, doc2, c.added[0], b2 in doc2.nodes ? b2 : getNode(doc2, stepper).mount!.plate)).toBeLessThan(1e-3);
    engine.dispose();
  });
});
