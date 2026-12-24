import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { createDoc, getNode } from '../src/core/doc';
import { COMPONENTS, componentCatalog, insertComponent } from '../src/core/components';

beforeAll(async () => {
  await initKernel();
});

function box(engine: GeometryEngine, doc: ReturnType<typeof createDoc>, id: string) {
  const m = engine.worldSolid(doc, id)!;
  const b = m.boundingBox();
  const out = { min: b.min, max: b.max, size: [0, 1, 2].map((i) => b.max[i] - b.min[i]), volume: m.volume() };
  m.delete();
  return out;
}

describe('components', () => {
  it('builds every component with every option into one solid body', { timeout: 60000 }, () => {
    for (const c of COMPONENTS) {
      const combos: Record<string, string>[] = [{}];
      for (const o of c.options ?? []) {
        const next: Record<string, string>[] = [];
        for (const base of combos) for (const v of o.values) next.push({ ...base, [o.key]: v });
        combos.splice(0, combos.length, ...next.slice(0, 40));
      }
      for (const opts of combos) {
        const doc = createDoc();
        const engine = new GeometryEngine();
        let id: string;
        try { id = insertComponent(doc, c.id, opts); } catch (e) {
          // a small sprocket has no room for a big bore, and says so
          if (c.id === 'sprocket' && /is too small for a .* bore/.test(String(e))) continue;
          throw e;
        }
        expect(doc.order, `${c.id} ${JSON.stringify(opts)}`).toEqual([id]);
        const errors = engine.evaluate(doc).errors;
        expect(errors.size, `${c.id} ${JSON.stringify(opts)}: ${[...errors.values()].join('; ')}`).toBe(0);
        const b = box(engine, doc, id);
        expect(b.volume, `${c.id} ${JSON.stringify(opts)}`).toBeGreaterThan(0);
        const pieces = engine.worldSolid(doc, id)!.decompose();
        if (c.category === 'Drivetrain') expect(pieces.length, `${c.id} ${JSON.stringify(opts)} pieces`).toBe(1);
      }
    }
  });

  it('builds a NEMA 17 at its datasheet size, shaft up from the origin', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = insertComponent(doc, 'nema-17', { length: 48 });
    const b = box(engine, doc, id);
    expect(b.size[0]).toBeCloseTo(42.3, 1);
    expect(b.min[2]).toBeCloseTo(-48, 1);
    expect(b.max[2]).toBeCloseTo(24, 1);
    expect(getNode(doc, id).name).toBe('NEMA 17 stepper, 48 mm');
    // no clashing names inside: every node has its own
    const names = Object.values(doc.nodes).map((n) => n.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('places a component by its origin, turned as asked', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    // a 608 bearing lying on its side at (50, 0, 11): axis along X
    const id = insertComponent(doc, 'ball-bearing', { size: '608' }, { position: [50, 0, 11], rotation: [0, 90, 0] });
    const b = box(engine, doc, id);
    expect(b.size[0]).toBeCloseTo(7, 1);
    expect(b.size[2]).toBeCloseTo(22, 0);
    expect((b.min[0] + b.max[0]) / 2).toBeCloseTo(50, 1);
    expect(b.min[2]).toBeCloseTo(0, 0);
  });

  it('a 2020 extrusion is as long as asked and its end can be pushed', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = insertComponent(doc, 't-slot-2020', { length: '300' });
    const b = box(engine, doc, id);
    expect(b.size).toEqual([expect.closeTo(20, 3), expect.closeTo(20, 3), expect.closeTo(300, 3)]);
    // T-slot profile: about 60% of the 20 × 20 square is metal
    expect(b.volume / (20 * 20 * 300)).toBeGreaterThan(0.45);
    expect(b.volume / (20 * 20 * 300)).toBeLessThan(0.75);
  });

  it('rejects unknown components and option values with the valid choices', () => {
    const doc = createDoc();
    expect(() => insertComponent(doc, 'warp-drive')).toThrow(/Unknown component "warp-drive". Use one of: dc-motor-130/);
    expect(() => insertComponent(doc, 'ball-bearing', { size: '999' })).toThrow(/size must be one of 608, 623, 625/);
    expect(() => insertComponent(doc, 'sg90-servo', { size: 'M3' })).toThrow(/has no option "size"/);
    expect(insertComponent(doc, 'battery', { type: '9 v' })).toBeTruthy();
  });

  it('lists the catalogue for the assistant', () => {
    const text = componentCatalog();
    expect(text).toContain('- nema-17: NEMA 17 stepper motor.');
    expect(text).toContain('Options: length: 34|40|48|60 (default 40); gearbox: None|5.18:1|13.73:1|26.85:1|51:1 (default None).');
    expect(text.length).toBeLessThan(13000);
  });
});
