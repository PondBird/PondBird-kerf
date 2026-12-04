import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine, kernel } from '../src/core/kernel';
import { addPart, createDoc, combine } from '../src/core/doc';
import { layoutPlates, orientBody, plateParts, plateSolid } from '../src/core/print/layout';
import { slice, sliceOptions } from '../src/core/print/slicer';
import { toGcode } from '../src/core/print/gcode';
import { preparePrint, plateGcode } from '../src/core/print/job';
import { DEFAULT_PRINT, filamentOf, printerOf } from '../src/core/print/printers';
import { toPlate3MF } from '../src/core/export';
import { Store } from '../src/core/store';
import { executeTool } from '../src/ai/tools';
import { insertComponent } from '../src/core/components';

beforeAll(async () => { await initKernel(); });

describe('laying parts out for printing', () => {
  it('lays a tag flat, and an L bracket on its back', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const tag = addPart(doc, { shape: 'box', params: { width: 50, depth: 20, height: 4 }, rotation: [90, 0, 0], position: [0, 0, 10] });
    const o = orientBody(doc, engine, tag, 'best')!;
    expect(o.size[2]).toBeCloseTo(4, 3);
    expect(o.how).toMatch(/front|back/);
    const asIs = orientBody(doc, engine, tag, 'as-is')!;
    expect(asIs.size[2]).toBeCloseTo(20, 3);
    // an L standing up: its two legs 40 long, 6 thick, 20 wide
    const l = addPart(doc, { shape: 'extrude', params: { points: [[0, 0], [40, 0], [40, 6], [6, 6], [6, 40], [0, 40]], height: 20 }, rotation: [90, 0, 0], position: [100, 0, 0] });
    const ol = orientBody(doc, engine, l, 'best')!;
    expect(ol.support).toBeLessThan(1);
    expect(ol.size[2]).toBeCloseTo(20, 3);
    engine.dispose();
  });

  it('packs copies onto plates, and says what does not fit', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const box = addPart(doc, { shape: 'box', params: { width: 60, depth: 40, height: 10 } });
    const mini = printerOf('bambu-a1-mini');
    const one = layoutPlates(doc, engine, [{ id: box, copies: 4, orient: 'best' }], mini);
    expect(one.plates).toHaveLength(1);
    const rects = one.plates[0].map((p) => [p.x, p.y, p.x + p.size[0], p.y + p.size[1]]);
    for (const r of rects) {
      expect(r[0]).toBeGreaterThanOrEqual(0);
      expect(r[2]).toBeLessThanOrEqual(180);
      expect(r[3]).toBeLessThanOrEqual(180);
    }
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      expect(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]).toBe(true);
    }
    const many = layoutPlates(doc, engine, [{ id: box, copies: 12, orient: 'best' }], mini);
    expect(many.plates.length).toBeGreaterThan(1);
    expect(many.plates.flat()).toHaveLength(12);
    const bar = addPart(doc, { shape: 'box', params: { width: 230, depth: 10, height: 10 } });
    const big = layoutPlates(doc, engine, [{ id: bar, copies: 1, orient: 'best' }], mini);
    expect(big.tooBig).toHaveLength(1);
    expect(big.notes[0]).toMatch(/more than the Bambu Lab A1 mini builds/);
    const mk4 = layoutPlates(doc, engine, [{ id: bar, copies: 1, orient: 'best' }], printerOf('prusa-mk4'));
    expect(mk4.tooBig).toHaveLength(0);
    // the solid really sits on the plate where the layout says
    const s = plateSolid(doc, engine, mk4.plates[0])!;
    const bb = s.boundingBox();
    expect(bb.min[2]).toBeCloseTo(0, 4);
    expect(bb.min[0]).toBeCloseTo(mk4.plates[0][0].x, 3);
    s.delete();
    engine.dispose();
  });
});

describe('slicing', () => {
  it('slices a 20 mm cube into walls, skins and infill, with sensible filament and time', async () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const cube = addPart(doc, { shape: 'box', params: { width: 20, depth: 20, height: 20 } });
    const job = await preparePrint(doc, engine, [{ id: cube, copies: 1, orient: 'best' }], { ...DEFAULT_PRINT, printer: 'prusa-mk4' });
    const layers = job.plates[0].layers;
    expect(layers).toHaveLength(100);
    expect(layers[0].z).toBeCloseTo(0.2, 6);
    expect(layers.at(-1)!.z).toBeCloseTo(20, 4);
    const kinds = (i: number) => new Set(layers[i].paths.map((p) => p.kind));
    expect(kinds(0)).toEqual(new Set(['skirt', 'inner', 'outer', 'solid']));
    expect(kinds(50)).toEqual(new Set(['inner', 'outer', 'infill']));
    expect(kinds(99).has('solid')).toBe(true);
    expect(kinds(50).has('solid')).toBe(false);
    // two walls round one island
    expect(layers[50].paths.filter((p) => p.kind === 'outer')).toHaveLength(1);
    expect(layers[50].paths.filter((p) => p.kind === 'inner')).toHaveLength(1);
    const { grams, seconds } = job.total;
    expect(grams).toBeGreaterThan(2.5);
    expect(grams).toBeLessThan(5.5);
    expect(seconds).toBeGreaterThan(8 * 60);
    expect(seconds).toBeLessThan(60 * 60);
    const gcode = plateGcode(job, 0, 'cube');
    expect(gcode).toMatch(/^; generated by Kerf for Prusa MK4/);
    expect(gcode).toMatch(/M104 S210/);
    expect(gcode).toMatch(/;LAYER:99/);
    expect(gcode).toMatch(/M84\n$/);
    expect(gcode).toMatch(/;TIME:\d+/);
    expect(gcode).not.toMatch(/NaN|undefined/);
    engine.dispose();
  });

  it('supports an overhang when asked, and only then', async () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const post = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 20 }, position: [0, 0, 10] });
    const slab = addPart(doc, { shape: 'box', params: { width: 40, depth: 10, height: 4 }, position: [0, 0, 22] });
    const tee = combine(doc, 'union', post, [slab], 'Tee');
    const P = printerOf('ender-3');
    const plate = layoutPlates(doc, engine, [{ id: tee, copies: 1, orient: 'as-is' }], P).plates[0];
    const solid = plateSolid(doc, engine, plate)!;
    const so = sliceOptions({ layer: 0.2, nozzle: 0.4, walls: 2, infill: 0.2, supports: true, adhesion: 'brim' });
    const withS = await slice(solid, so);
    const at = (ls: typeof withS, z: number) => ls.find((l) => Math.abs(l.z - z) < 0.11)!;
    expect(at(withS, 10).paths.some((p) => p.kind === 'support')).toBe(true);
    expect(withS[0].paths.filter((p) => p.kind === 'brim').length).toBeGreaterThan(5);
    const noS = await slice(solid, { ...so, supports: false });
    expect(noS.some((l) => l.paths.some((p) => p.kind === 'support'))).toBe(false);
    solid.delete();
    const job = await preparePrint(doc, engine, [{ id: tee, copies: 1, orient: 'as-is' }], { ...DEFAULT_PRINT, printer: 'ender-3', supports: 'none' }, { layoutOnly: true });
    expect(job.warnings.join(' ')).toMatch(/supports are off/);
    const klipper = toGcode(withS.slice(0, 3), { printer: printerOf('voron-350'), filament: filamentOf('abs'), settings: DEFAULT_PRINT, lineWidth: 0.42, title: 't', text: true }).gcode;
    expect(klipper).toMatch(/PRINT_START BED=100 EXTRUDER=250/);
    expect(klipper).toMatch(/PRINT_END/);
    engine.dispose();
  });

  it('turns the T upside down by itself so it needs no support, and writes the plate as 3MF', async () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const post = addPart(doc, { shape: 'box', params: { width: 10, depth: 10, height: 20 }, position: [0, 0, 10] });
    const slab = addPart(doc, { shape: 'box', params: { width: 40, depth: 10, height: 4 }, position: [0, 0, 22] });
    const tee = combine(doc, 'union', post, [slab], 'Tee');
    const lay = layoutPlates(doc, engine, [{ id: tee, copies: 2, orient: 'best' }], printerOf('bambu-a1'));
    const p = lay.plates[0][0];
    expect(p.support).toBeLessThan(1);
    const parts = plateParts(doc, engine, lay.plates[0]);
    expect(parts.map((x) => x.name)).toEqual(['Tee', 'Tee (2)']);
    const blob = toPlate3MF('Tees', parts);
    for (const x of parts) x.solid.delete();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    expect(text).toMatch(/<item objectid="2"\/>/);
    expect(text).toMatch(/Tee \(2\)/);
    expect(kernel()).toBeTruthy();
    engine.dispose();
  });
});

describe('the prepare_print assistant tool', () => {
  it('prints the plastic parts on the chosen printer, leaves the motor out, and opens the print window', async () => {
    const store = new Store();
    const engine = new GeometryEngine();
    let shown: unknown = null;
    const ctx = {
      store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')),
      showPrint: (settings: unknown, items: unknown) => { shown = { settings, items }; },
    };
    const bracket = store.apply('Add', (d) => addPart(d, { shape: 'box', name: 'Bracket', material: 'pla', params: { width: 40, depth: 20, height: 5 } }));
    store.apply('Add', (d) => insertComponent(d, 'dc-motor-130', {}, { position: [80, 0, 0] }));
    const res = await executeTool(ctx, 'prepare_print', { printer: 'prusa-mini', copies: 2, infill: 0.25 });
    expect(res.isError, res.content as string).toBe(false);
    expect(res.summary).toMatch(/2 parts on 1 plate of the Prusa MINI\+: about .* and \d+ g of PLA/);
    const d = JSON.parse(res.content as string);
    expect(d.plates[0].parts.map((p: { name: string }) => p.name)).toEqual(['Bracket', 'Bracket (2)']);
    expect(d.plates[0].parts[0].id).toBe(bracket);
    expect(d.total.filament_g).toBeGreaterThan(5);
    expect(d.total.minutes).toBeGreaterThan(10);
    expect(d.settings.infill).toBe(0.25);
    expect(shown).toBeTruthy();
    const tooBig = store.apply('Add', (d) => addPart(d, { shape: 'box', name: 'Long bar', material: 'pla', params: { width: 300, depth: 10, height: 10 }, position: [0, 80, 5] }));
    const big = await executeTool(ctx, 'prepare_print', { ids: [tooBig], printer: 'prusa-mini', show: false });
    const b = JSON.parse(big.content as string);
    expect(b.too_big[0].name).toBe('Long bar');
    expect(b.warnings.join(' ')).toMatch(/Long bar/);
    engine.dispose();
  });
});
