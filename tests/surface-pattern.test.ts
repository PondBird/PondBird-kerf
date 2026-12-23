import { beforeAll, describe, expect, it } from 'vitest';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { TriangleBVH } from '../src/core/bvh';
import { createDoc, getNode, ungroup } from '../src/core/doc';
import { docFrom, docText } from '../src/core/doc-text';
import { buildProgram, varsUsed } from '../src/core/program';
import { layOut, type Spot } from '../src/core/surface';
import { knobsOf } from '../src/ai/knobs';
import type { Doc, PartSpec, Vec3 } from '../src/core/types';

let engine: GeometryEngine;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); });

const EGG: PartSpec = { ref: 'egg', shape: 'ellipsoid', size: [80, 80, 120], at: [0, 0, 60] };
const make = (parts: PartSpec[], vars = {}) => { const doc = createDoc(); return { doc, rep: buildProgram(doc, engine, 'm', { vars, parts }) }; };
const places = (doc: Doc, id: string) => { const n = getNode(doc, id); return n.kind === 'pattern' && n.pattern.type === 'places' ? n.pattern.places : []; };
const volume = (doc: Doc, id: string) => { const s = engine.worldSolid(doc, id)!; const v = s.volume(); s.delete(); return v; };
const skin = (doc: Doc, id: string) => { const s = engine.worldSolid(doc, id)!; const b = TriangleBVH.fromSolid(s); s.delete(); return b; };
const gap = (b: TriangleBVH, p: Vec3) => { const c = b.closest(p)!.point; return Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]); };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('laying details on a surface', () => {
  it('puts rows on the skin of a round body, facing out, closing up where it narrows', () => {
    const { doc, rep } = make([EGG]);
    const b = skin(doc, rep.made[0].ids[0]);
    const laid = layOut(b, { rows: 9, columns: 12, stagger: 0.5 });
    expect(laid.spots).toHaveLength(108);
    for (const s of laid.spots) {
      expect(gap(b, s.at)).toBeLessThan(0.01);
      const out: Vec3 = [s.at[0] / 40 ** 2, s.at[1] / 40 ** 2, (s.at[2] - 60) / 60 ** 2], l = Math.hypot(...out);
      expect(dot(s.z, out) / l).toBeGreaterThan(0.99);
      expect(Math.abs(dot(s.x, s.z)) + Math.abs(dot(s.y, s.z)) + Math.abs(dot(s.x, s.y))).toBeLessThan(1e-6);
      expect(s.y[2]).toBeGreaterThan(0);
      expect(s.bend[0]).toBeGreaterThan(1 / 60); expect(s.bend[1]).toBeGreaterThan(0);
    }
    const row = (j: number) => laid.spots.filter((s) => s.row === j);
    expect(row(0)[0].size[0]).toBeLessThan(0.75); expect(row(4)[0].size[0]).toBeCloseTo(1, 1);
    // every other row is moved along by half
    const turn = (s: Spot) => Math.atan2(s.at[1], s.at[0]);
    expect(Math.abs(turn(row(1)[0]) - turn(row(0)[0]))).toBeCloseTo(Math.PI / 12, 2);
  });

  it('follows a box, a hollow and a bent body, and covers one side inside an outline', () => {
    const { doc, rep } = make([
      { ref: 'box', shape: 'box', size: [60, 40, 50], at: [0, 0, 25] },
      { ref: 'cup', shape: 'tube', outer_diameter: 60, inner_diameter: 50, height: 60, at: [200, 0, 30] },
      { ref: 'tail', shape: 'pipe', path: [[400, 0, 0], [400, 0, 60], [440, 0, 100], [500, 0, 100]], diameter: 24, corners: 'smooth' },
    ]);
    const [box, cup, tail] = rep.made.map((m) => skin(doc, m.ids[0]));
    const bricks = layOut(box, { spacing: [10, 5], stagger: 0.5 });
    expect(bricks.rows).toBe(10);
    expect(bricks.spots.every((s) => gap(box, s.at) < 0.01)).toBe(true);
    // stretched a little so that the last meets the first
    expect(bricks.spots.every((s) => Math.abs(s.size[0] - 1) < 0.03)).toBe(true);
    // the outside of a cup, never the inside
    const round = layOut(cup, { rows: 4, columns: 10 });
    expect(round.spots.every((s) => Math.abs(Math.hypot(s.at[0] - 200, s.at[1]) - 30) < 0.2)).toBe(true);
    const bent = layOut(tail, { rows: 12, columns: 8, spine: [[400, 0, 2], [400, 0, 60], [440, 0, 100], [498, 0, 100]] });
    expect(bent.spots.length).toBeGreaterThan(90);
    expect(bent.spots.every((s) => gap(tail, s.at) < 0.01)).toBe(true);
    const studs = layOut(box, { spacing: [8, 8], view: { right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1] }, inside: (p) => p[0] > 0 });
    expect(studs.spots.length).toBeGreaterThan(10);
    expect(studs.spots.every((s) => Math.abs(s.at[2] - 50) < 1e-6 && s.at[0] > 0 && s.bend[0] === 0)).toBe(true);
  });

  it('scatters evenly, the same every time, and refuses too many', () => {
    const { doc, rep } = make([EGG]);
    const b = skin(doc, rep.made[0].ids[0]);
    const one = layOut(b, { scatter: 80 }), two = layOut(b, { scatter: 80 });
    expect(one).toEqual(two);
    expect(one.spots.length).toBeGreaterThan(75);
    const near = one.spots.map((s, i) => Math.min(...one.spots.filter((_, j) => j !== i).map((q) => Math.hypot(q.at[0] - s.at[0], q.at[1] - s.at[1], q.at[2] - s.at[2]))));
    expect(Math.min(...near)).toBeGreaterThan(0.6 * Math.max(...near));
    expect(() => layOut(b, { scatter: 5000 })).toThrow(/more than 3000/);
    expect(() => layOut(b, { rows: 100, columns: 100 })).toThrow(/more than 3000/);
    expect(() => layOut(b, { axis: [0, 0, 1], through: [300, 0, 0] })).toThrow(/does not run through the body/);
  });
});

describe('surface_pattern in a model', () => {
  const SCALES: PartSpec = {
    ref: 'scales', shape: 'surface_pattern', on: 'egg', rows: 'N', columns: 12, stagger: true, colors: ['#884400', '#228844'],
    detail: [{ shape: 'box', size: ['across-1', 'along-1', 4], at: [0, 0, 2] }, { shape: 'sphere', diameter: 'eye', at: [0, 0, 4], color: '#eeeecc' }],
  };

  it('makes one body for each colour, sunk to the skin, and says how much room there is', () => {
    const { doc, rep } = make([EGG, SCALES], { N: 8, eye: 5 });
    expect(rep.errors).toEqual([]);
    const ids = rep.made[1].ids;
    expect(ids.map((id) => [doc.nodes[id].color, places(doc, id).length])).toEqual([['#884400', 48], ['#228844', 48], ['#eeeecc', 96]]);
    expect(rep.notes[0]).toMatch(/scales: 96 details in 8 rows, across = \d+(\.\d)? mm and along = \d+(\.\d)? mm/);
    // every tile is as thick as it was drawn, not buried
    const egg = volume(doc, rep.made[0].ids[0]);
    const all = [...rep.made[0].ids, ...ids.slice(0, 2)].map((id) => engine.worldSolid(doc, id)!);
    const joined = all.reduce((a, s) => a.add(s)), tiles = volume(doc, ids[0]) + volume(doc, ids[1]);
    expect(joined.volume() - egg).toBeGreaterThan(0.93 * tiles);
    all.forEach((s) => s.delete()); joined.delete();
    expect(varsUsed(doc.models!.m)).toEqual(new Set(['N', 'eye']));
    // one detail and a list of places is all that is kept
    const text = docText(doc);
    expect(text.length).toBeLessThan(40000);
    const back = docFrom(text)!;
    expect(volume(back, ids[0])).toBeCloseTo(volume(doc, ids[0]), 3);
    expect(() => ungroup(structuredClone(doc), ids[0])).toThrow(/cannot be split/);
  });

  it('follows the body when that changes, and only then is made again', () => {
    const { doc } = make([EGG, SCALES], { N: 8, eye: 5 });
    const same = buildProgram(doc, engine, 'm', { vars: { other: 3 } });
    expect(same.made.map((m) => m.changed)).toEqual([false, false]);
    const detail = buildProgram(doc, engine, 'm', { vars: { eye: 7 } });
    expect(detail.made.map((m) => m.changed)).toEqual([false, true]);
    const fat = buildProgram(doc, engine, 'm', { parts: [{ ref: 'egg', size: [100, 100, 120] }] });
    expect(fat.made.map((m) => m.changed)).toEqual([true, true]);
    const b = skin(doc, fat.made[0].ids[0]);
    expect(places(doc, fat.made[1].ids[0]).every((q) => gap(b, [q[0], q[1], q[2]]) < 0.6)).toBe(true);
  });

  it('cuts dimples, joins studs on, and lies on a part of the same group', () => {
    const { doc, rep } = make([
      { ref: 'golf', shape: 'sphere', diameter: 42, at: [0, 0, 21], cut: [{ shape: 'surface_pattern', scatter: 60, detail: { shape: 'sphere', diameter: 5, at: [0, 0, 1.6] } }] },
      { ref: 'plate', shape: 'box', size: [40, 24, 8], at: [100, 0, 4], add: [{ shape: 'surface_pattern', side: 'top', spacing: 8, detail: { shape: 'cylinder', diameter: 5, height: 2, at: [0, 0, 1] } }] },
      { ref: 'tower', at: [200, 0, 0], parts: [{ ref: 'wall', shape: 'cylinder', diameter: 50, height: 60, at: [0, 0, 30] }, { ref: 'bricks', shape: 'surface_pattern', on: 'wall', spacing: [14, 6], stagger: true, detail: { shape: 'box', size: ['across-1', 'along-1', 2], at: [0, 0, 1] } }] },
    ]);
    expect(rep.errors).toEqual([]); expect(rep.warnings).toEqual([]);
    const ball = (4 / 3) * Math.PI * 21 ** 3;
    expect(volume(doc, rep.made[0].ids[0])).toBeLessThan(0.996 * ball); expect(volume(doc, rep.made[0].ids[0])).toBeGreaterThan(0.93 * ball);
    expect((volume(doc, rep.made[1].ids[0]) - 40 * 24 * 8) / (15 * Math.PI * 2.5 ** 2 * 2)).toBeCloseTo(1, 1);
    // the wall, and its bricks on it
    const s = engine.worldSolid(doc, rep.made[2].ids[1])!, b = s.boundingBox(); s.delete();
    expect(b.max[0]).toBeCloseTo(227, 0); expect(b.min[0]).toBeCloseTo(173, 0);
  });

  it('keeps tall details their own shape on a thin stem, leaned as asked', () => {
    const { doc, rep } = make([
      { ref: 'stem', shape: 'cylinder', diameter: 16, height: 60, at: [0, 0, 30] },
      { ref: 'leaves', shape: 'surface_pattern', on: 'stem', span: [20, 50], rows: 3, spacing: [12, 9], row_size: [0.5, 1, 1.5], row_tilt: [0, 45, 90], detail: { shape: 'box', size: [10, 1, 60], at: [0, 0, 30] } },
    ]);
    const s = engine.worldSolid(doc, rep.made[1].ids[0])!, b = s.boundingBox(); s.delete();
    expect(rep.errors).toEqual([]);
    // the last row stands straight up, 90 long, from about 45
    expect(b.max[2]).toBeGreaterThan(125); expect(b.max[2]).toBeLessThan(140);
    // the first goes straight out, 30 long; the middle one at a slant, 60 long
    expect(b.max[0]).toBeGreaterThan(38); expect(b.max[0]).toBeLessThan(56);
  });

  it('says what is wrong in words', () => {
    const say = (p: PartSpec) => { try { return make([EGG, { ref: 'p', shape: 'surface_pattern', on: 'egg', detail: { shape: 'sphere', diameter: 3 }, ...p }]).rep.errors.join(); } catch (e) { return (e as Error).message; } };
    expect(say({ on: 'nothing' })).toMatch(/no part "nothing" before it/);
    expect(say({ detail: null })).toMatch(/detail/);
    expect(say({ tilts: 3 })).toMatch(/has no "tilts"/);
    expect(say({ detail: { shape: 'box', size: ['wide', 2, 2] } })).toMatch(/wide is not one of/);
    expect(say({ side: 'up' })).toMatch(/side must be/);
  });

  it('lets picture tuning turn only the size and lean of its rows', () => {
    const part: PartSpec = { ref: 'l', shape: 'surface_pattern', on: 'egg', rows: 4, span: [10, 40], row_size: [0.5, 1.5], row_tilt: [20, 70], detail: { shape: 'sphere', diameter: 3 } };
    const knobs = knobsOf(part, 'l', [], 'l', { size: 300, share: 0.4, vars: {} });
    expect(knobs.map((k) => k.name)).toEqual(['l.row_size[0]', 'l.row_size[1]', 'l.row_tilt[0]', 'l.row_tilt[1]']);
    expect(knobs[0].lo).toBeCloseTo(0.3); expect(knobs[0].hi).toBeCloseTo(0.7);
  });
});
