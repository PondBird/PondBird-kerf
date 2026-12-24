import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc, getNode } from '../src/core/doc';
import { applyDfmFix, checkBody, cornerRadiusFor, type DfmReport } from '../src/core/dfm';
import { TriangleBVH } from '../src/core/bvh';
import type { Doc, Process } from '../src/core/types';
import { Store } from '../src/core/store';
import { executeTool } from '../src/ai/tools';

beforeAll(async () => {
  await initKernel();
});

const rules = (r: DfmReport | null) => r!.issues.map((i) => i.rule);
const issue = (r: DfmReport | null, rule: string) => r!.issues.find((i) => i.rule === rule)!;
function make(doc: Doc, id: string, process: Process, up?: '+z' | '-z' | '+x') {
  getNode(doc, id).make = { process, ...(up ? { up } : {}) };
}

describe('ray casts', () => {
  it('finds hits, inside points and the nearest surface of a box', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = addPart(doc, { shape: 'box', params: { width: 10, depth: 20, height: 4 }, position: [0, 0, 0] });
    const bvh = TriangleBVH.fromSolid(engine.localSolid(doc, id)!);
    expect(bvh.raycast([0, 0, 10], [0, 0, -1])!.t).toBeCloseTo(8);
    expect(bvh.inside([1, 1, 1])).toBe(true);
    expect(bvh.inside([1, 1, 3])).toBe(false);
    expect(bvh.nearest([0, 0, 0])).toBeCloseTo(2);
    expect(bvh.nearest([0, 0, 5])).toBeCloseTo(3);
    const ranges = bvh.insideRanges([0, 0, 0], [1, 0, 0], -20, 20);
    expect(ranges).toHaveLength(1);
    expect(ranges[0][0]).toBeCloseTo(-5);
    expect(ranges[0][1]).toBeCloseTo(5);
    engine.dispose();
  });
});

describe('walls', () => {
  it('flags a wall too thin to print and thickens it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = addPart(doc, { shape: 'box', name: 'Shim', material: 'pla', params: { width: 40, depth: 30, height: 0.6 }, position: [0, 0, 0.3] });
    const r = checkBody(doc, engine, id)!;
    expect(r.process).toBe('print');
    const thin = issue(r, 'thin-wall');
    expect(thin.title).toBe('Wall 0.6 mm thick');
    expect(thin.fix!.change).toBe('Shim: height 0.6 → 0.8 mm');
    applyDfmFix(doc, thin.fix!);
    // the bottom stays on the bed
    expect(getNode(doc, id).position[2]).toBeCloseTo(0.4);
    expect(rules(checkBody(doc, engine, id))).not.toContain('thin-wall');
    engine.dispose();
  });

  it('raises the floor of a pocket rather than growing the block', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const block = addPart(doc, { shape: 'box', name: 'Block', params: { width: 60, depth: 40, height: 10 }, position: [0, 0, 5] });
    const pocket = addPart(doc, { shape: 'box', name: 'Pocket', params: { width: 30, depth: 20, height: 10, corner_radius: 4 }, position: [0, 0, 5.5] });
    const body = combine(doc, 'subtract', block, [pocket]); // floor 0.5 mm thick
    const r = checkBody(doc, engine, body)!;
    expect(r.process).toBe('cnc');
    const thin = issue(r, 'thin-wall');
    expect(thin.title).toBe('Wall 0.5 mm thick');
    expect(thin.fix!.change).toBe('Pocket: height 10 → 9.7 mm');
    applyDfmFix(doc, thin.fix!);
    // positions inside a body are relative to it (the block's centre is at z = 5): the pocket's top stays at 10.5
    expect(getNode(doc, pocket).position[2]).toBeCloseTo(0.65);
    const again = checkBody(doc, engine, body)!;
    expect(rules(again)).not.toContain('thin-wall');
    expect(again.minWall).toBeCloseTo(0.8);
    engine.dispose();
  });

  it('moves a hole away from the edge', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', name: 'Plate', params: { width: 40, depth: 40, height: 5 }, position: [0, 0, 2.5] });
    const hole = addPart(doc, { shape: 'cylinder', name: 'Hole', params: { diameter: 6, height: 7 }, position: [16.5, 0, 2.5] });
    const body = combine(doc, 'subtract', plate, [hole]); // 0.5 mm to the +x edge
    const thin = issue(checkBody(doc, engine, body), 'thin-wall');
    expect(thin.fix!.label).toBe('Move the hole 0.3 mm');
    applyDfmFix(doc, thin.fix!);
    expect(getNode(doc, hole).position[0]).toBeCloseTo(16.2);
    expect(rules(checkBody(doc, engine, body))).not.toContain('thin-wall');
    engine.dispose();
  });

  it('finds thick sections for moulding without mistaking a plate\'s width for its thickness', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', material: 'abs', params: { width: 80, depth: 60, height: 2.5 }, position: [0, 0, 0] });
    make(doc, plate, 'mould');
    expect(rules(checkBody(doc, engine, plate))).not.toContain('thick-wall');
    const block = addPart(doc, { shape: 'box', material: 'abs', params: { width: 30, depth: 30, height: 12 }, position: [100, 0, 0] });
    make(doc, block, 'mould');
    expect(issue(checkBody(doc, engine, block), 'thick-wall').title).toMatch(/^Sections up to 12 mm thick/);
    engine.dispose();
  });
});

describe('machining', () => {
  it('rounds sharp pocket corners and counts setups', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const block = addPart(doc, { shape: 'box', name: 'Block', params: { width: 60, depth: 40, height: 20 }, position: [0, 0, 10] });
    const pocket = addPart(doc, { shape: 'box', name: 'Pocket', params: { width: 30, depth: 20, height: 14 }, position: [0, 0, 15] });
    const body = combine(doc, 'subtract', block, [pocket]); // 12 mm deep
    const r = checkBody(doc, engine, body)!;
    const sharp = issue(r, 'sharp-corner');
    expect(sharp.title).toBe('Pocket: sharp inside corners');
    expect(cornerRadiusFor(12)).toBe(4);
    expect(sharp.fix!.change).toBe('Pocket: corner radius 0 → 4 mm');
    applyDfmFix(doc, sharp.fix!);
    const again = checkBody(doc, engine, body)!;
    expect(again.issues).toEqual([]);
    expect(again.setups!.sort()).toEqual(['+z', '-z']);
    expect(again.summary).toBe('Ready to machine in 2 setups');
    engine.dispose();
  });

  it('leaves alone the corners a cutter makes from an open side', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const cutBy = (size: [number, number, number], position: [number, number, number]) => {
      const block = addPart(doc, { shape: 'box', name: 'Block', params: { width: 60, depth: 40, height: 30 } });
      const cut = addPart(doc, { shape: 'box', name: 'Cut', params: { width: size[0], depth: size[1], height: size[2] }, position });
      return rules(checkBody(doc, engine, combine(doc, 'subtract', block, [cut]))!).includes('sharp-corner');
    };
    // a step along one edge, and a wide slot right through from the front
    expect(cutBy([30, 30, 40], [25, -15, 0])).toBe(false);
    expect(cutBy([20, 30, 40], [0, -15, 0])).toBe(false);
    // a slot too deep for a cutter that fits it, a step that stops on a floor, and a window
    expect(cutBy([4, 30, 40], [0, -15, 0])).toBe(true);
    expect(cutBy([30, 30, 40], [25, -15, 10])).toBe(true);
    expect(cutBy([20, 20, 40], [0, 0, 0])).toBe(true);
    engine.dispose();
  });

  it('rounds the notch of an L-shaped profile', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = addPart(doc, {
      shape: 'extrude', name: 'Bracket',
      params: { points: [[0, 0], [40, 0], [40, 8], [8, 8], [8, 40], [0, 40]], height: 15 }, position: [0, 0, 7.5],
    });
    const sharp = issue(checkBody(doc, engine, id), 'sharp-corner');
    expect(sharp.title).toBe('Bracket: 1 sharp inside corner');
    applyDfmFix(doc, sharp.fix!);
    expect(getNode(doc, id).kind === 'part' && (getNode(doc, id) as { params: { points: unknown[] } }).params.points.length).toBeGreaterThan(8);
    expect(rules(checkBody(doc, engine, id))).not.toContain('sharp-corner');
    engine.dispose();
  });

  it('warns about deep holes and shortens a blind one', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const bar = addPart(doc, { shape: 'box', name: 'Bar', params: { width: 20, depth: 20, height: 100 }, position: [0, 0, 50] });
    const bore = addPart(doc, { shape: 'cylinder', name: 'Bore', params: { diameter: 5, height: 71 }, position: [0, 0, 65.5] });
    const body = combine(doc, 'subtract', bar, [bore]); // blind, 70 mm deep from the top
    const deep = issue(checkBody(doc, engine, body), 'deep-hole');
    expect(deep.title).toBe('Bore: 70 mm deep is 14 × its diameter');
    expect(deep.fix!.label).toBe('Shorten to 50 mm deep');
    applyDfmFix(doc, deep.fix!);
    const b = getNode(doc, bore) as { params: { height: number }; position: number[] };
    expect(b.params.height).toBeCloseTo(51);
    expect(b.position[2] + b.params.height / 2).toBeCloseTo(51); // the open end stays at the top (z = 101; the bar's centre is at 50)
    expect(rules(checkBody(doc, engine, body))).not.toContain('deep-hole');
    engine.dispose();
  });

  it('reports a closed cavity as unreachable', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const block = addPart(doc, { shape: 'box', params: { width: 40, depth: 40, height: 20 }, position: [0, 0, 10] });
    const cavity = addPart(doc, { shape: 'box', params: { width: 20, depth: 20, height: 10 }, position: [0, 0, 10] });
    const body = combine(doc, 'subtract', block, [cavity]);
    const r = checkBody(doc, engine, body)!;
    const un = issue(r, 'unreachable');
    expect(un.severity).toBe('error');
    expect(r.summary).toMatch(/problems? for machining/);
    engine.dispose();
  });
});

describe('printing', () => {
  it('turns a T over so it needs no support', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const post = addPart(doc, { shape: 'box', material: 'petg', params: { width: 10, depth: 10, height: 30 }, position: [0, 0, 15] });
    const top = addPart(doc, { shape: 'box', material: 'petg', params: { width: 50, depth: 30, height: 4 }, position: [0, 0, 32] });
    const body = combine(doc, 'union', post, [top]);
    const r = checkBody(doc, engine, body)!;
    const over = issue(r, 'overhang');
    expect(r.supportArea).toBeGreaterThan(1300);
    expect(over.fix!.label).toBe('Print it top face down');
    applyDfmFix(doc, over.fix!);
    expect(getNode(doc, body).make).toEqual({ process: 'print', up: '-z' });
    const again = checkBody(doc, engine, body)!;
    expect(again.supportArea).toBe(0);
    expect(again.summary).toBe('Ready to print');
    engine.dispose();
  });

  it('says when a part is too big for a printer', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = addPart(doc, { shape: 'box', material: 'pla', params: { width: 300, depth: 20, height: 5 }, position: [0, 0, 2.5] });
    expect(issue(checkBody(doc, engine, id), 'too-big').severity).toBe('error');
    engine.dispose();
  });
});

describe('moulding', () => {
  it('finds a side hole as an undercut and opens the mould along it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const box = addPart(doc, { shape: 'box', material: 'abs', params: { width: 30, depth: 20, height: 3 }, position: [0, 0, 1.5] });
    const rib = addPart(doc, { shape: 'box', material: 'abs', params: { width: 30, depth: 2, height: 12 }, position: [0, 0, 6] });
    const body0 = combine(doc, 'union', box, [rib]);
    const hole = addPart(doc, { shape: 'cylinder', params: { diameter: 1.5, height: 4 }, position: [0, 0, 8], rotation: [90, 0, 0] });
    const body = combine(doc, 'subtract', body0, [hole]);
    make(doc, body, 'mould');
    const r = checkBody(doc, engine, body)!;
    const under = issue(r, 'undercut');
    expect(under).toBeDefined();
    expect(rules(r)).toContain('no-draft');
    expect(under.fix!.label).toBe('Open the mould along Y');
    applyDfmFix(doc, under.fix!);
    expect(rules(checkBody(doc, engine, body))).not.toContain('undercut');
    engine.dispose();
  });

  it('leaves bought parts alone', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 0.2 }, position: [0, 0, 0] });
    getNode(doc, id).hardware = { kind: 'washer', size: 'M3', count: 1 };
    expect(checkBody(doc, engine, id)).toMatchObject({ process: 'none', issues: [], summary: 'Not checked' });
    engine.dispose();
  });
});

describe('assistant tool', () => {
  it('sets the process, checks, and applies a fix by issue id', async () => {
    const store = new Store();
    const engine = new GeometryEngine();
    const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')) };
    const part = store.apply('Add', (d) => addPart(d, { shape: 'box', name: 'Lid', material: 'abs', params: { width: 50, depth: 40, height: 0.6 }, position: [0, 0, 0.3] }));
    const first = await executeTool(ctx, 'check_manufacturing', { process: 'mould' });
    expect(first.isError).toBe(false);
    const data = JSON.parse(first.content as string);
    const lid = data.bodies[0];
    expect(lid).toMatchObject({ id: part, process: 'mould', summary: '2 problems for moulding' });
    const thin = lid.issues.find((i: { title: string }) => /^Wall 0\.6 mm/.test(i.title));
    expect(thin.fix).toBe('Thicken to 1.1 mm: Lid: height 0.6 → 1.1 mm');
    const second = await executeTool(ctx, 'check_manufacturing', { ids: [part], fix: [thin.id] });
    expect(second.summary).toMatch(/^Thicken to 1\.1 mm: Lid: height 0\.6 → 1\.1 mm\. Lid: 1 problem for moulding\.$/);
    expect(JSON.parse(second.content as string).bodies[0].issues.map((i: { title: string }) => i.title)).toEqual([expect.stringMatching(/^No draft/)]);
    engine.dispose();
  });
});
