import { beforeAll, describe, expect, it } from 'vitest';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { combine, createDoc } from '../src/core/doc';
import { axesFor, project } from '../src/ai/camera';
import { buildProgram, looseBodies, resolvePart, resolveVars } from '../src/core/program';
import type { Doc, SeenFrom, Vec2, Vec3 } from '../src/core/types';

let engine: GeometryEngine;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); });
const box = (doc: Doc, id: string) => { const s = engine.worldSolid(doc, id)!; const b = s.boundingBox(); const v = s.volume(); s.delete(); return { min: [...b.min].map((x) => Math.round(x * 100) / 100), max: [...b.max].map((x) => Math.round(x * 100) / 100), v }; };

describe('model programs', () => {
  it('works out named sizes, expressions and repeats', () => {
    expect(resolveVars({ W: 40, H: 'W/2 + t', t: 3 })).toEqual({ W: 40, H: 23, t: 3 });
    expect(() => resolveVars({ A: 'B', B: 'A' })).toThrow(/itself/);
    const list = resolvePart({ shape: 'box', name: 'Key {i+1}', repeat: { i: 2, x: [0, 12, 30] }, at: ['x', '20*cos(i*90)', 'H'] }, { H: 5 }, {});
    expect(list).toHaveLength(6);
    expect(list[4]).toMatchObject({ name: 'Key 2', at: [12, 20 * Math.cos(Math.PI / 2), 5] });
    expect(() => resolvePart({ shape: 'box', width: 'Q' }, {}, {})).toThrow(/Q is not one of the named values/);
  });

  it('builds a table: legs mirrored, a cut, colours, a group turned', () => {
    const doc = createDoc();
    const rep = buildProgram(doc, engine, 'table', {
      vars: { W: 100, D: 60, H: 70, t: 4 },
      parts: [
        { ref: 'top', shape: 'box', from: ['-W/2', '-D/2', 'H-t'], to: ['W/2', 'D/2', 'H'], color: 'brown', cut: [{ shape: 'cylinder', diameter: 10, at: [0, 0], span: ['H-t-1', 'H+1'] }].map((c) => ({ ...c, at: [0, 0, 0] })) },
        { ref: 'legs', shape: 'cylinder', diameter: 5, span: [0, 'H-t'], at: ['W/2-6', 'D/2-6', 0], mirror: ['x', 'y'], color: '#333' },
        { ref: 'feet', parts: [{ shape: 'box', size: [8, 8, 2], at: [0, 0, 1] }, { shape: 'sphere', radius: 2, at: [6, 0, 2] }], at: [0, 100, 0], turn: [0, 0, 90], repeat: 2, name: 'Foot' },
        { ref: 'strut', shape: 'cylinder', diameter: 3, from: [0, 0, 0], to: [30, 0, 30] },
        { ref: 'bad', shape: 'box', widht: 3 },
      ],
    });
    expect(rep.errors).toEqual([expect.stringMatching(/bad: box has no "widht"/)]);
    expect(rep.warnings).toEqual([]);
    const top = box(doc, rep.made[0].ids[0]);
    expect(top.min).toEqual([-50, -30, 66]);
    expect(top.v).toBeCloseTo(100 * 60 * 4 - Math.PI * 25 * 4, -2);
    const legs = box(doc, rep.made[1].ids[0]);
    expect(legs.min).toEqual([-46.5, -26.5, 0]); expect(legs.max).toEqual([46.5, 26.5, 66]);
    expect(doc.nodes[rep.made[1].ids[0]].color).toBe('#333333');
    // a group repeated twice: two bodies each, the ball now along +y
    expect(rep.made[2].ids).toHaveLength(4);
    expect(box(doc, rep.made[2].ids[1]).min).toEqual([-2, 104, 0]);
    const strut = box(doc, rep.made[3].ids[0]);
    expect(strut.min[0]).toBeCloseTo(-1.06, 1); expect(strut.max[2]).toBeCloseTo(31.06, 1);

    // a size changed rebuilds what uses it, keeping ids; the rest is untouched
    const before = structuredClone(doc.nodes);
    const again = buildProgram(doc, engine, 'table', { vars: { H: 80 } });
    expect(again.made.filter((x) => x.changed).map((x) => x.ref)).toEqual(['top', 'legs']);
    expect(again.made.map((x) => x.ids)).toEqual(rep.made.map((x) => x.ids));
    expect(box(doc, rep.made[0].ids[0]).max[2]).toBe(80);
    expect(doc.nodes[rep.made[3].ids[0]]).toEqual(before[rep.made[3].ids[0]]);
    // only a colour sent: the rest of the part stays
    buildProgram(doc, engine, 'table', { parts: [{ ref: 'top', color: 'red' }] });
    expect(doc.nodes[rep.made[0].ids[0]].color).toBe('#c62828');
    // changed by hand, then rebuilt: it says so
    doc.nodes[rep.made[3].ids[0]].position = [1, 2, 3];
    expect(buildProgram(doc, engine, 'table', { parts: [{ ref: 'strut', diameter: 4 }] }).warnings[0]).toMatch(/changed by hand/);
    buildProgram(doc, engine, 'table', { remove: ['feet'] });
    expect(doc.nodes[rep.made[2].ids[0]]).toBeUndefined();
    expect(doc.order).toHaveLength(3);
  });

  it('cuts the openings a saved outline has, unless told which holes to have', () => {
    const doc = createDoc();
    const plate = { points: [[0, 0], [30, 0], [30, 20], [0, 20]] as [number, number][], holes: [[[5, 5], [10, 5], [10, 10], [5, 10]], [[20, 5], [25, 5], [25, 10], [20, 10]]] as [number, number][][] };
    doc.outlines = { plate, plain: { points: plate.points, holes: [] } };
    const vol = (ref: string) => box(doc, doc.models!.m.made[ref].ids[0]).v;
    const rep = buildProgram(doc, engine, 'm', {
      parts: [
        { ref: 'named', shape: 'extrude', points: '@plate', span: [0, 2] },
        { ref: 'moved', shape: 'extrude', points: { trace: 'plate', scale: 2, move: [100, 0] }, span: [0, 2] },
        { ref: 'whole', shape: 'extrude', points: '@plate', holes: [], span: [0, 2] },
        { ref: 'block', shape: 'box', from: [0, 0, 0], to: [30, 20, 6], cut: [{ shape: 'extrude', points: '@plate', span: [4, 7] }] },
        { ref: 'soft', shape: 'sculpt', items: [{ kind: 'outline', rings: '@plate', depth: 4, puff: 0 }] },
        { ref: 'post', shape: 'loft', sections: [{ z: 0, kind: 'points', points: '@plate' }, { z: 5, kind: 'points', points: '@plate' }] },
      ],
    });
    expect(rep.errors).toEqual([]);
    expect(vol('named')).toBeCloseTo((600 - 50) * 2, 1);
    expect(vol('moved')).toBeCloseTo((600 - 50) * 8, 1);
    expect(vol('whole')).toBeCloseTo(600 * 2, 1);
    expect(vol('block')).toBeCloseTo(600 * 4 + 50 * 2, 1);
    expect(vol('soft')).toBeLessThan((600 - 30) * 4);
    expect(rep.warnings.filter((w) => /post: its outline has 2 openings/.test(w))).toHaveLength(1);
    // another outline without openings takes the old ones away; a colour alone changes neither
    buildProgram(doc, engine, 'm', { parts: [{ ref: 'named', points: '@plain' }, { ref: 'moved', color: 'red' }] });
    expect(vol('named')).toBeCloseTo(600 * 2, 1);
    expect(vol('moved')).toBeCloseTo((600 - 50) * 8, 1);
  });

  it('faces shapes each way, uses saved outlines, and finds loose parts', () => {
    const doc = createDoc();
    doc.outlines = { arch: { points: [[0, 0], [30, 0], [30, 20], [0, 10]], holes: [[[5, 2], [8, 2], [8, 5], [5, 5]]] } };
    const { made } = buildProgram(doc, engine, 'm', {
      parts: [
        { ref: 'f', shape: 'extrude', plane: 'front', points: '@arch', holes: '@arch', span: [-5, 15] },
        { ref: 'r', shape: 'extrude', plane: 'right', points: { trace: 'arch', move: [2, 'S'], scale: 2 }, span: [60, 62] },
        { ref: 'l', shape: 'extrude', plane: 'left', points: '@arch', span: [-62, -60] },
        { ref: 'v', shape: 'revolve', profile: [[5, 0], [5, 10]], axis: 'x', at: [30, 0, 10] },
        { ref: 'e', shape: 'ellipsoid', size: [10, 20, 30], at: [0, 80, 0] },
        { ref: 's', shape: 'sculpt', items: [{ kind: 'outline', rings: '@arch', depth: 6, puff: 1 }], at: [0, 0, 100] },
        { ref: 'p', shape: 'pipe', path: [[0, 0, 50], [0, 0, 60], [10, 0, 60]], corners: 'sharp', diameter: 2, at: [0, 5, 0] },
        { ref: 'w', shape: 'sweep', path: [[0, 40, 0], [0, 60, 0]], section: { kind: 'rect', width: 4, height: 2 } },
      ],
      vars: { S: 3 },
    });
    const b = Object.fromEntries(made.map((x) => [x.ref, box(doc, x.ids[0])]));
    expect(b.f).toMatchObject({ min: [0, -5, 0], max: [30, 15, 20] });
    expect(b.f.v).toBeCloseTo((30 * 15 - 9) * 20, 1);
    expect(b.r).toMatchObject({ min: [60, 2, 3], max: [62, 62, 43] });
    expect(b.l).toMatchObject({ min: [-62, -30, 0], max: [-60, 0, 20] });
    expect(b.v.min[0]).toBe(30); expect(b.v.max[0]).toBe(40);
    expect(b.e.max).toEqual([5, 90, 15]);
    expect(b.e.v).toBeCloseTo((4 / 3) * Math.PI * 5 * 10 * 15, -2);
    expect(b.s.min[2]).toBeGreaterThan(99);
    expect(b.p).toMatchObject({ min: [-1, 4, 50] });
    expect(b.w.min[1]).toBeCloseTo(40, 3);
    const loose = looseBodies(doc, engine, made.flatMap((x) => x.ids), 20);
    expect(loose.length).toBeGreaterThan(3);
    expect(loose.find((x) => x.id === made[1].ids[0])!.gap).toBeGreaterThan(5);
  });

  it('turns a saved outline round its axis', () => {
    const doc = createDoc();
    doc.outlines = { cup: { points: [[0, 0], [20, 0], [20, 30], [0, 30]], holes: [] } };
    const { made, errors } = buildProgram(doc, engine, 'm', { parts: [{ ref: 'a', shape: 'revolve', profile: '@cup' }] });
    expect(errors).toEqual([]);
    expect(box(doc, made[0].ids[0]).v / (Math.PI * 400 * 30)).toBeCloseTo(1, 1);
  });

  it('lays a coloured region on a curved body, from a side or as a picture sees it', () => {
    const doc = createDoc();
    // a camera to the front right and above sees a square on the ball
    const cam = { ...axesFor(30, 20), centre: [0, 0, 0] as Vec3, u: 600, v: 450, s: 5, k: 1 / 400, cx: 600, cy: 450 };
    const ring: Vec2[] = [[560, 410], [640, 410], [640, 490], [560, 490]];
    const seen: SeenFrom = { picture: 1, rings: [ring], ...cam };
    doc.outlines = { patch: { points: [[-8, -8], [8, -8], [8, 8], [-8, 8]], holes: [], seen } };
    const parts = [
      { ref: 'ball', shape: 'sphere', radius: 'R' },
      { ref: 'seen', shape: 'inlay', on: 'ball', outline: '@patch', raise: 0.5, color: 'red' },
      { ref: 'top', shape: 'inlay', on: 'ball', outline: '@patch', side: 'top', raise: 0.5 },
    ];
    const rep = buildProgram(doc, engine, 'm', { vars: { R: 40 }, parts });
    expect(rep.errors).toEqual([]);
    const [, onSeen, top] = rep.made.map((x) => x.ids[0]);
    expect(doc.nodes[onSeen].color).toBe('#c62828');
    // it follows the ball: thin, on its surface, and facing the camera
    const b = box(doc, onSeen), mid = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2) as Vec3;
    expect(b.v).toBeGreaterThan(0.4 * 16 * 16 * 0.5);
    expect(b.v).toBeLessThan(1.3 * 16 * 16 * 0.5);
    const at = project({ ...cam, width: 1200, height: 900 }, mid);
    expect(Math.hypot(at[0] - 600, at[1] - 450)).toBeLessThan(6);
    const t = box(doc, top);
    expect(t.min.slice(0, 2)).toEqual([-8, -8]);
    expect(t.max[2]).toBeCloseTo(40.5, 1);
    expect(t.min[2]).toBeGreaterThan(37);
    // a bigger ball takes both along
    const again = buildProgram(doc, engine, 'm', { vars: { R: 50 } });
    expect(again.errors).toEqual([]);
    expect(again.made.map((x) => x.changed)).toEqual([true, true, true]);
    expect(box(doc, top).max[2]).toBeCloseTo(50.5, 1);
    expect(() => buildProgram(doc, engine, 'm', { parts: [{ ref: 'bad', shape: 'inlay', on: 'nose', outline: '@patch' }] })).toThrow(/no part "nose"/);
  });

  it('leaves out the specks a cut along a surface makes', () => {
    const doc = createDoc();
    const { made } = buildProgram(doc, engine, 'm', { parts: [
      { ref: 'a', shape: 'box', size: [40, 40, 10], at: [0, 0, 5] },
      { ref: 'b', shape: 'box', size: [38, 60, 10], at: [0.95, 0, 5] },
    ] });
    const id = combine(doc, 'subtract', made[0].ids[0], [made[1].ids[0]]);
    // a strip 1.95 wide on one side, and a sliver of 0.05 on the other
    expect(box(doc, id).v).toBeCloseTo(2 * 40 * 10, 3);
    (doc.nodes[id] as { tidy?: boolean }).tidy = true;
    expect(box(doc, id).v).toBeCloseTo(1.95 * 40 * 10, 3);
  });
});
