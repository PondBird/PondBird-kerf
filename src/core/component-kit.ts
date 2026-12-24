/** The building blocks library components are made with: ordinary parts, joined and cut. */
import type { Doc, ShapeParams, ShapeType, Vec2, Vec3 } from './types';
import { addPart, combine, descendants, getNode } from './doc';

interface PartSpec {
  name: string;
  params: ShapeParams;
  at?: Vec3;
  rot?: Vec3;
  material?: string;
}

export const part = (doc: Doc, shape: ShapeType, s: PartSpec) =>
  addPart(doc, { shape, name: s.name, params: s.params, position: s.at ?? [0, 0, 0], rotation: s.rot ?? [0, 0, 0], material: s.material }, shape === 'thread' || shape === 'spring');

/** Marks a piece that turns when the component runs. */
export function rotor(doc: Doc, id: string): string {
  getNode(doc, id).rotor = true;
  return id;
}

export type Look = { material: string; color: string };

/** Names the finished component and gives it its colour and material, inside and out. */
export function finish(doc: Doc, id: string, name: string, look: Look): string {
  const n = getNode(doc, id);
  n.name = name;
  n.color = look.color;
  for (const c of [id, ...descendants(doc, id)]) getNode(doc, c).material = look.material;
  return id;
}

/** Joins parts into one body (or returns the single part). */
export const join = (doc: Doc, name: string, ids: string[]) => (ids.length > 1 ? combine(doc, 'union', ids[0], ids.slice(1), name) : ids[0]);

/** Joins parts into the finished component. */
export const body = (doc: Doc, name: string, ids: string[], look: Look) => finish(doc, join(doc, name, ids), name, look);

/** Cuts `tools` out of `target`, keeping the result's name. */
export function cut(doc: Doc, target: string, tools: string[], name: string): string {
  return combine(doc, 'subtract', target, tools, name);
}

/** A cylinder standing on z0, `h` tall. */
export const cyl = (doc: Doc, name: string, d: number, z0: number, h: number, x = 0, y = 0) =>
  part(doc, 'cylinder', { name, params: { diameter: d, height: h }, at: [x, y, z0 + h / 2] });

/** A box spanning [x0, x1] × [y0, y1] × [z0, z1]. */
export const block = (doc: Doc, name: string, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) =>
  part(doc, 'box', { name, params: { width: x1 - x0, depth: y1 - y0, height: z1 - z0 }, at: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2] });

export function hexagon(acrossFlats: number): Vec2[] {
  const R = acrossFlats / Math.sqrt(3);
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    return [round(R * Math.cos(a)), round(R * Math.sin(a))] as Vec2;
  });
}

export const round = (v: number) => {
  const x = Number(v.toFixed(4));
  return Object.is(x, -0) ? 0 : x;
};

export const STEEL = { material: 'steel_1018', color: '#a9b0b7' };
