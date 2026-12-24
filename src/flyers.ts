import { insertComponent } from './core/components';
import { addPart, combine, createDoc, getNode } from './core/doc';
import { addJointsTo } from './core/jointing';
import { GeometryEngine } from './core/kernel';
import type { Doc, JointSpec, Vec2, Vec3 } from './core/types';

const at = (v: number) => Number(v.toFixed(3));

/**
 * A 450 mm quadcopter from parts you can buy: four 2212 motors on 10 inch
 * propellers, a flight controller and a 3S pack, on arms that can be printed
 * or cut. In Simulate it takes off and hovers, and is flown with the keys.
 */
export function quadcopterDoc(): Doc {
  const doc = createDoc('Quadcopter');
  const R = 225, LOW = 60, ARM = LOW + 2, DECK = ARM + 8;
  const plate = (name: string, size: number, z: number) => addPart(doc, { shape: 'box', name, params: { width: size, depth: size, height: 2, corner_radius: 22 }, position: [0, 0, z + 1], material: 'polycarbonate', color: '#2a2e33' });
  const bottom = plate('Bottom plate', 128, LOW), top = plate('Top plate', 112, DECK);
  const turning: JointSpec[] = [];
  const holesIn = new Map<string, string[]>([[bottom, []], [top, []]]);
  const spots = [45, 135, 225, 315].map((deg) => ({ deg, c: Math.cos((deg * Math.PI) / 180), s: Math.sin((deg * Math.PI) / 180) }));
  const drill = (x: number, y: number, z0: number, z1: number, d: number) => addPart(doc, { shape: 'cylinder', name: `Ø${d} hole`, params: { diameter: d, height: z1 - z0 }, position: [at(x), at(y), (z0 + z1) / 2] });
  // the arms, wide where they are clamped and round under the motor
  const pad: Vec2[] = Array.from({ length: 13 }, (_, i) => { const a = -1.15 + (2.3 * i) / 12; return [at(R + 17 * Math.cos(a)), at(17 * Math.sin(a))] as Vec2; });
  const outline: Vec2[] = [[24, -17], [70, -17], ...pad, [70, 17], [24, 17]];
  const holes: Vec2[][] = [[[82, -9], [128, -7], [82, 7.5]], [[90, 9.5], [136, 7.5], [136, -5.5]], [[146, -6.5], [190, -7], [146, 6]], [[154, 7.5], [196, 7.5], [196, -5]]];
  const bolts: Vec2[] = [[36, 0], [50, 0]];
  const mount: Vec2[] = [[R - 8, 0], [R + 8, 0], [R, -9.5], [R, 9.5]];
  for (const [i, { deg, c, s }] of spots.entries()) {
    const front = s < 0;
    const place = ([x, y]: Vec2): Vec2 => [x * c - y * s, x * s + y * c];
    const arm = addPart(doc, { shape: 'extrude', name: `Arm ${i + 1}`, params: { points: outline, holes, height: 8 }, position: [0, 0, ARM + 4], rotation: [0, 0, deg], material: 'nylon_pa12', color: front ? '#c8452f' : '#e8e6e0' });
    combine(doc, 'subtract', arm, [...bolts, ...mount].map((p) => { const [x, y] = place(p); return drill(x, y, ARM - 1, DECK + 1, 3.4); }), `Arm ${i + 1}`);
    const [lx, ly] = place([176, 0]);
    addPart(doc, { shape: 'cone', name: `Leg ${i + 1}`, params: { bottom_diameter: 9, top_diameter: 15, height: ARM }, position: [at(lx), at(ly), ARM / 2], material: 'nylon_pa12', color: '#3a3f45' });
    const mx = at(R * c), my = at(R * s), z = DECK + 26;
    // neighbours turn opposite ways, so nothing turns the drone round
    const way = i % 2 ? 'clockwise' : 'anticlockwise';
    const motor = insertComponent(doc, 'brushless-motor', { size: '2212, 920 KV' }, { position: [mx, my, DECK], rotation: [0, 0, deg] });
    getNode(doc, motor).name = `Motor ${i + 1}`;
    const prop = insertComponent(doc, 'propeller', { size: '10 × 4.5 in', turns: way }, { position: [mx, my, z], rotation: [0, 0, deg + 90] });
    getNode(doc, prop).name = `Propeller ${i + 1}`;
    getNode(doc, prop).color = front ? '#d9792b' : '#2f343a';
    const nut = insertComponent(doc, 'hex-nut', { size: 'M6' }, { position: [mx, my, z + 7 + 2.6] });
    getNode(doc, nut).name = `Propeller nut ${i + 1}`;
    turning.push({ part: [prop, nut], name: `Propeller ${i + 1}`, turns_on: motor, axis: 'z', at: [mx, my, z] });
    for (const p of mount) { const [x, y] = place(p); insertComponent(doc, 'socket-head-screw', { size: 'M3', length: '12' }, { position: [at(x), at(y), ARM], rotation: [180, 0, 0] }); }
    for (const p of bolts) {
      const [x, y] = place(p);
      for (const [body, z0] of [[bottom, LOW], [top, DECK]] as const) holesIn.get(body)!.push(drill(x, y, z0 - 1, z0 + 3, 3.4));
      insertComponent(doc, 'socket-head-screw', { size: 'M3', length: '16' }, { position: [at(x), at(y), DECK + 2] });
      insertComponent(doc, 'hex-nut', { size: 'M3' }, { position: [at(x), at(y), LOW - 1.2] });
    }
  }
  for (const x of [-15.25, 15.25]) for (const y of [-15.25, 15.25]) holesIn.get(top)!.push(drill(x, y, DECK - 1, DECK + 3, 3.4));
  for (const [body, name] of [[bottom, 'Bottom plate'], [top, 'Top plate']] as const) combine(doc, 'subtract', body, holesIn.get(body)!, name);
  insertComponent(doc, 'flight-controller', {}, { position: [0, 0, DECK + 2] });
  addPart(doc, { shape: 'box', name: 'Hook-and-loop pad', params: { width: 26, depth: 90, height: 2 }, position: [0, 0, LOW - 1], material: 'nylon_pa12', color: '#1f2225' });
  insertComponent(doc, 'lipo-battery', { pack: '3S 2200 mAh' }, { position: [0, 0, LOW - 2 - 25] });
  const { errors } = addJointsTo(doc, new GeometryEngine(), turning, true);
  if (errors.length) throw new Error(errors.join('; '));
  doc.physics = { gravity: 9.81, floor: true, speed: 1, bodies: {} };
  return doc;
}

/**
 * An airboat: a hollow hull that floats, pushed by a propeller in the air
 * behind it and steered by a rudder in its wash. Opens on the water.
 */
export function airboatDoc(): Doc {
  const doc = createDoc('Airboat');
  // from above: a blunt stern at +Y and a pointed bow at −Y
  const plan = (k: number, bow: number): Vec2[] => {
    const w = 105 * k, out: Vec2[] = [[-w, 200 * k], [-w, -60]];
    for (let i = 1; i < 12; i++) { const a = (Math.PI * i) / 12; out.push([at(-w * Math.cos(a)), at(-60 - (bow - 60) * Math.sin(a) ** 0.85)]); }
    return [...out, [w, -60], [w, 200 * k]].reverse() as Vec2[];
  };
  const hull = addPart(doc, { shape: 'loft', name: 'Hull', params: { profiles: [{ z: 0, points: plan(0.8, 170) }, { z: 22, points: plan(0.93, 205) }, { z: 62, points: plan(1, 240) }], smooth: false, wall: 3, open_top: true }, position: [0, 0, 0], material: 'abs', color: '#d23f31' });
  const deck = (name: string, size: Vec3, p: Vec3, color: string, rotation: Vec3 = [0, 0, 0], material = 'abs') => addPart(doc, { shape: 'box', name, params: { width: size[0], depth: size[1], height: size[2] }, position: p, rotation, material, color });
  // what carries the motor: two legs from the floor and a plate the motor's four screws go through
  for (const k of [-1, 1]) deck('Motor leg', [10, 26, 146], [k * 17, 108, 76], '#f0ede6');
  const face = deck('Motor plate', [44, 6, 44], [0, 98, 158], '#f0ede6');
  const holes = [[-8, 0], [8, 0], [0, -9.5], [0, 9.5]].map(([x, z]) => addPart(doc, { shape: 'cylinder', name: 'Ø3.4 hole', params: { diameter: 3.4, height: 10 }, position: [x, 98, 158 + z], rotation: [90, 0, 0] }));
  combine(doc, 'subtract', face, holes, 'Motor plate');
  const motor = insertComponent(doc, 'brushless-motor', { size: '2212, 920 KV' }, { position: [0, 95, 158], rotation: [90, 0, 0] });
  const prop = insertComponent(doc, 'propeller', { size: '8 × 4.5 in', turns: 'anticlockwise' }, { position: [0, 69, 158], rotation: [90, 0, 0] });
  const nut = insertComponent(doc, 'hex-nut', { size: 'M6' }, { position: [0, 59.4, 158], rotation: [90, 0, 0] });
  // fins under the stern keep it going straight
  for (const k of [-1, 1]) deck('Fin', [3, 120, 34], [k * 60, 130, -15], '#2f3a44');
  // the rudder behind it, on a pin through two brackets
  deck('Rudder bracket', [12, 46, 6], [0, 141, 224], '#f0ede6');
  deck('Servo bracket', [14, 50, 6], [0, 143, 72], '#f0ede6');
  deck('Rudder post', [12, 8, 158], [0, 122, 148], '#f0ede6');
  // the servo stands under the rudder, its shaft in the bottom of it
  getNode(doc, insertComponent(doc, 'sg90-servo', { horn: 'None' }, { position: [0, 152.5, 75], rotation: [0, 0, 90] })).name = 'Rudder servo';
  const rudder = deck('Rudder', [4, 80, 110], [0, 194, 158], '#2f3a44');
  // off the middle, against the twist of the propeller
  insertComponent(doc, 'lipo-battery', { pack: '3S 2200 mAh' }, { position: [14, -70, 3] });
  deck('Radio and speed controller', [36, 52, 16], [0, 30, 11], '#2b2e31');
  const { errors } = addJointsTo(doc, new GeometryEngine(), [
    { part: rudder, name: 'Rudder', turns_on: hull, axis: 'z', at: [0, 158, 158], steer: 11 },
    { part: [prop, nut], name: 'Propeller', turns_on: motor, axis: [0, -1, 0], at: [0, 69, 158] },
  ], true);
  if (errors.length) throw new Error(errors.join('; '));
  doc.physics = { gravity: 9.81, floor: true, speed: 1, bodies: {}, environment: 'water' };
  return doc;
}
