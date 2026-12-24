/** The screw, with its thread, and the compression spring. */
import type { Doc, Vec2 } from './types';
import type { ComponentDef } from './components';
import { body, cut, cyl, finish, hexagon, part, round } from './component-kit';
import { coilProblem, springFacts, type CoilSpec } from './helix';
import { combine } from './doc';

interface Metric {
  pitch: number;
  /** Head diameter and height (hex: across flats and height), by kind of head. */
  Pan: [number, number]; Countersunk: [number, number]; Socket: [number, number]; Hex: [number, number]; Button?: [number, number];
  /** Hex key for a socket and for a button head, and how wide the cross of a cross recess is. */
  key: number; small: number; cross: number;
}

/** ISO 7045 pan, ISO 7046 countersunk, ISO 4762 socket, ISO 4017 hex and ISO 7380 button heads on ISO coarse threads. */
const SIZES: Record<string, Metric> = {
  M2: { pitch: 0.4, Pan: [4, 1.6], Countersunk: [3.8, 1.2], Socket: [3.8, 2], Hex: [4, 1.4], key: 1.5, small: 1.3, cross: 1.9 },
  'M2.5': { pitch: 0.45, Pan: [5, 2.1], Countersunk: [4.7, 1.5], Socket: [4.5, 2.5], Hex: [5, 1.7], key: 2, small: 1.5, cross: 2.7 },
  M3: { pitch: 0.5, Pan: [5.6, 2.4], Countersunk: [5.5, 1.65], Socket: [5.5, 3], Hex: [5.5, 2], Button: [5.7, 1.65], key: 2.5, small: 2, cross: 3 },
  M4: { pitch: 0.7, Pan: [8, 3.1], Countersunk: [8.4, 2.7], Socket: [7, 4], Hex: [7, 2.8], Button: [7.6, 2.2], key: 3, small: 2.5, cross: 4.4 },
  M5: { pitch: 0.8, Pan: [9.5, 3.7], Countersunk: [9.3, 2.7], Socket: [8.5, 5], Hex: [8, 3.5], Button: [9.5, 2.75], key: 4, small: 3, cross: 4.9 },
  M6: { pitch: 1, Pan: [12, 4.6], Countersunk: [11.3, 3.3], Socket: [10, 6], Hex: [10, 4], Button: [10.5, 3.3], key: 5, small: 4, cross: 6.9 },
  M8: { pitch: 1.25, Pan: [16, 6], Countersunk: [15.8, 4.65], Socket: [13, 8], Hex: [13, 5.3], Button: [14, 4.4], key: 6, small: 5, cross: 9 },
  M10: { pitch: 1.5, Pan: [20, 7.5], Countersunk: [18.3, 5], Socket: [16, 10], Hex: [16, 6.4], Button: [17.5, 5.5], key: 8, small: 6, cross: 10.1 },
};
const LENGTHS = [4, 5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80];
const HEADS = ['Pan', 'Countersunk', 'Button', 'Socket', 'Hex'] as const;
type Head = (typeof HEADS)[number];
/** What it is asked for by at the shop, and the key or driver that turns it. */
const SAY: Record<Head, string> = { Pan: 'pan head screw', Countersunk: 'countersunk screw', Button: 'button head screw', Socket: 'socket head screw', Hex: 'hex bolt' };
const LOOK = { material: 'steel_1018', color: '#aeb4ba' };

/** A dome from the edge of its flat underside up to the middle: `lip` is the straight part, as a share of its height. */
const dome = (d: number, k: number, lip: number, squarer: number): Vec2[] => [
  [0, 0], [round(d / 2), 0],
  ...Array.from({ length: 13 }, (_, i): Vec2 => { const a = (Math.PI / 2) * (i / 12); return [round((d / 2) * Math.cos(a) ** squarer), round(k * (lip + (1 - lip) * Math.sin(a)))]; }),
];

/** A cross for a cross-head driver, or a hexagon for a hex key, sunk into the head from its top. */
function recess(doc: Doc, head: Head, m: Metric, top: number, k: number): string[] {
  if (head === 'Hex') return [];
  if (head === 'Pan' || head === 'Countersunk') {
    const deep = Math.min(0.62 * k, 0.55 * m.cross), wing = 0.23 * m.cross;
    const bar = (name: string, w: number, d: number) => part(doc, 'box', { name, params: { width: w, depth: d, height: deep + 0.5 }, at: [0, 0, top - deep / 2 + 0.25] });
    return [bar('Cross', m.cross, wing), bar('Cross', wing, m.cross),
      part(doc, 'cone', { name: 'Cross middle', params: { bottom_diameter: round(0.3 * m.cross), top_diameter: round(0.58 * m.cross), height: deep }, at: [0, 0, top - deep / 2 + 0.01] })];
  }
  const key = head === 'Button' ? m.small : m.key, deep = head === 'Button' ? 0.6 * k : 0.55 * k;
  return [part(doc, 'extrude', { name: 'Hex socket', params: { points: hexagon(key), height: deep + 0.5 }, at: [0, 0, top - deep / 2 + 0.25] })];
}

export const SCREW: ComponentDef = {
  id: 'screw',
  name: 'Screw',
  category: 'Fasteners',
  summary: 'Machine screw M2 to M10 with its real thread: pan or countersunk (cross), button or socket (hex key), or hex head.',
  origin: 'where it enters the surface, shank along -Z; a countersunk head is flush with it',
  options: [
    { key: 'head', label: 'Head', values: [...HEADS], default: 'Pan' },
    { key: 'size', label: 'Size', values: Object.keys(SIZES), default: 'M4' },
    { key: 'length', label: 'Length (mm)', values: LENGTHS.map(String), default: '20' },
    { key: 'thread', label: 'Thread', values: ['Shown', 'Plain'], default: 'Shown' },
  ],
  build(doc, o) {
    const m = SIZES[o.size], d = Number(o.size.slice(1)), L = Number(o.length), kind = o.head as Head;
    const got = m[kind];
    if (!got) throw new Error(`Button head screws start at M3: pick M3 or bigger, or another head`);
    const [w, k] = got, sunk = kind === 'Countersunk';
    if (sunk && L < k + 2 * m.pitch) throw new Error(`A countersunk ${o.size} screw is at least ${LENGTHS.find((x) => x >= k + 2 * m.pitch)} mm long, head and all`);
    const name = `${o.size} × ${L} ${SAY[kind]}`, top = sunk ? 0 : k;
    let head: string;
    if (kind === 'Hex') {
      // its corners are turned off at 30°
      const e = w / Math.sqrt(3), c = (e - 0.475 * w) * Math.tan(Math.PI / 6);
      const hex = part(doc, 'extrude', { name: 'Hexagon', params: { points: hexagon(w), height: k }, at: [0, 0, k / 2] });
      const turned = part(doc, 'revolve', { name: 'Turned top', params: { points: [[0, 0], [round(e + 0.1), 0], [round(e + 0.1), round(k - c)], [round(0.475 * w), k], [0, k]], angle: 360 } });
      head = combine(doc, 'intersect', hex, [turned], 'Head');
    } else {
      const outline: Vec2[] = kind === 'Socket' ? [[0, 0], [w / 2, 0], [w / 2, round(0.93 * k)], [round(w / 2 - 0.07 * k), k], [0, k]]
        : sunk ? [[0, round(-(w - d) / 2 - 0.1)], [round(d / 2 - 0.1), round(-(w - d) / 2 - 0.1)], [w / 2, -0.1], [w / 2, 0], [0, 0]]
        : kind === 'Pan' ? dome(w, k, 0.22, 0.62) : dome(w, k, 0.1, 1);
      const blank = part(doc, 'revolve', { name: 'Head blank', params: { points: outline, angle: 360 } });
      head = cut(doc, blank, recess(doc, kind, m, top, k), 'Head');
    }
    // the thread runs a little into the head, clear of what is sunk into it
    const into = sunk ? 0.35 * m.pitch - (w - d) / 2 : 0.3 * k, run = L + into;
    const shank = o.thread === 'Plain' ? cyl(doc, 'Shank', d, -L, run) : part(doc, 'thread', { name: 'Thread', params: { diameter: d, pitch: m.pitch, length: round(run) }, at: [0, 0, round(-L + run / 2)] });
    return body(doc, name, [head, shank], LOOK);
  },
};

export const coilOf = (o: Record<string, string>): CoilSpec => ({ outer: Number(o.diameter), wire: Number(o.wire), length: Number(o.length), turns: Number(o.coils) });
const f = (v: number) => (v >= 100 ? String(Math.round(v)) : String(Number(v.toPrecision(2))));

/** A spring's push in words. */
export function springWords(o: Record<string, string>): string {
  const s = springFacts(coilOf(o));
  return `Pushes back ${f(s.rate)} N for each mm it is squashed, up to ${f(s.full)} N (about ${f(s.full / 9.81)} kg) when its coils touch, ${f(s.travel)} mm shorter. In Simulate it squashes and springs back.`;
}

export const SPRING: ComponentDef = {
  id: 'spring',
  name: 'Compression spring',
  category: 'Fasteners',
  summary: 'Steel coil spring with closed, ground ends, any size. Works in Simulate: put it between two parts, touching both.',
  origin: 'centre, coil along Z',
  options: [
    { key: 'diameter', label: 'Outside diameter', values: ['6', '8', '10', '12', '15', '20', '25', '30', '40', '60'], default: '15', range: [2, 200] },
    { key: 'wire', label: 'Wire thickness', values: ['0.5', '0.8', '1', '1.2', '1.5', '2', '2.5', '3', '4', '5', '6', '8'], default: '1.5', range: [0.2, 20] },
    { key: 'length', label: 'Length', values: ['15', '20', '30', '40', '50', '60', '80', '100', '150', '200'], default: '40', range: [3, 600] },
    { key: 'coils', label: 'Coils', values: ['5', '6', '8', '10', '12', '15'], default: '8', range: [3, 60], unit: '' },
  ],
  build(doc, o) {
    const c = coilOf(o), wrong = coilProblem(c);
    if (wrong) throw new Error(wrong[0].toUpperCase() + wrong.slice(1));
    const id = part(doc, 'spring', { name: 'Coil', params: { outer_diameter: c.outer, wire_diameter: c.wire, length: c.length, turns: c.turns } });
    return finish(doc, id, `Spring Ø${o.diameter} × ${o.length}, ${o.wire} mm wire`, { material: 'steel_4140', color: '#8d959d' });
  },
  words: springWords,
};
