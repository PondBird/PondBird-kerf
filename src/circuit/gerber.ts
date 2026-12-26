/**
 * What a factory needs to make the board: Gerber files (RS-274X) for the
 * copper, the solder mask, the printing and the outline, an Excellon drill
 * file, a parts list and a note on how to order it, zipped together.
 */
import type { Vec2 } from '../core/types';
import { zipStore } from '../core/export';
import { netsOf } from './model';
import { optsOf, partDef, valueOf } from './parts';
import { LAYERS, SPOKES, footprint, onPcb, padsOf, placedBox, type BoardPad } from './pcb';
import { strokes, textWidth } from './silk';
import type { Circuit, CopperLayer, Pcb } from './types';

/** The board's edge, anticlockwise, with its rounded corners. */
export function boardOutline(p: Pick<Pcb, 'width' | 'height' | 'corner'>, inset = 0, steps = 8): Vec2[] {
  const w = p.width / 2 - inset, h = p.height / 2 - inset, r = Math.max(0, Math.min(p.corner - inset, w, h)), out: Vec2[] = [];
  for (const [cx, cy, a] of [[w - r, h - r, 0], [-w + r, h - r, 90], [-w + r, -h + r, 180], [w - r, -h + r, 270]] as const) {
    if (r < 0.01) { out.push([cx, cy]); continue; }
    for (let i = 0; i <= steps; i++) { const t = ((a + (90 * i) / steps) * Math.PI) / 180; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  }
  return out;
}

/** An empty place for some writing, the lowest first; null when there is none. */
function clearSpot(pcb: Pcb, w: number, h: number, taken: number[][]): Vec2 | null {
  const x = pcb.width / 2 - w / 2 - 1, y = pcb.height / 2 - h / 2 - 1, holes = pcb.holes.map((q) => [q.at[0] - q.d / 2 - 1, q.at[1] - q.d / 2 - 1, q.at[0] + q.d / 2 + 1, q.at[1] + q.d / 2 + 1]);
  for (let v = -y; v <= y; v += 0.8) for (let k = 0; k * 1.5 <= x; k++) for (const u of k ? [k * 1.5, -k * 1.5] : [0]) if (![...taken, ...holes].some((b) => Math.min(b[2], u + w / 2 + 0.4) > Math.max(b[0], u - w / 2 - 0.4) && Math.min(b[3], v + h / 2 + 0.4) > Math.max(b[1], v - h / 2 - 0.4))) return [u, v];
  return null;
}
/** Writing on the back: the board's name, clear of the legs that come through. */
export function backLines(c: Circuit): Vec2[][] {
  const name = c.name.slice(0, 30), spot = clearSpot(c.pcb!, textWidth(name, 1.6), 1.6, padsOf(c).map((p) => [p.at[0] - p.d / 2, p.at[1] - p.d / 2, p.at[0] + p.d / 2, p.at[1] + p.d / 2]));
  return spot ? strokes(name, spot, 1.6, 0, true) : [];
}

/** The printing: each part's outline, its designator and, where there is room, its value. */
export function silkLines(c: Circuit): { lines: Vec2[][]; width: number }[] {
  const pcb = c.pcb!, nets = netsOf(c), pads = padsOf(c, nets), lines: Vec2[][] = [], words: Vec2[][] = [], bold: Vec2[][] = [];
  const covered = (b: number[]) => pads.some((p) => p.at[0] + p.d / 2 > b[0] && p.at[0] - p.d / 2 < b[2] && p.at[1] + p.d / 2 > b[1] && p.at[1] - p.d / 2 < b[3]);
  const taken: number[][] = [], w2 = pcb.width / 2 - 0.4, h2 = pcb.height / 2 - 0.4;
  for (const p of onPcb(c)) {
    const at = pcb.places[p.ref]; if (!at) continue;
    const f = footprint(c, p, nets), b = placedBox(f.outline, at), mine = pads.filter((q) => q.ref === p.ref);
    // the outline, broken where it would run over a pad
    const corners: Vec2[] = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]];
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = corners[i], [x1, y1] = corners[i + 1], n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / 0.4)); let run: Vec2[] = [];
      for (let k = 0; k <= n; k++) { const q: Vec2 = [x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n]; if (Math.abs(q[0]) > w2 || Math.abs(q[1]) > h2 || pads.some((d) => Math.hypot(d.at[0] - q[0], d.at[1] - q[1]) < d.d / 2 + 0.25)) { if (run.length > 1) lines.push([run[0], run[run.length - 1]]); run = []; } else run.push(q); }
      if (run.length > 1) lines.push([run[0], run[run.length - 1]]);
    }
    // a dot by the first leg
    const one = mine[0]; if (one && mine.length > 2) { const m: Vec2 = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], d = Math.hypot(one.at[0] - m[0], one.at[1] - m[1]) || 1, q: Vec2 = [one.at[0] + ((one.at[0] - m[0]) / d) * (one.d / 2 + 0.55), one.at[1] + ((one.at[1] - m[1]) / d) * (one.d / 2 + 0.55)]; if (Math.abs(q[0]) < w2 && Math.abs(q[1]) < h2) bold.push([q, q]); }
    const put = (text: string, h: number, spots: [Vec2, number][]) => {
      for (const [q, t] of spots) { const tw = textWidth(text, h) / 2 + 0.2, th = h / 2 + 0.2, r = t ? [q[0] - th, q[1] - tw, q[0] + th, q[1] + tw] : [q[0] - tw, q[1] - th, q[0] + tw, q[1] + th]; if (r[0] < -w2 || r[2] > w2 || r[1] < -h2 || r[3] > h2 || covered(r) || taken.some((s) => Math.min(s[2], r[2]) > Math.max(s[0], r[0]) && Math.min(s[3], r[3]) > Math.max(s[1], r[1]))) continue; taken.push(r); words.push(...strokes(text, q, h, t)); return true; }
      return false;
    };
    const mx = (b[0] + b[2]) / 2, my = (b[1] + b[3]) / 2, label = p.name && textWidth(p.name, 1.2) < 22 ? p.name : p.ref;
    const round = (h: number): [Vec2, number][] => [[[mx, my], 0], [[mx, my], 90], [[mx, my + h * 1.6], 0], [[mx, my - h * 1.6], 0], [[mx, b[3] + h * 0.8 + 0.2], 0], [[mx, b[1] - h * 0.8 - 0.2], 0], [[b[0] - h * 0.8 - 0.2, my], 90], [[b[2] + h * 0.8 + 0.2, my], 90]];
    put(label, 1.2, round(1.2)) || put(p.ref, 1, round(1));
    // connectors say which wire goes where
    if (f.faces) mine.forEach((d) => { const t = d.pin.slice(0, 5), across = Math.abs(b[2] - b[0]) >= Math.abs(b[3] - b[1]); put(t, 0.9, across ? [[[d.at[0], b[1] - 0.8], 0], [[d.at[0], b[3] + 0.8], 0], [[d.at[0], b[1] - 0.2 - textWidth(t, 0.9) / 2], 90], [[d.at[0], b[3] + 0.2 + textWidth(t, 0.9) / 2], 90]] : [[[b[0] - 0.4 - textWidth(t, 0.9) / 2, d.at[1]], 0], [[b[2] + 0.4 + textWidth(t, 0.9) / 2, d.at[1]], 0]]); });
    const v = valueOf(p); if (v && v.length < 14 && f.kind === 'legs') put(v, 0.9, round(0.9).slice(2));
  }
  const parts = onPcb(c).filter((p) => pcb.places[p.ref]).map((p) => placedBox(footprint(c, p, nets).outline, pcb.places[p.ref]));
  const name = c.name.slice(0, 30), spot = clearSpot(pcb, textWidth(name, 1.4), 1.4, [...parts, ...taken, ...pads.map((p) => [p.at[0] - p.d / 2, p.at[1] - p.d / 2, p.at[0] + p.d / 2, p.at[1] + p.d / 2])]);
  if (spot) words.push(...strokes(name, spot, 1.4));
  return [{ lines, width: 0.15 }, { lines: words, width: 0.15 }, { lines: bold, width: 0.6 }];
}

const mm = (v: number) => String(Math.round(v * 1e6));
/** One Gerber file: shapes are written in the order they are laid on. */
class Gerber {
  private apertures = new Map<string, number>(); private body: string[] = []; private now = -1; private dark = true;
  constructor(private readonly fn: string, private readonly negative = false) {}
  private use(shape: string) { let d = this.apertures.get(shape); if (d === undefined) this.apertures.set(shape, (d = 10 + this.apertures.size)); if (d !== this.now) this.body.push(`D${d}*`); this.now = d; }
  ink(dark: boolean) { if (dark !== this.dark) { this.body.push(dark ? '%LPD*%' : '%LPC*%'); this.dark = dark; } }
  dot(at: Vec2, d: number, square = false) { this.use(square ? `R,${d.toFixed(3)}X${d.toFixed(3)}` : `C,${d.toFixed(3)}`); this.body.push(`X${mm(at[0])}Y${mm(at[1])}D03*`); }
  line(pts: Vec2[], w: number) { if (pts.length > 1 && pts.every((p) => p[0] === pts[0][0] && p[1] === pts[0][1])) return this.dot(pts[0], w); this.use(`C,${w.toFixed(3)}`); pts.forEach((p, i) => this.body.push(`X${mm(p[0])}Y${mm(p[1])}D0${i ? 1 : 2}*`)); }
  fill(pts: Vec2[]) { this.body.push('G36*'); [...pts, pts[0]].forEach((p, i) => this.body.push(`X${mm(p[0])}Y${mm(p[1])}D0${i ? 1 : 2}*`)); this.body.push('G37*'); }
  text(): string { return ['%TF.GenerationSoftware,Kerf,Circuit Build*%', `%TF.FileFunction,${this.fn}*%`, `%TF.FilePolarity,${this.negative ? 'Negative' : 'Positive'}*%`, '%FSLAX46Y46*%', '%MOMM*%', '%LPD*%', 'G01*', ...[...this.apertures].map(([s, d]) => `%ADD${d}${s}*%`), ...this.body, 'M02*', ''].join('\n'); }
}

/** The copper of one side: the fill, what is cut out of it, then the tracks and pads. */
function copper(c: Circuit, layer: CopperLayer, pads: BoardPad[]): string {
  const pcb = c.pcb!, g = new Gerber(`Copper,L${layer === 'top' ? 1 : 2},${layer === 'top' ? 'Top' : 'Bot'}`), gap = pcb.rules.clearance, tracks = pcb.tracks.filter((t) => t.layer === layer), net = pcb.pour?.layers.includes(layer) ? pcb.pour.net : null;
  if (net) {
    g.fill(boardOutline(pcb, 0.5)); g.ink(false);
    for (const t of tracks) if (t.net !== net) g.line(t.points, t.width + gap * 2);
    for (const p of pads) g.dot(p.at, p.d + (p.net === net ? 0.7 : gap * 2), p.square && p.net !== net); for (const v of pcb.vias) if (v.net !== net) g.dot(v.at, v.d + gap * 2);
    for (const h of pcb.holes) g.dot(h.at, h.d + 1); g.ink(true);
    // spokes that would reach into another net's gap are left off
    for (const p of pads) if (p.net === net) for (const [x, y] of SPOKES) { const e: Vec2 = [p.at[0] + x * (p.d / 2 + 0.6), p.at[1] + y * (p.d / 2 + 0.6)]; if (pads.some((q) => q.net !== net && Math.hypot(q.at[0] - e[0], q.at[1] - e[1]) < q.d / 2 + gap + 0.35) || tracks.some((t) => t.net !== net && t.points.some((b, i) => i && near(t.points[i - 1], b, e) < t.width / 2 + gap + 0.35))) continue; g.line([p.at, e], p.d > 2.2 ? 1.2 : 0.6); }
  }
  for (const t of tracks) g.line(t.points, t.width); for (const p of pads) g.dot(p.at, p.d, p.square); for (const v of pcb.vias) g.dot(v.at, v.d);
  return g.text();
}
const near = (a: Vec2, b: Vec2, p: Vec2) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]); };

function drill(c: Circuit, pads: BoardPad[]): string {
  const pcb = c.pcb!, tools = new Map<string, Vec2[]>(), add = (d: number, at: Vec2) => { const k = d.toFixed(2); (tools.get(k) ?? tools.set(k, []).get(k)!).push(at); };
  for (const v of pcb.vias) add(v.drill, v.at); for (const p of pads) add(p.drill, p.at); for (const h of pcb.holes) add(h.d, h.at);
  const list = [...tools].sort((a, b) => Number(a[0]) - Number(b[0]));
  return ['M48', ';Made by Kerf, millimetres', 'FMAT,2', 'METRIC,TZ', ...list.map(([d], i) => `T${i + 1}C${d}`), '%', 'G90', 'G05', ...list.flatMap(([, at], i) => [`T${i + 1}`, ...at.map((p) => `X${p[0].toFixed(3)}Y${p[1].toFixed(3)}`)]), 'T0', 'M30', ''].join('\n');
}

export interface BomLine { refs: string[]; name: string; value: string; count: number; each: number; note: string }
/** What to buy: the parts, then the connectors a board needs for the ones beside it. */
export function partsList(c: Circuit): BomLine[] {
  const out = new Map<string, BomLine>(), add = (ref: string, name: string, value: string, each: number, note = '') => { const k = `${name}|${value}|${note}`, l = out.get(k); if (l) { l.refs.push(ref); l.count++; } else out.set(k, { refs: [ref], name, value, count: 1, each, note }); };
  for (const p of c.parts) { const d = partDef(p.type); if (d.pcb === 'none' && p.type !== 'breadboard') continue; if (p.type === 'breadboard' && c.pcb) continue; add(p.ref, d.name, d.value?.(optsOf(p)) ?? '', d.price ?? 0, c.pcb && d.pcb === 'header' ? (d.runs ? 'plugs in under the board' : 'wired to the board') : ''); }
  if (c.pcb) for (const p of onPcb(c)) { const f = footprint(c, p); if (f.kind === 'terminal') add(p.ref, `Screw terminal, 5.08 mm, ${f.pads.length} way`, '', 0.4, 'on the board'); if (f.kind === 'header') add(p.ref, `Pin header, 2.54 mm, ${f.pads.length} pins`, '', 0.1, 'on the board'); if (f.kind === 'shield') add(p.ref, `Pin headers, 2.54 mm, ${f.pads.length} pins in all`, '', 0.6, 'on the board, pointing down'); }
  return [...out.values()];
}
export const partsCost = (c: Circuit) => partsList(c).reduce((s, l) => s + l.count * l.each, 0);
const cell = (v: string) => { const t = /^[=+\-@\t]/.test(v) ? `'${v}` : v; return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
export const bomCsv = (c: Circuit): string => ['Designator,Part,Value,Quantity,About each (USD),Note', ...partsList(c).map((l) => [l.refs.join(' '), l.name, l.value, String(l.count), l.each.toFixed(2), l.note].map(cell).join(','))].join('\r\n') + '\r\n';

const safe = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'board';
/** Every file for the factory, by name. */
export function boardFiles(c: Circuit): { name: string; text: string }[] {
  const pcb = c.pcb; if (!pcb) throw new Error('This circuit has no PCB yet.');
  const pads = padsOf(c), n = safe(c.name), mask = (side: string) => { const g = new Gerber(`Soldermask,${side}`, true); for (const p of pads) g.dot(p.at, p.d + 0.1, p.square); for (const h of pcb.holes) g.dot(h.at, h.d + 0.3); return g.text(); };
  const silk = new Gerber('Legend,Top'); for (const s of silkLines(c)) for (const l of s.lines) silk.line(l, s.width); const back = new Gerber('Legend,Bot'); for (const l of backLines(c)) back.line(l, 0.2);
  const edge = new Gerber('Profile,NP'), o = boardOutline(pcb); edge.line([...o, o[0]], 0.1);
  return [
    { name: `${n}-F_Cu.gtl`, text: copper(c, LAYERS[0], pads) }, { name: `${n}-B_Cu.gbl`, text: copper(c, LAYERS[1], pads) },
    { name: `${n}-F_Mask.gts`, text: mask('Top') }, { name: `${n}-B_Mask.gbs`, text: mask('Bot') }, { name: `${n}-F_Silkscreen.gto`, text: silk.text() }, { name: `${n}-B_Silkscreen.gbo`, text: back.text() },
    { name: `${n}-Edge_Cuts.gm1`, text: edge.text() }, { name: `${n}.drl`, text: drill(c, pads) },
  ];
}
/** The zip to upload to a board maker. */
export const gerberZip = (c: Circuit): Uint8Array => zipStore(boardFiles(c).map((f) => ({ name: f.name, data: new TextEncoder().encode(f.text) })));
