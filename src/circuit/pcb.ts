/**
 * The printed circuit board made from a circuit: what each part's legs need
 * (pads, or a connector for parts that sit elsewhere), where the parts go, the
 * copper tracks, and checks that a factory could make it and it would work.
 *
 * Board coordinates are mm with 0,0 in the middle, y up, seen from the top.
 */
import type { Vec2 } from '../core/types';
import { netsOf, type Net, type Nets } from './model';
import { r2 } from './part-kit';
import { insideOf, optsOf, partDef, pinsOf, sizeOf, turned } from './parts';
import { DC_MOTORS } from './parts-modules';
import type { Circuit, CircuitPart, CopperLayer, Pcb, PcbPlace, PcbTrack, PcbVia, Solid, Turn } from './types';

export const LAYERS: CopperLayer[] = ['top', 'bottom'];
/** Parts and tracks sit on this grid: a quarter of the pitch of a chip's legs. */
export const GRID = 0.635;
export const MASKS: Record<string, string> = { green: '#0f6b3c', blue: '#14509a', red: '#a3201d', black: '#1c1f22', white: '#eef0ee', purple: '#4a2274', yellow: '#c99a14' };
const EDGE = 0.5, VIA = { d: 0.9, drill: 0.45 };
type Box = [number, number, number, number];

export interface Pad { pin: string; at: Vec2; d: number; drill: number; square?: boolean }
export interface Footprint {
  /** Its own legs, a screw terminal or a pin header its wires go to, or a board that plugs in from below. */
  kind: 'legs' | 'terminal' | 'header' | 'shield';
  pads: Pad[];
  /** Room it takes on the board. */
  boxes: Box[];
  /** What is drawn on the board round it. */
  outline: Box;
  /** Where wires go in, for connectors: the way that should face the edge. */
  faces?: Vec2;
}
const boxOf = (pts: Vec2[], m: number): Box => [Math.min(...pts.map((p) => p[0])) - m, Math.min(...pts.map((p) => p[1])) - m, Math.max(...pts.map((p) => p[0])) + m, Math.max(...pts.map((p) => p[1])) + m];
const join = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** Whether a part can be on a PCB at all, and whether it is on this one. */
export const canBeOn = (p: CircuitPart) => partDef(p.type).pcb !== 'none';
export const onPcb = (c: Circuit): CircuitPart[] => c.parts.filter((p) => canBeOn(p) && !c.pcb?.off.includes(p.ref));

export function footprint(c: Circuit, part: CircuitPart, nets: Nets = netsOf(c)): Footprint {
  const def = partDef(part.type), pins = pinsOf(part), cat = def.category;
  if (def.pcb === 'header' && !def.runs) {
    // a connector with the pins that go somewhere
    const used = pins.filter((q) => (nets.of.get(`${part.ref}.${q.id}`)?.pins.length ?? 0) > 1), list = used.length ? used : pins, power = list.length <= 3 && (cat === 'Power' || ['dc-motor', 'fan', 'solenoid'].includes(part.type));
    const pitch = power ? 5.08 : 2.54, n = list.length;
    const pads = list.map((q, i): Pad => ({ pin: q.id, at: [r2((i - (n - 1) / 2) * pitch), 0], d: power ? 2.6 : 1.75, drill: power ? 1.3 : 1, ...(i ? {} : { square: true }) }));
    const w = (n * pitch) / 2, b: Box = power ? [-w, -4, w, 4] : [-w, -1.27, w, 1.27];
    return { kind: power ? 'terminal' : 'header', pads, boxes: [b], outline: b, faces: [0, -1] };
  }
  const heavy = part.type === 'nmos' || part.type === 'pmos' || part.type === 'regulator' || part.type === 'screw-terminal' || part.type === 'buck', chip = cat === 'Chips';
  const pads = pins.map((q, i): Pad => ({ pin: q.id, at: q.at, d: part.type === 'screw-terminal' ? 2.6 : heavy ? 1.9 : chip ? 1.6 : 1.7, drill: part.type === 'screw-terminal' ? 1.3 : heavy ? 1.1 : chip ? 0.8 : def.runs || cat === 'Sensors' || cat === 'Wireless' ? 1 : 0.9, ...(i ? {} : { square: true }) }));
  const legs = boxOf(pads.map((p) => p.at), 1.2);
  if (def.pcb === 'header') {
    // a board such as an Uno plugs in underneath, so only its rows of pins take room
    const rows = new Map<string, Vec2[]>(); for (const p of pads) { const k = pads.filter((q) => Math.abs(q.at[1] - p.at[1]) < 3).length > 2 ? `y${Math.round(p.at[1] / 6)}` : `x${Math.round(p.at[0] / 6)}`; (rows.get(k) ?? rows.set(k, []).get(k)!).push(p.at); }
    return { kind: 'shield', pads, boxes: [...rows.values()].map((r) => boxOf(r, 1.4)), outline: legs };
  }
  const [w, d] = sizeOf(part), body: Box = [-w / 2, -d / 2, w / 2, d / 2], all = join(body, legs);
  return { kind: 'legs', pads, boxes: [all], outline: join(body, boxOf(pads.map((p) => p.at), 0.9)), ...(FRONT[part.type] || def.runs ? { faces: FRONT[part.type] ?? [-1, 0] } : {}) };
}
/** The side of a part that should look out over the edge of the board; for boards that run code it is the USB socket. */
const FRONT: Record<string, Vec2> = { 'screw-terminal': [0, -1], 'pin-header': [0, -1], ultrasonic: [0, -1], 'ir-obstacle': [0, 1], 'line-sensor': [0, 1], soil: [0, 1] };
const turnBox = (b: Box, t: Turn): Box => { const p = turned([b[0], b[1]], t), q = turned([b[2], b[3]], t); return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])]; };
const moveBox = (b: Box, at: Vec2): Box => [b[0] + at[0], b[1] + at[1], b[2] + at[0], b[3] + at[1]];
export const placedBox = (b: Box, p: PcbPlace): Box => moveBox(turnBox(b, p.turn), p.at);
const overlap = (a: Box, b: Box): Vec2 => [Math.min(a[2], b[2]) - Math.max(a[0], b[0]), Math.min(a[3], b[3]) - Math.max(a[1], b[1])];

/** What stands on the board for a part: itself, or the connector its wires go to. */
export function pcbSolids(c: Circuit, part: CircuitPart, f: Footprint = footprint(c, part)): { solids: Solid[]; below?: boolean } {
  if (f.kind === 'terminal') return { solids: partDef('screw-terminal').solids({ pins: String(f.pads.length) }) };
  if (f.kind === 'header') return { solids: partDef('pin-header').solids({ pins: String(f.pads.length) }) };
  return { solids: partDef(part.type).solids(optsOf(part)), ...(f.kind === 'shield' ? { below: true } : {}) };
}

// ---------------------------------------------------------------- nets on the board

/** Most current a net has to carry, from what is on it. */
export function netAmps(c: Circuit, net: Net): number {
  let most = net.kind === 'signal' ? 0.02 : 0.3;
  for (const e of net.pins) {
    const p = c.parts.find((q) => q.ref === e.part)!, o = optsOf(p);
    const a = p.type === 'dc-motor' ? Math.min(8, DC_MOTORS[o.type]?.stallAmps ?? 1) : p.type === 'servo' && /GND|V/.test(e.pin) ? 0.9 : p.type === 'stepper' ? 1.5 : p.type === 'stepper-28byj' ? 0.25 : p.type === 'fan' ? 0.2 : p.type === 'solenoid' ? 1 : p.type === 'neopixel' && e.pin !== 'DIN' ? 0.5 : 0;
    most = Math.max(most, a);
  }
  // a supply carries what every motor hung on the circuit takes
  if (net.pins.some((e) => partDef(c.parts.find((q) => q.ref === e.part)!.type).category === 'Power')) most = Math.max(most, Math.min(10, c.parts.reduce((s, p) => s + (p.type === 'dc-motor' ? (DC_MOTORS[optsOf(p).type]?.stallAmps ?? 1) * 0.6 : p.type === 'servo' ? 0.5 : p.type === 'stepper' ? 1.5 : 0), 0.3)));
  return most;
}
/** Track width that warms by 20 °C at this current, in ordinary 35 µm copper (IPC-2221). */
export const widthFor = (amps: number) => r2(((amps / (0.048 * 20 ** 0.44)) ** (1 / 0.725) / 1.378) * 0.0254);
export function trackWidth(c: Circuit, net: Net): number {
  const r = c.pcb!.rules, a = netAmps(c, net);
  return net.kind === 'signal' && a < 0.3 ? r.signal : Math.min(4, Math.max(r.power, Math.ceil(widthFor(a) * 10) / 10));
}

export interface BoardPad extends Pad { ref: string; net: string; /** Pads joined inside the part share this. */ inside?: string }
/** Every pad of the board, where it is and the net it is on. */
export function padsOf(c: Circuit, nets: Nets = netsOf(c)): BoardPad[] {
  const out: BoardPad[] = [];
  for (const p of onPcb(c)) {
    const at = c.pcb!.places[p.ref]; if (!at) continue;
    const inside = insideOf(p);
    for (const q of footprint(c, p, nets).pads) { const [x, y] = turned(q.at, at.turn), g = inside.findIndex((s) => s.includes(q.pin)); out.push({ ...q, at: [r2(x + at.at[0]), r2(y + at.at[1])], ref: p.ref, net: nets.of.get(`${p.ref}.${q.pin}`)?.name ?? '', ...(g >= 0 ? { inside: `${p.ref}#${g}` } : {}) }); }
  }
  return out;
}

// ---------------------------------------------------------------- arranging the parts

const random = (seed: number) => { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; };
const snap = (v: number) => Math.round(v / (GRID * 2)) * GRID * 2;
export const newPcb = (): Pcb => ({ width: 60, height: 40, corner: 2, color: 'green', rules: { clearance: 0.25, signal: 0.4, power: 1 }, pour: { net: 'GND', layers: ['top', 'bottom'] }, places: {}, tracks: [], vias: [], holes: [], off: [] });

/** Puts the parts where their connections are short, connectors facing the edges, and cuts the board to fit. */
export function arrange(c: Circuit, seed = 7) {
  const pcb = (c.pcb ??= newPcb()), nets = netsOf(c), parts = onPcb(c), rnd = random(seed);
  if (!parts.length) throw new Error('None of these parts go on a circuit board. Add some first.');
  for (const r of Object.keys(pcb.places)) if (!parts.some((p) => p.ref === r)) delete pcb.places[r];
  const feet = parts.map((p) => footprint(c, p, nets)), n = parts.length, gap = 0.9;
  const at = parts.map((p): PcbPlace => pcb.places[p.ref] ?? { at: [0, 0], turn: 0 }), fixed = parts.map((p) => !!pcb.places[p.ref]?.locked);
  const lists = nets.list.map((net) => ({ w: net.kind === 'ground' ? 0.12 : net.kind === 'power' ? 0.6 : 1, pins: net.pins.flatMap((e) => { const i = parts.findIndex((p) => p.ref === e.part), pad = i >= 0 ? feet[i].pads.find((q) => q.pin === e.pin) : null; return pad ? [{ i, at: pad.at }] : []; }) })).filter((l) => l.pins.length > 1);
  const mine = parts.map((_, i) => lists.filter((l) => l.pins.some((q) => q.i === i)));
  const boxes = (i: number, p = at[i]) => feet[i].boxes.map((b) => placedBox([b[0] - gap / 2, b[1] - gap / 2, b[2] + gap / 2, b[3] + gap / 2], p));
  // to start: the biggest in the middle, the others round it in the order they are connected
  const area = feet.map((f) => f.boxes.reduce((s, b) => s + (b[2] - b[0]) * (b[3] - b[1]), 0)), order = parts.map((_, i) => i).sort((a, b) => (feet[b].kind === 'shield' ? 1e6 : 0) + area[b] - (feet[a].kind === 'shield' ? 1e6 : 0) - area[a]);
  const reach = Math.sqrt(area.reduce((s, a) => s + a, 0) * 1.6);
  order.forEach((i, k) => { if (fixed[i]) return; const t = k * 2.4, r = k ? (reach / 2) * Math.sqrt(k / n) : 0; at[i] = { at: [snap(Math.cos(t) * r), snap(Math.sin(t) * r)], turn: 0 }; });
  let cache = parts.map((_, i) => boxes(i));
  const wireLen = (l: (typeof lists)[0]) => { let a = 1e9, b = 1e9, x = -1e9, y = -1e9; for (const q of l.pins) { const [u, v] = turned(q.at, at[q.i].turn), px = u + at[q.i].at[0], py = v + at[q.i].at[1]; a = Math.min(a, px); x = Math.max(x, px); b = Math.min(b, py); y = Math.max(y, py); } return l.w * (x - a + (y - b)); };
  const clash = (i: number, heat: number) => { let s = 0; for (let j = 0; j < n; j++) if (j !== i) for (const a of cache[i]) for (const b of cache[j]) { const [x, y] = overlap(a, b); if (x > 0 && y > 0) s += (Math.min(x, y) * 6 + x * y) * heat; } return s; };
  const extent = (): Box => cache.flat().reduce((a, b) => join(a, b));
  const edge = (i: number, e: Box) => { const f = feet[i].faces; if (!f) return 0; const d = turned(f, at[i].turn), b = cache[i][0]; return (d[0] > 0.5 ? e[2] - b[2] : d[0] < -0.5 ? b[0] - e[0] : d[1] > 0.5 ? e[3] - b[3] : b[1] - e[1]) * 2.2; };
  const spread = (e: Box) => { const w = e[2] - e[0], h = e[3] - e[1]; return (w + h) * 1.6 + Math.abs(w - h * 1.4) * 0.15; };
  const whole = (e: Box) => { let s = spread(e); for (let i = 0; i < n; i++) s += edge(i, e); return s; };
  const loose = order.filter((i) => !fixed[i]), rounds = loose.length ? Math.min(90_000, 9000 + loose.length * 4500) : 0;
  let far = whole(extent());
  for (let k = 0; k < rounds; k++) {
    const p = k / rounds, T = 26 * (1 - p) ** 2.2 + 0.05, heat = 0.6 + p * p * 14, i = loose[Math.floor(rnd() * loose.length)], roll = rnd(), was = at[i], old = cache[i];
    const j = roll > 0.93 && loose.length > 1 ? loose[Math.floor(rnd() * loose.length)] : -1;
    if (j === i) continue;
    const near = (x: number) => mine[x].reduce((s, l) => s + wireLen(l), 0) + clash(x, heat);
    const before = near(i) + (j >= 0 ? near(j) : 0) + far, wasJ = j >= 0 ? at[j] : null, oldJ = j >= 0 ? cache[j] : null;
    if (j >= 0) { at[i] = { ...was, at: wasJ!.at }; at[j] = { ...wasJ!, at: was.at }; cache[j] = boxes(j); }
    else if (roll < 0.18) at[i] = { ...was, turn: ((was.turn + [90, 180, 270][Math.floor(rnd() * 3)]) % 360) as Turn };
    else if (roll < 0.26 && mine[i].length) { const l = mine[i][Math.floor(rnd() * mine[i].length)], q = l.pins[Math.floor(rnd() * l.pins.length)], s = 6 + rnd() * 14, t = rnd() * 6.28; at[i] = { ...was, at: [snap(at[q.i].at[0] + Math.cos(t) * s), snap(at[q.i].at[1] + Math.sin(t) * s)] }; }
    else { const s = 1.3 + reach * 0.35 * (1 - p) ** 1.5; at[i] = { ...was, at: [snap(was.at[0] + (rnd() - 0.5) * 2 * s), snap(was.at[1] + (rnd() - 0.5) * 2 * s)] }; }
    cache[i] = boxes(i);
    const next = whole(extent()), gain = near(i) + (j >= 0 ? near(j) : 0) + next - before;
    if (gain > 0 && rnd() > Math.exp(-gain / T)) { at[i] = was; cache[i] = old; if (j >= 0) { at[j] = wasJ!; cache[j] = oldJ!; } } else far = next;
  }
  // anything still touching is pushed apart
  for (let k = 0; k < 600; k++) {
    let moved = false;
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) for (const a of cache[i]) for (const b of cache[j]) {
      const [x, y] = overlap(a, b); if (x <= 0.01 || y <= 0.01) continue;
      const m = fixed[i] ? j : feet[i].kind === 'shield' && !fixed[j] ? j : i; if (fixed[m]) continue; const s = m === i ? 1 : -1, step = GRID * 2;
      const ax = x < y ? 0 : 1, sign = ((a[ax] + a[ax + 2]) / 2 >= (b[ax] + b[ax + 2]) / 2 ? 1 : -1) * s, to: Vec2 = [...at[m].at]; to[ax] = snap(to[ax] + sign * Math.max(step, Math.ceil((ax ? y : x) / 2 / step) * step)); at[m] = { ...at[m], at: to }; cache[m] = boxes(m); moved = true;
    }
    if (!moved) break;
  }
  // the board, with room at its edge and screw holes at its corners
  let e = extent(); const roomy = e[2] - e[0] > 26 && e[3] - e[1] > 20, m = 1.6; e = [e[0] - m, e[1] - m, e[2] + m, e[3] + m];
  const corner = (q: Box): Box[] => [[q[0], q[1]], [q[2] - 6.6, q[1]], [q[0], q[3] - 6.6], [q[2] - 6.6, q[3] - 6.6]].map(([x, y]) => [x, y, x + 6.6, y + 6.6] as Box);
  const hits = (q: Box) => corner(q).some((h) => cache.flat().some((b) => { const [x, y] = overlap(h, b); return x > 0 && y > 0; }));
  if (roomy && hits(e)) { const wide: Box = [e[0] - 7, e[1], e[2] + 7, e[3]], tall: Box = [e[0], e[1] - 7, e[2], e[3] + 7], up = [wide, tall].filter((q) => !hits(q)).sort((a, b) => (a[2] - a[0]) * (a[3] - a[1]) - (b[2] - b[0]) * (b[3] - b[1]))[0]; e = up ?? wide; }
  const mid: Vec2 = parts.some((_, i) => fixed[i]) ? [0, 0] : [snap((e[0] + e[2]) / 2), snap((e[1] + e[3]) / 2)];
  const half: Vec2 = [Math.ceil(Math.max(e[2] - mid[0], mid[0] - e[0]) * 2) / 2, Math.ceil(Math.max(e[3] - mid[1], mid[1] - e[1]) * 2) / 2];
  pcb.width = half[0] * 2; pcb.height = half[1] * 2; pcb.corner = roomy ? 3 : 1.5;
  parts.forEach((p, i) => { pcb.places[p.ref] = { at: [r2(at[i].at[0] - mid[0]), r2(at[i].at[1] - mid[1])], turn: at[i].turn, ...(fixed[i] ? { locked: true } : {}) }; });
  pcb.holes = roomy ? [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y]) => ({ at: [r2(x * (half[0] - 3.4)), r2(y * (half[1] - 3.4))] as Vec2, d: 3.2 })) : [];
  pcb.tracks = pcb.tracks.filter((t) => t.hand && fixed.some(Boolean)); pcb.vias = [];
}

// ---------------------------------------------------------------- distances

export function segDist(a: Vec2, b: Vec2, p: Vec2): number { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]); }
function segSeg(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  const side = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]), s1 = side(a, b, c), s2 = side(a, b, d), s3 = side(c, d, a), s4 = side(c, d, b);
  if (((s1 > 0 && s2 < 0) || (s1 < 0 && s2 > 0)) && ((s3 > 0 && s4 < 0) || (s3 < 0 && s4 > 0))) return 0;
  return Math.min(segDist(a, b, c), segDist(a, b, d), segDist(c, d, a), segDist(c, d, b));
}
interface Seg { a: Vec2; b: Vec2; r: number; layer: 0 | 1; net: string }
export const segsOf = (tracks: PcbTrack[]): Seg[] => tracks.flatMap((t) => t.points.slice(1).map((b, i): Seg => ({ a: t.points[i], b, r: t.width / 2, layer: t.layer === 'top' ? 0 : 1, net: t.net })));

// ---------------------------------------------------------------- routing

/** The grid the tracks run on. */
class Grid {
  readonly nx: number; readonly ny: number; readonly n: number; readonly x0: number; readonly y0: number;
  constructor(readonly w: number, readonly h: number) { const a = Math.floor(w / 2 / GRID), b = Math.floor(h / 2 / GRID); this.nx = a * 2 + 1; this.ny = b * 2 + 1; this.x0 = -a * GRID; this.y0 = -b * GRID; this.n = this.nx * this.ny; }
  at(i: number): Vec2 { return [this.x0 + (i % this.nx) * GRID, this.y0 + Math.floor(i / this.nx) * GRID]; }
  /** Calls `f` with every cell within `r` of a line. */
  near(a: Vec2, b: Vec2, r: number, f: (i: number, d: number) => void) {
    const x0 = Math.max(0, Math.ceil((Math.min(a[0], b[0]) - r - this.x0) / GRID)), x1 = Math.min(this.nx - 1, Math.floor((Math.max(a[0], b[0]) + r - this.x0) / GRID)), y0 = Math.max(0, Math.ceil((Math.min(a[1], b[1]) - r - this.y0) / GRID)), y1 = Math.min(this.ny - 1, Math.floor((Math.max(a[1], b[1]) + r - this.y0) / GRID));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const d = segDist(a, b, [this.x0 + x * GRID, this.y0 + y * GRID]); if (d < r - 1e-6) f(y * this.nx + x, d); }
  }
}
class Heap { private k: number[] = []; private v: number[] = []; get size() { return this.k.length; } push(k: number, v: number) { let i = this.k.length; this.k.push(k); this.v.push(v); while (i) { const p = (i - 1) >> 1; if (this.k[p] <= k) break; this.k[i] = this.k[p]; this.v[i] = this.v[p]; i = p; } this.k[i] = k; this.v[i] = v; } pop(): number { const out = this.v[0], k = this.k.pop()!, v = this.v.pop()!, n = this.k.length; if (n) { let i = 0; for (;;) { let c = i * 2 + 1; if (c >= n) break; if (c + 1 < n && this.k[c + 1] < this.k[c]) c++; if (this.k[c] >= k) break; this.k[i] = this.k[c]; this.v[i] = this.v[c]; i = c; } this.k[i] = k; this.v[i] = v; } return out; } }

export interface RouteState { done: number; of: number; left: string[] }
/** Lays the tracks. A generator, so a page can draw between nets; run it to the end with `route`. */
export function* routing(c: Circuit): Generator<RouteState, RouteState> {
  const pcb = c.pcb!, nets = netsOf(c), pads = padsOf(c, nets), g = new Grid(pcb.width, pcb.height), N = g.n, { clearance } = pcb.rules;
  const kept = pcb.tracks.filter((t) => t.hand), poured = pcb.pour?.layers.length ? pcb.pour.net : null;
  interface Wire { segs: Seg[]; vias: PcbVia[] }
  const laid = new Map<string, Wire>(), of = new Map(nets.list.map((n) => [n.name, n])), wantW = new Map<string, number>();
  const work = nets.list.filter((n) => pads.filter((p) => p.net === n.name).length > 1);
  for (const n of work) wantW.set(n.name, trackWidth(c, n));
  const span = (name: string) => { const p = pads.filter((q) => q.net === name), b = boxOf(p.map((q) => q.at), 0); return b[2] - b[0] + b[3] - b[1] + p.length * 3; };
  let queue = work.map((n) => n.name).sort((a, b) => (a === poured ? 1e6 : 0) - (b === poured ? 1e6 : 0) + span(a) - (wantW.get(a)! > 0.6 ? 25 : 0) - span(b) + (wantW.get(b)! > 0.6 ? 25 : 0));
  const hard = new Uint8Array(N * 2), noVia = new Uint8Array(N), soft = new Uint16Array(N * 2), past = new Float32Array(N * 2), cost = new Float32Array(N * 2), from = new Int32Array(N * 2);
  const others = (name: string) => [...laid].filter(([n]) => n !== name), handSegs = segsOf(kept);

  /** Routes one net at a width. Tracks of others may be crossed for a price; those are taken up again after. */
  function lay(name: string, width: number, press: number): { wire: Wire; hit: Set<string> } | null {
    hard.fill(0); noVia.fill(0); soft.fill(0); const r = width / 2, own = pads.filter((p) => p.net === name), rv = VIA.d / 2;
    const block = (a: Vec2, b: Vec2, d: number, layer?: number) => g.near(a, b, d, (i) => { if (layer !== 1) hard[i] = 1; if (layer !== 0) hard[i + N] = 1; });
    for (let i = 0; i < N; i++) { const [x, y] = g.at(i), e = Math.min(pcb.width / 2 - Math.abs(x), pcb.height / 2 - Math.abs(y)); if (e < EDGE + r) hard[i] = hard[i + N] = 1; if (e < EDGE + rv) noVia[i] = 1; }
    for (const h of pcb.holes) { block(h.at, h.at, h.d / 2 + 1.4 + r); g.near(h.at, h.at, h.d / 2 + 1.4 + rv, (i) => { noVia[i] = 1; }); }
    for (const p of pads) if (p.net !== name) { block(p.at, p.at, p.d / 2 + clearance + r); g.near(p.at, p.at, p.d / 2 + clearance + rv, (i) => { noVia[i] = 1; }); } else g.near(p.at, p.at, p.d / 2 + 0.3, (i) => { noVia[i] = 1; });
    for (const s of handSegs) if (s.net !== name) { block(s.a, s.b, s.r + clearance + r, s.layer); g.near(s.a, s.b, s.r + clearance + rv, (i) => { noVia[i] = 1; }); }
    const add = (i: number) => { if (soft[i] < 9) soft[i]++; };
    for (const [, w] of others(name)) { for (const s of w.segs) g.near(s.a, s.b, s.r + clearance + r, (i) => add(i + s.layer * N)); for (const v of w.vias) g.near(v.at, v.at, v.d / 2 + clearance + r, (i) => { add(i); add(i + N); }); }
    // pads that are one already: joined inside their part, or by tracks drawn by hand
    const group = own.map((_, i) => i), find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i]))), cells = own.map((p) => { const l: number[] = []; g.near(p.at, p.at, Math.max(p.d / 2 - 0.1, 0.46), (i) => { if (!hard[i] || !hard[i + N]) l.push(i); }); return l; });
    own.forEach((p, i) => { if (p.inside) { const j = own.findIndex((q) => q.inside === p.inside); if (j < i) group[find(i)] = find(j); } });
    const handed = handSegs.filter((s) => s.net === name); for (let k = 0; k < 3; k++) for (const s of handed) { const on = own.map((_, i) => i).filter((i) => handed.some((t) => t === s && segDist(t.a, t.b, own[i].at) < own[i].d / 2 + t.r)); for (const i of on.slice(1)) group[find(i)] = find(on[0]); }
    const wire: Wire = { segs: [], vias: [] }, hit = new Set<string>(), tree = new Set<number>(), done = new Set<number>([find(0)]);
    const start = (root: number) => own.forEach((_, i) => { if (find(i) === root) for (const q of cells[i]) { if (!hard[q]) tree.add(q); if (!hard[q + N]) tree.add(q + N); } });
    start(find(0));
    const cheap = name === poured ? 0.35 : 1;
    while (own.some((_, i) => !done.has(find(i)))) {
      const goal = new Map<number, number>(), aims: Vec2[] = []; own.forEach((p, i) => { if (done.has(find(i))) return; aims.push(p.at); for (const q of cells[i]) { goal.set(q, i); goal.set(q + N, i); } });
      const guess = (i: number) => { const [x, y] = g.at(i % N); let b = 1e9; for (const p of aims) { const dx = Math.abs(p[0] - x), dy = Math.abs(p[1] - y), d = Math.max(dx, dy) + 0.414 * Math.min(dx, dy); if (d < b) b = d; } return Math.max(0, b / GRID - 1) * cheap; };
      cost.fill(1e9); const open = new Heap(); for (const i of tree) { cost[i] = 0; from[i] = -1; open.push(guess(i), i); }
      let end = -1;
      while (open.size) {
        const i = open.pop(), q = i % N, L = i >= N ? 1 : 0, x = q % g.nx, y = (q / g.nx) | 0, k0 = cost[i];
        if (closed[i] === stamp) continue; closed[i] = stamp;
        if (goal.has(i)) { end = i; break; }
        const dir = from[i] >= 0 && Math.abs(from[i] - i) < N ? i - from[i] : 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if ((!dx && !dy) || x + dx < 0 || y + dy < 0 || x + dx >= g.nx || y + dy >= g.ny) continue;
          const step = dy * g.nx + dx, j = i + step; if (hard[j] || closed[j] === stamp || (dx && dy && (hard[i + dx] || hard[i + dy * g.nx]))) continue;
          const along = dx && dy ? 1.414 : (L === 0) === (dx !== 0) ? 1 : 1.12, k = k0 + along * cheap + (dir && dir !== step ? 0.35 : 0) + (soft[j] ? press * soft[j] * (1 + past[j]) : 0);
          if (k < cost[j]) { cost[j] = k; from[j] = i; open.push(k + guess(j), j); }
        }
        const j = i + (L ? -N : N); if (!noVia[q] && !hard[j] && closed[j] !== stamp) { const k = k0 + 9 + (soft[j] + soft[i] ? press * (soft[j] + soft[i]) * (1 + past[j]) : 0); if (k < cost[j]) { cost[j] = k; from[j] = i; open.push(k + guess(j), j); } }
      }
      stamp++;
      if (end < 0) return null;
      // back along the way it came, a new line at every corner and layer
      const path: number[] = []; for (let i = end; i >= 0; i = from[i]) path.push(i); path.reverse();
      const goalPad = own[goal.get(end)!]; let run: Vec2[] = [], layer = path[0] >= N ? 1 : 0;
      const near = own.map((p, i) => ({ p, i })).filter(({ i }) => done.has(find(i)) && cells[i].includes(path[0] % N))[0]?.p; if (near) run.push(near.at);
      const flush = () => { const pts: Vec2[] = []; for (const p of run) { const a = pts[pts.length - 1], b = pts[pts.length - 2]; if (a && Math.hypot(a[0] - p[0], a[1] - p[1]) < 1e-6) continue; if (a && b && Math.abs((a[0] - b[0]) * (p[1] - a[1]) - (a[1] - b[1]) * (p[0] - a[0])) < 1e-6) pts.pop(); pts.push(p); } for (let i = 1; i < pts.length; i++) wire.segs.push({ a: pts[i - 1], b: pts[i], r, layer: layer as 0 | 1, net: name }); run = []; };
      for (const i of path) { const L = i >= N ? 1 : 0, p = g.at(i % N).map(r2) as Vec2; if (L !== layer) { flush(); wire.vias.push({ net: name, at: p, d: VIA.d, drill: VIA.drill }); layer = L; } run.push(p); if (soft[i]) past[i] += 0.5; tree.add(i); }
      run.push(goalPad.at); flush(); const root = find(goal.get(end)!); done.add(root); start(root);
    }
    for (const [n, w] of others(name)) if (w.segs.some((s) => wire.segs.some((t) => t.layer === s.layer && segSeg(s.a, s.b, t.a, t.b) < s.r + t.r + clearance - 1e-3) || wire.vias.some((v) => segDist(s.a, s.b, v.at) < s.r + v.d / 2 + clearance - 1e-3)) || w.vias.some((v) => wire.segs.some((t) => segDist(t.a, t.b, v.at) < t.r + v.d / 2 + clearance - 1e-3) || wire.vias.some((u) => Math.hypot(u.at[0] - v.at[0], u.at[1] - v.at[1]) < (u.d + v.d) / 2 + clearance - 1e-3))) hit.add(n);
    return { wire, hit };
  }
  const closed = new Int32Array(N * 2); let stamp = 1;
  const tries = new Map<string, number>(), limit = work.length * 9 + 40; let k = 0; const left = new Set<string>();
  while (queue.length && k++ < limit) {
    const name = queue.shift()!, t = (tries.get(name) ?? 0) + 1; tries.set(name, t); laid.delete(name);
    const want = wantW.get(name)!; let got: ReturnType<typeof lay> = null;
    for (const w of [want, want * 0.7, Math.max(0.5, want * 0.45), pcb.rules.signal].filter((x, i, a) => x >= pcb.rules.signal - 1e-9 && a.indexOf(x) === i)) { got = lay(name, r2(w), 2.5 + k * 0.12 + t * 3); if (got) break; }
    if (!got) { left.add(name); yield { done: laid.size, of: work.length, left: [...left] }; continue; }
    left.delete(name); laid.set(name, got.wire); for (const h of got.hit) { laid.delete(h); if (!queue.includes(h)) queue.push(h); }
    // the net that fills the board goes down after the rest
    if (poured && queue.includes(poured)) queue = [...queue.filter((q) => q !== poured), poured];
    yield { done: laid.size, of: work.length, left: [...left] };
  }
  // whatever is still crossing something is left out, and said
  for (const name of queue) { laid.delete(name); const got = lay(name, pcb.rules.signal, 1e6); if (got && !got.hit.size) laid.set(name, got.wire); else left.add(name); }
  pcb.tracks = [...kept, ...[...laid].flatMap(([net, w]) => chain(w.segs).map((q): PcbTrack => ({ net, layer: LAYERS[q.layer], width: r2(q.r * 2), points: q.points })))];
  pcb.vias = [...laid.values()].flatMap((w) => w.vias); void of;
  return { done: laid.size, of: work.length, left: [...left] };
}
export function route(c: Circuit): RouteState { const r = routing(c); for (;;) { const s = r.next(); if (s.done) return s.value; } }
/** Lines end to end as one track. */
function chain(segs: Seg[]): { layer: 0 | 1; r: number; points: Vec2[] }[] {
  const out: { layer: 0 | 1; r: number; points: Vec2[] }[] = [];
  for (const s of segs) { const l = out[out.length - 1], e = l?.points[l.points.length - 1]; if (l && l.layer === s.layer && l.r === s.r && e![0] === s.a[0] && e![1] === s.a[1]) l.points.push(s.b); else out.push({ layer: s.layer, r: s.r, points: [s.a, s.b] }); }
  return out;
}

// ---------------------------------------------------------------- what is joined, and what is wrong

export interface PcbIssue { kind: 'open' | 'gap' | 'edge' | 'overlap' | 'thin' | 'outside' | 'missing'; text: string; at?: Vec2; refs?: string[]; serious: boolean }
/** Joins between pads that the copper does not make yet: the nearest pair of each two pieces. */
export function airwires(c: Circuit, nets: Nets = netsOf(c)): { net: string; a: Vec2; b: Vec2; pads: [BoardPad, BoardPad] }[] {
  const pcb = c.pcb!, pads = padsOf(c, nets), segs = segsOf(pcb.tracks), out: ReturnType<typeof airwires> = [], pour = pcb.pour?.layers.length ? pourPieces(c, pads, segs) : null;
  for (const net of nets.list) {
    const mine = pads.filter((p) => p.net === net.name); if (mine.length < 2) continue;
    const s = segs.filter((x) => x.net === net.name), v = pcb.vias.filter((x) => x.net === net.name), n = mine.length, up = Array.from({ length: n + s.length + v.length }, (_, i) => i), find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i]))), tie = (a: number, b: number) => { up[find(a)] = find(b); };
    mine.forEach((p, i) => { if (p.inside) tie(i, mine.findIndex((q) => q.inside === p.inside)); s.forEach((x, j) => { if (segDist(x.a, x.b, p.at) < p.d / 2 + x.r) tie(i, n + j); }); v.forEach((x, j) => { if (Math.hypot(x.at[0] - p.at[0], x.at[1] - p.at[1]) < (p.d + x.d) / 2) tie(i, n + s.length + j); }); });
    s.forEach((x, i) => { for (let j = 0; j < i; j++) if (s[j].layer === x.layer && segSeg(x.a, x.b, s[j].a, s[j].b) < x.r + s[j].r) tie(n + i, n + j); v.forEach((y, j) => { if (segDist(x.a, x.b, y.at) < x.r + y.d / 2) tie(n + i, n + s.length + j); }); });
    if (pour && net.name === pcb.pour!.net) { const seen = new Map<number, number>(); const put = (k: number, pieces: number[]) => { for (const q of pieces) { if (seen.has(q)) tie(k, seen.get(q)!); else seen.set(q, k); } }; mine.forEach((p, i) => put(i, SPOKES.flatMap(([x, y]) => pour.at([p.at[0] + x * (p.d / 2 + 0.75), p.at[1] + y * (p.d / 2 + 0.75)], 0.47)))); v.forEach((x, j) => put(n + s.length + j, pour.at(x.at, x.d / 2 + 0.4))); s.forEach((x, j) => put(n + j, pour.along(x))); }
    const groups = new Map<number, BoardPad[]>(); mine.forEach((p, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(p); });
    const rest = [...groups.values()]; const joined = rest.splice(0, 1).flat();
    while (rest.length) { let best = { d: 1e9, i: 0, a: joined[0], b: rest[0][0] }; rest.forEach((q, i) => { for (const b of q) for (const a of joined) { const d = Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]); if (d < best.d) best = { d, i, a, b }; } }); out.push({ net: net.name, a: best.a.at, b: best.b.at, pads: [best.a, best.b] }); joined.push(...rest.splice(best.i, 1)[0]); }
  }
  return out;
}
/** The four ways a pad of the fill's own net is joined to it. */
export const SPOKES: Vec2[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** The copper fill, as pieces: which one is at a place, on either side. */
function pourPieces(c: Circuit, pads: BoardPad[], segs: Seg[]) {
  const pcb = c.pcb!, g = new Grid(pcb.width, pcb.height), N = g.n, on = new Uint8Array(N * 2), piece = new Int32Array(N * 2), need = pcb.rules.clearance + 0.15, net = pcb.pour!.net;
  LAYERS.forEach((l, k) => { if (pcb.pour!.layers.includes(l)) on.fill(1, k * N, (k + 1) * N); });
  for (let i = 0; i < N; i++) { const [x, y] = g.at(i); if (Math.min(pcb.width / 2 - Math.abs(x), pcb.height / 2 - Math.abs(y)) < EDGE + 0.15) on[i] = on[i + N] = 0; }
  const cut = (a: Vec2, b: Vec2, r: number, layer?: number) => g.near(a, b, r, (i) => { if (layer !== 1) on[i] = 0; if (layer !== 0) on[i + N] = 0; });
  for (const p of pads) if (p.net !== net) cut(p.at, p.at, p.d / 2 + need); for (const s of segs) if (s.net !== net) cut(s.a, s.b, s.r + need, s.layer); for (const v of pcb.vias) if (v.net !== net) cut(v.at, v.at, v.d / 2 + need); for (const h of pcb.holes) cut(h.at, h.at, h.d / 2 + 0.5);
  let k = 0; for (let i = 0; i < N * 2; i++) if (on[i] && !piece[i]) { k++; const stack = [i]; piece[i] = k; while (stack.length) { const q = stack.pop()!, x = (q % N) % g.nx, y = Math.floor((q % N) / g.nx); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { if (x + dx < 0 || y + dy < 0 || x + dx >= g.nx || y + dy >= g.ny) continue; const j = q + dx + dy * g.nx; if (on[j] && !piece[j]) { piece[j] = k; stack.push(j); } } } }
  const find = (a: Vec2, b: Vec2, r: number, layer?: number) => { const s = new Set<number>(); g.near(a, b, r, (i) => { if (layer !== 1 && piece[i]) s.add(piece[i]); if (layer !== 0 && piece[i + N]) s.add(piece[i + N]); }); return [...s]; };
  return { at: (p: Vec2, r: number) => find(p, p, r), along: (s: Seg) => find(s.a, s.b, s.r + 0.3, s.layer) };
}

/** Everything that would stop the board being made, or working. */
export function checkPcb(c: Circuit): PcbIssue[] {
  const pcb = c.pcb; if (!pcb) return [];
  const nets = netsOf(c), pads = padsOf(c, nets), segs = segsOf(pcb.tracks), out: PcbIssue[] = [], parts = onPcb(c), { clearance } = pcb.rules, say = (i: PcbIssue) => { if (out.length < 60) out.push(i); };
  // a net nobody named is called by two of the pins it joins
  const called = (name: string) => { const pins = /^N\d+$/.test(name) ? pads.filter((p) => p.net === name) : []; return pins.length > 1 ? `${pins[0].ref} ${pins[0].pin} to ${pins[1].ref} ${pins[1].pin}` : name.replace(/_/g, ' '); };
  const missing = parts.filter((p) => !pcb.places[p.ref]); if (missing.length) say({ kind: 'missing', text: `${missing.map((p) => p.ref).join(', ')} ${missing.length > 1 ? 'are' : 'is'} not on the board yet. Arrange the parts to place ${missing.length > 1 ? 'them' : 'it'}.`, refs: missing.map((p) => p.ref), serious: true });
  const air = airwires(c, nets); for (const a of air.slice(0, 12)) say({ kind: 'open', text: `${a.pads[0].ref} ${a.pads[0].pin} and ${a.pads[1].ref} ${a.pads[1].pin}${/^N\d+$/.test(a.net) ? '' : ` (${called(a.net)})`} are not joined.`, at: [(a.a[0] + a.b[0]) / 2, (a.a[1] + a.b[1]) / 2], refs: [a.pads[0].ref, a.pads[1].ref], serious: true });
  if (air.length > 12) say({ kind: 'open', text: `${air.length - 12} more connections are not made.`, serious: true });
  const boxes = parts.filter((p) => pcb.places[p.ref]).map((p) => ({ p, b: footprint(c, p, nets).boxes.map((b) => placedBox(b, pcb.places[p.ref])) }));
  boxes.forEach((x, i) => { for (const y of boxes.slice(0, i)) if (x.b.some((a) => y.b.some((b) => { const [u, v] = overlap(a, b); return u > 0.2 && v > 0.2; }))) say({ kind: 'overlap', text: `${x.p.ref} and ${y.p.ref} are in the same place.`, at: pcb.places[x.p.ref].at, refs: [x.p.ref, y.p.ref], serious: true }); });
  const e = (p: Vec2) => Math.min(pcb.width / 2 - Math.abs(p[0]), pcb.height / 2 - Math.abs(p[1])), off = new Set<string>();
  for (const p of pads) if (e(p.at) < p.d / 2 + 0.3 && !off.has(p.ref)) { off.add(p.ref); say({ kind: 'outside', text: e(p.at) < 0 ? `${p.ref} is off the board.` : `${p.ref}'s pad ${p.pin} is too close to the edge.`, at: p.at, refs: [p.ref], serious: true }); }
  for (const h of pcb.holes) for (const p of pads) if (Math.hypot(p.at[0] - h.at[0], p.at[1] - h.at[1]) < h.d / 2 + p.d / 2 + 0.5) say({ kind: 'gap', text: `A screw hole runs into ${p.ref}'s pad ${p.pin}.`, at: h.at, refs: [p.ref], serious: true });
  const tight = clearance - 0.02, near = (d: number) => `${Math.max(0, d).toFixed(2)} mm`;
  for (const s of segs) if (Math.min(e(s.a), e(s.b)) < s.r + 0.25) { say({ kind: 'edge', text: `The track ${/^N\d+$/.test(s.net) ? 'from' : 'of'} ${called(s.net)} runs along the edge of the board, where it would be cut.`, at: s.a, serious: true }); break; }
  const said = new Set<string>(), clash = (one: string, two: string, d: number, at: Vec2) => { const a = called(one), b = called(two), k = [a, b].sort().join('|'); if (said.has(k)) return; said.add(k); say({ kind: 'gap', text: d <= 0.001 ? `${a} and ${b} touch, so they would be shorted together.` : `${a} and ${b} are only ${near(d)} apart. The rule is ${clearance} mm.`, at, serious: true }); };
  for (let i = 0; i < segs.length; i++) { const s = segs[i]; for (let j = 0; j < i; j++) { const t = segs[j]; if (t.net === s.net || t.layer !== s.layer) continue; if (Math.min(s.a[0], s.b[0]) - Math.max(t.a[0], t.b[0]) > 5 || Math.min(t.a[0], t.b[0]) - Math.max(s.a[0], s.b[0]) > 5) continue; const d = segSeg(s.a, s.b, t.a, t.b) - s.r - t.r; if (d < tight) clash(s.net, t.net, d, s.a); } for (const p of pads) if (p.net !== s.net) { const d = segDist(s.a, s.b, p.at) - s.r - p.d / 2; if (d < tight) clash(s.net, `${p.ref} ${p.pin}`, d, p.at); } for (const v of pcb.vias) if (v.net !== s.net) { const d = segDist(s.a, s.b, v.at) - s.r - v.d / 2; if (d < tight) clash(s.net, v.net, d, v.at); } }
  pcb.vias.forEach((v, i) => { for (const p of pads) if (p.net !== v.net) { const d = Math.hypot(p.at[0] - v.at[0], p.at[1] - v.at[1]) - (p.d + v.d) / 2; if (d < tight) clash(v.net, `${p.ref} ${p.pin}`, d, v.at); } for (const u of pcb.vias.slice(0, i)) if (u.net !== v.net) { const d = Math.hypot(u.at[0] - v.at[0], u.at[1] - v.at[1]) - (u.d + v.d) / 2; if (d < tight) clash(v.net, u.net, d, v.at); } });
  for (const n of nets.list) { const amps = netAmps(c, n), need = widthFor(amps); if (amps < 0.3 || n.name === pcb.pour?.net) continue; const thin = Math.min(...segs.filter((s) => s.net === n.name).map((s) => s.r * 2)); if (thin < need * 0.8 && thin < 1e3) say({ kind: 'thin', text: `${called(n.name)} may carry ${amps.toFixed(1)} A and has a track only ${thin.toFixed(1)} mm wide. Make it ${need.toFixed(1)} mm, or it will get hot.`, at: segs.find((s) => s.net === n.name)?.a, serious: false }); }
  return out;
}

/** The copper fill goes to the net most grounds are on, by the name it has now. */
function fill(c: Circuit, nets = netsOf(c)) {
  const pcb = c.pcb!, g = nets.list.filter((n) => n.kind === 'ground').sort((a, b) => b.pins.length - a.pins.length)[0];
  if (pcb.pour) { if (g) pcb.pour = { ...pcb.pour, net: g.name }; else delete pcb.pour; }
}
/** Makes the board at least this large, its screw holes staying in the corners. Lay the tracks after it. */
export function growPcb(c: Circuit, width: number, height: number) {
  const pcb = c.pcb!, w = Math.max(pcb.width, width), h = Math.max(pcb.height, height), dx = (w - pcb.width) / 2, dy = (h - pcb.height) / 2;
  pcb.width = w; pcb.height = h; pcb.holes = pcb.holes.map((q) => ({ ...q, at: [r2(q.at[0] + Math.sign(q.at[0]) * dx), r2(q.at[1] + Math.sign(q.at[1]) * dy)] as Vec2 }));
}
/** After a change to the circuit: new parts find a place beside those that are there, which stay, and the tracks are laid again. */
export function updatePcb(c: Circuit): { state: RouteState; issues: PcbIssue[] } {
  const pcb = c.pcb!, parts = onPcb(c), { width, height } = pcb;
  if (!parts.length) return makePcb(c);
  for (const r of Object.keys(pcb.places)) if (!parts.some((p) => p.ref === r)) delete pcb.places[r];
  if (parts.some((p) => !pcb.places[p.ref])) {
    const free = Object.entries(pcb.places).filter(([, p]) => !p.locked).map(([r]) => r);
    for (const r of free) pcb.places[r].locked = true;
    arrange(c); growPcb(c, width, height);
    for (const r of free) delete pcb.places[r].locked;
  }
  fill(c);
  return { state: route(c), issues: checkPcb(c) };
}

/** The whole job: a board from a circuit, parts arranged and tracks laid. */
export function makePcb(c: Circuit, o: { keep?: boolean } = {}): { state: RouteState; issues: PcbIssue[] } {
  if (!o.keep || !c.pcb) { const old = c.pcb; c.pcb = { ...newPcb(), ...(old ? { color: old.color, rules: old.rules, off: old.off, ...(old.pour ? { pour: old.pour } : {}) } : {}) }; }
  let best: { pcb: Pcb; state: RouteState; issues: PcbIssue[] } | null = null;
  // another arrangement when the first cannot be joined up
  for (const seed of [7, 21, 88]) {
    arrange(c, seed); fill(c);
    const state = route(c), issues = checkPcb(c), bad = issues.filter((i) => i.serious).length;
    if (!best || bad < best.issues.filter((i) => i.serious).length) best = { pcb: structuredClone(c.pcb!), state, issues };
    if (!bad) break;
  }
  c.pcb = best!.pcb; return { state: best!.state, issues: best!.issues };
}
