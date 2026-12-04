import { describe, expect, it } from 'vitest';
import { AvrRuntime, parseHex } from '../src/twin/avr-runtime';
import type { SliceInput, SliceOutput } from '../src/twin/protocol';

import { UNO_TEST_HEX as HEX } from './fixtures/uno-test-hex';

type World = Partial<Omit<SliceInput, 'until'>>;
async function run(ms: number, world: (t: number) => World = () => ({})) {
  const rt = new AvrRuntime(HEX);
  expect(rt.load().ok).toBe(true);
  const outs: SliceOutput[] = [];
  for (let t = 10; t <= ms; t += 10) outs.push(await rt.slice({ until: t, drive: {}, volts: {}, echo: {}, ...world(t) }));
  return { outs, serial: outs.map((o) => o.serial).join(''), rises: (pin: number) => outs.reduce((n, o) => n + o.pins[pin].rises, 0) };
}

describe('compiled firmware on an emulated ATmega328P', () => {
  it('reads Intel HEX and catches damage', () => {
    expect(parseHex(HEX).errors).toEqual([]);
    expect(parseHex(HEX).used).toBeGreaterThan(500);
    const broken = HEX.replace(/^(:10000000)0C/m, '$10D');
    expect(parseHex(broken).errors[0].message).toMatch(/checksum/);
    expect(parseHex('hello').errors[0].line).toBe(1);
  });

  it('runs timers, PWM, the ADC, the serial port and an interrupt at 16 MHz', async () => {
    // A0 at 2.5 V; D2 pulled to ground from 300 to 400 ms; letters typed at 100 ms
    const r = await run(1100, (t): World => ({
      volts: { 14: 2.5 },
      drive: t > 300 && t <= 400 ? { 2: 0 } : {},
      serial: t === 100 ? 'ok' : undefined,
    }));
    expect(r.serial.startsWith('ready\n')).toBe(true);
    expect(r.serial).toMatch(/a0=51[0-2] n=0/);
    expect(r.serial).toContain('OK');
    expect(r.serial).toMatch(/a0=51[0-2] n=1/);
    // D13 toggles every 250 ms or so (the loop also prints), so about 2 rises in 1.1 s
    expect(r.rises(13)).toBeGreaterThanOrEqual(2);
    expect(r.rises(13)).toBeLessThanOrEqual(3);
    // D9: 25% PWM from Timer1
    const last = r.outs[r.outs.length - 1].pins[9];
    expect(last.mode).toBe('output');
    expect(last.avg).toBeGreaterThan(0.22);
    expect(last.avg).toBeLessThan(0.28);
    expect(last.pwm).toBeGreaterThan(55);
    expect(r.outs[r.outs.length - 1].now).toBeCloseTo(1100, 3);
  });
});
