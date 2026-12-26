/** Motors and wheels of small robots, sized as sold, for circuits made in Circuit Build. */
import type { ComponentDef } from './components';
import type { Doc, Vec2, Vec3 } from './types';
import { combine } from './doc';
import { block, body, cut, cyl, finish, join, part, rotor, round } from './component-kit';

/** A cylinder along X, or along Y. */
const alongX = (doc: Doc, name: string, d: number, x0: number, x1: number, y = 0, z = 0) => part(doc, 'cylinder', { name, params: { diameter: d, height: x1 - x0 }, at: [(x0 + x1) / 2, y, z], rot: [0, 90, 0] });
const alongY = (doc: Doc, name: string, d: number, y0: number, y1: number, x = 0, z = 0) => part(doc, 'cylinder', { name, params: { diameter: d, height: y1 - y0 }, at: [x, (y0 + y1) / 2, z], rot: [90, 0, 0] });

/** The TT motor's shaft: Ø5.4 mm with two flats 3.7 mm apart, 36.8 mm from end to end. */
export const TT_SHAFT = { d: 5.4, flat: 3.7, long: 36.8 };
const flats = (doc: Doc, name: string, turn: 'y' | 'z', d: number, across: number, from: number, to: number) => {
  const long = to - from, mid = (from + to) / 2;
  return turn === 'y'
    ? combine(doc, 'intersect', alongY(doc, 'Round bar', d, from, to), [part(doc, 'box', { name: 'Flats', params: { width: across, depth: long + 2, height: d + 2 }, at: [0, mid, 0] })], name)
    : combine(doc, 'intersect', cyl(doc, 'Round bar', d, from, long), [part(doc, 'box', { name: 'Flats', params: { width: across, depth: d + 2, height: long + 2 }, at: [0, 0, mid] })], name);
};

export const CIRCUIT_COMPONENTS: ComponentDef[] = [
  {
    id: 'tt-gear-motor',
    name: 'TT gear motor',
    category: 'Motors',
    summary: 'The yellow gear motor of robot cars: 3 to 6 V, 200 rpm at 6 V, 0.08 N·m at stall. 70 mm long, 22.5 mm high, 18.8 mm wide, with a flatted Ø5.4 mm shaft out of both sides and 2 × Ø3 mm holes 17.5 mm apart. About 30 g.',
    origin: 'on the shaft\'s centre line, in the middle of the gearbox; shaft along Y (ends at y = -18.4 and 18.4), gearbox x = -26.5 to 11, motor behind it to x = -59',
    build(doc) {
      const can = combine(doc, 'intersect', alongX(doc, 'Round can', 20.4, -59, -26), [block(doc, 'Can flats', -60, -25, -7.7, 7.7, -11, 11)], 'Motor can');
      const parts = [
        block(doc, 'Gearbox', -26.5, 11, -9.4, 9.4, -11.25, 11.25), block(doc, 'Front tab', 11, 16, -1.5, 1.5, -2.5, 2.5), can,
        block(doc, 'Strap', -34, -31, -8.6, 8.6, -11.2, 11.2), rotor(doc, flats(doc, 'Shaft', 'y', TT_SHAFT.d, TT_SHAFT.flat, -TT_SHAFT.long / 2, TT_SHAFT.long / 2)),
      ];
      const holes = [-8.75, 8.75].map((z, i) => alongY(doc, `M3 hole ${i + 1}`, 3.1, -12, 12, -20.6, z));
      return finish(doc, cut(doc, join(doc, 'Motor', parts), [join(doc, 'Mounting holes', holes)], 'TT gear motor'), 'TT gear motor', { material: 'abs', color: '#f3c21b' });
    },
    mass: () => 0.03,
    behaviour: () => ({ kind: 'dc', volts: 6, rpm: 200, noLoadAmps: 0.15, stallAmps: 1.2, stallTorque: 0.08, axis: { at: [0, 0, 0], dir: [0, 1, 0] }, terminals: [[-59, 5, 0], [-59, -5, 0]] }),
  },
  {
    id: 'tt-wheel',
    name: 'Robot wheel, 65 mm',
    category: 'Motors',
    summary: 'Pushes onto a TT gear motor: Ø65 × 26 mm with a rubber tyre and a flatted bore. About 38 g.',
    origin: 'the middle of the wheel, its own axis along Y',
    build(doc) {
      const spoke = (a: number) => part(doc, 'box', { name: `Spoke ${a}`, params: { width: 24, depth: 4, height: 7 }, at: [round(15 * Math.cos((a * Math.PI) / 180)), 0, round(15 * Math.sin((a * Math.PI) / 180))], rot: [0, -a, 0] });
      const tyre = part(doc, 'revolve', { name: 'Tyre and rim', params: { points: [[25, -12], [31, -13], [32.5, -11], [32.5, 11], [31, 13], [25, 12]] as Vec2[], angle: 360 }, rot: [90, 0, 0] });
      const bore = flats(doc, 'Flatted bore', 'y', TT_SHAFT.d, TT_SHAFT.flat, -14, 14);
      const solid = join(doc, 'Wheel', [tyre, alongY(doc, 'Hub', 12, -10, 10), ...[0, 60, 120, 180, 240, 300].map(spoke)]);
      return finish(doc, cut(doc, solid, [bore], 'Robot wheel'), 'Robot wheel, 65 mm', { material: 'rubber', color: '#24272b' });
    },
    mass: () => 0.038,
  },
  {
    id: 'ball-caster',
    name: 'Ball caster',
    category: 'Motors',
    summary: 'The third wheel of a small robot: a ball that rolls every way in a cup, under a plate with 2 × M3 holes 30 mm apart. Heights as sold. About 12 g.',
    origin: 'the middle of the top of its plate; the ball is below',
    options: [{ key: 'height', label: 'Height (mm)', values: ['15', '20', '25', '32'], default: '20', range: [12, 60] }],
    build(doc, o) {
      const H = Number(o.height), r = 6, plate = combine(doc, 'subtract', part(doc, 'slot', { name: 'Plate', params: { length: 38, width: 14, height: 2 }, at: [0, 0, -1] }), [-15, 15].map((x, i) => cyl(doc, `M3 hole ${i + 1}`, 3.2, -3, 4, x, 0)), 'Drilled plate');
      const cup = cyl(doc, 'Cup', 14.5, -(H - r - 1.5), H - r - 2.5), ball = part(doc, 'sphere', { name: 'Ball', params: { diameter: 2 * r }, at: [0, 0, -(H - r)] });
      return body(doc, `Ball caster, ${H} mm`, [plate, cup, ball], { material: 'acetal_pom', color: '#c9ced3' });
    },
    mass: () => 0.012,
  },
  {
    id: 'mg996r-servo',
    name: 'MG996R servo, metal gears',
    category: 'Motors',
    summary: 'Strong standard-size servo, turns 0 to 180°: 40.7 × 19.7 × 42.9 mm, 0.92 N·m at 4.8 V, tabs 54 mm across with Ø4.5 mm holes 49.5 × 10 mm apart, spline 10 mm in from the +X end. Comes with a single-arm horn. 55 g.',
    origin: 'centre of the bottom of the case, output shaft along +Z near the +X end',
    build(doc) {
      const pieces = [
        block(doc, 'Case', -20.35, 20.35, -9.85, 9.85, 0, 37), block(doc, 'Mounting tabs', -27, 27, -9.85, 9.85, 27, 29.5), cyl(doc, 'Gear housing', 17, 36.5, 3, 10.2, 0),
        rotor(doc, cyl(doc, 'Output spline', 5.9, 39, 4, 10.2, 0)),
        rotor(doc, combine(doc, 'union', cyl(doc, 'Horn hub', 9, 40.5, 5, 10.2, 0), [part(doc, 'box', { name: 'Horn arm', params: { width: 26, depth: 7, height: 2.2, corner_radius: 3.2 }, at: [19.5, 0, 44.4] })], 'Horn')),
      ];
      const holes = [[-24.75, -5], [-24.75, 5], [24.75, -5], [24.75, 5]].map(([x, y], i) => cyl(doc, `Tab hole ${i + 1}`, 4.5, 26, 5, x, y));
      return finish(doc, cut(doc, join(doc, 'Servo body', pieces), [join(doc, 'Tab holes', holes)], 'MG996R servo'), 'MG996R servo', { material: 'abs', color: '#23262b' });
    },
    mass: () => 0.055,
    behaviour: () => ({ kind: 'servo', volts: 4.8, minVolts: 4, maxVolts: 7.2, rpm: 59, stallTorque: 0.92, noLoadAmps: 0.3, stallAmps: 1.5, idleAmps: 0.01, axis: { at: [10.2, 0, 0], dir: [0, 0, 1] }, terminals: [[-20.35, 1.2, 5], [-20.35, -1.2, 5]] as [Vec3, Vec3] }),
    mount: () => ({ face: 27, into: -1, pass: [{ at: [0, 0], w: 41.2, h: 20.2, r: 0.5 }], screws: { size: 'M4', kind: 'through', depth: 2.5, at: [[-24.75, -5], [-24.75, 5], [24.75, -5], [24.75, 5]] } }),
  },
  {
    id: 'stepper-28byj-48',
    name: '28BYJ-48 geared stepper',
    category: 'Motors',
    summary: 'Small 5 V stepper with a 1:64 gearbox: 2048 steps a turn, up to about 15 rpm, 0.034 N·m. Ø28 × 19 mm can, flatted Ø5 mm shaft 8 mm off centre, 2 × Ø4.2 mm holes 35 mm apart. 34 g.',
    origin: 'centre of the back of the can, shaft along +Z at x = 8',
    build(doc) {
      const shaft = combine(doc, 'intersect', cyl(doc, 'Round shaft', 5, 18, 10.5, 8, 0), [part(doc, 'box', { name: 'Shaft flats', params: { width: 6, depth: 3, height: 12 }, at: [8, 0, 23.5] })], 'Shaft');
      const ears = cut(doc, part(doc, 'slot', { name: 'Ears', params: { length: 42, width: 7, height: 0.9 }, at: [0, 0, 18.4] }), [join(doc, 'Holes', [-17.5, 17.5].map((x, i) => cyl(doc, `Hole ${i + 1}`, 4.2, 17, 3, x, 0)))], 'Ears with holes');
      return finish(doc, join(doc, 'Motor', [cyl(doc, 'Can', 28, 0, 18.9), ears, cyl(doc, 'Boss', 9, 18.5, 1.9, 8, 0), block(doc, 'Wire cover', -17, -11, -7.3, 7.3, 1, 18), rotor(doc, shaft)]), '28BYJ-48 stepper', { material: 'steel_1018', color: '#b9bfc5' });
    },
    mass: () => 0.034,
    behaviour: () => ({ kind: 'stepper', volts: 5, amps: 0.1, ohms: 50, stepsPerRev: 2048, cornerRpmPerVolt: 2, holdingTorque: 0.034, axis: { at: [8, 0, 0], dir: [0, 0, 1] }, terminals: [[-17, 3, 10], [-17, -3, 10]] }),
    mount: () => ({ face: 18.9, into: 1, pass: [{ at: [8, 0], d: 9.4 }], shaft: { at: [8, 0], d: 5, tip: 28.5 }, screws: { size: 'M4', kind: 'through', depth: 0.9, at: [[-17.5, 0], [17.5, 0]] } }),
  },
];
