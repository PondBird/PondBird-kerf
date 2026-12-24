/**
 * What makes a drone (or an airboat, or a model plane) go: brushless motors,
 * propellers with real twist, a flight controller and lithium packs.
 *
 * Motor sizes, weights and bolt patterns are those of makers' listings. What a
 * motor pulls with is set so that with the propeller it is sold for it reaches
 * the thrust it is listed with. A propeller's blade is twisted to its pitch,
 * so how hard it pushes in Simulate follows from its shape.
 */
import { Euler, Matrix4 } from 'three';
import { block, body, cut, cyl, finish, join, part, rotor, round, type Look } from './component-kit';
import type { ComponentDef } from './components';
import type { Doc, LoftProfile, Vec2, Vec3 } from './types';

interface MotorSize {
  d: number;
  /** Bottom to the seat of the propeller, and the threaded shaft above that. */
  tall: number; shaft: number; stud: number;
  /** M3 holes across: two pairs, at right angles. */
  bolts: [number, number];
  kg: number; rpm: number; torque: number; watts: number; droop: number;
  volts: string; prop: string; thrust: string;
}
const MOTORS: Record<string, MotorSize> = {
  '2207, 2400 KV': { d: 28.6, tall: 19, shaft: 5, stud: 13.8, bolts: [16, 16], kg: 0.0315, rpm: 35520, torque: 0.16, watts: 500, droop: 0.355, volts: '4S (14.8 V)', prop: '5 × 4.3 in, 3 blades', thrust: 'about 1.2 kg' },
  '2212, 920 KV': { d: 27.9, tall: 26, shaft: 6, stud: 13.7, bolts: [16, 19], kg: 0.055, rpm: 10212, torque: 0.2, watts: 200, droop: 0.4, volts: '3S (11.1 V)', prop: '10 × 4.5 in', thrust: 'about 0.85 kg' },
  '3508, 380 KV': { d: 41.8, tall: 26.5, shaft: 6, stud: 14, bolts: [25, 25], kg: 0.103, rpm: 6384, torque: 0.37, watts: 250, droop: 0.23, volts: '4S (14.8 V)', prop: '15 × 5 in', thrust: 'about 1.8 kg' },
};

interface PropSize { d: number; pitch: number; blades: number; bore: number; hub: number; seat: number; chord: number; tip: number; kg: number; /** How hollow the blade is underneath, against its width. */ camber: number }
const inch = 25.4;
export const PROPELLERS: Record<string, PropSize> = {
  '5 × 4.3 in, 3 blades': { d: 5.1 * inch, pitch: 4.3 * inch, blades: 3, bore: 5, hub: 12.5, seat: 6, chord: 0.215, tip: 0.13, kg: 0.0046, camber: 0.012 },
  '8 × 4.5 in': { d: 8 * inch, pitch: 4.5 * inch, blades: 2, bore: 6, hub: 14, seat: 7, chord: 0.2, tip: 0.09, kg: 0.008, camber: 0.055 },
  '10 × 4.5 in': { d: 10 * inch, pitch: 4.5 * inch, blades: 2, bore: 6, hub: 15, seat: 7, chord: 0.19, tip: 0.085, kg: 0.012, camber: 0.055 },
  '15 × 5 in': { d: 15 * inch, pitch: 5 * inch, blades: 2, bore: 6, hub: 18, seat: 7, chord: 0.165, tip: 0.07, kg: 0.026, camber: 0.06 },
};

/** The section of a blade, `c` mm long from its trailing edge to its leading one, `t` thick and a little hollow underneath, turned up by `lean` rad. */
function bladeSection(c: number, t: number, lean: number, camber: number, way: 1 | -1): Vec2[] {
  const n = 9, over: Vec2[] = [], under: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    // from the leading edge back, closer together where it is round
    const x = (1 - Math.cos((Math.PI * i) / n)) / 2, thick = 2.6 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.0955 * x ** 4) * t + 0.12 * t;
    const mid = 4 * camber * c * x * (1 - x);
    over.push([(0.42 - x) * c, mid + thick]);
    if (i > 0 && i < n) under.unshift([(0.42 - x) * c, mid - thick]);
  }
  // along the chord and up from it, turned by the twist. The loft lies along its own Z, which is turned to X: its −X is up
  const pts = [...over, ...under].map(([s, u]) => [round(-(s * Math.sin(lean) + u * Math.cos(lean))), round(way * (s * Math.cos(lean) - u * Math.sin(lean)))] as Vec2);
  return way > 0 ? pts : pts.reverse();
}

function propeller(doc: Doc, o: Record<string, string>): string {
  const p = PROPELLERS[o.size], R = p.d / 2, way = o.turns === 'clockwise' ? -1 : 1, from = p.hub * 0.36;
  const stations = [0, 0.05, 0.12, 0.22, 0.34, 0.48, 0.63, 0.78, 0.9, 0.97, 1];
  const chord = (f: number) => R * (f < 0.34 ? 0.09 + (p.chord - 0.09) * Math.sin((Math.PI / 2) * (f / 0.34)) : p.tip + (p.chord - p.tip) * Math.cos(((f - 0.34) / 0.66) * (Math.PI / 2)) ** 0.9) * (f > 0.9 ? 1 - 0.55 * ((f - 0.9) / 0.1) ** 2 : 1);
  const profiles: LoftProfile[] = stations.map((f) => {
    const r = from + f * (R - from), c = chord(f);
    return { z: round(r), points: bladeSection(c, Math.max(0.9, c * (0.17 - 0.08 * f)), Math.min(0.62, Math.atan(p.pitch / (2 * Math.PI * r))), p.camber, way) };
  });
  const blades = Array.from({ length: p.blades }, (_, i) => {
    // laid along +X, then turned about the upright to its place
    const e = new Euler().setFromRotationMatrix(new Matrix4().makeRotationZ((2 * Math.PI * i) / p.blades).multiply(new Matrix4().makeRotationY(Math.PI / 2)));
    return part(doc, 'loft', { name: `Blade ${i + 1}`, params: { profiles, smooth: false, wall: 0, open_top: false }, at: [0, 0, round(p.seat / 2)], rot: [e.x, e.y, e.z].map((v) => round((v * 180) / Math.PI)) as Vec3 });
  });
  const all = join(doc, 'Propeller', [cyl(doc, 'Hub', p.hub, 0, p.seat), ...blades]);
  return finish(doc, cut(doc, all, [cyl(doc, 'Bore', p.bore + 0.1, -1, p.seat + 2)], 'Propeller'), `${o.size.replace(' in', '″')} propeller${way < 0 ? ', clockwise' : ''}`, { material: 'nylon_pa12', color: way < 0 ? '#3b3f44' : '#d9792b' });
}

const LIPO: Record<string, { size: [number, number, number]; volts: number; mah: number; kg: number; amps: number }> = {
  '3S 2200 mAh': { size: [34, 105, 25], volts: 11.1, mah: 2200, kg: 0.185, amps: 66 },
  '4S 1500 mAh': { size: [36, 75, 35], volts: 14.8, mah: 1500, kg: 0.18, amps: 110 },
  '4S 5000 mAh': { size: [48, 145, 34], volts: 14.8, mah: 5000, kg: 0.5, amps: 150 },
};
/** What a pack holds, Wh. */
export const lipoWh = (o: Record<string, string>) => { const l = LIPO[o.pack]; return l ? (l.volts * l.mah) / 1000 : 0; };

const BOARD: Look = { material: 'abs', color: '#1f2326' };

export const AIR_COMPONENTS: ComponentDef[] = [
  {
    id: 'brushless-motor',
    name: 'Brushless motor',
    category: 'Flight',
    summary: 'Outrunner for a propeller: its whole outer bell turns. 2207, 2400 KV: Ø28.6 × 19 mm, 32 g, 4S, for 5 in propellers, about 1.2 kg of thrust. 2212, 920 KV: Ø27.9 × 26 mm, 55 g, 3S, for 10 × 4.5 in, about 0.85 kg. 3508, 380 KV: Ø41.8 × 26.5 mm, 103 g, 4S, for 15 × 5 in, about 1.8 kg. Threaded shaft on top (M5 or M6), four M3 holes below.',
    origin: 'centre of the mounting face, standing on it; shaft up along +Z, the propeller sits on the bell at z = 19, 26 or 26.5',
    along: 'z',
    options: [{ key: 'size', label: 'Size', values: Object.keys(MOTORS), default: '2212, 920 KV' }],
    build(doc, o) {
      const m = MOTORS[o.size], foot = 4.5;
      const base = cut(doc, cyl(doc, 'Base', m.d * 0.93, 0, foot), m.bolts.flatMap((b, i) => [-1, 1].map((k) => cyl(doc, 'M3 hole', 2.5, -1, foot, i ? 0 : (k * b) / 2, i ? (k * b) / 2 : 0))), 'Base');
      const spokes = Array.from({ length: 6 }, (_, i) => { const a = (Math.PI / 3) * i + 0.3; return cyl(doc, 'Cooling opening', m.d * 0.2, m.tall - 3, 4, round(m.d * 0.31 * Math.cos(a)), round(m.d * 0.31 * Math.sin(a))); });
      const bell = cut(doc, join(doc, 'Bell', [cyl(doc, 'Bell', m.d, foot + 0.6, m.tall - foot - 1.6), part(doc, 'cone', { name: 'Bell top', params: { bottom_diameter: m.d, top_diameter: m.d - 4, height: 1 }, at: [0, 0, m.tall - 0.5] })]), spokes, 'Bell');
      const turning = rotor(doc, join(doc, 'Bell and shaft', [bell, cyl(doc, `M${m.shaft} shaft`, m.shaft, m.tall - 1, m.stud + 1)]));
      return body(doc, `${o.size.split(',')[0]} brushless motor`, [base, cyl(doc, 'Bearing tube', m.d * 0.24, foot - 0.5, 1.1), turning], { material: 'aluminum_6061', color: '#34383d' });
    },
    mass: (o) => MOTORS[o.size].kg,
    power: (o) => { const m = MOTORS[o.size]; return { torque: m.torque, rpm: m.rpm, watts: m.watts, droop: m.droop, volts: 3.7 * parseInt(m.volts, 10) }; },
    fit: (o) => { const m = MOTORS[o.size]; return { shaft: m.shaft, size: `M${m.shaft}`, from: m.tall, to: m.tall + m.stud }; },
    bolts: (o) => { const [a, b] = MOTORS[o.size].bolts; return { size: 'M3', d: 3.4, at: [[-a / 2, 0], [a / 2, 0], [0, -b / 2], [0, b / 2]], face: 0, into: -1 }; },
    words: (o) => { const m = MOTORS[o.size]; return `Made for a ${m.prop} propeller on a ${m.volts} pack: ${m.thrust} of thrust each. A drone wants its motors to lift at least twice its weight between them.`; },
  },
  {
    id: 'propeller',
    name: 'Propeller',
    category: 'Flight',
    summary: 'Blades twisted to their pitch, which push air in Simulate as real ones do. 5 × 4.3 in with 3 blades (Ø130, M5 bore), 8 × 4.5 in (Ø203), 10 × 4.5 in (Ø254) and 15 × 5 in (Ø381, M6 bore). On a drone every other one is the clockwise kind, or it spins round by itself.',
    origin: 'middle of the hub\'s underside, which sits on the motor\'s bell; it pushes air down (−Z) and itself up (+Z)',
    along: 'z',
    options: [
      { key: 'size', label: 'Diameter × pitch', values: Object.keys(PROPELLERS), default: '10 × 4.5 in' },
      { key: 'turns', label: 'Turns, from above', values: ['anticlockwise', 'clockwise'], default: 'anticlockwise' },
    ],
    build: propeller,
    mass: (o) => PROPELLERS[o.size].kg,
    fit: (o) => { const p = PROPELLERS[o.size]; return { bore: p.bore, size: `M${p.bore}`, from: 0, to: p.seat }; },
  },
  {
    id: 'flight-controller',
    name: 'Flight controller and speed controllers',
    category: 'Flight',
    summary: 'A drone\'s brain: a 36 × 36 mm flight controller with gyroscope on top of a 4-in-1 speed controller for four brushless motors, 30.5 mm apart M3 holes, 16 mm tall, 24 g. It keeps a drone level by changing each motor\'s speed.',
    origin: 'centre of the underside, standing on z = 0; the arrow (front) points to −Y',
    build(doc) {
      const at = [-15.25, 15.25].flatMap((x) => [-15.25, 15.25].map((y) => [x, y] as Vec2));
      const plate = (n: string, z: number) => part(doc, 'box', { name: n, params: { width: 36, depth: 36, height: 1.6, corner_radius: 4 }, at: [0, 0, z + 0.8] });
      const all = join(doc, 'Boards', [
        ...at.map(([x, y]) => cyl(doc, 'Spacer', 5, 0, 14, x, y)), plate('Speed controller board', 3), plate('Flight controller board', 11),
        ...[-9, 0, 9].flatMap((x) => [-15, 15].map((y) => block(doc, 'Power transistor', x - 3, x + 3, y - 2.5, y + 2.5, 4.6, 5.8))),
        block(doc, 'Processor', -5, 5, -5, 5, 12.6, 14), block(doc, 'Gyroscope', 9, 12, -3, 0, 12.6, 13.6), block(doc, 'USB socket', -4.5, 4.5, 13, 19, 12.6, 15.8),
      ]);
      return finish(doc, cut(doc, all, at.map(([x, y]) => cyl(doc, 'M3 hole', 3.2, -1, 18, x, y)), 'Flight controller'), 'Flight controller', BOARD);
    },
    mass: () => 0.024,
    bolts: () => ({ size: 'M3', d: 3.4, at: [[-15.25, -15.25], [15.25, -15.25], [15.25, 15.25], [-15.25, 15.25]], face: 0, into: -1 }),
  },
  {
    id: 'lipo-battery',
    name: 'LiPo battery pack',
    category: 'Flight',
    summary: 'Lithium pack for drones and models, held on with a strap. 3S 2200 mAh: 34 × 105 × 25 mm, 185 g, 11.1 V. 4S 1500 mAh: 36 × 75 × 35 mm, 180 g, 14.8 V. 4S 5000 mAh: 48 × 145 × 34 mm, 500 g, 14.8 V.',
    origin: 'centre of the underside, standing on z = 0, long along Y; its leads come out of the +Y end',
    options: [{ key: 'pack', label: 'Pack', values: Object.keys(LIPO), default: '3S 2200 mAh' }],
    build(doc, o) {
      const [w, d, h] = LIPO[o.pack].size;
      return body(doc, `${o.pack} LiPo`, [
        part(doc, 'box', { name: 'Cells', params: { width: w, depth: d, height: h, edge_radius: 3 }, at: [0, 0, h / 2] }),
        ...[-1, 1].map((k) => part(doc, 'cylinder', { name: k > 0 ? '+ lead' : '− lead', params: { diameter: 3.4, height: 14 }, at: [k * 5, d / 2 + 5, h * 0.62], rot: [90, 0, 0] })),
      ], { material: 'abs', color: '#2f5f8a' });
    },
    mass: (o) => LIPO[o.pack].kg,
    behaviour(o) {
      const l = LIPO[o.pack], [, d, h] = l.size, y = d / 2 + 12, z = h * 0.62;
      return { kind: 'battery', volts: l.volts, ohms: 0.02, mah: l.mah, maxAmps: l.amps, terminals: [[5, y, z], [-5, y, z]] };
    },
  },
];
