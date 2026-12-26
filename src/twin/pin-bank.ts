/** A board's pins, as code sets and reads them, with what happened to each during a slice. */
import type { BoardProfile } from './profiles';
import type { PinMode, PinReport, SliceInput } from './protocol';

interface Pin { mode: PinMode; down: boolean; out: number; since: number; acc: number; rises: number; pwm?: { hz: number; duty: number } }
export class PinBank {
  readonly pins = new Map<number, Pin>();
  edges: [number, number, 0 | 1][] = [];
  input: SliceInput = { until: 0, drive: {}, volts: {}, echo: {} };
  private groups = new Map<number, number[]>();
  private from = 0;
  /** When each trigger pin last ended a pulse. */
  readonly pulsed = new Map<number, number>();
  constructor(readonly profile: BoardProfile, private readonly now: () => number) { for (const k of Object.keys(profile.pins)) this.pins.set(Number(k), { mode: 'input', down: false, out: 0, since: 0, acc: 0, rises: 0 }); }
  begin(input: SliceInput) {
    this.input = input; this.edges = []; this.from = this.now();
    this.groups = new Map((input.joined ?? []).flatMap((g) => g.map((n) => [n, g] as const)));
    for (const p of this.pins.values()) { p.acc = 0; p.rises = 0; p.since = this.from; }
  }
  mode(i: number, m: PinMode, down = false) { const p = this.pins.get(i)!; p.mode = m; p.down = down; if (m !== 'output') p.pwm = undefined; }
  private put(i: number, v: number) { const p = this.pins.get(i)!, t = this.now(); p.acc += p.out * (t - Math.max(p.since, this.from)); p.since = t; if (v >= 0.5 && p.out < 0.5) p.rises++; p.out = v; return p; }
  set(i: number, l: 0 | 1) { const p = this.pins.get(i)!, was = p.out >= 0.5; p.pwm = undefined; this.put(i, l); if (was !== (l === 1)) { if (p.mode === 'output' && this.edges.length < 6000) this.edges.push([this.now(), i, l]); if (!l) this.pulsed.set(i, this.now()); } }
  pwm(i: number, hz: number, duty: number) { const p = this.put(i, Math.max(0, Math.min(1, duty))); p.mode = 'output'; p.pwm = { hz, duty: Math.max(0, Math.min(1, duty)) }; }
  read(i: number): 0 | 1 {
    const p = this.pins.get(i)!;
    if (p.mode === 'output') return p.out >= 0.5 ? 1 : 0;
    for (const j of this.groups.get(i) ?? []) { const q = this.pins.get(j); if (j !== i && q?.mode === 'output' && !q.pwm) return q.out >= 0.5 ? 1 : 0; }
    // the echo of an ultrasonic sensor, between the pulses it was sent
    const e = this.input.echo[i];
    if (e) { const at = this.pulsed.get(e.trig), t = this.now(); if (at === undefined) return 0; const a = at + 0.45, b = a + (e.mm === null ? 38 : (e.mm * 2) / 343); return t >= a && t < b ? 1 : 0; }
    const d = this.input.drive[i];
    if (d !== undefined) return d;
    if (this.input.volts[i] !== undefined) return this.input.volts[i] > this.profile.logic / 2 ? 1 : 0;
    return p.mode === 'pullup' ? 1 : 0;
  }
  /** When a pin will next change by itself: the echo's start or end. */
  nextChange(i: number): number | null { const e = this.input.echo[i], at = e && this.pulsed.get(e.trig), t = this.now(); if (at === undefined || !e) return null; const a = at + 0.45, b = a + (e.mm === null ? 38 : (e.mm * 2) / 343); return t < a ? a : t < b ? b : null; }
  report(): Record<number, PinReport> {
    const t = this.now(), span = Math.max(1e-9, t - this.from), out: Record<number, PinReport> = {};
    for (const [i, p] of this.pins) {
      const avg = Math.min(1, Math.max(0, (p.acc + p.out * (t - Math.max(p.since, this.from))) / span)), us = p.pwm ? (p.pwm.duty / p.pwm.hz) * 1e6 : 0;
      out[i] = { mode: p.mode, level: p.mode === 'output' && p.pwm ? (p.pwm.duty >= 0.5 ? 1 : 0) : this.read(i), avg, rises: p.rises, ...(p.down ? { pull: 'down' as const } : {}), ...(p.pwm ? { pwm: Math.round(p.pwm.duty * 255), ...(p.pwm.hz >= 30 && p.pwm.hz <= 400 && us >= 300 && us <= 2700 ? { servo: Math.max(0, Math.min(180, ((us - 500) / 2000) * 180)) } : {}), ...(p.pwm.duty > 0.01 && p.pwm.duty < 0.99 && p.pwm.hz >= 40 && p.pwm.hz <= 20000 ? { tone: p.pwm.hz } : {}) } : {}) };
    }
    return out;
  }
}
