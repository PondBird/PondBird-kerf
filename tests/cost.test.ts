import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { mountComponent } from '../src/core/mount';
import { checkBody, turnedMake } from '../src/core/dfm';
import { buildProgram } from '../src/core/program';
import { RATES, costCsv, estimateCost, stockSearchUrl, type CostReport } from '../src/core/cost';
import { routeCable } from '../src/core/route';
import { Store } from '../src/core/store';
import { executeTool } from '../src/ai/tools';
import { TEMPLATES } from '../src/templates';
import type { Doc, Vec3 } from '../src/core/types';

beforeAll(async () => {
  await initKernel();
});

const template = (id: string) => TEMPLATES.find((t) => t.id === id)!.build();
const made = (r: CostReport) => r.lines.filter((l) => l.kind === 'made');
const bought = (r: CostReport) => r.lines.filter((l) => l.kind === 'bought');

describe('made parts', () => {
  it('prices a print by filament and printer time, with nothing one-off', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    addPart(doc, { shape: 'box', name: 'Cover', material: 'pla', params: { width: 40, depth: 30, height: 10, edge_radius: 1 }, position: [0, 0, 5] });
    const one = estimateCost(doc, engine, 1);
    const [line] = made(one);
    expect(line.how).toBe('3D printed in PLA');
    expect(line.setup).toBe(0);
    expect(line.unit).toBeGreaterThan(1);
    expect(line.unit).toBeLessThan(10);
    expect(line.detail).toMatch(/g of filament at \$22\/kg, about .* on the printer at \$4\/h/);
    // printing has no setup to share, but a big batch keeps the printer busy for longer
    const many = estimateCost(doc, engine, 1000);
    expect(many.perUnit).toBeCloseTo(one.perUnit, 6);
    expect(many.lead.days).toBeGreaterThan(one.lead.days);
    engine.dispose();
  });

  it('shares programming and a setup per side across a CNC batch', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const id = addPart(doc, { shape: 'box', name: 'Block', material: 'aluminum_6061', params: { width: 60, depth: 40, height: 20, edge_radius: 3 }, position: [0, 0, 10] });
    const dfm = (x: string) => checkBody(doc, engine, x);
    const sides = Math.max(1, dfm(id)!.setups?.length ?? 1);
    const one = estimateCost(doc, engine, 1, { dfm });
    const [line] = made(one);
    expect(line.how).toBe('Machined from Aluminium 6061-T6');
    expect(line.setup).toBe(RATES.cncProgram + RATES.cncSetup * sides);
    const hundred = estimateCost(doc, engine, 100, { dfm });
    expect(one.perUnit - hundred.perUnit).toBeCloseTo(line.setup * 0.99, 6);
    expect(hundred.batch).toBeCloseTo(hundred.perUnit * 100, 6);
    engine.dispose();
  });

  it('saws a plain rod from bar instead of milling it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    addPart(doc, { shape: 'cylinder', name: 'Pin', material: 'steel_1018', params: { diameter: 6, height: 40 }, position: [0, 0, 20] });
    const [line] = made(estimateCost(doc, engine, 1));
    expect(line.how).toBe('Cut from round bar, Mild steel 1018');
    expect(line.setup).toBe(RATES.sawSetup);
    engine.dispose();
  });

  it('notes a block that is mostly machined away', () => {
    const doc = template('motor-mount');
    const engine = new GeometryEngine();
    const r = estimateCost(doc, engine, 1);
    expect(r.notes.some((n) => /^Motor mount: \d+ % of its block ends up as chips/.test(n))).toBe(true);
    expect(r.co2.material).toBeGreaterThan(r.co2.making);
    engine.dispose();
  });
});

describe('a few of a part that is usually moulded', () => {
  const wheel = (doc: Doc, name: string, at: Vec3, material = 'rubber', rotation: Vec3 = [0, 0, 0]) => {
    const tyre = addPart(doc, { shape: 'cylinder', name, material, params: { diameter: 120, height: 30 }, position: at, rotation });
    return combine(doc, 'subtract', tyre, [addPart(doc, { shape: 'cylinder', name: 'Bore', params: { diameter: 20, height: 40 }, position: at, rotation })], name);
  };
  const robot = () => { const doc = createDoc(); return { doc, engine: new GeometryEngine(), ids: [wheel(doc, 'Wheel', [-90, 0, 60], 'rubber', [0, 90, 0]), wheel(doc, 'Wheel 2', [90, 0, 60], 'rubber', [0, -90, 35])] }; };

  it('casts two rubber wheels by hand in one printed mould, not in two metal ones', () => {
    const { doc, engine, ids } = robot();
    const one = estimateCost(doc, engine, 1), lines = made(one);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ name: 'Wheel', qty: 2, ids });
    expect(lines[0].how).toMatch(/^Cast by hand in a printed mould, Rubber/);
    expect(lines[0].detail).toMatch(/Injection moulding, with an? \$[\d,]+ mould, costs less from about [\d,]+ pieces$/);
    expect(one.perUnit).toBeGreaterThan(40);
    expect(one.perUnit).toBeLessThan(200);
    expect(one.co2.total).toBeLessThan(15);
    expect(one.lead.days).toBeLessThan(7);
    // two wheels each: past the number it names, the metal mould is used, once for both
    const even = Number(/about ([\d,]+) pieces/.exec(lines[0].detail)![1].replace(',', ''));
    const before = made(estimateCost(doc, engine, Math.floor(0.45 * even)))[0], after = made(estimateCost(doc, engine, Math.ceil(0.55 * even)))[0];
    expect(before.how).toMatch(/^Cast by hand in \d+ printed moulds/);
    expect(after.how).toMatch(/^Injection moulded/);
    expect(after.setup).toBeGreaterThan(5000);
    expect(after.setup).toBeLessThan(10000);
    engine.dispose();
  });

  it('keeps the metal mould when it was asked for, and turning the mould does not ask for one', () => {
    const { doc, engine, ids } = robot();
    for (const id of ids) doc.nodes[id].make = turnedMake(doc, id, '+x');
    expect(made(estimateCost(doc, engine, 1))[0].how).toMatch(/^Cast/);
    // asked for one of the two, it makes them both
    doc.nodes[ids[1]].make = { process: 'mould' };
    const r = estimateCost(doc, engine, 1), [line] = made(r);
    expect(line).toMatchObject({ qty: 2, ids });
    expect(line.how).toMatch(/^Injection moulded/);
    expect(r.setup).toBe(line.setup);
    expect(r.notes.join(' ')).toMatch(/Wheel: the one-off mould \(\$[\d,]+\) is most of its cost at 2 pieces/);
    engine.dispose();
  });
});

describe('parts of the same shape', () => {
  it('are one line with one setup, by name where the names differ', () => {
    const doc = createDoc(), engine = new GeometryEngine();
    const block = (name: string, at: Vec3, rotation: Vec3 = [0, 0, 0], height = 20) => addPart(doc, { shape: 'box', name, material: 'aluminum_6061', params: { width: 60, depth: 40, height, edge_radius: 3 }, position: at, rotation });
    const a = block('Left block', [0, 0, 10]), b = block('Right block', [100, 0, 20], [90, 0, 0]);
    block('Thicker block', [200, 0, 11], [0, 0, 0], 22);
    const r = estimateCost(doc, engine, 1), [both, other] = made(r);
    expect(made(r)).toHaveLength(2);
    expect(both).toMatchObject({ name: 'Left block / Right block', qty: 2, ids: [a, b] });
    expect(other).toMatchObject({ name: 'Thicker block', qty: 1 });
    expect(r.setup).toBe(both.setup + other.setup);
    expect(r.perUnit).toBeCloseTo(2 * both.unit + other.unit + r.setup, 6);
    engine.dispose();
  });

  it('are found in a mirrored pair, unless one is left-handed', () => {
    const doc = createDoc(), engine = new GeometryEngine();
    const { errors } = buildProgram(doc, engine, 'Pair', { parts: [
      { ref: 'lamp', name: 'Lamp', shape: 'cylinder', diameter: 30, axis: 'y', span: [0, 12], at: [60, 0, 50], mirror: 'x', material: 'aluminum_6061' },
      { ref: 'arm', name: 'Arm', shape: 'box', from: [40, 0, 0], to: [100, 10, 10], mirror: 'x', material: 'aluminum_6061', add: [{ shape: 'box', from: [40, 0, 0], to: [50, 40, 10] }, { shape: 'box', from: [40, 0, 0], to: [50, 10, 25] }] },
    ] } as never);
    expect(errors).toEqual([]);
    const lines = made(estimateCost(doc, engine, 1));
    expect(lines.map((l) => [l.name, l.qty])).toEqual([['Lamp', 2], ['Arm', 1], ['Arm, mirrored', 1]]);
    expect(new Set(lines.map((l) => l.key)).size).toBe(3);
    engine.dispose();
  });
});

describe('bought parts', () => {
  it('groups identical components and screws, with price breaks', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', name: 'Plate', material: 'aluminum_6061', params: { width: 120, depth: 80, height: 4 }, position: [0, 0, 18] });
    const motor = insertComponent(doc, 'nema-17');
    mountComponent(doc, engine, motor, { body: plate, point: [0, 0, 20], normal: [0, 0, 1] });
    insertComponent(doc, 'battery');
    insertComponent(doc, 'battery');
    const one = estimateCost(doc, engine, 1);
    const cells = bought(one).find((l) => l.key.startsWith('comp:battery'))!;
    expect(cells.qty).toBe(2);
    expect(cells.ids).toHaveLength(2);
    expect(cells.search).toBeTruthy();
    // every screw, washer and nut the mount added is on a hardware line
    const hardware = doc.order.filter((id) => doc.nodes[id].hardware);
    expect(hardware.length).toBeGreaterThan(0);
    const hwLines = bought(one).filter((l) => l.key.startsWith('hw:'));
    expect(hwLines.flatMap((l) => l.ids).sort()).toEqual([...hardware].sort());
    expect(hwLines.reduce((s, l) => s + l.qty, 0)).toBe(hardware.reduce((s, id) => s + doc.nodes[id].hardware!.count, 0));
    const hundred = estimateCost(doc, engine, 100);
    const cells100 = bought(hundred).find((l) => l.key.startsWith('comp:battery'))!;
    expect(cells100.unit).toBeCloseTo(cells.unit * 0.65, 6);
    expect(cells100.detail).toMatch(/each for one, .* each at 100/);
    engine.dispose();
  });

  it('costs routed wires by length, one line per cable type', () => {
    const doc = template('gear-drive');
    const engine = new GeometryEngine();
    engine.evaluate(doc);
    const motor = doc.order.find((id) => doc.nodes[id].component?.id === 'dc-motor-130')!;
    const cell = doc.order.find((id) => doc.nodes[id].component?.id === 'battery')!;
    routeCable(doc, engine, { from: cell, to: motor, cable: 'wire-22' });
    const cables = doc.order.filter((id) => doc.nodes[id].route);
    expect(cables.length).toBeGreaterThan(0);
    const r = estimateCost(doc, engine, 1);
    const wire = r.lines.find((l) => l.how === 'Cut to length')!;
    expect(wire.ids.sort()).toEqual([...cables].sort());
    expect(wire.qty).toBe(cables.length);
    expect(wire.detail).toMatch(/mm in all at \$0\.20\/m, with terminals/);
    expect(r.lines.filter((l) => l.how === 'Cut to length')).toHaveLength(1);
    engine.dispose();
  });
});

describe('the report', () => {
  it('adds up, and a bigger batch costs less each', () => {
    const doc = template('gear-drive');
    const engine = new GeometryEngine();
    const r = estimateCost(doc, engine, 10);
    const sum = r.lines.reduce((s, l) => s + l.unit * l.qty + l.setup / r.quantity, 0);
    expect(r.perUnit).toBeCloseTo(sum, 6);
    expect(r.co2.total).toBeCloseTo(r.co2.material + r.co2.making + r.co2.bought, 9);
    expect(r.lead.days).toBe(Math.max(...r.lines.map((l) => l.lead)));
    const each = [1, 10, 100, 1000].map((q) => estimateCost(doc, engine, q).perUnit);
    for (let i = 1; i < each.length; i++) expect(each[i]).toBeLessThan(each[i - 1]);
    engine.dispose();
  });

  it('writes a parts list as CSV', () => {
    const doc = template('gear-drive');
    const engine = new GeometryEngine();
    const r = estimateCost(doc, engine, 100);
    const rows = costCsv(r).trimEnd().split('\n');
    expect(rows[0]).toMatch(/^Item,Made or bought,How,Qty per assembly,Unit cost \(USD\)/);
    expect(rows).toHaveLength(1 + r.lines.length + 1 + 5);
    // a field with a comma is quoted
    expect(rows.find((x) => x.startsWith('Base plate,'))).toMatch(/^Base plate,made,3D printed in PLA,1,[\d.]+,0,[\d.]+,[\d.]+,[\d.]+,\d+,"[^"]+, about/);
    expect(rows).toContain('Batch size,100');
    expect(rows.some((x) => x.includes(stockSearchUrl('130 DC motor')))).toBe(true);
    engine.dispose();
  });

  it('links to a stock search', () => {
    expect(stockSearchUrl('130 DC motor')).toBe('https://octopart.com/search?q=130%20DC%20motor');
    expect(stockSearchUrl('M3 x 8 & nut')).toBe('https://octopart.com/search?q=M3%20x%208%20%26%20nut');
  });
});

describe('assistant tool', () => {
  it('estimates at a batch size and opens the panel at the nearest one', async () => {
    const store = new Store();
    const engine = new GeometryEngine();
    const shown: number[] = [];
    const ctx = {
      store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')),
      showCost: (q: number) => { shown.push(q); },
    };
    const empty = await executeTool(ctx, 'estimate_cost', {});
    expect(empty.summary).toMatch(/nothing to cost/);
    store.apply('Add', (d) => addPart(d, { shape: 'box', name: 'Bracket', material: 'aluminum_6061', params: { width: 50, depth: 30, height: 12, edge_radius: 2 }, position: [0, 0, 6] }));
    const res = await executeTool(ctx, 'estimate_cost', { quantity: 30, show: true });
    expect(res.isError).toBe(false);
    const data = JSON.parse(res.content as string);
    expect(data.quantity).toBe(30);
    expect(Object.keys(data.usd_each_at)).toEqual(['1', '10', '100', '1000']);
    expect(data.usd_each_at['1']).toBeGreaterThan(data.usd_each_at['1000']);
    expect(data.lines[0]).toMatchObject({ name: 'Bracket', made_or_bought: 'made', how: 'Machined from Aluminium 6061-T6' });
    expect(data.usd_batch).toBeCloseTo(data.usd_each * 30, 0);
    expect(shown).toEqual([10]);
    expect(res.summary).toMatch(/^About \$[\d.,]+ each in a batch of 30/);
    await executeTool(ctx, 'estimate_cost', { quantity: 400 });
    expect(shown).toEqual([10]);
    engine.dispose();
  });
});
