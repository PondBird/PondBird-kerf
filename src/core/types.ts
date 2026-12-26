// Document model. All lengths are millimetres, all angles are degrees.
// The world is Z-up: X to the right, Y away from the viewer, Z up.
import type { Circuit } from '../circuit/types';

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

export type ShapeType =
  | 'box'
  | 'cylinder'
  | 'tube'
  | 'cone'
  | 'sphere'
  | 'torus'
  | 'slot'
  | 'hole'
  | 'gear'
  | 'extrude'
  | 'revolve'
  | 'sweep'
  | 'wedge'
  | 'pyramid'
  | 'polygon'
  | 'star'
  | 'text'
  | 'section'
  | 'belt'
  | 'pipe'
  | 'loft'
  | 'profile_sweep'
  | 'sculpt'
  | 'thread'
  | 'spring'
  | 'sheet'
  | 'electronics';

/**
 * Shapes that can be added directly. A sweep (a cable) is made by Route, along the path it
 * finds; a belt by Belt, round the pulleys it wraps; a thread and a spring come with their components;
 * electronics from Circuit Build.
 */
export const SHAPE_TYPES: ShapeType[] = [
  'box', 'cylinder', 'tube', 'cone', 'sphere', 'torus', 'slot', 'hole', 'gear', 'extrude', 'revolve',
  'wedge', 'pyramid', 'polygon', 'star', 'text', 'section', 'pipe', 'loft', 'profile_sweep', 'sculpt', 'sheet',
];

/** A circuit part in an electronics body: a type of the parts catalogue, its choices, and where its middle stands in the body. */
export interface ElecPart { ref: string; type: string; opts?: Record<string, string>; at: Vec3; turn?: 0 | 90 | 180 | 270 }
/** A printed circuit board, centred on the body's origin with its underside at z 0. Holes are [x, y, diameter]. */
export interface ElecBoard { width: number; height: number; corner: number; color: string; holes: Vec3[] }

/** A pipe's ends: open, sealed flat, or domed. */
export type PipeEnds = 'open' | 'closed' | 'round';
export const PIPE_ENDS: PipeEnds[] = ['open', 'closed', 'round'];
/** How a route turns at its points: a smooth curve through them, straight runs with bends, or sharp mitred corners. */
export type PathCorners = 'smooth' | 'bend' | 'sharp';
export const PATH_CORNERS: PathCorners[] = ['smooth', 'bend', 'sharp'];

/** Which side of its drawn line a bent sheet's thickness is on, going along the line. */
export type SheetSide = 'left' | 'middle' | 'right';
export const SHEET_SIDES: SheetSide[] = ['left', 'middle', 'right'];

/** One cross-section of a loft: an outline in the part's XY plane, at height z. */
export interface LoftProfile {
  z: number;
  points: Vec2[];
}

/** Structural cross-sections: L angle, U channel, square or rectangular box section, T and I beams. */
export type SectionKind = 'angle' | 'channel' | 'box' | 'tee' | 'ibeam';
export const SECTION_KINDS: SectionKind[] = ['angle', 'channel', 'box', 'tee', 'ibeam'];

/**
 * A rounded or bevelled edge. The edge is a straight one between two flat
 * faces, found again on each rebuild by the faces' directions (n1, n2,
 * outward normals in the body's own frame) and the point nearest `at`, so it
 * follows the body when its sizes change.
 */
export interface EdgeMod {
  kind: 'round' | 'chamfer';
  /** Round: radius. Chamfer: how far the bevel reaches across each face. mm. */
  size: number;
  n1: Vec3;
  n2: Vec3;
  at: Vec3;
  /** A curved edge, where a flat face (n1) meets a round side (n2 is that side's normal at `at`). */
  curve?: boolean;
}

export type HoleFit = 'close' | 'normal' | 'loose' | 'tap';
export type HoleHead = 'none' | 'counterbore' | 'countersink';

/** One side's edges bevelled or rounded into an extrusion's two flat faces: `size` in from the edge, `depth` along the extrusion (default size). */
export interface EdgeCut { kind: 'bevel' | 'round'; size: number; depth?: number }
/** An extrusion's edges cut by which way they face in its outline (+y is up). */
export type EdgeCuts = Partial<Record<'up' | 'down' | 'left' | 'right', EdgeCut>>;

/**
 * One form of a sculpted body. Forms melt into those before them; a cut takes its form away, keep leaves only what is inside it.
 * - ball: an egg of `size` (x, y, z). box, cylinder: `size`, edges rounded by `round`, the top `taper` times as wide as the bottom.
 * - torus: `size` is the ring's outside x and y, and its thickness.
 * - limb: a round rod along `path` [x, y, z, thickness], thickening and thinning as it goes (arms, tails, necks, horns).
 * - outline: `rings` seen from the front ([x, z]; a ring inside another is an opening), `depth` front to back; `puff` 0 flat to 1 fully round, or `round` edges.
 * - views: a body with the outline `front` ([x, z]) from the front, and `side` ([y, z]) from the right and `top` ([x, y]) from above when known,
 *   its sections oval (`squareness` 0) to nearly square (1).
 */
export interface SculptItem {
  kind: 'ball' | 'box' | 'cylinder' | 'torus' | 'limb' | 'outline' | 'views';
  op?: 'add' | 'cut' | 'keep';
  at?: Vec3;
  /** Degrees about X, Y, Z. */
  turn?: Vec3;
  /** Scaled about `at`, along its own axes. */
  stretch?: Vec3;
  size?: Vec3;
  round?: number;
  taper?: number;
  path?: number[][];
  rings?: Vec2[][];
  depth?: number;
  puff?: number;
  front?: Vec2[][];
  side?: Vec2[][];
  top?: Vec2[][];
  squareness?: number;
  /** How far it melts into the rest, mm. Unset: the body's blend. */
  blend?: number;
  /** A copy mirrored across the plane through the body's origin square to this axis. */
  mirror?: 'x' | 'y' | 'z';
}
export const SCULPT_KINDS: SculptItem['kind'][] = ['ball', 'box', 'cylinder', 'torus', 'limb', 'outline', 'views'];

/** Every shape parameter the app understands. Which ones apply depends on the shape. */
export interface ShapeParams {
  width?: number;
  depth?: number;
  height?: number;
  corner_radius?: number;
  edge_radius?: number;
  diameter?: number;
  outer_diameter?: number;
  inner_diameter?: number;
  bottom_diameter?: number;
  top_diameter?: number;
  major_diameter?: number;
  minor_diameter?: number;
  length?: number;
  size?: string;
  fit?: HoleFit;
  head?: HoleHead;
  module?: number;
  teeth?: number;
  thickness?: number;
  pressure_angle?: number;
  bore_diameter?: number;
  points?: Vec2[];
  holes?: Vec2[][];
  angle?: number;
  /** Sweep (a cable), pipe and profile sweep: the centre line or route, as points in the body's own frame. */
  path?: Vec3[];
  /**
   * Belt: the pulleys it wraps, as [x, y, radius] in its own plane (it turns about its own Z),
   * in order round the loop, anticlockwise looking down Z. The belt's inside rests on them.
   */
  pulleys?: Vec3[];
  /** Thread: how far it climbs each turn. */
  pitch?: number;
  /** Spring: the wire it is wound from, and how many times it goes round in all, a closed coil at each end included. */
  wire_diameter?: number;
  turns?: number;
  /** Belt that is a roller chain: its size ("#35"), and the middle of every roller in the belt's plane, in order round the loop. */
  chain?: string;
  rollers?: Vec2[];
  /** Polygon: number of sides. Star: number of points. Revolve: flat sides round it (a hexagonal or octagonal bar), 0 for round. */
  sides?: number;
  /** Revolve with flat sides: how far the flats are turned about the axis, degrees. At 0 a corner points along the profile's radius (local X). */
  sides_turn?: number;
  /** Text: the words to raise or engrave (set in capitals). */
  text?: string;
  /** Text: height of the capital letters. */
  letter_height?: number;
  section?: SectionKind;
  /** Box and cylinder: bevel on every edge (box) or on both ends (cylinder). */
  chamfer?: number;
  /** extrude: its edges bevelled or rounded into the two flat faces by which way they face. */
  edge_cuts?: EdgeCuts;
  /** Hollow: wall thickness, 0 for solid. */
  wall?: number;
  /** Hollow: leave the top open, like a box or cup. */
  open_top?: boolean;
  /** Pipe: open, sealed flat, or domed ends. */
  ends?: PipeEnds;
  /** Pipe and sweep: how the route turns at its points. */
  corners?: PathCorners;
  /** Pipe and sweep with bend corners: radius of each bend, on the centre line. Bent sheet: radius on the inside of each bend. */
  bend_radius?: number;
  /** Where the bends are not all the same: the radius of each, one for every point between the ends. */
  bend_radii?: number[];
  /** Bent sheet: the line it follows seen from its edge, in the part's XY plane, with a bend at every point between the ends. */
  line?: Vec2[];
  /** Bent sheet: which side of the line its thickness is on. */
  side?: SheetSide;
  /** Loft: the cross-sections it passes through, from the bottom up. */
  profiles?: LoftProfile[];
  /** Loft: a smooth surface through the sections (else straight between them). Revolve: a smooth curve through the profile's points. */
  smooth?: boolean;
  /** Sculpt: the forms melted together. */
  items?: SculptItem[];
  /** Sculpt: how far forms melt into each other, mm. */
  blend?: number;
  /** Sculpt: the size of its grid, mm (0: a ninetieth of its length). Finer shows smaller things and takes longer. */
  detail?: number;
  /** Electronics: the circuit it comes from, what is on it, and its circuit board if it has one (see circuit/electronics). */
  circuit?: string;
  parts?: ElecPart[];
  board?: ElecBoard;
}

export type CombineOp = 'union' | 'subtract' | 'intersect';

export type PatternSpec =
  | { type: 'linear'; count: number; step: Vec3; count2?: number; step2?: Vec3 }
  | { type: 'circular'; count: number; axis: 'x' | 'y' | 'z'; angle: number }
  /** `alone`: only the mirrored copy, without what it is a mirror of. */
  | { type: 'mirror'; plane: 'xy' | 'yz' | 'xz'; alone?: boolean }
  /**
   * Copies laid on a surface, each at its own place: [x, y, z, rx, ry, rz, size x, y, z, lean, spin, bend x, y], with
   * what is as usual at the end left out. A copy is sized, turned about its own z (spin), leaned towards its y,
   * bent to the surface (1/mm along x and y), then turned and moved to its place. `loose`: not joined, for quick tries.
   */
  | { type: 'places'; places: number[][]; loose?: boolean };

interface NodeBase {
  id: string;
  name: string;
  parent: string | null;
  /** Position relative to the parent group (world for top-level bodies). */
  position: Vec3;
  /** Euler angles in degrees, XYZ order, relative to the parent group. */
  rotation: Vec3;
  visible: boolean;
  material: string;
  color?: string | null;
  /** Set on a component from the library (its top-level body), so it can run. */
  component?: ComponentTag;
  /** What it really weighs, kg: a bought part whose drawn shape and material would say otherwise. */
  kg?: number;
  /** A cover of a ready-made component drawn as a body of its own, so it has its own colour: the component's id. */
  cover?: string;
  /** A piece of a component that turns when it runs: a motor shaft, fan blades, a servo output. */
  rotor?: boolean;
  /** Set on a component fastened to a plate with Mount: what was cut and added, so it can be undone or redone. */
  mount?: MountRecord;
  /** Set on screws, washers, nuts and standoffs that Mount added (one body may hold several). */
  hardware?: HardwareTag;
  /** How a top-level body will be made, for the manufacturing checks. Unset: chosen from its material. */
  make?: MakeSetting;
  /** Set on a wire, tube or hose that Route made: where it runs and why. */
  route?: RouteTag;
  /** Set on a cable clip that Route added: the cable it holds. */
  clip?: { route: string; size: string };
  /**
   * How far routed cables stay from this body. Unset: motors that warm up count
   * as hot, and parts that turn in Run count as moving (their whole swept path).
   */
  keepClear?: 'hot' | 'moving' | 'none';
  /** Edges rounded or bevelled with Round edges. */
  edges?: EdgeMod[];
}

/** One end of a route: a point on a body, and the way the cable leaves it, in the body's own frame. */
export interface RouteEnd {
  body: string;
  at: Vec3;
  dir: Vec3;
  /** A battery's or motor's wire terminal. */
  terminal?: '+' | '-';
}

export interface RouteTag {
  /** The cable type, from the route catalogue. */
  cable: string;
  from: RouteEnd;
  to: RouteEnd;
  /** Clip bodies that hold this cable. */
  clips: string[];
  /** The other wire of a pair routed together (battery to motor). */
  pair?: string;
  /** Measured along the centre line, mm. */
  length: number;
  /** Tightest bend radius on the route, mm. */
  minBend: number;
  /** Things to look at: tight bends, runs close to hot or moving parts, long unsupported spans. */
  notes: string[];
}

/** A direction along one of a body's own axes. */
export type AxisDir = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

/** 3D printing (FDM), CNC machining, injection moulding, or not checked (a bought part). */
export type Process = 'print' | 'cnc' | 'fab' | 'mould' | 'none';

export interface MakeSetting {
  /** Unset: chosen from the material, with only `up` set by hand. */
  process?: Process;
  /**
   * Printing: which of the body's own directions points up on the printer (the opposite face is on the bed).
   * Moulding: the direction the mould opens along. Default +z.
   */
  up?: AxisDir;
}

export interface MountRecord {
  /** The top-level body that was cut. */
  plate: string;
  /** The hole tool inside the plate's cut. */
  cut: string;
  /** The screw, washer, nut and standoff bodies added. */
  hardware: string[];
  /** True when Mount turned a plain plate into a cut body (so removing the mount can turn it back). */
  wrapped: boolean;
  /** Where it was mounted: a point on the plate's face, the face's outward normal, and the turn about it. */
  point: Vec3;
  normal: Vec3;
  spin: number;
  /** Plate thickness at the component's centre. */
  thickness: number;
}

export interface HardwareTag {
  kind: 'screw' | 'washer' | 'nut' | 'standoff';
  size: string;
  length?: number;
  count: number;
}

/** Which library component a body is, and where the component's own origin sits in the body. */
export interface ComponentTag {
  id: string;
  options: Record<string, string>;
  /** The component's origin (see the catalogue) in this node's local frame. */
  origin: { position: Vec3; rotation: Vec3 };
}

export interface PartNode extends NodeBase {
  kind: 'part';
  shape: ShapeType;
  params: ShapeParams;
}

export interface CombineNode extends NodeBase {
  kind: 'combine';
  op: CombineOp;
  /** children[0] is the target body; the rest are tool bodies. */
  children: string[];
  /** Leaves out the specks and slivers a cut along a surface leaves beside its main pieces. */
  tidy?: boolean;
}

export interface PatternNode extends NodeBase {
  kind: 'pattern';
  pattern: PatternSpec;
  children: string[];
}

export type DocNode = PartNode | CombineNode | PatternNode;
export type GroupNode = CombineNode | PatternNode;

/** A flat face of a body, as a plane in the body's own frame: dot(normal, p) = offset. */
export interface FaceRef {
  normal: Vec3;
  offset: number;
}

export interface SimLoad {
  face: FaceRef;
  /** Total force on the face in newtons, world axes. */
  force: Vec3;
}

export type SimResolution = 'coarse' | 'medium' | 'fine';

/** Linear static stress analysis of one top-level body. */
export interface SimSetup {
  body: string | null;
  fixed: FaceRef[];
  loads: SimLoad[];
  resolution: SimResolution;
}

export interface Doc {
  version: 1;
  name: string;
  nodes: Record<string, DocNode>;
  /** Top-level body order. */
  order: string[];
  sim?: SimSetup;
  run?: RunSettings;
  physics?: PhysicsSettings;
  /** How parts move on each other in Simulate: wheels on axles, sliding rods, arms, and what is fixed to what. */
  joints?: Joint[];
  /** Gears, chains, belts and the like between what turns on joints. */
  links?: JointLink[];
  /** Models the assistant wrote as named sizes and parts (see core/program), by name. */
  models?: Record<string, ModelProgram>;
  /** Outlines taken from pictures, by name, for those models: in mm, [across, up]. */
  outlines?: Record<string, SavedOutline>;
  /** Made in Circuit: parts and wires, the code of their boards and the circuit boards made from them. */
  circuits?: Circuit[];
}

/** What makes a joint move by itself. */
export interface JointDrive {
  /** run: keeps going. swing: back and forth over its range. to: goes to a place and stays. keys: moves while a key is held. */
  mode: 'run' | 'swing' | 'to' | 'keys';
  /** rpm, or mm/s for a slide. Its sign is the way round, seen from the tip of the axis: positive is anticlockwise. */
  speed: number;
  /** 'to': degrees or mm from where it is drawn. */
  to?: number;
  /** The most it pushes, N·m or N. Unset: as much as the machine needs. */
  force?: number;
  /** A wheel that drives a machine along: the arrow keys run it forward and back. */
  rolls?: boolean;
  /** 'keys': the two letters that move it one way and the other. */
  keys?: [string, string];
  /** 'run': a motor or engine with only so much pull, so its speed depends on its load. `speed` is what it reaches with none. */
  motor?: JointMotor;
}

export interface JointMotor {
  /** The most it turns with, N·m. */
  torque: number;
  /** W: once it turns fast enough to give this much, its pull falls as it gets faster. Unset: a plain electric motor, whose pull falls evenly from standstill to its top speed. */
  power?: number;
  /** How far below its top speed, as a share of it, it starts to lose its pull. Unset: 0.2. An engine's governor holds it closer. */
  droop?: number;
}

/**
 * Shafts that drive each other: gears in mesh, a chain or belt round two
 * wheels, a differential, a pinion on a rack, a screw in a nut. Each part is
 * fixed to something that turns (or slides) on a joint.
 */
export interface JointLink {
  id: string;
  name: string;
  kind: 'gears' | 'chain' | 'belt' | 'differential' | 'rack' | 'screw';
  /** What drives and what is driven. A differential: what drives it, then its two outputs. */
  parts: string[];
  /** Turns of the driven one for each turn of the first, about their joints' axes (its sign says which way). Racks and screws: mm for each turn. */
  ratio: number;
  /** Teeth of each, where known. */
  teeth?: (number | null)[];
  from?: Joint['from'];
}

/** What pressing a pedal does: opens the throttle, or brakes what turns on these joints (the wheels on the ground, if none are named) with this much, N·m. */
export interface PedalSetting { does: 'throttle' | 'brake'; on?: string[]; torque?: number }

/** Parts that move together on another part, and how. */
export interface Joint {
  id: string;
  name: string;
  /** turn: about an axis (wheels, hinges, cranks). slide: along one (pistons, drawers). fixed: held as if bolted on. */
  kind: 'turn' | 'slide' | 'fixed';
  /** The parts that move as one. `at` and `axis` are in the first one's own frame. */
  parts: string[];
  /** The part it moves on. null: the ground, a wall or a bench. */
  on: string | null;
  at: Vec3;
  axis: Vec3;
  /** How far it goes each way from where it is drawn: degrees, or mm. */
  range?: [number, number];
  drive?: JointDrive;
  /** A wheel that steers, or the knuckle that carries it: degrees each way about the upright through it. The left and right arrow keys turn it. */
  steer?: number;
  /** Which way it turns when the machine it rolls along goes forward, for a wheel that something else drives. */
  way?: 1 | -1;
  /** A pedal: pressed to the far end of its range, and let go back to where it is drawn. */
  pedal?: PedalSetting;
  /** Turns with another joint, as geared to it: this many turns for each of its turns. */
  follows?: { joint: string; ratio: number };
  /** The model of build_model it belongs to, its name there, and what it was made from. */
  from?: { model: string; ref: string; key: string };
}

/** A joint as build_model and add_joints are given it, its numbers perhaps expressions. */
export type JointSpec = Record<string, unknown>;

/** The camera a picture was taken with, as far as projecting through it needs. */
export interface SeenFrom {
  /** The picture's number in the conversation. */
  picture: number;
  /** The outline and its openings in that picture's pixels. */
  rings: Vec2[][];
  right: Vec3; up: Vec3; toward: Vec3; centre: Vec3;
  u: number; v: number; s: number; k: number; cx: number; cy: number;
}

/** An outline with its openings, in mm, and how the picture it came from sees it. */
export interface SavedOutline { points: Vec2[]; holes: Vec2[][]; seen?: SeenFrom }

/** One part of a model program: plain JSON, where any number may be an expression in the named sizes. */
export type PartSpec = Record<string, unknown>;

/** A model as named sizes and parts, so it can be rebuilt with a size changed. */
export interface ModelProgram {
  vars: Record<string, number | string>;
  parts: PartSpec[];
  /** How its parts move on each other, in the short form (see core/joints). */
  joints?: JointSpec[];
  /** By the part's ref: the bodies it made, what it was made from, how they were left, and how many belong to each copy of a repeated part. */
  made: Record<string, { ids: string[]; key: string; left: string; each?: number[] }>;
}

/** How one body behaves in Physics mode. */
export interface PhysicsBodySetting {
  /**
   * 'auto' (the default): joined to the parts it touches, as if glued or bolted.
   * 'loose': rests on and knocks into other parts but is not joined to them.
   * 'fixed': held still where it is, like a part clamped to the bench.
   */
  hold?: 'auto' | 'loose' | 'fixed';
  /** What it really weighs, kg, when it is drawn solid but would be hollow (a car's body). */
  mass?: number;
  /** Spin at the start, rpm about the body's own axis (`spinAxis`, Z unless set). */
  spin?: number;
  spinAxis?: 'x' | 'y' | 'z';
  /** Speed at the start, mm/s, along a world direction. */
  launch?: { speed: number; dir: '+x' | '-x' | '+y' | '-y' | '+z' | '-z' };
  /** Conveyor belts: surface speed, mm/s (negative runs it backwards). */
  beltSpeed?: number;
}

/** Physics mode: the design under gravity, with real masses, friction and motors. */
export interface PhysicsSettings {
  /** Down along -Z, m/s²: 9.81 on Earth, 0 in space. */
  gravity: number;
  /** The ground grid is a floor: parts land on it, and loose ones drawn below it start on it. */
  floor: boolean;
  /** By top-level body id. */
  bodies: Record<string, PhysicsBodySetting>;
  /** Slow motion: the fraction of real time the simulation runs at (1 is real time). */
  speed?: number;
  /** Things move as their joints say even with no motor, battery or servo in the design to move them. */
  pretend?: boolean;
  /** Where it is tried out: the plain grid when left out. */
  environment?: EnvironmentId;
  /** False: no air, so nothing slows down or flies. Left out: the air of the environment. */
  air?: boolean;
  /** Wind, m/s, and which way it blows. */
  wind?: { speed: number; to: '+x' | '-x' | '+y' | '-y' };
}

/** Places to simulate in: see src/physics/environments.ts. */
export type EnvironmentId = 'grid' | 'water' | 'road' | 'house' | 'hills' | 'ice' | 'moon' | 'mars';

/** How a motor, fan or servo is driven in Run mode. */
export interface DriveSetting {
  /** 'supply' (a bench supply at the rated voltage, the default), 'off', or the id of a battery: its pack powers this. */
  power?: string;
  /** DC motors: wires swapped, so it turns the other way. */
  reverse?: boolean;
  /** Steppers: speed in rpm (negative turns the other way). */
  rpm?: number;
  /** Servos: target angle, 0 to 180 degrees. */
  angle?: number;
  /** Servos: swing between 0 and 180 degrees. */
  sweep?: boolean;
  /**
   * DC motors and fans switched by a board: the fraction of the time the
   * supply is on (PWM). The motor sees that fraction of the voltage on average.
   * 0 leaves it unpowered. Set by the digital twin, not stored in designs.
   */
  duty?: number;
}

/** Firmware for a board: an Arduino sketch, or a .hex compiled for an Uno. */
export type FirmwareSetting = { kind: 'sketch'; code: string } | { kind: 'hex'; hex: string; name: string };

/** A microcontroller board in the design: its firmware and what is wired to its pins. */
export interface BoardSetting {
  firmware?: FirmwareSetting;
  /** By device body id: each of its connections (see the twin's roles) to an Uno pin, 0 to 19 (A0 is 14). */
  links: Record<string, Record<string, number>>;
}

export interface RunSettings {
  /** By component body id. */
  drives: Record<string, DriveSetting>;
  /** Boards that run firmware, by board body id. */
  boards?: Record<string, BoardSetting>;
  /** Resisting torque in N·m on a turning body, by its id (for example a wheel that drives a load). */
  loads: Record<string, number>;
  /** How much slower than real time the motion is shown: 'auto' picks a rate you can follow by eye. */
  playback?: 'auto' | number;
}

export function isGroup(n: DocNode): n is GroupNode {
  return n.kind === 'combine' || n.kind === 'pattern';
}
