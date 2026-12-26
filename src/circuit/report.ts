/** What circuits did while they ran, in words and figures: for the assistant, and for a test run of a whole machine. */
import { partDef } from './parts';
import type { CircuitSim } from './sim';

interface Track { n: number; lit: number; changes: number; was: boolean | null; rpm: [number, number]; angle: [number, number]; amps: number; tones: Set<number>; colors: Set<string> }
const r = (v: number, d = 2) => Number(v.toFixed(d));
const span = (): [number, number] => [Infinity, -Infinity];
const widen = (s: [number, number], v: number) => { s[0] = Math.min(s[0], v); s[1] = Math.max(s[1], v); };
const range = (s: [number, number], d = 0) => (s[1] - s[0] < 0.5 ? `${r(s[0], d)}` : `${r(s[0], d)} to ${r(s[1], d)}`);
const TURNS = new Set(['motor', 'fan', 'stepper', 'stepper5']), SHOWS = new Set(['led', 'rgb', 'neopixel', 'seven', 'relay', 'solenoid']);

export class CircuitWatch {
  private parts = new Map<string, Track>();
  private pins = new Map<string, { circuit: string; net: string; label: string; v: [number, number]; sum: number; n: number }>();
  readonly serial = new Map<string, string>();

  constructor(private sim: CircuitSim, watch: { circuit: string; part: string; pin: string }[] = []) {
    const before = sim.onSerial;
    sim.onSerial = (key, text) => { before?.(key, text); this.serial.set(key, ((this.serial.get(key) ?? '') + text).slice(-40_000)); };
    for (const w of watch) {
      const u = sim.units.find((q) => q.circuit.id === w.circuit), net = u?.nets.of.get(`${w.part}.${w.pin}`);
      if (net) this.pins.set(`${w.circuit}/${w.part}.${w.pin}`, { circuit: w.circuit, net: net.name, label: `${w.part}.${w.pin}`, v: span(), sum: 0, n: 0 });
    }
  }

  /** Takes note of everything as it is now: call it after each slice. */
  sample() {
    for (const [key, live] of this.sim.live) {
      let t = this.parts.get(key);
      if (!t) this.parts.set(key, (t = { n: 0, lit: 0, changes: 0, was: null, rpm: span(), angle: span(), amps: 0, tones: new Set(), colors: new Set() }));
      const glows = live.glow ? Object.values(live.glow) : [], on = live.on ?? glows.some((g) => g.a > 0.12);
      t.n++; if (on) t.lit++;
      if (t.was !== null && t.was !== on) t.changes++;
      t.was = on;
      if (live.rpm !== undefined) widen(t.rpm, live.rpm);
      if (live.angle !== undefined) widen(t.angle, live.angle);
      if (live.amps !== undefined) t.amps = Math.max(t.amps, Math.abs(live.amps));
      if (live.tone) t.tones.add(Math.round(live.tone));
      if (on && t.colors.size < 6) for (const g of glows) if (g.a > 0.12) t.colors.add(g.c);
    }
    for (const w of this.pins.values()) {
      const u = this.sim.units.find((q) => q.circuit.id === w.circuit), v = u ? this.sim.volts(u, w.net) : null;
      if (v !== null) { widen(w.v, v); w.sum += v; w.n++; }
    }
  }

  /** What one circuit did. */
  of(id: string, tail = 1200) {
    const { sim } = this, u = sim.units.find((q) => q.circuit.id === id);
    if (!u) return null;
    const c = u.circuit, did: Record<string, string> = {}, boards: Record<string, unknown> = {};
    for (const p of c.parts) {
      const def = partDef(p.type), key = `${id}/${p.ref}`, live = sim.live.get(key), t = this.parts.get(key);
      if (def.runs) {
        const s = sim.boards.find((b) => b.key === key)?.status, said = this.serial.get(key) ?? '';
        boards[p.ref] = { state: s?.state ?? 'no code', ...(s?.errors?.length ? { errors: s.errors.slice(0, 8).map((e) => `line ${e.line}: ${e.message}`) } : {}), ...(s?.error ? { stopped_at: `${s.error.line ? `line ${s.error.line}: ` : ''}${s.error.message}` } : {}), ...(said ? { serial: said.length > tail ? `…${said.slice(-tail)}` : said } : {}) };
        continue;
      }
      if (!live || !t?.n) continue;
      const words: string[] = [], share = Math.round((100 * t.lit) / t.n);
      if (live.burnt) words.push(`damaged: ${live.burnt}`);
      if (SHOWS.has(def.sim)) words.push(share === 0 ? 'never on' : `on ${share}% of the time, changed ${t.changes} time${t.changes === 1 ? '' : 's'}${t.colors.size > 1 ? `, colours ${[...t.colors].join(' ')}` : ''}`);
      if (TURNS.has(def.sim) && Number.isFinite(t.rpm[0])) words.push(Math.max(Math.abs(t.rpm[0]), Math.abs(t.rpm[1])) < 1 ? 'did not turn' : `turned at ${range(t.rpm)} rpm`, ...(t.amps ? [`up to ${r(t.amps)} A`] : []));
      if (def.sim === 'servo' && Number.isFinite(t.angle[0])) words.push(`angle ${range(t.angle)}°`);
      if (def.sim === 'buzzer') words.push(t.tones.size ? `sounded ${[...t.tones].slice(0, 8).join(', ')} Hz` : share ? 'sounded' : 'silent');
      if (live.text) words.push(`shows "${live.text.replace(/\n/g, ' / ')}"`);
      if (live.bitmap) { let dots = 0; for (const ch of live.bitmap) for (let v = parseInt(ch, 16); v; v >>= 1) dots += v & 1; words.push(dots ? `shows a picture with ${dots} dots lit` : 'is blank'); }
      const phone = sim.phone.get(key); if (phone) words.push(`sent to the phone: ${phone.slice(-300)}`);
      if (live.note) words.push(live.note);
      if (words.length) did[`${p.ref}${p.name ? ` (${p.name})` : ''}`] = words.join('; ');
    }
    const pins = Object.fromEntries([...this.pins.values()].filter((w) => w.circuit === id && w.n).map((w) => [w.label, w.v[1] - w.v[0] < 0.02 ? `${r(w.sum / w.n)} V` : `${r(w.v[0])} to ${r(w.v[1])} V, ${r(w.sum / w.n)} V on average`]));
    const problems = sim.problems.filter((p) => !p.circuit || p.circuit === id).map((p) => p.text);
    return { circuit: c.name, ...(Object.keys(boards).length ? { boards } : {}), ...(Object.keys(did).length ? { parts: did } : {}), ...(Object.keys(pins).length ? { pins } : {}), problems: [...new Set(problems)].slice(0, 20) };
  }
}
