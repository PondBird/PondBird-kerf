import { describe, expect, it } from 'vitest';
import { everyPart, knobsOf, wayTo } from '../src/ai/knobs';
import type { ModelProgram, PartSpec } from '../src/core/types';

const room = { size: 1000, share: 0.4, vars: { H: 1000, L: 390 }, top: 1000 };
const program = (parts: PartSpec[]): ModelProgram => ({ vars: { H: 1000, L: 390 }, parts, made: {} });
const names = (p: PartSpec) => knobsOf(p, String(p.ref), [], String(p.ref), room).map((k) => k.name);

describe('what tuning may change', () => {
  it('keeps a centred square part centred and square', () => {
    const p = program([{ ref: 'slab', shape: 'box', from: [-92, -92, 0], to: [92, 92, 30] }]);
    const knobs = knobsOf(p.parts[0], 'slab', [], 'slab', room);
    expect(knobs.map((k) => k.name)).toEqual(['slab.from[0]', 'slab.to[2]']);
    expect(knobs[0].start).toBe(92);
    knobs[0].put(p, 80);
    expect(p.parts[0]).toMatchObject({ from: [-80, -80, 0], to: [80, 80, 30] });
  });

  it('keeps an oblong centred on both axes with two sizes', () => {
    const p = program([{ ref: 'beam', shape: 'box', from: [-60, -28, 10], to: [60, 28, 40] }]);
    const knobs = knobsOf(p.parts[0], 'beam', [], 'beam', room);
    expect(knobs.map((k) => k.name)).toEqual(['beam.from[0]', 'beam.from[1]', 'beam.from[2]', 'beam.to[2]']);
    knobs[1].put(p, 25);
    expect(p.parts[0]).toMatchObject({ from: [-60, -25, 10], to: [60, 25, 40] });
  });

  it('moves the ends of an off-centre part each on its own', () => {
    expect(names({ ref: 'beam', shape: 'box', from: [-140, -28, 829], to: [478, 28, 885] })).toEqual(['beam.from[0]', 'beam.from[1]', 'beam.from[2]', 'beam.to[0]', 'beam.to[2]']);
  });

  it('holds the overall height and numbers given as a named size', () => {
    expect(names({ ref: 'cap', shape: 'box', from: [-37, -37, 935], to: [37, 37, 'H'] })).toEqual(['cap.from[0]', 'cap.from[2]']);
    expect(names({ ref: 'cap', shape: 'box', from: [-37, -37, 935], to: [37, 37, 1000] })).toEqual(['cap.from[0]', 'cap.from[2]']);
    expect(names({ ref: 'ring', shape: 'torus', at: ['L', 0, 640], major_diameter: 12, minor_diameter: 2 })).toEqual(['ring.at[2]', 'ring.major_diameter', 'ring.minor_diameter']);
  });

  it('tunes the sections of a tapered part, square ones as one number', () => {
    const p = program([{ ref: 'post', shape: 'loft', at: [0, 0, 183], sections: [{ z: 0, kind: 'rect', width: 84, height: 84 }, { z: 745, kind: 'rect', width: 66, height: 60 }] }]);
    const knobs = knobsOf(p.parts[0], 'post', [], 'post', room);
    expect(knobs.map((k) => k.name)).toEqual(['post.at[2]', 'post.sections[0].width', 'post.sections[1].z', 'post.sections[1].width', 'post.sections[1].height']);
    knobs[1].put(p, 80);
    expect((p.parts[0].sections as unknown[])[0]).toMatchObject({ width: 80, height: 80 });
  });

  it('moves an expression along without piling up corrections', () => {
    const p = program([{ ref: 'strap', shape: 'box', size: [50, 61, 70], at: ['L - 2.09', 0, 856] }]);
    knobsOf(p.parts[0], 'strap', [], 'strap', room)[0].put(p, 390.91);
    expect((p.parts[0].at as unknown[])[0]).toBe('L + 0.91');
    knobsOf(p.parts[0], 'strap', [], 'strap', room)[0].put(p, 390);
    expect((p.parts[0].at as unknown[])[0]).toBe('L');
  });

  it('reaches parts inside a group', () => {
    const p = program([{ ref: 'lantern', at: [384, 0, 552], parts: [{ ref: 'roof', shape: 'loft', at: [0, 0, 117], sections: [{ z: 0, kind: 'rect', width: 92, height: 92 }] }, { ref: 'glass', shape: 'box', size: [60, 60, 90], at: [0, 0, 60] }] }]);
    expect(everyPart(p.parts)).toEqual(['lantern', 'lantern.roof', 'lantern.glass']);
    const got = wayTo(p.parts, 'glass')!;
    expect(got).toMatchObject({ path: ['parts', 1] });
    expect(got.top.ref).toBe('lantern');
    expect(wayTo(p.parts, 'lantern.roof')!.path).toEqual(['parts', 0]);
    expect(wayTo(p.parts, 'nothing')).toBeNull();
    const knobs = knobsOf(got.part, 'lantern', got.path, 'lantern.glass', { ...room, size: 200 });
    expect(knobs.map((k) => [k.name, k.part])).toEqual([['lantern.glass.at[2]', 'lantern'], ['lantern.glass.size[0]', 'lantern'], ['lantern.glass.size[2]', 'lantern']]);
    knobs[1].put(p, 55);
    expect((p.parts[0].parts as PartSpec[])[1].size).toEqual([55, 55, 90]);
  });
});
