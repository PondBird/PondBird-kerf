/**
 * The Circuit workspace's state: which circuit is open and how it is looked at,
 * what is selected, and the circuits running in real time. The circuits
 * themselves are in the design, so undo, saving and files work as for parts.
 */
import type { Store } from '../core/store';
import type { Doc } from '../core/types';
import { makeBoard } from '../twin/board';
import { addPart, cleanCircuit, connect, getPart, layOutBench, netsOf, newCircuit, removePart, type Nets } from './model';
import { route } from './pcb';
import { refreshPlaced, takeOut } from './placed';
import { drawing, type Drawing } from './schematic';
import { CircuitSim, SLICE } from './sim';
import type { Circuit, PinRef } from './types';

export type Selected = { kind: 'parts'; refs: string[] } | { kind: 'wire'; id: string } | null;
export type RunState = 'off' | 'starting' | 'on' | 'paused';

export interface SessionHost {
  store: Store;
  tryApply<T>(label: string, fn: (d: Doc) => T): T | undefined;
  emit(): void;
}

/** What a running circuit depends on: a change of any of these starts it again. */
const makeup = (list: Circuit[]) => JSON.stringify(list.map((c) => [c.id, c.parts.map((p) => [p.ref, p.type, p.opts, p.plug]), c.wires.map((w) => [w.a, w.b])]));
const codeOf = (list: Circuit[]) => JSON.stringify(list.map((c) => c.code));
const SERIAL_KEEP = 24_000;

export class CircuitSession {
  private id: string | null = null;
  view: 'circuit' | 'pcb' = 'circuit';
  look: 'flat' | '3d' = 'flat';
  selected: Selected = null;
  /** The pin a wire is being drawn from. */
  wiring: PinRef | null = null;
  /** The bottom panel: closed, or what it shows. Closed to begin with on a phone, where it would leave no room for the circuit. */
  dock: 'code' | 'serial' | 'checks' | null = globalThis.innerWidth < 760 ? null : 'code';
  /** The board whose code and messages are shown. */
  board: string | null = null;
  run: RunState = 'off';
  sim: CircuitSim | null = null;
  /** The code changed since it started. */
  stale = false;
  /** How fast it runs against real time, 0 to 1. */
  rate = 1;
  readonly controls: Record<string, Record<string, number>> = {};
  readonly serial = new Map<string, string>();
  /** Called after each piece of time, about 60 times a second. */
  onTick: (() => void) | null = null;
  private started = { makeup: '', code: '' };
  private again = 0;
  private netMemo: { of: Circuit; nets: Nets } | null = null;
  private drawMemo: { key: string; drawing: Drawing } | null = null;

  constructor(private host: SessionHost) {}

  get list(): Circuit[] { return this.host.store.doc.circuits ?? []; }
  get current(): Circuit | null { return this.list.find((c) => c.id === this.id) ?? this.list[0] ?? null; }

  reset() { this.stop(); this.id = null; this.selected = null; this.wiring = null; this.board = null; this.view = 'circuit'; for (const k of Object.keys(this.controls)) delete this.controls[k]; this.serial.clear(); }

  open(id: string) { this.id = id; this.selected = null; this.wiring = null; this.board = null; if (!this.current?.pcb) this.view = 'circuit'; this.host.emit(); }

  /** Opens a circuit at its schematic or its board, for the assistant to show what it did. */
  show(id: string, view: 'circuit' | 'pcb', board?: string) {
    if (this.current?.id !== id) { this.id = id; this.selected = null; this.wiring = null; this.board = null; }
    this.view = view === 'pcb' && this.current?.pcb ? 'pcb' : 'circuit';
    if (view === 'pcb') this.look = '3d';
    if (board) { this.board = board; if (!(globalThis.innerWidth < 760)) this.dock = 'code'; }
    this.host.emit();
  }
  /** The open circuit, made first when the design has none. */
  ensure(name?: string): Circuit {
    if (this.current && !name) return this.current;
    const made = newCircuit(name ?? 'Circuit 1');
    this.host.store.apply('New circuit', (d) => { (d.circuits ??= []).push(made); });
    this.id = made.id; this.selected = null; this.board = null; this.view = 'circuit';
    return this.current!;
  }
  add(circuit: Circuit, label = 'Add circuit') {
    this.host.store.apply(label, (d) => { (d.circuits ??= []).push(structuredClone(circuit)); });
    this.open(circuit.id);
  }
  duplicate() {
    const c = this.current; if (!c) return;
    const copy = cleanCircuit({ ...structuredClone(c), id: newCircuit().id, name: this.freeName(`${c.name} copy`), placed: undefined })!;
    for (const p of copy.parts) delete p.body;
    this.add(copy, 'Duplicate circuit');
  }
  freeName(base: string): string { const had = new Set(this.list.map((c) => c.name)); if (!had.has(base)) return base; for (let i = 2; ; i++) if (!had.has(`${base} ${i}`)) return `${base} ${i}`; }
  remove() {
    const c = this.current; if (!c) return;
    this.host.store.apply('Delete circuit', (d) => { const gone = d.circuits?.find((q) => q.id === c.id); if (gone?.placed) takeOut(d, gone); d.circuits = d.circuits?.filter((q) => q.id !== c.id); if (!d.circuits?.length) delete d.circuits; });
    this.id = null; this.selected = null; this.view = 'circuit'; this.host.emit();
  }

  /** Changes the open circuit as one step of undo. Says what is wrong when it cannot be done. */
  edit<T>(label: string, fn: (c: Circuit) => T): T | undefined {
    const id = this.ensure().id;
    return this.host.tryApply(label, (d) => { const c = d.circuits!.find((q) => q.id === id)!, r = fn(c); layOutBench(c); refreshPlaced(d, c); return r; });
  }

  deleteParts(refs: string[]) {
    this.edit(refs.length > 1 ? `Delete ${refs.length} parts` : `Delete ${refs[0]}`, (c) => { for (const r of refs) removePart(c, r); if (c.pcb) route(c); });
  }
  /** Copies parts, and the wires between them, a little way off. */
  copyParts(refs: string[]) {
    const made = this.edit(refs.length > 1 ? 'Duplicate parts' : `Duplicate ${refs[0]}`, (c) => {
      const name = new Map<string, string>();
      for (const r of refs) { const p = getPart(c, r), n = addPart(c, { type: p.type, opts: p.opts, at: [p.at[0] + 3, p.at[1] - 3], turn: p.turn, ...(p.name ? { name: p.name } : {}) }); name.set(p.ref, n.ref); if (c.code[p.ref]) c.code[n.ref] = structuredClone(c.code[p.ref]); }
      for (const w of [...c.wires]) if (name.has(w.a.part) && name.has(w.b.part)) connect(c, { part: name.get(w.a.part)!, pin: w.a.pin }, { part: name.get(w.b.part)!, pin: w.b.pin }, w.color);
      return [...name.values()];
    });
    if (made) this.select({ kind: 'parts', refs: made });
  }
  /** How many wires end on a pin. */
  wires(part: string, pin: string): number { return this.current?.wires.filter((w) => (w.a.part === part && w.a.pin === pin) || (w.b.part === part && w.b.pin === pin)).length ?? 0; }

  // ------------------------------------------------------------ what is drawn

  get nets(): Nets {
    const c = this.current;
    if (!c) return { list: [], of: new Map() };
    if (this.netMemo?.of !== c) this.netMemo = { of: c, nets: netsOf(c) };
    return this.netMemo.nets;
  }
  /** The schematic's lines, worked out again only when something on it has moved. */
  get drawing(): Drawing {
    const c = this.current; if (!c) return { lines: [], dots: [], marks: [], nets: this.nets };
    const key = JSON.stringify([c.id, c.parts.map((p) => [p.ref, p.type, p.opts, p.at, p.turn, p.plug]), c.wires.map((w) => [w.id, w.a, w.b])]);
    if (this.drawMemo?.key !== key) this.drawMemo = { key, drawing: drawing(c, this.nets) };
    return this.drawMemo.drawing;
  }

  select(s: Selected) {
    const had = this.selected;
    if (JSON.stringify(had) === JSON.stringify(s)) return;
    this.selected = s && s.kind === 'parts' && !s.refs.length ? null : s;
    if (s?.kind === 'parts' && s.refs.length === 1 && this.current?.code[s.refs[0]] !== undefined) this.board = s.refs[0];
    this.host.emit();
  }
  /** The selected parts and wire that still exist. */
  get parts(): string[] { const c = this.current, s = this.selected; return c && s?.kind === 'parts' ? s.refs.filter((r) => c.parts.some((p) => p.ref === r)) : []; }
  get wire() { const s = this.selected; return s?.kind === 'wire' ? this.current?.wires.find((w) => w.id === s.id) ?? null : null; }

  /** A pin was clicked: a wire starts there, or ends there. */
  touchPin(pin: PinRef) {
    const from = this.wiring;
    if (!from) { this.wiring = pin; this.selected = null; this.host.emit(); return; }
    this.wiring = null;
    if (from.part === pin.part && from.pin === pin.pin) { this.host.emit(); return; }
    const w = this.edit('Add wire', (c) => connect(c, from, pin));
    if (w) this.select({ kind: 'wire', id: w.id }); else this.host.emit();
  }
  cancelWiring() { if (!this.wiring) return false; this.wiring = null; this.host.emit(); return true; }

  // ------------------------------------------------------------ running

  get running() { return this.run !== 'off'; }

  /** Starts every circuit of the design together, so that boards can talk to each other by radio. */
  async start(fresh = true) {
    this.end();
    const list = this.list; if (!list.length) return;
    if (fresh) this.serial.clear();
    const sim = new CircuitSim(list, { makeBoard, controls: this.controls });
    this.sim = sim; this.run = 'starting'; this.stale = false; this.rate = 1;
    this.started = { makeup: makeup(list), code: codeOf(list) };
    sim.onSerial = (key, text) => { this.serial.set(key, ((this.serial.get(key) ?? '') + text).slice(-SERIAL_KEEP)); };
    this.host.emit();
    await sim.load();
    if (this.sim !== sim) return;
    this.run = 'on'; this.host.emit();
    void this.loop(sim);
  }
  private end() { const s = this.sim; this.sim = null; s?.dispose(); }
  stop() { if (this.run === 'off' && !this.sim) return; clearTimeout(this.again); this.end(); this.run = 'off'; this.stale = false; this.host.emit(); this.onTick?.(); }
  pause(on = this.run === 'on') { if (this.run === 'on' || this.run === 'paused') { this.run = on ? 'paused' : 'on'; this.host.emit(); } }

  private async loop(sim: CircuitSim) {
    let last = performance.now(), owed = 0, seen = 0;
    while (this.sim === sim) {
      const now = performance.now();
      if (this.run === 'on') owed = Math.min(owed + now - last, 80);
      const spent = now - last; last = now;
      const n = Math.floor(owed / SLICE);
      if (n && this.run === 'on') {
        const t0 = performance.now();
        try { await sim.step(n * SLICE); } catch (e) { sim.problems.push({ key: 'x', ref: '', circuit: '', text: `The simulation stopped: ${e instanceof Error ? e.message : String(e)}`, serious: true }); this.run = 'paused'; }
        if (this.sim !== sim) return;
        owed -= n * SLICE; void t0;
        if (spent > 0) this.rate += (Math.min(1, (n * SLICE) / Math.max(spent, n * SLICE)) - this.rate) * 0.05;
      }
      this.onTick?.();
      if (sim.problems.length !== seen) { seen = sim.problems.length; this.host.emit(); }
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
  }

  /** After a change to the design: a running circuit starts again when its parts or wires changed. */
  changed() {
    if (!this.sim) return;
    const list = this.list;
    if (!list.length) { this.stop(); return; }
    if (makeup(list) !== this.started.makeup) { this.started.makeup = makeup(list); clearTimeout(this.again); this.again = setTimeout(() => { if (this.sim) void this.start(false); }, 150) as unknown as number; }
    else this.stale = codeOf(list) !== this.started.code;
  }

  key(ref: string, c = this.current) { return `${c?.id ?? ''}/${ref}`; }
  /** Voltage of a net of the open circuit, against ground; null when it is not running. */
  volts(net: string): number | null { const u = this.sim?.units.find((q) => q.circuit.id === this.current?.id); return u ? this.sim!.volts(u, net) : null; }
  live(ref: string) { return this.sim?.live.get(this.key(ref)); }
  setControl(ref: string, name: string, value: number) { const k = this.key(ref); (this.controls[k] ??= {})[name] = value; this.sim?.setControl(k, name, value); }
  control(ref: string, name: string, fallback: number) { return this.controls[this.key(ref)]?.[name] ?? fallback; }
}
