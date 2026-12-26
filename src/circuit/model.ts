/**
 * Circuits and what can be done to them: adding parts, wiring pins, plugging
 * into breadboards, and working out which pins are joined (the nets).
 */
import type { Vec2 } from '../core/types';
import { allHoles, columns, holeAt, holesOf, nearestHole, stripOf } from './breadboard';
import { P, r2 } from './part-kit';
import { findPartDef, findPin, insideOf, optsOf, partDef, pinsOf, sizeOf, turned } from './parts';
import type { Circuit, CircuitPart, CircuitWire, PinRef, Plug, Program, Turn } from './types';
import { isValue } from './values';

const uid = (p: string) => `${p}${Math.random().toString(36).slice(2, 9)}`;

export const WIRE_COLORS = ['#e8622a', '#2f8fdb', '#35a853', '#e8c22a', '#9b59d0', '#f1f2f0', '#8c5a2b', '#e85a9b', '#20b2aa', '#8d959d'];

export function newCircuit(name = 'Circuit 1'): Circuit {
  return { id: uid('ckt'), name, parts: [], wires: [], code: {} };
}

export function getPart(c: Circuit, ref: string): CircuitPart {
  const p = c.parts.find((q) => q.ref.toLowerCase() === ref.trim().toLowerCase());
  if (!p) throw new Error(`"${c.name}" has no part ${ref}. Its parts: ${c.parts.map((q) => q.ref).join(', ') || 'none yet'}.`);
  return p;
}
export const boardsOf = (c: Circuit) => c.parts.filter((p) => partDef(p.type).runs);

export function nextRef(c: Circuit, letter: string): string {
  for (let i = 1; ; i++) if (!c.parts.some((p) => p.ref.toUpperCase() === `${letter}${i}`.toUpperCase())) return `${letter}${i}`;
}

/** Checks option values against what the part takes; close names are accepted. */
export function cleanOptions(type: string, opts: Record<string, unknown>): Record<string, string> {
  const d = partDef(type), out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(opts)) {
    const o = d.options?.find((q) => q.key === k || q.label.toLowerCase() === k.toLowerCase());
    if (!o) throw new Error(`${d.name} has no setting "${k}".${d.options?.length ? ` It has: ${d.options.map((q) => q.key).join(', ')}.` : ''}`);
    const v = String(raw).trim();
    if (o.free && isValue(v)) { out[o.key] = v.replace(/\s+/g, '').replace(/(ohms?|Ω|F|H|V|A)$/i, ''); continue; }
    if (!o.values) { out[o.key] = v.slice(0, 60); continue; }
    const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]/g, '');
    const hit = o.values.find((q) => q === v) ?? o.values.find((q) => plain(q) === plain(v)) ?? o.values.find((q) => plain(q).startsWith(plain(v))) ?? o.values.find((q) => plain(q).includes(plain(v)) && plain(v).length > 1);
    if (!hit) throw new Error(`${d.name}: ${o.label.toLowerCase()} can be ${o.values.join(', ')}${o.free ? ', or another value such as 4.7k' : ''}, not "${v}".`);
    out[o.key] = hit;
  }
  return out;
}

export interface AddSpec { type: string; ref?: string; name?: string; opts?: Record<string, unknown>; at?: Vec2; turn?: Turn; bench?: CircuitPart['bench']; plug?: Plug }
export function addPart(c: Circuit, spec: AddSpec): CircuitPart {
  const def = findPartDef(spec.type);
  if (!def) throw new Error(`There is no circuit part "${spec.type}".`);
  const ref = spec.ref?.trim().replace(/[^\w]+/g, '_') || nextRef(c, def.letter);
  if (c.parts.some((p) => p.ref.toLowerCase() === ref.toLowerCase())) throw new Error(`There is already a part called ${ref}.`);
  const part: CircuitPart = { ref, type: def.id, opts: cleanOptions(def.id, spec.opts ?? {}), at: spec.at ?? freeSpot(c, def.id), turn: spec.turn ?? 0, ...(spec.name ? { name: spec.name } : {}), ...(spec.bench ? { bench: spec.bench } : {}), ...(spec.plug ? { plug: spec.plug } : {}) };
  c.parts.push(part);
  return part;
}

export function removePart(c: Circuit, ref: string) {
  const p = getPart(c, ref);
  c.parts = c.parts.filter((q) => q !== p);
  c.wires = c.wires.filter((w) => w.a.part !== p.ref && w.b.part !== p.ref);
  for (const q of c.parts) if (q.plug?.board === p.ref) q.plug = undefined;
  delete c.code[p.ref];
  if (c.pcb) { delete c.pcb.places[p.ref]; c.pcb.off = c.pcb.off.filter((r) => r !== p.ref); }
}

export function renamePart(c: Circuit, from: string, to: string) {
  const p = getPart(c, from), ref = to.trim().replace(/[^\w]+/g, '_'), old = p.ref;
  if (!ref || ref === old) return;
  if (c.parts.some((q) => q !== p && q.ref.toLowerCase() === ref.toLowerCase())) throw new Error(`There is already a part called ${ref}.`);
  p.ref = ref;
  for (const w of c.wires) for (const e of [w.a, w.b]) if (e.part === old) e.part = ref;
  for (const q of c.parts) if (q.plug?.board === old) q.plug = { ...q.plug, board: ref };
  if (c.code[old]) { c.code[ref] = c.code[old]; delete c.code[old]; }
  if (c.pcb) {
    if (c.pcb.places[old]) { c.pcb.places[ref] = c.pcb.places[old]; delete c.pcb.places[old]; }
    c.pcb.off = c.pcb.off.map((r) => (r === old ? ref : r));
  }
}

/** 'U1.D9', 'BB1.a5' or {part, pin} → a pin that exists, by its proper name. */
export function pinRef(c: Circuit, v: string | PinRef): PinRef {
  let ref: string, pin: string;
  if (typeof v === 'string') {
    const m = /^\s*([^.:\s]+)\s*[.:]\s*(.+?)\s*$/.exec(v);
    if (!m) {
      const one = c.parts.find((p) => p.ref.toLowerCase() === v.trim().toLowerCase());
      if (one && pinsOf(one).length === 1) return { part: one.ref, pin: pinsOf(one)[0].id };
      throw new Error(`"${v}" should be a part and one of its pins, like U1.D9.`);
    }
    [ref, pin] = [m[1], m[2]];
  } else [ref, pin] = [v.part, v.pin];
  const part = getPart(c, ref);
  if (part.type === 'breadboard') {
    if (!holeAt(optsOf(part).size, pin)) throw new Error(`${part.ref} has no hole ${pin}. Holes are a1 to j${columns(optsOf(part).size)}, and t+1, t-1, b+1, b-1 for the rails.`);
    return { part: part.ref, pin: pin.trim().toLowerCase() };
  }
  const p = findPin(part, pin);
  if (!p) throw new Error(`${part.ref} (${partDef(part.type).name}) has no pin ${pin}. Its pins: ${pinsOf(part).map((q) => q.id).join(', ')}.`);
  return { part: part.ref, pin: p.id };
}

const same = (a: PinRef, b: PinRef) => a.part === b.part && a.pin === b.pin;
export function connect(c: Circuit, from: string | PinRef, to: string | PinRef, color?: string, via?: Vec2[]): CircuitWire {
  const a = pinRef(c, from), b = pinRef(c, to);
  if (same(a, b)) throw new Error('A wire needs two different ends.');
  const had = c.wires.find((w) => (same(w.a, a) && same(w.b, b)) || (same(w.a, b) && same(w.b, a)));
  if (had) return had;
  const w: CircuitWire = { id: uid('w'), a, b, color: color ?? wireColor(c, a, b), ...(via?.length ? { via } : {}) };
  c.wires.push(w);
  return w;
}
/** Takes away the wires between two pins, or every wire on one pin. */
export function disconnect(c: Circuit, from: string | PinRef, to?: string | PinRef): number {
  const a = pinRef(c, from), b = to === undefined ? null : pinRef(c, to), n = c.wires.length;
  c.wires = c.wires.filter((w) => !(b ? (same(w.a, a) && same(w.b, b)) || (same(w.a, b) && same(w.b, a)) : same(w.a, a) || same(w.b, a)));
  return n - c.wires.length;
}

/** Red for a supply, black for ground, and the next colour along for a signal. */
function wireColor(c: Circuit, a: PinRef, b: PinRef): string {
  for (const e of [a, b]) {
    const p = c.parts.find((q) => q.ref === e.part);
    if (!p) continue;
    if (p.type === 'breadboard') { if (/^[tb]\+/.test(e.pin)) return '#d8342a'; if (/^[tb]-/.test(e.pin)) return '#23262b'; continue; }
    const t = pinsOf(p).find((q) => q.id === e.pin)?.type;
    if (t === 'ground') return '#23262b';
    if (t === 'power') return '#d8342a';
  }
  return WIRE_COLORS[c.wires.filter((w) => w.color && w.color !== '#23262b' && w.color !== '#d8342a').length % WIRE_COLORS.length];
}

// ---------------------------------------------------------------- nets

export interface Net { name: string; pins: PinRef[]; kind: 'ground' | 'power' | 'signal' }
export interface Nets {
  list: Net[];
  /** 'U1.D9' → the net it is on; strips of breadboards too: 'BB1.12a'. */
  of: Map<string, Net>;
}

const breadboardOf = (c: Circuit, ref: string) => { const p = c.parts.find((q) => q.ref === ref); return p?.type === 'breadboard' ? p : null; };
/** Which hole each leg of a plugged-in part is in. Legs over no hole are left out. */
export function holesUsed(c: Circuit, part: CircuitPart, plug = part.plug): Record<string, string> {
  const bb = plug && breadboardOf(c, plug.board);
  if (!plug || !bb) return {};
  const size = optsOf(bb).size, at = holeAt(size, plug.hole), pins = pinsOf(part);
  if (!at || !pins.length) return {};
  const out: Record<string, string> = {}, first = turned(pins[0].at, plug.turn);
  for (const p of pins) {
    const q = turned(p.at, plug.turn), hole = nearestHole(size, [at[0] + q[0] - first[0], at[1] + q[1] - first[1]], 0.9);
    if (hole) out[p.id] = hole;
  }
  return out;
}

export function netsOf(c: Circuit): Nets {
  const up = new Map<string, string>();
  const root = (k: string): string => { let r = k; while (up.has(r) && up.get(r) !== r) r = up.get(r)!; let q = k; while (up.get(q) !== r && up.has(q)) { const n = up.get(q)!; up.set(q, r); q = n; } return r; };
  const add = (k: string) => { if (!up.has(k)) up.set(k, k); return k; };
  const join = (a: string, b: string) => { const x = root(add(a)), y = root(add(b)); if (x !== y) up.set(y, x); };
  const key = (e: PinRef): string | null => {
    const bb = breadboardOf(c, e.part);
    if (!bb) return `${e.part}.${e.pin}`;
    const s = stripOf(optsOf(bb).size, e.pin);
    return s ? `${e.part}.${s}` : null;
  };
  for (const p of c.parts) {
    if (p.type === 'breadboard') continue;
    for (const q of pinsOf(p)) add(`${p.ref}.${q.id}`);
    for (const g of insideOf(p)) for (const id of g.slice(1)) join(`${p.ref}.${g[0]}`, `${p.ref}.${id}`);
    if (p.type === 'gnd') join('=GND', `${p.ref}.GND`);
    if (p.type === 'net') join(`=${optsOf(p).name.trim().toUpperCase()}`, `${p.ref}.NET`);
    const bb = p.plug && breadboardOf(c, p.plug.board);
    if (bb) for (const [pin, hole] of Object.entries(holesUsed(c, p))) join(`${p.ref}.${pin}`, `${bb.ref}.${stripOf(optsOf(bb).size, hole)}`);
  }
  for (const w of c.wires) { const a = key(w.a), b = key(w.b); if (a && b) join(a, b); }
  const groups = new Map<string, string[]>();
  for (const k of up.keys()) { const r = root(k); (groups.get(r) ?? groups.set(r, []).get(r)!).push(k); }
  const list: Net[] = [], of = new Map<string, Net>(), used = new Set<string>();
  const types = new Map<string, string>();
  for (const p of c.parts) if (p.type !== 'breadboard') for (const q of pinsOf(p)) types.set(`${p.ref}.${q.id}`, q.type ?? 'io');
  let k = 1;
  for (const keys of groups.values()) {
    const pins = keys.filter((q) => types.has(q)).map((q) => { const i = q.indexOf('.'); return { part: q.slice(0, i), pin: q.slice(i + 1) }; });
    const label = keys.find((q) => q.startsWith('='))?.slice(1);
    if (!pins.length && !label) { const lone: Net = { name: '', pins: [], kind: 'signal' }; for (const q of keys) of.set(q, lone); continue; }
    const ground = label === 'GND' || pins.some((e) => types.get(`${e.part}.${e.pin}`) === 'ground');
    const supply = !ground && pins.find((e) => types.get(`${e.part}.${e.pin}`) === 'power');
    let name = label ?? (ground ? 'GND' : supply ? supplyName(c, pins) : '');
    if (!name) { const io = pins.find((e) => types.get(`${e.part}.${e.pin}`) !== 'passive' && pins.length > 1); name = io ? `${io.part}_${io.pin}` : `N${k++}`; }
    for (let i = 2, base = name; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    const net: Net = { name, pins, kind: ground ? 'ground' : supply ? 'power' : 'signal' };
    list.push(net);
    for (const q of keys) of.set(q, net);
  }
  return { list, of };
}
function supplyName(c: Circuit, pins: PinRef[]): string {
  const score = (id: string) => (/^(5V|3V3|VBUS)$/.test(id) ? 0 : /^(VIN|VSYS)$/.test(id) ? 2 : 3);
  const on = pins.map((e) => ({ part: c.parts.find((p) => p.ref === e.part)!, pin: e.pin.replace(/\.\d+$/, '') }));
  const board = on.filter((e) => partDef(e.part.type).runs).sort((a, b) => score(a.pin) - score(b.pin))[0];
  if (board && score(board.pin) === 0) return board.pin;
  const bat = on.find((e) => partDef(e.part.type).category === 'Power');
  return bat ? (bat.part.type === 'battery' ? 'VBAT' : `V_${bat.part.ref}`) : board ? board.pin : on.sort((a, b) => score(a.pin) - score(b.pin))[0].pin.replace(/[^\w]/g, '') || 'VCC';
}
export const netOf = (n: Nets, e: PinRef): Net | undefined => n.of.get(`${e.part}.${e.pin}`);

// ---------------------------------------------------------------- places

/** Size of a part on the schematic, in grid squares: [half width, half height]. */
export function symbolBox(type: string, opts: Record<string, string> = {}): Vec2 {
  const d = partDef(type);
  if (d.id === 'breadboard') return [0, 0];
  if (d.symbol) return d.symbol === 'ground' || d.symbol === 'label' ? [1, 1] : d.symbol === 'npn' || d.symbol === 'pnp' || d.symbol === 'nmos' || d.symbol === 'pmos' ? [2, 2] : [2, 1.5];
  const pins = pinsOf({ type, opts }), n = (s: string) => pins.filter((p) => p.side === s).length;
  const long = (s: string[]) => Math.max(0, ...pins.filter((p) => s.includes(p.side ?? 'l')).map((p) => p.id.length));
  const h = Math.max(n('l'), n('r'), 2), w = Math.max(n('t'), n('b')) * 2;
  return [Math.max(3, Math.ceil(Math.max(w + 2, long(['l']) * 0.62 + long(['r']) * 0.62 + 3) / 2)), Math.ceil((h + 1 + (n('t') ? 1 : 0) + (n('b') ? 1 : 0)) / 2)];
}
export const overlapsOn = (c: Circuit, at: Vec2, box: Vec2, skip?: string, gap = 2) => c.parts.some((p) => {
  if (p.ref === skip || p.type === 'breadboard') return false;
  const b = symbolBox(p.type, p.opts), b2: Vec2 = p.turn % 180 ? [b[1], b[0]] : b;
  return Math.abs(p.at[0] - at[0]) < b2[0] + box[0] + gap && Math.abs(p.at[1] - at[1]) < b2[1] + box[1] + gap;
});
/** An empty place on the schematic, near `near`. */
export function freeSpot(c: Circuit, type: string, near: Vec2 = [0, 0]): Vec2 {
  if (type === 'breadboard') return [0, 0];
  const box = symbolBox(type);
  for (let r = 0; r < 200; r += 2) for (let a = 0; a < (r ? 16 : 1); a++) {
    const t = (a / 16) * Math.PI * 2, at: Vec2 = [Math.round(near[0] + r * 1.4 * Math.cos(t)), Math.round(near[1] + r * Math.sin(t))];
    if (!overlapsOn(c, at, box)) return at;
  }
  return near;
}

const occupied = (c: Circuit, bb: CircuitPart, skip?: string): Map<string, string> => {
  const out = new Map<string, string>(), size = optsOf(bb).size;
  for (const p of c.parts) if (p.ref !== skip && p.plug?.board === bb.ref) for (const h of Object.values(holesUsed(c, p))) { out.set(h, p.ref); const s = stripOf(size, h); if (s) out.set(`=${s}`, p.ref); }
  for (const w of c.wires) for (const e of [w.a, w.b]) if (e.part === bb.ref) { out.set(e.pin, 'wire'); const s = stripOf(size, e.pin); if (s) out.set(`=${s}`, 'wire'); }
  return out;
};

/** The outline a part covers over the holes, so two parts do not sit on top of each other. */
function covers(part: CircuitPart, bb: CircuitPart, plug: Plug): [number, number, number, number] {
  const size = optsOf(bb).size, at = holeAt(size, plug.hole)!, pins = pinsOf(part), first = turned(pins[0].at, plug.turn), [w, d] = sizeOf(part), s = turned([w, d], plug.turn);
  const cx = at[0] - first[0], cy = at[1] - first[1];
  return [cx - Math.abs(s[0]) / 2, cy - Math.abs(s[1]) / 2, cx + Math.abs(s[0]) / 2, cy + Math.abs(s[1]) / 2];
}

/** Whether a part fits with its first leg in a hole: every leg in a hole of its own, on strips nothing else uses unless `join`. */
export function fits(c: Circuit, part: CircuitPart, plug: Plug, join = false): boolean {
  const bb = breadboardOf(c, plug.board);
  if (!bb || !partDef(part.type).plugs) return false;
  const size = optsOf(bb).size, holes = holesUsed(c, part, plug), pins = pinsOf(part), used = occupied(c, bb, part.ref);
  if (Object.keys(holes).length !== pins.length) return false;
  if (Object.values(holes).some((h) => used.has(h))) return false;
  if (!join && Object.values(holes).some((h) => used.has(`=${stripOf(size, h)}`))) return false;
  // two legs of a part on one strip would be joined
  const inside = insideOf(part);
  const strips = new Map<string, string>();
  for (const [pin, h] of Object.entries(holes)) {
    const s = stripOf(size, h)!, other = strips.get(s);
    if (other && !inside.some((g) => g.includes(pin) && g.includes(other)) && !join) return false;
    strips.set(s, pin);
  }
  const a = covers(part, bb, plug);
  return !c.parts.some((p) => {
    if (p.ref === part.ref || p.plug?.board !== bb.ref) return false;
    const b = covers(p, bb, p.plug);
    return Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 0.4 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 0.4;
  });
}

/** Finds holes for a part: across the middle for chips and boards, along a row for the rest. Null when the breadboard is full. */
export function findPlug(c: Circuit, part: CircuitPart, bb: CircuitPart, from = 1): Plug | null {
  if (!partDef(part.type).plugs) return null;
  const size = optsOf(bb).size, pins = pinsOf(part), ys = pins.map((p) => p.at[1]), span = Math.max(...ys) - Math.min(...ys), n = columns(size);
  const rows = span > 20 ? ['a', 'b', 'c'] : span > 14 ? ['c', 'b', 'd'] : span > 5 ? ['e', 'd'] : ['h', 'c', 'i', 'b', 'g', 'd', 'j', 'a'];
  for (const r of rows) for (let k = 0; k < n; k++) {
    const plug: Plug = { board: bb.ref, hole: `${r}${((from - 1 + k) % n) + 1}`, turn: 0 };
    if (fits(c, part, plug)) return plug;
  }
  return null;
}

/** An empty place on the bench for a part of this size, mm. */
export function benchSpot(c: Circuit, part: CircuitPart, near: Vec2 = [0, 0]): Vec2 {
  const [w, d] = sizeOf(part);
  const taken = c.parts.filter((p) => p !== part && p.bench && !p.plug).map((p) => { const [a, b] = sizeOf(p), t = p.bench!.turn % 180; return [p.bench!.at[0], p.bench!.at[1], t ? b : a, t ? a : b]; });
  for (let r = 0; r < 900; r += 12) for (let k = 0; k < (r ? 20 : 1); k++) {
    const t = (k / 20) * Math.PI * 2, x = near[0] + r * Math.cos(t), y = near[1] + r * Math.sin(t);
    if (!taken.some((q) => Math.abs(q[0] - x) < (q[2] + w) / 2 + 8 && Math.abs(q[1] - y) < (q[3] + d) / 2 + 8)) return [Math.round(x), Math.round(y)];
  }
  return near;
}
const OFF_BENCH = new Set(['gnd', 'net']);
export const onBench = (p: CircuitPart) => !OFF_BENCH.has(p.type);

/** Where a part's middle is on the bench, its height, and its turn: on its own, or plugged into a breadboard. */
export function placeOf(c: Circuit, part: CircuitPart): { at: Vec2; z: number; turn: Turn } {
  const bb = part.plug && breadboardOf(c, part.plug.board);
  if (part.plug && bb) {
    const base = placeOf(c, bb), h = holeAt(optsOf(bb).size, part.plug.hole) ?? [0, 0], first = turned(pinsOf(part)[0].at, part.plug.turn);
    const p = turned([h[0] - first[0], h[1] - first[1]], base.turn);
    return { at: [r2(base.at[0] + p[0]), r2(base.at[1] + p[1])], z: 8.5, turn: ((part.plug.turn + base.turn) % 360) as Turn };
  }
  const b = part.bench ?? { at: [0, 0] as Vec2, turn: 0 as Turn };
  return { at: b.at, z: 0, turn: b.turn };
}

/**
 * Gives every part a place in the 3D view: small parts into breadboards (one is
 * added when there is none), the rest around them. Parts that have a place keep it.
 */
export function layOutBench(c: Circuit, again = false) {
  if (again) for (const p of c.parts) { if (p.type !== 'breadboard') p.plug = undefined; p.bench = undefined; }
  const waiting = c.parts.filter((p) => onBench(p) && !p.plug && !p.bench);
  if (!waiting.length) return;
  const small = waiting.filter((p) => partDef(p.type).plugs);
  // the biggest first: boards, chips, then the little parts near what they are wired to
  const width = (p: CircuitPart) => { const xs = pinsOf(p).map((q) => q.at[0]); return Math.max(...xs) - Math.min(...xs); };
  const weight = (p: CircuitPart) => (partDef(p.type).runs ? 1000 : 0) + width(p) * 2 + pinsOf(p).length;
  small.sort((a, b) => weight(b) - weight(a));
  const boards = () => c.parts.filter((p) => p.type === 'breadboard');
  for (const b of boards()) b.bench ??= { at: benchSpot(c, b), turn: 0 };
  for (const p of small) {
    const near = c.wires.map((w) => (w.a.part === p.ref ? w.b : w.b.part === p.ref ? w.a : null)).map((e) => (e && c.parts.find((q) => q.ref === e.part && q.plug)) || null).find(Boolean);
    const from = near ? Math.max(1, Number(near.plug!.hole.replace(/\D/g, '')) - 1) : 2;
    let plug: Plug | null = null;
    for (const b of boards()) { plug = findPlug(c, p, b, near?.plug?.board === b.ref ? from : 2); if (plug) break; }
    if (!plug) {
      const need = small.reduce((n, q) => n + Math.ceil(width(q) / P) + 3, 0);
      const bb = addPart(c, { type: 'breadboard', opts: { size: need > 34 ? 'Full (830 holes)' : 'Half (400 holes)' } });
      bb.bench = { at: benchSpot(c, bb), turn: 0 };
      plug = findPlug(c, p, bb, 2);
    }
    if (plug) p.plug = plug; else p.bench = { at: benchSpot(c, p), turn: 0 };
  }
  const middle = boards()[0]?.bench?.at ?? [0, 0];
  for (const p of waiting) if (!p.plug && !p.bench && p.type !== 'breadboard') {
    const cat = partDef(p.type).category, near: Vec2 = cat === 'Boards' ? [middle[0] - 100, middle[1]] : cat === 'Power' ? [middle[0] - 90, middle[1] - 80] : cat === 'Motors' ? [middle[0] + 80, middle[1] + 70] : cat === 'Drivers and relays' ? [middle[0] + 10, middle[1] + 75] : [middle[0] + 90, middle[1] - 40];
    p.bench = { at: benchSpot(c, p, near), turn: 0 };
  }
  railPower(c);
}

/** Supplies shared by three or more pins of plugged-in parts go through the breadboard's rails, as you would wire them. */
function railPower(c: Circuit) {
  const bb = c.parts.find((p) => p.type === 'breadboard');
  if (!bb || !columns(optsOf(bb).size) || !holeAt(optsOf(bb).size, 't+1')) return;
  const size = optsOf(bb).size, nets = netsOf(c), free: Record<string, string[]> = { '+': ['t+', 'b+'], '-': ['t-', 'b-'] };
  const inUse = new Set(c.wires.flatMap((w) => [w.a, w.b]).filter((e) => e.part === bb.ref).map((e) => stripOf(size, e.pin)));
  for (const kind of ['ground', 'power'] as const) {
    const wanted = nets.list.filter((n) => n.kind === kind && n.pins.filter((e) => c.parts.find((p) => p.ref === e.part)?.plug?.board === bb.ref).length >= 2 && n.pins.length >= 3).sort((a, b) => b.pins.length - a.pins.length);
    for (const net of wanted) {
      const rails = free[kind === 'ground' ? '-' : '+'], rail = rails.find((r) => !inUse.has(r));
      if (!rail) break;
      inUse.add(rail);
      const on = new Set(net.pins.map((e) => `${e.part}.${e.pin}`)), mine = c.wires.filter((w) => on.has(`${w.a.part}.${w.a.pin}`) && on.has(`${w.b.part}.${w.b.pin}`));
      if (!mine.length) continue;
      // one lead for each strip or lone pin of the net that a wire went to
      const ends = new Map<string, PinRef>();
      for (const w of mine) for (const e of [w.a, w.b]) {
        const p = c.parts.find((q) => q.ref === e.part)!, hole = p.plug?.board === bb.ref ? holesUsed(c, p)[e.pin] : undefined;
        ends.set(hole ? stripOf(size, hole)! : `${e.part}.${e.pin}`, e);
      }
      c.wires = c.wires.filter((w) => !mine.includes(w));
      const taken = new Set<string>();
      for (const e of ends.values()) {
        const p = c.parts.find((q) => q.ref === e.part)!, hole = p.plug?.board === bb.ref ? holesUsed(c, p)[e.pin] : undefined;
        const x = hole ? holeAt(size, hole)![0] : -1e3;
        const spot = holesOf(size, rail).filter((h) => !taken.has(h)).sort((a, b) => Math.abs(holeAt(size, a)![0] - x) - Math.abs(holeAt(size, b)![0] - x))[0];
        if (!spot) continue;
        taken.add(spot);
        connect(c, e, { part: bb.ref, pin: spot }, kind === 'ground' ? '#23262b' : '#d8342a');
      }
    }
  }
}

/** Finds a free hole on the same strip as each wire end on a plugged-in part, for drawing. */
export function wireHoles(c: Circuit): Map<string, string> {
  const out = new Map<string, string>(), used = new Map<string, Set<string>>();
  for (const bb of c.parts) if (bb.type === 'breadboard') used.set(bb.ref, new Set([...occupied(c, bb).keys()]));
  for (const w of c.wires) for (const [side, e] of [['a', w.a], ['b', w.b]] as const) {
    const p = c.parts.find((q) => q.ref === e.part), bb = p?.plug && breadboardOf(c, p.plug.board);
    if (!p || !bb) continue;
    const hole = holesUsed(c, p)[e.pin], size = optsOf(bb).size;
    if (!hole) continue;
    const free = holesOf(size, stripOf(size, hole)!).reverse().find((h) => !used.get(bb.ref)!.has(h));
    if (free) { used.get(bb.ref)!.add(free); out.set(`${w.id}.${side}`, `${bb.ref}.${free}`); }
  }
  return out;
}
export { allHoles };

export function setProgram(c: Circuit, ref: string, program: Program) {
  const p = getPart(c, ref);
  if (!partDef(p.type).runs) throw new Error(`${p.ref} (${partDef(p.type).name}) does not run code.`);
  c.code[p.ref] = program;
}

/** Tidies a saved circuit: drops what no longer exists, so an old or edited file cannot break the page. */
export function cleanCircuit(raw: unknown): Circuit | null {
  const v = raw as Circuit;
  if (!v || typeof v !== 'object' || !Array.isArray(v.parts) || !Array.isArray(v.wires)) return null;
  const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n), pt = (p: unknown): p is Vec2 => Array.isArray(p) && num(p[0]) && num(p[1]);
  const turn = (t: unknown): Turn => ([0, 90, 180, 270].includes(t as number) ? (t as Turn) : 0);
  const c: Circuit = { id: typeof v.id === 'string' ? v.id : uid('ckt'), name: String(v.name ?? 'Circuit').slice(0, 80), parts: [], wires: [], code: {} };
  for (const p of v.parts) {
    if (!p || typeof p.ref !== 'string' || c.parts.some((q) => q.ref === p.ref)) continue;
    try {
      const def = partDef(String(p.type));
      const opts: Record<string, string> = {};
      for (const o of def.options ?? []) if (typeof p.opts?.[o.key] === 'string') try { Object.assign(opts, cleanOptions(def.id, { [o.key]: p.opts[o.key] })); } catch { /* keeps the default */ }
      c.parts.push({ ref: p.ref, type: def.id, opts, at: pt(p.at) ? [p.at[0], p.at[1]] : [0, 0], turn: turn(p.turn), ...(p.name ? { name: String(p.name).slice(0, 80) } : {}), ...(p.bench && pt(p.bench.at) ? { bench: { at: [p.bench.at[0], p.bench.at[1]] as Vec2, turn: turn(p.bench.turn) } } : {}), ...(p.plug && typeof p.plug.board === 'string' ? { plug: { board: p.plug.board, hole: String(p.plug.hole), turn: turn(p.plug.turn) } } : {}), ...(typeof p.body === 'string' ? { body: p.body } : {}) });
    } catch { /* a part this version does not know */ }
  }
  for (const w of v.wires) try { const a = pinRef(c, w.a), b = pinRef(c, w.b); c.wires.push({ id: typeof w.id === 'string' ? w.id : uid('w'), a, b, ...(typeof w.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(w.color) ? { color: w.color } : {}), ...(Array.isArray(w.via) && w.via.every(pt) ? { via: w.via } : {}) }); } catch { /* its part has gone */ }
  for (const [ref, p] of Object.entries(v.code ?? {})) if (c.parts.some((q) => q.ref === ref) && p && typeof p.code === 'string') c.code[ref] = { language: p.language, code: p.code.slice(0, 400_000), ...(p.file ? { file: String(p.file) } : {}) };
  if (v.pcb && num(v.pcb.width) && num(v.pcb.height) && Array.isArray(v.pcb.tracks)) c.pcb = v.pcb;
  if (v.placed && typeof v.placed.body === 'string') c.placed = v.placed;
  return c;
}
