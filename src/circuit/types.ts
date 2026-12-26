/**
 * Circuit Build's own document: parts with pins, the wires between them, the
 * programs of its boards, and the printed circuit board made from it. A design
 * holds any number of circuits (see `circuits` in core/types).
 *
 * The connections are the truth: which pins are joined by wires, by a
 * breadboard's strips or by a shared net name. The schematic, the coloured 3D
 * view and the PCB are three ways of looking at them.
 */
import type { Vec2, Vec3 } from '../core/types';

export type Turn = 0 | 90 | 180 | 270;

/** Where a part is plugged into a breadboard: the hole its first pin is in. */
export interface Plug { board: string; hole: string; turn: Turn }

export interface CircuitPart {
  /** Its designator, unique in the circuit: R1, U2, M1. Wires name parts by it. */
  ref: string;
  /** Catalogue id. */
  type: string;
  opts: Record<string, string>;
  /** A name of its own: "Left motor". */
  name?: string;
  /** On the schematic, in grid squares (0.1 in), and turned anticlockwise. */
  at: Vec2;
  turn: Turn;
  /** On the bench in the 3D view, mm, when it is not plugged into a breadboard. */
  bench?: { at: Vec2; turn: Turn };
  plug?: Plug;
  /** The body of the design it is, once the circuit is in one. */
  body?: string;
}

/** One end of a wire: a part's pin, or a hole of a breadboard. */
export interface PinRef { part: string; pin: string }

export interface CircuitWire {
  id: string;
  a: PinRef;
  b: PinRef;
  color?: string;
  /** Corners of its line on the schematic, where it was drawn by hand. */
  via?: Vec2[];
}

export type Language = 'arduino' | 'python' | 'verilog' | 'hex';
export interface Program {
  language: Language;
  code: string;
  /** A .hex file's name. */
  file?: string;
}

export type CopperLayer = 'top' | 'bottom';
export interface PcbPlace { at: Vec2; turn: Turn; /** Fixed where it is when the parts are arranged. */ locked?: boolean }
export interface PcbTrack { net: string; layer: CopperLayer; width: number; points: Vec2[]; /** Drawn by hand: rerouting leaves it. */ hand?: boolean }
export interface PcbVia { net: string; at: Vec2; d: number; drill: number }
export interface PcbHole { at: Vec2; d: number }
export interface Pcb {
  width: number;
  height: number;
  corner: number;
  /** Mask colour. */
  color: string;
  /** Smallest gap between copper, and the widths of signal and power tracks, mm. */
  rules: { clearance: number; signal: number; power: number };
  /** Copper filling what is left of each side, joined to this net (usually GND). */
  pour?: { net: string; layers: CopperLayer[] };
  places: Record<string, PcbPlace>;
  tracks: PcbTrack[];
  vias: PcbVia[];
  holes: PcbHole[];
  /** Parts kept off the board, joined to it by a connector instead. */
  off: string[];
}

export interface Circuit {
  id: string;
  name: string;
  parts: CircuitPart[];
  wires: CircuitWire[];
  /** By the part's designator. */
  code: Record<string, Program>;
  pcb?: Pcb;
  /** The bodies of the design it was put in as, to update or take out again. */
  placed?: { as: 'board' | 'circuit'; body: string; bodies: string[] };
}

// ---------------------------------------------------------------- the catalogue

export type PinType = 'power' | 'ground' | 'io' | 'in' | 'out' | 'passive' | 'nc';
export type Side = 'l' | 'r' | 't' | 'b';

export interface PinDef {
  id: string;
  /** mm from the part's middle, seen from above. */
  at: Vec2;
  side?: Side;
  type?: PinType;
  /** Other names it answers to ("GPIO2" for D2). */
  also?: string[];
}

/** A coloured piece of a part, mm, standing on the board or desk at z 0. */
export interface Solid {
  /** box, cylinder, ball, or words printed on something (3D view only). */
  k: 'b' | 'c' | 's' | 't';
  /** Middle in x and y, and the height it starts at (a ball: its middle). */
  at: Vec3;
  /** Box: width, depth, height. Words: width, height. */
  s?: number[];
  d?: number;
  /** Cylinder: its height, and the way it goes (up when left out). A cone's other end. */
  h?: number;
  ax?: 'x' | 'y';
  d2?: number;
  c: string;
  /** Shiny metal, or see-through. */
  m?: 1;
  o?: number;
  /** What moves or lights when it runs: lens, shaft, horn, screen, cap, knob, lever. */
  live?: string;
  text?: string;
}

export type OptionDef = {
  key: string;
  label: string;
  default: string;
  /** Choices; with `free` any number (with k, M, u, n, p) will do too. */
  values?: string[];
  free?: boolean;
  unit?: string;
};

export type PartCategory = 'Boards' | 'Power' | 'Breadboards' | 'Basic' | 'Switches and knobs' | 'Lights and sound' | 'Displays' | 'Motors' | 'Drivers and relays' | 'Sensors' | 'Wireless' | 'Chips' | 'Connectors';
export const PART_CATEGORIES: PartCategory[] = ['Boards', 'Power', 'Breadboards', 'Basic', 'Switches and knobs', 'Lights and sound', 'Displays', 'Motors', 'Drivers and relays', 'Sensors', 'Wireless', 'Chips', 'Connectors'];

export interface PartDef {
  id: string;
  name: string;
  category: PartCategory;
  /** Letter its designators start with. */
  letter: string;
  summary: string;
  /** Words it is also searched by. */
  words?: string;
  options?: OptionDef[];
  pins: PinDef[] | ((o: Record<string, string>) => PinDef[]);
  /** Outside size on the bench or board, mm. */
  size: Vec3 | ((o: Record<string, string>) => Vec3);
  solids: (o: Record<string, string>) => Solid[];
  /** The symbol the schematic draws; a box with its pins round it when left out. */
  symbol?: string;
  /** What it does electrically (see devices). */
  sim: string;
  /** What stands beside its designator: "220 Ω". */
  value?: (o: Record<string, string>) => string;
  /** Its legs go into a breadboard. */
  plugs?: boolean;
  /**
   * On a PCB: 'pads', soldered in by its own legs; 'header', the part is elsewhere and a connector
   * takes its wires; 'none', not on one (breadboards, net names).
   */
  pcb: 'pads' | 'header' | 'none';
  /** A board that runs code: its profile (see boards). */
  runs?: string;
  /** The library component it is in a design, with that component's options. */
  component?: (o: Record<string, string>) => { id: string; options?: Record<string, string> } | null;
  /** Most current through a pin or part, or volts across it, before it is damaged. */
  price?: number;
}
