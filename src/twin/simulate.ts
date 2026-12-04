/**
 * Runs a board's firmware against the design without drawing anything, for
 * the assistant and the tests: what it printed, what each device did over
 * time, and where the moving parts ended up.
 */
import type { GeometryEngine } from '../core/kernel';
import { analyzeMechanism } from '../core/mechanism';
import type { Doc } from '../core/types';
import { DirectBoard } from './board';
import { pinName, type Firmware } from './protocol';
import type { SketchProblem } from './translate';
import { Twin } from './twin';
import { boardsIn, wiringNotes } from './wiring';

export interface TwinEvent {
  /** When, in seconds from the start. */
  at: number;
  /** A device's name or id. */
  device?: string;
  /** Buttons: held down (true) or let go (false). */
  press?: boolean;
  /** Potentiometers: knob position, 0 to 1. */
  value?: number;
  /** Text typed into the serial monitor. */
  serial?: string;
}

export interface TwinReport {
  ok: boolean;
  /** Why the firmware did not load. */
  errors: SketchProblem[];
  /** Why it stopped while running. */
  error?: { message: string; line?: number };
  serial: string;
  warnings: string[];
  wiring: Record<string, string>;
  /** Snapshots: each device's state and each moving body's angle (degrees about its axis). */
  timeline: Array<{ t: number; devices: Record<string, string>; angles: Record<string, number> }>;
  seconds: number;
}

export async function simulateBoard(doc: Doc, engine: GeometryEngine, opts: {
  board?: string;
  firmware?: Firmware;
  seconds: number;
  events?: TwinEvent[];
  /** Seconds between timeline snapshots. */
  every?: number;
}): Promise<TwinReport> {
  const board = opts.board ?? boardsIn(doc)[0];
  if (!board || !doc.nodes[board]) throw new Error('There is no Arduino Uno in the design. Add one from the component library (Electronics).');
  const setting = doc.run?.boards?.[board] ?? { links: {} };
  const fw = opts.firmware ?? setting.firmware;
  if (!fw) throw new Error(`${doc.nodes[board].name} has no firmware yet.`);
  const mech = analyzeMechanism(doc, engine);
  const twin = new Twin(doc, engine, mech, board, new DirectBoard());
  const wiring: Record<string, string> = {};
  for (const d of twin.devices) wiring[d.name] = Object.entries(d.pins).map(([r, p]) => `${r} ${pinName(p)}`).join(', ');
  const loaded = await twin.start(fw);
  const report: TwinReport = {
    ok: loaded.ok, errors: loaded.errors, serial: '', warnings: [...wiringNotes(doc, setting)], wiring, timeline: [], seconds: 0,
  };
  if (!loaded.ok) {
    report.warnings.push(...twin.warnings);
    return report;
  }
  const find = (name: string | undefined) => twin.devices.find((d) => d.id === name || d.name.toLowerCase() === (name ?? '').toLowerCase());
  const events = [...(opts.events ?? [])].sort((a, b) => a.at - b.at);
  const every = Math.max(0.01, opts.every ?? Math.max(0.05, opts.seconds / 40));
  const total = Math.min(Math.max(opts.seconds, 0.01), 120) * 1000;
  const snap = () => {
    const angles: Record<string, number> = {};
    for (const g of mech.groups) {
      const deg = Math.round(twin.motion.groupAngle(g.index) * 180 / Math.PI * 10) / 10;
      for (const id of g.bodies) angles[doc.nodes[id]?.name ?? id] = deg;
    }
    report.timeline.push({ t: Math.round(twin.now) / 1000, devices: twin.describe(), angles });
  };
  let next = 0;
  while (twin.now < total - 1e-9 && !twin.stopped) {
    while (events.length && events[0].at * 1000 <= twin.now + 1e-9) {
      const e = events.shift()!;
      if (e.serial) twin.send(e.serial);
      const d = find(e.device);
      if (e.device && !d) report.warnings.push(`There is no device called ${e.device} wired to the board.`);
      if (d && e.press !== undefined) { if (e.press) twin.pressed.add(d.id); else twin.pressed.delete(d.id); }
      if (d && e.value !== undefined) twin.knobs.set(d.id, Math.max(0, Math.min(1, e.value)));
    }
    if (twin.now >= next - 1e-9) {
      snap();
      next += every * 1000;
    }
    const until = Math.min(total, events.length ? Math.max(events[0].at * 1000, twin.now + 0.001) : total);
    await twin.step(Math.min(10, until - twin.now));
  }
  snap();
  report.serial = twin.serial;
  report.warnings.push(...twin.warnings);
  if (twin.error) report.error = twin.error;
  report.seconds = twin.now / 1000;
  return report;
}
