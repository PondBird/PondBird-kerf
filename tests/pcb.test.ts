import { describe, expect, it } from 'vitest';
import { boardFiles, bomCsv, gerberZip, partsList } from '../src/circuit/gerber';
import { disconnect } from '../src/circuit/model';
import { airwires, checkPcb, makePcb, netAmps, padsOf, segsOf, trackWidth, widthFor } from '../src/circuit/pcb';
import { netsOf } from '../src/circuit/model';
import type { Circuit } from '../src/circuit/types';
import { build } from './circuit-kit';

const robot = (): Circuit => build(
  [['arduino-nano', 'U1'], ['tb6612', 'U2'], ['dc-motor', 'M1'], ['dc-motor', 'M2'], ['battery', 'BT1', { type: '2S LiPo (7.4 V)' }], ['ultrasonic', 'U3'], ['servo', 'M3'], ['electrolytic', 'C1'], ['resistor', 'R1'], ['led', 'D1'], ['nrf24', 'RX']],
  ['U1.VIN BT1.+', 'U1.GND BT1.-', 'U2.VM BT1.+', 'U2.GND U1.GND', 'U2.VCC U1.5V', 'U2.STBY U1.5V', 'U2.PWMA U1.D3', 'U2.AIN1 U1.D4', 'U2.AIN2 U1.D5', 'U2.PWMB U1.D6', 'U2.BIN1 U1.D7', 'U2.BIN2 U1.D8', 'U2.AO1 M1.1', 'U2.AO2 M1.2', 'U2.BO1 M2.1', 'U2.BO2 M2.2',
    'U3.VCC U1.5V', 'U3.GND U1.GND', 'U3.TRIG U1.A0', 'U3.ECHO U1.A1', 'M3.V+ U1.5V', 'M3.GND U1.GND', 'M3.SIG U1.D2', 'C1.+ BT1.+', 'C1.- U1.GND', 'U1.A2 R1.1', 'R1.2 D1.A', 'D1.K U1.GND',
    'RX.VCC U1.3V3', 'RX.GND U1.GND', 'RX.CE U1.D9', 'RX.CSN U1.D10', 'RX.MOSI U1.D11', 'RX.MISO U1.D12', 'RX.SCK U1.D13'], {}, 'Robot board');

describe('circuit boards', () => {
  it('turns a robot circuit into a board with every connection made and no rule broken', () => {
    const c = robot(), r = makePcb(c);
    expect(r.state.left).toEqual([]);
    expect(r.issues.filter((i) => i.serious)).toEqual([]);
    expect(airwires(c)).toEqual([]);
    expect(c.pcb!.width).toBeLessThan(120); expect(c.pcb!.height).toBeLessThan(100);
    // the motors and battery sit elsewhere: screw terminals take their wires
    expect(partsList(c).find((l) => /Screw terminal/.test(l.name))).toMatchObject({ count: 3 });
  });

  it('makes tracks to motors and supplies wide enough for their current', () => {
    const c = robot(); makePcb(c); const nets = netsOf(c), motor = nets.of.get('M1.1')!, signal = nets.of.get('U1.D4')!;
    expect(netAmps(c, motor)).toBeGreaterThan(1); expect(trackWidth(c, motor)).toBeGreaterThanOrEqual(widthFor(netAmps(c, motor)));
    expect(Math.min(...segsOf(c.pcb!.tracks).filter((s) => s.net === motor.name).map((s) => s.r * 2))).toBeGreaterThan(Math.max(...segsOf(c.pcb!.tracks).filter((s) => s.net === signal.name).map((s) => s.r * 2)));
    // 1 A in ordinary copper needs about 0.4 mm for 20 degrees
    expect(widthFor(1)).toBeGreaterThan(0.15); expect(widthFor(1)).toBeLessThan(0.6); expect(widthFor(5)).toBeGreaterThan(widthFor(1) * 5);
  });

  it('says what is wrong: a missing track, a short, parts on top of each other, off the board', () => {
    const c = robot(); makePcb(c); const good = structuredClone(c);
    c.pcb!.tracks = c.pcb!.tracks.filter((t) => t.net !== netsOf(c).of.get('U1.D4')!.name);
    expect(checkPcb(c).map((i) => i.text).join()).toMatch(/U1 D4 and U2 AIN1|U2 AIN1 and U1 D4/);
    Object.assign(c, structuredClone(good)); const p = padsOf(c), a = p.find((q) => q.ref === 'R1' && q.pin === '1')!, b = p.find((q) => q.ref === 'R1' && q.pin === '2')!;
    c.pcb!.tracks.push({ net: a.net, layer: 'top', width: 0.4, points: [a.at, b.at] });
    expect(checkPcb(c).some((i) => i.kind === 'gap' && /shorted/.test(i.text))).toBe(true);
    Object.assign(c, structuredClone(good)); c.pcb!.places.D1 = { ...c.pcb!.places.U2 };
    expect(checkPcb(c).some((i) => i.kind === 'overlap' && i.refs!.includes('D1'))).toBe(true);
    Object.assign(c, structuredClone(good)); c.pcb!.places.D1 = { at: [500, 0], turn: 0 };
    expect(checkPcb(c).some((i) => i.kind === 'outside' && /D1 is off the board/.test(i.text))).toBe(true);
  });

  it('a wire taken out of the circuit shows on the board as copper joining what should be apart', () => {
    const c = robot(); makePcb(c); disconnect(c, 'R1.2', 'D1.A');
    expect(checkPcb(c).some((i) => i.serious)).toBe(true);
  });

  it('writes files a factory can read', () => {
    const c = robot(); makePcb(c); const files = boardFiles(c), get = (e: string) => files.find((f) => f.name.endsWith(e))!.text;
    expect(files.map((f) => f.name.split('.').pop())).toEqual(['gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gm1', 'drl']);
    for (const f of files.slice(0, 7)) { expect(f.text).toMatch(/%FSLAX46Y46\*%\n%MOMM\*%/); expect(f.text.trimEnd().endsWith('M02*')).toBe(true); expect(f.text).not.toMatch(/NaN|undefined/); const used = new Set([...f.text.matchAll(/^D(\d+)\*$/gm)].map((m) => m[1])), made = new Set([...f.text.matchAll(/%ADD(\d+)/g)].map((m) => m[1])); expect([...used].filter((d) => !made.has(d))).toEqual([]); }
    // every hole is drilled once: pads, vias and the four screw holes
    expect([...get('drl').matchAll(/^X-?[\d.]+Y/gm)].length).toBe(padsOf(c).length + c.pcb!.vias.length + 4);
    expect(get('drl')).toMatch(/C3\.20/);
    const zip = gerberZip(c); expect([zip[0], zip[1]]).toEqual([0x50, 0x4b]);
    expect(bomCsv(c)).toMatch(/M1 M2,DC motor,TT gear motor,2/);
  });

  it('keeps parts that are pinned down where they are, and parts taken off stay off', () => {
    const c = robot(); makePcb(c); c.pcb!.places.U1 = { at: [0, 0], turn: 90, locked: true }; c.pcb!.off = ['D1', 'R1'];
    const r = makePcb(c, { keep: true });
    expect(c.pcb!.places.U1).toMatchObject({ at: [0, 0], turn: 90 }); expect(c.pcb!.places.D1).toBeUndefined();
    expect(r.issues.filter((i) => i.serious)).toEqual([]);
  });

  it('an Uno plugs in underneath, so parts can sit above it', () => {
    const c = build([['arduino-uno', 'U1'], ['joystick', 'J1'], ['nrf24', 'RX'], ['button', 'S1']], ['J1.5V U1.5V', 'J1.GND U1.GND', 'J1.VRX U1.A0', 'J1.VRY U1.A1', 'RX.VCC U1.3V3', 'RX.GND U1.GND', 'RX.CE U1.D9', 'RX.CSN U1.D10', 'RX.MOSI U1.D11', 'RX.MISO U1.D12', 'RX.SCK U1.D13', 'S1.1 U1.D2', 'S1.2 U1.GND']);
    expect(makePcb(c).issues.filter((i) => i.serious)).toEqual([]); expect(c.pcb!.width * c.pcb!.height).toBeLessThan(110 * 90);
    expect(() => makePcb(build([['breadboard', 'BB1']], []))).toThrow(/None of these parts/);
  });
});
