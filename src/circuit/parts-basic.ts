/** Circuit parts: resistors and the like, switches, lights, displays, chips, power and connectors. */
import { BLACK, BLUE, DARK, GOLD, GREEN, P, RED, STEEL, WHITE, across, amount, ball, board, box, choice, cyl, dip, dipSolids, headerUnder, legs, row, words } from './part-kit';
import type { PartDef, PinDef, Side, Solid } from './types';
import { parseValue, resistorBands, si } from './values';

export const LIGHT: Record<string, string> = { Red: '#ff3b30', Green: '#2ecc55', Blue: '#3478ff', Yellow: '#ffcf33', White: '#fdfdf5', Orange: '#ff8a1f' };

const two = (gap: number, a = '1', b = '2'): PinDef[] => [{ id: a, at: [-gap / 2, 0], side: 'l', type: 'passive' }, { id: b, at: [gap / 2, 0], side: 'r', type: 'passive' }];
/** An axial part: a body along x on two bent legs. */
const axial = (gap: number, len: number, d: number, c: string, rings: [number, string, number?][] = []): Solid[] => [
  ...legs(two(gap), d / 2 + 0.3), cyl(-gap / 2, 0, d / 2 + 0.3, 0.6, gap, STEEL, { ax: 'x', m: 1 }),
  cyl(-len / 2, 0, d / 2 + 0.3, d, len, c, { ax: 'x' }),
  ...rings.map(([x, col, w = 0.55]) => cyl(x - w / 2, 0, d / 2 + 0.3, d + 0.08, w, col, { ax: 'x' })),
];

const R_VALUES = ['100', '220', '330', '470', '1k', '2.2k', '4.7k', '10k', '47k', '100k', '1M'];
const C_VALUES = ['22p', '100p', '1n', '10n', '100n', '1u'];
const E_VALUES = ['1u', '10u', '47u', '100u', '220u', '470u', '1000u'];

/** TO-92 and TO-220 parts, three legs in a row. */
const to92 = (names: string[], label: string): Pick<PartDef, 'pins' | 'solids' | 'size'> => ({
  pins: row(names, -P, 0, P), size: [5.2, 4.2, 9],
  solids: () => [...legs(row(names, -P, 0, P), 3), cyl(0, 0, 3, 4.8, 4.8, BLACK), box(0, -1.9, 3, 4.6, 1, 4.8, BLACK), words(0, -2.42, 5.4, 4, 1.4, label, '#c9cdd2', { ax: 'y' })],
});
const to220 = (names: string[], label: string): Pick<PartDef, 'pins' | 'solids' | 'size'> => ({
  pins: row(names, -P, 0, P), size: [10.2, 4.6, 20],
  solids: () => [...legs(row(names, -P, 0, P), 4, 0.8), box(0, 0, 4, 10, 4.4, 9, BLACK), box(0, 1.6, 4, 10, 1.3, 15.5, STEEL, { m: 1 }), words(0, -2.22, 8.5, 8, 2, label, '#c9cdd2', { ax: 'y' })],
});

const seven = ['e', 'd', 'COM', 'c', 'DP', 'b', 'a', 'COM2', 'f', 'g'];
const chip = (id: string, name: string, names: string[], sim: string, summary: string, sides?: Record<string, Side>, words = '', price = 0.6): PartDef => {
  const pins = dip(names, sides);
  return { id, name, category: 'Chips', letter: 'U', summary, words, pins, size: [(names.length / 2) * P + 0.3, 9, 4], solids: () => dipSolids(pins, id.toUpperCase()), sim, plugs: true, pcb: 'pads', price };
};
const gate2 = ['1A', '1B', '1Y', '2A', '2B', '2Y', 'GND', '3Y', '3A', '3B', '4Y', '4A', '4B', 'VCC'];
const gateSides: Record<string, Side> = { '1Y': 'r', '2Y': 'r', '3A': 'l', '3B': 'l', '4A': 'l', '4B': 'l' };

/** Battery packs: volts when fresh, ohms inside, most amps, mAh, and what they look like. */
export const PACKS: Record<string, { v: number; r: number; a: number; mah: number; size: [number, number, number]; look: 'aa' | '9v' | 'lipo' | 'coin' | '18650'; cells: number; kg: number }> = {
  '4 × AA (6 V)': { v: 6, r: 0.6, a: 3, mah: 2500, size: [58, 63, 16], look: 'aa', cells: 4, kg: 0.105 },
  '3 × AA (4.5 V)': { v: 4.5, r: 0.45, a: 3, mah: 2500, size: [58, 48, 16], look: 'aa', cells: 3, kg: 0.08 },
  '2 × AA (3 V)': { v: 3, r: 0.3, a: 3, mah: 2500, size: [58, 33, 16], look: 'aa', cells: 2, kg: 0.053 },
  '9 V block': { v: 9, r: 1.8, a: 0.8, mah: 550, size: [48.5, 26.5, 17.5], look: '9v', cells: 1, kg: 0.046 },
  '1S LiPo (3.7 V)': { v: 3.7, r: 0.06, a: 5, mah: 1000, size: [50, 34, 6], look: 'lipo', cells: 1, kg: 0.022 },
  '2S LiPo (7.4 V)': { v: 7.4, r: 0.05, a: 25, mah: 2200, size: [86, 34, 15], look: 'lipo', cells: 2, kg: 0.12 },
  '3S LiPo (11.1 V)': { v: 11.1, r: 0.06, a: 30, mah: 2200, size: [105, 34, 24], look: 'lipo', cells: 3, kg: 0.18 },
  '2 × 18650 (7.4 V)': { v: 7.4, r: 0.12, a: 10, mah: 2600, size: [77, 41, 21], look: '18650', cells: 2, kg: 0.11 },
  'CR2032 (3 V)': { v: 3, r: 15, a: 0.03, mah: 220, size: [26, 22, 6], look: 'coin', cells: 1, kg: 0.005 },
};
function packSolids(type: string): Solid[] {
  const p = PACKS[type] ?? PACKS['9 V block'], [w, d, h] = p.size, x = w / 2;
  const leads = [cyl(x - 4, 3, h * 0.6, 1.4, 12, '#c62828', { ax: 'x' }), cyl(x - 4, -3, h * 0.6, 1.4, 12, '#1c1f24', { ax: 'x' })];
  if (p.look === 'aa' || p.look === '18650') {
    const D = p.look === 'aa' ? 14 : 18, L = p.look === 'aa' ? 49 : 65, c = p.look === 'aa' ? '#2f3b46' : '#2f7dd1', y0 = -((p.cells - 1) * (D + 1)) / 2;
    return [box(0, 0, 0, w, d, h * 0.55, BLACK), ...Array.from({ length: p.cells }, (_, i) => [
      cyl(-L / 2, y0 + i * (D + 1), 1.2 + D / 2, D, L * 0.78, c, { ax: 'x' }), cyl(-L / 2 + L * 0.78, y0 + i * (D + 1), 1.2 + D / 2, D, L * 0.22, '#d08a2e', { ax: 'x' }), cyl(L / 2, y0 + i * (D + 1), 1.2 + D / 2, 5, 1.4, STEEL, { ax: 'x', m: 1 }),
    ]).flat(), ...leads];
  }
  if (p.look === '9v') return [box(-1, 0, 0, 46, 26.5, 17.5, '#2b2d31'), box(-10, 0, 0.1, 20, 26.6, 17.5, '#c9a227'), cyl(22, 6.4, 8.7, 6, 2.4, STEEL, { ax: 'x', m: 1 }), cyl(22, -6.4, 8.7, 8, 2.4, STEEL, { ax: 'x', m: 1 }), words(-10, 0, 17.65, 14, 7, '9V', '#1c1f24')];
  if (p.look === 'coin') return [box(0, 0, 0, w, d, 3, BLACK), cyl(0, 0, 3, 20, 3, STEEL, { m: 1 }), words(0, 0, 6.05, 13, 4, 'CR2032', '#5b6168')];
  return [box(0, 0, 0, w, d, h, '#3a4452'), box(0, 0, h, w * 0.7, d * 0.7, 0.05, '#e8b32e'), words(0, 0, h + 0.1, w * 0.6, 7, type.split(' (')[0], '#1c1f24'), ...leads];
}
const packPins = (o: Record<string, string>): PinDef[] => {
  const p = PACKS[o.type] ?? PACKS['9 V block'], x = p.size[0] / 2 + (p.look === 'coin' ? 0 : 8), y = p.look === '9v' ? 6.4 : 3;
  return [{ id: '+', at: [p.look === '9v' ? 23.5 : x, y], side: 't', type: 'power', also: ['VCC', 'POS'] }, { id: '-', at: [p.look === '9v' ? 23.5 : x, -y], side: 'b', type: 'ground', also: ['GND', 'NEG'] }];
};

/** Rows of holes of each size of breadboard, and whether it has power rails. */
export const BREADBOARDS: Record<string, { rows: number; rails: boolean; size: [number, number] }> = {
  'Full (830 holes)': { rows: 63, rails: true, size: [165, 55] },
  'Half (400 holes)': { rows: 30, rails: true, size: [83, 55] },
  'Mini (170 holes)': { rows: 17, rails: false, size: [47, 35] },
};

const spin: PinDef[] = [{ id: 'A', at: [-3.81, -2.54], side: 'l', type: 'io' }, { id: 'C', at: [-3.81, 0], side: 'l', type: 'io' }, { id: 'B', at: [-3.81, 2.54], side: 'l', type: 'io' }];

export const BASIC_PARTS: PartDef[] = [
  // ------------------------------------------------------------ basic
  {
    id: 'resistor', name: 'Resistor', category: 'Basic', letter: 'R', summary: 'Limits current. Its colour bands show its value.', words: 'ohm pull-up pull-down',
    options: [amount('value', 'Resistance', '220', 'Ω', R_VALUES)], pins: two(10.16), size: [11, 2.6, 3], symbol: 'resistor', sim: 'resistor', plugs: true, pcb: 'pads', price: 0.03,
    value: (o) => si(parseValue(o.value), 'Ω'),
    solids: (o) => axial(10.16, 6.3, 2.4, '#d9c39a', resistorBands(parseValue(o.value)).map((c, i) => [i === 3 ? 2.2 : -2.1 + i * 1.15, c])),
  },
  {
    id: 'capacitor', name: 'Ceramic capacitor', category: 'Basic', letter: 'C', summary: 'Holds a little charge: smooths supplies and filters signals.', words: 'decoupling bypass',
    options: [amount('value', 'Capacitance', '100n', 'F', C_VALUES)], pins: two(5.08), size: [6, 3, 7], symbol: 'capacitor', sim: 'capacitor', plugs: true, pcb: 'pads', price: 0.05, value: (o) => si(parseValue(o.value), 'F'),
    solids: () => [...legs(two(5.08), 3), cyl(0, -1.3, 5, 5.2, 2.6, '#d88b2f', { ax: 'y' })],
  },
  {
    id: 'electrolytic', name: 'Electrolytic capacitor', category: 'Basic', letter: 'C', summary: 'Holds more charge, and must be the right way round: the stripe marks the - leg.', words: 'polarised smoothing',
    options: [amount('value', 'Capacitance', '100u', 'F', E_VALUES), choice('volts', 'Rated for (V)', ['16', '25', '50'])],
    pins: [{ id: '+', at: [-1.27, 0], side: 'l', type: 'passive' }, { id: '-', at: [1.27, 0], side: 'r', type: 'passive' }], size: [6.4, 6.4, 12], symbol: 'cap-pol', sim: 'electrolytic', plugs: true, pcb: 'pads', price: 0.1, value: (o) => si(parseValue(o.value), 'F'),
    solids: () => [...legs(row(['+', '-'], -1.27, 0, P), 1), cyl(0, 0, 0.6, 6.3, 11, '#22314f'), cyl(0, 0, 11.6, 5.2, 0.15, '#c3c9cf', { m: 1 }), box(2.75, 0, 0.7, 1, 2.6, 10.8, '#c3c9cf')],
  },
  {
    id: 'inductor', name: 'Inductor', category: 'Basic', letter: 'L', summary: 'A coil that keeps current flowing.', words: 'coil choke', options: [amount('value', 'Inductance', '100u', 'H', ['10u', '47u', '100u', '1m'])],
    pins: two(10.16), size: [11, 3.4, 4], symbol: 'inductor', sim: 'inductor', plugs: true, pcb: 'pads', price: 0.2, value: (o) => si(parseValue(o.value), 'H'),
    solids: () => axial(10.16, 7, 3.2, '#4d9a6a', [[-2.2, '#6b3d1e'], [-0.9, '#1a1a1a'], [0.4, '#6b3d1e'], [2.4, '#c9a227']]),
  },
  {
    id: 'diode', name: 'Diode', category: 'Basic', letter: 'D', summary: 'Lets current through one way. The stripe is the cathode (K).', words: '1n4007 1n5819 schottky flyback rectifier',
    options: [choice('type', 'Type', ['1N4007', '1N5819 Schottky', '1N4148'])], pins: [{ id: 'A', at: [-5.08, 0], side: 'l', type: 'passive', also: ['+'] }, { id: 'K', at: [5.08, 0], side: 'r', type: 'passive', also: ['-', 'C'] }],
    size: [11, 2.8, 3.2], symbol: 'diode', sim: 'diode', plugs: true, pcb: 'pads', price: 0.05, value: (o) => o.type.split(' ')[0],
    solids: (o) => axial(10.16, 5.2, 2.7, o.type === '1N4148' ? '#b5522b' : BLACK, [[1.8, o.type === '1N4148' ? BLACK : '#c3c9cf', 0.8]]),
  },
  {
    id: 'zener', name: 'Zener diode', category: 'Basic', letter: 'D', summary: 'Holds a set voltage when current is pushed through it backwards.', options: [choice('value', 'Voltage', ['3.3', '5.1', '6.8', '9.1', '12'], '5.1')],
    pins: [{ id: 'A', at: [-3.81, 0], side: 'l', type: 'passive' }, { id: 'K', at: [3.81, 0], side: 'r', type: 'passive' }], size: [9, 2.2, 2.6], symbol: 'zener', sim: 'zener', plugs: true, pcb: 'pads', price: 0.08, value: (o) => `${o.value} V`,
    solids: () => axial(7.62, 4, 2, '#b5522b', [[1.3, BLACK, 0.6]]),
  },
  {
    id: 'npn', name: 'NPN transistor (2N2222)', category: 'Basic', letter: 'Q', summary: 'A small current into the base switches a bigger one, up to 0.6 A.', words: 'bjt 2n2222 bc547 switch', symbol: 'npn', sim: 'npn', plugs: true, pcb: 'pads', price: 0.1, ...to92(['E', 'B', 'C'], '2N2222'),
  },
  {
    id: 'pnp', name: 'PNP transistor (2N3906)', category: 'Basic', letter: 'Q', summary: 'The other way round from an NPN: on when its base is pulled low.', words: 'bjt 2n3906', symbol: 'pnp', sim: 'pnp', plugs: true, pcb: 'pads', price: 0.1, ...to92(['E', 'B', 'C'], '2N3906'),
  },
  {
    id: 'nmos', name: 'N-channel MOSFET (IRLZ44N)', category: 'Basic', letter: 'Q', summary: 'Switches big loads (motors, LED strips) to ground from a logic pin. Up to about 10 A without a heatsink.', words: 'irlz44n irf520 transistor switch', symbol: 'nmos', sim: 'nmos', plugs: true, pcb: 'pads', price: 0.9, ...to220(['G', 'D', 'S'], 'IRLZ44N'),
  },
  {
    id: 'pmos', name: 'P-channel MOSFET (IRF9540N)', category: 'Basic', letter: 'Q', summary: 'Switches the + side of a load: on when its gate is pulled well below its source.', words: 'transistor high side', symbol: 'pmos', sim: 'pmos', plugs: true, pcb: 'pads', price: 1.1, ...to220(['G', 'D', 'S'], 'IRF9540N'),
  },
  {
    id: 'fuse', name: 'Resettable fuse', category: 'Basic', letter: 'F', summary: 'Cuts off when too much current flows.', options: [amount('value', 'Trips at', '500m', 'A', ['100m', '500m', '1', '2', '5'])], pins: two(5.08), size: [7.5, 3, 9], symbol: 'fuse', sim: 'fuse', plugs: true, pcb: 'pads', price: 0.3, value: (o) => si(parseValue(o.value), 'A'),
    solids: () => [...legs(two(5.08), 3), cyl(0, -1.4, 5.8, 7.2, 2.8, '#e0a51f', { ax: 'y' })],
  },
  // ------------------------------------------------------------ names of nets
  { id: 'gnd', name: 'Ground', category: 'Basic', letter: 'GND', summary: 'Everything joined to a ground symbol is joined together.', words: 'earth 0v', pins: [{ id: 'GND', at: [0, 0], side: 't', type: 'ground' }], size: [0, 0, 0], solids: () => [], symbol: 'ground', sim: 'label', pcb: 'none' },
  { id: 'net', name: 'Net name', category: 'Basic', letter: 'N', summary: 'Joins everything with the same name, without a wire: 5V, SDA, LEFT_PWM.', words: 'label power flag', options: [{ key: 'name', label: 'Name', default: '5V' }], pins: [{ id: 'NET', at: [0, 0], side: 'b', type: 'passive' }], size: [0, 0, 0], solids: () => [], symbol: 'label', sim: 'label', value: (o) => o.name, pcb: 'none' },
  // ------------------------------------------------------------ breadboards
  {
    id: 'breadboard', name: 'Breadboard', category: 'Breadboards', letter: 'BB', summary: 'Holes joined in rows of five, with + and - rails along both edges: build without soldering.', words: 'protoboard solderless', options: [choice('size', 'Size', Object.keys(BREADBOARDS), 'Half (400 holes)')],
    pins: [], size: (o) => { const b = BREADBOARDS[o.size] ?? BREADBOARDS['Half (400 holes)']; return [b.size[0], b.size[1], 8.5]; }, solids: () => [], sim: 'none', pcb: 'none', price: 4,
  },
  // ------------------------------------------------------------ power
  {
    id: 'battery', name: 'Battery', category: 'Power', letter: 'BT', summary: 'Packs of AA cells, a 9 V block, LiPo packs, 18650 cells and a coin cell. They sag as more current is drawn.', words: 'lipo aa 9v 18650 cr2032 cell pack',
    options: [choice('type', 'Type', Object.keys(PACKS))], pins: packPins, size: (o) => (PACKS[o.type] ?? PACKS['9 V block']).size, symbol: 'battery', sim: 'battery', pcb: 'header', price: 6, value: (o) => o.type, solids: (o) => packSolids(o.type),
  },
  {
    id: 'bench-supply', name: 'Bench supply', category: 'Power', letter: 'PS', summary: 'Any voltage, with a current limit: for trying a circuit out.', words: 'adjustable power source', options: [amount('volts', 'Voltage', '5', 'V', ['3.3', '5', '6', '9', '12', '24']), amount('amps', 'Current limit', '3', 'A', ['0.5', '1', '3', '10'])],
    pins: [{ id: '+', at: [-12, -34], side: 't', type: 'power' }, { id: '-', at: [12, -34], side: 'b', type: 'ground', also: ['GND'] }], size: [70, 60, 45], symbol: 'battery', sim: 'supply', pcb: 'header', price: 60, value: (o) => `${o.volts} V`,
    solids: (o) => [box(0, 0, 0, 70, 60, 45, '#d5d9dd'), box(0, -30, 4, 66, 1, 38, '#39424d'), box(-8, -30.6, 24, 42, 0.6, 14, '#101418'), words(-8, -31, 31, 38, 11, `${Number(parseValue(o.volts)).toFixed(1)} V`, '#5cff8a', { ax: 'y', live: 'screen' }), cyl(24, -36.5, 31, 9, 6, BLACK, { ax: 'y' }), cyl(-12, -36.5, 13, 8, 6, RED, { ax: 'y' }), cyl(12, -36.5, 13, 8, 6, BLACK, { ax: 'y' })],
  },
  {
    id: 'usb-supply', name: '5 V USB supply', category: 'Power', letter: 'PS', summary: 'A phone charger or power bank: 5 V at up to 2 A.', words: 'power bank charger', pins: [{ id: '+', at: [16, 2.54], side: 't', type: 'power', also: ['5V'] }, { id: '-', at: [16, -2.54], side: 'b', type: 'ground', also: ['GND'] }], size: [32, 22, 10], symbol: 'battery', sim: 'usb', pcb: 'header', price: 8, value: () => '5 V',
    solids: () => [box(-2, 0, 0, 28, 22, 10, WHITE), box(13, 0, 2.5, 3, 13, 5, STEEL, { m: 1 }), cyl(12, 2.54, 5, 1.4, 5, '#c62828', { ax: 'x' }), cyl(12, -2.54, 5, 1.4, 5, '#1c1f24', { ax: 'x' }), words(-3, 0, 10.05, 18, 8, '5V USB', '#5b6168')],
  },
  {
    id: 'regulator', name: 'Voltage regulator', category: 'Power', letter: 'U', summary: 'Turns a higher voltage into a steady lower one; the rest becomes heat. It needs about 2 V more in than out (the 3.3 V one, 1.1 V).', words: '7805 lm7805 ams1117 7812 linear ldo', options: [choice('type', 'Type', ['7805 (5 V)', '7809 (9 V)', '7812 (12 V)', 'LD1117 (3.3 V)'])],
    ...to220(['IN', 'GND', 'OUT'], '7805'), solids: (o) => to220(['IN', 'GND', 'OUT'], o.type.split(' ')[0]).solids(o), sim: 'regulator', plugs: true, pcb: 'pads', price: 0.6, value: (o) => o.type,
  },
  {
    id: 'buck', name: 'Buck converter (LM2596)', category: 'Power', letter: 'U', summary: 'Steps a battery down to a lower voltage without wasting much: up to 3 A.', words: 'step down dc-dc converter', options: [amount('volts', 'Output', '5', 'V', ['3.3', '5', '6', '9'])],
    pins: [{ id: 'IN+', at: [-20.32, 7.62], side: 'l', type: 'power', also: ['VIN'] }, { id: 'IN-', at: [-20.32, -7.62], side: 'l', type: 'ground', also: ['GND'] }, { id: 'OUT+', at: [20.32, 7.62], side: 'r', type: 'power', also: ['VOUT'] }, { id: 'OUT-', at: [20.32, -7.62], side: 'r', type: 'ground' }],
    size: [43, 21, 14], sim: 'buck', pcb: 'pads', price: 2, value: (o) => `${o.volts} V`,
    solids: () => [board(43, 21, 0, BLUE), box(-2, 3, 1.6, 10, 9, 4.6, BLACK), cyl(8, -1, 1.6, 12, 8, '#3c4046'), cyl(-13, 0, 1.6, 8, 11, '#c3c9cf', { m: 1 }), cyl(16.5, 0, 1.6, 8, 11, '#c3c9cf', { m: 1 }), box(-1, -7.5, 1.6, 9.5, 4.5, 10, '#2b5fa8'), cyl(2.6, -7.5, 11.6, 2.2, 1.2, GOLD, { m: 1 })],
  },
  // ------------------------------------------------------------ switches and knobs
  {
    id: 'button', name: 'Push button', category: 'Switches and knobs', letter: 'SW', summary: 'Joins 1 to 2 while it is held down. 1 and 1B are joined inside, and so are 2 and 2B.', words: 'tactile momentary', options: [choice('color', 'Cap', ['Black', 'Red', 'Green', 'Blue', 'Yellow'])],
    pins: [{ id: '1', at: [-2.54, -3.81], side: 'l', type: 'passive' }, { id: '2', at: [2.54, -3.81], side: 'r', type: 'passive' }, { id: '1B', at: [-2.54, 3.81], side: 'l', type: 'passive' }, { id: '2B', at: [2.54, 3.81], side: 'r', type: 'passive' }],
    size: [6.4, 7.8, 6], symbol: 'button', sim: 'button', plugs: true, pcb: 'pads', price: 0.1,
    solids: (o) => [box(0, 0, 0.4, 6, 6, 3.4, '#33373d'), box(0, 0, 3.8, 6, 6, 0.3, STEEL, { m: 1 }), cyl(0, 0, 4.1, 3.5, 1.7, ({ Red: '#d23b2f', Green: '#2e9b4a', Blue: '#2a63c8', Yellow: '#e8c22a' } as Record<string, string>)[o.color] ?? DARK, { live: 'cap' }), ...[[-2.54, -3.81], [2.54, -3.81], [-2.54, 3.81], [2.54, 3.81]].map(([x, y]) => box(x, y, -2.5, 0.7, 0.4, 3.4, STEEL, { m: 1 }))],
  },
  {
    id: 'slide-switch', name: 'Slide switch', category: 'Switches and knobs', letter: 'SW', summary: 'Joins C to A or to B, and stays there.', words: 'spdt on off toggle power switch', pins: row(['A', 'C', 'B'], -P, 0, P, 0, 'b'), size: [8.6, 4.4, 8], symbol: 'spdt', sim: 'spdt', plugs: true, pcb: 'pads', price: 0.2,
    solids: () => [...legs(row(['A', 'C', 'B'], -P, 0, P), 0.6), box(0, 0, 0.4, 8.6, 4.4, 4.6, STEEL, { m: 1 }), box(0, 0, 5, 4.4, 1.6, 0.1, DARK), box(-1, 0, 4.6, 1.8, 1.5, 3.4, WHITE, { live: 'slide' })],
  },
  {
    id: 'potentiometer', name: 'Potentiometer', category: 'Switches and knobs', letter: 'RV', summary: 'A knob: W gives a share of the voltage between A and B.', words: 'pot knob variable resistor trimmer', options: [amount('value', 'Resistance', '10k', 'Ω', ['1k', '10k', '50k', '100k'])], pins: row(['A=LEFT', 'W=WIPER=SIG=OUT', 'B=RIGHT'], -P, 0, P, 0, 'b'), size: [10, 10, 14], symbol: 'pot', sim: 'pot', plugs: true, pcb: 'pads', price: 0.5, value: (o) => si(parseValue(o.value), 'Ω'),
    solids: () => [...legs(row(['A', 'W', 'B'], -P, 0, P), 1), box(0, 2, 0.4, 9.8, 9.8, 5.2, '#2f69b3'), cyl(0, 2, 5.6, 6.5, 7, WHITE, { live: 'knob' }), box(0, 4.4, 12.6, 0.8, 1.8, 0.15, DARK, { live: 'knob' })],
  },
  {
    id: 'joystick', name: 'Joystick module', category: 'Switches and knobs', letter: 'JS', summary: 'Two knobs in one (VRX and VRY, half the supply in the middle) and a button (SW) under the stick.', words: 'ps2 thumb stick analog controller gamepad', pins: row(['GND', '5V=VCC=+5V', 'VRX=X', 'VRY=Y', 'SW'], -14, 5.08, 0, -P, 'l'), size: [34, 26, 32], sim: 'joystick', pcb: 'pads', price: 2,
    solids: () => [board(34, 26, 0, DARK), box(2, 0, 1.6, 18, 18, 9, BLACK), ball(2, 0, 9, 15, '#33373d'), cyl(2, 0, 12, 7, 9, '#33373d', { live: 'stick' }), cyl(2, 0, 21, 20, 4, BLACK, { live: 'stick' }), ...[0, 1, 2, 3, 4].map((i) => box(-14, 5.08 - i * P, 1.6, 0.6, 0.6, 7, GOLD, { m: 1 })), box(-14, 0, 1.6, 2.4, 12.7, 2.4, BLACK)],
  },
  { id: 'encoder', name: 'Rotary encoder', category: 'Switches and knobs', letter: 'SW', summary: 'Turns without end and clicks: A and B close to C in turn, 20 times a turn.', words: 'knob ky-040', pins: spin, size: [14, 13, 22], sim: 'encoder', pcb: 'pads', price: 1.2, solids: () => [...legs(spin, 1), box(1, 0, 0.4, 12, 12, 7, STEEL, { m: 1 }), cyl(1, 0, 7.4, 6, 14, '#c3c9cf', { live: 'knob', m: 1 })] },
  {
    id: 'keypad', name: 'Keypad, 4 × 4', category: 'Switches and knobs', letter: 'KP', summary: 'Sixteen keys: each joins one row (R1 to R4) to one column (C1 to C4).', words: 'matrix membrane', pins: row(['R1', 'R2', 'R3', 'R4', 'C1', 'C2', 'C3', 'C4'], -8.89, -46, P, 0, 'b'), size: [69, 77, 1.2], sim: 'keypad', pcb: 'header', price: 3,
    solids: () => [box(0, 0, 0, 69, 77, 0.9, '#20242a'), box(0, -42, 0, 21, 9, 0.5, '#3a3f45'), ...'123A456B789C*0#D'.split('').flatMap((k, i) => { const x = -24 + (i % 4) * 16, y = 27 - Math.floor(i / 4) * 17; return [box(x, y, 0.9, 13, 13, 0.4, i % 4 === 3 || k === '*' || k === '#' ? '#c0392b' : '#2f6fb7', { live: `key${k}` }), words(x, y, 1.35, 6, 8, k, WHITE)]; })],
  },
  // ------------------------------------------------------------ lights and sound
  {
    id: 'led', name: 'LED', category: 'Lights and sound', letter: 'D', summary: 'Lights when current flows from A (long leg) to K. It needs a resistor in series, or it burns out.', words: 'light diode', options: [choice('color', 'Colour', Object.keys(LIGHT))], pins: [{ id: 'A', at: [-1.27, 0], side: 'l', type: 'passive', also: ['+', 'anode'] }, { id: 'K', at: [1.27, 0], side: 'r', type: 'passive', also: ['-', 'C', 'cathode'] }],
    size: [5.8, 5.8, 12], symbol: 'led', sim: 'led', plugs: true, pcb: 'pads', price: 0.08, value: (o) => o.color, solids: (o) => { const c = LIGHT[o.color] ?? LIGHT.Red; return [...legs(row(['A', 'K'], -1.27, 0, P), 4, 0.5), cyl(0, 0, 3.6, 5.8, 1, c, { o: 0.85, live: 'lens' }), cyl(0, 0, 4.6, 5, 4.4, c, { o: 0.75, live: 'lens' }), ball(0, 0, 9, 5, c, { o: 0.75, live: 'lens' })]; },
  },
  {
    id: 'rgb-led', name: 'RGB LED', category: 'Lights and sound', letter: 'D', summary: 'Red, green and blue LEDs in one, with a shared cathode (K). Each colour needs its own resistor.', words: 'colour light', pins: row(['R', 'K=GND', 'G', 'B'], -3.81, 0, P, 0, 'b'), size: [5.8, 5.8, 12], sim: 'rgb', plugs: true, pcb: 'pads', price: 0.3,
    solids: () => [...legs(row(['R', 'K', 'G', 'B'], -3.81, 0, P), 4, 0.5), cyl(0, 0, 3.6, 5.8, 1, '#eef1f3', { o: 0.85, live: 'lens' }), cyl(0, 0, 4.6, 5, 4.4, '#eef1f3', { o: 0.7, live: 'lens' }), ball(0, 0, 9, 5, '#eef1f3', { o: 0.7, live: 'lens' })],
  },
  {
    id: 'neopixel', name: 'NeoPixel strip (WS2812B)', category: 'Lights and sound', letter: 'LS', summary: 'LEDs whose colours are sent one after another down one wire (DIN). Each takes up to 60 mA at full white.', words: 'ws2812 addressable rgb led ring', options: [choice('count', 'LEDs', ['1', '8', '12', '16', '24'], '8')], pins: row(['5V=VCC', 'DIN', 'GND'], 0, 2.54, 0, -P, 'l').map((p) => ({ ...p })), size: (o) => [Number(o.count) * 16.6 + 6, 10, 3], sim: 'neopixel', pcb: 'header', price: 4, value: (o) => `${o.count} LEDs`,
    solids: (o) => { const n = Number(o.count) || 8; return [box(n * 8.3, 0, 0, n * 16.6 + 6, 10, 0.4, WHITE), ...Array.from({ length: n }, (_, i) => [box(8.3 + i * 16.6, 0, 0.4, 5, 5, 1.5, '#fafafa'), cyl(8.3 + i * 16.6, 0, 1.9, 3.8, 0.1, '#dfe3e6', { live: `px${i}` })]).flat()]; },
  },
  {
    id: 'buzzer', name: 'Piezo buzzer', category: 'Lights and sound', letter: 'LS', summary: 'Plays the notes of tone(), or beeps by itself (the active kind) when it has power.', words: 'speaker sound beeper', options: [choice('type', 'Type', ['Passive', 'Active'])], pins: [{ id: '+', at: [-3.81, 0], side: 'l', type: 'passive' }, { id: '-', at: [3.81, 0], side: 'r', type: 'passive' }], size: [12, 12, 9.5], symbol: 'speaker', sim: 'buzzer', plugs: true, pcb: 'pads', price: 0.6, value: (o) => o.type,
    solids: () => [...legs(two(7.62), 0.6), cyl(0, 0, 0.4, 12, 9, DARK), cyl(0, 0, 9.4, 2.2, 0.05, '#4a4f56', { live: 'sound' })],
  },
  {
    id: 'seven-segment', name: '7-segment display', category: 'Displays', letter: 'DS', summary: 'One digit of seven LEDs (a to g) and a dot, with a shared cathode (COM). Each segment needs a resistor.', words: 'digit number', pins: [...row(seven.slice(0, 5), -5.08, -7.62, P, 0, 'l'), ...row(seven.slice(5).reverse(), -5.08, 7.62, P, 0, 'r')], size: [12.6, 19, 8], sim: 'seven', plugs: true, pcb: 'pads', price: 0.6,
    solids: () => { const on = (x: number, y: number, w: number, d: number, n: string) => box(x, y, 8, w, d, 0.05, '#5a2320', { live: `seg-${n}` }); return [box(0, 0, 0.4, 12.6, 19, 7.6, '#22262b'), on(0, 6, 5, 1.2, 'a'), on(3, 3, 1.2, 5, 'b'), on(3, -3, 1.2, 5, 'c'), on(0, -6, 5, 1.2, 'd'), on(-3, -3, 1.2, 5, 'e'), on(-3, 3, 1.2, 5, 'f'), on(0, 0, 5, 1.2, 'g'), cyl(5, -6, 8, 1.3, 0.05, '#5a2320', { live: 'seg-DP' })]; },
  },
  {
    id: 'lcd', name: 'LCD, 16 × 2', category: 'Displays', letter: 'DS', summary: 'Two lines of 16 characters, for the LiquidCrystal library (RS, E, D4 to D7). V0 sets the contrast.', words: '1602 hd44780 liquidcrystal screen', pins: row(['VSS=GND', 'VDD=5V=VCC', 'V0=VO', 'RS', 'RW', 'E=EN', 'D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'A=LED+', 'K=LED-'], -32, 15.5, P, 0, 'b'), size: [80, 36, 12], sim: 'lcd', plugs: true, pcb: 'pads', price: 4,
    solids: () => [board(80, 36, 0.6, GREEN), box(0, -1.5, 2.2, 71, 24, 7, BLACK), box(0, -1.5, 9.2, 65, 16, 0.2, '#5b8f1f', { live: 'back' }), words(0, -1.5, 9.5, 62, 13, '', '#0c1f06', { live: 'screen' }), ...legs(row(Array.from({ length: 16 }, (_, i) => String(i)), -32, 15.5, P), 1)],
  },
  {
    id: 'lcd-i2c', name: 'LCD, 16 × 2, I²C', category: 'Displays', letter: 'DS', summary: 'The same screen with only four wires, for the LiquidCrystal_I2C library. Address 0x27.', words: '1602 i2c liquidcrystal screen', pins: row(['GND', 'VCC=5V', 'SDA', 'SCL'], -44, 3.81, 0, -P, 'l'), size: [80, 36, 14], sim: 'lcd-i2c', pcb: 'header', price: 6,
    solids: () => [board(80, 36, 4, GREEN), box(0, 0, 5.6, 71, 24, 7, BLACK), box(0, 0, 12.6, 65, 16, 0.2, '#2f6fd0', { live: 'back' }), words(0, 0, 12.9, 62, 13, '', '#f4f8ff', { live: 'screen' }), box(-41.5, 0, 1.6, 6, 10.2, 2.4, BLACK), ...[0, 1, 2, 3].map((i) => box(-44, 3.81 - i * P, 2.4, 6, 0.6, 0.6, GOLD, { m: 1 }))],
  },
  {
    id: 'oled', name: 'OLED display, 128 × 64, I²C', category: 'Displays', letter: 'DS', summary: 'A sharp little screen for the Adafruit_SSD1306 library, or ssd1306 in MicroPython. Address 0x3C.', words: 'ssd1306 graphic screen', pins: across(['GND', 'VCC=5V=3V3', 'SCL', 'SDA'], 12.7, 't'), size: [27, 27.8, 5], sim: 'oled', plugs: true, pcb: 'pads', price: 5,
    solids: () => [...headerUnder(across(['GND', 'VCC', 'SCL', 'SDA'], 12.7), 2.5), board(27, 27.8, 2.5, BLUE), box(0, -1.5, 4.1, 26, 16, 1.4, '#0a0d11'), words(0, -1.5, 5.6, 24, 12, '', '#cfe9ff', { live: 'screen' })],
  },
  // ------------------------------------------------------------ chips
  chip('74HC595', '74HC595 shift register', ['QB', 'QC', 'QD', 'QE', 'QF', 'QG', 'QH', 'GND', 'QHS', 'SRCLR', 'SRCLK=CLOCK=SHCP', 'RCLK=LATCH=STCP', 'OE', 'SER=DATA=DS', 'QA', 'VCC'], 'hc595', 'Eight outputs from three pins: shiftOut() sends it a byte.', { QA: 'r', QB: 'r', QC: 'r', QD: 'r', QE: 'r', QF: 'r', QG: 'r', QH: 'r', QHS: 'r', SER: 'l', SRCLK: 'l', RCLK: 'l', SRCLR: 'l', OE: 'l', VCC: 't', GND: 'b' }, 'serial register shiftout'),
  chip('74HC00', '74HC00 NAND gates', gate2, 'gates:nand', 'Four NAND gates: Y is low only when A and B are both high.', gateSides, 'logic gate'),
  chip('74HC08', '74HC08 AND gates', gate2, 'gates:and', 'Four AND gates: Y is high when A and B are.', gateSides, 'logic gate'),
  chip('74HC32', '74HC32 OR gates', gate2, 'gates:or', 'Four OR gates: Y is high when A or B is.', gateSides, 'logic gate'),
  chip('74HC86', '74HC86 XOR gates', gate2, 'gates:xor', 'Four XOR gates: Y is high when A and B differ.', gateSides, 'logic gate'),
  chip('74HC04', '74HC04 inverters', ['1A', '1Y', '2A', '2Y', '3A', '3Y', 'GND', '4Y', '4A', '5Y', '5A', '6Y', '6A', 'VCC'], 'gates:not', 'Six inverters: Y is the opposite of A.', { '1Y': 'r', '2Y': 'r', '3Y': 'r', '4A': 'l', '5A': 'l', '6A': 'l' }, 'logic gate not'),
  chip('NE555', '555 timer', ['GND', 'TRIG=TRIGGER', 'OUT=OUTPUT', 'RESET=RST', 'CTRL=CV=CONT', 'THR=THRES=THRESHOLD', 'DIS=DISCH=DISCHARGE', 'VCC'], 'timer555', 'Blinks and times with a capacitor and two resistors.', { OUT: 'r', TRIG: 'l', THR: 'l', DIS: 'l', RESET: 'l', CTRL: 'r', VCC: 't', GND: 'b' }, 'oscillator astable monostable', 0.4),
  chip('LM358', 'LM358 op-amps', ['1OUT', '1IN-', '1IN+', 'GND', '2IN+', '2IN-', '2OUT', 'VCC'], 'opamp', 'Two amplifiers: the output goes as far as it can to make its two inputs equal.', { '1OUT': 'r', '2OUT': 'r', '1IN-': 'l', '1IN+': 'l', '2IN+': 'l', '2IN-': 'l', VCC: 't', GND: 'b' }, 'amplifier comparator operational', 0.4),
  // ------------------------------------------------------------ connectors
  {
    id: 'pin-header', name: 'Pin header', category: 'Connectors', letter: 'J', summary: 'A row of pins for plug-in wires.', words: 'dupont jumper connector', options: [choice('pins', 'Pins', ['2', '3', '4', '5', '6', '8', '10'], '4')], pins: (o) => across(Array.from({ length: Number(o.pins) || 4 }, (_, i) => String(i + 1))).map((p) => ({ ...p, type: 'passive' as const })), size: (o) => [Number(o.pins) * P, 2.5, 8.5], sim: 'none', plugs: true, pcb: 'pads', price: 0.1,
    solids: (o) => { const pins = across(Array.from({ length: Number(o.pins) || 4 }, (_, i) => String(i + 1))); return [box(0, 0, 0, pins.length * P, 2.5, 2.5, BLACK), ...pins.map((p) => box(p.at[0], p.at[1], -2.5, 0.64, 0.64, 11, GOLD, { m: 1 }))]; },
  },
  {
    id: 'screw-terminal', name: 'Screw terminal', category: 'Connectors', letter: 'J', summary: 'Holds bare wires: for batteries and motors.', words: 'terminal block', options: [choice('pins', 'Ways', ['2', '3', '4'])], pins: (o) => row(Array.from({ length: Number(o.pins) || 2 }, (_, i) => String(i + 1)), (-(Number(o.pins) - 1) * 5.08) / 2, 0, 5.08, 0, 'b').map((p) => ({ ...p, type: 'passive' as const })), size: (o) => [Number(o.pins) * 5.08, 8, 10], sim: 'none', plugs: true, pcb: 'pads', price: 0.4,
    solids: (o) => { const n = Number(o.pins) || 2; return [box(0, 0, 0, n * 5.08, 8, 10, '#2f7dc4'), ...Array.from({ length: n }, (_, i) => { const x = (i - (n - 1) / 2) * 5.08; return [cyl(x, 0, 10, 3.4, 0.2, STEEL, { m: 1 }), box(x, -4.05, 2, 3, 0.2, 4, DARK), cyl(x, 0, -3, 1, 3, STEEL, { m: 1 })]; }).flat()]; },
  },
];
