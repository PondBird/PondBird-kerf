/**
 * Schematic symbols: where each part's pins are on the drawing, in grid
 * squares with y up, and the lines it is drawn with (as SVG, y down).
 */
import type { Vec2 } from '../core/types';
import { optsOf, partDef, pinsOf, turned } from './parts';
import type { CircuitPart, Side, Turn } from './types';

export interface SymbolPin { id: string; at: Vec2; /** The way out of the part. */ dir: Vec2 }
export interface SymbolGeo {
  /** 'box', or the symbol's name. */
  kind: string;
  pins: SymbolPin[];
  /** What is drawn: left, bottom, right, top. */
  body: [number, number, number, number];
  /** Room it takes: half width and half height, pins included. */
  box: Vec2;
}
const DIR: Record<Side, Vec2> = { l: [-1, 0], r: [1, 0], t: [0, 1], b: [0, -1] };
const LAYOUT: Record<string, Record<string, [number, number, Side]>> = {
  npn: { B: [-2, 0, 'l'], C: [1, 2, 't'], E: [1, -2, 'b'] }, pnp: { B: [-2, 0, 'l'], E: [1, 2, 't'], C: [1, -2, 'b'] },
  nmos: { G: [-2, 0, 'l'], D: [1, 2, 't'], S: [1, -2, 'b'] }, pmos: { G: [-2, 0, 'l'], S: [1, 2, 't'], D: [1, -2, 'b'] },
  pot: { A: [-2, 0, 'l'], B: [2, 0, 'r'], W: [0, 2, 't'] }, button: { '1': [-2, 0, 'l'], '2': [2, 0, 'r'], '1B': [-2, -1, 'l'], '2B': [2, -1, 'r'] },
  spdt: { C: [-2, 0, 'l'], A: [2, 1, 'r'], B: [2, -1, 'r'], COM: [-2, 0, 'l'], NO: [2, 1, 'r'], NC: [2, -1, 'r'] },
  battery: { '+': [0, 2, 't'], '-': [0, -2, 'b'] }, ground: { GND: [0, 0, 't'] }, label: { NET: [0, 0, 'b'] },
};
const BODY: Record<string, [number, number, number, number]> = { ground: [-0.8, -1.1, 0.8, 0], label: [-0.9, 0, 0.9, 1.3], battery: [-1, -1, 1, 1], npn: [-1.3, -1.4, 1.4, 1.4], pnp: [-1.3, -1.4, 1.4, 1.4], nmos: [-1.3, -1.4, 1.4, 1.4], pmos: [-1.3, -1.4, 1.4, 1.4], spdt: [-1.4, -1.3, 1.4, 1.3], button: [-1.4, -1.2, 1.4, 1], pot: [-1.4, -0.6, 1.4, 1.3], motor: [-1.2, -1.2, 1.2, 1.2], led: [-1.3, -0.8, 1.4, 1.6], ldr: [-1.3, -0.8, 1.3, 1.6], speaker: [-1.3, -0.6, 1.3, 1.1] };

/** Which side of its box a pin goes on: rows along a module's edge go down the left. */
function sideOf(type: string, id: string, side: Side | undefined, plain: boolean): Side {
  if (type === 'regulator') return id === 'IN' ? 'l' : id === 'OUT' ? 'r' : 'b';
  if (type === 'rgb-led') return id === 'K' ? 'r' : 'l';
  return plain ? 'l' : side ?? 'l';
}
const cache = new Map<string, SymbolGeo>();
/** A part's symbol before it is turned. */
export function symbolGeo(part: Pick<CircuitPart, 'type' | 'opts'>): SymbolGeo {
  const def = partDef(part.type), pins = pinsOf(part), key = `${def.id}|${pins.length}|${pins[0]?.id ?? ''}`, had = cache.get(key);
  if (had) return had;
  let geo: SymbolGeo;
  if (def.id === 'breadboard') geo = { kind: 'none', pins: [], body: [0, 0, 0, 0], box: [0, 0] };
  else if (def.symbol) {
    const at = LAYOUT[def.symbol], list = pins.map((p, i): SymbolPin => { const [x, y, s] = at?.[p.id] ?? (i ? [2, 0, 'r'] : [-2, 0, 'l']) as [number, number, Side]; return { id: p.id, at: [x, y], dir: DIR[s] }; });
    geo = { kind: def.symbol, pins: list, body: BODY[def.symbol] ?? [-1.3, -0.8, 1.3, 0.8], box: def.symbol === 'ground' || def.symbol === 'label' ? [1, 1] : ['npn', 'pnp', 'nmos', 'pmos', 'battery', 'pot'].includes(def.symbol) ? [2, 2] : [2, 1.5] };
  } else {
    const plain = new Set(pins.map((p) => p.side ?? 'l')).size === 1, on: Record<Side, string[]> = { l: [], r: [], t: [], b: [] };
    for (const p of pins) on[sideOf(def.id, p.id, p.side, plain)].push(p.id);
    const long = (s: Side) => Math.max(0, ...on[s].map((id) => id.length)), rows = Math.max(on.l.length, on.r.length, 2);
    const hw = Math.max(3, Math.ceil(Math.max((Math.max(on.t.length, on.b.length) * 2 + 1) / 2, (long('l') + long('r')) * 0.25 + (long('l') && long('r') ? 1.6 : 1.9)))) + 1, top = Math.floor(rows / 2), bottom = top - rows + 1;
    const out: SymbolPin[] = [];
    on.l.forEach((id, i) => out.push({ id, at: [-hw, top - i], dir: DIR.l })); on.r.forEach((id, i) => out.push({ id, at: [hw, top - i], dir: DIR.r }));
    on.t.forEach((id, i) => out.push({ id, at: [i * 2 - (on.t.length - 1), top + 2], dir: DIR.t })); on.b.forEach((id, i) => out.push({ id, at: [i * 2 - (on.b.length - 1), bottom - 2], dir: DIR.b }));
    geo = { kind: 'box', pins: out, body: [-hw + 1, bottom - (on.b.length ? 1 : 0.8), hw - 1, top + (on.t.length ? 1 : 0.8)], box: [hw, Math.max(top + (on.t.length ? 2 : 1), -bottom + (on.b.length ? 2 : 1))] };
  }
  cache.set(key, geo);
  return geo;
}
/** Boxes are not turned on their side: half a turn swaps their left and right. */
export const flips = (part: Pick<CircuitPart, 'type' | 'opts'>) => symbolGeo(part).kind === 'box';
const place = (geo: SymbolGeo, v: Vec2, turn: Turn): Vec2 => (geo.kind === 'box' ? (turn >= 180 ? [-v[0], v[1]] : v) : turned(v, turn));

/** Its pins on the drawing, turned and moved to where it is. */
export function pinSpots(part: Pick<CircuitPart, 'type' | 'opts' | 'at' | 'turn'>): SymbolPin[] {
  const g = symbolGeo(part);
  return g.pins.map((p) => { const a = place(g, p.at, part.turn); return { id: p.id, at: [a[0] + part.at[0], a[1] + part.at[1]], dir: place(g, p.dir, part.turn) }; });
}
export function bodyBox(part: Pick<CircuitPart, 'type' | 'opts' | 'at' | 'turn'>): [number, number, number, number] {
  const g = symbolGeo(part), a = place(g, [g.body[0], g.body[1]], part.turn), b = place(g, [g.body[2], g.body[3]], part.turn);
  return [Math.min(a[0], b[0]) + part.at[0], Math.min(a[1], b[1]) + part.at[1], Math.max(a[0], b[0]) + part.at[0], Math.max(a[1], b[1]) + part.at[1]];
}

// ---------------------------------------------------------------- the drawing

const line = (...p: number[]) => `<path d="M${p[0]} ${p[1]}${p.slice(2).reduce((s, v, i) => s + (i % 2 ? ` ${v}` : `L${v}`), '')}"/>`;
const solid = (d: string) => `<path class="ink" d="${d}"/>`;
/** The lines of a symbol, before it is turned. `lamp` marks what lights up, `swing` what moves. */
export function symbolArt(part: Pick<CircuitPart, 'type' | 'opts'>): string {
  const g = symbolGeo(part), o = optsOf(part), two = line(-2, 0, -1, 0) + line(1, 0, 2, 0), arrows = (d: 1 | -1) => (d > 0 ? line(0.1, -0.9, 0.7, -1.5) + solid('M.8 -1.6L.42 -1.52L.72 -1.22Z') + line(0.7, -0.7, 1.3, -1.3) + solid('M1.4 -1.4L1.02 -1.32L1.32 -1.02Z') : line(-1.3, -1.5, -0.8, -1) + solid('M-.65 -.85L-1.03 -.93L-.73 -1.23Z') + line(-0.7, -1.7, -0.2, -1.2) + solid('M-.05 -1.05L-.43 -1.13L-.13 -1.43Z'));
  const di = '<path class="body" d="M-.6 -.65L.6 0L-.6 .65Z"/>';
  switch (g.kind) {
    case 'none': return '';
    case 'resistor': return two + '<rect class="body" x="-1" y="-.38" width="2" height=".76"/>';
    case 'ldr': return two + '<rect class="body" x="-1" y="-.38" width="2" height=".76"/>' + (part.type === 'thermistor' ? line(-1.2, 0.8, -0.8, 0.8, 0.9, -0.8) : arrows(-1));
    case 'fuse': return two + '<rect class="body" x="-1" y="-.38" width="2" height=".76"/>' + line(-1, 0, 1, 0);
    case 'capacitor': return line(-2, 0, -0.2, 0) + line(0.2, 0, 2, 0) + line(-0.2, -0.8, -0.2, 0.8) + line(0.2, -0.8, 0.2, 0.8);
    case 'cap-pol': return line(-2, 0, -0.3, 0) + line(0.2, 0, 2, 0) + '<rect class="body" x="-.3" y="-.8" width=".22" height="1.6"/><rect class="ink" x=".1" y="-.8" width=".22" height="1.6"/>' + line(-0.95, -0.75, -0.55, -0.75) + line(-0.75, -0.95, -0.75, -0.55);
    case 'inductor': return two + '<path d="M-1 0a.33 .4 0 0 1 .66 0a.33 .4 0 0 1 .66 0a.33 .4 0 0 1 .68 0"/>' + (part.type === 'solenoid' ? line(-1, -0.65, 1, -0.65) : '');
    case 'diode': return line(-2, 0, -0.6, 0) + line(0.6, 0, 2, 0) + di + line(0.6, -0.65, 0.6, 0.65);
    case 'zener': return line(-2, 0, -0.6, 0) + line(0.6, 0, 2, 0) + di + line(0.85, -0.85, 0.6, -0.65, 0.6, 0.65, 0.35, 0.85);
    case 'led': return '<circle class="lamp" r="1.5"/>' + line(-2, 0, -0.6, 0) + line(0.6, 0, 2, 0) + di + line(0.6, -0.65, 0.6, 0.65) + arrows(1);
    case 'npn': case 'pnp': { const n = g.kind === 'npn'; return '<circle class="body" cx=".3" r="1.25"/>' + line(-2, 0, -0.3, 0) + '<path class="thick" d="M-.3 -.75V.75"/>' + line(-0.3, -0.35, 1, -1, 1, -2) + line(-0.3, 0.35, 1, 1, 1, 2) + (n ? solid('M.85 .93L.42 .95L.6 .56Z') : solid('M-.12 -.44L.28 -.86L.44 -.5Z')); }
    case 'nmos': case 'pmos': { const n = g.kind === 'nmos'; return '<circle class="body" cx=".3" r="1.25"/>' + line(-2, 0, -0.45, 0) + line(-0.45, -0.7, -0.45, 0.7) + '<path class="thick" d="M-.15 -.85V-.4M-.15 -.22V.22M-.15 .4V.85"/>' + line(-0.15, -0.62, 1, -0.62, 1, -2) + line(-0.15, 0.62, 1, 0.62, 1, 2) + line(-0.15, 0, 0.6, 0, 0.6, n ? 0.62 : -0.62) + (n ? solid('M-.1 0L.3 -.2V.2Z') : solid('M.5 0L.1 -.2V.2Z')); }
    case 'pot': return two + '<rect class="body" x="-1" y="-.38" width="2" height=".76"/>' + line(0, -2, 0, -0.7) + solid('M0 -.4L-.22 -.85H.22Z');
    case 'button': return line(-2, 0, -0.9, 0) + line(0.9, 0, 2, 0) + line(-2, 1, -1.35, 1, -1.35, 0) + line(2, 1, 1.35, 1, 1.35, 0) + '<circle class="body" cx="-.75" r=".16"/><circle class="body" cx=".75" r=".16"/><g class="press">' + line(-0.95, -0.42, 0.95, -0.42) + line(0, -0.42, 0, -0.95) + line(-0.35, -0.95, 0.35, -0.95) + '</g>';
    case 'spdt': return line(-2, 0, -0.9, 0) + line(0.9, -1, 2, -1) + line(0.9, 1, 2, 1) + '<circle class="body" cx="-.75" r=".16"/><circle class="body" cx=".75" cy="-1" r=".16"/><circle class="body" cx=".75" cy="1" r=".16"/><g class="swing">' + line(-0.62, -0.1, 0.62, -0.92) + '</g>';
    case 'speaker': return line(-2, 0, -0.8, 0) + line(0.8, 0, 2, 0) + '<path class="body" d="M-.8 .5A.8 .8 0 0 1 .8 .5Z" transform="translate(0 -.1)"/>' + '<path class="wave" d="M-.5 -.85a.7 .7 0 0 1 1 0M-.8 -1.15a1.1 1.1 0 0 1 1.6 0"/>';
    case 'motor': return line(-2, 0, -1.1, 0) + line(1.1, 0, 2, 0) + `<circle class="body" r="1.1"/>` + `<g class="spin"><path d="M0 0V-1.02" opacity="${part.type === 'fan' ? 1 : 0.45}"/>${part.type === 'fan' ? '<path d="M0 0L.88 .5M0 0L-.88 .5"/>' : ''}</g>`;
    case 'battery': return line(0, -2, 0, -0.45) + line(0, 0.45, 0, 2) + line(-0.9, -0.45, 0.9, -0.45) + '<path class="thick" d="M-.45 -.15H.45"/>' + line(-0.9, 0.15, 0.9, 0.15) + '<path class="thick" d="M-.45 .45H.45"/>' + line(0.75, -1.05, 1.15, -1.05) + line(0.95, -1.25, 0.95, -0.85);
    case 'ground': return line(0, 0, 0, 0.45) + line(-0.75, 0.45, 0.75, 0.45) + line(-0.45, 0.72, 0.45, 0.72) + line(-0.16, 0.99, 0.16, 0.99);
    case 'label': return line(0, 0, 0, -0.5) + `<path class="flag" d="M-.55 -.5H.55"/>`;
    default: { const [x0, y0, x1, y1] = g.body; void o; return `<rect class="body" x="${x0}" y="${-y1}" width="${x1 - x0}" height="${y1 - y0}" rx=".25"/>` + g.pins.map((p) => line(p.at[0], -p.at[1], p.at[0] - p.dir[0], -(p.at[1] - p.dir[1]))).join(''); }
  }
}
