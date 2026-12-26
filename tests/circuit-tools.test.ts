import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPrompt } from '../src/ai/prompt';
import { executeTool, modelState, toolDefinitions } from '../src/ai/tools';
import { STARTERS } from '../src/circuit/starters';
import { GeometryEngine, initKernel } from '../src/core/kernel';
import { createDoc } from '../src/core/doc';
import { Store } from '../src/core/store';
import type { ToolContext } from '../src/ai/toolkit';

let engine: GeometryEngine;
beforeAll(async () => { await initKernel(); engine = new GeometryEngine(); });
afterAll(() => engine?.dispose?.());
function bench() {
  const store = new Store(createDoc()), shown: string[] = [];
  const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: async () => { throw new Error('no'); }, showCircuit: (_: string, v: string) => shown.push(v), showDesign: () => shown.push('design') } as unknown as ToolContext;
  const call = async (name: string, input: unknown) => { const o = await executeTool(ctx, name, input); const t = typeof o.content === 'string' ? o.content : JSON.stringify(o.content); let said: any = t; try { said = JSON.parse(t); } catch { /* words */ } return { said, isError: o.isError, summary: o.summary }; };
  return { store, ctx, call, shown };
}
const BLINK = `const int LED = 9, BUTTON = 2;
void setup() { pinMode(LED, OUTPUT); pinMode(BUTTON, INPUT_PULLUP); Serial.begin(9600); }
void loop() { bool down = digitalRead(BUTTON) == LOW; digitalWrite(LED, down); if (down) Serial.println("lit"); delay(50); }`;
const LAMP = {
  name: 'Lamp', parts: [{ ref: 'U1', type: 'arduino-nano' }, { ref: 'R1', type: 'resistor', set: { value: 220 } }, { ref: 'D1', type: 'led', set: { color: 'green' } }, { ref: 'S1', type: 'button' }],
  wires: ['U1.D9 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'S1.1 U1.D2', 'S1.2 U1.GND.2'], code: [{ part: 'U1', language: 'arduino', code: BLINK }],
};

describe('circuit tools of the assistant', () => {
  it('builds a circuit in one call, runs it, and says what each part did', async () => {
    const { call, store, shown } = bench();
    const made = await call('build_circuit', LAMP);
    expect(made.isError, JSON.stringify(made.said)).toBe(false);
    expect(made.said.not_done).toBeUndefined();
    expect(made.said.look_at).toBeUndefined();
    expect(store.doc.circuits).toHaveLength(1);
    expect(shown).toEqual(['circuit']);
    const run = await call('run_circuit', { seconds: 2, controls: [{ at: 1, part: 'S1', value: 1 }], watch: ['U1.D9'] });
    const did = run.said.circuits[0];
    expect(did.problems).toEqual([]);
    expect(did.parts.D1).toMatch(/on (4\d|5\d)% of the time, changed 1 time$/);
    expect(did.boards.U1).toMatchObject({ state: 'running' });
    expect(did.boards.U1.serial).toContain('lit');
    expect(did.pins['U1.D9']).toMatch(/^0(\.\d+)? to [45]/);
    expect(modelState(store.doc, engine, [])).toContain('U1.D9 R1.1');
  });

  it('does what it can, lists what it cannot, and finds what is wrong', async () => {
    const { call } = bench();
    const made = await call('build_circuit', { ...LAMP, parts: [...LAMP.parts, { ref: 'Q9', type: 'flux-capacitor' }], wires: ['U1.D9 D1.A', 'D1.K U1.GND', 'U1.D99 S1.1'], code: [{ part: 'U1', code: 'void setup() { pinMode(9, OUTPUT); digitalWrite(9, HIGH) }\nvoid loop() {}' }] });
    expect(made.isError).toBe(false);
    expect(made.said.not_done.join(' ')).toContain('no circuit part "flux-capacitor". The nearest is capacitor');
    expect(made.said.not_done.join(' ')).toContain('no pin D99');
    expect(made.said.look_at.join(' ')).toMatch(/U1 line 1/);
    // a dial's pins have names, and a number could mean either end or the middle
    const dial = await call('build_circuit', { circuit: 'Lamp', parts: [{ ref: 'RV1', type: 'potentiometer' }], wires: ['RV1.W U1.A0', 'RV1.2 U1.5V'] });
    expect(dial.said.not_done).toEqual([expect.stringMatching(/no pin 2\. Its pins: A, W, B/)]);
    const fixed = await call('write_code', { part: 'U1', replace: [{ old: 'digitalWrite(9, HIGH)', new: 'digitalWrite(9, HIGH);' }] });
    expect(fixed.said.errors).toBeUndefined();
    // an LED with no resistor is found out by running it
    const run = await call('run_circuit', { seconds: 2 });
    expect(run.said.circuits[0].problems.join(' ')).toMatch(/D1/);
    expect((await call('write_code', { part: 'D1', code: 'x' })).isError).toBe(true);
    expect((await call('run_circuit', { controls: [{ at: 0, part: 'R1', value: 1 }] })).said).toContain('nothing to press');
  });

  it('keeps a part whose setting makes no sense, and says what it can be', async () => {
    const { call, store } = bench();
    const made = await call('build_circuit', { name: 'Pack', parts: [{ ref: 'BT1', type: 'battery', set: { pack: '7.4 V' } }, { ref: 'D1', type: 'led', set: { color: 'ultraviolet' } }], wires: ['BT1.- D1.K'] });
    expect(store.doc.circuits![0].parts.map((p) => p.ref)).toEqual(expect.arrayContaining(['BT1', 'D1'])); expect(store.doc.circuits![0].wires).toHaveLength(1);
    expect(made.said.not_done.join('\n')).toMatch(/BT1 is in the circuit.*no setting "pack"[^\n]*2 × 18650/); expect(made.said.not_done.join('\n')).toMatch(/D1 is in the circuit.*Red/);
  });

  it('changes a circuit, makes its board, and keeps the board in step', async () => {
    const { call, store } = bench();
    await call('build_circuit', LAMP);
    const pcb = await call('make_pcb', { color: 'blue', width: 90 });
    expect(pcb.summary).toContain('every check passed');
    expect(pcb.said.size_mm[0]).toBe(90);
    const was = structuredClone(store.doc.circuits![0].pcb!.places.U1);
    const more = await call('build_circuit', { circuit: 'Lamp', parts: [{ ref: 'BZ1', type: 'buzzer' }], wires: ['BZ1.+ U1.D3', 'BZ1.- U1.GND'] });
    expect(more.said.not_done).toBeUndefined();
    const c = store.doc.circuits![0];
    expect(c.pcb!.places.BZ1).toBeTruthy();
    expect(c.pcb!.places.U1).toEqual(was);
    expect(c.pcb!.width).toBeGreaterThanOrEqual(90);
    const { checkPcb } = await import('../src/circuit/pcb');
    expect(checkPcb(c).filter((i) => i.serious).map((i) => i.text)).toEqual([]);
    const read = await call('read_circuit', {});
    expect(read.said.nets.join(' ')).toContain('BZ1.+');
    store.undo();
    expect(store.doc.circuits![0].parts.map((p) => p.ref)).not.toContain('BZ1');
  });

  it('finds parts by what they do', async () => {
    const { call } = bench();
    const found = await call('circuit_parts', { search: 'motor driver' });
    expect(found.said.parts.map((p: any) => p.type)).toEqual(expect.arrayContaining(['tb6612', 'l298n']));
    const read = await call('circuit_parts', { types: ['ultrasonic'] });
    expect(read.said.parts[0].pins).toBe('VCC TRIG ECHO GND');
    expect((await call('circuit_parts', {})).said.parts).toContain('arduino-nano');
  });

  it('builds a robot from nothing that drives by its own code and turns away from a wall', async () => {
    const { call, store } = bench(), avoider = STARTERS.find((x) => x.id === 'avoider')!.make()[0];
    const made = await call('build_circuit', { name: 'Robot', parts: avoider.parts.filter((p) => p.type !== 'breadboard').map((p) => ({ ref: p.ref, type: p.type, set: p.opts })), wires: ['U2.PWMA U1.D3', 'U2.AIN1 U1.D4', 'U2.AIN2 U1.D2', 'U2.PWMB U1.D6', 'U2.BIN1 U1.D7', 'U2.BIN2 U1.D8', 'U2.STBY U1.5V', 'U2.VCC U1.5V', 'U2.GND U1.GND', 'U2.VM BT1.+', 'BT1.- U1.GND', 'U1.VIN BT1.+', 'U2.AO1 M1.1', 'U2.AO2 M1.2', 'U2.BO1 M2.1', 'U2.BO2 M2.2', 'U3.VCC U1.5V', 'U3.GND U1.GND', 'U3.TRIG U1.A0', 'U3.ECHO U1.A1'], code: [{ part: 'U1', code: avoider.code.U1.code }] });
    expect(made.said.not_done).toBeUndefined();
    const id = async (tool: string, input: unknown) => { const o = await call(tool, input); expect(o.isError, JSON.stringify(o.said)).toBe(false); return o.said.id ?? o.said.ids?.[0]; };
    const at = (component: string, name: string, position: number[], rotation = [0, 0, 0], options = {}) => id('add_component', { component, name, position, rotation, options });
    const m = [await at('tt-gear-motor', 'Left motor', [-28, -28, 32.5], [0, 0, -90]), await at('tt-gear-motor', 'Right motor', [28, -28, 32.5], [0, 0, -90])];
    const w = [await at('tt-wheel', 'Left wheel', [-52, -28, 32.5], [0, 0, -90]), await at('tt-wheel', 'Right wheel', [52, -28, 32.5], [0, 0, -90])];
    const plate = await id('create_part', { shape: 'box', name: 'Plate', params: { width: 78, depth: 196, height: 3 }, position: [0, 0, 45.25], material: 'abs' });
    const post = await id('create_part', { shape: 'box', name: 'Post', params: { width: 38, depth: 14, height: 23.75 }, position: [0, 84, 31.875], material: 'pla' });
    const ball = await at('ball-caster', 'Ball', [0, 84, 20], [0, 0, 0], { height: '20' });
    const motors = avoider.parts.filter((p) => p.type === 'dc-motor').map((p) => p.ref), pack = avoider.parts.find((p) => p.type === 'battery')!.ref, eye = avoider.parts.find((p) => p.type === 'ultrasonic')!.ref;
    const put = async (turn: number) => call('add_circuit_to_design', { as: 'board', use: { [motors[0]]: m[0], [motors[1]]: m[1] }, place: { board: { position: [0, -53, 54.75], rotation: [0, 0, turn] }, [pack]: { position: [0, 40, 46.75], rotation: [0, 0, 90] } } });
    let placed = await put(0);
    expect(placed.isError, JSON.stringify(placed.said)).toBe(false);
    // the board is turned until its sensor looks ahead, as sensors_look says
    const ways = ['-y', '-x', '+y', '+x'], turn = 90 * ((4 - ways.indexOf(placed.said.sensors_look[eye])) % 4);
    if (turn) placed = await put(turn);
    expect(placed.said.sensors_look[eye]).toBe('-y');
    const board = placed.said.id, battery = store.doc.circuits![0].parts.find((p) => p.ref === pack)!.body;
    const joined = await call('add_joints', { joints: [{ part: w[0], turns_on: m[0], toward: '-y' }, { part: w[1], turns_on: m[1], toward: '-y' }, { parts: [...m, post, ball, board, battery], fixed_to: plate }] });
    expect(joined.said.failed, JSON.stringify(joined.said)).toBeUndefined();
    const free = await call('test_motion', { seconds: 2 });
    expect(free.said.circuits[0].boards.U1.state).toBe('running');
    expect(free.said.problems).toEqual([]);
    const far = free.said.machines[0].moved_mm;
    expect(far[1]).toBeLessThan(-500);
    // a wall ahead: it stops short of it and turns off
    await call('create_part', { shape: 'box', name: 'Wall', params: { width: 1500, depth: 40, height: 300 }, position: [0, -800, 150], material: 'oak' });
    await call('set_physics', { bodies: [{ id: store.doc.order.at(-1), hold: 'fixed' }] });
    const met = await call('test_motion', { seconds: 4 });
    const car = met.said.machines.find((x: any) => Math.hypot(...x.moved_mm) > 50);
    expect(car.moved_mm[1]).toBeGreaterThan(-700);
    expect(car.turned).toMatch(/to its/);
  });

  it('is offered, and explained, in both assistants', () => {
    for (const mode of ['api', 'sample'] as const) { const p = buildPrompt(mode); expect(p).toContain('# Electronics and code'); expect(p).toContain('tb6612'); }
    expect(toolDefinitions().map((t) => t.name)).toEqual(expect.arrayContaining(['build_circuit', 'run_circuit', 'make_pcb', 'add_circuit_to_design']));
  });
});
