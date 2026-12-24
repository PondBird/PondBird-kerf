import { beforeAll, describe, expect, it } from 'vitest';
import { createDoc, getNode, worldMatrix } from '../src/core/doc';
import { componentOptions, getComponent, insertComponent } from '../src/core/components';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { coilHeight, springFacts } from '../src/core/helix';

beforeAll(async () => { await initKernel(); });

const make = (id: string, options: Record<string, string>) => {
  const doc = createDoc(), engine = new GeometryEngine();
  const made = insertComponent(doc, id, options, { position: [0, 0, 0] });
  const s = engine.localSolid(doc, made)!, err = [...engine.evaluate(doc).errors.values()];
  const b = s.transform([...worldMatrix(doc, made).elements] as never).boundingBox();
  return { doc, made, s, err, b, engine };
};
const lumps = (s: { decompose(): { delete(): void }[] }) => { const p = s.decompose(); p.forEach((x) => x.delete()); return p.length; };

describe('screw', () => {
  it('is one solid with a thread of the right size, at every head and size', () => {
    const def = getComponent('screw')!;
    const [heads, sizes, lengths] = [0, 1, 2].map((i) => def.options![i].values);
    for (const size of sizes) for (const head of heads) {
      if (head === 'Button' && size.startsWith('M2')) { expect(() => make('screw', { head, size })).toThrow(/start at M3/); continue; }
      const d = Number(size.slice(1)), length = lengths.find((x) => Number(x) >= 3 * d)!;
      const r = make('screw', { head, size, length });
      expect(r.err, `${head} ${size}`).toEqual([]);
      expect(lumps(r.s), `${head} ${size}`).toBe(1);
      expect(r.s.genus(), `${head} ${size}`).toBe(0);
      expect(r.b.min[2]).toBeCloseTo(-Number(length), 3);
      if (head === 'Countersunk') expect(r.b.max[2]).toBeCloseTo(0, 3);
      // the shank: as wide as its size over the crests, and lighter than a plain bar by its thread
      const shank = r.s.transform([...worldMatrix(r.doc, r.made).elements] as never).trimByPlane([0, 0, -1], Number(length) / 2), w = shank.boundingBox();
      expect(w.max[0] - w.min[0]).toBeGreaterThan(0.97 * d);
      expect(w.max[0] - w.min[0]).toBeLessThan(1.002 * d);
      const share = shank.volume() / (0.785 * d * d * (Number(length) / 2));
      expect(share).toBeGreaterThan(0.6); expect(share).toBeLessThan(0.9);
    }
  });

  it('stays light enough to put many in a design', () => {
    expect(make('screw', { size: 'M3', length: '10' }).s.numTri()).toBeLessThan(5000);
    expect(make('screw', { size: 'M2', length: '60' }).s.numTri()).toBeLessThan(20000);
    expect(make('screw', { size: 'M3', length: '10', thread: 'Plain' }).s.numTri()).toBeLessThan(2000);
  });
});

describe('spring', () => {
  it('is as long, as wide and as heavy as wire wound that way', () => {
    for (const o of [{}, { diameter: '40', wire: '5', length: '150', coils: '10' }, { diameter: '4', wire: '0.4', length: '9.5', coils: '6.5' }, { diameter: '60', wire: '6', length: '90', coils: '12' }] as Record<string, string>[]) {
      const p = componentOptions(getComponent('spring')!, o), r = make('spring', o);
      const [D, w, L, n] = [p.diameter, p.wire, p.length, p.coils].map(Number);
      expect(r.err).toEqual([]);
      expect(lumps(r.s)).toBe(1);
      expect([r.b.min[2], r.b.max[2]]).toEqual([expect.closeTo(-L / 2, 3), expect.closeTo(L / 2, 3)]);
      expect(r.b.max[0] - r.b.min[0]).toBeCloseTo(D, 0);
      const wire = 0.785 * w * w * Math.PI * (D - w) * n;
      expect(r.s.volume() / wire).toBeGreaterThan(0.85);
      expect(r.s.volume() / wire).toBeLessThan(1.02);
      // it never winds back, and no coil runs into the next
      const c = { outer: D, wire: w, length: L, turns: n };
      for (let t = 0; t + 1 <= n; t += 0.05) expect(coilHeight(c, t + 1) - coilHeight(c, t)).toBeGreaterThan(w);
    }
  });

  it('works out how hard it pushes, and says when it cannot be wound', () => {
    // a 1.5 mm music-wire spring 13.5 mm across the middle of the wire with 6 working coils: Gd⁴/8D³n
    expect(springFacts({ outer: 15, wire: 1.5, length: 40, turns: 8 })).toMatchObject({ rate: expect.closeTo(3.4, 1), solid: 12, travel: 28 });
    expect(getComponent('spring')!.words!(componentOptions(getComponent('spring')!))).toMatch(/3\.4 N for each mm.*95 N/);
    expect(() => make('spring', { wire: '6' })).toThrow(/cannot be wound as tight/);
    expect(() => make('spring', { length: '12' })).toThrow(/12 mm long with no gaps/);
    const r = make('spring', {});
    expect(getNode(r.doc, r.made).name).toBe('Spring Ø15 × 40, 1.5 mm wire');
  });
});
