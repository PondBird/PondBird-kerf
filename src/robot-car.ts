/** A robot car from parts you can buy: its circuit board, its code, and a chassis that drives because the code runs its motors. */
import { layOutBench } from './circuit/model';
import { placeCircuit } from './circuit/placed';
import { footprint, makePcb } from './circuit/pcb';
import { turned } from './circuit/parts';
import { STARTERS } from './circuit/starters';
import { addPart, createDoc, getNode } from './core/doc';
import { insertComponent } from './core/components';
import { addJointsTo } from './core/jointing';
import { GeometryEngine } from './core/kernel';
import type { Doc, Vec3 } from './core/types';

/** Its own numbers, mm: x to its right as seen from behind, front toward −Y. */
const PLATE = { w: 78, l: 196, z: 43.75, t: 3 }, AXLE = -28, LEGS = 8;

export function robotCarDoc(): Doc {
  const doc = createDoc('Robot car'), engine = new GeometryEngine();
  const c = STARTERS.find((s) => s.id === 'avoider')!.make()[0];
  c.name = 'Robot car'; layOutBench(c, true); makePcb(c); doc.circuits = [c];

  // ---- the chassis: a plate with the motors under it, a wheel on each, and a ball at the back
  const add = (name: string, id: string, o: Record<string, string>, position: Vec3, rotation: Vec3 = [0, 0, 0]) => insertComponent(doc, id, o, { name, position, rotation });
  const motors = [-1, 1].map((s) => add(s < 0 ? 'Left motor' : 'Right motor', 'tt-gear-motor', {}, [s * 28, AXLE, PLATE.z - 11.25], [0, 0, -90]));
  const wheels = [-1, 1].map((s) => add(s < 0 ? 'Left wheel' : 'Right wheel', 'tt-wheel', {}, [s * 52, AXLE, PLATE.z - 11.25], [0, 0, -90]));
  const plate = addPart(doc, { shape: 'box', name: 'Chassis plate', params: { width: PLATE.w, depth: PLATE.l, height: PLATE.t, corner_radius: 10 }, position: [0, 0, PLATE.z + PLATE.t / 2], material: 'abs', color: '#2f3640' });
  // a post brings the ball down to the ground
  const post = addPart(doc, { shape: 'box', name: 'Caster block', params: { width: 38, depth: 14, height: PLATE.z - 20 }, position: [0, 84, 20 + (PLATE.z - 20) / 2], material: 'pla', color: '#4a5260' });
  const caster = add('Ball caster', 'ball-caster', { height: '20' }, [0, 84, 20]);

  // ---- its circuit, on the plate: the board on four legs with the sensor to the front, the battery behind it
  placeCircuit(doc, engine, c.id, 'board', { M1: motors[0], M2: motors[1] });
  const pcb = c.pcb!, sensor = c.parts.find((p) => p.type === 'ultrasonic')!, looks = turned(footprint(c, sensor).faces ?? [0, -1], pcb.places[sensor.ref].turn);
  const turn = Math.round(((Math.atan2(-1, 0) - Math.atan2(looks[1], looks[0])) * 180) / Math.PI), quarter = Math.abs(turn % 180) === 90;
  const board = getNode(doc, c.placed!.body), long = quarter ? pcb.width : pcb.height, middle = -PLATE.l / 2 + long / 2 + 1, top = PLATE.z + PLATE.t;
  board.position = [0, middle, top + LEGS]; board.rotation = [0, 0, turn];
  const rad = (turn * Math.PI) / 180, legs = pcb.holes.map((h, i) => {
    const x = h.at[0] * Math.cos(rad) - h.at[1] * Math.sin(rad), y = h.at[0] * Math.sin(rad) + h.at[1] * Math.cos(rad) + middle;
    return addPart(doc, { shape: 'cylinder', name: `Board leg ${i + 1}`, params: { diameter: 5.5, height: LEGS }, position: [x, y, top + LEGS / 2], material: 'nylon_pa12', color: '#e8eaec' });
  });
  const battery = getNode(doc, c.parts.find((p) => p.type === 'battery')!.body!);
  battery.position = [0, middle + long / 2 + 46, top]; battery.rotation = [0, 0, 90];

  const { errors } = addJointsTo(doc, engine, [
    ...wheels.map((w, i) => ({ part: w, turns_on: motors[i], toward: '-y' as const })),
    { parts: [...motors, post, caster, ...legs, board.id, battery.id], fixed_to: plate },
  ] as never, false);
  if (errors.length) throw new Error(errors.join('; '));
  return doc;
}
