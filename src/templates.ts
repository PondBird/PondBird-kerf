import { addPart, combine, createDoc, createPattern } from './core/doc';
import { insertComponent } from './core/components';
import { buildBelt } from './core/build';
import { GeometryEngine } from './core/kernel';
import { buildProgram } from './core/program';
import type { Doc } from './core/types';
import { airboatDoc, quadcopterDoc } from './flyers';
import { KART } from './kart';
import { robotCarDoc } from './robot-car';

/**
 * NEMA 17 stepper motor mount: a base plate with adjustment slots, an upright
 * with the motor pilot bore and screw pattern, and two gussets. The stress test
 * fixes the underside and pulls the motor face forward like a tensioned belt.
 */
export function exampleDoc(): Doc {
  const doc = createDoc('NEMA 17 motor mount');
  const material = 'aluminum_6061';
  const base = addPart(doc, { shape: 'box', name: 'Base plate', params: { width: 80, depth: 60, height: 6, corner_radius: 4 }, position: [0, 0, 3], material });
  const upright = addPart(doc, { shape: 'box', name: 'Upright', params: { width: 60, depth: 6, height: 60 }, position: [0, 27, 36], material });
  const gusset = (x: number, name: string) => addPart(doc, {
    shape: 'extrude', name, params: { points: [[0, 0], [22, 0], [0, 22]], height: 6 }, position: [x, 24, 6], rotation: [90, -90, 0], material,
  });
  const g1 = gusset(-27, 'Left gusset');
  const g2 = gusset(27, 'Right gusset');
  const body = combine(doc, 'union', base, [upright, g1, g2], 'Bracket');

  const bore = addPart(doc, { shape: 'cylinder', name: 'Pilot bore', params: { diameter: 23, height: 8 }, position: [0, 27, 36], rotation: [90, 0, 0] });
  const screw = addPart(doc, { shape: 'hole', name: 'M3 motor screw', params: { size: 'M3', fit: 'normal', depth: 8 }, position: [-15.5, 27, 20.5], rotation: [90, 0, 0] });
  const screws = createPattern(doc, [screw], { type: 'linear', count: 2, step: [31, 0, 0], count2: 2, step2: [0, 0, 31] }, undefined, 'Motor screw pattern');
  const slot = addPart(doc, { shape: 'slot', name: 'Mounting slot', params: { length: 16, width: 5.5, height: 8 }, position: [28, -12, 3], rotation: [0, 0, 90] });
  const slots = createPattern(doc, [slot], { type: 'mirror', plane: 'yz' }, [0, 0, 0], 'Mounting slots');
  combine(doc, 'subtract', body, [bore, screws, slots], 'Motor mount');

  const mount = doc.order[0];
  doc.sim = {
    body: mount,
    // body frame origin is at world z = 3, so the underside (world z = 0) is local z = -3
    fixed: [{ normal: [0, 0, -1], offset: 3 }],
    // the motor face of the upright at world y = 24
    loads: [{ face: { normal: [0, -1, 0], offset: -24 }, force: [0, -200, 0] }],
    resolution: 'medium',
  };
  return doc;
}

/**
 * Wall shelf bracket: a plate screwed to the wall, an arm the shelf rests on and a
 * gusset between them. The stress test fixes the wall face and puts 150 N (about
 * 15 kg) on the arm.
 */
export function shelfBracketDoc(): Doc {
  const doc = createDoc('Wall shelf bracket');
  const material = 'aluminum_6061';
  // the wall is the plane y = 0; the plate stands against it and rises above the arm
  const plate = addPart(doc, { shape: 'box', name: 'Wall plate', params: { width: 40, depth: 5, height: 90 }, position: [0, 2.5, 45], material });
  // the arm starts inside the plate so its rounded back corners are buried
  const arm = addPart(doc, { shape: 'box', name: 'Shelf arm', params: { width: 40, depth: 103, height: 5, corner_radius: 3 }, position: [0, 53.5, 72.5], material });
  const gusset = addPart(doc, {
    shape: 'extrude', name: 'Gusset', params: { points: [[0, 0], [60, 0], [0, 60]], height: 5 }, position: [0, 5, 70], rotation: [-90, -90, 0], material,
  });
  const body = combine(doc, 'union', plate, [arm, gusset], 'Bracket');

  const wallScrew = addPart(doc, { shape: 'hole', name: 'Wall screw', params: { size: 'M5', fit: 'normal', head: 'countersink', depth: 7 }, position: [-12, 2.5, 30], rotation: [90, 0, 0] });
  const wallScrews = createPattern(doc, [wallScrew], { type: 'mirror', plane: 'yz' }, [0, 0, 0], 'Wall screws');
  const shelfScrew = addPart(doc, { shape: 'hole', name: 'Shelf screw', params: { size: 'M4', fit: 'normal', depth: 7 }, position: [-12, 80, 72.5] });
  const shelfScrews = createPattern(doc, [shelfScrew], { type: 'mirror', plane: 'yz' }, [0, 0, 0], 'Shelf screws');
  combine(doc, 'subtract', body, [wallScrews, shelfScrews], 'Shelf bracket');

  doc.sim = {
    body: doc.order[0],
    // the body frame is the wall plate's, centred at world (0, 2.5, 45)
    fixed: [{ normal: [0, -1, 0], offset: 2.5 }], // back face, against the wall (world y = 0)
    loads: [{ face: { normal: [0, 0, 1], offset: 30 }, force: [0, 0, -150] }], // top of the arm (world z = 75)
    resolution: 'medium',
  };
  return doc;
}

/** A 2:1 reduction: module 1.5 spur gears with 20 and 40 teeth, meshed at their centre distance. */
export function gearPairDoc(): Doc {
  const doc = createDoc('Spur gear pair 2:1');
  const m = 1.5, z1 = 20, z2 = 40;
  const centre = (m * (z1 + z2)) / 2; // 45 mm
  addPart(doc, { shape: 'gear', name: 'Pinion (20 teeth)', params: { module: m, teeth: z1, thickness: 10, bore_diameter: 8 }, position: [0, 0, 5], material: 'steel_1018' });
  // teeth sit at multiples of 360/z from +X; turning the wheel half a tooth puts a gap opposite the pinion's tooth
  addPart(doc, { shape: 'gear', name: 'Wheel (40 teeth)', params: { module: m, teeth: z2, thickness: 10, bore_diameter: 12 }, position: [centre, 0, 5], rotation: [0, 0, 180 / z2], material: 'steel_1018' });
  return doc;
}

/**
 * A 130 motor on two AA cells turning a 12:36 gear pair, with a pointer on the
 * big gear. Made to show Run mode: the motor is wired to the battery pack.
 */
export function gearDriveDoc(): Doc {
  const doc = createDoc('Battery gear drive');
  addPart(doc, { shape: 'box', name: 'Base plate', params: { width: 110, depth: 60, height: 4, corner_radius: 4 }, position: [0, 0, 2], material: 'pla' });
  // motor standing on the plate, shaft up: the mounting face is 26.5 mm above its rear boss
  const motor = insertComponent(doc, 'dc-motor-130', {}, { position: [-10, 0, 30.5] });
  addPart(doc, { shape: 'gear', name: 'Pinion (12 teeth)', params: { module: 1, teeth: 12, thickness: 6, bore_diameter: 2 }, position: [-10, 0, 36.5], material: 'pla' });
  // the big gear, half a tooth round so its gaps meet the pinion's teeth, with a pointer joined on top
  const wheel = addPart(doc, { shape: 'gear', name: 'Wheel (36 teeth)', params: { module: 1, teeth: 36, thickness: 6, bore_diameter: 4 }, position: [14, 0, 36.5], rotation: [0, 0, 5], material: 'pla' });
  const pointer = addPart(doc, { shape: 'box', name: 'Pointer', params: { width: 24, depth: 5, height: 3, corner_radius: 2 }, position: [25, 0, 41], material: 'pla' });
  combine(doc, 'union', wheel, [pointer], 'Output wheel');
  addPart(doc, { shape: 'cylinder', name: 'Axle', params: { diameter: 4, height: 35.5 }, position: [14, 0, 21.75], material: 'steel_1018' });
  // two AA cells side by side make a 3 V pack
  const cell = insertComponent(doc, 'battery', { type: 'AA' }, { position: [-42, -7.25, 4] });
  insertComponent(doc, 'battery', { type: 'AA' }, { position: [-42, 7.25, 4] });
  doc.run = { drives: { [motor]: { power: cell } }, loads: {} };
  return doc;
}

/**
 * A small belt conveyor: a 100 rpm gear motor turns one roller, the belt turns
 * the other, and two parcels (set loose in Simulate) ride along the top.
 */
export function beltConveyorDoc(): Doc {
  const doc = createDoc('Belt conveyor');
  addPart(doc, { shape: 'box', name: 'Base plate', params: { width: 300, depth: 90, height: 6, corner_radius: 6 }, position: [100, 0, 3], material: 'pla' });
  // side plates either side of the rollers; the near one has a hole for the motor's shaft
  const near = addPart(doc, { shape: 'box', name: 'Side plate', params: { width: 260, depth: 4, height: 44 }, position: [100, 27, 28], material: 'pla' });
  const shaftHole = addPart(doc, { shape: 'cylinder', name: 'Shaft hole', params: { diameter: 4.5, height: 10 }, position: [0, 27, 40], rotation: [90, 0, 0] });
  combine(doc, 'subtract', near, [shaftHole], 'Near side');
  addPart(doc, { shape: 'box', name: 'Far side', params: { width: 260, depth: 4, height: 44 }, position: [100, -27, 28], material: 'pla' });
  // rollers 200 mm apart, axles along Y 40 mm up; the drive roller's axle is the motor shaft on the near side
  const drive = addPart(doc, { shape: 'cylinder', name: 'Drive roller', params: { diameter: 30, height: 40 }, position: [0, 0, 40], rotation: [90, 0, 0], material: 'pla' });
  addPart(doc, { shape: 'cylinder', name: 'Drive axle', params: { diameter: 6, height: 14 }, position: [0, -25, 40], rotation: [90, 0, 0], material: 'steel_1018' });
  const idler = addPart(doc, { shape: 'cylinder', name: 'Idler roller', params: { diameter: 30, height: 40 }, position: [200, 0, 40], rotation: [90, 0, 0], material: 'pla' });
  addPart(doc, { shape: 'cylinder', name: 'Idler axle', params: { diameter: 6, height: 64 }, position: [200, 0, 40], rotation: [90, 0, 0], material: 'steel_1018' });
  // the gear motor's face against the near side, its shaft through the hole and 1 mm into the drive roller
  const motor = insertComponent(doc, 'n20-gear-motor', { speed: '100' }, { position: [0, 29, 40], rotation: [90, 0, 0] });
  buildBelt(doc, { bodies: [drive, idler], name: 'Belt' });
  // four AA cells side by side between the side plates, for its 6 V
  for (let k = 0; k < 4; k++) insertComponent(doc, 'battery', { type: 'AA' }, { position: [100 + 14.5 * (k - 1.5), k % 2 ? 24.75 : -24.75, 13.25], rotation: [k % 2 ? 90 : -90, 0, 0] });
  // parcels just above the belt's top run (57 mm up)
  const a = addPart(doc, { shape: 'box', name: 'Parcel 1', params: { width: 30, depth: 30, height: 20 }, position: [30, 0, 68], material: 'pla', color: '#c8a26b' });
  const b = addPart(doc, { shape: 'box', name: 'Parcel 2', params: { width: 24, depth: 24, height: 24 }, position: [100, 0, 70], material: 'pla', color: '#b98d52' });
  // run the belt toward the idler end
  doc.run = { drives: { [motor]: { reverse: true } }, loads: {} };
  doc.physics = { gravity: 9.81, floor: true, speed: 1, bodies: { [a]: { hold: 'loose' }, [b]: { hold: 'loose' } } };
  return doc;
}

/**
 * A model car to drive with the arrow keys in Simulate. Under the body is what
 * makes it go: a gear motor for each back wheel, four AA cells, a servo that
 * steers the front pair, and a board to switch them.
 */
export function modelCarDoc(): Doc {
  const doc = createDoc('Model car');
  const wheel = (ref: string, name: string, y: string, bore: number) => ({
    ref, name, mirror: 'x', at: ['W/2-15', y, 'R'], parts: [
      { ref: 'tyre', name: 'Tyre', shape: 'cylinder', diameter: '2*R', axis: 'x', span: [-14, 14], edge_radius: 5, color: '#22252a', material: 'rubber' },
      { ref: 'rim', name: 'Rim', shape: 'cylinder', diameter: '1.25*R', axis: 'x', span: [-15, 15.5], color: '#c3c9d1', add: [{ shape: 'cylinder', diameter: 10, axis: 'x', span: [-18, -14] }], cut: [{ shape: 'cylinder', diameter: bore, axis: 'x', span: [-18.2, -8] }] },
      { ref: 'spoke', name: 'Spoke', shape: 'box', size: [2, 6, '1.1*R'], at: [15.8, 0, 0], repeat: 3, turn: ['i*60', 0, 0], color: '#4a5260' },
    ],
  });
  const arch = (y: string) => ({ shape: 'cylinder', diameter: '2*R+16', axis: 'x', span: ['W/2-34', 'W/2+10'], at: [0, y, 'R+1'], mirror: 'x' });
  const { errors } = buildProgram(doc, new GeometryEngine(), 'Model car', {
    vars: { L: 420, W: 180, R: 34, axle: 130 },
    parts: [
      { ref: 'body', name: 'Body', shape: 'extrude', plane: 'right', points: [[-206, 28], [206, 28], [210, 60], [204, 92], [120, 98], [72, 142], [-22, 142], [-78, 98], [-196, 84], [-210, 60]], corner_radius: 9, span: ['-W/2', 'W/2'], edge_radius: 7, color: '#d8372f', material: 'abs', weighs: 0.6, cut: [arch('-axle'), arch('axle'), { shape: 'box', from: [-53, -178, 20], to: [53, 178, 78] }, { shape: 'cylinder', diameter: 5, axis: 'x', span: [52, 56.5], at: [0, 'axle', 'R'], mirror: 'x' }] },
      { ref: 'screen', name: 'Windscreen', shape: 'inlay', on: 'body', side: 'front', points: [[-66, 102], [66, 102], [58, 135], [-58, 135]], raise: 1.5, material: 'glass_tinted' },
      { ref: 'side', name: 'Side window', shape: 'inlay', on: 'body', side: 'right', points: [[-58, 104], [92, 104], [62, 133], [-24, 133]], raise: 1.5, material: 'glass_tinted', mirror: 'x' },
      { ref: 'lamp', name: 'Headlamp', shape: 'cylinder', diameter: 20, axis: 'y', span: [-212, -196], at: [62, 0, 66], mirror: 'x', color: '#f6e9a8' },
      { ref: 'tail', name: 'Tail lamp', shape: 'box', size: [36, 8, 12], at: [58, 207, 72], mirror: 'x', color: '#8f1f1a' },
      { ref: 'bumper', name: 'Bumper', shape: 'box', size: [150, 12, 16], at: [0, '(2*j-1)*212', 38], repeat: { j: 2 }, edge_radius: 4, color: '#2a2f37' },
      wheel('front_wheel', 'Front wheel', '-axle', 4),
      wheel('rear_wheel', 'Rear wheel', 'axle', 3),
      { ref: 'chassis', name: 'Chassis plate', shape: 'box', from: [-52, -176, 26], to: [52, 176, 29], material: 'abs', color: '#2a2f37' },
      { ref: 'motor', name: 'Gear motor', component: 'n20-gear-motor', options: { speed: '300' }, at: [52, 'axle', 'R'], axis: 'x', mirror: 'x' },
      { ref: 'cell', name: 'AA cell', component: 'battery', options: { type: 'AA' }, at: [-25, '14.5*(j-1.5)', 36.25], axis: 'x', repeat: { j: 4 } },
      { ref: 'servo', name: 'Steering servo', component: 'sg90-servo', at: [0, '-axle+30', 29] },
      { ref: 'stub', name: 'Front axle', shape: 'cylinder', diameter: 4, axis: 'x', span: [50, 66], at: [0, '-axle', 'R'], mirror: 'x', material: 'steel' },
      { ref: 'board', name: 'Radio and motor driver', shape: 'box', size: [44, 34, 12], at: [0, 72, 35], color: '#1f5d3a' },
    ],
    joints: [
      { part: 'front_wheel', turns_on: 'body', steer: 28 },
      { part: 'rear_wheel', turns_on: 'body', toward: '-y' },
    ],
  } as unknown as Parameters<typeof buildProgram>[3]);
  if (errors.length) throw new Error(errors.join('; '));
  return doc;
}

/** A go-kart that drives because its engine turns its axle, by a chain. */
export function goKartDoc(): Doc {
  const doc = createDoc('Go-kart');
  const { errors } = buildProgram(doc, new GeometryEngine(), 'Go-kart', KART);
  if (errors.length) throw new Error(errors.join('; '));
  return doc;
}

export interface Template {
  id: string;
  name: string;
  summary: string;
  icon: 'box' | 'gear' | 'stress' | 'belt' | 'orbit' | 'propeller' | 'circuit';
  build: () => Doc;
}

export const TEMPLATES: Template[] = [
  { id: 'motor-mount', name: 'NEMA 17 motor mount', summary: 'Bracket with bore, screw pattern and slots. Stress test ready to run.', icon: 'stress', build: exampleDoc },
  { id: 'shelf-bracket', name: 'Wall shelf bracket', summary: 'L-bracket with a gusset and countersunk holes. Stress test ready to run.', icon: 'stress', build: shelfBracketDoc },
  { id: 'gear-drive', name: 'Battery gear drive', summary: 'A small DC motor on two AA cells turns a 12:36 gear pair. Open Run to watch it go.', icon: 'gear', build: gearDriveDoc },
  { id: 'belt-conveyor', name: 'Belt conveyor', summary: 'A gear motor drives a belt round two rollers. Open Simulate to watch it carry two parcels.', icon: 'belt', build: beltConveyorDoc },
  { id: 'model-car', name: 'Car you can drive', summary: 'Two gear motors on four AA cells turn the back wheels and a servo steers the front. Open Simulate and drive it with the arrow keys.', icon: 'orbit', build: modelCarDoc },
  { id: 'robot-car', name: 'Robot car with its own code', summary: 'A circuit board with an Arduino, a motor driver and a distance sensor drives two gear motors. Open Simulate: it runs its code and turns away from what is in front.', icon: 'circuit', build: robotCarDoc },
  { id: 'go-kart', name: 'Go-kart with an engine', summary: 'Built from parts you can buy: a 212 cc engine, clutch and chain turn the rear axle, 12 to 60 teeth. Open Simulate and drive it.', icon: 'orbit', build: goKartDoc },
  { id: 'quadcopter', name: 'Quadcopter drone', summary: 'Four brushless motors, 10 inch propellers and a flight controller. Open Simulate: it takes off, hovers, and you fly it.', icon: 'propeller', build: quadcopterDoc },
  { id: 'airboat', name: 'Airboat', summary: 'A hollow hull that floats, pushed by a propeller and steered by a rudder. Open Simulate and drive it on the water.', icon: 'propeller', build: airboatDoc },
  { id: 'gear-pair', name: 'Spur gear pair', summary: 'Module 1.5 gears, 20 and 40 teeth, meshed at 45 mm centres.', icon: 'gear', build: gearPairDoc },
];
