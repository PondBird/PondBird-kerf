/** Circuits as part of a design: saved with it, put into it, kept in step with it, and running in Simulate. */
import { beforeAll, describe, expect, it } from 'vitest';
import { executeTool } from '../src/ai/tools';
import type { ToolContext } from '../src/ai/toolkit';
import { addPart as addCircuitPart } from '../src/circuit/model';
import { makePcb } from '../src/circuit/pcb';
import { bodiesOf, circuitOf, missing, placeCircuit, takeOut } from '../src/circuit/placed';
import { CircuitSession } from '../src/circuit/session';
import { STARTERS } from '../src/circuit/starters';
import { addPart, createDoc, deleteNodes, duplicate, getNode, nothingIn } from '../src/core/doc';
import { docFile, docFrom, docFromFile, docText } from '../src/core/doc-text';
import { addJointsTo } from '../src/core/jointing';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { Store } from '../src/core/store';
import type { Doc } from '../src/core/types';
import { robotCarDoc } from '../src/robot-car';

let engine: GeometryEngine;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); });
const starter = (id: string) => STARTERS.find((s) => s.id === id)!.make();
const sessionOf = (doc: Doc) => { const store = new Store(doc); return { store, session: new CircuitSession({ store, tryApply: (l, f) => store.apply(l, f), emit: () => {} }) }; };
const motion = async (doc: Doc, input: object) => { const o = await executeTool({ store: new Store(doc), engine, capture: () => '', focus: () => {} } as unknown as ToolContext, 'test_motion', input); return JSON.parse(String(o.content)); };

describe('circuits in a design', () => {
  it('are saved with it, whole, and count as work that must not be thrown away', () => {
    const doc = createDoc('Lamp'); expect(nothingIn(doc)).toBe(true);
    doc.circuits = starter('blink'); expect(nothingIn(doc)).toBe(false);
    makePcb(doc.circuits[0]); placeCircuit(doc, engine, doc.circuits[0].id, 'board');
    for (const back of [docFrom(docText(doc))!, docFromFile(docFile(doc))!]) { expect(back.circuits).toEqual(doc.circuits); expect(bodiesOf(back, back.circuits![0])).toHaveLength(1); }
    // a file with nonsense in it is opened without the nonsense
    const bad = JSON.parse(docText(doc)); bad.circuits = [{ id: 7 }, null, bad.circuits?.[0]].filter((x) => x !== undefined);
    expect(() => docFrom(JSON.stringify(bad))).not.toThrow();
  });

  it('go in as they were built, or as a board, every kind of circuit', () => {
    for (const s of STARTERS) for (const as of ['circuit', 'board'] as const) {
      const doc = createDoc(); doc.circuits = s.make();
      for (const c of doc.circuits) {
        if (as === 'board') makePcb(c);
        const ids = placeCircuit(doc, engine, c.id, as);
        expect(ids.length, `${c.name} ${as}`).toBeGreaterThan(0); expect(missing(doc, c), `${c.name} ${as}`).toEqual([]);
        for (const id of ids) { const b = engine.worldSolid(doc, id)!.boundingBox(); expect(b.min[2], getNode(doc, id).name).toBeGreaterThan(-0.05); expect(b.max[0] - b.min[0]).toBeGreaterThan(5); }
      }
    }
  });

  it('change in the design when the circuit does, and leave it when they are taken out', () => {
    const { store, session } = sessionOf(createDoc()); store.apply('Add', (d) => { d.circuits = starter('blink'); makePcb(d.circuits[0]); placeCircuit(d, engine, d.circuits[0].id, 'board'); });
    const board = store.doc.circuits![0].placed!.body!, parts = () => (getNode(store.doc, board) as { params: { parts?: unknown[] } }).params.parts!.length, was = parts();
    session.edit('Add a buzzer', (c) => { addCircuitPart(c, { type: 'buzzer' }); makePcb(c); });
    expect(parts()).toBe(was + 1);
    store.undo(); expect(parts()).toBe(was);
    // a copy is the same circuit's; deleting the first leaves the rest of the design alone
    store.apply('Copy', (d) => duplicate(d, board, [100, 0, 0])); expect(store.doc.order).toHaveLength(2); expect(circuitOf(store.doc, store.doc.order[1])?.id).toBe(store.doc.circuits![0].id);
    store.apply('Delete', (d) => deleteNodes(d, [board])); expect(store.doc.order).toHaveLength(1);
    store.apply('Take out', (d) => takeOut(d, d.circuits![0])); expect(store.doc.order).toHaveLength(0); expect(store.doc.circuits![0].placed).toBeUndefined();
  });
});

describe('motors of a circuit in a design', () => {
  const two = () => { const doc = createDoc(), c = starter('avoider')[0]; doc.circuits = [c]; makePcb(c); return { doc, c, motors: c.parts.filter((p) => p.type === 'dc-motor').map((p) => p.ref) }; };

  it('can be left out, the rest going in, and be added later', async () => {
    const { doc, c, motors } = two(); expect(motors).toHaveLength(2);
    const ids = placeCircuit(doc, engine, c.id, 'board', {}, motors);
    expect(ids.length).toBeGreaterThan(0); expect(Object.values(doc.nodes).some((n) => n.component)).toBe(false);
    expect(missing(doc, c).sort()).toEqual([...motors].sort()); for (const m of motors) expect(c.parts.find((p) => p.ref === m)).not.toHaveProperty('body');
    expect(docFrom(docText(doc))!.circuits![0].placed!.bodies).toEqual(c.placed!.bodies);
    // its code runs all the same, with those motors only in the circuit
    const ran = await motion(structuredClone(doc), { seconds: 1 }); expect(JSON.stringify(ran.problems)).not.toMatch(/error|undefined/i); expect(Object.values(ran.circuits[0].boards)).toEqual([expect.objectContaining({ state: 'running' })]);
    const more = placeCircuit(doc, engine, c.id, 'board'); expect(more.map((id) => doc.nodes[id].component?.id)).toEqual(['tt-gear-motor', 'tt-gear-motor']); expect(missing(doc, c)).toEqual([]);
  });

  it('stay where they are when the circuit goes from a board to its breadboards', () => {
    const { doc, c, motors } = two(); placeCircuit(doc, engine, c.id, 'board'); const bodies = motors.map((m) => c.parts.find((p) => p.ref === m)!.body!); getNode(doc, bodies[0]).position = [300, 40, 50];
    const boards = () => Object.values(doc.nodes).filter((n) => n.kind === 'part' && n.params.board).length; expect(boards()).toBe(1); const added = placeCircuit(doc, engine, c.id, 'circuit');
    expect(boards()).toBe(0); expect(motors.map((m) => c.parts.find((p) => p.ref === m)!.body)).toEqual(bodies); expect(getNode(doc, bodies[0]).position).toEqual([300, 40, 50]); expect(added.some((id) => doc.nodes[id].component)).toBe(false);
    expect(missing(doc, c)).toEqual([]); takeOut(doc, c); expect(doc.order).toEqual([]);
  });

  it('are no longer the circuit\'s once it has another kind of motor', () => {
    const { doc, c, motors } = two(); placeCircuit(doc, engine, c.id, 'board'); const { store, session } = sessionOf(doc), now = () => store.doc.circuits![0].parts.find((p) => p.ref === motors[0])!, was = now().body!;
    session.edit('Rename', (k) => { k.parts.find((p) => p.ref === motors[0])!.name = 'Left'; }); expect(now().body).toBe(was);
    session.edit('Type', (k) => { k.parts.find((p) => p.ref === motors[0])!.opts.type = '775 motor (12 V)'; });
    expect(now().body).toBeUndefined(); expect(store.doc.nodes[was]).toBeTruthy(); expect(missing(store.doc, store.doc.circuits![0])).toEqual([motors[0]]);
    store.undo(); expect(now().body).toBe(was);
  });
});

describe('the robot car', () => {
  it('drives by its own code, stops for a wall and turns away', async () => {
    const doc = robotCarDoc();
    const free = await motion(structuredClone(doc), { seconds: 2 });
    expect(free.problems).toEqual([]); expect(free.machines).toHaveLength(1);
    expect(free.machines[0].moved_mm[1]).toBeLessThan(-500); expect(Math.abs(free.machines[0].moved_mm[0])).toBeLessThan(60);
    const wall = addPart(doc, { shape: 'box', name: 'Wall', params: { width: 1500, depth: 40, height: 300 }, position: [0, -900, 150], material: 'oak' });
    doc.physics = { gravity: 9.81, floor: true, ...doc.physics, bodies: { ...doc.physics?.bodies, [wall]: { hold: 'fixed' } } };
    const met = await motion(doc, { seconds: 4 }), car = met.machines.find((m: { moved_mm: number[] }) => Math.hypot(...m.moved_mm) > 50);
    expect(car.moved_mm[1]).toBeGreaterThan(-800); expect(car.turned).toMatch(/to its/);
  });

  it('is driven by radio from a controller held in the hand', async () => {
    // the same chassis with the radio robot's electronics, and the controller not in the design at all
    const doc = robotCarDoc(), old = doc.circuits![0], [m1, m2] = ['M1', 'M2'].map((r) => old.parts.find((p) => p.ref === r)!.body!), plate = Object.values(doc.nodes).find((n) => n.name === 'Chassis plate')!.id;
    const at = structuredClone(getNode(doc, old.placed!.body!).position), pack = structuredClone(getNode(doc, old.parts.find((p) => p.type === 'battery')!.body!).position);
    for (const p of old.parts) if (p.body === m1 || p.body === m2) delete p.body;
    takeOut(doc, old); expect(doc.nodes[m1]).toBeTruthy();
    const pair = starter('radio'), pad = pair.find((c) => c.parts.some((p) => p.type === 'joystick'))!, bot = pair.find((c) => c !== pad)!;
    doc.circuits = pair; makePcb(bot); placeCircuit(doc, engine, bot.id, 'board', { M1: m1, M2: m2 });
    const board = getNode(doc, bot.placed!.body!), battery = getNode(doc, bot.parts.find((p) => p.type === 'battery')!.body!);
    board.position = [0, at[1], at[2] + 3]; board.rotation = [0, 0, 90]; battery.position = [0, pack[1] - 6, pack[2]]; battery.rotation = [0, 0, 90];
    expect(addJointsTo(doc, engine, [{ parts: [board.id, battery.id], fixed_to: plate }] as never, false).errors).toEqual([]);
    const stick = pad.parts.find((p) => p.type === 'joystick')!.ref;
    const still = await motion(structuredClone(doc), { seconds: 1.5 });
    expect(Math.hypot(...still.machines[0].moved_mm)).toBeLessThan(25);
    const go = async (y: number) => (await motion(structuredClone(doc), { seconds: 2.5, circuit_controls: [{ at: 0.5, part: `${pad.name}.${stick}`, set: 'y', value: y }] })).machines[0].moved_mm[1] as number;
    const [a, b] = [await go(90), await go(-90)];
    expect(Math.sign(a)).toBe(-Math.sign(b)); expect(Math.min(Math.abs(a), Math.abs(b))).toBeGreaterThan(200);
  });
});
