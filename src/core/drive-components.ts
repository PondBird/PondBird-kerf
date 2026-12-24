/**
 * What makes a real machine go, at the sizes it is sold in: engines, a clutch,
 * roller-chain sprockets, keyed shafts, bearings, kart wheels and tyres.
 *
 * Chain and sprocket sizes are those of ASME B29.1, keyways of ANSI B17.1 and
 * DIN 6885, bearings of the usual UCP table, tyres of a maker's data sheet. An
 * engine's overall size, weight, power, shaft and bolt pattern are its data
 * sheet's; the shape of its casing is drawn to fill that size.
 */
import { CHAINS, CHAIN_SIZES, hubRoom, pitchRadius, sprocketOutline, tipRadius } from './chain';
import { STEEL, block, body, cut, cyl, finish, join, part, rotor, round, type Look } from './component-kit';
import type { ComponentDef } from './components';
import type { Doc, Vec2 } from './types';

/** Bores and shafts: diameter, the key's width, and how deep its slot goes into the hub and into the shaft. */
const SHAFTS: Record<string, [d: number, key: number, hub: number, shaft: number]> = {
  '8 mm': [8, 3, 1.4, 1.8], '10 mm': [10, 3, 1.4, 1.8], '12 mm': [12, 4, 1.8, 2.5], '15 mm': [15, 5, 2.3, 3], '20 mm': [20, 6, 2.8, 3.5],
  '25 mm': [25, 8, 3.3, 4], '30 mm': [30, 8, 3.3, 4], '40 mm': [40, 12, 3.3, 5], '50 mm': [50, 14, 3.8, 5.5],
  '1/2 in': [12.7, 3.18, 1.6, 1.6], '5/8 in': [15.875, 4.76, 2.4, 2.4], '3/4 in': [19.05, 4.76, 2.4, 2.4], '1 in': [25.4, 6.35, 3.2, 3.2], '1-1/4 in': [31.75, 6.35, 3.2, 3.2],
};
/** Room between a bore and its shaft, on the diameter. */
const SLIP = 0.1;

/** A bore with a keyway toward +X, clockwise or not: the hole of an extrude. */
function keyedBore(d: number, key: number, deep: number): Vec2[] {
  const r = (d + SLIP) / 2, a = Math.asin(key / 2 / r), n = 48;
  const out: Vec2[] = Array.from({ length: n + 1 }, (_, i) => { const t = a + ((2 * Math.PI - 2 * a) * i) / n; return [round(r * Math.cos(t)), round(r * Math.sin(t))] as Vec2; });
  return [...out, [round(r + deep), -key / 2], [round(r + deep), key / 2]];
}
const ring = (d: number, x = 0, y = 0, n = 32): Vec2[] => Array.from({ length: n }, (_, i) => [round(x + (d / 2) * Math.cos((2 * Math.PI * i) / n)), round(y + (d / 2) * Math.sin((2 * Math.PI * i) / n))] as Vec2);

/** A round bar along X. */
const bar = (doc: Doc, name: string, d: number, x0: number, x1: number, y = 0, z = 0) =>
  part(doc, 'cylinder', { name, params: { diameter: d, height: x1 - x0 }, at: [(x0 + x1) / 2, y, z], rot: [0, 90, 0] });
const flat = (doc: Doc, name: string, points: Vec2[], holes: Vec2[][], z0: number, z1: number) =>
  part(doc, 'extrude', { name, params: { points, holes, height: round(z1 - z0) }, at: [0, 0, (z0 + z1) / 2] });

interface EngineSize {
  /** Along the shaft, across it, and up; and how high the shaft is over the base. */
  long: number; wide: number; high: number; shaftUp: number;
  shaft: keyof typeof SHAFTS; shaftLong: number;
  /** Bolt spacing across the shaft and along it. */
  bolts: [number, number]; bolt: string;
  kg: number; torque: number; watts: number;
  /** How much bigger than the 212 its casing is drawn. */
  k: number;
}
const ENGINES: Record<string, EngineSize> = {
  '212 cc': { long: 321, wide: 376, high: 346, shaftUp: 106, shaft: '3/4 in', shaftLong: 61.9, bolts: [162, 78], bolt: 'M8', kg: 16, torque: 12.4, watts: 4300, k: 1 },
  '390 cc': { long: 407, wide: 485, high: 449, shaftUp: 132, shaft: '1 in', shaftLong: 88.5, bolts: [195.5, 103], bolt: 'M10', kg: 31.5, torque: 26.5, watts: 8700, k: 1.27 },
};
/** Where an engine's shaft comes out of its casing, from the middle of its bolts. */
const engineFace = (e: EngineSize) => round(62 * e.k);

function engine(doc: Doc, o: Record<string, string>): string[] {
  const e = ENGINES[o.size], k = e.k, [d, key, , deep] = SHAFTS[e.shaft];
  const s = (v: number) => round(v * k), box = (n: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => block(doc, n, s(x0), s(x1), s(y0), s(y1), z0, z1);
  const face = engineFace(e), base = -e.shaftUp, top = e.high - e.shaftUp;
  const alu: Look = { material: 'aluminum_6061', color: '#a9aeb3' };
  // the cylinder leans 25 degrees up from level, as on these engines
  const lean = (n: string, from: number, to: number, w: number, t: number) => {
    const m = ((from + to) / 2) * k, a = (25 * Math.PI) / 180;
    return part(doc, 'box', { name: n, params: { width: s(w), depth: s(to - from), height: s(t) }, at: [s(-8), round(m * Math.cos(a)), round(m * Math.sin(a))], rot: [25, 0, 0] });
  };
  const shaft = rotor(doc, cut(doc, bar(doc, 'Shaft', d, face - 12, face + e.shaftLong), [block(doc, 'Keyway', face + 6, face + e.shaftLong + 1, -key / 2, key / 2, d / 2 - deep, d)], 'Keyed shaft'));
  const foot = block(doc, 'Base', s(-72), face, -(e.bolts[0] / 2 + 17), e.bolts[0] / 2 + 17, base, base + s(14));
  const main = join(doc, 'Engine', [
    foot, block(doc, 'Crankcase', s(-72), s(50), s(-72), s(72), base + s(14), s(58)), bar(doc, 'Side cover', s(128), s(48), face), shaft,
    lean('Cylinder', 55, 168, 88, 88), ...[0, 1, 2, 3, 4].map((i) => lean(`Cooling fin ${i + 1}`, 78 + i * 18, 82 + i * 18, 116, 112)), lean('Cylinder head', 168, 204, 108, 100),
    box('Tank bracket', -50, 36, -58, 10, s(50), top - s(100)), cyl(doc, 'Exhaust port', s(28), s(60), top - s(100) - s(60), s(24), s(150)),
  ]);
  const bolts = engineBolts(e).map(([x, y], i) => cyl(doc, `${e.bolt} bolt hole ${i + 1}`, e.bolt === 'M8' ? 9 : 11, base - 1, s(14) + 2, x, y));
  const casing = finish(doc, cut(doc, main, [bolts.length > 1 ? join(doc, 'Bolt holes', bolts) : bolts[0]], `${o.size} petrol engine`), `${o.size} petrol engine`, alu);
  const rear = face + e.shaftLong - e.long;
  const shroud = body(doc, 'Starter housing', [
    bar(doc, 'Fan housing', 2 * (e.shaftUp - 4), s(-148), s(-72)),
    part(doc, 'cone', { name: 'Pull starter', params: { bottom_diameter: s(110), top_diameter: s(184), height: round(s(-148) - rear) }, at: [round((s(-148) + rear) / 2), 0, 0], rot: [0, 90, 0] }),
  ], { material: 'steel_1018', color: '#b3261e' });
  const tank = body(doc, 'Fuel tank', [
    part(doc, 'box', { name: 'Tank', params: { width: s(186), depth: s(206), height: round(s(82)), edge_radius: s(16) }, at: [s(-26), s(-48), round(top - s(59))] }),
    cyl(doc, 'Filler cap', s(46), top - s(18), s(18), s(-60), s(-90)),
  ], { material: 'steel_1018', color: '#23262a' });
  const muffler = body(doc, 'Exhaust silencer', [part(doc, 'box', { name: 'Silencer', params: { width: s(120), depth: s(124), height: s(64) + 1, edge_radius: s(12) }, at: [0, s(136), round(top - s(100) + s(32) - 0.5)] })], { material: 'steel_1018', color: '#4a4e52' });
  const cleaner = body(doc, 'Air cleaner', [block(doc, 'Air cleaner', s(-46), s(46), round(s(204) - e.wide + 8), s(-72) + 0.5, s(4), s(94))], { material: 'abs', color: '#1f2124' });
  return [casing, shroud, tank, muffler, cleaner];
}
const engineBolts = (e: EngineSize): Vec2[] => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [(a * e.bolts[1]) / 2, (b * e.bolts[0]) / 2] as Vec2);

/** Tooth counts sold off the shelf for plain-bore and hubbed sprockets. */
const TEETH = ['9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '28', '30', '32', '35', '36', '40', '42', '45', '48', '54', '60', '70', '72', '80'];
/** The hub a sprocket has round a bore: its diameter and how far it reaches. */
function hubFor(chain: string, teeth: number, bore: string): { d: number; long: number } {
  const [d, , deep] = SHAFTS[bore], room = hubRoom(chain, teeth) - 0.6;
  const want = Math.max(1.5 * d + 8, d + 2 * (deep + 6)), hub = Math.min(want, room);
  if ((hub - d) / 2 - deep < 2.5) {
    const fits = Object.entries(SHAFTS).filter(([, [q, , u]]) => (Math.min(Math.max(1.5 * q + 8, q + 2 * (u + 6)), room) - q) / 2 - u >= 2.5).map(([n]) => n);
    throw new Error(`a ${teeth}-tooth ${chain} sprocket is too small for a ${bore} bore${fits.length ? `: it takes up to ${fits.sort((a, b) => SHAFTS[a][0] - SHAFTS[b][0]).pop()}, so use more teeth or a thinner shaft` : ''}`);
  }
  return { d: round(hub), long: round(Math.max(12, 0.75 * d + 8)) };
}

const TYRES: Record<string, { d: number; wide: number; rim: number; kg: number }> = {
  '10x4.50-5': { d: 260, wide: 130, rim: 114.3, kg: 1.4 }, '11x7.10-5': { d: 295, wide: 190, rim: 171.5, kg: 2.2 },
};
/** Radius the tyre's bead sits at on a 5 inch rim. */
const BEAD = 63.5;

const UCP: Record<string, { up: number; long: number; bolts: number; wide: number; hole: number; foot: number; high: number; insert: number; bolt: string; kg: number }> = {
  '3/4 in': { up: 33.3, long: 127, bolts: 95, wide: 38, hole: 13, foot: 14, high: 65, insert: 31, bolt: 'M10', kg: 0.66 },
  '20 mm': { up: 33.3, long: 127, bolts: 95, wide: 38, hole: 13, foot: 14, high: 65, insert: 31, bolt: 'M10', kg: 0.66 },
  '25 mm': { up: 36.5, long: 140, bolts: 105, wide: 38, hole: 13, foot: 15, high: 71, insert: 34.1, bolt: 'M10', kg: 0.8 },
  '1 in': { up: 36.5, long: 140, bolts: 105, wide: 38, hole: 13, foot: 15, high: 71, insert: 34.1, bolt: 'M10', kg: 0.8 },
  '30 mm': { up: 42.9, long: 165, bolts: 121, wide: 48, hole: 17, foot: 17, high: 84, insert: 38.1, bolt: 'M14', kg: 1.3 },
  '1-1/4 in': { up: 42.9, long: 165, bolts: 121, wide: 48, hole: 17, foot: 17, high: 84, insert: 38.1, bolt: 'M14', kg: 1.3 },
  '40 mm': { up: 49.2, long: 184, bolts: 137, wide: 54, hole: 17, foot: 18, high: 100, insert: 49.2, bolt: 'M14', kg: 2 },
};

const CLUTCHES: Record<string, { chain: string; teeth: number; bore: string }> = {
  '#35, 12 teeth, 3/4 in': { chain: '#35', teeth: 12, bore: '3/4 in' }, '#41, 10 teeth, 3/4 in': { chain: '#41', teeth: 10, bore: '3/4 in' }, '#41, 10 teeth, 1 in': { chain: '#41', teeth: 10, bore: '1 in' },
};

/** What a kart wheel turns on: a keyed hub for a live axle, or bearings for a fixed stub. */
const WHEEL_BORES = ['5/8 in, bearings', '3/4 in, bearings', '1 in, keyed', '1-1/4 in, keyed', '25 mm, keyed', '30 mm, keyed', '40 mm, keyed'];
const boreOf = (o: Record<string, string>) => o.bore.split(',')[0];

const ALONG_Z = 'its own axis along Z';

export const DRIVE_COMPONENTS: ComponentDef[] = [
  {
    id: 'petrol-engine',
    name: 'Petrol engine, horizontal shaft',
    category: 'Drivetrain',
    summary: 'The industrial four-stroke most go-karts, mini bikes and pumps use. 212 cc (GX200 and Predator 212 size): 321 long × 376 wide × 346 high, 16 kg, 12.4 N·m, 4.3 kW, governed to 3,600 rpm, Ø3/4 in keyed shaft 62 long, four M8 bolts 162 apart across the shaft and 78 along it. 390 cc (GX390 size): 407 × 485 × 449, 31.5 kg, 26.5 N·m, 8.7 kW, Ø1 in shaft 88 long, four M10 bolts 195.5 × 103. It cannot start under load, so it needs a centrifugal clutch on its shaft. Shaft height and casing shape are close, not exact: measure the engine before drilling.',
    origin: 'on the shaft\'s centre line, over the middle of the four bolts; shaft along +X (casing ends at x = 62, or 79 for the 390), base 106 mm below (132 for the 390), cylinder toward +Y',
    along: 'x',
    options: [{ key: 'size', label: 'Size', values: Object.keys(ENGINES), default: '212 cc' }],
    pieces: engine,
    build(doc, o) { const [a, ...rest] = engine(doc, o); return finish(doc, join(doc, 'Engine', [a, ...rest]), `${o.size} petrol engine`, { material: 'aluminum_6061', color: '#9aa0a6' }); },
    mass: (o) => ENGINES[o.size].kg,
    power: (o) => ({ torque: ENGINES[o.size].torque, rpm: 3850, watts: ENGINES[o.size].watts, droop: 0.08, turns: 1, needsClutch: true }),
    fit: (o) => { const e = ENGINES[o.size]; return { shaft: SHAFTS[e.shaft][0], size: e.shaft, from: engineFace(e), to: engineFace(e) + e.shaftLong }; },
    bolts: (o) => { const e = ENGINES[o.size]; return { size: e.bolt, d: e.bolt === 'M8' ? 9 : 11, at: engineBolts(e), face: -e.shaftUp, into: -1 }; },
  },
  {
    id: 'electric-kart-motor',
    name: 'Electric motor, 48 V 1000 W',
    category: 'Drivetrain',
    summary: 'The brushed MY1020 motor of electric karts and scooters: Ø106 × 134 mm body, 5.1 kg, 3.2 N·m at 3,000 rpm, more from rest. Ø8 mm shaft, made for an 11-tooth #25 sprocket. Foot plate 150 × 73 with four M6 tapped holes 99 × 57 apart.',
    origin: 'on the shaft\'s centre line, over the middle of the four bolts; shaft along +X (body ends at x = 67), foot 60 mm below',
    along: 'x',
    build(doc) {
      const shaft = rotor(doc, bar(doc, 'Shaft', 8, 60, 97));
      const legs = [-1, 1].map((q) => block(doc, 'Foot leg', -60, 60, q * 24 - 4, q * 24 + 4, -57, -30));
      const parts = [bar(doc, 'Can', 106, -67, 55), bar(doc, 'Front cap', 98, 55, 67), bar(doc, 'Rear cap', 60, -72, -67), shaft, ...legs, block(doc, 'Foot plate', -75, 75, -36.5, 36.5, -60, -56)];
      const holes = [[-49.5, -28.5], [49.5, -28.5], [49.5, 28.5], [-49.5, 28.5]].map(([x, y], i) => cyl(doc, `M6 hole ${i + 1}`, 5, -61, 6, x, y));
      return finish(doc, cut(doc, join(doc, 'Motor', parts), [join(doc, 'Bolt holes', holes)], 'Electric motor'), 'Electric motor', { material: 'steel_1018', color: '#2b2e31' });
    },
    mass: () => 5.1,
    power: () => ({ torque: 8, rpm: 3700, watts: 1000, volts: 48 }),
    fit: () => ({ shaft: 8, size: '8 mm', from: 67, to: 97 }),
    bolts: () => ({ size: 'M6', d: 6.6, at: [[-49.5, -28.5], [49.5, -28.5], [49.5, 28.5], [-49.5, 28.5]], face: -60, into: -1 }),
  },
  {
    id: 'battery-pack-48v',
    name: 'Battery pack, 48 V 13 Ah',
    category: 'Drivetrain',
    summary: 'The lithium pack of electric bikes and karts: 365 × 90 × 110 mm, 3.8 kg, 48 V, up to 40 A. Runs the 48 V kart motor.',
    origin: 'centre of the underside, standing on z = 0, long along X; its plug is at the +X end',
    build(doc) {
      return finish(doc, join(doc, 'Pack', [
        part(doc, 'box', { name: 'Case', params: { width: 365, depth: 90, height: 110, edge_radius: 10 }, at: [0, 0, 55] }),
        ...[-1, 1].map((k) => part(doc, 'cylinder', { name: k > 0 ? '+ terminal' : '− terminal', params: { diameter: 8, height: 12 }, at: [187, k * 14, 55], rot: [0, 90, 0] })),
      ]), '48 V battery pack', { material: 'abs', color: '#26292d' });
    },
    mass: () => 3.8,
    behaviour: () => ({ kind: 'battery', volts: 48, ohms: 0.08, mah: 13000, maxAmps: 40, terminals: [[193, 14, 55], [193, -14, 55]] }),
  },
  {
    id: 'centrifugal-clutch',
    name: 'Centrifugal clutch',
    category: 'Drivetrain',
    summary: 'Goes on a petrol engine\'s keyed shaft and carries the small sprocket: it slips at idle and grips from about 2,000 rpm, so the engine keeps running while the kart stands still. Ø107 mm drum, 55 mm long, 1.4 kg, for engines up to about 6.5 hp (5 kW).',
    origin: `the middle of its sprocket's teeth, ${ALONG_Z}, the drum on the +Z side (z = 8 to 46), 55 mm long from z = -9`,
    along: 'z',
    options: [{ key: 'type', label: 'Chain, teeth and bore', values: Object.keys(CLUTCHES), default: '#35, 12 teeth, 3/4 in' }],
    build(doc, o) {
      const c = CLUTCHES[o.type], [d, key, deep] = SHAFTS[c.bore], t = CHAINS[c.chain].tooth / 2, bore = keyedBore(d, key, deep);
      const parts = [
        flat(doc, `${c.teeth} teeth`, sprocketOutline(c.chain, c.teeth), [bore], -t, t),
        flat(doc, 'Sleeve', ring(Math.min(hubRoom(c.chain, c.teeth) - 0.6, d + 2 * deep + 5)), [bore], -9, 9),
        flat(doc, 'Drum', ring(107, 0, 0, 64), [bore, ...[0, 1, 2, 3].map((i) => ring(13, 36 * Math.cos((i * Math.PI) / 2), 36 * Math.sin((i * Math.PI) / 2), 20))], 8, 46),
      ];
      return body(doc, `Clutch, ${c.teeth} teeth`, parts, { material: 'steel_1018', color: '#8b9197' });
    },
    mass: () => 1.4,
    sprocket: (o) => ({ chain: CLUTCHES[o.type].chain, teeth: CLUTCHES[o.type].teeth }),
    fit: (o) => ({ bore: SHAFTS[CLUTCHES[o.type].bore][0], size: CLUTCHES[o.type].bore, from: -9, to: 46 }),
  },
  {
    id: 'sprocket',
    name: 'Roller chain sprocket',
    category: 'Drivetrain',
    summary: `Steel sprocket for standard roller chain, with a keyed bore and a hub on one side. Chain pitches: #25 6.35 mm (scooters, small karts), #35 9.525 mm (go-karts, minibikes), #41 and #40 12.7 mm (heavier karts, machines), #50 15.875 mm. Pitch diameter = pitch ÷ sin(180° ÷ teeth): 60 teeth of #35 is 182 mm across the pins, ${Math.round(2 * tipRadius('#35', 60))} over the tips.`,
    origin: `the middle of its teeth, ${ALONG_Z}, hub on the +Z side`,
    along: 'z',
    options: [
      { key: 'chain', label: 'Chain', values: CHAIN_SIZES, default: '#35' },
      { key: 'teeth', label: 'Teeth', values: TEETH, default: '60' },
      { key: 'bore', label: 'Bore', values: Object.keys(SHAFTS), default: '1 in' },
    ],
    build(doc, o) {
      const teeth = Number(o.teeth), [d, key, deep] = SHAFTS[o.bore], hub = hubFor(o.chain, teeth, o.bore), t = CHAINS[o.chain].tooth / 2;
      const bore = keyedBore(d, key, deep);
      // big ones are lightened between the hub and the rim
      const rim = pitchRadius(o.chain, teeth) - CHAINS[o.chain].roller * 1.7, room = rim - hub.d / 2, holes: Vec2[][] = [];
      if (room > 24) { const w = room - 14, at = (rim + hub.d / 2) / 2, n = Math.max(5, Math.min(8, Math.floor((2 * Math.PI * at) / (w + 12)))); if ((2 * Math.PI * at) / n > w + 6) for (let i = 0; i < n; i++) { const a = ((i + 0.5) * 2 * Math.PI) / n; holes.push(ring(w, at * Math.cos(a), at * Math.sin(a), 28)); } }
      return body(doc, `${teeth}-tooth ${o.chain} sprocket`, [flat(doc, `${teeth} teeth`, sprocketOutline(o.chain, teeth), [bore, ...holes], -t, t), flat(doc, 'Hub', ring(hub.d, 0, 0, 48), [bore], -t, hub.long - t)], STEEL);
    },
    sprocket: (o) => ({ chain: o.chain, teeth: Number(o.teeth) }),
    fit(o) { const h = hubFor(o.chain, Number(o.teeth), o.bore), t = CHAINS[o.chain].tooth / 2; return { bore: SHAFTS[o.bore][0], size: o.bore, from: -t, to: h.long - t }; },
  },
  {
    id: 'keyed-shaft',
    name: 'Keyed shaft or live axle',
    category: 'Drivetrain',
    summary: 'Steel shaft with a keyway all along it, so sprockets, hubs and wheels can be keyed on anywhere: Ø1 in and 1-1/4 in are go-kart live axles (sold 32 to 42 in long, 813 to 1067 mm), Ø30 to 50 mm racing karts, the thinner ones for machines. Cut to any length from 40 to 1500 mm.',
    origin: `the middle of it, ${ALONG_Z}`,
    along: 'z',
    options: [
      { key: 'diameter', label: 'Diameter', values: Object.keys(SHAFTS), default: '1 in' },
      { key: 'length', label: 'Length (mm)', values: ['100', '150', '200', '300', '400', '500', '600', '700', '813', '914', '1000', '1016', '1067'], default: '1000', range: [40, 1500] },
    ],
    build(doc, o) {
      const [d, key, , deep] = SHAFTS[o.diameter], L = Number(o.length);
      return finish(doc, cut(doc, cyl(doc, 'Bar', d, -L / 2, L), [block(doc, 'Keyway', d / 2 - deep, d, -key / 2, key / 2, -L / 2 - 1, L / 2 + 1)], 'Shaft'), `Ø${o.diameter} keyed shaft`, STEEL);
    },
    fit: (o) => ({ shaft: SHAFTS[o.diameter][0], size: o.diameter, from: -Number(o.length) / 2, to: Number(o.length) / 2 }),
  },
  {
    id: 'pillow-block',
    name: 'Pillow block bearing',
    category: 'Bearings',
    summary: 'UCP bearing in a cast housing that bolts down with two bolts and carries a shaft or axle. Shaft height, length, bolt spacing, width: 3/4 in and 20 mm 33.3, 127, 95, 38 (M10); 25 mm and 1 in 36.5, 140, 105, 38 (M10); 30 mm and 1-1/4 in 42.9, 165, 121, 48 (M14); 40 mm 49.2, 184, 137, 54 (M14).',
    origin: 'the middle of its bore; the shaft runs along X, the foot is below by the shaft height, the two bolts are apart along Y',
    along: 'x',
    options: [{ key: 'bore', label: 'Shaft', values: Object.keys(UCP), default: '1 in' }],
    build(doc, o) {
      const u = UCP[o.bore], d = SHAFTS[o.bore][0], w = u.wide * 0.42, R = Math.min(u.high - u.up, u.up);
      const slot = (y: number) => part(doc, 'slot', { name: 'Bolt slot', params: { length: u.hole * 1.45, width: u.hole, height: u.foot + 4 }, at: [0, y, -u.up + u.foot / 2], rot: [0, 0, 90] });
      const solid = join(doc, 'Housing', [
        block(doc, 'Foot', -u.wide / 2, u.wide / 2, -u.long / 2, u.long / 2, -u.up, -u.up + u.foot),
        block(doc, 'Web', -w, w, -R, R, -u.up + 2, 0), bar(doc, 'Ring', 2 * R, -w, w), bar(doc, 'Insert', d + 13, -u.insert / 2, u.insert / 2),
      ]);
      return finish(doc, cut(doc, solid, [bar(doc, 'Bore', d + SLIP, -u.insert, u.insert), slot(-u.bolts / 2), slot(u.bolts / 2)], 'Pillow block'), `${o.bore} pillow block`, { material: 'steel_1018', color: '#5b6b78' });
    },
    mass: (o) => UCP[o.bore].kg,
    fit: (o) => ({ bore: SHAFTS[o.bore][0], size: o.bore, from: -UCP[o.bore].insert / 2, to: UCP[o.bore].insert / 2, turns: true }),
    bolts: (o) => ({ size: UCP[o.bore].bolt, d: UCP[o.bore].hole, at: [[0, -UCP[o.bore].bolts / 2], [0, UCP[o.bore].bolts / 2]], face: -UCP[o.bore].up, into: -1 }),
  },
  {
    id: 'kart-tyre',
    name: 'Kart tyre',
    category: 'Drivetrain',
    summary: 'Tubeless slick for a 5 inch rim, hollow as the real one is. 10x4.50-5 (front): Ø260 × 130 mm, about 1.4 kg. 11x7.10-5 (rear): Ø295 × 190 mm, about 2.2 kg. Put it on a kart-wheel of the same size at the same place.',
    origin: `its middle, ${ALONG_Z}`,
    along: 'z',
    options: [{ key: 'size', label: 'Size', values: Object.keys(TYRES), default: '10x4.50-5' }],
    build(doc, o) {
      const t = TYRES[o.size], R = t.d / 2, w = t.wide / 2, b = t.rim / 2 - 0.3, s = (R - BEAD) / 66.5;
      const half: Vec2[] = [[BEAD + 0.2, b], [BEAD + 9, b], [BEAD + 15 * s, w - 3], [BEAD + 32 * s, w], [R - 15 * s, w - 3], [R - 4 * s, w - 9], [R, w - 20]];
      const inside: Vec2[] = [[R - 7, w - 27], [R - 11 * s - 2, w - 15], [R - 18 * s - 2, w - 9.5], [BEAD + 32 * s, w - 6.5], [BEAD + 17 * s, w - 9], [BEAD + 11, b - 7], [BEAD + 0.2, b - 11]];
      const over = (l: Vec2[]) => l.map(([r, z]) => [r, -z] as Vec2);
      const points = [...over(half), ...[...half].reverse(), ...[...inside].reverse(), ...over(inside)].map(([r, z]) => [round(r), round(z)] as Vec2);
      return finish(doc, part(doc, 'revolve', { name: 'Tyre', params: { points, angle: 360 } }), `${o.size} tyre`, { material: 'rubber', color: '#1d1f21' });
    },
    mass: (o) => TYRES[o.size].kg,
  },
  {
    id: 'kart-wheel',
    name: 'Kart wheel, 5 inch',
    category: 'Drivetrain',
    summary: 'Aluminium 5 inch rim for a kart-tyre of the same size: 114 mm (4.5 in) or 171 mm (6.75 in) wide between its flanges. With bearings it runs free on a fixed stub axle (front wheels); with a keyed hub it turns with a live axle (rear wheels).',
    origin: `its middle, ${ALONG_Z}; hub 84 mm long`,
    along: 'z',
    options: [
      { key: 'size', label: 'For tyre', values: Object.keys(TYRES), default: '10x4.50-5' },
      { key: 'bore', label: 'Bore', values: WHEEL_BORES, default: '5/8 in, bearings' },
    ],
    build(doc, o) {
      const b = TYRES[o.size].rim / 2, [d, key, deep] = SHAFTS[boreOf(o)], hub = d + 2 * deep + 18;
      const rim = part(doc, 'revolve', { name: 'Rim', params: { points: [[BEAD - 4, -b - 3.5], [BEAD + 8, -b - 3.5], [BEAD + 8, -b], [BEAD, -b], [BEAD, b], [BEAD + 8, b], [BEAD + 8, b + 3.5], [BEAD - 4, b + 3.5]].map(([r, z]) => [round(r), round(z)] as Vec2), angle: 360 } });
      const bore = /keyed/.test(o.bore) ? keyedBore(d, key, deep) : ring(d + SLIP, 0, 0, 48), at = (BEAD - 4 + hub / 2) / 2, w = BEAD - 4 - hub / 2 - 9;
      const holes = w > 6 ? [0, 1, 2, 3, 4].map((i) => ring(w, at * Math.cos((i * 2 * Math.PI) / 5), at * Math.sin((i * 2 * Math.PI) / 5), 24)) : [];
      return body(doc, `${o.size} wheel`, [rim, flat(doc, 'Web', ring(2 * BEAD - 6, 0, 0, 64), [bore, ...holes], -4, 4), flat(doc, 'Hub', ring(hub, 0, 0, 48), [bore], -42, 42)], { material: 'aluminum_6061', color: '#c9ced2' });
    },
    fit: (o) => ({ bore: SHAFTS[boreOf(o)][0], size: boreOf(o), from: -42, to: 42, turns: /bearings/.test(o.bore) }),
  },
  {
    id: 'steering-wheel',
    name: 'Kart steering wheel',
    category: 'Drivetrain',
    summary: 'Ø300 mm, three flat spokes, about 0.9 kg. Three M6 screws on a 50 mm circle.',
    origin: `the back of its spokes, where the column ends, ${ALONG_Z} toward the driver`,
    along: 'z',
    pieces: steeringWheel,
    build(doc) { const all = steeringWheel(doc); return finish(doc, join(doc, 'Wheel', all), 'Steering wheel', { material: 'rubber', color: '#232527' }); },
    mass: () => 0.9,
  },
  {
    id: 'kart-seat',
    name: 'Kart seat',
    category: 'Drivetrain',
    summary: 'Moulded plastic, 360 wide × 391 deep × 369 high, about 3.2 kg.',
    origin: 'the middle of its underside; the driver faces -Y',
    build(doc) {
      const points: Vec2[] = [[-125, 44], [-110, 0], [135, 0], [172, 12], [266, 364], [252, 369], [160, 26], [132, 14], [-102, 14], [-112, 47]];
      return finish(doc, part(doc, 'extrude', { name: 'Seat', params: { points, height: 360, edge_radius: 4 }, rot: [90, 90, 0] }), 'Kart seat', { material: 'abs', color: '#1d1f21' });
    },
    mass: () => 3.2,
  },
];

function steeringWheel(doc: Doc): string[] {
  const spoke = (a: number) => part(doc, 'box', { name: `Spoke ${a}`, params: { width: 115, depth: 26, height: 5 }, at: [round(77 * Math.cos((a * Math.PI) / 180)), round(77 * Math.sin((a * Math.PI) / 180)), 2.5], rot: [0, 0, a] });
  const bolts = [90, 210, 330].map((a) => ring(6.6, 25 * Math.cos((a * Math.PI) / 180), 25 * Math.sin((a * Math.PI) / 180), 20));
  return [
    finish(doc, part(doc, 'torus', { name: 'Rim', params: { major_diameter: 274, minor_diameter: 26 }, at: [0, 0, 2.5] }), 'Steering wheel', { material: 'rubber', color: '#232527' }),
    body(doc, 'Steering wheel spokes', [flat(doc, 'Hub plate', ring(80, 0, 0, 48), bolts, 0, 5), ...[0, 180, 270].map(spoke)], { material: 'aluminum_6061', color: '#c3c9ce' }),
    finish(doc, cyl(doc, 'Cap', 38, 5, 14), 'Steering wheel cap', { material: 'abs', color: '#c62828' }),
  ];
}
