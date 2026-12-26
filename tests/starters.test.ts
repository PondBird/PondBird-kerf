import { describe, expect, it } from 'vitest';
import { STARTERS } from '../src/circuit/starters';
import { makePcb } from '../src/circuit/pcb';
import { sim } from './circuit-kit';

const start = (id: string) => STARTERS.find((s) => s.id === id)!.make();
describe('circuit starters', () => {
  it('all lay out and route with every wire kept', () => {
    for (const s of STARTERS) for (const c of s.make()) {
      const { state, issues } = makePcb(structuredClone(c));
      expect(state.left, `${s.id} ${c.name}`).toEqual([]);
      expect(issues.filter((i) => i.serious).map((i) => i.text), `${s.id} ${c.name}`).toEqual([]);
    }
  });
  it('button and light: the LED follows the button', async () => {
    const s = await sim(...start('blink')); await s.step(200);
    expect(s.errors()).toBe(''); expect(s.part('D1').glow!.lens.a).toBeLessThan(0.05);
    s.set('S1', 'pressed', 1); await s.step(200);
    expect(s.part('D1').glow!.lens.a).toBeGreaterThan(0.4); expect(s.notes()).toBe('');
  });
  it('avoiding robot: drives, then backs off when something is near', async () => {
    const s = await sim(...start('avoider')); s.set('U3', 'cm', 200); await s.step(600);
    expect(s.errors()).toBe(''); expect(s.notes()).toBe(''); const go = s.part('M1').rpm!; expect(go).toBeGreaterThan(80); expect(s.part('M2').rpm!).toBeGreaterThan(80);
    s.set('U3', 'cm', 10); await s.step(400); expect(s.part('M1').rpm!).toBeLessThan(0);
  });
  it('radio robot: the stick on one circuit turns the motors on the other', async () => {
    const [tx, rx] = start('radio'), s = await sim(tx, rx); await s.step(500);
    expect(s.errors()).toBe(''); expect(s.notes()).toBe(''); expect(Math.abs(s.part('M1', rx).rpm!)).toBeLessThan(2);
    s.set('JS1', 'y', 100); await s.step(700); expect(s.part('M1', rx).rpm!).toBeGreaterThan(100); expect(s.part('M2', rx).rpm!).toBeGreaterThan(100);
    s.set('S1', 'pressed', 1); await s.step(200); expect(s.part('BZ1', rx).on || s.part('BZ1', rx).tone).toBeTruthy();
  });
  it('wired controller: stick drives, buttons work the arm', async () => {
    const s = await sim(...start('wired')); await s.step(300); s.set('JS1', 'y', 100); s.set('S1', 'pressed', 1); await s.step(1200);
    expect(s.errors()).toBe(''); expect(s.notes()).toBe(''); expect(s.part('M1').rpm!).toBeGreaterThan(80); expect(s.part('M3').angle!).toBeGreaterThan(150);
  });
  it('weather display: writes to the screen', async () => {
    const s = await sim(...start('weather')); await s.step(600);
    expect(s.errors()).toBe(''); expect(s.notes()).toBe(''); expect(s.part('DS1').bitmap).toMatch(/[1-9a-f]/); expect(s.out('U1')).toMatch(/\d/);
  });
  it('FPGA counter: counts, and holds while the button is pressed', async () => {
    const s = await sim(...start('fpga')); await s.step(200);
    expect(s.errors()).toBe(''); expect(s.notes()).toBe(''); const at = () => Object.entries(s.part('DS1').glow!).filter(([, g]) => g.a > 0.1).map(([k]) => k).join(); const zero = at(); await s.step(600); const one = at(); expect(one).not.toBe(zero);
    s.set('S1', 'pressed', 1); await s.step(700); expect(at()).toBe(one);
  }, 60000);
});
