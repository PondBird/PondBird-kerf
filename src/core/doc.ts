import { Euler, Matrix4, Quaternion, Vector3, MathUtils } from 'three';
import type { EdgeCuts,
  CombineNode, CombineOp, Doc, DocNode, GroupNode, PartNode, PatternNode, PatternSpec, SculptItem, ShapeParams, ShapeType, Vec2, Vec3,
} from './types';
import { PATH_CORNERS, PIPE_ENDS, SCULPT_KINDS, SECTION_KINDS, SHAPE_TYPES, SHEET_SIDES, isGroup } from './types';
import { bentSheet, cleanLine, cornerRadii, keepRadii } from './bends';
import { cleanPath, pathLength, signedArea2 } from './curves';
import { DEFAULT_MATERIAL, isMaterialId } from './materials';
import { CHAINS, CHAIN_SIZES } from './chain';
import { coilProblem } from './helix';
import { CUSTOM_HOLE, HOLE_SIZES, holeGeometry } from './holes';
import { missingGlyphs } from './font';
import { cleanElec, elecName } from '../circuit/electronics';

// ---------------------------------------------------------------------------
// Shapes: defaults, labels and validation
// ---------------------------------------------------------------------------

export const SHAPE_LABEL: Record<ShapeType, string> = {
  box: 'Box', cylinder: 'Cylinder', tube: 'Tube', cone: 'Cone', sphere: 'Sphere', torus: 'Torus',
  slot: 'Slot', hole: 'Hole', gear: 'Spur gear', extrude: 'Extrusion', revolve: 'Revolve', sweep: 'Cable',
  wedge: 'Wedge', pyramid: 'Pyramid', polygon: 'Polygon', star: 'Star', text: 'Text', section: 'Section', belt: 'Belt',
  pipe: 'Pipe', loft: 'Loft', profile_sweep: 'Sweep', sculpt: 'Sculpt',
  thread: 'Screw thread', spring: 'Spring', sheet: 'Bent sheet', electronics: 'Electronics',
};

export const SECTION_LABEL: Record<string, string> = {
  angle: 'L angle', channel: 'U channel', box: 'Box section', tee: 'T section', ibeam: 'I beam',
};

export function defaultParams(shape: ShapeType): ShapeParams {
  switch (shape) {
    case 'box': return { width: 40, depth: 40, height: 20, corner_radius: 0, edge_radius: 0, chamfer: 0, wall: 0, open_top: false };
    case 'cylinder': return { diameter: 20, height: 20, edge_radius: 0, chamfer: 0, wall: 0, open_top: false };
    case 'tube': return { outer_diameter: 30, inner_diameter: 20, height: 20 };
    case 'cone': return { bottom_diameter: 30, top_diameter: 10, height: 30 };
    case 'sphere': return { diameter: 30 };
    case 'torus': return { major_diameter: 40, minor_diameter: 8 };
    case 'slot': return { length: 40, width: 10, height: 5 };
    case 'hole': return { size: 'M6', fit: 'normal', head: 'none', depth: 10, diameter: 6 };
    case 'gear': return { module: 2, teeth: 20, thickness: 10, pressure_angle: 20, bore_diameter: 8 };
    case 'extrude': return { points: [[0, 0], [40, 0], [40, 6], [6, 6], [6, 30], [0, 30]], holes: [], height: 20, corner_radius: 0, wall: 0, open_top: false };
    case 'revolve': return { points: [[0, 0], [20, 0], [20, 5], [7, 5], [7, 25], [0, 25]], angle: 360, smooth: false };
    case 'sweep': return { path: [[0, 0, 0], [0, 0, 20]], diameter: 2 };
    case 'wedge': return { width: 30, depth: 40, height: 20 };
    case 'pyramid': return { width: 30, depth: 30, height: 25 };
    case 'polygon': return { sides: 6, diameter: 30, height: 10, corner_radius: 0, wall: 0, open_top: false };
    case 'star': return { sides: 5, outer_diameter: 40, inner_diameter: 18, height: 5 };
    case 'text': return { text: 'KERF', letter_height: 10, height: 2 };
    case 'section': return { section: 'angle', width: 20, height: 20, thickness: 3, length: 100, corner_radius: 0 };
    case 'thread': return { diameter: 6, pitch: 1, length: 20 };
    case 'sheet': return { line: [[0, 0], [60, 0], [60, 40]], thickness: 3, width: 40, bend_radius: 5, side: 'left' };
    case 'spring': return { outer_diameter: 15, wire_diameter: 1.5, length: 40, turns: 8 };
    case 'electronics': return { parts: [{ ref: 'U1', type: 'arduino-uno', at: [0, 0, 0] }] };
    case 'belt': return { pulleys: [[0, 0, 15], [100, 0, 15]], width: 40, thickness: 2 };
    case 'pipe': return { path: [[0, 0, 0], [50, 0, 0], [80, 30, 20], [80, 70, 20]], diameter: 10, wall: 1.5, ends: 'open', corners: 'smooth', bend_radius: 15 };
    case 'loft': return {
      profiles: [
        { z: 0, points: [[-20, -20], [20, -20], [20, 20], [-20, 20]] },
        { z: 40, points: ringPoints(12, 32) },
      ],
      smooth: true, wall: 0, open_top: false,
    };
    case 'profile_sweep': return { points: [[-6, -3], [6, -3], [6, 3], [-6, 3]], holes: [], path: [[0, 0, 0], [40, 0, 0], [70, 30, 0], [70, 60, 15]], corners: 'smooth', bend_radius: 15 };
    case 'sculpt': return {
      items: [
        { kind: 'ball', at: [0, 0, 16], size: [46, 32, 32] },
        { kind: 'ball', at: [17, 0, 38], size: [24, 22, 22] },
        { kind: 'limb', path: [[-16, 0, 18, 14], [-26, 0, 28, 8], [-32, 0, 40, 4]] },
      ],
      blend: 8, detail: 0,
    };
  }
}

/** A circle as an outline of `n` points, centred on the origin. */
export function ringPoints(r: number, n = 32, cx = 0, cy = 0): Vec2[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [Math.round((cx + r * Math.cos(a)) * 1e4) / 1e4, Math.round((cy + r * Math.sin(a)) * 1e4) / 1e4] as Vec2;
  });
}

/** Keys that belong to each shape, in display order. */
export const SHAPE_KEYS: Record<ShapeType, (keyof ShapeParams)[]> = {
  box: ['width', 'depth', 'height', 'corner_radius', 'edge_radius', 'chamfer', 'wall', 'open_top'],
  cylinder: ['diameter', 'height', 'edge_radius', 'chamfer', 'wall', 'open_top'],
  tube: ['outer_diameter', 'inner_diameter', 'height'],
  cone: ['bottom_diameter', 'top_diameter', 'height'],
  sphere: ['diameter'],
  torus: ['major_diameter', 'minor_diameter'],
  slot: ['length', 'width', 'height'],
  hole: ['size', 'diameter', 'fit', 'head', 'depth'],
  gear: ['module', 'teeth', 'thickness', 'pressure_angle', 'bore_diameter'],
  extrude: ['points', 'holes', 'height', 'corner_radius', 'edge_radius', 'chamfer', 'wall', 'open_top'],
  revolve: ['points', 'angle', 'smooth', 'sides', 'sides_turn'],
  sweep: ['diameter', 'path'],
  wedge: ['width', 'depth', 'height'],
  pyramid: ['width', 'depth', 'height'],
  polygon: ['sides', 'diameter', 'height', 'corner_radius', 'wall', 'open_top'],
  star: ['sides', 'outer_diameter', 'inner_diameter', 'height'],
  text: ['text', 'letter_height', 'height'],
  section: ['section', 'width', 'height', 'thickness', 'length', 'corner_radius'],
  belt: ['width', 'thickness'],
  pipe: ['diameter', 'wall', 'ends', 'corners', 'bend_radius', 'bend_radii', 'path'],
  loft: ['profiles', 'smooth', 'wall', 'open_top'],
  profile_sweep: ['points', 'holes', 'corners', 'bend_radius', 'bend_radii', 'path'],
  sculpt: ['items', 'blend', 'detail'],
  thread: ['diameter', 'pitch', 'length'],
  spring: ['outer_diameter', 'wire_diameter', 'length', 'turns'],
  sheet: ['thickness', 'width', 'bend_radius', 'bend_radii', 'side', 'line'],
  electronics: [],
};

function pos(name: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`${name} must be a number greater than 0 (got ${JSON.stringify(v)})`);
  return v;
}
function nonNeg(name: string, v: unknown): number {
  if (v === undefined || v === null) return 0;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`${name} must be 0 or more (got ${JSON.stringify(v)})`);
  return v;
}
function polygon(name: string, v: unknown, min = 3): Vec2[] {
  if (!Array.isArray(v) || v.length < min) throw new Error(`${name} must be a list of at least ${min} [x, y] points`);
  return v.map((p, i) => {
    if (!Array.isArray(p) || p.length !== 2 || !p.every((c) => typeof c === 'number' && Number.isFinite(c))) {
      throw new Error(`${name}[${i}] must be an [x, y] pair of numbers`);
    }
    return [p[0], p[1]] as Vec2;
  });
}

/** A route: at least `min` [x, y, z] points, not all in one place. */
function path3(name: string, v: unknown, min = 2): Vec3[] {
  if (!Array.isArray(v) || v.length < min) throw new Error(`${name} must be a list of at least ${min} [x, y, z] points`);
  const out = v.map((q, i) => {
    if (!Array.isArray(q) || q.length !== 3 || !q.every((c) => typeof c === 'number' && Number.isFinite(c))) {
      throw new Error(`${name}[${i}] must be an [x, y, z] triple of numbers`);
    }
    return [q[0], q[1], q[2]] as Vec3;
  });
  if (cleanPath(out).length < 2) throw new Error(`${name} needs at least two different points`);
  return out;
}

function oneOf<T extends string>(name: string, v: unknown, options: readonly T[]): T {
  if (!options.includes(v as T)) throw new Error(`${name} must be ${options.slice(0, -1).join(', ')} or ${options[options.length - 1]}`);
  return v as T;
}

/** The radius of each bend, where they are not all the same: `n` points have n − 2 corners. */
function radii(p: ShapeParams, all: number, n: number, least: number, why: string): number[] | undefined {
  if (p.bend_radii === undefined || p.bend_radii === null) return undefined;
  if (!Array.isArray(p.bend_radii) || p.bend_radii.some((r) => r !== null && (typeof r !== 'number' || !Number.isFinite(r)))) throw new Error('bend_radii must be a list with the radius of each bend, in order along the line');
  if (!p.bend_radii.length) return undefined;
  const list = cornerRadii(n, all, p.bend_radii);
  const low = list.findIndex((r) => r < least);
  if (low >= 0) throw new Error(`Bend ${low + 1} is too tight: ${why}`);
  return list;
}

/** An outline with no area, or one that crosses itself, cannot be built. */
function hasArea(name: string, pts: Vec2[]) {
  if (Math.abs(signedArea2(pts)) < 1e-6) throw new Error(`${name} has no area: its points must go round a space`);
}

function int(name: string, v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  const n = Math.round(v);
  if (n < min || n > max) throw new Error(`${name} must be from ${min} to ${max} (got ${n})`);
  return n;
}

/** Hollow: wall thickness and an open top, checked against the space inside. */
function hollow(out: ShapeParams, p: ShapeParams, across: number, height: number) {
  out.wall = nonNeg('wall', p.wall);
  out.open_top = !!p.open_top;
  if (out.wall > 0) {
    if (out.wall * 2 >= across) throw new Error(`wall must be less than half the width (${across / 2} mm), or the inside is closed up`);
    if (out.open_top ? out.wall >= height : out.wall * 2 >= height) throw new Error(`wall is too thick for a height of ${height} mm`);
  }
}

/** Keeps a radius for each bend, or one for all when they are the same. */
function sameOrEach(out: ShapeParams, list: number[]) {
  const k = keepRadii(list, out.bend_radius!);
  out.bend_radius = k.bend_radius;
  if (k.bend_radii.length) out.bend_radii = k.bend_radii;
}

/** Fills defaults and validates. Throws an Error that explains what is wrong. */
export function normalizeParams(shape: ShapeType, input: ShapeParams): ShapeParams {
  const d = defaultParams(shape);
  const p: ShapeParams = { ...d, ...stripUndefined(input) };
  const out: ShapeParams = {};
  switch (shape) {
    case 'box': {
      out.width = pos('width', p.width);
      out.depth = pos('depth', p.depth);
      out.height = pos('height', p.height);
      out.corner_radius = nonNeg('corner_radius', p.corner_radius);
      out.edge_radius = nonNeg('edge_radius', p.edge_radius);
      out.chamfer = nonNeg('chamfer', p.chamfer);
      const minWD = Math.min(out.width, out.depth);
      if (out.corner_radius * 2 >= minWD) throw new Error(`corner_radius must be less than half of the smaller of width and depth (${minWD / 2} mm)`);
      const minAll = Math.min(out.width, out.depth, out.height);
      if (out.edge_radius * 2 >= minAll) throw new Error(`edge_radius must be less than half of the smallest dimension (${minAll / 2} mm)`);
      if (out.chamfer * 2 >= minAll) throw new Error(`chamfer must be less than half of the smallest dimension (${minAll / 2} mm)`);
      if (out.chamfer > 0 && out.edge_radius > 0) throw new Error('Use edge_radius or chamfer, not both: set one of them to 0');
      hollow(out, p, minWD, out.height);
      break;
    }
    case 'cylinder': {
      out.diameter = pos('diameter', p.diameter);
      out.height = pos('height', p.height);
      out.edge_radius = nonNeg('edge_radius', p.edge_radius);
      out.chamfer = nonNeg('chamfer', p.chamfer);
      const lim = Math.min(out.diameter / 2, out.height / 2);
      if (out.edge_radius >= lim) throw new Error(`edge_radius must be less than ${lim} mm (half the diameter or height)`);
      if (out.chamfer >= lim) throw new Error(`chamfer must be less than ${lim} mm (half the diameter or height)`);
      if (out.chamfer > 0 && out.edge_radius > 0) throw new Error('Use edge_radius or chamfer, not both: set one of them to 0');
      hollow(out, p, out.diameter, out.height);
      break;
    }
    case 'wedge':
    case 'pyramid':
      out.width = pos('width', p.width);
      out.depth = pos('depth', p.depth);
      out.height = pos('height', p.height);
      break;
    case 'polygon': {
      out.sides = int('sides', p.sides, 3, 64);
      out.diameter = pos('diameter', p.diameter);
      out.height = pos('height', p.height);
      out.corner_radius = nonNeg('corner_radius', p.corner_radius);
      const flats = out.diameter * Math.cos(Math.PI / out.sides);
      if (out.corner_radius * 2 >= flats) throw new Error(`corner_radius must be less than ${fmtMm(flats / 2)} mm`);
      hollow(out, p, flats, out.height);
      break;
    }
    case 'star':
      out.sides = int('points', p.sides, 3, 40);
      out.outer_diameter = pos('outer_diameter', p.outer_diameter);
      out.inner_diameter = pos('inner_diameter', p.inner_diameter);
      out.height = pos('height', p.height);
      if (out.inner_diameter >= out.outer_diameter) throw new Error('inner_diameter (where the points meet) must be smaller than outer_diameter (the tips)');
      break;
    case 'text': {
      const text = String(p.text ?? '').replace(/\s+/g, ' ').trim();
      if (!text) throw new Error('text must have at least one letter or number');
      if (text.length > 80) throw new Error('text can be at most 80 characters long');
      const missing = missingGlyphs(text);
      if (missing.length) throw new Error(`The text font has no ${missing.map((c) => `"${c}"`).join(', ')}. Letters, numbers and . , - + : ! ? / ( ) # % & ° are available.`);
      out.text = text;
      out.letter_height = pos('letter_height', p.letter_height);
      out.height = pos('height', p.height);
      break;
    }
    case 'section': {
      if (!SECTION_KINDS.includes(p.section as never)) throw new Error(`section must be one of ${SECTION_KINDS.join(', ')}`);
      out.section = p.section;
      out.width = pos('width', p.width);
      out.height = pos('height', p.height);
      out.thickness = pos('thickness', p.thickness);
      out.length = pos('length', p.length);
      out.corner_radius = nonNeg('corner_radius', p.corner_radius);
      const lim = out.section === 'box' ? Math.min(out.width, out.height) / 2 : Math.min(out.width, out.height);
      if (out.thickness >= lim) throw new Error(`thickness must be less than ${fmtMm(lim)} mm for this section`);
      break;
    }
    case 'tube':
      out.outer_diameter = pos('outer_diameter', p.outer_diameter);
      out.inner_diameter = pos('inner_diameter', p.inner_diameter);
      out.height = pos('height', p.height);
      if (out.inner_diameter >= out.outer_diameter) throw new Error('inner_diameter must be smaller than outer_diameter');
      break;
    case 'cone':
      out.bottom_diameter = nonNeg('bottom_diameter', p.bottom_diameter);
      out.top_diameter = nonNeg('top_diameter', p.top_diameter);
      out.height = pos('height', p.height);
      if (out.bottom_diameter === 0 && out.top_diameter === 0) throw new Error('A cone needs a bottom_diameter or top_diameter greater than 0');
      break;
    case 'sphere':
      out.diameter = pos('diameter', p.diameter);
      break;
    case 'torus':
      out.major_diameter = pos('major_diameter', p.major_diameter);
      out.minor_diameter = pos('minor_diameter', p.minor_diameter);
      if (out.minor_diameter >= out.major_diameter) throw new Error('minor_diameter must be smaller than major_diameter');
      break;
    case 'slot':
      out.length = pos('length', p.length);
      out.width = pos('width', p.width);
      out.height = pos('height', p.height);
      if (out.length <= out.width) throw new Error('A slot\'s length (end to end) must be greater than its width');
      break;
    case 'hole': {
      out.size = String(p.size ?? '').toUpperCase();
      if (!HOLE_SIZES.includes(out.size)) throw new Error(`size must be one of ${HOLE_SIZES.join(', ')} (CUSTOM takes any diameter)`);
      if (!['close', 'normal', 'loose', 'tap'].includes(p.fit as string)) throw new Error('fit must be close, normal, loose or tap');
      if (!['none', 'counterbore', 'countersink'].includes(p.head as string)) throw new Error('head must be none, counterbore or countersink');
      out.fit = p.fit;
      out.head = out.size === CUSTOM_HOLE ? 'none' : p.head;
      out.depth = pos('depth', p.depth);
      out.diameter = pos('diameter', p.diameter);
      const g = holeGeometry(out.size, out.fit, out.head, out.diameter);
      if (g.headDepth >= out.depth) throw new Error(`depth must be greater than the ${g.head} depth (${g.headDepth.toFixed(2)} mm)`);
      break;
    }
    case 'gear':
      out.module = pos('module', p.module);
      out.teeth = Math.round(pos('teeth', p.teeth));
      if (out.teeth < 6 || out.teeth > 300) throw new Error('teeth must be between 6 and 300');
      out.thickness = pos('thickness', p.thickness);
      out.pressure_angle = pos('pressure_angle', p.pressure_angle);
      if (out.pressure_angle < 10 || out.pressure_angle > 35) throw new Error('pressure_angle must be between 10° and 35°');
      out.bore_diameter = nonNeg('bore_diameter', p.bore_diameter);
      if (out.bore_diameter >= out.module * (out.teeth - 2.5)) throw new Error('bore_diameter must be smaller than the root diameter');
      break;
    case 'extrude': {
      out.points = polygon('points', p.points);
      out.holes = (Array.isArray(p.holes) ? p.holes : []).map((h, i) => polygon(`holes[${i}]`, h));
      out.height = pos('height', p.height);
      out.corner_radius = nonNeg('corner_radius', p.corner_radius);
      // the edges round its two flat faces
      if (p.edge_radius !== undefined) out.edge_radius = nonNeg('edge_radius', p.edge_radius);
      if (p.chamfer !== undefined) out.chamfer = nonNeg('chamfer', p.chamfer);
      if ((out.edge_radius ?? 0) > 0 && (out.chamfer ?? 0) > 0) throw new Error('Use edge_radius or chamfer, not both: set one of them to 0');
      if (Math.max(out.edge_radius ?? 0, out.chamfer ?? 0) * 2 >= out.height) throw new Error(`edge_radius and chamfer must be less than half the height (${out.height / 2} mm)`);
      if (p.edge_cuts !== undefined && p.edge_cuts !== null) {
        if (typeof p.edge_cuts !== 'object' || Array.isArray(p.edge_cuts)) throw new Error('edge_cuts is an object such as {"up": {"kind": "bevel", "size": 4}, "down": {"kind": "round", "size": 2}}');
        const cuts: EdgeCuts = {};
        for (const [side, c] of Object.entries(p.edge_cuts as Record<string, unknown>)) {
          if (!['up', 'down', 'left', 'right'].includes(side)) throw new Error(`edge_cuts sides are up, down, left and right, not "${side}"`);
          if (!c) continue;
          const e = c as Record<string, unknown>;
          const kind = oneOf(`edge_cuts.${side}.kind`, e.kind ?? 'bevel', ['bevel', 'round'] as const);
          const size = nonNeg(`edge_cuts.${side}.size`, e.size);
          if (!size) continue;
          const depth = e.depth === undefined ? undefined : pos(`edge_cuts.${side}.depth`, e.depth);
          if ((depth ?? size) * 2 >= out.height) throw new Error(`edge_cuts.${side} must reach less than half the height (${out.height / 2} mm) into the part`);
          cuts[side as keyof EdgeCuts] = { kind, size, ...(depth !== undefined ? { depth } : {}) };
        }
        if (Object.keys(cuts).length) out.edge_cuts = cuts;
      }
      const xs = out.points.map((q) => q[0]), ys = out.points.map((q) => q[1]);
      hollow(out, p, Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)), out.height);
      if (out.wall! > 0 && Math.max(out.edge_radius ?? 0, out.chamfer ?? 0) > 0) throw new Error('A hollow extrusion cannot have rounded or bevelled face edges: set wall to 0, or edge_radius and chamfer to 0');
      break;
    }
    case 'revolve': {
      out.points = polygon('points', p.points);
      if (out.points.some(([r]) => r < 0)) throw new Error('revolve points are [radius, z] pairs; radius must be 0 or more');
      const a = p.angle ?? 360;
      if (typeof a !== 'number' || a <= 0 || a > 360) throw new Error('angle must be greater than 0 and at most 360 degrees');
      out.angle = a;
      out.smooth = !!p.smooth;
      out.sides = p.sides ? int('sides', p.sides, 3, 64) : 0;
      const turn = p.sides_turn ?? 0;
      if (typeof turn !== 'number' || !Number.isFinite(turn)) throw new Error('sides_turn must be a number of degrees');
      out.sides_turn = ((turn % 360) + 360) % 360;
      break;
    }
    case 'pipe': {
      out.diameter = pos('diameter', p.diameter);
      out.wall = nonNeg('wall', p.wall);
      if (out.wall * 2 >= out.diameter) throw new Error(`wall must be less than half the diameter (${fmtMm(out.diameter / 2)} mm); 0 makes a solid rod`);
      out.ends = oneOf('ends', p.ends ?? 'open', PIPE_ENDS);
      out.corners = oneOf('corners', p.corners ?? 'smooth', PATH_CORNERS);
      out.bend_radius = pos('bend_radius', p.bend_radius);
      if (out.corners === 'bend' && out.bend_radius < out.diameter / 2) throw new Error(`bend_radius must be at least half the diameter (${fmtMm(out.diameter / 2)} mm), or the inside of each bend folds over`);
      out.path = path3('path', p.path);
      if (out.corners === 'bend') {
        const list = radii(p, out.bend_radius, out.path.length, out.diameter / 2, `its radius must be at least half the diameter (${fmtMm(out.diameter / 2)} mm), or its inside folds over`);
        if (list) sameOrEach(out, list);
      }
      if (out.ends === 'closed' && out.wall > 0 && pathLength(out.path) <= out.wall * 2) throw new Error('The route is too short for sealed ends that thick');
      break;
    }
    case 'profile_sweep': {
      out.points = polygon('points', p.points);
      hasArea('points', out.points);
      out.holes = (Array.isArray(p.holes) ? p.holes : []).map((h, i) => polygon(`holes[${i}]`, h));
      out.corners = oneOf('corners', p.corners ?? 'smooth', PATH_CORNERS);
      out.bend_radius = pos('bend_radius', p.bend_radius);
      out.path = path3('path', p.path);
      if (out.corners === 'bend') {
        const list = radii(p, out.bend_radius, out.path.length, 0.01, 'its radius must be greater than 0');
        if (list) sameOrEach(out, list);
      }
      break;
    }
    case 'sheet': {
      out.thickness = pos('thickness', p.thickness);
      out.width = pos('width', p.width);
      out.bend_radius = nonNeg('bend_radius', p.bend_radius);
      out.side = oneOf('side', p.side ?? 'left', SHEET_SIDES);
      const line = polygon('line', p.line, 2);
      const got = cleanLine(line, radii(p, out.bend_radius, line.length, 0, 'its radius cannot be less than 0') ?? cornerRadii(line.length, out.bend_radius));
      if (got.line.length < 2) throw new Error('line needs at least two different points');
      out.line = got.line;
      if (p.bend_radii?.length) sameOrEach(out, got.radii);
      const { problem } = bentSheet(out.line, out.thickness, out.side, got.radii);
      if (problem) throw new Error(problem);
      break;
    }
    case 'loft': {
      const list = p.profiles;
      if (!Array.isArray(list) || list.length < 2) throw new Error('profiles must be a list of at least 2 sections, each { z, points }');
      out.profiles = list.map((q, i) => {
        if (!q || typeof q !== 'object' || typeof q.z !== 'number' || !Number.isFinite(q.z)) throw new Error(`profiles[${i}] needs a height z`);
        const points = polygon(`profiles[${i}].points`, q.points);
        if (points.length > 400) throw new Error(`profiles[${i}] has ${points.length} points; use at most 400`);
        hasArea(`profiles[${i}]`, points);
        return { z: q.z, points };
      });
      for (let i = 1; i < out.profiles.length; i++) {
        if (!(out.profiles[i].z > out.profiles[i - 1].z)) throw new Error('profiles must go up: each section\'s z higher than the one before');
      }
      out.smooth = p.smooth ?? true;
      out.wall = nonNeg('wall', p.wall);
      out.open_top = !!p.open_top;
      if (out.wall > 0) {
        const span = (pts: Vec2[]) => Math.min(Math.max(...pts.map((q) => q[0])) - Math.min(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1])) - Math.min(...pts.map((q) => q[1])));
        const narrowest = Math.min(...out.profiles.map((q) => span(q.points)));
        if (out.wall * 2 >= narrowest) throw new Error(`wall must be less than half the narrowest section (${fmtMm(narrowest / 2)} mm)`);
        const pr = out.profiles;
        if (out.wall >= pr[1].z - pr[0].z) throw new Error('wall is thicker than the gap between the first two sections');
        if (!out.open_top && out.wall >= pr[pr.length - 1].z - pr[pr.length - 2].z) throw new Error('wall is thicker than the gap between the last two sections');
      }
      break;
    }
    case 'sculpt': {
      const list = p.items;
      if (!Array.isArray(list) || !list.length) throw new Error('items must be a list of at least 1 form, each { kind, ... }');
      if (list.length > 200) throw new Error(`A sculpt takes at most 200 items (got ${list.length}): make it in several bodies`);
      out.items = list.map((it, i) => sculptItem(`items[${i}]`, it));
      if ((out.items[0].op ?? 'add') !== 'add') throw new Error('items[0] must add material: there is nothing to cut yet');
      out.blend = nonNeg('blend', p.blend);
      out.detail = nonNeg('detail', p.detail);
      if (out.detail > 0 && out.detail < 0.05) throw new Error('detail must be at least 0.05 mm (or 0 to choose it by the size)');
      break;
    }
    case 'electronics':
      return cleanElec(p);
    case 'thread': {
      out.diameter = pos('diameter', p.diameter);
      out.pitch = pos('pitch', p.pitch);
      out.length = pos('length', p.length);
      if (out.pitch > out.diameter / 2) throw new Error(`pitch must be at most half the diameter (${fmtMm(out.diameter / 2)} mm)`);
      if (out.length / out.pitch > 400) throw new Error('That thread goes round more than 400 times: make it coarser or shorter');
      break;
    }
    case 'spring': {
      out.outer_diameter = pos('outer_diameter', p.outer_diameter);
      out.wire_diameter = pos('wire_diameter', p.wire_diameter);
      out.length = pos('length', p.length);
      out.turns = pos('turns', p.turns);
      if (out.turns > 100) throw new Error('turns must be at most 100');
      const wrong = coilProblem({ outer: out.outer_diameter, wire: out.wire_diameter, length: out.length, turns: out.turns });
      if (wrong) throw new Error(wrong[0].toUpperCase() + wrong.slice(1));
      break;
    }
    case 'belt': {
      out.width = pos('width', p.width);
      out.thickness = pos('thickness', p.thickness);
      const list = p.pulleys;
      if (!Array.isArray(list) || list.length < 2) throw new Error('pulleys must be a list of at least 2 [x, y, radius] triples');
      out.pulleys = list.map((q, i) => {
        if (!Array.isArray(q) || q.length !== 3 || !q.every((c) => typeof c === 'number' && Number.isFinite(c))) {
          throw new Error(`pulleys[${i}] must be an [x, y, radius] triple of numbers`);
        }
        if (q[2] <= 0) throw new Error(`pulleys[${i}] radius must be greater than 0`);
        return [q[0], q[1], q[2]] as Vec3;
      });
      if (p.chain !== undefined) {
        if (!CHAINS[p.chain]) throw new Error(`chain must be one of ${CHAIN_SIZES.join(', ')}`);
        if (!Array.isArray(p.rollers) || p.rollers.length < 6 || p.rollers.length % 2 || p.rollers.length > 2000 || !p.rollers.every((q) => Array.isArray(q) && q.length === 2 && q.every((c) => Number.isFinite(c)))) throw new Error('rollers must be an even number of [x, y] points');
        out.chain = p.chain;
        out.rollers = p.rollers.map(([x, y]) => [x, y] as Vec2);
      }
      for (let i = 0; i < out.pulleys.length; i++) {
        for (let j = i + 1; j < out.pulleys.length; j++) {
          const [a, b] = [out.pulleys[i], out.pulleys[j]];
          if (Math.hypot(a[0] - b[0], a[1] - b[1]) < a[2] + b[2] + 0.5) throw new Error(`pulleys ${i} and ${j} overlap: a belt needs a gap between them`);
        }
      }
      break;
    }
    case 'sweep': {
      out.diameter = pos('diameter', p.diameter);
      const path = p.path;
      if (!Array.isArray(path) || path.length < 2) throw new Error('path must be a list of at least 2 [x, y, z] points');
      out.path = path.map((q, i) => {
        if (!Array.isArray(q) || q.length !== 3 || !q.every((c) => typeof c === 'number' && Number.isFinite(c))) {
          throw new Error(`path[${i}] must be an [x, y, z] triple of numbers`);
        }
        return [q[0], q[1], q[2]] as Vec3;
      });
      break;
    }
  }
  return out;
}

/** One form of a sculpt, checked: only the settings its kind uses are kept. */
function sculptItem(name: string, it: SculptItem): SculptItem {
  if (!it || typeof it !== 'object') throw new Error(`${name} must be an object with a kind`);
  const out: SculptItem = { kind: oneOf(`${name}.kind`, it.kind, SCULPT_KINDS) };
  const triple = (key: string, v: unknown, above?: number): Vec3 => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => typeof c === 'number' && Number.isFinite(c))) throw new Error(`${name}.${key} must be [x, y, z] numbers`);
    if (above !== undefined && v.some((c) => c <= above)) throw new Error(`${name}.${key} must be greater than ${above}`);
    return [v[0], v[1], v[2]];
  };
  const rings = (key: string, v: unknown): Vec2[][] => {
    // one outline may be given bare
    const list = Array.isArray(v) && Array.isArray(v[0]) && typeof v[0][0] === 'number' ? [v] : v;
    if (!Array.isArray(list) || !list.length) throw new Error(`${name}.${key} must be a list of outlines, each a list of points`);
    return list.map((r, k) => {
      const pts = polygon(`${name}.${key}[${k}]`, r);
      if (pts.length > 600) throw new Error(`${name}.${key}[${k}] has ${pts.length} points; use at most 600`);
      hasArea(`${name}.${key}[${k}]`, pts);
      return pts;
    });
  };
  if (it.op && it.op !== 'add') out.op = oneOf(`${name}.op`, it.op, ['add', 'cut', 'keep'] as const);
  if (it.at) out.at = triple('at', it.at);
  if (it.turn?.some((v) => v)) out.turn = triple('turn', it.turn);
  if (it.stretch?.some((v) => v !== 1)) out.stretch = triple('stretch', it.stretch, 0);
  if (it.blend !== undefined && it.blend !== null) out.blend = nonNeg(`${name}.blend`, it.blend);
  if (it.mirror) out.mirror = oneOf(`${name}.mirror`, it.mirror, ['x', 'y', 'z'] as const);
  switch (out.kind) {
    case 'torus':
      out.size = triple('size', it.size, 0);
      if (out.size[2] * 2 >= Math.min(out.size[0], out.size[1])) throw new Error(`${name}.size: the ring's thickness must be less than half its width`);
      break;
    case 'box':
    case 'cylinder':
      if (it.round) out.round = nonNeg(`${name}.round`, it.round);
      if (it.taper !== undefined && it.taper !== 1) out.taper = Math.max(0.02, nonNeg(`${name}.taper`, it.taper));
      out.size = triple('size', it.size, 0);
      break;
    case 'ball':
      out.size = triple('size', it.size, 0);
      break;
    case 'limb': {
      const path = it.path;
      if (!Array.isArray(path) || path.length < 2) throw new Error(`${name}.path must be a list of at least 2 [x, y, z, thickness] points`);
      out.path = path.map((q, k) => {
        if (!Array.isArray(q) || q.length !== 4 || !q.every((c) => typeof c === 'number' && Number.isFinite(c)) || q[3] <= 0) throw new Error(`${name}.path[${k}] must be [x, y, z, thickness], with a thickness over 0`);
        return [q[0], q[1], q[2], q[3]];
      });
      break;
    }
    case 'outline':
      out.rings = rings('rings', it.rings);
      out.depth = pos(`${name}.depth`, it.depth);
      if (it.puff) out.puff = Math.min(1, nonNeg(`${name}.puff`, it.puff));
      else if (it.round) out.round = nonNeg(`${name}.round`, it.round);
      break;
    case 'views':
      out.front = rings('front', it.front);
      if (it.side) out.side = rings('side', it.side);
      if (it.top) out.top = rings('top', it.top);
      if (!it.side && !it.top) out.depth = pos(`${name}.depth`, it.depth);
      if (it.squareness !== undefined) out.squareness = Math.min(1, nonNeg(`${name}.squareness`, it.squareness));
      break;
  }
  return out;
}

const fmtMm = (v: number) => String(Math.round(v * 100) / 100);

function stripUndefined<T extends object>(o: T): Partial<T> {
  const r: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null) (r as any)[k] = v;
  return r;
}

// ---------------------------------------------------------------------------
// Document helpers
// ---------------------------------------------------------------------------

export function createDoc(name = 'Untitled design'): Doc {
  return { version: 1, name, nodes: {}, order: [] };
}

const ID_PREFIX: Record<string, string> = {
  box: 'box', cylinder: 'cyl', tube: 'tube', cone: 'cone', sphere: 'sph', torus: 'tor', slot: 'slot', hole: 'hole',
  gear: 'gear', extrude: 'ext', revolve: 'rev', combine: 'comb', pattern: 'pat', belt: 'belt',
  pipe: 'pipe', loft: 'loft', profile_sweep: 'swp', sculpt: 'scu', thread: 'thr', spring: 'spr', sheet: 'sheet', electronics: 'elec',
};

export function newId(doc: Doc, kind: string): string {
  const prefix = ID_PREFIX[kind] ?? 'n';
  let i = 1;
  while (doc.nodes[`${prefix}${i}`]) i++;
  return `${prefix}${i}`;
}

export function uniqueName(doc: Doc, base: string): string {
  const names = new Set(Object.values(doc.nodes).map((n) => n.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

export function getNode(doc: Doc, id: string): DocNode {
  const n = doc.nodes[id];
  if (!n) throw new Error(`No part with id "${id}"`);
  return n;
}

export function siblingsOf(doc: Doc, parent: string | null): string[] {
  if (parent === null) return doc.order;
  const p = doc.nodes[parent];
  if (!p || !isGroup(p)) throw new Error(`Parent ${parent} is not a group`);
  return p.children;
}

export function topLevelOf(doc: Doc, id: string): string {
  let n = getNode(doc, id);
  while (n.parent) n = getNode(doc, n.parent);
  return n.id;
}

export function descendants(doc: Doc, id: string): string[] {
  const n = doc.nodes[id];
  if (!n || !isGroup(n)) return [];
  return n.children.flatMap((c) => [c, ...descendants(doc, c)]);
}

export function isAncestor(doc: Doc, maybeAncestor: string, id: string): boolean {
  let n = doc.nodes[id];
  while (n && n.parent) {
    if (n.parent === maybeAncestor) return true;
    n = doc.nodes[n.parent];
  }
  return false;
}

// ---------------------------------------------------------------------------
// Transforms
// ---------------------------------------------------------------------------

const D2R = MathUtils.DEG2RAD;

export function composeMatrix(position: Vec3, rotation: Vec3, target = new Matrix4()): Matrix4 {
  const q = new Quaternion().setFromEuler(new Euler(rotation[0] * D2R, rotation[1] * D2R, rotation[2] * D2R, 'XYZ'));
  return target.compose(new Vector3(...position), q, new Vector3(1, 1, 1));
}

export function localMatrix(n: DocNode): Matrix4 {
  return composeMatrix(n.position, n.rotation);
}

/** Matrix taking the node's local frame to world. */
export function worldMatrix(doc: Doc, id: string): Matrix4 {
  const n = getNode(doc, id);
  const m = localMatrix(n);
  return n.parent ? worldMatrix(doc, n.parent).multiply(m) : m;
}

export function parentWorldMatrix(doc: Doc, id: string): Matrix4 {
  const n = getNode(doc, id);
  return n.parent ? worldMatrix(doc, n.parent) : new Matrix4();
}

function cleanNum(v: number, digits = 6): number {
  const r = Number(v.toFixed(digits));
  return Object.is(r, -0) ? 0 : r;
}

export function decompose(m: Matrix4): { position: Vec3; rotation: Vec3 } {
  const p = new Vector3();
  const q = new Quaternion();
  const s = new Vector3();
  m.decompose(p, q, s);
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return {
    position: [cleanNum(p.x), cleanNum(p.y), cleanNum(p.z)],
    rotation: [cleanNum(e.x / D2R, 4), cleanNum(e.y / D2R, 4), cleanNum(e.z / D2R, 4)],
  };
}

export function worldTransform(doc: Doc, id: string) {
  return decompose(worldMatrix(doc, id));
}

/** Sets a node's world position and/or rotation, storing them relative to its parent. */
export function setWorldTransform(doc: Doc, id: string, position?: Vec3, rotation?: Vec3): void {
  const n = getNode(doc, id);
  const current = worldTransform(doc, id);
  const world = composeMatrix(position ?? current.position, rotation ?? current.rotation);
  const local = parentWorldMatrix(doc, id).invert().multiply(world);
  const t = decompose(local);
  n.position = t.position;
  n.rotation = t.rotation;
}

// ---------------------------------------------------------------------------
// Operations (mutate the given doc)
// ---------------------------------------------------------------------------

export interface AddPartSpec {
  shape: ShapeType;
  params?: ShapeParams;
  name?: string;
  position?: Vec3;
  rotation?: Vec3;
  material?: string;
  color?: string | null;
}

/** Adds a part. `made`: a shape Kerf makes itself (a belt), which cannot be added by name. */
export function addPart(doc: Doc, spec: AddPartSpec, made = false): string {
  if (!made && !SHAPE_TYPES.includes(spec.shape)) throw new Error(`Unknown shape "${spec.shape}". Use one of ${SHAPE_TYPES.join(', ')}.`);
  const params = normalizeParams(spec.shape, spec.params ?? {});
  // sheet that is bent is mild steel unless someone says otherwise: 6061 aluminium cracks at a tight bend
  const material = spec.material ?? (spec.shape === 'sheet' ? 'steel_1018' : DEFAULT_MATERIAL);
  if (!isMaterialId(material)) throw new Error(`Unknown material "${material}"`);
  const id = newId(doc, spec.shape);
  const node: PartNode = {
    id,
    kind: 'part',
    shape: spec.shape,
    params,
    name: uniqueName(doc, spec.name?.trim() || defaultName(spec.shape, params)),
    parent: null,
    position: spec.position ?? [0, 0, 0],
    rotation: spec.rotation ?? [0, 0, 0],
    visible: true,
    material,
    color: spec.color ?? null,
  };
  doc.nodes[id] = node;
  doc.order.push(id);
  return id;
}

function defaultName(shape: ShapeType, p: ShapeParams): string {
  if (shape === 'hole') {
    if (p.size === 'CUSTOM') return `Ø${Number(p.diameter) || 0} mm hole`;
    const fit = p.fit === 'tap' ? 'tapped' : 'clearance';
    const head = p.head === 'counterbore' ? ', counterbored' : p.head === 'countersink' ? ', countersunk' : '';
    return `${p.size} ${fit} hole${head}`;
  }
  if (shape === 'gear') return `Spur gear m${p.module} z${p.teeth}`;
  if (shape === 'electronics') return elecName(p);
  return SHAPE_LABEL[shape];
}

export interface NodePatch {
  name?: string;
  params?: ShapeParams;
  position?: Vec3;
  rotation?: Vec3;
  material?: string;
  color?: string | null;
  visible?: boolean;
  op?: CombineOp;
  pattern?: Partial<PatternSpec>;
}

/** Applies a patch. position/rotation are world coordinates. */
export function updateNode(doc: Doc, id: string, patch: NodePatch): void {
  const n = getNode(doc, id);
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new Error('Name cannot be empty');
    n.name = name;
  }
  if (patch.params !== undefined) {
    if (n.kind !== 'part') throw new Error(`${n.name} is a ${n.kind} group; it has no shape parameters`);
    // one radius given for the bends is for all of them
    const all = patch.params.bend_radius !== undefined && patch.params.bend_radii === undefined ? { bend_radii: [] } : {};
    n.params = normalizeParams(n.shape, { ...n.params, ...all, ...patch.params });
  }
  if (patch.material !== undefined) {
    if (!isMaterialId(patch.material)) throw new Error(`Unknown material "${patch.material}"`);
    n.material = patch.material;
  }
  if (patch.color !== undefined) n.color = patch.color;
  if (patch.visible !== undefined) n.visible = patch.visible;
  if (patch.op !== undefined) {
    if (n.kind !== 'combine') throw new Error(`${n.name} is not a combined body`);
    n.op = patch.op;
  }
  if (patch.pattern !== undefined) {
    if (n.kind !== 'pattern') throw new Error(`${n.name} is not a pattern`);
    n.pattern = normalizePattern({ ...n.pattern, ...patch.pattern } as PatternSpec);
  }
  if (patch.position !== undefined || patch.rotation !== undefined) {
    for (const v of [patch.position, patch.rotation]) {
      if (v && (!Array.isArray(v) || v.length !== 3 || !v.every((c) => typeof c === 'number' && Number.isFinite(c)))) {
        throw new Error('position and rotation must be [x, y, z] numbers');
      }
    }
    setWorldTransform(doc, id, patch.position, patch.rotation);
  }
}

function checkSameParent(doc: Doc, ids: string[]): string | null {
  const parents = new Set(ids.map((i) => getNode(doc, i).parent));
  if (parents.size > 1) throw new Error('All bodies must be at the same level (for example, all top-level bodies)');
  for (const a of ids) for (const b of ids) if (a !== b && isAncestor(doc, a, b)) throw new Error(`${a} contains ${b}`);
  return [...parents][0] ?? null;
}

function adoptChildren(doc: Doc, group: GroupNode, ids: string[], parent: string | null): void {
  const siblings = siblingsOf(doc, parent);
  const insertAt = Math.min(...ids.map((i) => siblings.indexOf(i)));
  const groupLocal = localMatrix(group);
  const inv = groupLocal.clone().invert();
  for (const id of ids) {
    const child = getNode(doc, id);
    const t = decompose(inv.clone().multiply(localMatrix(child)));
    child.position = t.position;
    child.rotation = t.rotation;
    child.parent = group.id;
  }
  const remaining = siblings.filter((s) => !ids.includes(s));
  remaining.splice(insertAt, 0, group.id);
  siblings.splice(0, siblings.length, ...remaining);
  group.children = [...ids];
  group.parent = parent;
  doc.nodes[group.id] = group;
}

export function combine(doc: Doc, op: CombineOp, targetId: string, toolIds: string[], name?: string): string {
  if (!['union', 'subtract', 'intersect'].includes(op)) throw new Error('operation must be union, subtract or intersect');
  const tools = [...new Set(toolIds)].filter((t) => t !== targetId);
  if (tools.length === 0) throw new Error('Pick at least one other body to combine with the target');
  const all = [targetId, ...tools];
  const parent = checkSameParent(doc, all);
  const target = getNode(doc, targetId);
  const id = newId(doc, 'combine');
  const label = op === 'union' ? 'Joined' : op === 'subtract' ? 'Cut' : 'Intersection';
  const group: CombineNode = {
    id, kind: 'combine', op, children: [],
    name: uniqueName(doc, name?.trim() || (op === 'union' ? `${label} body` : `${target.name} (${label.toLowerCase()})`)),
    parent, position: [...target.position], rotation: [0, 0, 0], visible: true,
    material: target.material, color: target.color ?? null,
  };
  adoptChildren(doc, group, all, parent);
  for (const c of all) getNode(doc, c).visible = true;
  pruneSim(doc);
  return id;
}

export function normalizePattern(p: PatternSpec): PatternSpec {
  const vec = (name: string, v: unknown): Vec3 => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every((c) => typeof c === 'number' && Number.isFinite(c))) {
      throw new Error(`${name} must be [x, y, z] numbers`);
    }
    return [v[0], v[1], v[2]];
  };
  const count = (name: string, v: unknown, min: number) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > 200) throw new Error(`${name} must be a whole number from ${min} to 200`);
    return v;
  };
  switch (p.type) {
    case 'linear': {
      const out: PatternSpec = { type: 'linear', count: count('count', p.count, 1), step: vec('step', p.step) };
      if (p.count2 !== undefined && p.count2 !== null && p.count2 > 1) {
        out.count2 = count('count2', p.count2, 1);
        out.step2 = vec('step2', p.step2);
      }
      if (out.count * (out.count2 ?? 1) < 2) throw new Error('A linear pattern needs at least 2 instances');
      return out;
    }
    case 'circular': {
      if (!['x', 'y', 'z'].includes(p.axis)) throw new Error('axis must be x, y or z');
      const angle = p.angle ?? 360;
      if (typeof angle !== 'number' || angle <= 0 || angle > 360) throw new Error('angle must be greater than 0 and at most 360');
      return { type: 'circular', count: count('count', p.count, 2), axis: p.axis, angle };
    }
    case 'mirror':
      if (!['xy', 'yz', 'xz'].includes(p.plane)) throw new Error('plane must be xy, yz or xz');
      return p.alone ? { type: 'mirror', plane: p.plane, alone: true } : { type: 'mirror', plane: p.plane };
    case 'places': {
      if (!Array.isArray(p.places) || !p.places.length || p.places.length > 3000) throw new Error('places must be a list of 1 to 3000 places');
      for (const q of p.places) {
        if (!Array.isArray(q) || q.length < 3 || q.length > 13 || !q.every((v) => Number.isFinite(v))) throw new Error('each place must be 3 to 13 numbers');
        if (q.slice(6, 9).some((v) => !(v > 0))) throw new Error('sizes in places must be more than 0');
      }
      return { type: 'places', places: p.places.map((q) => [...q]), ...(p.loose ? { loose: true } : {}) };
    }
    default:
      throw new Error('pattern type must be linear, circular or mirror');
  }
}

/** origin is the world point the pattern's axis or mirror plane passes through; rotation turns that axis or plane, in the parent's frame. */
export function createPattern(doc: Doc, sourceIds: string[], spec: PatternSpec, origin?: Vec3, name?: string, rotation: Vec3 = [0, 0, 0]): string {
  const ids = [...new Set(sourceIds)];
  if (ids.length === 0) throw new Error('Pick at least one body to pattern');
  const parent = checkSameParent(doc, ids);
  const pattern = normalizePattern(spec);
  const first = getNode(doc, ids[0]);
  const id = newId(doc, 'pattern');
  const label = pattern.type === 'linear' ? 'Linear pattern' : pattern.type === 'circular' ? 'Circular pattern' : pattern.type === 'places' ? 'Surface pattern' : 'Mirror';
  let localOrigin: Vec3 = [...first.position];
  if (origin) {
    const inv = (parent ? worldMatrix(doc, parent) : new Matrix4()).invert();
    const v = new Vector3(...origin).applyMatrix4(inv);
    localOrigin = [cleanNum(v.x), cleanNum(v.y), cleanNum(v.z)];
  } else if (pattern.type !== 'linear') {
    localOrigin = [0, 0, 0];
  }
  const group: PatternNode = {
    id, kind: 'pattern', pattern, children: [],
    name: uniqueName(doc, name?.trim() || `${label} of ${first.name}`),
    parent, position: localOrigin, rotation: [...rotation], visible: true,
    material: first.material, color: first.color ?? null,
  };
  adoptChildren(doc, group, ids, parent);
  pruneSim(doc);
  return id;
}

/** A place in a surface pattern: its copy's size, spin and lean, how it is bent, then where it goes. */
export function placeOf(q: number[]): { own: Matrix4; bend: [number, number]; to: Matrix4 } {
  const [x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1, lean = 0, spin = 0, kx = 0, ky = 0] = q;
  const own = new Matrix4().makeRotationX(-lean * D2R).multiply(new Matrix4().makeRotationZ(spin * D2R)).multiply(new Matrix4().makeScale(sx, sy, sz));
  return { own, bend: [kx, ky], to: composeMatrix([x, y, z], [rx, ry, rz]) };
}

/** Matrices (in the pattern's frame) for each instance, including the original. */
export function patternInstances(spec: PatternSpec): Matrix4[] {
  const out: Matrix4[] = [];
  if (spec.type === 'linear') {
    const c2 = spec.count2 ?? 1;
    const s2 = spec.step2 ?? [0, 0, 0];
    for (let j = 0; j < c2; j++) {
      for (let i = 0; i < spec.count; i++) {
        out.push(new Matrix4().makeTranslation(
          spec.step[0] * i + s2[0] * j, spec.step[1] * i + s2[1] * j, spec.step[2] * i + s2[2] * j,
        ));
      }
    }
  } else if (spec.type === 'circular') {
    const full = Math.abs(spec.angle - 360) < 1e-9;
    const step = full ? spec.angle / spec.count : spec.angle / (spec.count - 1);
    const axis = spec.axis === 'x' ? new Vector3(1, 0, 0) : spec.axis === 'y' ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
    for (let i = 0; i < spec.count; i++) out.push(new Matrix4().makeRotationAxis(axis, step * i * D2R));
  } else if (spec.type === 'places') {
    for (const q of spec.places) { const p = placeOf(q); out.push(p.to.multiply(p.own)); }
  } else {
    if (!spec.alone) out.push(new Matrix4());
    const s = spec.plane === 'yz' ? [-1, 1, 1] : spec.plane === 'xz' ? [1, -1, 1] : [1, 1, -1];
    out.push(new Matrix4().makeScale(s[0], s[1], s[2]));
  }
  return out;
}

function cloneSubtree(doc: Doc, id: string, parent: string | null, idMap: Map<string, string>): string {
  const src = getNode(doc, id);
  const kind = src.kind === 'part' ? src.shape : src.kind;
  const nid = newId(doc, kind);
  idMap.set(id, nid);
  const copy = structuredClone(src) as DocNode;
  copy.id = nid;
  copy.parent = parent;
  doc.nodes[nid] = copy; // reserve the id before cloning children
  if (isGroup(copy)) copy.children = (src as GroupNode).children.map((c) => cloneSubtree(doc, c, nid, idMap));
  return nid;
}

/** Nothing made yet: no body and no circuit. Such a design can be replaced without asking. */
export const nothingIn = (doc: Doc) => !doc.order.length && !doc.circuits?.length;

export function duplicate(doc: Doc, id: string, offset: Vec3 = [0, 0, 0], name?: string): string {
  const src = getNode(doc, id);
  const nid = cloneSubtree(doc, id, src.parent, new Map());
  const copy = getNode(doc, nid);
  copy.name = uniqueName(doc, name?.trim() || src.name);
  delete copy.mount; // the copy is not fastened to anything
  delete copy.route; // nor connected, nor holding a cable
  delete copy.clip;

  const w = worldTransform(doc, id);
  const siblings = siblingsOf(doc, src.parent);
  siblings.splice(siblings.indexOf(id) + 1, 0, nid);
  setWorldTransform(doc, nid, [w.position[0] + offset[0], w.position[1] + offset[1], w.position[2] + offset[2]], w.rotation);
  return nid;
}

/**
 * Dissolves a group. A combined body releases its inputs; a pattern is
 * converted into separate copies so the result looks the same.
 */
export function ungroup(doc: Doc, id: string): string[] {
  const g = getNode(doc, id);
  if (!isGroup(g)) throw new Error(`${g.name} is not a combined body or pattern`);
  const siblings = siblingsOf(doc, g.parent);
  const at = siblings.indexOf(id);
  const gm = localMatrix(g);
  const released: string[] = [];
  if (g.kind === 'combine') {
    for (const c of g.children) {
      const child = getNode(doc, c);
      const t = decompose(gm.clone().multiply(localMatrix(child)));
      child.position = t.position;
      child.rotation = t.rotation;
      child.parent = g.parent;
      released.push(c);
    }
  } else {
    if (g.pattern.type === 'mirror' && g.pattern.alone) throw new Error('This is one part already: the mirror image of another. Delete it if you do not want it.');
    if (g.pattern.type === 'mirror') {
      // the other half stays a mirror image, as a body of its own
      const other = duplicate(doc, id);
      const twin = getNode(doc, other) as PatternNode;
      twin.pattern = { ...g.pattern, alone: true };
      if (g.kg !== undefined) twin.kg = g.kg / 2;
      for (const c of g.children) {
        const child = getNode(doc, c), t = decompose(gm.clone().multiply(localMatrix(child)));
        child.position = t.position; child.rotation = t.rotation; child.parent = g.parent;
        released.push(c);
      }
      if (g.kg !== undefined && g.children.length === 1) getNode(doc, g.children[0]).kg = g.kg / 2;
      siblings.splice(siblings.indexOf(id), 1, ...released);
      released.push(other);
      delete doc.nodes[id];
      pruneSim(doc);
      return released;
    }
    if (g.pattern.type === 'places' && g.pattern.places.some((q) => q.slice(6, 9).some((v) => v !== 1) || q[11] || q[12])) {
      throw new Error('These copies are sized and curved to fit the surface one by one, so they cannot be split into separate parts.');
    }
    const instances = patternInstances(g.pattern);
    // Compute every placement before the originals are moved.
    const placements = instances.map((inst) => g.children.map((c) => decompose(gm.clone().multiply(inst).multiply(localMatrix(getNode(doc, c))))));
    instances.forEach((_inst, i) => {
      g.children.forEach((c, k) => {
        let nid = c;
        if (i > 0) {
          nid = cloneSubtree(doc, c, g.parent, new Map());
          getNode(doc, nid).name = uniqueName(doc, `${getNode(doc, c).name} (${i + 1})`);
        }
        const node = getNode(doc, nid);
        node.position = placements[i][k].position;
        node.rotation = placements[i][k].rotation;
        node.parent = g.parent;
        released.push(nid);
      });
    });
  }
  siblings.splice(at, 1, ...released);
  delete doc.nodes[id];
  pruneSim(doc);
  return released;
}

export function deleteNodes(doc: Doc, ids: string[]): void {
  const all = new Set<string>();
  // a cable's clips go with it
  ids = [...ids];
  for (const id of [...ids]) for (const c of doc.nodes[id]?.route?.clips ?? []) if (doc.nodes[c]) ids.push(c);
  for (const id of ids) {
    if (!doc.nodes[id]) continue;
    all.add(id);
    for (const d of descendants(doc, id)) all.add(d);
  }
  for (const id of all) {
    const n = doc.nodes[id];
    if (!n) continue;
    if (n.parent && !all.has(n.parent)) {
      const p = doc.nodes[n.parent];
      if (p && isGroup(p)) p.children = p.children.filter((c) => c !== id);
    }
  }
  doc.order = doc.order.filter((o) => !all.has(o));
  for (const id of all) delete doc.nodes[id];
  for (const n of Object.values(doc.nodes)) {
    if (!n.route) continue;
    if (n.route.clips.some((c) => all.has(c))) n.route = { ...n.route, clips: n.route.clips.filter((c) => !all.has(c)) };
    if (n.route.pair && all.has(n.route.pair)) {
      const { pair: _gone, ...rest } = n.route;
      n.route = rest;
    }
  }
  // remove groups that became empty
  const empty = Object.values(doc.nodes).filter((n) => isGroup(n) && n.children.length === 0).map((n) => n.id);
  if (empty.length) deleteNodes(doc, empty);
  pruneSim(doc);
}

/** Clears the simulation setup if its body is no longer a top-level body. */
export function pruneSim(doc: Doc): void {
  if (doc.sim?.body && !doc.order.includes(doc.sim.body)) {
    doc.sim = { ...doc.sim, body: null, fixed: [], loads: [] };
  }
}

/** Bodies that are drawn: top-level and visible. */
export function visibleBodies(doc: Doc): string[] {
  return doc.order.filter((id) => doc.nodes[id]?.visible);
}

/**
 * Cuts tools away from a top-level body. A body that is already a Cut takes
 * the tools as more cutters, so one plate with ten holes stays one Cut.
 * Returns the body's id afterwards.
 */
export function cutInto(doc: Doc, body: string, tools: string[]): string {
  const n = getNode(doc, body);
  if (n.parent) throw new Error('Only a whole body can be cut.');
  if (n.kind === 'combine' && n.op === 'subtract') {
    const inv = worldMatrix(doc, body).invert();
    for (const t of tools) {
      const tn = getNode(doc, t);
      if (tn.parent) throw new Error('Only a whole body can be used to cut.');
      const local = decompose(inv.clone().multiply(worldMatrix(doc, t)));
      tn.position = local.position;
      tn.rotation = local.rotation;
      tn.parent = body;
      tn.visible = true;
      doc.order = doc.order.filter((o) => o !== t);
      n.children.push(t);
    }
    return body;
  }
  return combine(doc, 'subtract', body, tools);
}
