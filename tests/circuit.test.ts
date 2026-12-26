import { describe, expect, it } from 'vitest';
import { addPart, cleanCircuit, connect, holesUsed, layOutBench, netsOf, newCircuit, removePart, renamePart } from '../src/circuit/model';
import { CIRCUIT_PARTS, optsOf, pinsOf, sizeOf } from '../src/circuit/parts';
import type { Circuit } from '../src/circuit/types';
import { parseValue, resistorBands, si } from '../src/circuit/values';
import { build, sim } from './circuit-kit';

const netKey = (c: Circuit) => netsOf(c).list.filter((n) => n.pins.length > 1).map((n) => n.pins.filter((p) => !p.part.startsWith('BB')).map((p) => `${p.part}.${p.pin}`).sort().join(' ')).filter((k) => k.includes(' ')).sort();

describe('circuit data', () => {
  it('reads values', () => {
    expect(parseValue('4.7k')).toBe(4700); expect(parseValue('4k7')).toBe(4700); expect(parseValue('100n')).toBeCloseTo(1e-7, 12); expect(parseValue('10 µF')).toBeCloseTo(1e-5, 10); expect(parseValue('220 Ω')).toBe(220);
    expect(si(0.0136, 'A')).toBe('13.6 mA'); expect(resistorBands(220).length).toBeGreaterThanOrEqual(4);
  });
  it('has parts whose pins are named once and lie on the part', () => {
    expect(CIRCUIT_PARTS.length).toBeGreaterThan(60);
    for (const d of CIRCUIT_PARTS) {
      const part = { ref: 'X1', type: d.id, opts: {}, at: [0, 0] as [number, number], turn: 0 as const };
      const pins = pinsOf(part), ids = pins.map((p) => p.id);
      expect(new Set(ids).size, d.id).toBe(ids.length);
      if (d.id !== 'breadboard' && d.id !== 'gnd' && d.id !== 'net') expect(pins.length, d.id).toBeGreaterThan(1);
      const o = optsOf(part), size = sizeOf(part);
      expect(size.every((v) => Number.isFinite(v) && v >= 0), d.id).toBe(true);
      expect(d.solids(o).every((s) => s.at.every(Number.isFinite)), d.id).toBe(true);
    }
  });
  it('joins pins into nets, and keeps them through renaming and removing', () => {
    const c = build([['battery', 'BT1'], ['resistor', 'R1'], ['led', 'D1']], ['BT1.+ R1.1', 'R1.2 D1.A', 'D1.K BT1.-']);
    expect(netKey(c)).toEqual(['BT1.+ R1.1', 'BT1.- D1.K', 'D1.A R1.2']);
    renamePart(c, 'R1', 'R9');
    expect(netKey(c)).toContain('D1.A R9.2');
    removePart(c, 'R9');
    expect(netKey(c)).toEqual(['BT1.- D1.K']);
    expect(() => connect(c, 'D1.A', 'D1.nope')).toThrow(/pin/i);
    const back = cleanCircuit(JSON.parse(JSON.stringify(c)));
    expect(back && netKey(back)).toEqual(netKey(c));
  });
  it('lays a circuit on a breadboard without changing what is joined to what', () => {
    const c = build([['breadboard', 'BB1'], ['arduino-uno', 'U1'], ['resistor', 'R1'], ['led', 'D1'], ['button', 'SW1'], ['potentiometer', 'RV1'], ['ultrasonic', 'S1'], ['npn', 'Q1'], ['resistor', 'R2']],
      ['U1.D13 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'U1.D2 SW1.1', 'SW1.2 U1.GND', 'RV1.A U1.5V', 'RV1.B U1.GND', 'RV1.W U1.A0', 'S1.VCC U1.5V', 'S1.GND U1.GND', 'S1.TRIG U1.D7', 'S1.ECHO U1.D8', 'U1.D5 R2.1', 'R2.2 Q1.B', 'Q1.E U1.GND']);
    const before = netKey(c);
    layOutBench(c);
    expect(netKey(c)).toEqual(before);
    const plugged = c.parts.filter((p) => p.plug);
    expect(plugged.map((p) => p.ref).sort()).toEqual(['D1', 'Q1', 'R1', 'R2', 'RV1', 'S1', 'SW1'].sort());
    const holes = plugged.flatMap((p) => Object.values(holesUsed(c, p)));
    expect(new Set(holes).size).toBe(holes.length);
  });
  it('gives new parts free names', () => {
    const c = newCircuit();
    expect([addPart(c, { type: 'resistor' }).ref, addPart(c, { type: 'resistor' }).ref, addPart(c, { type: 'led' }).ref]).toEqual(['R1', 'R2', 'D1']);
  });
});

describe('electricity', () => {
  it('lights an LED through its resistor with the right current', async () => {
    const c = build([['bench-supply', 'PS1', { volts: '5' }], ['resistor', 'R1', { value: '220' }], ['led', 'D1', { color: 'red' }]], ['PS1.+ R1.1', 'R1.2 D1.A', 'D1.K PS1.-']);
    const s = await sim(c);
    await s.step(50);
    expect(s.part('D1').amps!).toBeGreaterThan(0.0125);
    expect(s.part('D1').amps!).toBeLessThan(0.0145);
    expect(s.problems).toEqual([]);
  });
  it('burns an LED that has no resistor, and says so', async () => {
    const c = build([['bench-supply', 'PS1', { volts: '9' }], ['led', 'D1']], ['PS1.+ D1.A', 'D1.K PS1.-']);
    const s = await sim(c);
    await s.step(500);
    expect(s.part('D1').burnt).toBeTruthy();
    expect(s.notes()).toMatch(/resistor/i);
  });
  it('divides a voltage', async () => {
    const c = build([['bench-supply', 'PS1', { volts: '9' }], ['resistor', 'R1', { value: '2k' }], ['resistor', 'R2', { value: '1k' }]], ['PS1.+ R1.1', 'R1.2 R2.1', 'R2.2 PS1.-']);
    const s = await sim(c);
    await s.step(20);
    const u = s.units[0], net = u.nets.of.get('R2.1')!, gnd = u.nets.of.get('PS1.-')!;
    expect(s.volts(u, net.name)! - s.volts(u, gnd.name)!).toBeCloseTo(3, 1);
  });
  it('charges a capacitor in RC time', async () => {
    const c = build([['bench-supply', 'PS1', { volts: '10' }], ['resistor', 'R1', { value: '10k' }], ['electrolytic', 'C1', { value: '10µ' }]], ['PS1.+ R1.1', 'R1.2 C1.+', 'C1.- PS1.-']);
    const s = await sim(c), u = s.units[0], v = () => s.volts(u, u.nets.of.get('C1.+')!.name)! - s.volts(u, u.nets.of.get('C1.-')!.name)!;
    await s.step(100);
    expect(v()).toBeGreaterThan(5.6); expect(v()).toBeLessThan(6.8);
    await s.step(500);
    expect(v()).toBeGreaterThan(9.8);
  });
  it('switches a motor with a MOSFET, and drives one both ways with an L298N', async () => {
    const c = build([['battery', 'BT1', { type: '2 × 18650' }], ['nmos', 'Q1'], ['dc-motor', 'M1'], ['button', 'SW1'], ['resistor', 'R1', { value: '10k' }], ['diode', 'D1']],
      ['BT1.+ M1.1', 'M1.2 Q1.D', 'Q1.S BT1.-', 'BT1.+ SW1.1', 'SW1.2 Q1.G', 'Q1.G R1.1', 'R1.2 BT1.-', 'D1.A M1.2', 'D1.K M1.1']);
    const s = await sim(c);
    await s.step(200);
    expect(Math.abs(s.part('M1').rpm ?? 0)).toBeLessThan(1);
    s.set('SW1', 'pressed', 1);
    await s.step(800);
    expect(Math.abs(s.part('M1').rpm!)).toBeGreaterThan(100);
    s.set('SW1', 'pressed', 0);
    await s.step(1500);
    expect(Math.abs(s.part('M1').rpm!)).toBeLessThan(30);
  });
  it('makes 5 V from a battery with a regulator', async () => {
    const c = build([['battery', 'BT1', { type: '9 V' }], ['regulator', 'U1'], ['resistor', 'R1', { value: '100' }]], ['BT1.+ U1.IN', 'BT1.- U1.GND', 'U1.OUT R1.1', 'R1.2 BT1.-']);
    const s = await sim(c), u = s.units[0];
    await s.step(50);
    expect(s.volts(u, u.nets.of.get('U1.OUT')!.name)! - s.volts(u, u.nets.of.get('U1.GND')!.name)!).toBeCloseTo(5, 1);
  });
  it('blinks a light with a 555', async () => {
    // f = 1.44 / ((1k + 2 × 47k) × 10 µF) = 1.5 Hz
    const c = build([['bench-supply', 'PS1', { volts: '9' }], ['ne555', 'U1'], ['resistor', 'R1', { value: '1k' }], ['resistor', 'R2', { value: '47k' }], ['electrolytic', 'C1', { value: '10µ' }], ['resistor', 'R3', { value: '470' }], ['led', 'D1']],
      ['PS1.+ U1.VCC', 'PS1.+ U1.RESET', 'PS1.- U1.GND', 'PS1.+ R1.1', 'R1.2 U1.DISCH', 'R1.2 R2.1', 'R2.2 U1.THRES', 'U1.THRES U1.TRIG', 'U1.TRIG C1.+', 'C1.- PS1.-', 'U1.OUT R3.1', 'R3.2 D1.A', 'D1.K PS1.-']);
    const s = await sim(c);
    let flips = 0, was = false;
    for (let t = 0; t < 4000; t += 20) { await s.step(20); const on = (s.part('D1').amps ?? 0) > 0.002; if (on !== was) flips++; was = on; }
    expect(flips / 2 / 4).toBeGreaterThan(1.1); expect(flips / 2 / 4).toBeLessThan(2);
  });
});
