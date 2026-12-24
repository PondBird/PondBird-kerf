import { beforeAll, describe, expect, it } from 'vitest';
import { executeTool } from '../src/ai/tools';
import { bentSheet, faceSide, neutralDepth, sheetOf, turnAt, withAngle, withBend, withoutBend, withRun, withSide } from '../src/core/bends';
import { buildSheet } from '../src/core/build';
import { bendsThrough, fitCorners } from '../src/core/curves';
import { addPart, createDoc, normalizeParams, updateNode } from '../src/core/doc';
import { applyDfmFix, checkBody, makeOf } from '../src/core/dfm';
import { GeometryEngine, initKernel, pipeSolid } from '../src/core/kernel';
import { buildProgram } from '../src/core/program';
import { Store } from '../src/core/store';
import type { Doc, Vec2, Vec3 } from '../src/core/types';

let engine: GeometryEngine;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); });

const L: Vec2[] = [[0, 0], [60, 0], [60, 40]];

describe('bent sheet', () => {
  it('has round bends about one middle: r inside and r + t outside', () => {
    const s = bentSheet(L, 3, 'left', [5]);
    expect(s.problem).toBeNull();
    const b = s.bends[0];
    expect(b).toMatchObject({ corner: 1, left: true, radius: 5 });
    expect(b.angle).toBeCloseTo(90, 6);
    // the line is the outside, so the middle is 8 mm in from both sides
    expect(b.centre[0]).toBeCloseTo(52, 6);
    expect(b.centre[1]).toBeCloseTo(8, 6);
    // every point round the bend is on one of its two arcs
    const round = s.outline.filter(([x, y]) => x > 52.01 && y < 7.99);
    expect(round.length).toBeGreaterThan(20);
    for (const [x, y] of round) {
      const d = Math.hypot(x - 52, y - 8);
      expect(Math.min(Math.abs(d - 5), Math.abs(d - 8))).toBeLessThan(1e-6);
    }
    // drawn along the outside, its sides are the lengths drawn
    expect(s.sides[0]).toBeCloseTo(60, 6);
    expect(s.sides[1]).toBeCloseTo(40, 6);
    // straights of 52 and 32, and a quarter turn at the neutral axis
    expect(s.flat).toBeCloseTo(84 + (Math.PI / 2) * (5 + neutralDepth(5, 3)), 6);
  });

  it('measures its sides to the outside whichever side of the line it is on', () => {
    // on the other side of the line the drawn corner is on the inside, 3 mm short of the outside
    expect(bentSheet(L, 3, 'right', [5]).sides.map((x) => +x.toFixed(6))).toEqual([63, 43]);
    expect(bentSheet(L, 3, 'middle', [5]).sides.map((x) => +x.toFixed(6))).toEqual([61.5, 41.5]);
    const z = bentSheet([[0, 0], [40, 0], [40, 30], [80, 30]], 2, 'left', [2, 2]);
    expect(z.bends.map((b) => b.left)).toEqual([true, false]);
    expect(z.sides.map((x) => +x.toFixed(6))).toEqual([40, 32, 42]);
  });

  it('is a solid of the right size, as wide as asked', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'sheet', params: { line: L, thickness: 3, width: 40, bend_radius: 5, side: 'left' } });
    const solid = engine.localSolid(doc, id)!;
    const area = (52 + 32) * 3 + (Math.PI / 4) * (64 - 25);
    expect(solid.volume()).toBeGreaterThan(area * 40 * 0.998);
    expect(solid.volume()).toBeLessThan(area * 40 * 1.0005);
    const b = solid.boundingBox();
    expect(b.min.map((x) => Math.round(x * 1e4) / 1e4 + 0)).toEqual([0, 0, -20]);
    expect(b.max.map((x) => Math.round(x * 1e4) / 1e4)).toEqual([60, 40, 20]);
    expect(solid.genus()).toBe(0);
  });

  it('keeps a radius for each bend, and one for all when they are the same', () => {
    const line: Vec2[] = [[0, 0], [40, 0], [40, 30], [80, 30]];
    expect(normalizeParams('sheet', { line, thickness: 2, width: 20, bend_radius: 3, bend_radii: [2, 6] })).toMatchObject({ bend_radius: 3, bend_radii: [2, 6] });
    const same = normalizeParams('sheet', { line, thickness: 2, width: 20, bend_radius: 3, bend_radii: [4, 4] });
    expect(same.bend_radius).toBe(4);
    expect(same.bend_radii).toBeUndefined();
    // one radius set for the bends is for all of them
    const doc = createDoc();
    const id = addPart(doc, { shape: 'sheet', params: { line, thickness: 2, width: 20, bend_radii: [2, 6] } });
    updateNode(doc, id, { params: { bend_radius: 5 } });
    expect((doc.nodes[id] as { params: object }).params).toMatchObject({ bend_radius: 5 });
    expect((doc.nodes[id] as { params: { bend_radii?: number[] } }).params.bend_radii).toBeUndefined();
  });

  it('leaves out points in the middle of a straight side, with their radii', () => {
    const p = normalizeParams('sheet', { line: [[0, 0], [20, 0], [60, 0], [60, 40]], thickness: 3, width: 40, bend_radii: [9, 5] });
    expect(p.line).toEqual(L);
    expect(p.bend_radius).toBe(5);
  });

  it('says why a bend does not fit, and the radius that would', () => {
    expect(() => normalizeParams('sheet', { line: [[0, 0], [60, 0], [60, 10]], thickness: 3, width: 40, bend_radius: 12 })).toThrow('Side 2 is too short for its bend. Make it longer, or the inside radius 7 mm or less.');
    expect(() => normalizeParams('sheet', { line: [[0, 0], [60, 0], [60, 10]], thickness: 3, width: 40, bend_radius: 7 })).not.toThrow();
    expect(() => normalizeParams('sheet', { line: [[0, 0], [60, 0], [60, 2]], thickness: 3, width: 40, bend_radius: 0 })).toThrow(/too short to bend in 3 mm sheet/);
    // bent right round into its own first side
    expect(() => normalizeParams('sheet', { line: [[0, 0], [60, 0], [60, 20], [30, 20], [30, -20]], thickness: 2, width: 40, bend_radius: 2 })).toThrow(/runs into itself/);
    expect(sheetOf({ line: [[0, 0], [60, 0], [60, 10]], thickness: 3, bend_radius: 2 }).bends[0].most).toBeCloseTo(7, 6);
  });

  it('keeps the metal its length: neutral axis half way in a gentle bend, nearer the inside in a tight one', () => {
    expect(neutralDepth(30, 3)).toBeCloseTo(1.5, 6);
    expect(neutralDepth(3, 3)).toBeCloseTo(0.975, 6);
    expect(neutralDepth(0, 3)).toBeCloseTo(0.75, 6);
  });

  it('changes the length of one side, measured to the outside', () => {
    const p = { line: L, thickness: 3, bend_radius: 5, side: 'right' as const };
    const next = withSide(L, sheetOf(p), 1, 50);
    expect(sheetOf({ ...p, line: next }).sides.map((x) => +x.toFixed(6))).toEqual([63, 50]);
  });
});

describe('bending a line', () => {
  const pts: Vec3[] = [[0, 0, 0], [30, 0, 0], [100, 0, 0]];
  it('swings one end and keeps the lengths', () => {
    const tail = withAngle(pts, 1, 90, [0, 0, 1]);
    expect(tail[0]).toEqual([0, 0, 0]);
    expect(tail[2][0]).toBeCloseTo(30, 9);
    expect(tail[2][1]).toBeCloseTo(70, 9);
    expect(turnAt(tail, 1).angle).toBeCloseTo(90, 9);
    // the other way, and with the other end
    expect(withAngle(pts, 1, -90, [0, 0, 1])[2][1]).toBeCloseTo(-70, 9);
    const head = withAngle(pts, 1, 90, [0, 0, 1], 'head');
    expect(head[2]).toEqual([100, 0, 0]);
    expect(head[0][1]).toBeCloseTo(30, 9);
    expect(turnAt(head, 1).axis![2]).toBeCloseTo(1, 9);
    // an angle on a line already bent is measured from flat
    const again = withAngle(tail, 1, 30, [0, 0, 1]);
    expect(turnAt(again, 1).angle).toBeCloseTo(30, 9);
  });
  it('adds a bend, straightens one, and changes a run', () => {
    const line = withBend({ pts: [[0, 0, 0], [100, 0, 0]], radii: [] }, 0, [40, 0, 0], 6);
    expect(line).toEqual({ pts: [[0, 0, 0], [40, 0, 0], [100, 0, 0]], radii: [6] });
    const bent = { pts: withAngle(line.pts, 1, 60, [0, 0, 1]), radii: line.radii };
    const flat = withoutBend(bent, 1);
    expect(flat.radii).toEqual([]);
    expect(flat.pts).toHaveLength(2);
    expect(Math.hypot(flat.pts[1][0] - flat.pts[0][0], flat.pts[1][1] - flat.pts[0][1])).toBeCloseTo(100, 6);
    expect(withRun([[0, 0, 0], [10, 0, 0], [10, 10, 0]], 0, 25)).toEqual([[0, 0, 0], [25, 0, 0], [25, 10, 0]]);
  });
});

describe('pipe with a radius for each bend', () => {
  const path: Vec3[] = [[0, 0, 0], [80, 0, 0], [80, 60, 0], [140, 60, 0]];
  it('follows each radius', () => {
    const { corners } = fitCorners(path, [10, 30]);
    expect(corners.map((c) => +c.radius.toFixed(6))).toEqual([10, 30]);
    const line = bendsThrough(path, [10, 30]);
    expect(line.tightest).toBeCloseTo(10, 6);
    // the run between them has room for both when they share it
    expect(fitCorners(path, [10, 60]).corners[1].radius).toBeLessThan(60);
    const p = normalizeParams('pipe', { path, diameter: 10, wall: 0, corners: 'bend', bend_radius: 15, bend_radii: [10, 30] });
    expect(p.bend_radii).toEqual([10, 30]);
    const two = pipeSolid(p).volume(), one = pipeSolid({ ...p, bend_radii: undefined, bend_radius: 10 }).volume();
    // a wider bend cuts the corner by more
    expect(two).toBeLessThan(one);
    expect(() => normalizeParams('pipe', { path, diameter: 10, wall: 0, corners: 'bend', bend_radii: [10, 3] })).toThrow(/Bend 2 is too tight/);
    // only bends have a radius
    expect(normalizeParams('pipe', { path, diameter: 10, wall: 0, corners: 'smooth', bend_radii: [10, 30] }).bend_radii).toBeUndefined();
  });
});

describe('making a bent sheet', () => {
  it('is cut flat and bent, with the flat size to cut', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'sheet', params: { line: L, thickness: 3, width: 40, bend_radius: 5, side: 'left' } });
    expect(doc.nodes[id].material).toBe('steel_1018');
    expect(makeOf(doc, id).process).toBe('fab');
    const r = checkBody(doc, engine, id)!;
    expect(r.issues.map((i) => [i.rule, i.severity])).toEqual([['sheet-stock', 'info']]);
    expect(r.issues[0].title).toBe('Bent from 3 mm sheet, 93.6 × 40 mm flat');
  });
  it('warns about a bend tighter than the metal takes, and puts it right', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'sheet', material: 'aluminum_6061', params: { line: L, thickness: 3, width: 40, bend_radius: 5, side: 'left' } });
    const tight = checkBody(doc, engine, id)!.issues.find((i) => i.rule === 'tight-bend')!;
    expect(tight.severity).toBe('warning');
    applyDfmFix(doc, tight.fix!);
    expect((doc.nodes[id] as { params: { bend_radius: number } }).params.bend_radius).toBe(9);
    expect(checkBody(doc, engine, id)!.issues.some((i) => i.rule === 'tight-bend')).toBe(false);
  });
  it('warns about a side too short to hold', () => {
    const doc = createDoc();
    const id = addPart(doc, { shape: 'sheet', params: { line: [[0, 0], [60, 0], [60, 10]], thickness: 3, width: 40, bend_radius: 3, side: 'left' } });
    expect(checkBody(doc, engine, id)!.issues.find((i) => i.rule === 'short-side')?.detail).toContain('Side 2 is 10 mm long');
  });
});

describe('making and changing bent parts', () => {
  const setup = () => {
    const store = new Store();
    const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')) };
    return { store, ctx };
  };
  const box = (doc: Doc, id: string) => { const s = engine.worldSolid(doc, id)!; const b = s.boundingBox(); const v = s.volume(); s.delete(); const r = (x: number) => Math.round(x * 100) / 100 + 0; return { min: [...b.min].map(r), max: [...b.max].map(r), v }; };

  it('raises a drawn line from the face it is on, with its origin in the middle', () => {
    const doc = createDoc();
    const got = buildSheet(doc, { origin: [10, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0], line: L, thickness: 3, width: 20, side: faceSide(L, 'outside'), radii: [5], mode: 'add' });
    const b = box(doc, got.id);
    expect(b.min).toEqual([10, 0, 5]);
    expect(b.max).toEqual([70, 40, 25]);
    expect(doc.nodes[got.id].position).toEqual([40, 20, 15]);
  });

  it('cuts a bent slot into the part it is drawn on', () => {
    const doc = createDoc();
    const plate = addPart(doc, { shape: 'box', params: { width: 100, depth: 80, height: 10 } });
    const got = buildSheet(doc, { origin: [-30, -20, 5], normal: [0, 0, 1], xAxis: [1, 0, 0], line: L, thickness: 3, width: 4, side: 'left', radii: [5], mode: 'cut', body: plate });
    const area = engine.localSolid(doc, got.id)!.volume() / 4.5;
    expect(box(doc, got.body!).v).toBeCloseTo(80000 - 4 * area, 1);
  });

  it('refuses a bend that has no room, saying so', () => {
    const doc = createDoc();
    expect(() => buildSheet(doc, { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0], line: L, thickness: 3, width: 20, side: 'left', radii: [60], mode: 'add' })).toThrow(/radius/i);
  });

  it('finds the side that puts the line on the outside, middle or inside of the first bend', () => {
    const right = L.map(([x, y]) => [x, -y] as Vec2);
    expect([faceSide(L, 'outside'), faceSide(L, 'inside'), faceSide(L, 'middle')]).toEqual(['left', 'right', 'middle']);
    expect([faceSide(right, 'outside'), faceSide(right, 'inside')]).toEqual(['right', 'left']);
  });

  it('is made by the assistant from the outside sizes, on any plane, with a radius for each bend', () => {
    const doc = createDoc();
    const rep = buildProgram(doc, engine, 'bracket', {
      vars: { W: 60, H: 40, t: 3 },
      parts: [
        { ref: 'l', shape: 'sheet', plane: 'front', line: [[0, 'H'], [0, 0], ['W', 0]], span: [-15, 15], thickness: 't', bend_radius: 5 },
        { ref: 'z', shape: 'bent_sheet', plane: 'top', line: [[0, 100], [40, 100], [40, 130], [80, 130]], span: [0, 20], thickness: 2, bend_radii: [2, 6] },
        { ref: 'rod', shape: 'pipe', path: [[0, 0, 100], [50, 0, 100], [50, 50, 100], [90, 50, 100]], diameter: 6, corners: 'bend', bend_radii: [10, 15] },
      ],
    });
    expect(rep.errors).toEqual([]);
    const l = rep.made[0].ids[0], z = doc.nodes[rep.made[1].ids[0]], rod = doc.nodes[rep.made[2].ids[0]];
    expect(box(doc, l).min).toEqual([0, -15, 0]);
    expect(box(doc, l).max).toEqual([60, 15, 40]);
    expect(z).toMatchObject({ shape: 'sheet', material: 'steel_1018', params: { bend_radii: [2, 6], side: 'left', width: 20 } });
    expect(rod).toMatchObject({ shape: 'pipe', params: { corners: 'bend', bend_radii: [10, 15] } });
  });

  it('tells the assistant its sides and the flat length, and takes new radii', async () => {
    const { store, ctx } = setup();
    const made = await executeTool(ctx, 'create_part', { shape: 'sheet', params: { line: L, thickness: 3, width: 40, bend_radius: 5 }, name: 'Bracket' });
    expect(made.isError).toBeFalsy();
    expect(made.content).toMatch(/"sides_mm":\[60,40\]/);
    expect(made.content).toMatch(/"flat_length_mm":93\.6/);
    const id = Object.keys(store.doc.nodes)[0];
    const next = await executeTool(ctx, 'update_part', { id, params: { bend_radius: 8 } });
    expect(next.isError).toBeFalsy();
    expect(store.doc.nodes[id]).toMatchObject({ params: { bend_radius: 8 } });
  });
});
