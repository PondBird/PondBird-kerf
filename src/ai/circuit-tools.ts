/**
 * Circuit Build for the assistant: finding parts, building and changing circuits, writing code for their
 * boards, running them and reading what happened, laying out the printed board, and putting them in the design.
 */
import { Vector3 } from 'three';
import { z } from 'zod';
import { CONTROLS, KEYPAD_KEYS, REMOTE_KEYS } from '../circuit/devices';
import { addPart, cleanOptions, connect, disconnect, getPart, layOutBench, netsOf, newCircuit, pinRef, removePart, setProgram } from '../circuit/model';
import { CIRCUIT_PARTS, findPartDef, optsOf, partDef, pinsOf } from '../circuit/parts';
import { MASKS, canBeOn, checkPcb, growPcb, makePcb, newPcb, onPcb, route, updatePcb } from '../circuit/pcb';
import { bodiesOf, couldBe, isPlaced, missing, partFrame, placeCircuit, refreshPlaced } from '../circuit/placed';
import { CircuitWatch } from '../circuit/report';
import { schematicSvg, tidySchematic } from '../circuit/schematic';
import { CircuitSim, SLICE } from '../circuit/sim';
import { PART_CATEGORIES, type Circuit, type CircuitPart, type Language, type PartDef } from '../circuit/types';
import type { Doc, Vec3 } from '../core/types';
import { makeBoard } from '../twin/board';
import { profileOf } from '../twin/profiles';
import { canDraw, num, ok, r, vec3, withImage, worldBox, type ToolContext, type ToolOutcome } from './toolkit';

const which = z.string().describe('The circuit\'s id or name. Leave out for the only one, or the last one made').optional();
const LANGUAGES = ['arduino', 'python', 'verilog'] as const;

export const actSchema = z.array(z.object({
  at: num('At this many seconds'),
  part: z.string().describe('A button, knob, sensor or board; "Controller.S1" for one in another circuit'),
  set: z.string().describe('Which of its controls, when it has several: x, y, sw, temp, humidity, pitch').optional(),
  value: z.union([z.number(), z.string()]).describe('A button 1 or 0, a distance in cm, a knob 0 to 100, a joystick -100 to 100, a keypad or remote key by its name').optional(),
  send: z.string().describe('Text to type into a board\'s serial monitor, or to send from a phone to an HC-05').optional(),
})).describe('What a person or the world does while it runs, e.g. [{"at": 0.5, "part": "S1", "value": 1}, {"at": 1, "part": "S1", "value": 0}]');

export const circuitSchemas = {
  circuit_parts: z.object({
    search: z.string().describe('What it should do or be called: "motor driver", "distance", "display"').optional(),
    types: z.array(z.string()).describe('Part types to read in full: every pin, setting and note').optional(),
  }),
  build_circuit: z.object({
    circuit: z.string().describe('Id or name of a circuit to change. Leave out to make a new one').optional(),
    name: z.string().describe('What to call it').optional(),
    parts: z.array(z.object({
      ref: z.string().describe('Its designator, used in wires: U1, R1, M1'),
      type: z.string().describe('Part type from the list, like arduino-nano. Not needed for a part that is there already').optional(),
      set: z.record(z.string(), z.union([z.string(), z.number()])).describe('Its settings, like {"value": "220"} or {"color": "Green"}').optional(),
      name: z.string().describe('What it is for: "Left motor"').optional(),
    })).describe('Parts to add, or to change when the ref exists').optional(),
    wires: z.array(z.string()).describe('Each joins two pins: "U1.D9 R1.1"').optional(),
    code: z.array(z.object({ part: z.string(), language: z.enum(LANGUAGES).optional(), code: z.string() })).describe('Programs for its boards').optional(),
    remove: z.array(z.string()).describe('Refs of parts to take away, with their wires').optional(),
    unwire: z.array(z.string()).describe('Wires to take away: "U1.D9 R1.1", or "U1.D9" for every wire on that pin').optional(),
  }),
  read_circuit: z.object({ circuit: which }),
  write_code: z.object({
    circuit: which,
    part: z.string().describe('The board it is for, like U1'),
    language: z.enum(LANGUAGES).describe('arduino for Uno, Nano, ESP32 and Pico; python for Pico and Raspberry Pi; verilog for the FPGA').optional(),
    code: z.string().describe('The whole program').optional(),
    replace: z.array(z.object({ old: z.string(), new: z.string() })).describe('Instead of code: exact pieces of the program that is there, and what to put in their place').optional(),
  }),
  run_circuit: z.object({
    circuit: which,
    seconds: num('How long to run it, 0.1 to 20. Default 3').optional(),
    controls: actSchema.optional(),
    watch: z.array(z.string()).describe('Pins whose voltage to report, like "U1.D9"').optional(),
  }),
  make_pcb: z.object({
    circuit: which,
    off_board: z.array(z.string()).describe('Refs to keep off the board, joined to it by a connector').optional(),
    color: z.enum(Object.keys(MASKS) as [string, ...string[]]).optional(),
    width: num('Board width in mm, to make it larger than Kerf chose').optional(),
    height: num('Board height in mm').optional(),
    places: z.record(z.string(), z.object({ x: z.number(), y: z.number(), turn: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional() })).describe('Parts that must be in a certain place, mm from the middle of the board; the rest are arranged round them').optional(),
  }),
  add_circuit_to_design: z.object({
    circuit: which,
    as: z.enum(['board', 'circuit']).describe('board: the printed circuit board. circuit: the breadboard as it was built'),
    use: z.record(z.string(), z.string()).describe('Parts that are bodies in the design already, by ref: {"M1": "p4"}. They must be the same component').optional(),
    place: z.record(z.string(), z.object({ position: vec3('World position of its origin, mm'), rotation: vec3('Degrees').optional() })).describe('Where to put its bodies: "board" for the circuit board or breadboard, or the ref of a part that stands apart ("BT1"). A board\'s origin is the middle of its underside; the rest stand on theirs').optional(),
  }),
};

export const CIRCUIT_DESCRIPTIONS = {
  circuit_parts: 'Lists electronic parts for circuits: with search, those that fit; with types, their pins (exact names for wires), settings and what to know about them.',
  build_circuit: 'Makes an electronic circuit, or changes one, in one call: parts, wires between their pins and code for their boards. Kerf draws the schematic, sets it out on a breadboard and runs it for a moment to look for faults. Everything that can be done is done, and what could not be is listed.',
  read_circuit: 'Gives a whole circuit: its parts and settings, wires, nets, code, and circuit board.',
  write_code: 'Writes the program of a board in a circuit (Arduino C++, Python or Verilog) and checks that it compiles and runs.',
  run_circuit: 'Runs the design\'s circuits with real voltages and currents and their code, and reports what each part did: lights, motors, displays, serial messages, voltages, and anything damaged or wired wrong. All circuits run together, so radios can talk.',
  make_pcb: 'Makes a printed circuit board from a circuit: places the parts, lays the copper tracks and checks it can be made and matches the wiring. Call it again to do it again after a change.',
  add_circuit_to_design: 'Puts a circuit in the 3D design as bodies with real sizes and weights: its board or breadboards, and its motors, batteries and other parts that stand apart. In Simulate its code then runs, its motors push and its distance, limit and motion sensors see the world.',
};

export const CIRCUIT_TOOLS: Record<string, (ctx: ToolContext, input: any, signal?: AbortSignal) => Promise<ToolOutcome>> = {
  circuit_parts: findParts, build_circuit: buildCircuit, read_circuit: readCircuit, write_code: writeCode, run_circuit: runCircuit, make_pcb: pcbOf, add_circuit_to_design: addToDesign,
};

// ---------------------------------------------------------------- telling

/** Every part there is, by kind, in few words: for the assistant's instructions. */
export const circuitCatalog = () => PART_CATEGORIES.map((c) => `- ${c}: ${CIRCUIT_PARTS.filter((d) => d.category === c).map((d) => d.id).join(', ')}`).join('\n');

const settings = (d: PartDef) => Object.fromEntries((d.options ?? []).map((o) => [o.key, `${(o.values ?? []).join(' | ')}${o.free ? ', or any value' : ''}${o.unit ? ` (${o.unit})` : ''}; default ${o.default}`]));
const controlWords = (d: PartDef) => (CONTROLS[d.sim] ?? []).map((q) => (q.kind === 'keys' ? `${q.key}: a key by its name` : q.kind ? `${q.key}: 1 or 0` : `${q.key}: ${q.min} to ${q.max}${q.unit ? ` ${q.unit}` : ''}`));
function said(d: PartDef) {
  const p = pinsOf({ type: d.id, opts: {} });
  return { type: d.id, name: d.name, about: d.summary, pins: p.map((q) => q.id).join(' '), ...(d.options?.length ? { settings: settings(d) } : {}), ...(controlWords(d).length ? { controls: controlWords(d) } : {}), ...(d.runs ? { languages: profileOf(d.runs).languages.join(', ') } : {}) };
}
const wireText = (w: Circuit['wires'][number]) => `${w.a.part}.${w.a.pin} ${w.b.part}.${w.b.pin}`;
const partText = (p: CircuitPart) => ({ ref: p.ref, type: p.type, ...(Object.keys(p.opts).length ? { set: p.opts } : {}), ...(p.name ? { name: p.name } : {}), ...(p.body ? { body: p.body } : {}) });
const pcbText = (c: Circuit) => (c.pcb ? { size_mm: [r(c.pcb.width, 1), r(c.pcb.height, 1), 1.6], color: c.pcb.color, places: Object.fromEntries(Object.entries(c.pcb.places).map(([k, v]) => [k, { x: r(v.at[0], 2), y: r(v.at[1], 2), turn: v.turn }])), ...(c.pcb.off.length ? { off_board: c.pcb.off } : {}) } : null);

/** The circuits of a design in the state sent with each message. Short code is there whole. */
export function describeCircuits(doc: Doc): string {
  const list = doc.circuits ?? [];
  if (!list.length) return '';
  let room = 6000;
  const told = list.map((c) => {
    const code = Object.fromEntries(Object.entries(c.code).map(([ref, p]) => { const fits = p.language !== 'hex' && p.code.length < room; if (fits) room -= p.code.length; return [ref, { language: p.language, ...(fits ? { code: p.code } : { lines: p.code.split('\n').length, note: 'read_circuit gives it' }) }]; }));
    return { id: c.id, name: c.name, parts: c.parts.map((p) => [p.ref, p.type, ...Object.values(p.opts), ...(p.name ? [p.name] : []), ...(p.body ? [`body ${p.body}`] : [])].join(' ')), wires: c.wires.map(wireText).join(', '), ...(Object.keys(code).length ? { code } : {}), ...(c.pcb ? { pcb_mm: [r(c.pcb.width, 1), r(c.pcb.height, 1)] } : {}), ...(c.placed ? { in_design_as: c.placed.as } : {}) };
  });
  return `\nCircuits: ${JSON.stringify(told)}`;
}

// ---------------------------------------------------------------- finding and changing

function find(doc: Doc, name: string | undefined): Circuit {
  const list = doc.circuits ?? [];
  if (!list.length) throw new Error('This design has no circuit yet. Make one with build_circuit.');
  if (!name) return list[list.length - 1];
  const q = name.trim().toLowerCase(), hit = list.find((c) => c.id === name) ?? list.find((c) => c.name.toLowerCase() === q) ?? list.find((c) => c.name.toLowerCase().includes(q));
  if (!hit) throw new Error(`There is no circuit "${name}". There ${list.length === 1 ? 'is' : 'are'}: ${list.map((c) => `${c.name} (${c.id})`).join(', ')}.`);
  return hit;
}
/** After a change: set out on the breadboards, its board and its bodies in the design brought up to date. */
function settle(d: Doc, c: Circuit) {
  layOutBench(c);
  if (c.pcb) try { updatePcb(c); } catch { delete c.pcb; }
  refreshPlaced(d, c);
}
const ends = (w: string): [string, string] => {
  const m = w.trim().split(/\s*(?:->|=>|–|—|,|\bto\b)\s*|\s+/i).filter(Boolean);
  if (m.length !== 2) throw new Error(`"${w}" should be two pins with a space between, like "U1.D9 R1.1".`);
  return [m[0], m[1]];
};

/** Runs circuits unseen for a moment. */
async function trial(list: Circuit[], ms: number, o: { signal?: AbortSignal; watch?: { circuit: string; part: string; pin: string }[]; each?: (sim: CircuitSim, ms: number) => void } = {}) {
  const sim = new CircuitSim(structuredClone(list), { makeBoard });
  const seen = new CircuitWatch(sim, o.watch);
  try {
    await sim.load();
    let clock = performance.now();
    for (let t = 0; t < ms; t += SLICE) {
      o.each?.(sim, t);
      await sim.step(SLICE);
      seen.sample();
      if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      if (performance.now() - clock > 25) { await new Promise((go) => setTimeout(go)); clock = performance.now(); }
    }
    return { sim, of: (id: string) => seen.of(id)! };
  } finally { sim.dispose(); }
}
/** What is wrong with a circuit as it is: its faults and its code's errors after a third of a second. */
async function check(doc: Doc, c: Circuit, signal?: AbortSignal) {
  const { of } = await trial(doc.circuits ?? [c], 350, { signal }), what = of(c.id), boards = Object.entries((what.boards ?? {}) as Record<string, { state: string; errors?: string[]; stopped_at?: string }>);
  const code = boards.flatMap(([ref, b]) => [...(b.errors ?? []).map((e) => `${ref} ${e}`), ...(b.stopped_at ? [`${ref} stopped at ${b.stopped_at}`] : [])]);
  const idle = boards.filter(([, b]) => b.state === 'no code').map(([ref]) => ref);
  const bare = c.parts.filter((p) => p.type !== 'breadboard' && !c.wires.some((w) => w.a.part === p.ref || w.b.part === p.ref) && !p.plug).map((p) => p.ref);
  const wrong = [...code, ...what.problems, ...(bare.length ? [`Not wired to anything: ${bare.join(', ')}.`] : [])];
  return { code, wrong, ...(idle.length ? { no_code_yet: idle } : {}) };
}

/** A circuit's schematic as a picture. */
async function drawn(c: Circuit): Promise<string | null> {
  if (!canDraw()) return null;
  const svg = schematicSvg(c, 16), size = /width="(\d+)" height="(\d+)"/.exec(svg);
  if (!size) return null;
  const k = Math.min(1.5, 1400 / Math.max(Number(size[1]), Number(size[2]))), img = new Image();
  const cv = document.createElement('canvas'); cv.width = Math.round(Number(size[1]) * k); cv.height = Math.round(Number(size[2]) * k);
  try {
    await new Promise<void>((done, bad) => { img.onload = () => done(); img.onerror = () => bad(new Error('not drawn')); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`; });
    const g = cv.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/jpeg', 0.9);
  } catch { return null; }
}
async function answer(ctx: ToolContext, c: Circuit, summary: string, data: Record<string, unknown>): Promise<ToolOutcome> {
  const url = await drawn(c);
  if (!url) return ok(summary, data);
  return ctx.images === false ? ok(summary, data, url) : withImage(summary, data, url, `The schematic of ${c.name}.`);
}

async function findParts(_ctx: ToolContext, input: { search?: string; types?: string[] }): Promise<ToolOutcome> {
  const words = (input.search ?? '').toLowerCase().split(/[^a-z0-9.+]+/).filter((w) => w.length > 1 && !['a', 'the', 'for', 'and', 'with', 'module', 'sensor'].includes(w));
  const named = (input.types ?? []).map((t) => findPartDef(t) ?? t), unknown = named.filter((d): d is string => typeof d === 'string');
  const score = (d: PartDef) => words.reduce((s, w) => s + (`${d.id} ${d.name}`.toLowerCase().includes(w) ? 3 : 0) + (`${d.words ?? ''} ${d.category}`.toLowerCase().includes(w) ? 2 : 0) + (d.summary.toLowerCase().includes(w) ? 1 : 0), 0);
  const hits = words.length ? CIRCUIT_PARTS.map((d) => ({ d, s: score(d) })).filter((x) => x.s).sort((a, b) => b.s - a.s).slice(0, 8).map((x) => x.d) : [];
  const list = [...new Set([...named.filter((d): d is PartDef => typeof d !== 'string'), ...hits])];
  if (!list.length && !unknown.length) return ok('Listed the circuit parts', { parts: circuitCatalog() });
  return ok(list.length === 1 ? `Read about ${list[0].name}` : `Found ${list.length} circuit parts`, { parts: list.map(said), ...(unknown.length ? { unknown, all: circuitCatalog() } : {}) });
}

interface BuildInput { circuit?: string; name?: string; parts?: { ref: string; type?: string; set?: Record<string, string | number>; name?: string }[]; wires?: string[]; code?: { part: string; language?: Language; code: string }[]; remove?: string[]; unwire?: string[] }
async function buildCircuit(ctx: ToolContext, input: BuildInput, signal?: AbortSignal): Promise<ToolOutcome> {
  const { store } = ctx, old = input.circuit ? find(store.doc, input.circuit) : null, failed: string[] = [];
  if (!old && !input.parts?.length) throw new Error('Give the parts of the new circuit, or name the circuit to change.');
  const attempt = (what: string, f: () => void) => { try { f(); } catch (e) { failed.push(`${what}: ${e instanceof Error ? e.message : String(e)}`); } };
  /** The settings that make sense; for the rest the part keeps its usual ones, and the choices are told. */
  const settingsOf = (ref: string, type: string, set: Record<string, unknown> = {}) => { let good: Record<string, string> = {}; for (const [k, v] of Object.entries(set)) attempt(`${ref} is in the circuit, but its setting was not made`, () => { good = { ...good, ...cleanOptions(type, { [k]: v }) }; }); return good; };
  let added = 0;
  const id = store.apply(old ? `Change ${old.name}` : 'New circuit', (d) => {
    const c = old ? d.circuits!.find((q) => q.id === old.id)! : newCircuit(input.name?.trim() || 'Circuit 1');
    if (old && input.name?.trim()) c.name = input.name.trim().slice(0, 80);
    if (!old) {
      const had = new Set((d.circuits ?? []).map((q) => q.name));
      for (let i = 2, base = c.name; had.has(c.name); i++) c.name = `${base} ${i}`;
    }
    for (const ref of input.remove ?? []) attempt(ref, () => removePart(c, ref));
    for (const w of input.unwire ?? []) attempt(w, () => { const t = w.trim().split(/\s+/); if (!disconnect(c, t[0], t[1])) throw new Error('there is no such wire'); });
    for (const p of input.parts ?? []) attempt(p.ref, () => {
      const here = c.parts.find((q) => q.ref.toLowerCase() === p.ref.trim().toLowerCase());
      if (here) {
        if (p.type && findPartDef(p.type)?.id !== here.type) throw new Error(`it is ${partDef(here.type).name} already. Remove it first, or use another ref.`);
        if (p.set) here.opts = { ...here.opts, ...settingsOf(here.ref, here.type, p.set) };
        if (p.name) here.name = p.name;
        return;
      }
      if (!p.type) throw new Error('give its type');
      const made = addPart(c, { type: p.type, ref: p.ref, ...(p.name ? { name: p.name } : {}) }); made.opts = settingsOf(made.ref, made.type, p.set); added++;
    });
    for (const w of input.wires ?? []) attempt(w, () => { const [a, b] = ends(w); connect(c, a, b); });
    for (const q of input.code ?? []) attempt(`code of ${q.part}`, () => program(c, q.part, q.code, q.language));
    if (!c.parts.length) throw new Error(`No part could be added. ${failed.join(' ')}`);
    if (!old) { tidySchematic(c); (d.circuits ??= []).push(c); } else if (added > 3) tidySchematic(c);
    settle(d, c);
    return c.id;
  });
  ctx.showCircuit?.(id, 'circuit');
  const c = find(store.doc, id), { wrong, code: _, ...rest } = await check(store.doc, c, signal);
  const gone = c.placed ? missing(store.doc, c) : [];
  const how = [failed.length ? `${failed.length} thing${failed.length === 1 ? '' : 's'} not done` : '', wrong.length ? `${wrong.length} to look at` : ''].filter(Boolean).join(', ');
  return answer(ctx, c, `${old ? 'Changed' : 'Built'} ${c.name}: ${c.parts.length} parts, ${c.wires.length} wires${how ? `; ${how}` : ''}`, {
    id: c.id, name: c.name, parts: c.parts.map((p) => p.ref).join(' '), wires: c.wires.length, ...(failed.length ? { not_done: failed } : {}), ...(wrong.length ? { look_at: wrong } : {}), ...rest,
    ...(gone.length ? { not_in_design_yet: gone, note: 'Call add_circuit_to_design again to add them.' } : {}),
    next: Object.keys(c.code).length ? 'Test it with run_circuit, working its buttons and sensors.' : 'Write the code of its boards, if it has any, then test it with run_circuit.',
  });
}

function program(c: Circuit, ref: string, code: string, language?: Language) {
  const p = getPart(c, ref), def = partDef(p.type);
  if (!def.runs) throw new Error(`${p.ref} (${def.name}) does not run code.`);
  const can = profileOf(def.runs).languages, use = language ?? (c.code[p.ref]?.language !== 'hex' ? c.code[p.ref]?.language : undefined) ?? can[0];
  if (!can.includes(use)) throw new Error(`${def.name} runs ${can.join(' or ')}, not ${use}.`);
  setProgram(c, p.ref, { language: use, code });
}

async function readCircuit(ctx: ToolContext, input: { circuit?: string }): Promise<ToolOutcome> {
  const c = find(ctx.store.doc, input.circuit), nets = netsOf(c);
  return ok(`Read ${c.name}`, {
    id: c.id, name: c.name, parts: c.parts.map(partText), wires: c.wires.map(wireText), nets: nets.list.filter((n) => n.pins.length > 1).map((n) => `${n.name}: ${n.pins.map((e) => `${e.part}.${e.pin}`).join(' ')}`),
    code: c.code, ...(c.pcb ? { pcb: pcbText(c) } : {}), ...(c.placed ? { in_design: { as: c.placed.as, bodies: bodiesOf(ctx.store.doc, c) } } : {}),
  });
}

async function writeCode(ctx: ToolContext, input: { circuit?: string; part: string; language?: Language; code?: string; replace?: { old: string; new: string }[] }, signal?: AbortSignal): Promise<ToolOutcome> {
  const { store } = ctx, at = find(store.doc, input.circuit), ref = getPart(at, input.part).ref;
  let code = input.code;
  if (code === undefined) {
    code = at.code[ref]?.code;
    if (code === undefined || !input.replace?.length) throw new Error('Give the whole program as code.');
    for (const q of input.replace) {
      const n = code.split(q.old).length - 1;
      if (n !== 1) throw new Error(`"${q.old.slice(0, 60)}" is in the program ${n} times; give a piece that is there once.`);
      code = code.replace(q.old, () => q.new);
    }
  }
  store.apply(`Code of ${ref}`, (d) => program(d.circuits!.find((q) => q.id === at.id)!, ref, code!, input.language));
  ctx.showCircuit?.(at.id, 'circuit', ref);
  const c = find(store.doc, at.id), { wrong, code: bad } = await check(store.doc, c, signal), mine = bad.filter((w) => w.startsWith(`${ref} `));
  return ok(mine.length ? `Wrote the code of ${ref}: ${mine.length} error${mine.length === 1 ? '' : 's'}` : `Wrote the code of ${ref}, and it runs`, { part: ref, language: c.code[ref].language, lines: code.split('\n').length, ...(mine.length ? { errors: mine } : {}), ...(wrong.length > mine.length ? { look_at: wrong.filter((w) => !mine.includes(w)) } : {}) });
}

export interface Act { at: number; part: string; set?: string; value?: number | string; send?: string }
async function runCircuit(ctx: ToolContext, input: { circuit?: string; seconds?: number; controls?: Act[]; watch?: string[] }, signal?: AbortSignal): Promise<ToolOutcome> {
  const { store } = ctx, main = find(store.doc, input.circuit), list = store.doc.circuits!, seconds = Math.max(0.1, Math.min(20, input.seconds ?? 3)), acts = actions(list, main, input.controls);
  const watch = (input.watch ?? []).map((w) => { const e = pinRef(main, w); return { circuit: main.id, part: e.part, pin: e.pin }; });
  ctx.showCircuit?.(main.id, 'circuit');
  const { of } = await trial(list, seconds * 1000, { signal, watch, each: (sim, t) => { while (acts.length && acts[0].at <= t) acts.shift()!.go(sim); } });
  const told = [main, ...list.filter((c) => c !== main)].map((c) => of(c.id)), wrong = told.reduce((n, c) => n + c.problems.length + Object.values((c.boards ?? {}) as Record<string, { errors?: unknown[]; stopped_at?: string }>).filter((b) => b.errors || b.stopped_at).length, 0);
  return ok(`Ran ${main.name} for ${r(seconds, 1)} s: ${wrong ? `${wrong} problem${wrong === 1 ? '' : 's'}` : 'nothing wrong'}`, { seconds, circuits: told });
}

/** What someone does to the parts while they run, in order. `at` in ms. */
export function actions(list: Circuit[], main: Circuit, said: Act[] | undefined): { at: number; go: (sim: CircuitSim) => void }[] {
  /** "S1", or "Controller.S1" for a part of another circuit. */
  const locate = (name: string): { c: Circuit; p: CircuitPart } => {
    const here = main.parts.find((p) => p.ref.toLowerCase() === name.trim().toLowerCase());
    if (here) return { c: main, p: here };
    const dot = name.lastIndexOf('.'), c = dot > 0 ? list.find((q) => q.id === name.slice(0, dot) || q.name.toLowerCase() === name.slice(0, dot).trim().toLowerCase()) : undefined;
    return c ? { c, p: getPart(c, name.slice(dot + 1)) } : { c: main, p: getPart(main, name) };
  };
  return (said ?? []).map((a) => {
    const { c, p } = locate(a.part), def = partDef(p.type), key = `${c.id}/${p.ref}`, defs = CONTROLS[def.sim] ?? [];
    if (a.send !== undefined) { if (!def.runs && def.sim !== 'hc05') throw new Error(`Text goes to a board or an HC-05 module, and ${p.ref} is ${def.name}.`); return { at: a.at * 1000, go: (sim: CircuitSim) => (def.runs ? sim.type(key, a.send!) : sim.phoneSend(key, a.send!)) }; }
    if (!defs.length) throw new Error(`${p.ref} (${def.name}) has nothing to press or set.`);
    const d = a.set ? defs.find((q) => q.key === a.set || q.label.toLowerCase() === a.set!.toLowerCase()) : defs[0];
    if (!d) throw new Error(`${p.ref} has no control "${a.set}". It has: ${defs.map((q) => q.key).join(', ')}.`);
    let v = typeof a.value === 'number' ? a.value : Number(a.value);
    if (d.kind === 'keys') { const names = def.sim === 'keypad' ? KEYPAD_KEYS : REMOTE_KEYS.map(([k]) => k), i = names.findIndex((k) => k.toLowerCase() === String(a.value).trim().toLowerCase()); if (i < 0 && String(a.value ?? '-1') !== '-1' && a.value !== '') throw new Error(`${p.ref} has no key "${a.value}". Its keys: ${names.join(' ')}. An empty value lets go.`); v = i; }
    if (!Number.isFinite(v)) throw new Error(`Give a number for ${p.ref} ${d.key}.`);
    return { at: a.at * 1000, go: (sim: CircuitSim) => sim.setControl(key, d.key, Math.max(d.min, Math.min(d.max, v))) };
  }).sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------- the board, and the design

interface PcbInput { circuit?: string; off_board?: string[]; color?: string; width?: number; height?: number; places?: Record<string, { x: number; y: number; turn?: 0 | 90 | 180 | 270 }> }
async function pcbOf(ctx: ToolContext, input: PcbInput): Promise<ToolOutcome> {
  const { store } = ctx, at = find(store.doc, input.circuit);
  const made = store.apply(at.pcb ? 'Make the board again' : 'Make a circuit board', (d) => {
    const c = d.circuits!.find((q) => q.id === at.id)!;
    c.pcb ??= newPcb();
    if (input.color) c.pcb!.color = input.color;
    if (input.off_board) c.pcb!.off = input.off_board.map((q) => getPart(c, q)).filter(canBeOn).map((p) => p.ref);
    c.pcb!.places = Object.fromEntries(Object.entries(input.places ?? {}).map(([ref, p]) => { const q = getPart(c, ref); if (!canBeOn(q)) throw new Error(`${q.ref} does not go on a circuit board.`); return [q.ref, { at: [p.x, p.y], turn: p.turn ?? 0, locked: true }]; }));
    c.pcb!.tracks = []; c.pcb!.vias = [];
    if (!onPcb(c).length) throw new Error('None of these parts go on a circuit board.');
    let out = makePcb(c, { keep: true });
    if (input.width || input.height) {
      growPcb(c, input.width ?? 0, input.height ?? 0);
      out = { state: route(c), issues: checkPcb(c) };
    }
    refreshPlaced(d, c);
    return out;
  });
  ctx.showCircuit?.(at.id, 'pcb');
  const c = find(store.doc, at.id), serious = made.issues.filter((i) => i.serious), pcb = c.pcb!;
  const summary = `Made a ${r(pcb.width, 1)} × ${r(pcb.height, 1)} mm board: ${serious.length ? `${serious.length} thing${serious.length === 1 ? '' : 's'} to fix` : 'every connection made, every check passed'}`;
  const small = (input.width && input.width < pcb.width - 0.01) || (input.height && input.height < pcb.height - 0.01);
  const data = { circuit: c.name, ...pcbText(c), tracks: pcb.tracks.length, vias: pcb.vias.length, ...(made.issues.length ? { issues: made.issues.slice(0, 20).map((i) => i.text) } : {}), ...(small ? { note: 'The parts do not fit on a board that small, so it is larger.' } : {}), files: 'The user can download the factory files (Gerber) with the button above the board.' };
  const url = ctx.circuitPicture?.() ?? null;
  return !url ? ok(summary, data) : ctx.images === false ? ok(summary, data, url) : withImage(summary, data, url, 'The board in 3D.');
}

async function addToDesign(ctx: ToolContext, input: { circuit?: string; as: 'board' | 'circuit'; use?: Record<string, string>; place?: Record<string, { position: Vec3; rotation?: Vec3 }> }): Promise<ToolOutcome> {
  const { store, engine } = ctx, at = find(store.doc, input.circuit), had = new Set([...bodiesOf(store.doc, at), ...Object.values(input.use ?? {})]);
  for (const [ref, id] of Object.entries(input.use ?? {})) {
    const p = getPart(at, ref), can = couldBe(store.doc, at, p);
    if (!store.doc.nodes[id]) throw new Error(`There is no body ${id}.`);
    if (!can.includes(id)) { const want = partDef(p.type).component?.(optsOf(p)); throw new Error(want ? `${id} cannot be ${p.ref}: it must be the component ${want.id}${want.options ? ` with ${JSON.stringify(want.options)}` : ''}, not used by another circuit.${can.length ? ` These could be: ${can.join(', ')}.` : ' None in the design is; leave it out and Kerf adds one.'}` : `${p.ref} (${partDef(p.type).name}) is not a component of its own, so Kerf adds it.`); }
  }
  const added = store.apply('Add circuit to design', (d) => {
    const c = d.circuits!.find((q) => q.id === at.id)!;
    if (input.as === 'board' && !c.pcb) makePcb(c);
    const made = placeCircuit(d, engine, c.id, input.as, input.use ?? {});
    for (const [ref, p] of Object.entries(input.place ?? {})) {
      const id = ref === 'board' ? c.placed!.body : getPart(c, ref).body, n = id ? d.nodes[id] : undefined;
      if (!n) throw new Error(`${ref} is not a body in the design.`);
      if (ref !== 'board' && id === c.placed!.body) throw new Error(`${ref} is on the board: place "board" instead.`);
      n.position = [...p.position]; if (p.rotation) n.rotation = [...p.rotation];
    }
    return made;
  });
  ctx.showDesign?.();
  const c = find(store.doc, at.id), ids = bodiesOf(store.doc, c);
  ctx.focus(added.length ? added : ids);
  const bodies = ids.map((id) => { const b = worldBox(store.doc, engine, id); return { id, name: store.doc.nodes[id].name, parts: c.parts.filter((p) => p.body === id).map((p) => p.ref).join(' '), ...(b ? { bbox: [b.min.map((v) => r(v, 1)), b.max.map((v) => r(v, 1))] } : {}), ...(had.has(id) ? {} : { new: true }) }; });
  const looks = Object.fromEntries(c.parts.flatMap((p) => { const v = looking(store.doc, c, p); return v ? [[p.ref, v]] : []; }));
  return ok(added.length ? `Put ${c.name} in the design: ${added.length} bod${added.length === 1 ? 'y' : 'ies'}` : `${c.name} is in the design`, {
    circuit: c.name, id: c.placed!.body, as: input.as, bodies, ...(Object.keys(looks).length ? { sensors_look: looks } : {}), wires: 'Drawn between the bodies by themselves, wherever they are moved.',
    next: 'Move each body where it belongs with update_part, join them to what carries them with add_joints (a wheel turns_on its motor), then run test_motion: the circuit\'s code runs in it.',
  });
}

/** Which way a sensor looks in the design, as an axis or a direction. */
const EYES: Record<string, Vec3> = { ultrasonic: [0, -1, 0], obstacle: [0, 1, 0], tof: [0, 0, 1] };
function looking(doc: Doc, c: Circuit, p: CircuitPart): string | null {
  const eye = EYES[partDef(p.type).sim], at = eye && partFrame(doc, c, p.ref);
  if (!at) return null;
  const v = new Vector3(...eye).transformDirection(at.frame).toArray(), k = v.findIndex((x) => Math.abs(x) > 0.995);
  return k >= 0 ? `${v[k] > 0 ? '+' : '-'}${'xyz'[k]}` : `[${v.map((x) => r(x, 2)).join(', ')}]`;
}

/** The circuits of a design that is tested as a machine: what they are told, and what they did. */
export function machineCircuits(doc: Doc, sim: CircuitSim, said: Act[] | undefined) {
  const list = doc.circuits ?? [], main = list.find((c) => isPlaced(doc, c)) ?? list[0], acts = actions(list, main, said), seen = new CircuitWatch(sim);
  let t = 0;
  return {
    step(ms: number) { while (acts.length && acts[0].at <= t) acts.shift()!.go(sim); t += ms; seen.sample(); },
    report: () => list.map((c) => seen.of(c.id, 600)!),
  };
}
