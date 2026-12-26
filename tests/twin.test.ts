import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import type { Doc } from '../src/core/types';
import { simulateBoard } from '../src/twin/simulate';
import { autoWire, wiringNotes } from '../src/twin/wiring';
import { installStringMethods } from '../src/twin/sketch-runtime';

beforeAll(async () => {
  await initKernel();
  installStringMethods();
});

function withBoard(build: (doc: Doc) => Record<string, string>) {
  const doc = createDoc();
  const board = insertComponent(doc, 'arduino-uno', {}, { position: [-150, 0, 0] });
  const ids = build(doc);
  doc.run = { drives: {}, loads: {}, boards: { [board]: { links: {} } } };
  return { doc, board, ids, setting: doc.run.boards![board] };
}

const lines = (s: string) => s.trim().split(/\r?\n/);

describe('digital twin', () => {
  it('wires devices to suitable pins', () => {
    const { doc, setting, ids } = withBoard((d) => ({
      motor: insertComponent(d, 'dc-motor-130', {}, { position: [0, 0, 0] }),
      servo: insertComponent(d, 'sg90-servo', {}, { position: [60, 0, 0] }),
      button: insertComponent(d, 'push-button', {}, { position: [0, 60, 0] }),
      pot: insertComponent(d, 'potentiometer', {}, { position: [60, 60, 0] }),
      sonar: insertComponent(d, 'hc-sr04', {}, { position: [0, -60, 0] }),
    }));
    const r = autoWire(doc, setting);
    expect(r.full).toEqual([]);
    expect(setting.links[ids.motor]).toEqual({ en: 5, in1: 7, in2: 8 });
    expect(setting.links[ids.servo]).toEqual({ signal: 9 });
    expect(setting.links[ids.button]).toEqual({ pin: 2 });
    expect(setting.links[ids.pot]).toEqual({ wiper: 14 });
    expect(setting.links[ids.sonar]).toEqual({ trig: 4, echo: 3 });
    expect(wiringNotes(doc, setting)).toEqual([]);
    setting.links[ids.motor].en = 7;
    const notes = wiringNotes(doc, setting).join(' ');
    expect(notes).toMatch(/D7 has no PWM/);
    expect(notes).toMatch(/two connections on D7/);
  });

  it('turns a servo to the angle the sketch writes', async () => {
    const { doc, board, ids, setting } = withBoard((d) => ({ servo: insertComponent(d, 'sg90-servo', {}, { name: 'Gripper servo' }) }));
    setting.links[ids.servo] = { signal: 9 };
    setting.firmware = { kind: 'sketch', code: `#include <Servo.h>
Servo s;
void setup() { s.attach(9); s.write(30); delay(1000); s.write(150); }
void loop() {}` };
    const r = await simulateBoard(doc, new GeometryEngine(), { board, seconds: 2, every: 0.1 });
    expect(r.ok).toBe(true);
    const at = (t: number) => r.timeline.find((x) => Math.abs(x.t - t) < 0.006)!;
    expect(at(1).devices['Gripper servo']).toMatch(/told 30°/);
    expect(r.timeline[r.timeline.length - 1].devices['Gripper servo']).toMatch(/told 150°/);
    // the horn gets there at the servo's own speed (0.1 s per 60°)
    expect(at(1).devices['Gripper servo']).toMatch(/at 30°/);
    expect(at(1.5).devices['Gripper servo']).toMatch(/at 150°/);
    expect(at(1.1).devices['Gripper servo']).toMatch(/at (8\d|9\d)°/);
  });

  it('measures the distance to a wall with the ultrasonic sensor', async () => {
    const { doc, board, ids, setting } = withBoard((d) => ({
      sonar: insertComponent(d, 'hc-sr04'),
      // a wall 195 mm above the board; the transducers' faces are 13.6 mm up
      wall: addPart(d, { shape: 'box', name: 'Wall', params: { width: 300, depth: 300, height: 10 }, position: [0, 0, 200] }),
    }));
    setting.links[ids.sonar] = { trig: 9, echo: 10 };
    setting.firmware = { kind: 'sketch', code: `
void setup() { Serial.begin(9600); pinMode(9, OUTPUT); pinMode(10, INPUT); }
void loop() {
  digitalWrite(9, HIGH); delayMicroseconds(10); digitalWrite(9, LOW);
  long us = pulseIn(10, HIGH);
  Serial.println(us * 0.343 / 2, 0);
  delay(100);
}` };
    const r = await simulateBoard(doc, new GeometryEngine(), { board, seconds: 0.3 });
    expect(r.ok).toBe(true);
    const mm = lines(r.serial).map(Number);
    expect(mm[0]).toBeGreaterThan(178);
    expect(mm[0]).toBeLessThan(184);
  });

  it('closes a limit switch when a part touches its lever, and reads buttons and knobs', async () => {
    const { doc, board, ids, setting } = withBoard((d) => ({
      limit: insertComponent(d, 'limit-switch', {}, { name: 'End stop' }),
      // a block whose face is at the lever tip (x = 12, y = 8.4)
      stop: addPart(d, { shape: 'box', name: 'Carriage', params: { width: 10, depth: 10, height: 6 }, position: [12, 8.4 + 5.5, 3.2] }),
      button: insertComponent(d, 'push-button', {}, { position: [60, 0, 0], name: 'Start button' }),
      pot: insertComponent(d, 'potentiometer', {}, { position: [100, 0, 0], name: 'Speed knob' }),
    }));
    setting.links[ids.limit] = { pin: 2 };
    setting.links[ids.button] = { pin: 3 };
    setting.links[ids.pot] = { wiper: 14 };
    setting.firmware = { kind: 'sketch', code: `
void setup() { Serial.begin(115200); pinMode(2, INPUT_PULLUP); pinMode(3, INPUT_PULLUP); }
void loop() {
  Serial.print(digitalRead(2)); Serial.print(' '); Serial.print(digitalRead(3)); Serial.print(' ');
  Serial.println(analogRead(A0));
  delay(100);
}` };
    const r = await simulateBoard(doc, new GeometryEngine(), {
      board, seconds: 0.45,
      events: [{ at: 0.15, device: 'Start button', press: true }, { at: 0.25, device: 'start button', press: false }, { at: 0.35, device: 'Speed knob', value: 1 }],
    });
    expect(r.ok).toBe(true);
    expect(lines(r.serial)).toEqual(['0 1 512', '0 1 512', '0 0 512', '0 1 512', '0 1 1023']);
  });

  it('runs a DC motor at the PWM duty through its driver, and a stepper from step pulses', async () => {
    const { doc, board, ids, setting } = withBoard((d) => ({
      motor: insertComponent(d, 'dc-motor-130', {}, { name: 'Drive motor' }),
      stepper: insertComponent(d, 'nema-17', { length: '40' }, { position: [100, 0, 0], name: 'Lead screw motor' }),
    }));
    setting.links[ids.motor] = { en: 5, in1: 7, in2: 8 };
    setting.links[ids.stepper] = { step: 2, dir: 3 };
    setting.firmware = { kind: 'sketch', code: `
void setup() {
  pinMode(7, OUTPUT); pinMode(8, OUTPUT); pinMode(2, OUTPUT); pinMode(3, OUTPUT);
  digitalWrite(7, LOW); digitalWrite(8, HIGH);   // backwards
  analogWrite(5, 128);                           // half speed
  digitalWrite(3, HIGH);
}
void loop() {
  digitalWrite(2, HIGH); delayMicroseconds(500);
  digitalWrite(2, LOW); delayMicroseconds(500);
}` };
    const r = await simulateBoard(doc, new GeometryEngine(), { board, seconds: 0.3 });
    expect(r.ok).toBe(true);
    const last = r.timeline[r.timeline.length - 1].devices;
    const dc = /(\d+)% power, (-?\d+) rpm/.exec(last['Drive motor'])!;
    expect(Number(dc[1])).toBe(50);
    // a 130 motor runs about 11,000 rpm on 3 V with no load; half the voltage is about half the speed, backwards
    expect(Number(dc[2])).toBeLessThan(-4000);
    expect(Number(dc[2])).toBeGreaterThan(-6500);
    // 1000 steps a second on a 200-step motor is 300 rpm
    const st = Number(/(-?\d+) rpm/.exec(last['Lead screw motor'])![1]);
    expect(st).toBeGreaterThan(290);
    expect(st).toBeLessThan(305);
  });

  it('runs compiled firmware against the design', async () => {
    const { UNO_TEST_HEX } = await import('./fixtures/uno-test-hex');
    const { doc, board, ids, setting } = withBoard((d) => ({ led: insertComponent(d, 'led-5mm', {}, { name: 'Status LED' }) }));
    setting.links[ids.led] = { pin: 9 };
    setting.firmware = { kind: 'hex', hex: UNO_TEST_HEX, name: 'uno-test.hex' };
    const r = await simulateBoard(doc, new GeometryEngine(), { board, seconds: 0.3 });
    expect(r.ok).toBe(true);
    expect(r.serial.startsWith('ready\n')).toBe(true);
    // the test firmware runs 25% PWM on D9
    expect(r.timeline[r.timeline.length - 1].devices['Status LED']).toMatch(/^2[4-6]% bright/);
  });

  it('says why firmware did not load', async () => {
    const { doc, board, setting } = withBoard(() => ({}));
    setting.firmware = { kind: 'sketch', code: '#include <Ethernet.h>\nvoid setup() {}\nvoid loop() {}' };
    const r = await simulateBoard(doc, new GeometryEngine(), { board, seconds: 1 });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatchObject({ line: 1 });
  });
});
