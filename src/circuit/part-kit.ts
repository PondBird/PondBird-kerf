/** Building blocks of the circuit parts: rows of pins, and their coloured shapes. */
import type { Vec2 } from '../core/types';
import type { OptionDef, PinDef, PinType, Side, Solid } from './types';

/** Pin pitch of breadboards and headers. */
export const P = 2.54;
export const GOLD = '#d9b24a', STEEL = '#b9c0c7', BLACK = '#23262b', WHITE = '#f1f2f0', GREEN = '#1f7a4a', BLUE = '#1d4f91', RED = '#b3261e', PURPLE = '#5b2a86', DARK = '#15181c';
export const r2 = (v: number) => Math.round(v * 1000) / 1000 || 0;

export function pinType(id: string): PinType {
  const n = id.replace(/[._]?\d+$/, '').toUpperCase();
  if (/^(GND|VSS|AGND|0V|VEE)$/.test(n) || /^GND/.test(id.toUpperCase())) return 'ground';
  if (/^(VCC|VDD|VIN|V|5V|3V3|3V|VBUS|VSYS|VM|VMOT|VS|AVCC|VBAT)$/.test(n) || /^(5V|3V3|VCC|VIN)/.test(id.toUpperCase())) return 'power';
  if (/^NC$/.test(n)) return 'nc';
  return 'io';
}

/** A straight row of pins. A name may list others it goes by: 'D2=GPIO2'. */
export function row(names: string[], x0: number, y0: number, dx: number, dy = 0, side?: Side): PinDef[] {
  return names.flatMap((n, i) => {
    if (!n) return [];
    const [id, ...also] = n.split('=');
    return [{ id, at: [r2(x0 + i * dx), r2(y0 + i * dy)] as Vec2, side, type: pinType(id), ...(also.length ? { also } : {}) }];
  });
}

/** A row along x, centred. */
export const across = (names: string[], y = 0, side: Side = 'b') => row(names, (-(names.length - 1) * P) / 2, y, P, 0, side);

/** A chip in a dual in-line package: pin 1 at the lower left, numbered anticlockwise. `sides` puts pins on the schematic where they read best. */
export function dip(names: string[], sides?: Partial<Record<string, Side>>, width = 7.62): PinDef[] {
  const n = names.length / 2, x0 = (-(n - 1) * P) / 2;
  const pins = [...row(names.slice(0, n), x0, -width / 2, P, 0, 'l'), ...row(names.slice(n), -x0, width / 2, -P, 0, 'r')];
  if (sides) for (const p of pins) p.side = sides[p.id] ?? p.side;
  return pins;
}

type More = Partial<Solid>;
export const box = (x: number, y: number, z: number, w: number, d: number, h: number, c: string, more: More = {}): Solid => ({ k: 'b', at: [r2(x), r2(y), r2(z)], s: [r2(w), r2(d), r2(h)], c, ...more });
export const cyl = (x: number, y: number, z: number, d: number, h: number, c: string, more: More = {}): Solid => ({ k: 'c', at: [r2(x), r2(y), r2(z)], d: r2(d), h: r2(h), c, ...more });
export const ball = (x: number, y: number, z: number, d: number, c: string, more: More = {}): Solid => ({ k: 's', at: [r2(x), r2(y), r2(z)], d: r2(d), c, ...more });
export const words = (x: number, y: number, z: number, w: number, d: number, text: string, c = '#e8eaec', more: More = {}): Solid => ({ k: 't', at: [x, y, z], s: [w, d], c, text, ...more });

/** Legs going down from z into the board at each pin. */
export const legs = (pins: PinDef[], z = 1, d = 0.6, c = STEEL): Solid[] => pins.map((p) => cyl(p.at[0], p.at[1], -2.5, d, z + 2.5, c, { m: 1 }));
/** A row of header pins under a module, with its black strip. */
export function headerUnder(pins: PinDef[], z: number): Solid[] {
  const xs = pins.map((p) => p.at[0]), ys = pins.map((p) => p.at[1]), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const rows = [...new Set(ys)];
  return [
    ...rows.map((y) => { const on = pins.filter((p) => p.at[1] === y).map((p) => p.at[0]), a = Math.min(...on), b = Math.max(...on); return box((a + b) / 2, y, 0, b - a + 2.4, 2.4, z, BLACK); }),
    ...(x1 >= x0 ? pins.map((p) => box(p.at[0], p.at[1], -2.5, 0.6, 0.6, z + 4.2, GOLD, { m: 1 })) : []),
  ];
}

/** The body and legs of a dual in-line chip. */
export function dipSolids(pins: PinDef[], label: string, width = 7.62): Solid[] {
  const xs = pins.map((p) => p.at[0]), L = Math.max(...xs) - Math.min(...xs) + 2.6, w = width - 1.3;
  return [
    box(0, 0, 0.6, L, w, 3.4, BLACK),
    cyl(-L / 2 + 1.1, 0, 4, 1.2, 0.05, '#3c4046'),
    ...pins.flatMap((p) => [box(p.at[0], p.at[1], -2.6, 0.5, 0.3, 4.4, STEEL, { m: 1 }), box(p.at[0], p.at[1] * (1 - 0.7 / (width / 2)), 1.6, 1.2, 1.4, 0.25, STEEL, { m: 1 })]),
    words(0.6, 0, 4.03, Math.min(L - 3, label.length * 1.5), 1.9, label, '#c9cdd2'),
  ];
}

/** A small circuit board of a module on its header. */
export const board = (w: number, d: number, z: number, c: string, x = 0, y = 0): Solid => box(x, y, z, w, d, 1.6, c);

export const choice = (key: string, label: string, values: string[], def = values[0]): OptionDef => ({ key, label, values, default: def });
export const amount = (key: string, label: string, def: string, unit: string, values?: string[]): OptionDef => ({ key, label, default: def, unit, free: true, ...(values ? { values } : {}) });
