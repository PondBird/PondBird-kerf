/**
 * Circuit parts as a body of a design: a circuit board with what is soldered on it, a breadboard
 * with what is plugged into it, or a part on its own. The body's shape holds only what is there
 * and where; its solid, its colours, its weight and its price all follow from the catalogue.
 *
 * The body stands on its own z 0: the board's underside, or what the part would stand on.
 */
import { Matrix4, Vector3 } from 'three';
import type { Manifold, ManifoldToplevel, Vec2 as MVec2 } from 'manifold-3d';
import type { ElecBoard, ElecPart, ShapeParams, Vec3 } from '../core/types';
import { BB_TOP } from './breadboard';
import { boardOutline } from './outline';
import { r2 } from './part-kit';
import { optsOf, partDef, sizeOf, turned } from './parts';
import type { Solid, Turn } from './types';

export const BOARD_THICK = 1.6;

export interface ElecPiece { part: ElecPart; at: Vec3; turn: Turn; solids: Solid[] }

const asPart = (p: ElecPart) => ({ type: p.type, opts: p.opts ?? {} });
/** The parts of a body with their coloured pieces. A part this version does not know is left out. */
export function elecPieces(p: ShapeParams): ElecPiece[] {
  return (p.parts ?? []).flatMap((q) => {
    try {
      const def = partDef(q.type), o = optsOf(asPart(q));
      const solids: Solid[] = def.id === 'breadboard' ? [{ k: 'b', at: [0, 0, 0], s: [sizeOf(asPart(q))[0], sizeOf(asPart(q))[1], BB_TOP], c: '#f1f2f0' }] : def.solids(o);
      return [{ part: q, at: q.at, turn: (q.turn ?? 0) as Turn, solids }];
    } catch { return []; }
  });
}

/** The box round one coloured piece, in its part's frame. */
function boxOf(s: Solid): [Vec3, Vec3] {
  const [x, y, z] = s.at;
  if (s.k === 'b') return [[x - s.s![0] / 2, y - s.s![1] / 2, z], [x + s.s![0] / 2, y + s.s![1] / 2, z + s.s![2]]];
  if (s.k === 's') { const r = s.d! / 2; return [[x - r, y - r, z - r], [x + r, y + r, z + r]]; }
  const r = Math.max(s.d!, s.d2 ?? 0) / 2, h = s.h!;
  if (s.ax === 'x') return [[Math.min(x, x + h), y - r, z - r], [Math.max(x, x + h), y + r, z + r]];
  if (s.ax === 'y') return [[x - r, Math.min(y, y + h), z - r], [x + r, Math.max(y, y + h), z + r]];
  return [[x - r, y - r, Math.min(z, z + h)], [x + r, y + r, Math.max(z, z + h)]];
}
/** The box round a part, in the body's frame. */
export function pieceBox(q: ElecPiece): [Vec3, Vec3] {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const s of q.solids) {
    if (s.k === 't') continue;
    const [a, b] = boxOf(s);
    for (const x of [a[0], b[0]]) for (const y of [a[1], b[1]]) {
      const [u, v] = turned([x, y], q.turn);
      lo[0] = Math.min(lo[0], u); hi[0] = Math.max(hi[0], u); lo[1] = Math.min(lo[1], v); hi[1] = Math.max(hi[1], v);
    }
    lo[2] = Math.min(lo[2], a[2]); hi[2] = Math.max(hi[2], b[2]);
  }
  return [[lo[0] + q.at[0], lo[1] + q.at[1], lo[2] + q.at[2]], [hi[0] + q.at[0], hi[1] + q.at[1], hi[2] + q.at[2]]];
}
/** Plain boxes round the board and each part of a body: what it knocks into things with. */
export function elecBoxes(p: ShapeParams): [Vec3, Vec3][] {
  const b = p.board, out = elecPieces(p).map(pieceBox).filter(([a, c]) => a.every(Number.isFinite) && c.every((v, i) => v - a[i] > 0.05));
  if (b) out.unshift([[-b.width / 2, -b.height / 2, 0], [b.width / 2, b.height / 2, BOARD_THICK]]);
  return out;
}

/** The body as plain boxes at a place in the world, by their corners: what the physics knocks against. */
export function elecHulls(p: ShapeParams, frame: Matrix4): Float32Array[] {
  const v = new Vector3();
  return elecBoxes(p).filter(([a, b]) => (b[0] - a[0]) * (b[1] - a[1]) * (b[2] - a[2]) > 40).map(([a, b]) => {
    const out = new Float32Array(24);
    for (let i = 0; i < 8; i++) v.set(i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]).applyMatrix4(frame).toArray(out, 3 * i);
    return out;
  });
}

/** The body as one solid. */
export function elecSolid(K: ManifoldToplevel, p: ShapeParams): Manifold {
  const M = K.Manifold, all: Manifold[] = [], temp: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(o: T): T => { temp.push(o); return o; };
  try {
    if (p.board) {
      const cs = keep(new K.CrossSection([boardOutline(p.board, 0, 8) as MVec2[]], 'NonZero')), slab = cs.extrude(BOARD_THICK);
      if (p.board.holes.length) {
        const holes = p.board.holes.map(([x, y, d]) => keep(keep(M.cylinder(BOARD_THICK + 2, d / 2, d / 2, 24)).translate(x, y, -1)));
        all.push(slab.subtract(keep(M.union(holes)))); slab.delete();
      } else all.push(slab);
    }
    for (const q of elecPieces(p)) {
      const bits: Manifold[] = [];
      for (const s of q.solids) {
        if (s.k === 't') continue;
        let m: Manifold;
        if (s.k === 'b') { if (s.s!.some((v) => v <= 0)) continue; m = keep(M.cube(s.s as [number, number, number], true)).translate(s.at[0], s.at[1], s.at[2] + s.s![2] / 2); }
        else if (s.k === 's') m = keep(M.sphere(s.d! / 2, 20)).translate(...s.at);
        else {
          const h = Math.abs(s.h!), a = s.d! / 2, b = (s.d2 ?? s.d!) / 2;
          if (h < 1e-3 || Math.max(a, b) < 1e-3) continue;
          const c = keep(M.cylinder(h, Math.max(a, 1e-3), Math.max(b, 1e-3), s.d! > 12 ? 40 : s.d! > 2 ? 20 : 8)), back = s.h! < 0;
          m = (s.ax === 'x' ? keep(c.rotate(0, back ? -90 : 90, 0)) : s.ax === 'y' ? keep(c.rotate(back ? 90 : -90, 0, 0)) : back ? keep(c.rotate(180, 0, 0)) : c).translate(...s.at);
        }
        bits.push(keep(m));
      }
      if (!bits.length) continue;
      const one = keep(M.union(bits));
      all.push((q.turn ? keep(one.rotate(0, 0, q.turn)) : one).translate(...q.at));
    }
    if (!all.length) throw new Error('There is nothing in this electronics body');
    const out = all.length > 1 ? M.union(all) : all[0].translate(0, 0, 0);
    return out;
  } finally { for (const m of [...temp, ...all]) m.delete(); }
}

/** What parts really weigh, g, where their size would not say. */
const GRAMS: Record<string, number> = {
  'arduino-uno': 25, 'arduino-nano': 7, esp32: 10, 'pi-pico': 3, 'raspberry-pi': 46, fpga: 8, resistor: 0.25, capacitor: 0.2, electrolytic: 0.8, inductor: 0.4, diode: 0.3, zener: 0.2, npn: 0.2, pnp: 0.2, nmos: 2, pmos: 2, fuse: 0.5,
  'bench-supply': 1100, 'usb-supply': 45, regulator: 2, buck: 11, button: 0.4, 'slide-switch': 0.7, potentiometer: 2.6, joystick: 11, encoder: 9, keypad: 7, led: 0.3, 'rgb-led': 0.4, buzzer: 1.8, 'seven-segment': 2.5, lcd: 32, 'lcd-i2c': 38, oled: 5,
  NE555: 0.5, LM358: 0.5, 'stepper-28byj': 34, fan: 8, solenoid: 40, servo: 9, stepper: 280, 'dc-motor': 30, l298n: 26, tb6612: 3, a4988: 3.5, uln2003: 9, relay: 14, ultrasonic: 9, 'line-sensor': 3, 'ir-obstacle': 3.5, tof: 1.5, mpu6050: 2, dht22: 2.4, tmp36: 0.2, ldr: 0.2, thermistor: 0.2, pir: 6, soil: 4, sound: 3.5, hall: 0.2, 'limit-switch': 2, 'ir-receiver': 0.4, nrf24: 3, hc05: 4, hc12: 3,
};
const BATTERIES: [RegExp, number][] = [[/4 × AA/, 106], [/3 × AA/, 80], [/2 × AA/, 54], [/9 V/, 46], [/1S/, 20], [/2S/, 95], [/3S/, 190], [/18650/, 106]];
export function partGrams(q: Pick<ElecPart, 'type' | 'opts'>): number {
  const o = optsOf({ type: q.type, opts: q.opts ?? {} }), id = partDef(q.type).id;
  if (id === 'battery') return BATTERIES.find(([r]) => r.test(o.type))?.[1] ?? 60;
  if (id === 'breadboard') return /830/.test(o.size) ? 80 : /400/.test(o.size) ? 38 : 14;
  if (id === 'servo') return /MG996/.test(o.type) ? 55 : 9;
  if (id === 'neopixel') return 1 + 0.35 * Number(o.count);
  if (id === 'pin-header') return 0.12 * Number(o.pins);
  if (id === 'screw-terminal') return 0.9 * Number(o.pins);
  return GRAMS[id] ?? (/^74HC/.test(id) ? 1 : 3);
}
/** What the body weighs, kg: its parts, and the glass fibre board at 1.85 g/cm³ with a little for copper and solder. */
export function elecKg(p: ShapeParams): number {
  const b = p.board, g = elecPieces(p).reduce((s, q) => s + partGrams(q.part), 0);
  return Math.max(1e-5, Math.round((g + (b ? ((b.width * b.height * BOARD_THICK) / 1000) * 2.1 : 0)) * 1e3) / 1e6);
}
/** About what it costs to buy, in US dollars: five boards are the fewest a factory makes, so one is a fifth of that. */
export function elecPrice(p: ShapeParams): number {
  const b = p.board;
  return r2(elecPieces(p).reduce((s, q) => s + (partDef(q.part.type).price ?? 0), 0) + (b ? 1 + (b.width * b.height) / 10_000 * 0.6 : 0));
}

const num = (v: unknown, name: string, lo = -1e4, hi = 1e4): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`${name} must be a number from ${lo} to ${hi}`);
  return v;
};
/** Checked, as a design or a file holds it. */
export function cleanElec(p: ShapeParams): ShapeParams {
  const parts = (Array.isArray(p.parts) ? p.parts : []).slice(0, 400).map((q, i): ElecPart => {
    if (!q || typeof q.ref !== 'string' || typeof q.type !== 'string' || !Array.isArray(q.at)) throw new Error(`parts[${i}] must be { ref, type, at: [x, y, z] }`);
    const opts = Object.fromEntries(Object.entries(q.opts ?? {}).filter(([, v]) => typeof v === 'string'));
    return { ref: q.ref.slice(0, 24), type: q.type.slice(0, 40), ...(Object.keys(opts).length ? { opts } : {}), at: [0, 1, 2].map((k) => r2(num(q.at[k], `parts[${i}].at`))) as Vec3, ...([90, 180, 270].includes(q.turn ?? 0) ? { turn: q.turn } : {}) };
  });
  const b = p.board, board: ElecBoard | undefined = b ? {
    width: num(b.width, 'board.width', 2, 1000), height: num(b.height, 'board.height', 2, 1000), corner: Math.min(num(b.corner ?? 0, 'board.corner', 0, 500), Math.min(b.width, b.height) / 2), color: String(b.color ?? 'green').slice(0, 20),
    holes: (Array.isArray(b.holes) ? b.holes : []).slice(0, 200).map((q, i) => [num(q[0], `board.holes[${i}]`), num(q[1], `board.holes[${i}]`), num(q[2], `board.holes[${i}]`, 0.1, 100)] as Vec3),
  } : undefined;
  if (!parts.length && !board) throw new Error('an electronics body needs a board or parts');
  return { ...(typeof p.circuit === 'string' ? { circuit: p.circuit.slice(0, 60) } : {}), parts, ...(board ? { board } : {}) };
}
/** Its name in lists: "Circuit board, 60 × 40 mm". */
export function elecName(p: ShapeParams): string {
  if (p.board) return `Circuit board, ${Math.round(p.board.width)} × ${Math.round(p.board.height)} mm`;
  const first = p.parts?.[0];
  try { return first ? partDef(first.type).name : 'Electronics'; } catch { return 'Electronics'; }
}
