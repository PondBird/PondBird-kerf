// Document model. All lengths are millimetres, all angles are degrees.
// The world is Z-up: X to the right, Y away from the viewer, Z up.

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
  | 'revolve';

export const SHAPE_TYPES: ShapeType[] = [
  'box', 'cylinder', 'tube', 'cone', 'sphere', 'torus', 'slot', 'hole', 'gear', 'extrude', 'revolve',
];

export type HoleFit = 'close' | 'normal' | 'loose' | 'tap';
export type HoleHead = 'none' | 'counterbore' | 'countersink';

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
}

export type CombineOp = 'union' | 'subtract' | 'intersect';

export type PatternSpec =
  | { type: 'linear'; count: number; step: Vec3; count2?: number; step2?: Vec3 }
  | { type: 'circular'; count: number; axis: 'x' | 'y' | 'z'; angle: number }
  | { type: 'mirror'; plane: 'xy' | 'yz' | 'xz' };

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
}

export function isGroup(n: DocNode): n is GroupNode {
  return n.kind === 'combine' || n.kind === 'pattern';
}
