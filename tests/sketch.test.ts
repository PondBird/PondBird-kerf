import { describe, expect, it } from 'vitest';
import { translateSketch } from '../src/twin/translate';
import { SketchRuntime, installStringMethods } from '../src/twin/sketch-runtime';
import type { SliceInput, SliceOutput } from '../src/twin/protocol';

installStringMethods();

type World = Partial<Omit<SliceInput, 'until'>>;

/** Runs a sketch for `ms` of simulated time in slices, as the twin does. */
async function run(code: string, ms: number, world: World | ((t: number) => World) = {}, slice = 10) {
  const rt = new SketchRuntime(code);
  const load = rt.load();
  const outs: SliceOutput[] = [];
  if (load.ok) {
    for (let t = slice; t <= ms + 1e-9; t += slice) {
      const w = typeof world === 'function' ? world(t) : world;
      outs.push(await rt.slice({ until: t, drive: {}, volts: {}, echo: {}, ...w }));
      if (outs[outs.length - 1].stopped) break;
    }
  }
  return {
    load,
    outs,
    serial: outs.map((o) => o.serial).join(''),
    warnings: outs.flatMap((o) => o.warnings),
    last: outs[outs.length - 1],
    rises: (pin: number) => outs.reduce((n, o) => n + o.pins[pin].rises, 0),
  };
}

describe('Arduino sketches', () => {
  it('blinks in simulated time', async () => {
    const r = await run(`
#define LED 13
const int wait = 500;
void setup() { pinMode(LED, OUTPUT); Serial.begin(9600); }
void loop() {
  digitalWrite(LED, HIGH); delay(wait);
  digitalWrite(LED, LOW); delay(wait);
  Serial.print('.');
}`, 2200);
    expect(r.load.ok).toBe(true);
    expect(r.rises(13)).toBe(3);
    expect(r.serial).toBe('..');
    // on for half of each second
    const avg = r.outs.reduce((s, o) => s + o.pins[13].avg, 0) / r.outs.length;
    expect(avg).toBeGreaterThan(0.45);
    expect(avg).toBeLessThan(0.6);
    expect(r.last.now).toBeCloseTo(2200, 0);
  });

  it('sweeps a servo with the Servo library', async () => {
    const r = await run(`#include <Servo.h>
Servo myservo;
int pos = 0;
void setup() { myservo.attach(9); }
void loop() {
  for (pos = 0; pos <= 180; pos += 1) { myservo.write(pos); delay(15); }
  for (pos = 180; pos >= 0; pos--) { myservo.write(pos); delay(15); }
}`, 1500);
    expect(r.load.ok).toBe(true);
    const angle = r.last.pins[9].servo!;
    expect(angle).toBeGreaterThan(95);
    expect(angle).toBeLessThan(105);
  });

  it('wraps an int at 16 bits and keeps static locals', async () => {
    const r = await run(`
int x = 32767;
byte b = 250;
void setup() { Serial.begin(115200); x++; b += 10; Serial.println(x); Serial.println(b); }
void loop() {
  static int count = 0;
  count++;
  if (count == 3) { Serial.println(count); while (true) delay(1000); }
}`, 50);
    expect(r.serial).toBe('-32768\r\n4\r\n3\r\n');
  });

  it('prints floats with two decimals, and print(x, 2) as decimals', async () => {
    const r = await run(`
float avg(int a, int b) { return (a + b) / 2.0; }
void setup() {
  Serial.begin(9600);
  float f = 3;
  Serial.println(f);
  Serial.println(avg(2, 4), 2);
  Serial.println(7 / 2);
  Serial.println(5, BIN);
  char c = 'A';
  Serial.println(c);
  Serial.println(1.0 / 3, 3);
}
void loop() {}`, 50);
    expect(r.serial).toBe('3.00\r\n3.00\r\n3\r\n101\r\nA\r\n0.333\r\n');
  });

  it('reads a button on INPUT_PULLUP through an interrupt', async () => {
    const code = `
volatile int presses = 0;
void count() { presses++; }
void setup() {
  Serial.begin(9600);
  pinMode(2, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(2), count, FALLING);
}
void loop() {
  delay(100);
  Serial.println(presses);
}`;
    // pressed (to ground) from 200 to 300 ms and from 500 to 600 ms
    const pressed = (t: number) => (t > 200 && t <= 300) || (t > 500 && t <= 600);
    const r = await run(code, 1000, (t): World => ({ drive: pressed(t) ? { 2: 0 } : {} }));
    expect(r.load.ok).toBe(true);
    const counts = r.serial.trim().split(/\r\n/).map(Number);
    expect(counts[counts.length - 1]).toBe(2);
    expect(r.warnings).toEqual([]);
  });

  it('times an ultrasonic echo with pulseIn', async () => {
    const r = await run(`
const int trig = 9, echo = 10;
void setup() { Serial.begin(9600); pinMode(trig, OUTPUT); pinMode(echo, INPUT); }
void loop() {
  digitalWrite(trig, LOW); delayMicroseconds(2);
  digitalWrite(trig, HIGH); delayMicroseconds(10);
  digitalWrite(trig, LOW);
  long duration = pulseIn(echo, HIGH);
  int cm = duration * 0.034 / 2;
  Serial.println(cm);
  delay(100);
}`, 300, (t) => ({ echo: { 10: { trig: 9, mm: t < 150 ? 200 : null } } }));
    const cm = r.serial.trim().split(/\r\n/).map(Number);
    expect(cm[0]).toBeGreaterThanOrEqual(19);
    expect(cm[0]).toBeLessThanOrEqual(20);
    // nothing in range: the module holds Echo high for about 38 ms
    expect(cm[cm.length - 1]).toBeGreaterThan(600);
  });

  it('gives PWM duty from analogWrite and warns about pins without PWM', async () => {
    const r = await run(`
void setup() { analogWrite(9, 128); analogWrite(7, 200); }
void loop() {}`, 20);
    expect(r.last.pins[9].avg).toBeCloseTo(128 / 255, 2);
    expect(r.last.pins[9].pwm).toBe(128);
    expect(r.last.pins[7].avg).toBe(1);
    expect(r.warnings.join(' ')).toMatch(/only has PWM on pins 3, 5, 6, 9, 10 and 11/);
  });

  it('reads volts on an analog pin and maps them', async () => {
    const r = await run(`
void setup() { Serial.begin(9600); }
void loop() { int v = analogRead(A0); Serial.println(map(v, 0, 1023, 0, 180)); delay(1000); }`, 10, { volts: { 14: 2.5 } });
    expect(r.serial).toBe('90\r\n');
  });

  it('reads commands typed into the serial monitor', async () => {
    const code = `
String cmd;
void setup() { Serial.begin(9600); }
void loop() {
  if (Serial.available()) {
    cmd = Serial.readStringUntil('\\n');
    cmd.trim();
    if (cmd == "open") Serial.println("opening");
    else if (cmd.startsWith("go ")) Serial.println(cmd.substring(3).toInt() * 2);
    else Serial.println(cmd.indexOf('x'));
  }
}`;
    const r = await run(code, 100, (t) => ({ serial: t === 10 ? ' open \n' : t === 50 ? 'go 21\n' : t === 80 ? 'abx\n' : undefined }));
    expect(r.serial).toBe('opening\r\n42\r\n2\r\n');
  });

  it('reports a runtime error on the right line', async () => {
    const r = await run(`void setup() {
  Serial.begin(9600);
  pinMode(25, OUTPUT);
}
void loop() {}`, 20);
    expect(r.last.stopped).toBe(true);
    expect(r.last.error?.message).toMatch(/pins 0 to 13/);
    expect(r.last.error?.line).toBe(3);
  });

  it('rejects what it cannot run, with line numbers', () => {
    const t = translateSketch(`#include <Ethernet.h>
class P { int x; };
void setup() {}
void loop() {}`);
    expect(t.errors.map((e) => e.line)).toEqual([1, 2]);
    expect(t.errors[0].message).toMatch(/Ethernet\.h/);
    const r = new SketchRuntime('void setup() {}').load();
    expect(r.ok).toBe(false);
    expect(r.errors[0].message).toMatch(/loop\(\)/);
  });

  it('stops an endless loop at the end of the slice instead of hanging', async () => {
    const r = await run(`
void setup() { pinMode(2, INPUT_PULLUP); }
void loop() { while (digitalRead(2) == HIGH) { } Serial.begin(9600); Serial.println("pressed"); while (true) {} }`, 60, (t): World => ({ drive: t > 30 ? { 2: 0 } : {} }));
    expect(r.serial).toBe('pressed\r\n');
    expect(r.last.now).toBeCloseTo(60, 0);
  });

  it('warns about a floating input and digitalWrite before pinMode', async () => {
    const r = await run(`
void setup() { digitalWrite(13, HIGH); }
void loop() { digitalRead(4); delay(10); }`, 30);
    const all = r.warnings.join(' ');
    expect(all).toMatch(/only turns the pin's pull-up on/);
    expect(all).toMatch(/D4 is an input with no pull-up/);
    // each warning once
    expect(new Set(r.warnings).size).toBe(r.warnings.length);
  });
});

describe('sketch sandbox', () => {
  it('refuses names that reach JavaScript rather than the board', () => {
    for (const code of [
      'void setup() { fetch("x"); } void loop() {}',
      'void setup() { int a[2]; a["constructor"]; } void loop() {}',
      '#define F2 eval\nvoid setup() {} void loop() {}',
      'void setup() { import("x"); } void loop() {}',
      'void setup() { __y(); } void loop() {}',
    ]) {
      expect(translateSketch(code).errors.length, code).toBeGreaterThan(0);
    }
  });
});
