/**
 * Ready-made components: motors, bearings, fasteners, frame profiles, boards,
 * fans and batteries, at the sizes in their usual datasheets. Each one is built
 * from ordinary parts joined into one body, so its pieces stay editable in the
 * Parts list (a longer shaft, a different extrusion length...).
 *
 * Every component is built in its own frame (see `origin`) and then placed.
 * Internal details (windings, chips) are left out: the outside shape is what
 * matters for mounts, clearances and enclosures.
 */
import { Matrix4, Vector3 } from 'three';
import type { Doc, Vec2, Vec3 } from './types';
import { combine, composeMatrix, createDoc, createPattern, decompose, descendants, getNode, worldMatrix } from './doc';
import { pitchRadius } from './chain';
import { holeSpec } from './holes';
import { AIR_COMPONENTS } from './air-components';
import { DRIVE_COMPONENTS } from './drive-components';
import { CIRCUIT_COMPONENTS } from './circuit-components';
import { SCREW, SPRING } from './screw-spring';
import { STEEL, block, body, cut, cyl, finish, hexagon, join, part, rotor, round } from './component-kit';

export type ComponentCategory = 'Motors' | 'Drivetrain' | 'Bearings' | 'Couplings' | 'Fasteners' | 'Frame' | 'Electronics' | 'Power' | 'Flight';
export const COMPONENT_CATEGORIES: ComponentCategory[] = ['Motors', 'Drivetrain', 'Bearings', 'Couplings', 'Fasteners', 'Frame', 'Electronics', 'Power', 'Flight'];

export interface ComponentOption {
  key: string;
  label: string;
  values: string[];
  default: string;
  /** Sold cut to length: any number from one to the other will do, and `values` are the usual ones. */
  range?: [number, number];
  /** What the number counts, where that is not millimetres: '' for a plain number. */
  unit?: string;
}

/** What pushes, for a motor or engine: its hardest pull (N·m), its speed with nothing to turn, its power. */
export interface PowerSpec {
  torque: number;
  rpm: number;
  watts?: number;
  /** How far its speed drops, as a share of that, before it pulls with all it has: small for one with a governor. */
  droop?: number;
  /** Electric: the battery it is made for. */
  volts?: number;
  /** Which way its shaft turns about the way it points, for one that only turns one way. */
  turns?: 1 | -1;
  /** It cannot pull away from rest by itself. */
  needsClutch?: boolean;
}

/** How a component goes on a shaft, or the shaft it has: a diameter, along its turning axis through its origin, from one place to another. */
export interface FitSpec {
  bore?: number;
  shaft?: number;
  /** The size as it is sold: "1 in". */
  size: string;
  from: number;
  to: number;
  /** The shaft turns freely in it: a bearing. */
  turns?: boolean;
}

/** Bolts through a component's foot: where they are, and which way the plate under it lies on Z. */
export interface BoltSpec {
  size: string;
  /** Clearance hole. */
  d: number;
  at: Vec2[];
  face: number;
  into: 1 | -1;
}

/** A DC motor (or gear motor), described at its output shaft by datasheet values at its rated voltage. */
export interface DcSpec {
  kind: 'dc';
  volts: number;
  /** No-load speed at the rated voltage. */
  rpm: number;
  noLoadAmps: number;
  stallAmps: number;
  /** Stall torque in N·m at the output. Left out for a plain motor, where it follows from the other values. */
  stallTorque?: number;
}

/** A stepper motor on a current-limiting driver: it turns at the speed it is told, if it has the torque. */
export interface StepperSpec {
  kind: 'stepper';
  /** The usual supply voltage for the driver. */
  volts: number;
  holdingTorque: number;
  /** Rated current per phase, and the resistance of one phase. */
  amps: number;
  ohms: number;
  /** Speed (rpm per supply volt) above which the torque starts to fall away. */
  cornerRpmPerVolt: number;
  /** Full steps per turn of the output: 200 for a 1.8° motor, times any gearbox ratio. */
  stepsPerRev?: number;
}

/** A hobby servo: turns its output to an angle and holds it there. */
export interface ServoSpec {
  kind: 'servo';
  volts: number;
  minVolts: number;
  maxVolts: number;
  /** Output speed with no load at the rated voltage (0.1 s per 60° is 100 rpm). */
  rpm: number;
  stallTorque: number;
  noLoadAmps: number;
  stallAmps: number;
  idleAmps: number;
}

/** A fan: its speed follows the supply voltage. */
export interface FanSpec {
  kind: 'fan';
  volts: number;
  rpm: number;
  amps: number;
  /** Free air flow at the rated speed, m³/h. */
  airflow: number;
}

export interface BatterySpec {
  kind: 'battery';
  volts: number;
  /** Internal resistance: the voltage sags by this many volts per amp drawn. */
  ohms: number;
  mah: number;
  /** Current above which this cell sags badly and runs down fast. */
  maxAmps: number;
}

export type DriverSpec = DcSpec | StepperSpec | ServoSpec | FanSpec;

/**
 * How a sensor, switch, knob, light or board connects to the digital twin.
 * Points and directions are in the component's own frame, in mm.
 */
export type IoSpec =
  /** A microcontroller board that runs firmware. */
  | { kind: 'board'; mcu: 'atmega328p' }
  /** Measures the distance to the nearest surface in a cone. */
  | { kind: 'ultrasonic'; at: Vec3; dir: Vec3; min: number; max: number; beam: number }
  /** Closes when a part comes within `travel` mm of the lever's tip. */
  | { kind: 'switch'; tip: Vec3; travel: number }
  /** Closes while it is held down in the Run panel. */
  | { kind: 'button' }
  /** A knob turned in the Run panel: a voltage divider across 5 V. */
  | { kind: 'pot'; ohms: number }
  /** Lights up from its pin, brightness from the PWM duty. */
  | { kind: 'led'; color: string };

/** How a component behaves in Run mode. Points and directions are in the component's own frame. */
export type Behaviour =
  | (DriverSpec & { axis: { at: Vec3; dir: Vec3 }; terminals: [Vec3, Vec3] })
  | (BatterySpec & { terminals: [Vec3, Vec3] });

/**
 * How a component fastens to a plate. Everything is in the component's own
 * frame, and the face it rests on is square to its Z axis.
 */
export interface MountSpec {
  /** Height on Z of the face that rests on the plate (for boards on standoffs, the underside of the board). */
  face: number;
  /** Which way the plate lies from that face: +1 along +Z (a motor's shaft goes through it), -1 along -Z. */
  into: 1 | -1;
  /** Openings the plate needs for a boss, shaft, air flow or the body itself to pass through. */
  pass?: Array<{ at: Vec2; d: number } | { at: Vec2; w: number; h: number; r?: number }>;
  /** A pocket the component sits in, flush with the plate (bearings), with a smaller hole through the rest. */
  pocket?: { d: number; depth: number; through: number };
  screws?: {
    size: string;
    at: Vec2[];
    /**
     * tapped: threads in the component, screwed in from the far side of the plate (depth = thread depth).
     * through: a plain hole through a flange (depth = flange thickness), with a nut on the far side.
     * standoff: a board on hex standoffs (depth = standoff height, board = board thickness).
     */
    kind: 'tapped' | 'through' | 'standoff';
    depth: number;
    board?: number;
  };
  /** The output shaft, for couplings and gears: its centre, diameter and where its tip is on Z. */
  shaft?: { at: Vec2; d: number; tip: number };
  /** Said after mounting, for parts with no screw holes. */
  note?: string;
}

export interface ComponentDef {
  id: string;
  name: string;
  category: ComponentCategory;
  /** Key sizes, one or two sentences. */
  summary: string;
  /** Where the component's origin is and which way it faces. */
  origin: string;
  options?: ComponentOption[];
  /** Builds the component at its own origin and returns the id of its top-level body. */
  build(doc: Doc, o: Record<string, string>): string;
  /** What it does when the design runs. */
  behaviour?(o: Record<string, string>): Behaviour;
  /** How it fastens to a plate, for Mount. */
  mount?(o: Record<string, string>): MountSpec;
  /** How it connects to a board's pins in the digital twin. */
  io?(o: Record<string, string>): IoSpec;
  /** Which of its own axes its shaft or bore runs along. */
  along?: 'x' | 'z';
  /** The same thing as separate bodies, each in its own colour, the main one first. */
  pieces?(doc: Doc, o: Record<string, string>): string[];
  /** What it weighs, kg, where that is not what its drawn shape would. */
  mass?(o: Record<string, string>): number;
  power?(o: Record<string, string>): PowerSpec;
  /** The teeth it has for a roller chain, about its own Z at its origin. */
  /** What it does at these sizes, in a sentence, for the person choosing them. */
  words?(o: Record<string, string>): string;
  sprocket?(o: Record<string, string>): { chain: string; teeth: number };
  fit?(o: Record<string, string>): FitSpec;
  bolts?(o: Record<string, string>): BoltSpec;
}

// ---------------------------------------------------------------------------
// Building helpers
// ---------------------------------------------------------------------------

const Z_AXIS = { at: [0, 0, 0] as Vec3, dir: [0, 0, 1] as Vec3 };
/** The + and - wire connections, either side of a point. */
const wires = (x: number, y: number, z: number, dx = 0, dy = 0): [Vec3, Vec3] => [[x + dx, y + dy, z], [x - dx, y - dy, z]];

/** Height of a conveyor belt's top surface above its base, mm. */
export const CONVEYOR_TOP = 60;
/** The conveyor component's rollers: diameter, the belt's thickness, and how high their axles are. mm. */
export const CONVEYOR_ROLLER = { diameter: 30, belt: 2, z: CONVEYOR_TOP - 2 - 30 / 2 };

/** A round shaft from z0 to z1 with a D-flat over its last `flatLength` mm, `across` mm across the flat. */
function dShaft(doc: Doc, d: number, z0: number, z1: number, across: number, flatLength: number): string {
  const shaft = cyl(doc, 'Round shaft', d, z0, z1 - z0);
  const depth = d - across;
  const flat = block(doc, 'Shaft flat', -d, d, d / 2 - depth, d, z1 - flatLength, z1 + 0.5);
  return rotor(doc, cut(doc, shaft, [flat], 'Shaft'));
}

/** Holes on the mounting face (z = 0), pointing into the body. */
function faceHoles(doc: Doc, size: string, fit: 'tap' | 'normal', depth: number, points: Vec2[], name: string): string {
  const ids = points.map(([x, y], i) => part(doc, 'hole', {
    name: `${size} hole ${i + 1}`, params: { size, fit, depth: depth + 0.5 }, at: [x, y, -(depth + 0.5) / 2 + 0.5],
  }));
  return ids.length > 1 ? combine(doc, 'union', ids[0], ids.slice(1), name) : ids[0];
}

/** Lens colours of LEDs; also the colour they glow. */
export const LED_COLORS: Record<string, string> = { Red: '#e5322b', Green: '#2fbf4a', Blue: '#2f6fe5', Yellow: '#f2c230', White: '#f4f4f0' };

// ---------------------------------------------------------------------------
// Motors
// ---------------------------------------------------------------------------

const MOTOR_ORIGIN = 'centre of the mounting face, shaft along +Z, body toward -Z';

function canMotor(doc: Doc, s: {
  name: string; can: number; length: number; flats?: number; boss: [number, number]; shaft: [number, number];
  rearBoss?: [number, number]; holes?: { size: string; depth: number; spacing: number };
}): string {
  const ids: string[] = [];
  const canPart = cyl(doc, 'Round can', s.can, -s.length, s.length);
  if (s.flats) {
    const keep = block(doc, 'Can flats', -s.can, s.can, -s.flats / 2, s.flats / 2, -s.length - 1, 1);
    ids.push(combine(doc, 'intersect', canPart, [keep], 'Can'));
  } else {
    ids.push(canPart);
  }
  ids.push(cyl(doc, 'Front bearing boss', s.boss[0], 0, s.boss[1]));
  ids.push(rotor(doc, cyl(doc, 'Shaft', s.shaft[0], -2, s.boss[1] + s.shaft[1] + 2)));
  if (s.rearBoss) ids.push(cyl(doc, 'Rear bearing boss', s.rearBoss[0], -s.length - s.rearBoss[1], s.rearBoss[1]));
  let id = join(doc, 'Motor body', ids);
  if (s.holes) {
    const h = s.holes.spacing / 2;
    const holes = faceHoles(doc, s.holes.size, 'tap', s.holes.depth, [[-h, 0], [h, 0]], `${s.holes.size} mounting holes`);
    id = cut(doc, id, [holes], s.name);
  }
  return finish(doc, id, s.name, STEEL);
}

/** Holding torque (N·m), rated amps per phase and ohms per phase, by body length. */
const NEMA_ELECTRICAL: Record<string, Record<string, [number, number, number]>> = {
  '17': { '34': [0.26, 1.3, 2.4], '40': [0.42, 1.7, 1.5], '48': [0.52, 1.7, 1.8], '60': [0.65, 2.0, 1.6] },
  '23': { '41': [0.55, 2.0, 1.1], '56': [1.26, 2.8, 0.9], '76': [1.89, 2.8, 1.13] },
};

const NEMA = {
  '17': { side: 42.3, corner: 4, pilot: [22, 2], shaft: 5, flat: 4.5, shaftLength: 24, holeSize: 'M3', fit: 'tap' as const, holeDepth: 4.5, pitch: 31, lengths: ['34', '40', '48', '60'], length: '40' },
  '23': { side: 56.4, corner: 5, pilot: [38.1, 1.6], shaft: 6.35, flat: 5.8, shaftLength: 20.6, holeSize: 'M5', fit: 'normal' as const, holeDepth: 5, pitch: 47.14, lengths: ['41', '56', '76'], length: '56' },
};

/**
 * Planetary gearheads made for each frame size: body diameter, pilot, output
 * shaft (diameter, across the flat, length), the tapped holes on the output face
 * (size, depth, pitch circle), length by number of stages, and the rated output
 * torque by number of stages.
 */
const GEARHEADS = {
  '17': {
    d: 36, pilot: [22, 2], shaft: 8, flat: 7.5, shaftLength: 20, holeSize: 'M4', holeDepth: 6, pcd: 28,
    ratios: { '5.18:1': [5.18, 1], '13.73:1': [13.73, 2], '26.85:1': [26.85, 2], '51:1': [51, 3] } as Record<string, [number, number]>,
    length: [0, 30, 40, 50], rated: [0, 3, 4, 5],
  },
  '23': {
    d: 56, pilot: [40, 2], shaft: 14, flat: 13, shaftLength: 25, holeSize: 'M5', holeDepth: 10, pcd: 50,
    ratios: { '5:1': [5, 1], '10:1': [10, 1], '20:1': [20, 2], '50:1': [50, 2] } as Record<string, [number, number]>,
    length: [0, 45, 62], rated: [0, 12, 20],
  },
};

/** Gearhead efficiency: about 90 % per stage. */
const stageEfficiency = (stages: number) => 0.9 ** stages;

function stepper(frame: '17' | '23'): ComponentDef {
  const f = NEMA[frame];
  const gh = GEARHEADS[frame];
  const gearOf = (o: Record<string, string>) => {
    const g = gh.ratios[o.gearbox];
    return g ? { ratio: g[0], stages: g[1], length: gh.length[g[1]], rated: gh.rated[g[1]] } : null;
  };
  const corners = (pitch: number): Vec2[] => {
    const p = round(pitch / 2);
    return [[-p, -p], [p, -p], [p, p], [-p, p]];
  };
  /** Four holes on a pitch circle, at 45° to the axes. */
  const onCircle = (pcd: number): Vec2[] => corners(pcd / Math.SQRT2);
  return {
    id: `nema-${frame}`,
    name: `NEMA ${frame} stepper motor`,
    category: 'Motors',
    summary: frame === '17'
      ? '42.3 mm square, Ø22 mm pilot, Ø5 mm D-shaft 24 mm long, 4 × M3 tapped holes on a 31 mm square. About 280 g with a 40 mm body. Planetary gearbox options from 5.18:1 to 51:1 (Ø8 mm output shaft).'
      : '56.4 mm square, Ø38.1 mm pilot, Ø6.35 mm shaft 20.6 mm long, 4 × Ø5.5 holes on a 47.14 mm square. About 700 g with a 56 mm body. Planetary gearbox options from 5:1 to 50:1 (Ø14 mm output shaft).',
    origin: MOTOR_ORIGIN,
    options: [
      { key: 'length', label: 'Body length (mm)', values: f.lengths, default: f.length },
      { key: 'gearbox', label: 'Gearbox', values: ['None', ...Object.keys(gh.ratios)], default: 'None' },
    ],
    build(doc, o) {
      const L = Number(o.length);
      const g = gearOf(o);
      const back = g ? g.length : 0;
      const bodyPart = part(doc, 'box', { name: 'Body', params: { width: f.side, depth: f.side, height: L, corner_radius: f.corner }, at: [0, 0, -back - L / 2] });
      const pieces = [bodyPart];
      if (g) {
        // a square adapter on the motor face, the round gear housing, and the output shaft
        const adapter = part(doc, 'box', { name: 'Gearbox adapter', params: { width: f.side, depth: f.side, height: 6, corner_radius: f.corner }, at: [0, 0, -back + 3] });
        pieces.push(adapter, cyl(doc, 'Gear housing', gh.d, -back + 6, back - 6), cyl(doc, 'Output pilot', gh.pilot[0], 0, gh.pilot[1]));
        pieces.push(dShaft(doc, gh.shaft, -2, gh.shaftLength, gh.flat, gh.shaftLength - 3));
      } else {
        pieces.push(cyl(doc, 'Pilot boss', f.pilot[0], 0, f.pilot[1]), dShaft(doc, f.shaft, -2, f.shaftLength, f.flat, 15));
      }
      const name = `NEMA ${frame} stepper, ${L} mm${g ? `, ${o.gearbox} gearbox` : ''}`;
      const motor = join(doc, 'Motor body', pieces);
      const tools = [g
        ? faceHoles(doc, gh.holeSize, 'tap', gh.holeDepth, onCircle(gh.pcd), `${gh.holeSize} mounting holes`)
        : faceHoles(doc, f.holeSize, f.fit, f.holeDepth, corners(f.pitch), `${f.holeSize} mounting holes`)];
      if (frame === '23' && !g) {
        // the corners behind the flange are cut away, so screw heads or nuts fit there
        const reliefs = corners(f.pitch).map(([x, y], i) => cyl(doc, `Corner relief ${i + 1}`, 11, -L - 1, L + 1 - f.holeDepth, x, y));
        tools.push(combine(doc, 'union', reliefs[0], reliefs.slice(1), 'Corner reliefs'));
      }
      return finish(doc, cut(doc, motor, tools, name), name, { material: 'steel_1018', color: '#3b4046' });
    },
    behaviour(o) {
      const [hold, amps, ohms] = NEMA_ELECTRICAL[frame][o.length];
      const corner = frame === '17' ? 30 : 20;
      const g = gearOf(o);
      // a gearhead multiplies the torque (less its losses, up to its rating) and divides the speed
      const holdingTorque = g ? Number(Math.min(g.rated, hold * g.ratio * stageEfficiency(g.stages)).toFixed(3)) : hold;
      return {
        kind: 'stepper', volts: frame === '17' ? 12 : 24, holdingTorque, amps, ohms, stepsPerRev: Math.round(200 * (g?.ratio ?? 1)),
        cornerRpmPerVolt: g ? Number((corner / g.ratio).toFixed(3)) : corner,
        axis: Z_AXIS, terminals: wires(0, 0, -Number(o.length) - (g?.length ?? 0), 4),
      };
    },
    mount(o) {
      const g = gearOf(o);
      if (g) {
        return {
          face: 0, into: 1, pass: [{ at: [0, 0], d: gh.pilot[0] + 0.2 }],
          screws: { size: gh.holeSize, kind: 'tapped', depth: gh.holeDepth, at: onCircle(gh.pcd) },
          shaft: { at: [0, 0], d: gh.shaft, tip: gh.shaftLength },
        };
      }
      return {
        face: 0, into: 1, pass: [{ at: [0, 0], d: f.pilot[0] + 0.2 }],
        screws: { size: f.holeSize, kind: frame === '17' ? 'tapped' : 'through', depth: f.holeDepth, at: corners(f.pitch) },
        shaft: { at: [0, 0], d: f.shaft, tip: f.shaftLength },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// The catalogue
// ---------------------------------------------------------------------------

const BEARINGS: Record<string, [number, number, number]> = {
  '623': [3, 10, 4], '625': [5, 16, 5], '688': [8, 16, 5], '608': [8, 22, 7],
  '6000': [10, 26, 8], '6001': [12, 28, 8], '6200': [10, 30, 9], '6201': [12, 32, 10], '6202': [15, 35, 11], '6203': [17, 40, 12],
};

const METRIC = ['M1.6', 'M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8'];
/** Stock lengths of socket head screws, mm. */
export const SCREW_LENGTHS = [3, 4, 5, 6, 8, 10, 12, 14, 16, 20, 25, 30, 35, 40, 45, 50, 60];
/** ISO 4762 socket head: head diameter, head height, hex key size. */
export const SHCS: Record<string, [number, number, number]> = {
  'M1.6': [3, 1.6, 1.5], M2: [3.8, 2, 1.5], 'M2.5': [4.5, 2.5, 2], M3: [5.5, 3, 2.5], M4: [7, 4, 3], M5: [8.5, 5, 4], M6: [10, 6, 5], M8: [13, 8, 6],
};
/** ISO 4032 hex nut: across flats, height. */
export const NUTS: Record<string, [number, number]> = {
  'M1.6': [3.2, 1.3], M2: [4, 1.6], 'M2.5': [5, 2], M3: [5.5, 2.4], M4: [7, 3.2], M5: [8, 4.7], M6: [10, 5.2], M8: [13, 6.8],
};
/** ISO 7089 washer: inside, outside, thickness. */
export const WASHERS: Record<string, [number, number, number]> = {
  'M1.6': [1.7, 4, 0.3], M2: [2.2, 5, 0.3], 'M2.5': [2.7, 6, 0.5], M3: [3.2, 7, 0.5], M4: [4.3, 9, 0.8], M5: [5.3, 10, 1], M6: [6.4, 12, 1.6], M8: [8.4, 16, 1.6],
};
export const nominal = (size: string) => Number(size.slice(1));
/** Coarse thread pitch, mm. */
export const PITCH: Record<string, number> = { 'M1.6': 0.35, M2: 0.4, 'M2.5': 0.45, M3: 0.5, M4: 0.7, M5: 0.8, M6: 1, M8: 1.25 };
/** Hex standoffs: across flats by thread size. */
const STANDOFF_AF: Record<string, number> = { 'M2.5': 5, M3: 5.5 };
/** Beam couplings: outside diameter and length, by the larger bore. */
const couplingSize = (bore: number): [number, number] => (bore <= 4 ? [12, 18] : bore <= 8 ? [19, 25] : bore <= 10 ? [25, 30] : [32, 40]);
export const COUPLING_BORES = ['2', '3', '3.17', '4', '5', '6', '6.35', '8', '10', '12', '14'];
export const couplingLength = (b1: number, b2: number) => couplingSize(Math.max(b1, b2))[1];

/** Fan frame size: thickness, hole spacing, screw size. */
const FANS: Record<string, [number, number, string]> = {
  '30': [10, 24, 'M3'], '40': [10, 32, 'M3'], '50': [10, 40, 'M3'], '60': [15, 50, 'M3'], '80': [25, 71.5, 'M4'], '120': [25, 105, 'M4'],
};

/** Typical fan ratings: volts, rpm, amps, free air flow in m³/h. */
const FAN_RATINGS: Record<string, [number, number, number, number]> = {
  '30': [5, 10000, 0.1, 3], '40': [12, 6000, 0.1, 9], '50': [12, 5000, 0.12, 17], '60': [12, 4000, 0.15, 30], '80': [12, 2500, 0.15, 60], '120': [12, 1500, 0.2, 120],
};

/** Typical cells: volts, internal ohms, capacity in mAh, current where it starts to struggle. */
const CELLS: Record<string, [number, number, number, number]> = {
  AA: [1.5, 0.15, 2500, 1], AAA: [1.5, 0.2, 1000, 0.5], '18650': [3.7, 0.05, 3000, 10], '9V': [9, 1.7, 550, 0.3], CR2032: [3, 20, 225, 0.003],
};

/** Outline of a 20 × 20 mm T-slot profile with four 6.2 mm slots. */
function tSlot2020(): Vec2[] {
  // the top slot, traced right to left: opening through the lip, then the wider cavity narrowing toward the core
  const top: Vec2[] = [[3.1, 10], [3.1, 8.2], [5.6, 8.2], [3.1, 3.9], [-3.1, 3.9], [-5.6, 8.2], [-3.1, 8.2], [-3.1, 10]];
  const out: Vec2[] = [];
  for (let k = 0; k < 4; k++) {
    // rotate by k × 90°: top, left, bottom, right in turn (counter-clockwise)
    const rot = ([x, y]: Vec2): Vec2 => {
      let p: Vec2 = [x, y];
      for (let i = 0; i < k; i++) p = [-p[1], p[0]];
      return p;
    };
    out.push(rot([10, 10]), ...top.map(rot));
  }
  return out;
}

function circle(d: number, n = 32): Vec2[] {
  return Array.from({ length: n }, (_, i) => [round((d / 2) * Math.cos((2 * Math.PI * i) / n)), round((d / 2) * Math.sin((2 * Math.PI * i) / n))] as Vec2);
}

/**
 * Components every Kerf account has. On the website with accounts, the rest come with
 * Kerf Pro (see src/ui/pro.ts, which lists these in words).
 */
export const FREE_COMPONENTS: ReadonlySet<string> = new Set([
  'dc-motor-130', 'ball-bearing', 'screw', 'socket-head-screw', 'hex-nut', 'washer', 'spring', 'standoff', 'battery', 'led-5mm', 'push-button',
]);

export const COMPONENTS: ComponentDef[] = [
  {
    id: 'dc-motor-130',
    name: 'DC motor, 130 size',
    category: 'Motors',
    summary: 'Small hobby motor for 3 to 6 V. 20 × 15 mm can with flat sides, 25 mm long, Ø2 mm shaft. About 18 g.',
    origin: MOTOR_ORIGIN,
    build: (doc) => canMotor(doc, { name: 'DC motor 130', can: 20.1, flats: 15.1, length: 25, boss: [6, 1.5], shaft: [2, 8], rearBoss: [6, 1.5] }),
    behaviour: () => ({ kind: 'dc', volts: 3, rpm: 11500, noLoadAmps: 0.15, stallAmps: 1.5, axis: Z_AXIS, terminals: wires(0, 0, -25, 6) }),
    mount: () => ({
      face: 0, into: 1, pass: [{ at: [0, 0], d: 6.5 }], shaft: { at: [0, 0], d: 2, tip: 9.5 },
      note: 'A 130 motor has no screw holes, so Kerf only cut a hole for its bearing boss. Hold the can with a clip, a strap or hot glue.',
    }),
  },
  {
    id: 'n20-gear-motor',
    name: 'N20 micro gear motor',
    category: 'Motors',
    summary: '6 V gear motor. 12 × 10 mm, 24 mm long without the shaft, Ø3 mm D-shaft 10 mm long, 2 × M1.6 holes 9 mm apart on the gearbox face. About 10 g.',
    origin: MOTOR_ORIGIN,
    options: [{ key: 'speed', label: 'Speed at 6 V (rpm)', values: ['15', '50', '100', '150', '300', '500', '1000'], default: '100' }],
    behaviour(o) {
      // a 15,000 rpm motor behind a gearbox; bigger reductions lose more to friction
      const rpm = Number(o.speed);
      const ratio = 15000 / rpm;
      const efficiency = ratio <= 30 ? 0.8 : ratio <= 150 ? 0.65 : 0.5;
      return {
        kind: 'dc', volts: 6, rpm, noLoadAmps: 0.04, stallAmps: 0.5, stallTorque: Number((1.616e-3 * ratio * efficiency).toFixed(4)),
        axis: Z_AXIS, terminals: wires(0, 0, -24, 2.5),
      };
    },
    mount: () => ({
      face: 0, into: 1, pass: [{ at: [0, 0], d: 4 }], shaft: { at: [0, 0], d: 3, tip: 10 },
      screws: { size: 'M1.6', kind: 'tapped', depth: 2.5, at: [[-4.5, 0], [4.5, 0]] },
    }),
    build(doc) {
      const gearbox = block(doc, 'Gearbox', -6, 6, -5, 5, -9, 0);
      const canPart = cyl(doc, 'Round can', 12, -24, 15);
      const flats = block(doc, 'Can flats', -7, 7, -5, 5, -25, -8);
      const can = combine(doc, 'intersect', canPart, [flats], 'Can');
      const shaft = dShaft(doc, 3, -1, 10, 2.5, 8);
      const motor = join(doc, 'Motor body', [gearbox, can, shaft]);
      const holes = [-4.5, 4.5].map((x, i) => cyl(doc, `M1.6 tapped hole ${i + 1}`, 1.25, -2.5, 3, x, 0));
      const pair = combine(doc, 'union', holes[0], [holes[1]], 'M1.6 mounting holes');
      return finish(doc, cut(doc, motor, [pair], 'N20 gear motor'), 'N20 gear motor', { material: 'steel_1018', color: '#b8bfc6' });
    },
  },
  {
    id: 'dc-motor-540',
    name: 'DC motor, 540 size',
    category: 'Motors',
    summary: 'RC car motor for 7.2 V. Ø36 × 50 mm can, Ø3.17 mm shaft, 2 × M3 tapped holes 25 mm apart. About 160 g.',
    origin: MOTOR_ORIGIN,
    build: (doc) => canMotor(doc, { name: 'DC motor 540', can: 35.8, length: 50, boss: [12, 2], shaft: [3.17, 12], rearBoss: [10, 2], holes: { size: 'M3', depth: 4, spacing: 25 } }),
    behaviour: () => ({ kind: 'dc', volts: 7.2, rpm: 21000, noLoadAmps: 1.6, stallAmps: 42, axis: Z_AXIS, terminals: wires(0, 0, -50, 8) }),
    mount: () => ({
      face: 0, into: 1, pass: [{ at: [0, 0], d: 12.5 }], shaft: { at: [0, 0], d: 3.17, tip: 14 },
      screws: { size: 'M3', kind: 'tapped', depth: 4, at: [[-12.5, 0], [12.5, 0]] },
    }),
  },
  {
    id: 'dc-motor-775',
    name: 'DC motor, 775 size',
    category: 'Motors',
    summary: '12 to 24 V high-torque motor. Ø42 × 66.7 mm can, Ø5 mm shaft 17 mm long, 2 × M4 tapped holes 29 mm apart. About 350 g.',
    origin: MOTOR_ORIGIN,
    build: (doc) => canMotor(doc, { name: 'DC motor 775', can: 42, length: 66.7, boss: [17.5, 4.5], shaft: [5, 17], rearBoss: [12, 3], holes: { size: 'M4', depth: 6, spacing: 29 } }),
    behaviour: () => ({ kind: 'dc', volts: 12, rpm: 12000, noLoadAmps: 0.8, stallAmps: 40, axis: Z_AXIS, terminals: wires(0, 0, -66.7, 9) }),
    mount: () => ({
      face: 0, into: 1, pass: [{ at: [0, 0], d: 18 }], shaft: { at: [0, 0], d: 5, tip: 21.5 },
      screws: { size: 'M4', kind: 'tapped', depth: 6, at: [[-14.5, 0], [14.5, 0]] },
    }),
  },
  stepper('17'),
  stepper('23'),
  {
    id: 'sg90-servo',
    name: 'SG90 micro servo',
    category: 'Motors',
    summary: '9 g hobby servo, turns 0 to 180°. 22.8 × 12.2 × 22.7 mm case, tabs 32.3 mm across with Ø2 mm holes 27.8 mm apart, output spline 5.5 mm in from the +X end. Comes with a single-arm horn.',
    origin: 'centre of the bottom of the case, output shaft along +Z near the +X end',
    options: [{ key: 'horn', label: 'Horn', values: ['Single arm', 'None'], default: 'Single arm' }],
    build(doc, o) {
      const caseId = block(doc, 'Case', -11.4, 11.4, -6.1, 6.1, 0, 22.7);
      const tabs = block(doc, 'Mounting tabs', -16.15, 16.15, -6.1, 6.1, 15.9, 18.4);
      const tower = cyl(doc, 'Gear housing', 11.8, 22.7, 4, 5.5, 0);
      const bump = cyl(doc, 'Gear housing bump', 6, 22.7, 4, -0.5, 0);
      const spline = rotor(doc, cyl(doc, 'Output spline', 4.8, 26.7, 3.2, 5.5, 0));
      const pieces = [caseId, tabs, tower, bump, spline];
      if (o.horn !== 'None') {
        // the usual single-arm horn: a hub over the spline and an arm 16 mm long, pointing along +X at 90°
        const hub = cyl(doc, 'Horn hub', 7, 28, 3.9, 5.5, 0);
        const arm = part(doc, 'box', { name: 'Horn arm', params: { width: 19.5, depth: 5, height: 1.6, corner_radius: 2.4 }, at: [5.5 + 6.25, 0, 31.1] });
        pieces.push(rotor(doc, combine(doc, 'union', hub, [arm], 'Horn')));
      }
      const servo = join(doc, 'Servo body', pieces);
      const holes = [-13.9, 13.9].map((x, i) => cyl(doc, `Tab hole ${i + 1}`, 2, 15, 4, x, 0));
      const pair = combine(doc, 'union', holes[0], [holes[1]], 'Tab holes');
      return finish(doc, cut(doc, servo, [pair], 'SG90 servo'), 'SG90 servo', { material: 'abs', color: '#2f63c9' });
    },
    behaviour: () => ({
      kind: 'servo', volts: 4.8, minVolts: 3.5, maxVolts: 6, rpm: 100, stallTorque: 0.176, noLoadAmps: 0.12, stallAmps: 0.65, idleAmps: 0.006,
      axis: { at: [5.5, 0, 0], dir: [0, 0, 1] }, terminals: wires(-11.4, 0, 4, 0, 1.2),
    }),
    // the usual servo mount: the case drops through a cut-out and the tabs rest on the plate
    mount: () => ({
      face: 15.9, into: -1, pass: [{ at: [0, 0], w: 23.4, h: 12.8, r: 0.5 }],
      screws: { size: 'M2', kind: 'through', depth: 2.5, at: [[-13.9, 0], [13.9, 0]] },
    }),
  },
  {
    id: 'ball-bearing',
    name: 'Ball bearing',
    category: 'Bearings',
    summary: 'Sealed deep-groove ball bearing: 623, 625, 688, 608 (skateboard), 6000, 6001, 6200 to 6203. Bore × outside diameter × width.',
    origin: 'centre, axis along Z',
    options: [{ key: 'size', label: 'Size', values: Object.keys(BEARINGS), default: '608' }],
    build(doc, o) {
      const [d, D, B] = BEARINGS[o.size];
      const name = `${o.size} bearing (${d} × ${D} × ${B})`;
      const ring = part(doc, 'tube', { name: 'Rings', params: { outer_diameter: D, inner_diameter: d, height: B } });
      const wall = (D - d) / 2;
      const seal = (z: number, i: number) => part(doc, 'tube', {
        name: `Seal recess ${i}`, params: { outer_diameter: D - 0.4 * wall, inner_diameter: d + 0.44 * wall, height: 0.6 }, at: [0, 0, z],
      });
      return finish(doc, cut(doc, ring, [seal(B / 2, 1), seal(-B / 2, 2)], name), name, { material: 'steel_4140', color: '#b4bcc4' });
    },
    // pressed into a pocket flush with the plate, with a hole through the rest for the shaft
    mount(o) {
      const [d, D, B] = BEARINGS[o.size];
      return { face: B / 2, into: -1, pocket: { d: D, depth: B, through: round(d + 0.35 * (D - d)) } };
    },
  },
  SCREW,
  {
    id: 'socket-head-screw',
    name: 'Socket head cap screw',
    category: 'Fasteners',
    summary: 'ISO 4762 screw with a hex socket, M1.6 to M8, 3 to 60 mm long. The thread is not modelled.',
    origin: 'centre of the underside of the head, shank along -Z, head toward +Z',
    options: [
      { key: 'size', label: 'Size', values: METRIC, default: 'M3' },
      { key: 'length', label: 'Length (mm)', values: SCREW_LENGTHS.map(String), default: '10' },
    ],
    build(doc, o) {
      const [dk, k, s] = SHCS[o.size];
      const L = Number(o.length);
      const name = `${o.size} × ${L} socket head screw`;
      const head = cyl(doc, 'Head blank', dk, 0, k);
      const t = 0.55 * k;
      const socket = part(doc, 'extrude', { name: 'Hex socket', params: { points: hexagon(s), height: t + 0.1 }, at: [0, 0, k - t / 2 + 0.05] });
      const headCut = cut(doc, head, [socket], 'Head');
      const shank = cyl(doc, 'Shank', nominal(o.size), -L, L + 0.5);
      return body(doc, name, [headCut, shank], { material: 'steel_4140', color: '#33373c' });
    },
  },
  {
    id: 'hex-nut',
    name: 'Hex nut',
    category: 'Fasteners',
    summary: 'ISO 4032 hex nut, M1.6 to M8, flats parallel to X.',
    origin: 'centre, axis along Z',
    options: [{ key: 'size', label: 'Size', values: METRIC, default: 'M3' }],
    build(doc, o) {
      const [s, m] = NUTS[o.size];
      const nut = part(doc, 'extrude', { name: 'Hexagon', params: { points: hexagon(s), height: m } });
      const bore = cyl(doc, 'Bore', nominal(o.size), -m, 2 * m);
      return finish(doc, cut(doc, nut, [bore], `${o.size} hex nut`), `${o.size} hex nut`, STEEL);
    },
  },
  {
    id: 'washer',
    name: 'Flat washer',
    category: 'Fasteners',
    summary: 'ISO 7089 plain washer, M1.6 to M8.',
    origin: 'centre, axis along Z',
    options: [{ key: 'size', label: 'Size', values: METRIC, default: 'M3' }],
    build(doc, o) {
      const [d1, d2, h] = WASHERS[o.size];
      const w = part(doc, 'tube', { name: `${o.size} washer`, params: { outer_diameter: d2, inner_diameter: d1, height: h } });
      return body(doc, `${o.size} washer`, [w], STEEL);
    },
  },
  SPRING,
  {
    id: 'shaft-coupling',
    name: 'Shaft coupling',
    category: 'Couplings',
    summary: 'Aluminium beam coupling that joins two shafts and takes up a little misalignment, for example a Ø5 mm stepper shaft to a Ø8 mm leadscrew. Bores 2 to 14 mm; 12 to 32 mm across. Set screws hold each shaft.',
    origin: 'centre of the end with the first bore, axis along +Z',
    options: [
      { key: 'bore1', label: 'Bore 1 (mm)', values: COUPLING_BORES, default: '5' },
      { key: 'bore2', label: 'Bore 2 (mm)', values: COUPLING_BORES, default: '8' },
    ],
    build(doc, o) {
      const b1 = Number(o.bore1), b2 = Number(o.bore2);
      const [D, L] = couplingSize(Math.max(b1, b2));
      const name = `${o.bore1} × ${o.bore2} mm coupling`;
      const blank = cyl(doc, 'Coupling blank', D, 0, L);
      const tools = [
        cyl(doc, `Bore ${o.bore1} mm`, b1, -1, L / 2 + 1),
        cyl(doc, `Bore ${o.bore2} mm`, b2, L / 2, L / 2 + 1),
        // the flexible beams: two narrow grooves around the middle
        ...[L * 0.4, L * 0.6].map((z, i) => part(doc, 'tube', {
          name: `Beam groove ${i + 1}`, params: { outer_diameter: D + 2, inner_diameter: Math.max(b1, b2) + 1.5, height: 0.8 }, at: [0, 0, round(z)],
        })),
        // a set screw at each end
        ...[L * 0.15, L * 0.85].map((z, i) => part(doc, 'cylinder', {
          name: `Set screw hole ${i + 1}`, params: { diameter: D <= 12 ? 2.5 : 3, height: D / 2 + 1 }, at: [round(D / 4 + 0.5), 0, round(z)], rot: [0, 90, 0],
        })),
      ];
      return finish(doc, cut(doc, blank, tools, name), name, { material: 'aluminum_6061', color: '#c9ced3' });
    },
  },
  {
    id: 'standoff',
    name: 'Hex standoff',
    category: 'Fasteners',
    summary: 'Female-female hex spacer for raising a circuit board off a plate, M2.5 or M3, 5 to 20 mm long.',
    origin: 'centre, axis along Z',
    options: [
      { key: 'size', label: 'Thread', values: ['M2.5', 'M3'], default: 'M3' },
      { key: 'length', label: 'Length (mm)', values: ['5', '6', '8', '10', '12', '15', '20'], default: '10' },
    ],
    build(doc, o) {
      const L = Number(o.length);
      const name = `${o.size} × ${L} standoff`;
      const hex = part(doc, 'extrude', { name: 'Hexagon', params: { points: hexagon(STANDOFF_AF[o.size]), height: L } });
      const bore = cyl(doc, 'Threaded bore', nominal(o.size) * 0.82, -L, 2 * L);
      return finish(doc, cut(doc, hex, [bore], name), name, { material: 'brass_c360', color: '#c4a352' });
    },
  },
  {
    id: 't-slot-2020',
    name: '2020 aluminium extrusion',
    category: 'Frame',
    summary: '20 × 20 mm T-slot profile with 6.2 mm slots and a Ø4.2 mm centre bore (tap M5 for end screws). Drag an end with push/pull to change the length.',
    origin: 'centre of one end, length along +Z',
    options: [{ key: 'length', label: 'Length (mm)', values: ['50', '100', '150', '200', '250', '300', '400', '500', '600', '1000'], default: '200' }],
    build(doc, o) {
      const L = Number(o.length);
      const p = part(doc, 'extrude', { name: 'Profile', params: { points: tSlot2020(), holes: [circle(4.2, 24)], height: L }, at: [0, 0, L / 2] });
      return body(doc, `2020 extrusion, ${L} mm`, [p], { material: 'aluminum_6061', color: '#c3c9cf' });
    },
    mount: () => ({
      face: 0, into: -1, screws: { size: 'M5', kind: 'tapped', depth: 15, at: [[0, 0]] },
      note: 'One screw into the centre bore lets the extrusion turn: add a corner bracket as well.',
    }),
  },
  {
    id: 'conveyor-belt',
    name: 'Conveyor belt',
    category: 'Frame',
    summary: 'A belt conveyor on two Ø30 mm rollers: the length between the rollers and the belt width are options. In Simulate its belt carries what sits on it along. Put a motor\'s shaft on the end of a roller\'s axle to drive it; otherwise set its belt speed in Simulate.',
    origin: 'centre of the base, belt running along +X, top of the belt 60 mm up',
    options: [
      { key: 'length', label: 'Length (mm)', values: ['150', '200', '300', '400', '600'], default: '300' },
      { key: 'width', label: 'Belt width (mm)', values: ['40', '60', '100'], default: '60' },
    ],
    build(doc, o) {
      const L = Number(o.length), W = Number(o.width);
      const D = CONVEYOR_ROLLER.diameter, t = CONVEYOR_ROLLER.belt, zr = CONVEYOR_ROLLER.z;
      const name = `Conveyor belt, ${L} × ${W} mm`;
      const outer = part(doc, 'slot', { name: 'Belt', params: { length: L + D + 2 * t, width: D + 2 * t, height: W }, at: [0, 0, zr], rot: [90, 0, 0] });
      const inner = part(doc, 'slot', { name: 'Belt inside', params: { length: L + D, width: D, height: W + 2 }, at: [0, 0, zr], rot: [90, 0, 0] });
      const belt = cut(doc, outer, [inner], 'Belt');
      const rollers = [-L / 2, L / 2].map((x, i) => part(doc, 'cylinder', { name: `Roller ${i + 1}`, params: { diameter: D, height: W - 1 }, at: [x, 0, zr], rot: [90, 0, 0] }));
      const axles = [-L / 2, L / 2].map((x, i) => part(doc, 'cylinder', { name: `Axle ${i + 1}`, params: { diameter: 8, height: W + 16 }, at: [x, 0, zr], rot: [90, 0, 0] }));
      const sides = [-1, 1].map((sy, i) => block(doc, `Side ${i + 1}`, -L / 2 - D / 2, L / 2 + D / 2, sy * (W / 2 + 4) - 2, sy * (W / 2 + 4) + 2, 0, zr + 6));
      return body(doc, name, [belt, ...rollers, ...axles, ...sides], { material: 'aluminum_6061', color: '#4a5058' });
    },
  },
  {
    id: 'arduino-uno',
    name: 'Arduino Uno R3',
    category: 'Electronics',
    summary: '68.6 × 53.3 mm board with its 4 mounting holes (Ø3.2 mm), USB-B and power jacks at the -X edge, headers and the processor socket. About 25 g.',
    origin: 'centre of the underside of the board, parts on top (+Z), USB and power jacks at the -X edge',
    build(doc) {
      // drawn from the board's lower-left corner, then shifted so the origin is the centre
      const ox = -34.3, oy = -26.65;
      const at = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, name: string) =>
        block(doc, name, ox + x0, ox + x1, oy + y0, oy + y1, z0, z1);
      const pcb = at(0, 68.6, 0, 53.3, 0, 1.6, 'PCB');
      const holes = ([[13.97, 2.54], [15.24, 50.8], [66.04, 7.62], [66.04, 35.56]] as Vec2[])
        .map(([x, y], i) => cyl(doc, `Mounting hole ${i + 1}`, 3.2, -1, 3.6, ox + x, oy + y));
      const board = cut(doc, pcb, [combine(doc, 'union', holes[0], holes.slice(1), 'Mounting holes')], 'Board');
      const parts = [
        board,
        at(-6.2, 9.8, 32.1, 44.1, 1.6, 12.5, 'USB-B jack'),
        at(-1.8, 11.9, 3.1, 12.1, 1.6, 12.6, 'Power jack'),
        at(17.5, 43, 49.5, 52.1, 1.6, 10.1, 'Digital header 8-13'),
        at(44.5, 64.8, 49.5, 52.1, 1.6, 10.1, 'Digital header 0-7'),
        at(27.9, 48.3, 1.3, 3.8, 1.6, 10.1, 'Power header'),
        at(50.8, 66, 1.3, 3.8, 1.6, 10.1, 'Analog header'),
        at(27.9, 63.5, 16.6, 26.6, 1.6, 5.6, 'Processor socket'),
      ];
      return body(doc, 'Arduino Uno', parts, { material: 'pla', color: '#1f7a8c' });
    },
    io: () => ({ kind: 'board', mcu: 'atmega328p' }),
    mount: () => ({
      face: 0, into: -1,
      screws: {
        size: 'M3', kind: 'standoff', depth: 10, board: 1.6,
        at: ([[13.97, 2.54], [15.24, 50.8], [66.04, 7.62], [66.04, 35.56]] as Vec2[]).map(([x, y]) => [round(x - 34.3), round(y - 26.65)] as Vec2),
      },
    }),
  },
  {
    id: 'raspberry-pi-4',
    name: 'Raspberry Pi 4 Model B',
    category: 'Electronics',
    summary: '85 × 56 mm board, 4 × Ø2.7 mm holes on a 58 × 49 mm rectangle (M2.5 screws), GPIO header, and the USB, Ethernet, HDMI, USB-C and audio ports as blocks for enclosure cut-outs. About 46 g.',
    origin: 'centre of the underside of the board, parts on top (+Z), USB and Ethernet at the +X edge',
    build(doc) {
      const ox = -42.5, oy = -28;
      const at = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, name: string) =>
        block(doc, name, ox + x0, ox + x1, oy + y0, oy + y1, z0, z1);
      const pcb = part(doc, 'box', { name: 'PCB', params: { width: 85, depth: 56, height: 1.4, corner_radius: 3 }, at: [0, 0, 0.7] });
      const holes = ([[3.5, 3.5], [61.5, 3.5], [61.5, 52.5], [3.5, 52.5]] as Vec2[])
        .map(([x, y], i) => cyl(doc, `Mounting hole ${i + 1}`, 2.7, -1, 3.4, ox + x, oy + y));
      const board = cut(doc, pcb, [combine(doc, 'union', holes[0], holes.slice(1), 'Mounting holes')], 'Board');
      const parts = [
        board,
        at(7.1, 57.9, 50, 55.1, 1.4, 9.9, 'GPIO header'),
        at(66, 87.3, 37.75, 53.75, 1.4, 14.9, 'Ethernet jack'),
        at(69.6, 87.1, 19.65, 34.35, 1.4, 17.4, 'USB 2.0 ports'),
        at(69.6, 87.1, 1.65, 16.35, 1.4, 17.4, 'USB 3.0 ports'),
        at(6.7, 15.7, -1.75, 5.75, 1.4, 4.6, 'USB-C power'),
        at(22.25, 29.75, -1.5, 5, 1.4, 4.4, 'Micro HDMI 0'),
        at(35.75, 43.25, -1.5, 5, 1.4, 4.4, 'Micro HDMI 1'),
        at(50, 57, -2.5, 12, 1.4, 7.4, 'Audio jack'),
        at(21.5, 36.5, 24.5, 39.5, 1.4, 3.8, 'Processor'),
      ];
      return body(doc, 'Raspberry Pi 4', parts, { material: 'pla', color: '#2e8b57' });
    },
    mount: () => ({
      face: 0, into: -1,
      screws: { size: 'M2.5', kind: 'standoff', depth: 10, board: 1.4, at: [[-39, -24.5], [19, -24.5], [19, 24.5], [-39, 24.5]] },
    }),
  },
  {
    id: 'cooling-fan',
    name: 'Cooling fan',
    category: 'Electronics',
    summary: 'Axial fan, 30 to 120 mm: frame, hub, blades and the 4 mounting holes at the standard spacing (24, 32, 40, 50, 71.5 or 105 mm).',
    origin: 'centre of the bottom face, axis along Z',
    options: [{ key: 'size', label: 'Frame size (mm)', values: Object.keys(FANS), default: '40' }],
    build(doc, o) {
      const S = Number(o.size);
      const [T, pitch, screw] = FANS[o.size];
      const name = `${S} mm fan`;
      const frameBox = part(doc, 'box', { name: 'Frame blank', params: { width: S, depth: S, height: T, corner_radius: S * 0.04 }, at: [0, 0, T / 2] });
      const opening = cyl(doc, 'Air opening', S * 0.94, -1, T + 2);
      const p = pitch / 2;
      const hole = part(doc, 'hole', { name: `${screw} hole`, params: { size: screw, fit: 'normal', depth: T + 2 }, at: [-p, -p, T / 2] });
      const holes = createPattern(doc, [hole], { type: 'linear', count: 2, step: [pitch, 0, 0], count2: 2, step2: [0, pitch, 0] }, undefined, 'Mounting holes');
      const frame = cut(doc, frameBox, [opening, holes], 'Frame');
      const hubD = S * 0.42;
      const hub = rotor(doc, cyl(doc, 'Hub', hubD, T * 0.05, T * 0.9));
      const strut = block(doc, 'Strut', 0, S * 0.49, -0.6 - S * 0.006, 0.6 + S * 0.006, 0, Math.min(2, T * 0.15));
      const struts = createPattern(doc, [strut], { type: 'circular', count: 4, axis: 'z', angle: 360 }, [0, 0, 0], 'Struts');
      // a blade is a thin plate leaning 35° about its own radial line
      const r0 = hubD / 2 - 0.5, r1 = S * 0.455;
      const blade = part(doc, 'box', {
        name: 'Blade', params: { width: r1 - r0, depth: S * 0.16, height: Math.max(0.8, S * 0.012) },
        at: [(r0 + r1) / 2, 0, T / 2], rot: [35, 0, 0],
      });
      const blades = rotor(doc, createPattern(doc, [blade], { type: 'circular', count: 7, axis: 'z', angle: 360 }, [0, 0, 0], 'Blades'));
      return body(doc, name, [frame, hub, struts, blades], { material: 'abs', color: '#2d3136' });
    },
    behaviour(o) {
      const S = Number(o.size);
      const [volts, rpm, amps, airflow] = FAN_RATINGS[o.size];
      return { kind: 'fan', volts, rpm, amps, airflow, axis: Z_AXIS, terminals: wires(S * 0.42, -S * 0.42, FANS[o.size][0] / 2, 1.2) };
    },
    mount(o) {
      const S = Number(o.size);
      const [T, pitch, screw] = FANS[o.size];
      const p = pitch / 2;
      return {
        face: 0, into: -1, pass: [{ at: [0, 0], d: round(S * 0.94) }],
        screws: { size: screw, kind: 'through', depth: T, at: [[-p, -p], [p, -p], [p, p], [-p, p]] },
      };
    },
  },
  {
    id: 'hc-sr04',
    name: 'HC-SR04 ultrasonic distance sensor',
    category: 'Electronics',
    summary: 'Measures 2 to 400 cm in a cone about 30° wide. 45 × 20 mm board with two Ø16 mm transducers 12 mm tall, 4 × Ø1.8 mm holes, a 4-pin header (VCC, Trig, Echo, GND). About 9 g.',
    origin: 'centre of the back of the board, transducers and sensing direction toward +Z, header at the -Y edge',
    build(doc) {
      const pcb = block(doc, 'PCB', -22.5, 22.5, -10, 10, 0, 1.6);
      const holes = ([[-20.5, -8], [20.5, -8], [20.5, 8], [-20.5, 8]] as Vec2[]).map(([x, y], i) => cyl(doc, `Mounting hole ${i + 1}`, 1.8, -1, 3.6, x, y));
      const board = cut(doc, pcb, [combine(doc, 'union', holes[0], holes.slice(1), 'Mounting holes')], 'Board');
      const parts = [
        board,
        cyl(doc, 'Transmitter', 16, 1.6, 12, -13, 0),
        cyl(doc, 'Receiver', 16, 1.6, 12, 13, 0),
        block(doc, 'Crystal', -5.5, 5.5, 4.5, 7.5, 1.6, 5),
        block(doc, 'Header', -5.1, 5.1, -10, -7.5, 1.6, 4.1),
        block(doc, 'Header pins', -5.1, 5.1, -16, -10, 2.5, 3.1),
      ];
      return body(doc, 'HC-SR04 sensor', parts, { material: 'pla', color: '#2a63b8' });
    },
    mount: () => ({
      face: 0, into: -1,
      screws: { size: 'M2', kind: 'standoff', depth: 5, board: 1.6, at: [[-20.5, -8], [20.5, -8], [20.5, 8], [-20.5, 8]] },
    }),
    io: () => ({ kind: 'ultrasonic', at: [0, 0, 13.6], dir: [0, 0, 1], min: 20, max: 4000, beam: 15 }),
  },
  {
    id: 'limit-switch',
    name: 'Micro limit switch with lever',
    category: 'Electronics',
    summary: 'KW12-size snap-action switch: 20 × 10.3 × 6.4 mm body, steel lever reaching 12 mm past the body, 2 × Ø2.4 mm holes 9.5 mm apart. Closes when a part pushes the lever about 1.5 mm. About 2 g.',
    origin: 'centre of the flat side it is screwed down by, lever along the +Y edge with its tip toward +X',
    build(doc) {
      const caseId = block(doc, 'Case', -10, 10, -5.15, 5.15, 0, 6.4);
      const holes = [-4.75, 4.75].map((x, i) => cyl(doc, `Mounting hole ${i + 1}`, 2.4, -1, 8.4, x, -2.6));
      const shell = cut(doc, caseId, [combine(doc, 'union', holes[0], [holes[1]], 'Mounting holes')], 'Case');
      const plunger = block(doc, 'Plunger', -1.3, 1.3, 5.15, 6.2, 2.2, 4.2);
      const lever = part(doc, 'box', { name: 'Lever', params: { width: 21, depth: 0.6, height: 4 }, at: [1.75, 7.2, 3.2], rot: [0, 0, 6] });
      const tags = [-7, 0, 7].map((x, i) => block(doc, `Terminal ${i + 1}`, x - 0.4, x + 0.4, -8.6, -5.15, 2.2, 4.2));
      return body(doc, 'Limit switch', [shell, plunger, lever, ...tags], { material: 'abs', color: '#2b2d31' });
    },
    mount: () => ({
      face: 0, into: -1,
      screws: { size: 'M2.5', kind: 'through', depth: 6.4, at: [[-4.75, -2.6], [4.75, -2.6]] },
    }),
    io: () => ({ kind: 'switch', tip: [12, 8.4, 3.2], travel: 1.5 }),
  },
  {
    id: 'push-button',
    name: 'Push button, 16 mm panel mount',
    category: 'Electronics',
    summary: 'Momentary push button for a Ø16.2 mm panel hole: Ø19 mm bezel, Ø12 mm cap standing 6 mm proud, body 18 mm deep behind the panel. About 10 g.',
    origin: 'centre of the underside of the bezel (it sits on the front of the panel), cap toward +Z, body toward -Z',
    options: [{ key: 'color', label: 'Colour', values: ['Red', 'Green', 'Black', 'Blue'], default: 'Red' }],
    build(doc, o) {
      const parts = [
        cyl(doc, 'Bezel', 19, 0, 2),
        cyl(doc, 'Cap', 12, 2, 4),
        cyl(doc, 'Threaded body', 16, -18, 18),
        block(doc, 'Terminals', -4, 4, -1, 1, -24, -18),
      ];
      const colors: Record<string, string> = { Red: '#c8342b', Green: '#2e8b46', Black: '#2b2d31', Blue: '#2a63b8' };
      return body(doc, `${o.color} push button`, parts, { material: 'abs', color: colors[o.color] ?? colors.Red });
    },
    mount: () => ({
      face: 0, into: -1, pass: [{ at: [0, 0], d: 16.2 }],
      note: 'The button is held by its own nut on the back of the panel, for panels up to about 8 mm thick.',
    }),
    io: () => ({ kind: 'button' }),
  },
  {
    id: 'potentiometer',
    name: 'Rotary potentiometer, 16 mm',
    category: 'Electronics',
    summary: '10 kΩ linear pot: Ø16 mm body 9 mm deep, M7 bushing 7 mm long for a Ø7.5 mm panel hole, Ø6 mm shaft. Optional Ø15 mm knob. About 12 g.',
    origin: 'centre of the front of the body (it sits behind the panel), shaft along +Z through the panel',
    options: [{ key: 'knob', label: 'Knob', values: ['Ø15 knob', 'None'], default: 'Ø15 knob' }],
    build(doc, o) {
      const parts = [
        cyl(doc, 'Body', 16, -9, 9),
        block(doc, 'Solder tags', -6, 6, -12.5, -7.5, -5.5, -4.5),
        cyl(doc, 'Bushing', 7, 0, 7),
        cyl(doc, 'Shaft', 6, 7, 15),
      ];
      if (o.knob !== 'None') parts.push(cyl(doc, 'Knob', 15, 9, 15));
      return body(doc, 'Potentiometer', parts, { material: 'abs', color: '#3a3f45' });
    },
    mount: () => ({
      face: 0, into: 1, pass: [{ at: [0, 0], d: 7.5 }],
      note: 'The pot is held by the nut on its bushing, for panels up to about 5 mm thick.',
    }),
    io: () => ({ kind: 'pot', ohms: 10000 }),
  },
  {
    id: 'led-5mm',
    name: 'LED, 5 mm',
    category: 'Electronics',
    summary: 'Through-hole LED: Ø5 mm lens 8.6 mm tall on a Ø5.8 mm flange, legs 2.54 mm apart. Fits a Ø5.2 mm hole from behind the panel. Lights up in Run when a board drives it.',
    origin: 'centre of the bottom of the flange, lens toward +Z',
    options: [{ key: 'color', label: 'Colour', values: ['Red', 'Green', 'Blue', 'Yellow', 'White'], default: 'Red' }],
    build(doc, o) {
      const lens = combine(doc, 'union', cyl(doc, 'Lens body', 5, 1, 5.1), [part(doc, 'sphere', { name: 'Dome', params: { diameter: 5 }, at: [0, 0, 6.1] })], 'Lens');
      const parts = [cyl(doc, 'Flange', 5.8, 0, 1), lens, cyl(doc, 'Anode leg', 0.5, -27, 27, 1.27, 0), cyl(doc, 'Cathode leg', 0.5, -25, 25, -1.27, 0)];
      return body(doc, `${o.color} LED`, parts, { material: 'abs', color: LED_COLORS[o.color] ?? LED_COLORS.Red });
    },
    mount: () => ({ face: 1, into: 1, pass: [{ at: [0, 0], d: 5.2 }] }),
    io: (o) => ({ kind: 'led', color: LED_COLORS[o.color] ?? LED_COLORS.Red }),
  },
  {
    id: 'battery',
    name: 'Battery',
    category: 'Power',
    summary: 'AA, AAA, 18650 lithium cell, 9 V block or CR2032 coin cell, at its standard size.',
    origin: 'centre of the negative (bottom) end, positive end toward +Z',
    options: [{ key: 'type', label: 'Type', values: ['AA', 'AAA', '18650', '9V', 'CR2032'], default: 'AA' }],
    build(doc, o) {
      const look = (color: string) => ({ material: 'aluminum_6061', color });
      switch (o.type) {
        case '9V': {
          const box = part(doc, 'box', { name: 'Case', params: { width: 26.5, depth: 17.5, height: 46.4, corner_radius: 1.5 }, at: [0, 0, 23.2] });
          const plus = cyl(doc, 'Positive snap', 6, 46.4, 2.1, -6.35, 0);
          const minus = cyl(doc, 'Negative snap', 8, 46.4, 2.1, 6.35, 0);
          return body(doc, '9 V battery', [box, plus, minus], look('#2b2d31'));
        }
        case 'CR2032':
          return body(doc, 'CR2032 coin cell', [cyl(doc, 'Cell', 20, 0, 3.2)], look('#c0c6cc'));
        default: {
          const [d, h, nd, nh, color] = o.type === 'AA' ? [14.5, 49.5, 5.5, 1, '#3a3f45'] as const
            : o.type === 'AAA' ? [10.5, 43.6, 3.8, 0.9, '#3a3f45'] as const
              : [18.5, 64.5, 8, 0.7, '#2f7dd1'] as const;
          const cell = cyl(doc, 'Cell', d, 0, h);
          const nub = cyl(doc, 'Positive terminal', nd, h, nh);
          const label = o.type === '18650' ? '18650 cell' : `${o.type} battery`;
          return body(doc, label, [cell, nub], look(color));
        }
      }
    },
    behaviour(o) {
      const [volts, ohms, mah, maxAmps] = CELLS[o.type];
      const terminals: [Vec3, Vec3] = o.type === '9V' ? [[-6.35, 0, 48.5], [6.35, 0, 48.5]]
        : o.type === 'CR2032' ? [[0, 0, 3.2], [0, 0, 0]]
          : o.type === 'AA' ? [[0, 0, 50.5], [0, 0, 0]] : o.type === 'AAA' ? [[0, 0, 44.5], [0, 0, 0]] : [[0, 0, 65.2], [0, 0, 0]];
      return { kind: 'battery', volts, ohms, mah, maxAmps, terminals };
    },
  },
  ...DRIVE_COMPONENTS,
  ...AIR_COMPONENTS,
  ...CIRCUIT_COMPONENTS,
];

const byId = new Map(COMPONENTS.map((c) => [c.id, c]));

export function getComponent(id: string): ComponentDef | undefined {
  return byId.get(id);
}

/** Options filled with defaults, after checking the values given. */
export function componentOptions(def: ComponentDef, given: Record<string, unknown> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(given)) {
    if (!def.options?.some((o) => o.key === key)) {
      const known = def.options?.map((o) => o.key).join(', ');
      throw new Error(`${def.name} has no option "${key}"${known ? `. Its options are: ${known}` : '; it has no options'}`);
    }
  }
  for (const o of def.options ?? []) {
    const v = given[o.key];
    if (v === undefined || v === null || v === '') { out[o.key] = o.default; continue; }
    const norm = (x: string) => x.toLowerCase().replace(/["”]|inch(es)?\b/g, 'in').replace(/\s+/g, '');
    const want = norm(String(v));
    const long = o.range ? Number(want.replace(/mm$/, '')) : NaN;
    if (o.range && Number.isFinite(long)) {
      if (long < o.range[0] || long > o.range[1]) throw new Error(`${def.name}: ${o.key} must be from ${o.range[0]} to ${o.range[1]}`);
      out[o.key] = String(Math.round(long * 100) / 100);
      continue;
    }
    // "1 in" for "1 in, keyed", when only one is
    const near = o.values.filter((x) => norm(x).startsWith(want) || norm(x).split(',').includes(want));
    const match = o.values.find((x) => norm(x) === want) ?? o.values.find((x) => norm(x) === `${want}mm`) ?? (near.length === 1 ? near[0] : undefined);
    if (!match) throw new Error(`${def.name}: ${o.key} must be one of ${o.values.join(', ')}`);
    out[o.key] = match;
  }
  return out;
}

/**
 * Adds a component to the design. `position` and `rotation` place its origin
 * (see the component's `origin`) in world coordinates. Returns the id of its
 * top-level body.
 */
export function insertComponent(
  doc: Doc, id: string, options: Record<string, unknown> = {},
  place: { position?: Vec3; rotation?: Vec3; name?: string } = {},
): string {
  return placeComponent(doc, id, options, composeMatrix(place.position ?? [0, 0, 0], place.rotation ?? [0, 0, 0]), { name: place.name })[0];
}

/** Adds a component with its own frame at `frame`. `apart`: as the separate coloured bodies it is made of, if it has them, the main one first. */
export function placeComponent(doc: Doc, id: string, options: Record<string, unknown>, frame: Matrix4, o: { name?: string; apart?: boolean } = {}): string[] {
  const def = byId.get(id);
  if (!def) throw new Error(`Unknown component "${id}". Use one of: ${COMPONENTS.map((c) => c.id).join(', ')}`);
  const opts = componentOptions(def, options);
  const ids = o.apart && def.pieces ? def.pieces(doc, opts) : [def.build(doc, opts)];
  const kg = def.mass?.(opts);
  ids.forEach((top, i) => {
    const n = getNode(doc, top);
    // most of an engine is its block; its covers share the rest
    if (kg !== undefined) n.kg = ids.length === 1 ? kg : i ? (0.25 * kg) / (ids.length - 1) : 0.75 * kg;
    if (!i) {
      if (o.name?.trim()) n.name = o.name.trim();
      // remember where the component's own origin is inside the body, so it still runs after moves
      n.component = { id, options: opts, origin: decompose(worldMatrix(doc, top).invert()) };
    }
    // part of what was bought, not something to make
    else n.cover = id;
    const t = decompose(frame.clone().multiply(worldMatrix(doc, top)));
    n.position = t.position;
    n.rotation = t.rotation;
  });
  return ids;
}

/** Moves a top-level body so its lowest point is at z and its centre over (x, y). */
export function dropAt(doc: Doc, id: string, box: { min: number[]; max: number[] }, x: number, y: number, z: number): void {
  const n = getNode(doc, id);
  const shift = new Vector3(x - (box.min[0] + box.max[0]) / 2, y - (box.min[1] + box.max[1]) / 2, z - box.min[2]);
  const t = decompose(new Matrix4().makeTranslation(shift.x, shift.y, shift.z).multiply(worldMatrix(doc, id)));
  n.position = t.position;
}

/** The component a body is, its behaviour, and its own frame in world space. */
export function componentOf(doc: Doc, id: string): { def: ComponentDef; behaviour: Behaviour | null; frame: Matrix4 } | null {
  const n = doc.nodes[id];
  const tag = n?.component;
  const def = tag && byId.get(tag.id);
  if (!tag || !def) return null;
  let behaviour: Behaviour | null = null;
  try {
    behaviour = def.behaviour?.(componentOptions(def, tag.options)) ?? null;
  } catch {
    behaviour = null; // options from an older version of the catalogue
  }
  return { def, behaviour, frame: worldMatrix(doc, id).multiply(composeMatrix(tag.origin.position, tag.origin.rotation)) };
}

/** Whether a body is the ready-made belt conveyor. */
export const isConveyor = (doc: Doc, id: string) => doc.nodes[id]?.component?.id === 'conveyor-belt';

/** A component's options, filled in, and its description, for a body that is one. */
export function componentInfo(doc: Doc, id: string): { def: ComponentDef; options: Record<string, string>; frame: Matrix4 } | null {
  const c = componentOf(doc, id);
  if (!c) return null;
  try { return { def: c.def, options: componentOptions(c.def, doc.nodes[id].component!.options), frame: c.frame }; } catch { return null; }
}

/**
 * The covers that came with a component drawn as several bodies, in the order
 * they are made: those that still sit where they were made, so a second engine
 * keeps its own.
 */
export function coversOf(doc: Doc, id: string): string[] {
  const c = componentInfo(doc, id);
  if (!c?.def.pieces || !doc.order.some((x) => doc.nodes[x]?.cover === c.def.id)) return [];
  const bare = createDoc(), was = placeComponent(bare, c.def.id, c.options, c.frame, { apart: true }).slice(1);
  const spot = (d: Doc, x: string) => new Vector3().setFromMatrixPosition(worldMatrix(d, x));
  const free = doc.order.filter((x) => doc.nodes[x].cover === c.def.id);
  const found = was.map((w) => free.find((x) => doc.nodes[x].name === bare.nodes[w].name && spot(doc, x).distanceTo(spot(bare, w)) < 0.5));
  return found.every((x) => x) ? found as string[] : [];
}

/** The line a component turns about: a shaft, a sprocket or a wheel by its own bore, not by its balance, which a keyway moves. */
export function turningLine(doc: Doc, ids: string[]): { at: Vector3; dir: Vector3 } | null {
  for (const id of ids) {
    const c = componentInfo(doc, id);
    if (!c || !(c.def.fit || c.def.sprocket || c.def.id === 'kart-tyre') || c.def.power) continue;
    return { at: new Vector3().setFromMatrixPosition(c.frame), dir: new Vector3(c.def.along === 'x' ? 1 : 0, 0, c.def.along === 'x' ? 0 : 1).transformDirection(c.frame) };
  }
  return null;
}

/** An engine or motor whose shaft runs along a line through a point (world): what it pulls with, and which way it turns about that line. */
export function engineAt(doc: Doc, at: Vector3, axis: Vector3): { body: string; name: string; power: PowerSpec; sign: 1 | -1 } | null {
  for (const id of doc.order) {
    if (!doc.nodes[id]?.visible) continue;
    const c = componentInfo(doc, id), power = c?.def.power?.(c.options);
    if (!c || !power) continue;
    const dir = new Vector3(c.def.along === 'x' ? 1 : 0, 0, c.def.along === 'x' ? 0 : 1).transformDirection(c.frame), o = new Vector3().setFromMatrixPosition(c.frame);
    const along = dir.dot(axis) / (axis.length() || 1), gap = at.clone().sub(o), up = gap.dot(dir), off = gap.addScaledVector(dir, -up).length(), fit = c.def.fit?.(c.options);
    if (Math.abs(along) < 0.98 || off > 3 || (fit && (up < fit.from - 60 || up > fit.to + 60))) continue;
    return { body: id, name: doc.nodes[id].name, power, sign: ((power.turns ?? 1) * Math.sign(along)) as 1 | -1 };
  }
  return null;
}

/** Where a component is bolted down, from its own bolts or the screws Mount gives it. */
export function boltsOf(def: ComponentDef, o: Record<string, string>): BoltSpec | null {
  if (def.bolts) return def.bolts(o);
  const m = def.mount?.(o);
  if (!m?.screws || m.screws.kind === 'standoff') return null;
  return { size: m.screws.size, d: holeSpec(m.screws.size)?.normal ?? 3.4, at: m.screws.at, face: m.face, into: m.into };
}

/** A sprocket: its chain, teeth and pitch radius, and its own frame (it turns about Z, its teeth's middle at the origin). */
export interface SprocketAt { chain: string; teeth: number; r: number; frame: Matrix4 }

/** The sprocket a body is, or holds. */
export function sprocketOf(doc: Doc, id: string): SprocketAt | null {
  for (const n of [id, ...descendants(doc, id)]) {
    if (!doc.nodes[n]?.component) continue;
    const c = componentInfo(doc, n), s = c?.def.sprocket?.(c.options);
    if (s) return { ...s, r: pitchRadius(s.chain, s.teeth), frame: c!.frame };
  }
  return null;
}

/** What a body really weighs in kg where a bought part says so, or null if its shape and material do. */
export function knownKg(doc: Doc, id: string): number | null {
  const n = doc.nodes[id];
  if (!n) return null;
  if (n.kg !== undefined) return n.kg;
  // holes cut in it leave it what it is
  return n.kind === 'combine' && n.op === 'subtract' ? knownKg(doc, n.children[0]) : null;
}

/** The catalogue as text for the assistant. */
export function componentCatalog(): string {
  return COMPONENTS.map((c) => {
    const opts = c.options?.map((o) => `${o.key}: ${o.values.join('|')}${o.range ? ` or any from ${o.range[0]} to ${o.range[1]}` : ''} (default ${o.default})`).join('; ');
    return `- ${c.id}: ${c.name}. ${c.summary} Origin: ${c.origin}.${opts ? ` Options: ${opts}.` : ''}`;
  }).join('\n');
}
