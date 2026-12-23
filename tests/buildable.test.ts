import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { createDoc, getNode } from '../src/core/doc';
import { buildProgram, type ModelChange } from '../src/core/program';
import { CHAINS, chainCentres, pitchRadius } from '../src/core/chain';
import { checkBuild, isMachine } from '../src/core/clashes';
import { rebuildComponent } from '../src/core/mount';
import { estimateCost } from '../src/core/cost';
import { checkBody, makeOf } from '../src/core/dfm';
import { SYSTEM_PROMPT, buildPrompt } from '../src/ai/prompt';
import { KART } from '../src/kart';

beforeAll(async () => { await initKernel(); });

const make = (ch: unknown) => {
  const doc = createDoc(), engine = new GeometryEngine();
  const report = buildProgram(doc, engine, 'm', ch as ModelChange);
  return { doc, engine, report, check: () => checkBuild(doc, engine, doc.order, { ms: 60000 }), id: (ref: string, i = 0) => doc.models!.m.made[ref].ids[i] };
};
/** An engine on a plate, driving a sprocket on an axle in two bearings. */
const drive = (over: { parts?: unknown[]; plate?: object; bore?: string; clutch?: string; swap?: Record<string, object> } = {}) => ({
  vars: { ey: 353.5, ez: 218, ay: 600, az: 147.5 },
  parts: [
    { ref: 'engine', component: 'petrol-engine', options: { size: '212 cc' }, at: [-60, 'ey', 'ez'], axis: 'x' },
    { ref: 'clutch', component: 'centrifugal-clutch', at: [50, 'ey', 'ez'], axis: over.clutch ?? '-x' },
    { ref: 'axle', component: 'keyed-shaft', options: { diameter: '1 in', length: 700 }, at: [0, 'ay', 'az'], axis: 'x' },
    { ref: 'axle_sprocket', component: 'sprocket', options: { chain: '#35', teeth: 60, bore: over.bore ?? '1 in' }, at: [50, 'ay', 'az'], axis: 'x' },
    { ref: 'chain', shape: 'belt', around: ['clutch', 'axle_sprocket'] },
    { ref: 'bearings', component: 'pillow-block', options: { bore: '1 in' }, at: [270, 'ay', 'az'], axis: 'x', mirror: 'x' },
    { ref: 'frame', shape: 'box', from: [-300, 200, 60], to: [300, 460, 80], material: 'steel', add: [{ shape: 'box', from: [250, 440, 60], to: [300, 700, 80] }, { shape: 'box', from: [-300, 440, 60], to: [-250, 700, 80] }] },
    { ref: 'engine_plate', shape: 'box', from: [-136, 'ey-104', 80], to: [12, 'ey+104', 112], material: 'steel', cut: [{ shape: 'bolt_holes', of: 'engine', slot: 20 }], ...over.plate },
    { ref: 'bearing_plates', shape: 'box', from: [250, 525, 80], to: [290, 675, 111], mirror: 'x', material: 'steel', cut: [{ shape: 'bolt_holes', of: 'bearings' }] },
    ...(over.parts ?? []),
  ],
  joints: [{ part: 'axle', turns_on: 'frame' }, { part: 'axle_sprocket', fixed_to: 'axle' }, { part: 'clutch', turns_on: 'engine' }],
});

describe('roller chain', () => {
  it('has the pitch and size of the standard, and closes with a whole, even number of links', () => {
    expect(CHAINS['#35'].pitch).toBeCloseTo(9.525, 3);
    expect(CHAINS['#40'].pitch).toBeCloseTo(12.7, 3);
    expect(2 * pitchRadius('#35', 60)).toBeCloseTo(9.525 / Math.sin(Math.PI / 60), 6);
    const { links, centres } = chainCentres('#35', 12, 60, 256);
    expect(links % 2).toBe(0);
    // the usual formula for the length of a chain, in links
    const c = centres / 9.525;
    expect(2 * c + 36 + (48 / (2 * Math.PI)) ** 2 / c).toBeCloseTo(links, 1);
  });

  it('is drawn round two sprockets, and says how far apart they should be', () => {
    const { report, doc, id, engine } = make(drive());
    expect(report.errors).toEqual([]);
    expect(report.notes.join(' ')).toMatch(/92 links of #35 roller chain.*256\.37 mm apart, as drawn/);
    expect(engine.worldSolid(doc, id('chain'))!.volume()).toBeGreaterThan(5000);
    expect(doc.links![0]).toMatchObject({ kind: 'chain', ratio: 0.2 });
  });

  it('does not go round sprockets of different chains, or things with no teeth', () => {
    const two = (second: object) => make({ parts: [
      { ref: 'a', component: 'sprocket', options: { chain: '#35', teeth: 12, bore: '5/8 in' }, at: [0, 0, 100], axis: 'x' },
      { ref: 'b', at: [0, 200, 100], axis: 'x', ...second }, { ref: 'c', shape: 'belt', around: ['a', 'b'] }] }).report.errors.join(' ');
    expect(two({ component: 'sprocket', options: { chain: '#40', teeth: 30, bore: '1 in' } })).toMatch(/#35.*#40|#40.*#35/);
    expect(two({ shape: 'cylinder', diameter: 80, span: [-5, 5] })).toMatch(/sprocket/);
  });
});

describe('real parts in build_model', () => {
  it('drives with the pull of the engine itself', () => {
    const { doc, id } = make(drive());
    const j = doc.joints!.find((x) => x.parts.includes(id('clutch')))!;
    expect(j.drive).toMatchObject({ mode: 'run', speed: 3850, motor: { torque: 12.4, power: 4300 } });
    expect(doc.nodes[id('engine')].kg! + [1, 2, 3, 4].reduce((s, i) => s + doc.nodes[id('engine', i)].kg!, 0)).toBeCloseTo(16, 5);
  });

  it('drills the plate for the component bolted to it', () => {
    const plain = make(drive({ plate: { cut: [] } })), holes = make(drive());
    const v = (m: ReturnType<typeof make>) => m.engine.worldSolid(m.doc, m.id('engine_plate'))!.volume();
    // four 9 mm slots, 20 mm longer than wide, through 32 mm
    expect(v(plain) - v(holes)).toBeCloseTo(4 * 32 * (Math.PI * 4.5 ** 2 + 20 * 9), -3);
    const late = drive(); late.parts.push(late.parts.shift()!);
    expect(make(late).report.errors.join(' ')).toMatch(/list the component before the plate/);
  });

  it('refuses options and sizes nobody sells', () => {
    const bad = (p: object) => make({ parts: [{ ref: 'x', ...p }, { ref: 'y', shape: 'box', size: [5, 5, 5] }] }).report.errors.join(' ');
    expect(bad({ component: 'petrol-engine', options: { size: '700 cc' } })).toMatch(/212 cc/);
    expect(bad({ component: 'flux-capacitor' })).toMatch(/petrol-engine/);
    expect(bad({ component: 'sprocket', options: { chain: '#35', teeth: 9, bore: '1 in' } })).toMatch(/too small for a 1 in bore/);
    expect(bad({ component: 'sprocket', teeth: 60 })).toMatch(/goes inside "options"/);
  });

  it('changes an engine drawn as several bodies for a bigger one, and what it drives with it', () => {
    const { doc, engine, id } = make(drive());
    const before = doc.order.length, e = id('engine'), was = engine.worldSolid(doc, e)!.volume();
    rebuildComponent(doc, engine, e, { size: '390 cc' });
    expect(doc.order).toHaveLength(before);
    expect(getNode(doc, e).component!.options.size).toBe('390 cc');
    expect(new GeometryEngine().worldSolid(doc, e)!.volume()).toBeGreaterThan(1.5 * was);
    expect(doc.joints!.find((x) => x.parts.includes(id('clutch')))!.drive).toMatchObject({ motor: { torque: 26.5 } });
  });
});

describe('whether it can be built', () => {
  it('finds nothing wrong with a drive that is right', () => {
    const c = make(drive()).check();
    expect(c.clashes.map((x) => x.text)).toEqual([]);
    expect(c.problems).toEqual([]);
  });

  it('finds a floor that the sprocket cuts through as it turns', () => {
    const c = make(drive({ parts: [{ ref: 'floor', name: 'Floor pan', shape: 'box', from: [-240, 455, 84], to: [240, 650, 88], material: 'aluminium' }] })).check();
    expect(c.clashes.some((x) => /Axle sprocket passes through Floor pan as it moves/.test(x.text))).toBe(true);
  });

  it('finds what only hits when something turns', () => {
    const { check } = make({
      parts: [{ ref: 'post', shape: 'cylinder', diameter: 20, from: [0, 0, 0], to: [0, 0, 100], material: 'steel' }, { ref: 'arm', shape: 'box', from: [-10, -10, 100], to: [200, 10, 110] }, { ref: 'base', shape: 'box', from: [-250, -250, -10], to: [250, 250, 0] }, { ref: 'stop', name: 'Stop', shape: 'box', from: [-10, 120, 0], to: [10, 140, 105] }],
      joints: [{ part: 'arm', turns_on: 'base', axis: 'z', at: [0, 0, 100], rpm: 20 }],
    });
    const hit = check().clashes.find((x) => /Stop/.test(x.text))!;
    expect(hit.when).toMatch(/turned/);
    // the post it turns on is not in its way
    expect(check().clashes).toHaveLength(1);
  });

  it('finds wrong shafts, a missing clutch and an engine with nothing to bolt to', () => {
    expect(make(drive({ bore: '1-1/4 in' })).check().problems.join(' ')).toMatch(/1-1\/4 in/);
    expect(make(drive({ plate: { cut: [] } })).check().problems.join(' ')).toMatch(/bolt/);
    const bare = drive() as { parts: { ref: string }[] };
    bare.parts = bare.parts.map((p) => (p.ref === 'clutch' ? { ref: 'clutch', component: 'sprocket', options: { chain: '#35', teeth: 15, bore: '3/4 in' }, at: [45, 'ey', 'ez'], axis: '-x' } as never : p));
    expect(make(bare).check().problems.join(' ')).toMatch(/clutch/);
  });

  it('finds what is held by nothing', () => {
    const c = make(drive({ parts: [{ ref: 'lamp', name: 'Lamp', shape: 'box', size: [30, 30, 30], at: [-280, 225, 140] }] })).check();
    expect(c.problems.join(' ')).toMatch(/Lamp is held by nothing/);
  });

  it('finds nothing wrong with the starter go-kart, and prices it as parts to buy and make', { timeout: 60000 }, () => {
    const { report, check, doc, engine } = make(KART);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    const c = check();
    expect(c.clashes.map((x) => x.text)).toEqual([]);
    expect(c.problems).toEqual([]);
    expect(isMachine(doc, doc.order)).toBe(true);
    const cost = estimateCost(doc, engine, 1);
    const bought = cost.lines.filter((l) => l.kind === 'bought').map((l) => l.name);
    expect(bought).toEqual(expect.arrayContaining(['212 cc petrol engine', '#35 roller chain, 92 links', '60-tooth #35 sprocket, 1 in bore']));
    expect(cost.lines.filter((l) => /silencer|fuel tank|air cleaner/i.test(l.name))).toEqual([]);
    // a welded frame is not milled out of a 300 kg block
    expect(cost.lines.find((l) => l.name === 'Frame')!.how).toMatch(/^Bent tube/);
    expect(cost.perUnit).toBeGreaterThan(800);
    expect(cost.perUnit).toBeLessThan(3000);
    expect(doc.order.flatMap((id) => checkBody(doc, engine, id)?.issues.filter((i) => i.severity === 'error').map((i) => `${doc.nodes[id].name}: ${i.title}`) ?? [])).toEqual([]);
  });
});

describe('metal parts made from stock', () => {
  const how = (part: object) => {
    const { doc, engine, id, report } = make({ parts: [{ ref: 'p', ...part }] });
    expect(report.errors).toEqual([]);
    return { process: makeOf(doc, id('p')).process, line: estimateCost(doc, engine, 1).lines[0], doc, engine, id: id('p') };
  };

  it('cuts, bends and welds tube, brackets and steel plate', () => {
    const tube = how({ shape: 'pipe', path: [[0, 0, 0], [500, 0, 0], [500, 400, 0]], diameter: 25, wall: 2, corners: 'bend', material: 'steel' });
    expect(tube.process).toBe('fab');
    expect(tube.line.detail).toMatch(/1 cut, 1 bend/);
    expect(tube.line.unit + tube.line.setup).toBeLessThan(40);
    expect(checkBody(tube.doc, tube.engine, tube.id)!.issues.map((i) => i.rule)).toEqual(['tube-stock']);
    const bracket = how({ shape: 'box', from: [0, 0, 0], to: [80, 60, 6], material: 'steel', add: [{ shape: 'box', from: [0, 0, 0], to: [6, 60, 70] }], cut: [{ shape: 'cylinder', diameter: 9, from: [50, 30, -5], to: [50, 30, 20] }] });
    expect(bracket.process).toBe('fab');
    expect(bracket.line.detail).toMatch(/2 cuts, 1 hole, 1 weld/);
  });

  it('still mills a block, and does as it is told', () => {
    const block = how({ shape: 'box', from: [0, 0, 0], to: [80, 60, 40], material: 'aluminium', cut: [{ shape: 'box', from: [10, 10, 10], to: [70, 50, 50] }] });
    expect(block.process).toBe('cnc');
    block.doc.nodes[block.id].make = { process: 'fab' };
    expect(makeOf(block.doc, block.id).process).toBe('fab');
    expect(estimateCost(block.doc, block.engine, 1).lines[0].how).toMatch(/Aluminium/);
  });
});

describe('what the assistant is told', () => {
  it('to use real parts and not to stop while something clashes', () => {
    for (const text of [SYSTEM_PROMPT, buildPrompt('sample')]) {
      expect(text).toContain('# Everything you build must be buildable');
      expect(text).toContain('petrol-engine');
      expect(text).toContain('bolt_holes');
      expect(text).toContain('cannot_be_built');
      expect(text).not.toContain('6,500 with 6,000 watts');
    }
  });
});
