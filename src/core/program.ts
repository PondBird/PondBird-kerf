/**
 * Models written as a program: named sizes, and parts whose numbers may be
 * expressions in them. One call builds a whole model (repeats, groups, mirrored
 * halves, cuts, colours), and changing a size or a part rebuilds only what
 * depends on it. The assistant writes these, and the picture fitting tunes
 * their sizes.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Doc, Joint, JointLink, JointSpec, ModelProgram, PartSpec, SavedOutline, SculptItem, SeenFrom, ShapeParams, ShapeType, Vec2, Vec3 } from './types';
import { SHAPE_TYPES } from './types';
import { faceSide } from './bends';
import { DEFAULT_MATERIAL, isMaterialId, materialNamed, MATERIALS } from './materials';
import { SHAPE_KEYS, SHAPE_LABEL, addPart, combine, composeMatrix, createPattern, cutInto, decompose, deleteNodes, duplicate, getNode, localMatrix, normalizeParams, uniqueName } from './doc';
import { buildPart, kernel, offsetOutline, type GeometryEngine } from './kernel';
import { evalWith } from './expr';
import { profileOutline, type ProfileSpec } from './profile';
import { buildBelt, pulleyOf, roundEdges, type EdgeRule } from './build';
import { COMPONENTS, boltsOf, componentInfo, getComponent, placeComponent } from './components';
import { TriangleBVH } from './bvh';
import { makeJoints } from './joints';
import { isLink, letLinksDrive, linkWords, makeLinks, LINK_KINDS } from './links';
import { turnsAlready } from './mechanism';
import { MOST_PLACES, layOut, type Layout, type Spot } from './surface';

/** A part with every number worked out and its repeats spelled out. */
export type Concrete = Record<string, any>;

// ---------------------------------------------------------------- numbers

/** Settings that hold words, not expressions. */
const TEXT = new Set(['ref', 'name', 'shape', 'color', 'material', 'kind', 'op', 'mirror', 'corners', 'ends', 'head', 'fit', 'text', 'axis', 'plane', 'which', 'section', 'trace', 'on', 'around', 'side', 'colors', 'component', 'of']);
const NESTED = ['add', 'cut', 'keep', 'parts'] as const;
/** The most bodies one model may hold. */
const MOST = 1500;

/** The named sizes as numbers; one may be written in terms of others. */
export function resolveVars(vars: Record<string, number | string>): Record<string, number> {
  const out: Record<string, number> = {};
  const busy = new Set<string>();
  const get = (k: string): number => {
    if (k in out) return out[k];
    if (busy.has(k)) throw new Error(`vars.${k} depends on itself`);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`"${k}" is not a usable name for a size: use letters, digits and _`);
    busy.add(k);
    const v = vars[k];
    if (typeof v === 'number') out[k] = v;
    else {
      const needs: Record<string, number> = {};
      for (const w of String(v).match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) if (w !== k && Object.prototype.hasOwnProperty.call(vars, w)) needs[w] = get(w);
      if (new RegExp(`\\b${k}\\b`).test(String(v))) throw new Error(`vars.${k} depends on itself`);
      out[k] = evalWith(String(v).replace(/^=/, ''), needs);
    }
    busy.delete(k);
    return out[k];
  };
  for (const k of Object.keys(vars)) get(k);
  return out;
}

/** "Leg {i+1}" with the loop's values put in. */
const fillName = (t: string, vars: Record<string, number>) =>
  t.replace(/\{([^{}]+)\}/g, (_, e: string) => { try { return String(Math.round(evalWith(e, vars) * 100) / 100); } catch { return `{${e}}`; } });

interface Resolver { outlines: Record<string, SavedOutline> }

function savedOutline(res: Resolver, name: string): SavedOutline {
  const o = res.outlines[name];
  if (!o) throw new Error(`there is no saved outline "${name}"${Object.keys(res.outlines).length ? ` (saved: ${Object.keys(res.outlines).join(', ')})` : ': save one first with outline_in_picture or trace_image save_as'}`);
  return o;
}

/** An outline asked for by name, moved, scaled or grown: its rings, the outside first. */
function traceRings(res: Resolver, spec: { trace: string; scale?: number | Vec2; move?: Vec2; grow?: number }): Vec2[][] {
  const o = savedOutline(res, spec.trace);
  const [sx, sy] = Array.isArray(spec.scale) ? spec.scale : [spec.scale ?? 1, spec.scale ?? 1];
  const [dx, dy] = spec.move ?? [0, 0];
  let rings = [o.points, ...o.holes];
  if (spec.grow) rings = offsetOutline(rings, spec.grow);
  return rings.map((r) => r.map(([x, y]) => [x * sx + dx, y * sy + dy] as Vec2));
}

function evalValue(v: unknown, key: string, vars: Record<string, number>, res: Resolver, where: string): unknown {
  // a component's options are words as its catalogue has them ("1 in", "#35"), unless they name a size
  if (key === 'options' && v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, optionValue(x, vars)]));
  if (typeof v === 'string') {
    // a sculpt's "side" is an outline; an inlay's is a word
    if (TEXT.has(key) && !(key === 'side' && v.startsWith('@'))) return key === 'name' || key === 'text' ? fillName(v, vars) : v;
    if (v.startsWith('@')) {
      // a saved outline by name: its points, its holes, or (for sculpts) its rings
      const o = savedOutline(res, v.slice(1));
      if (key === 'outline') return { rings: [o.points, ...o.holes], ...(o.seen ? { seen: o.seen } : {}) };
      return key === 'holes' ? o.holes : key === 'points' || key === 'profile' ? o.points : [o.points];
    }
    if (key === 'size' && /^(M\d+(\.\d+)?|CUSTOM)$/i.test(v)) return v.toUpperCase();
    if (/^(true|false)$/.test(v)) return v === 'true';
    try {
      return evalWith(v.replace(/^=/, ''), vars);
    } catch (e) {
      throw new Error(`${where}: ${(e as Error).message}`);
    }
  }
  if (Array.isArray(v)) return v.map((x, i) => evalValue(x, key, vars, res, `${where}[${i}]`));
  if (v && typeof v === 'object') {
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, evalValue(x, k, vars, res, `${where}.${k}`)]));
    if (typeof (v as any).trace === 'string') {
      const rings = traceRings(res, o as any);
      if (key === 'outline') return { rings };
      return key === 'holes' ? rings.slice(1) : key === 'points' || key === 'profile' ? rings[0] : (o as { openings?: boolean }).openings ? rings : [rings[0]];
    }
    return o;
  }
  return v;
}

function optionValue(x: unknown, vars: Record<string, number>): unknown {
  if (typeof x !== 'string' || !(x.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).some((w) => Object.prototype.hasOwnProperty.call(vars, w))) return x;
  try { return evalWith(x.replace(/^=/, ''), vars); } catch { return x; }
}

/** The loops of a repeat: {"i": 4, "x": [0, 12, 30]} runs through every pairing. */
function loops(raw: unknown, vars: Record<string, number>, res: Resolver, where: string): Record<string, number>[] {
  if (raw === undefined || raw === null) return [vars];
  const spec = typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : { i: raw };
  let out: Record<string, number>[] = [vars];
  for (const [k, n] of Object.entries(spec)) {
    const next: Record<string, number>[] = [];
    for (const v of out) {
      const got = evalValue(n, 'repeat', v, res, `${where}.repeat.${k}`);
      const values = Array.isArray(got) ? got as number[] : Array.from({ length: Math.max(0, Math.round(got as number)) }, (_, i) => i);
      for (const x of values) next.push({ ...v, [k]: x });
      if (next.length > MOST) throw new Error(`${where}: that repeats more than ${MOST} times`);
    }
    out = next;
  }
  return out;
}

/**
 * What a surface pattern repeats: its numbers may use `across` and `along`, the room each one has, which is only
 * known once the rows are laid out. Kept as written, with the sizes and outlines it uses.
 */
interface Detail { parts: PartSpec[]; vars: Record<string, number>; outlines: Record<string, SavedOutline> }
function laterDetail(raw: unknown, vars: Record<string, number>, res: Resolver, where: string): Detail {
  const parts = (Array.isArray(raw) ? raw : [raw]) as PartSpec[];
  if (!parts.length || parts.some((p) => !p || typeof p !== 'object')) throw new Error(`${where} must be a part, or a list of parts, written about [0, 0, 0] with z out of the surface`);
  const text = JSON.stringify(parts), used: Detail = { parts, vars: {}, outlines: {} };
  for (const w of new Set(text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [])) if (Object.prototype.hasOwnProperty.call(vars, w)) used.vars[w] = vars[w];
  for (const [name, o] of Object.entries(res.outlines)) if (text.includes(`"@${name}"`) || text.includes(`"trace":"${name}"`)) used.outlines[name] = o;
  // mistakes show now, before anything is laid out
  detailParts(used, 20, 20, where);
  return used;
}
const detailParts = (d: Detail, across: number, along: number, where: string) =>
  d.parts.flatMap((p, i) => resolvePart(p, { ...d.vars, across, along }, d.outlines, d.parts.length > 1 ? `${where}[${i}]` : where));

/** A part spec with its numbers worked out: one for each repeat. */
export function resolvePart(raw: PartSpec, vars: Record<string, number>, outlines: Record<string, SavedOutline>, where = ''): Concrete[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${where || 'a part'} must be an object`);
  const res = { outlines };
  const at = where || String(raw.ref ?? raw.name ?? raw.shape ?? 'part');
  const list = loops(raw.repeat, vars, res, at);
  return list.map((v) => {
    const out: Concrete = {};
    for (const [k, x] of Object.entries(raw)) {
      if (k === 'repeat' || x === undefined || x === null) continue;
      if ((NESTED as readonly string[]).includes(k)) {
        const kids = Array.isArray(x) ? x : [x];
        out[k] = kids.flatMap((c, i) => resolvePart(c as PartSpec, v, outlines, `${at}.${k}[${i}]`));
      } else if (k === 'detail') out[k] = laterDetail(x, v, res, `${at}.detail`);
      else out[k] = evalValue(x, k, v, res, `${at}.${k}`);
    }
    if (list.length > 1) out.repeated = true;
    return out;
  });
}

// ---------------------------------------------------------------- shapes

const COMMON = ['ref', 'name', 'shape', 'at', 'position', 'turn', 'rotation', 'color', 'material', 'mirror', 'mirror_at', 'add', 'cut', 'keep', 'round', 'bevel', 'as_one', 'weighs', 'repeated', 'params', 'plane', 'axis', 'spin', 'span', 'from', 'to'];
const EXTRA: Record<string, string[]> = {
  revolve: ['profile', 'to_axis', 'sides'], loft: ['sections'], sweep: ['section', 'holes', 'corners', 'bend_radius'], sheet: ['points'], sculpt: [], box: ['size'], wedge: ['size'], pyramid: ['size'],
  cylinder: ['radius'], sphere: ['radius'], polygon: ['radius'], ellipsoid: ['size'],
};
/** The setting that holds how long a shape is along its own Z. */
const LONG: Partial<Record<string, keyof ShapeParams>> = {
  cylinder: 'height', tube: 'height', cone: 'height', slot: 'height', polygon: 'height', star: 'height', extrude: 'height', text: 'height', hole: 'depth', gear: 'thickness', sheet: 'width', box: 'height', wedge: 'height', pyramid: 'height',
};
const D2R = Math.PI / 180;
const rot = (x: number, y: number, z: number) => composeMatrix([0, 0, 0], [x, y, z]);
/** The part's XY plane turned to face each way, reading left to right as seen from there. */
const PLANES: Record<string, () => Matrix4> = {
  top: () => new Matrix4(), bottom: () => rot(180, 0, 0), front: () => rot(90, 0, 0), back: () => rot(90, 0, 0).premultiply(rot(0, 0, 180)),
  right: () => rot(90, 0, 0).premultiply(rot(0, 0, 90)), left: () => rot(90, 0, 0).premultiply(rot(0, 0, -90)),
};
/** The part's Z turned to run along an axis. */
const AXES: Record<string, () => Matrix4> = {
  z: () => new Matrix4(), '-z': () => rot(180, 0, 0), x: () => rot(0, 90, 0), '-x': () => rot(0, -90, 0), y: () => rot(-90, 0, 0), '-y': () => rot(90, 0, 0),
};

const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
function vec(name: string, v: unknown): Vec3 {
  if (!isVec3(v)) throw new Error(`${name} must be [x, y, z] numbers`);
  return v;
}

/** An ellipsoid as rings of an ellipse from the bottom up. */
function ellipsoid([w, d, h]: Vec3): { shape: ShapeType; params: ShapeParams } {
  const n = 22, r = (v: number) => Math.round(v * 1e4) / 1e4 + 0;
  if (Math.abs(w - d) < 1e-6) {
    const points = Array.from({ length: n + 1 }, (_, i) => { const a = -Math.PI / 2 + (Math.PI * i) / n; return [r((w / 2) * Math.max(0, Math.cos(a))), r((h / 2) * Math.sin(a))] as Vec2; });
    points[0][0] = 0; points[n][0] = 0;
    return { shape: 'revolve', params: { points, angle: 360, smooth: false } };
  }
  const profiles = Array.from({ length: n + 1 }, (_, i) => {
    const a = -Math.PI / 2 + (Math.PI * i) / n, c = Math.max(0.02, Math.cos(a));
    return { z: r((h / 2) * Math.sin(a)), points: Array.from({ length: 48 }, (_, k) => [r((w / 2) * c * Math.cos((k * Math.PI) / 24)), r((d / 2) * c * Math.sin((k * Math.PI) / 24))] as Vec2) };
  });
  return { shape: 'loft', params: { profiles, smooth: false } };
}

/** What a part starts as: its shape, settings and place, before anything is cut or added. */
function baseOf(c: Concrete): { shape: ShapeType; params: ShapeParams; place: Matrix4 } {
  let shape = String(c.shape ?? '');
  const given = { ...(c.params ?? {}), ...c } as Concrete;
  delete given.params;
  if (shape === 'profile_sweep') shape = 'sweep';
  if (shape === 'bent_sheet') shape = 'sheet';
  if (shape === 'gear' && given.bore !== undefined) { given.bore_diameter ??= given.bore; delete given.bore; }
  if (shape === 'ellipsoid' ? false : !SHAPE_TYPES.includes(shape as ShapeType) && shape !== 'sweep') {
    throw new Error(`unknown shape "${shape}". Use ${SHAPE_TYPES.filter((t) => t !== 'profile_sweep').join(', ')}, sweep, ellipsoid, inlay, surface_pattern, or a group with parts`);
  }
  const keys = shape === 'ellipsoid' ? [] : (SHAPE_KEYS[(shape === 'sweep' ? 'profile_sweep' : shape) as ShapeType] as string[]);
  const known = new Set([...COMMON, ...keys, ...(EXTRA[shape] ?? [])]);
  const odd = Object.keys(given).filter((k) => !known.has(k));
  if (odd.length) throw new Error(`${shape} has no "${odd[0]}": it takes ${[...keys, ...(EXTRA[shape] ?? [])].join(', ')}, and the settings every part has`);

  const p: ShapeParams = {};
  for (const k of keys) if (given[k] !== undefined) (p as any)[k] = given[k];
  if (given.radius !== undefined) p.diameter = 2 * given.radius;
  let out: ShapeType = shape as ShapeType;
  const shift = new Vector3();
  if (given.size !== undefined && ['box', 'wedge', 'pyramid'].includes(shape)) {
    const [w, d, h] = vec('size', given.size);
    Object.assign(p, { width: w, depth: d, height: h });
  }
  if (shape === 'ellipsoid') { const e = ellipsoid(vec('size', given.size)); out = e.shape; Object.assign(p, e.params); }
  if (shape === 'revolve') {
    let pts = ((given.profile ?? given.points) as Vec2[] | undefined)?.map(([a, z]) => [Math.max(0, a), z] as Vec2);
    if (!Array.isArray(pts) || pts.length < 2) throw new Error('revolve needs a profile of [radius, height] points');
    if (given.to_axis !== false && given.profile) {
      if (pts[0][0] > 0) pts = [[0, pts[0][1]], ...pts];
      if (pts[pts.length - 1][0] > 0) pts = [...pts, [0, pts[pts.length - 1][1]]];
    }
    p.points = pts;
    if (p.sides && p.sides >= 3) p.sides_turn = (90 + 180 / p.sides) % (360 / p.sides);
    p.angle ??= 360;
  }
  if (shape === 'loft' && given.sections) p.profiles = (given.sections as Array<{ z: number; section?: ProfileSpec } & ProfileSpec>).map((s) => ({ z: s.z, points: profileOutline((s.section ?? s) as ProfileSpec) }));
  if (shape === 'loft') p.smooth ??= true;
  if (shape === 'pipe' || shape === 'sweep') {
    const path = given.path as Vec3[];
    if (!Array.isArray(path) || path.length < 2 || !path.every(isVec3)) throw new Error('path must be a list of at least 2 [x, y, z] points');
    shift.set(...path[0]);
    p.path = path.map((q) => [q[0] - path[0][0], q[1] - path[0][1], q[2] - path[0][2]] as Vec3);
    if (shape === 'sweep') {
      if (!given.section) throw new Error('sweep needs a section, such as {"kind": "rect", "width": 20, "height": 4}');
      out = 'profile_sweep';
      p.points = profileOutline(given.section as ProfileSpec);
      p.holes ??= [];
      p.bend_radius ??= 3 * Math.max(...p.points.map(([x, y]) => Math.hypot(x, y)));
    } else {
      p.wall ??= 0;
      p.ends ??= 'open';
      p.bend_radius ??= 1.5 * (p.diameter ?? 1);
    }
    p.corners ??= 'smooth';
  }
  if (shape === 'sheet') {
    // its line is the outside of its first bend unless it says otherwise, so the line's own sizes are the part's
    const line = (given.line ?? given.points) as Vec2[] | undefined;
    if (!Array.isArray(line) || line.length < 2 || !line.every((q) => Array.isArray(q) && q.length === 2)) throw new Error('sheet needs a line of at least 2 [x, y] points: the bent metal seen from its edge');
    p.line = line;
    const where = String(given.side ?? 'outside');
    if (!['outside', 'inside', 'middle', 'left', 'right'].includes(where)) throw new Error('side says where the line is on the metal: outside, middle or inside');
    p.side = where === 'left' || where === 'right' ? where : faceSide(line, where as 'outside');
    p.thickness ??= 3;
    p.bend_radius ??= p.thickness;
  }
  if (shape === 'sculpt') p.items = (given.items as SculptItem[]) ?? [];
  if (shape === 'extrude') p.holes ??= [];

  // which way it faces, then where it goes
  const turn = new Matrix4();
  const spinning = given.spin ? new Matrix4().makeRotationZ(given.spin * D2R) : null;
  let at = new Vector3(...vec('at', given.at ?? given.position ?? [0, 0, 0]));
  const long = LONG[shape];
  if (given.from !== undefined || given.to !== undefined) {
    const a = vec('from', given.from), b = vec('to', given.to);
    if (['box', 'wedge', 'pyramid'].includes(shape)) {
      // opposite corners
      Object.assign(p, { width: Math.abs(b[0] - a[0]), depth: Math.abs(b[1] - a[1]), height: Math.abs(b[2] - a[2]) });
    } else if (long && long !== 'height' || ['cylinder', 'tube', 'cone', 'slot', 'polygon', 'star'].includes(shape)) {
      // the two ends of its axis
      const v = new Vector3(...b).sub(new Vector3(...a));
      const len = v.length();
      if (!(len > 1e-6)) throw new Error('from and to are the same point');
      (p as any)[long!] = len;
      v.divideScalar(len);
      const main = (['x', 'y', 'z'] as const).find((_, i) => Math.abs(v.getComponent(i)) > 0.99999);
      if (main) turn.copy(AXES[v.dot(new Vector3(main === 'x' ? 1 : 0, main === 'y' ? 1 : 0, main === 'z' ? 1 : 0)) > 0 ? main : `-${main}`]());
      else turn.makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), v));
    } else throw new Error(`${shape} takes at, not from and to`);
    at = at.add(new Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2));
  } else {
    if (given.plane) {
      if (!PLANES[given.plane]) throw new Error('plane must be front, back, left, right, top or bottom');
      turn.copy(PLANES[given.plane]());
    } else if (given.axis) {
      if (!AXES[given.axis]) throw new Error('axis must be x, y, z, -x, -y or -z');
      turn.copy(AXES[given.axis]());
    }
    if (given.span !== undefined) {
      // how far it reaches along its own length, in the model's coordinates
      const s = given.span as [number, number];
      if (!long) throw new Error(`${shape} takes no span: its height is in its own settings`);
      if (!Array.isArray(s) || s.length !== 2 || !(s[1] !== s[0])) throw new Error('span must be [from, to] along its length');
      (p as any)[long] = Math.abs(s[1] - s[0]);
      const along = new Vector3(0, 0, 1).applyMatrix4(turn);
      const k = [0, 1, 2].reduce((m, i) => (Math.abs(along.getComponent(i)) > Math.abs(along.getComponent(m)) ? i : m), 0);
      at.setComponent(k, at.getComponent(k) + (s[0] + s[1]) / 2);
    }
  }
  if (spinning) turn.multiply(spinning);
  const more = given.turn ?? given.rotation;
  if (more) turn.premultiply(composeMatrix([0, 0, 0], vec('turn', more)));
  // a route is turned about its own origin with the rest
  if (shift.lengthSq()) at.add(shift.applyMatrix4(more ? composeMatrix([0, 0, 0], more) : new Matrix4()));
  return { shape: out, params: normalizeParams(out, p), place: turn.setPosition(at) };
}

const NAMED: Record<string, string> = {
  black: '#1c1c1e', white: '#f4f4f2', red: '#c62828', green: '#2e7d32', blue: '#1565c0', yellow: '#f9c80e', orange: '#ef6c00', brown: '#6d4c33', grey: '#8a8d91', gray: '#8a8d91',
  silver: '#c0c4c8', gold: '#c9a227', purple: '#6a3fa0', pink: '#e88fa8', beige: '#d9c7a3', cream: '#f1e7d0', tan: '#c8a273', navy: '#1b2a4a', copper: '#b87333', brass: '#b5a042',
};
export function colorOf(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${[...s.slice(1)].map((x) => x + x).join('')}`;
  if (NAMED[s]) return NAMED[s];
  throw new Error(`color must be like "#8a4b2a" (or ${Object.keys(NAMED).join(', ')})`);
}

export interface Maker {
  engine: GeometryEngine;
  warnings: string[];
  /** Coarser smooth bodies, for quick tries. */
  coarse?: boolean;
  /** The bodies an earlier part of the model made, for the parts laid on it. */
  bodies?: (ref: string) => string[] | undefined;
  /** The part being made, for what is cut into it or added on it. */
  self?: string;
  /** What was laid out, in words. */
  notes?: string[];
  /** Refs of parts that move on joints. */
  moves?: Set<string>;
  /** How many separate copies the part just made is. */
  copies?: number;
}

const SIDES: Record<string, { plane: 'front' | 'right' | 'top'; dir: Vec3 }> = {
  front: { plane: 'front', dir: [0, -1, 0] }, back: { plane: 'front', dir: [0, 1, 0] }, right: { plane: 'right', dir: [1, 0, 0] }, left: { plane: 'right', dir: [-1, 0, 0] },
  top: { plane: 'top', dir: [0, 0, 1] }, bottom: { plane: 'top', dir: [0, 0, -1] },
};

/**
 * A patch of other bodies' surface: what an outline covers of it, seen from one
 * side or through the camera of the picture the outline was taken from, standing
 * out by a little. Follows any curve, so screens, grilles, bands and labels sit on
 * a moulded body as they should.
 */
function inlay(doc: Doc, m: Maker, c: Concrete): string {
  const odd = Object.keys(c).find((k) => !COMMON.includes(k) && !['on', 'outline', 'points', 'holes', 'side', 'raise'].includes(k));
  if (odd) throw new Error(`inlay has no "${odd}": it takes on, outline, side and raise, and the settings every part has`);
  const refs = (Array.isArray(c.on) ? c.on : [c.on]) as string[];
  if (!refs.length || refs.some((q) => typeof q !== 'string')) throw new Error('inlay needs "on": the ref of the part whose surface it covers');
  const under = refs.flatMap((ref) => {
    const ids = m.bodies?.(ref)?.filter((id) => doc.nodes[id]);
    if (!ids?.length) throw new Error(`there is no part "${ref}" before it to lie on`);
    return ids;
  });
  const given = c.outline ?? (c.points ? [c.points, ...(c.holes ?? [])] : undefined);
  const spec = (Array.isArray(given) ? { rings: typeof given[0]?.[0] === 'number' ? [given] : given } : given) as { rings?: Vec2[][]; seen?: SeenFrom } | undefined;
  const rings = spec?.rings;
  if (!rings?.length || rings[0].length < 3) throw new Error('inlay needs "outline": "@name", or points round it');
  const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const id of under) {
    const s = m.engine.worldSolid(doc, id);
    if (!s) continue;
    const b = s.boundingBox();
    s.delete();
    lo.min(new Vector3(...b.min)); hi.max(new Vector3(...b.max));
  }
  const size = hi.clone().sub(lo), mid = hi.clone().add(lo).multiplyScalar(0.5), most = Math.max(size.x, size.y, size.z);
  const raise = c.raise ?? Math.max(0.3, 0.004 * most);
  if (!(raise > 0)) throw new Error('raise must be more than 0: how far it stands out, in mm. To sink something in, cut the part itself');
  const made: string[] = [];
  let dir: Vector3;
  const seen = c.side ? undefined : spec!.seen;
  if (seen) {
    // the cone from the camera through the outline
    dir = new Vector3(...seen.toward);
    const far = 0.9 * size.length() / 2 + 2 * raise, about = mid.clone().sub(new Vector3(...seen.centre)).dot(dir);
    const near = Math.min(about + far, seen.k > 0 ? 0.92 / seen.k : Infinity);
    const frame = new Matrix4().makeBasis(new Vector3(...seen.right), new Vector3(...seen.up), dir).setPosition(...seen.centre);
    const t = decompose(frame);
    const cone = (ring: Vec2[]) => {
      const at = (Z: number) => { const f = 1 - seen.k * Z; return ring.map(([x, y]) => [((x - seen.cx) * f - (seen.u - seen.cx)) / seen.s, (-(y - seen.cy) * f + (seen.v - seen.cy)) / seen.s] as Vec2); };
      const back = at(about - far), front = at(near);
      const turnOver = area2(back) < 0;
      const id = addPart(doc, { shape: 'loft', params: normalizeParams('loft', { profiles: [{ z: about - far, points: turnOver ? back.reverse() : back }, { z: near, points: turnOver ? front.reverse() : front }], smooth: false }), position: t.position, rotation: t.rotation });
      solidOr(doc, m, id);
      return id;
    };
    made.push(...seen.rings.map(cone));
  } else {
    const side = SIDES[c.side ?? 'front'];
    if (!side) throw new Error('side must be front, back, left, right, top or bottom: where it is seen from');
    dir = new Vector3(...side.dir);
    const k = [0, 1, 2].find((i) => side.dir[i])!;
    const span = [lo.getComponent(k) - 2 * raise, hi.getComponent(k) + 2 * raise];
    const b = baseOf({ shape: 'extrude', plane: side.plane, points: rings[0], holes: rings.slice(1), span });
    const t = decompose(b.place);
    made.push(addPart(doc, { shape: b.shape, params: b.params, position: t.position, rotation: t.rotation }));
    solidOr(doc, m, made[0]);
  }
  const region = made.length > 1 ? cutInto(doc, made[0], made.slice(1)) : made[0];
  const join = (offset: Vec3) => { const ids = under.map((id) => duplicate(doc, id, offset)); return ids.length > 1 ? combine(doc, 'union', ids[0], ids.slice(1)) : ids[0]; };
  const lifted = join([dir.x * raise, dir.y * raise, dir.z * raise]), inPlace = join([0, 0, 0]);
  const patch = combine(doc, 'intersect', region, [lifted]);
  const id = combine(doc, 'subtract', patch, [inPlace], c.name ?? (c.ref ? sentence(String(c.ref)) : 'Inlay'));
  (doc.nodes[id] as { tidy?: boolean }).tidy = true;
  const s = m.engine.localSolid(doc, id);
  if (!s) throw new Error(`the outline covers nothing of ${refs.join(' or ')} from there: check where it is and which side it is on`);
  const n = doc.nodes[id];
  n.color = colorOf(c.color);
  // a skin on another part, not something to make on its own
  n.make = { process: 'none', up: '+z' };
  if (c.material) { if (!isMaterialId(c.material)) throw new Error(`Unknown material "${c.material}"`); n.material = c.material; }
  return id;
}

/** A belt or chain round the wheels, pulleys or sprockets it names. */
function wrapped(doc: Doc, m: Maker, c: Concrete, label: string): string {
  const odd = Object.keys(c).find((k) => !COMMON.includes(k) && !['around', 'width', 'thickness'].includes(k));
  if (odd) throw new Error(`belt has no "${odd}": it takes around, width and thickness, and the settings every part has`);
  const refs = (Array.isArray(c.around) ? c.around : []) as string[];
  if (refs.length < 2 || refs.some((q) => typeof q !== 'string')) throw new Error('a belt or chain needs "around": the refs of the two or more round parts it goes round');
  const bodies = refs.map((ref) => {
    const ids = m.bodies?.(ref)?.filter((id) => doc.nodes[id]);
    if (!ids?.length) throw new Error(`there is no part "${ref}" before it to go round`);
    return ids.find((id) => pulleyOf(doc, id)) ?? ids[0];
  });
  const got = buildBelt(doc, { bodies, name: c.name ?? (c.ref ? sentence(String(c.ref)) : 'Belt'), ...(c.width ? { width: c.width } : {}), ...(c.thickness ? { thickness: c.thickness } : {}), ...(c.material ? { material: c.material } : {}) });
  m.notes?.push(...got.notes);
  if (got.left.length) m.warnings.push(`${label}: it does not reach ${got.left.map((id) => doc.nodes[id].name).join(', ')}, which lies inside the loop.`);
  doc.nodes[got.id].color = colorOf(c.color);
  solidOr(doc, m, got.id);
  return got.id;
}

/** A ready-made component, where a part of the model goes. A mirrored one is two of them, as you would buy. */
function bought(doc: Doc, m: Maker, c: Concrete): string[] {
  const def = getComponent(String(c.component ?? ''));
  if (!def) throw new Error(`there is no component "${c.component}": use one of ${COMPONENTS.map((x) => x.id).join(', ')}`);
  const odd = Object.keys(c).find((k) => !COMMON.includes(k) && k !== 'component' && k !== 'options');
  if (odd) throw new Error(def.options?.some((o) => o.key === odd) ? `"${odd}" goes inside "options": {"options": {"${odd}": ${JSON.stringify(c[odd])}}}` : `a component has no "${odd}": it takes component, options, at, axis, spin, turn, mirror, color and name`);
  const options = { ...(c.options ?? {}) } as Record<string, unknown>;
  const at = new Vector3(...vec('at', c.at ?? c.position ?? [0, 0, 0])), turn = new Matrix4();
  let way: unknown = c.axis;
  if (c.from !== undefined || c.to !== undefined || c.span !== undefined) {
    // something sold by length, from one end to the other
    if (!def.options?.some((o) => o.key === 'length' && o.range)) throw new Error(`${def.name} comes in fixed sizes: place it with "at", not from, to or span`);
    if (c.span !== undefined) {
      const s = c.span as [number, number], k = 'xyz'.indexOf(String(c.axis ?? 'z').replace('-', ''));
      if (!Array.isArray(s) || s.length !== 2 || s[1] === s[0]) throw new Error('span must be [from, to] along its length');
      options.length = Math.abs(s[1] - s[0]);
      at.setComponent(k, (s[0] + s[1]) / 2);
    } else {
      const a = new Vector3(...vec('from', c.from)), b = new Vector3(...vec('to', c.to)), d = b.clone().sub(a), k = [0, 1, 2].find((i) => Math.abs(Math.abs(d.getComponent(i)) - d.length()) < 1e-6);
      if (!(d.length() > 1e-6)) throw new Error('from and to are the same point');
      if (k === undefined) turn.makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), d.clone().normalize()));
      else way = `${d.getComponent(k) < 0 ? '-' : ''}${'xyz'[k]}`;
      options.length = d.length();
      at.copy(a).add(b).multiplyScalar(0.5);
    }
  }
  if (way !== undefined && way !== null) {
    if (typeof way !== 'string' || !AXES[way]) throw new Error('axis must be x, y, z, -x, -y or -z');
    // what stands on a foot keeps standing, its shaft turned to face that way
    if (def.along === 'x') {
      const a = { x: 0, y: 90, '-x': 180, '-y': -90 }[way];
      if (a === undefined) throw new Error(`the shaft of a ${def.name.toLowerCase()} lies level: axis x, y, -x or -y. Use "turn" to stand it another way`);
      turn.copy(rot(0, 0, a));
    } else turn.copy(AXES[way]());
  }
  if (c.spin) turn.multiply(def.along === 'x' ? rot(c.spin, 0, 0) : rot(0, 0, c.spin));
  const more = c.turn ?? c.rotation;
  if (more) turn.premultiply(composeMatrix([0, 0, 0], vec('turn', more)));
  let frames = [turn.setPosition(at)];
  for (const axis of (c.mirror ? [c.mirror].flat() : []) as string[]) {
    if (!MIRROR_PLANE[axis]) throw new Error('mirror must be "x", "y" or "z": the direction it is flipped along');
    const k = 'xyz'.indexOf(axis), about = Array.isArray(c.mirror_at) ? c.mirror_at[k] : c.mirror_at ?? 0;
    const flip = new Matrix4().makeScale(k === 0 ? -1 : 1, k === 1 ? -1 : 1, k === 2 ? -1 : 1), over = new Vector3();
    over.setComponent(k, 2 * about);
    // turned over twice, so it is the same thing facing the other way, not a left-handed one nobody makes
    frames = [...frames, ...frames.map((f) => flip.clone().setPosition(over).multiply(f).multiply(new Matrix4().makeScale(1, -1, 1)))];
    m.copies = (m.copies ?? 1) * 2;
  }
  const color = colorOf(c.color);
  return frames.flatMap((f) => {
    const name = String(c.name ?? (c.ref ? sentence(String(c.ref)) : def.name));
    const ids = placeComponent(doc, def.id, options, f, { name: uniqueName(doc, name), apart: !m.self });
    if (color) doc.nodes[ids[0]].color = color;
    ids.forEach((id) => solidOr(doc, m, id));
    return ids;
  });
}

/** The holes a component's bolts go through, in the plate it stands on. */
function boltHoles(doc: Doc, m: Maker, c: Concrete): string[] {
  const odd = Object.keys(c).find((k) => !['shape', 'of', 'slot', 'depth', 'ref', 'name'].includes(k));
  if (odd) throw new Error(`bolt_holes has no "${odd}": it takes of, slot and depth`);
  const refs = [c.of].flat().filter((x): x is string => typeof x === 'string');
  if (!refs.length) throw new Error('bolt_holes needs "of": the ref of the component bolted here');
  const out: string[] = [];
  for (const ref of refs) {
    const ids = (m.bodies?.(ref) ?? []).filter((id) => doc.nodes[id]);
    if (!ids.length) throw new Error(`there is no part "${ref}" before it to bolt on: list the component before the plate`);
    let any = false;
    for (const id of ids) {
      const info = componentInfo(doc, id), b = info && boltsOf(info.def, info.options);
      if (!info || !b) continue;
      any = true;
      const deep = c.depth ?? 40, slot = c.slot ?? 0;
      for (const [x, y] of b.at) {
        // from just inside the foot, on through the plate
        const f = info.frame.clone().multiply(new Matrix4().makeTranslation(x, y, b.face + (b.into * (deep - 1)) / 2));
        if (slot) f.multiply(rot(0, 0, 90));
        const t = decompose(f);
        out.push(addPart(doc, slot ? { shape: 'slot', params: normalizeParams('slot', { length: b.d + slot, width: b.d, height: deep + 1 }), position: t.position, rotation: t.rotation }
          : { shape: 'cylinder', params: normalizeParams('cylinder', { diameter: b.d, height: deep + 1 }), position: t.position, rotation: t.rotation }));
      }
    }
    if (!any) throw new Error(`"${ref}" has no bolt holes of its own`);
  }
  return out;
}

const VIEWS: Record<string, NonNullable<Layout['view']> & { plane: [number, number] }> = {
  front: { right: [1, 0, 0], up: [0, 0, 1], toward: [0, -1, 0], plane: [0, 2] }, back: { right: [-1, 0, 0], up: [0, 0, 1], toward: [0, 1, 0], plane: [0, 2] },
  right: { right: [0, 1, 0], up: [0, 0, 1], toward: [1, 0, 0], plane: [1, 2] }, left: { right: [0, -1, 0], up: [0, 0, 1], toward: [-1, 0, 0], plane: [1, 2] },
  top: { right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1], plane: [0, 1] }, bottom: { right: [1, 0, 0], up: [0, -1, 0], toward: [0, 0, -1], plane: [0, 1] },
};
const inRings = (rings: Vec2[][], x: number, y: number) => {
  let odd = false;
  for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) odd = !odd;
  return odd;
};
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Only what an outline covers, seen from its side or by the camera of the picture it is from. */
function within(rings: Vec2[][], view: (typeof VIEWS)[string] | null, seen?: SeenFrom): NonNullable<Layout['inside']> {
  if (view) return (p, n) => dot3(n, view.toward) > 0.05 && inRings(rings, p[view.plane[0]], p[view.plane[1]]);
  const s = seen!;
  return (p, n) => {
    const d: Vec3 = [p[0] - s.centre[0], p[1] - s.centre[1], p[2] - s.centre[2]];
    const f = 1 - s.k * dot3(d, s.toward);
    if (!(f > 0.01) || dot3(n, s.toward) < 0.05) return false;
    return inRings(s.rings, s.cx + (dot3(d, s.right) * s.s + s.u - s.cx) / f, s.cy + (s.v - s.cy - dot3(d, s.up) * s.s) / f);
  };
}

const LAID = ['on', 'detail', 'rows', 'columns', 'spacing', 'stagger', 'spine', 'side', 'outline', 'scatter', 'path', 'count', 'points', 'row_size', 'row_tilt', 'vary', 'colors', 'bend'];

/**
 * A detail repeated over another part's surface: scales, studs, bricks, leaves, seeds, or, inside a part's cut,
 * dimples and holes. Every copy sits on the skin, faces out of it and curves with it. One body for each colour.
 */
function laidPattern(doc: Doc, m: Maker, c: Concrete, label: string): string[] {
  const odd = Object.keys(c).find((k) => !COMMON.includes(k) && !LAID.includes(k));
  if (odd) throw new Error(`surface_pattern has no "${odd}": it takes ${LAID.join(', ')}, axis, at, span, color, material and name`);
  if (!c.detail) throw new Error('surface_pattern needs "detail": the part to repeat, written about [0, 0, 0] with z out of the surface, x across and y up it');
  const refs = (c.on === undefined ? [] : Array.isArray(c.on) ? c.on : [c.on]) as string[];
  if (!refs.length && !m.self) throw new Error('surface_pattern needs "on": the ref of the part whose surface it goes on');
  const under = refs.length ? refs.flatMap((ref) => {
    const ids = m.bodies?.(ref)?.filter((id) => doc.nodes[id]);
    if (!ids?.length) throw new Error(`there is no part "${ref}" before it to lie on`);
    return ids;
  }) : [m.self!];
  const solids = under.map((id) => m.engine.worldSolid(doc, id)).filter((x): x is NonNullable<typeof x> => !!x);
  if (!solids.length) throw new Error('the part it goes on has no geometry');
  const one = solids.length > 1 ? kernel().Manifold.union(solids) : solids[0];
  const skin = TriangleBVH.fromSolid(one);
  if (solids.length > 1) one.delete();
  solids.forEach((x) => x.delete());

  // where they go
  const L: Layout = {};
  if (c.axis !== undefined) { if (!AXES[c.axis]) throw new Error('axis must be x, y, z, -x, -y or -z'); L.axis = new Vector3(0, 0, 1).applyMatrix4(AXES[c.axis]()).toArray() as Vec3; }
  if (c.at ?? c.position) L.through = vec('at', c.at ?? c.position);
  if (c.spine) L.spine = (c.spine as unknown[]).map((p) => vec('spine', p));
  if (c.rows !== undefined) L.rows = c.rows;
  if (c.columns !== undefined) L.columns = c.columns;
  if (c.count !== undefined) L.count = c.count;
  if (c.spacing !== undefined) L.spacing = Array.isArray(c.spacing) ? [c.spacing[0], c.spacing[1] ?? c.spacing[0]] : [c.spacing, c.spacing];
  if (c.stagger) L.stagger = c.stagger === true ? 0.5 : c.stagger;
  if (c.span !== undefined) L.span = Array.isArray(c.span) ? c.span as [number, number] : [c.span, c.span];
  // turned the other way, an axis counts down
  if (L.span && String(c.axis ?? '').startsWith('-')) L.span = [-L.span[0], -L.span[1]];
  if (c.scatter) L.scatter = c.scatter;
  if (c.path) L.path = (c.path as unknown[]).map((p) => vec('path', p));
  if (c.points) L.points = (c.points as unknown[]).map((p) => vec('points', p));
  const given = c.outline as undefined | Vec2[] | Vec2[][] | { rings?: Vec2[][]; seen?: SeenFrom };
  if (c.side !== undefined || given) {
    const spec = (Array.isArray(given) ? { rings: (typeof given[0]?.[0] === 'number' ? [given] : given) as Vec2[][] } : given) as { rings?: Vec2[][]; seen?: SeenFrom } | undefined;
    const seen = c.side === undefined ? spec?.seen : undefined;
    const view = VIEWS[c.side ?? 'front'];
    if (!view) throw new Error('side must be front, back, left, right, top or bottom: where it is seen from');
    L.view = seen ? { right: seen.right, up: seen.up, toward: seen.toward } : view;
    if (spec) {
      if (!spec.rings?.length || spec.rings[0].length < 3) throw new Error('outline must be "@name" or at least 3 points round the area');
      L.inside = within(spec.rings, seen ? null : view, seen);
    }
  }
  const laid = layOut(skin, L);
  if (!laid.spots.length) throw new Error('none of them land on the surface: check the outline, span and side, and that there is room for one');
  if (laid.spots.length > MOST_PLACES) throw new Error(`that is more than ${MOST_PLACES} details`);
  if (laid.missed > 0.05 * laid.spots.length && (c.path || c.points || !L.inside)) m.warnings.push(`${label}: ${laid.missed} of ${laid.missed + laid.spots.length} places have no surface under them, so they are left out.`);
  const mm = (v: number) => Math.round(v * 10) / 10;
  m.notes?.push(`${label}: ${laid.spots.length} details${laid.rows > 1 ? ` in ${laid.rows} rows` : ''}, across = ${mm(laid.across)} mm and along = ${mm(laid.along)} mm`);

  // what goes there
  const { bodies: _b, self: _s, ...own } = m;
  const parts = detailParts(c.detail as Detail, laid.across, laid.along, `${label}.detail`).flatMap((p) => makePart(doc, own, p, `${label}, detail`));
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const id of parts) { const s = m.engine.worldSolid(doc, id)!, b = s.boundingBox(); s.delete(); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], b.min[k]); hi[k] = Math.max(hi[k], b.max[k]); } }
  let seed = 11;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2147483648 - 1; };
  const along = (v: unknown, t: number, none: number) => {
    if (v === undefined) return none;
    const list = (Array.isArray(v) ? v : [v]) as number[], at = t * (list.length - 1), i = Math.min(list.length - 2, Math.floor(at));
    return list.length < 2 ? list[0] : list[i] + (list[i + 1] - list[i]) * (at - i);
  };
  const vary = Math.max(0, Math.min(1, c.vary === true ? 0.3 : c.vary ?? 0));
  const places = laid.spots.map((q) => placeFor(q, {
    lo, hi, bend: c.bend !== false, size: along(c.row_size, q.through, 1) * (1 + 0.5 * vary * rnd()),
    lean: along(c.row_tilt, q.through, 0) + 20 * vary * rnd(), spin: 25 * vary * rnd(),
  }));

  // one body for each look, and for each band of rows when they change colour
  const color = colorOf(c.color), bands = (c.colors as string[] | undefined)?.map(colorOf);
  if (bands && !bands.length) throw new Error('colors must list at least one colour, from the first row to the last');
  const looks = new Map<string, string[]>();
  for (const id of parts) {
    const n = doc.nodes[id];
    if (c.material && n.material === DEFAULT_MATERIAL) n.material = c.material;
    const k = JSON.stringify([n.color ?? null, n.material]);
    looks.set(k, [...(looks.get(k) ?? []), id]);
  }
  const made: string[] = [];
  for (const [k, ids] of looks) {
    const [mine, material] = JSON.parse(k) as [string | null, string];
    const sets = !mine && bands ? bands.map((b, i) => ({ color: b, list: places.filter((_, j) => Math.min(bands.length - 1, Math.floor(laid.spots[j].through * bands.length)) === i) })).filter((x) => x.list.length) : [{ color: mine ?? color, list: places }];
    // copies for the other bands before the first takes the originals
    const sources = sets.map((_, i) => (i ? ids.map((id) => duplicate(doc, id)) : ids));
    sets.forEach((set, i) => {
      const name = c.name ?? (looks.size > 1 ? `${c.ref ? sentence(String(c.ref)) : 'Pattern'}: ${doc.nodes[ids[0]].name.toLowerCase()}` : c.ref ? sentence(String(c.ref)) : undefined);
      const id = createPattern(doc, sources[i], { type: 'places', places: set.list, ...(m.coarse ? { loose: true } : {}) }, [0, 0, 0], name);
      const n = doc.nodes[id];
      n.color = set.color; n.material = material;
      n.make = { process: 'none', up: '+z' };
      solidOr(doc, m, id);
      made.push(id);
    });
  }
  return made;
}

/** One copy's numbers (see PatternSpec): its size for the room there, its lean, how it bends to the surface, and where it goes. */
function placeFor(q: Spot, o: { lo: number[]; hi: number[]; bend: boolean; size: number; lean: number; spin: number }): number[] {
  const [a, b] = q.size, size = [o.size * a, o.size * b, o.size * Math.sqrt(a * b)];
  const tilt = o.lean * D2R, tall = Math.max(Math.abs(o.lo[2]), Math.abs(o.hi[2])) * size[2];
  const hx = Math.max(Math.abs(o.lo[0]), Math.abs(o.hi[0])) * size[0], flat = Math.max(Math.abs(o.lo[1]), Math.abs(o.hi[1])) * size[1];
  const hy = flat * Math.abs(Math.cos(tilt)) + tall * Math.abs(Math.sin(tilt));
  // bent where the surface turns enough under it to show; what stands far out of it (a leaf, a spike) would fan out, so it stays as it is
  const out0 = tall * Math.abs(Math.cos(tilt)) + flat * Math.abs(Math.sin(tilt));
  const bent = (k: number, half: number) => (o.bend && Math.abs(k) * half > 0.05 && Math.abs(k) * half < 1.25 && Math.abs(k) * out0 < 0.6 ? k : 0);
  const kx = bent(q.bend[0], hx), ky = bent(q.bend[1], hy);
  // a flat one that is not bent goes in until its edges touch
  const low = o.lo[2] * size[2], lift = (k: number, was: number, half: number) => (k || was <= 0 || was * half > 0.6 ? 0 : (was * half * half) / 2);
  const gap = lift(kx, q.bend[0], hx) + lift(ky, q.bend[1], hy);
  const sink = low > -gap - 0.03 && low < 0.2 ? gap + 0.03 + low : 0;
  const t = decompose(new Matrix4().makeBasis(new Vector3(...q.x), new Vector3(...q.y), new Vector3(...q.z)));
  const n = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d + 0;
  const out = [...q.at.map((v, i) => n(v - q.z[i] * sink, 3)), ...t.rotation.map((v) => n(v, 2)), ...size.map((v) => Math.max(0.001, n(v, 3))), n(o.lean, 1), n(o.spin, 1), n(kx, 5), n(ky, 5)];
  const usual = [NaN, NaN, NaN, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0];
  while (out.length > 3 && out[out.length - 1] === usual[out.length - 1]) out.pop();
  return out;
}

const area2 = (ring: Vec2[]) => ring.reduce((s, [x, y], i) => { const [a, b] = ring[(i + 1) % ring.length]; return s + x * b - a * y; }, 0);

/** The parts a part is laid on. */
export function laidOn(p: PartSpec): string[] {
  const under = p.shape === 'inlay' || p.shape === 'surface_pattern' ? p.on : p.shape === 'belt' ? p.around : p.shape === 'bolt_holes' ? p.of : [];
  const own = (Array.isArray(under) ? under : [under]).filter((x): x is string => typeof x === 'string');
  return [...own, ...NESTED.flatMap((k) => (Array.isArray(p[k]) ? (p[k] as PartSpec[]).flatMap(laidOn) : []))];
}

/** A part without the skins laid on others: they change no outline, so quick tries leave them out. */
export function withoutInlays(p: PartSpec): PartSpec | null {
  if (p.shape === 'inlay') return null;
  const inlays = (q: PartSpec): boolean => q.shape === 'inlay' || NESTED.some((k) => Array.isArray(q[k]) && (q[k] as PartSpec[]).some(inlays));
  if (!inlays(p)) return p;
  const out = { ...p };
  for (const k of NESTED) if (Array.isArray(out[k])) out[k] = (out[k] as PartSpec[]).map(withoutInlays).filter(Boolean);
  return Array.isArray(out.parts) && !(out.parts as unknown[]).length ? null : out;
}

/** What a part is made from, to tell whether it must be made again. */
function partKey(program: ModelProgram, p: PartSpec, list: Concrete[]): string {
  const on = laidOn(p);
  return JSON.stringify(list) + (on.length ? JSON.stringify(on.map((ref) => [ref, program.made[ref]?.key ?? '', program.made[ref]?.left ?? ''])) : '');
}

const MIRROR_PLANE: Record<string, 'yz' | 'xz' | 'xy'> = { x: 'yz', y: 'xz', z: 'xy' };

/** Builds a shape on its own, so one that cannot be made is explained in the kernel's words. */
export function checkBuilds(shape: ShapeType, params: ShapeParams): void {
  const m = buildPart({ id: 'check', kind: 'part', shape, params, name: 'check', parent: null, position: [0, 0, 0], rotation: [0, 0, 0], visible: true, material: 'pla' });
  const empty = m.isEmpty();
  m.delete();
  if (empty) throw new Error('That makes no solid: check the sizes and that the outline goes round a space');
}

/** A route that bends too tightly for what follows it gets the corners it can have. */
function eased(b: { shape: ShapeType; params: ShapeParams }, m: Maker, label: string): void {
  const tryIt = (p: ShapeParams) => { try { checkBuilds(b.shape, p); return true; } catch { return false; } };
  if (tryIt(b.params)) return;
  const d = b.params.diameter ?? 0;
  const ways: ShapeParams[] = [
    { ...b.params, corners: 'bend', bend_radius: Math.max(0.55 * d, 0.5), bend_radii: undefined },
    { ...b.params, corners: 'sharp', bend_radii: undefined },
  ];
  const got = ways.find(tryIt);
  if (!got) return;
  b.params = got;
  m.warnings.push(`${label}: its route turns too tightly for smooth corners, so it has ${got.corners === 'bend' ? 'tight bends' : 'sharp corners'} instead. Spread the points out or make it thinner for smooth ones.`);
}

function solidOr(doc: Doc, m: Maker, id: string) {
  const s = m.engine.localSolid(doc, id);
  const n = doc.nodes[id];
  // the kernel's own words say what is wrong with a shape
  if (!s && n.kind === 'part') checkBuilds(n.shape, n.params);
  if (!s) throw new Error('that makes no solid: check its sizes, and that its outline goes round a space');
  return s;
}

function apart(doc: Doc, m: Maker, a: string, b: string): boolean {
  const x = m.engine.worldSolid(doc, a), y = m.engine.worldSolid(doc, b);
  try {
    if (!x || !y) return true;
    const p = x.boundingBox(), q = y.boundingBox();
    if ([0, 1, 2].some((k) => p.min[k] > q.max[k] + 1e-3 || q.min[k] > p.max[k] + 1e-3)) return true;
    return x.minGap(y, 0.01) > 1e-3;
  } finally { x?.delete(); y?.delete(); }
}

/** Makes a worked-out part in the document. A group makes several bodies unless as_one. */
export function makePart(doc: Doc, m: Maker, c: Concrete, where = ''): string[] {
  const label = where || String(c.ref ?? c.name ?? c.shape ?? 'part');
  if (typeof c.material === 'string') {
    c = { ...c, material: materialNamed(c.material) };
    if (!isMaterialId(c.material)) throw new Error(`unknown material "${c.material}": use one of ${MATERIALS.map((x) => x.id).join(', ')}`);
  }
  const siblings = new Map<string, string[]>();
  const inside = (list: Concrete[], what: string, self?: string) => list.flatMap((k, i) => {
    try {
      const within: Maker = what === 'part' ? { ...m, self: undefined, bodies: (ref) => siblings.get(ref) ?? m.bodies?.(ref) } : self ? { ...m, self } : m;
      const got = makePart(doc, within, k, `${label}, ${what} ${i + 1}`);
      if (what === 'part' && k.ref) siblings.set(String(k.ref), [...(siblings.get(String(k.ref)) ?? []), ...got]);
      return got;
    } catch (e) {
      const msg = (e as Error).message;
      throw new Error(/, (cut|add|keep|part) \d/.test(msg) ? msg : `${what} ${i + 1}: ${msg}`);
    }
  });
  let ids: string[];
  const color = colorOf(c.color);
  if (c.parts) {
    if (c.shape && c.shape !== 'group') throw new Error('a group has parts instead of a shape');
    // what a group's parts are not named themselves, they are called after it
    const called = c.name ?? (c.ref ? sentence(String(c.ref)) : undefined);
    ids = inside(c.parts.map((k: Concrete) => (called && !k.name && !k.ref ? { ...k, name: called } : k)), 'part');
    if (!ids.length) throw new Error('the group has no parts');
    if (c.as_one && ids.length > 1) ids = [combine(doc, 'union', ids[0], ids.slice(1), c.name)];
    if (color) ids.forEach((id) => { doc.nodes[id].color ??= color; });
  } else if (c.shape === 'inlay') {
    ids = [inlay(doc, m, c)];
  } else if (c.shape === 'surface_pattern') {
    ids = laidPattern(doc, m, c, label);
  } else if (c.shape === 'belt') {
    ids = [wrapped(doc, m, c, label)];
  } else if (c.shape === 'bolt_holes') {
    if (!/, cut \d+$/.test(label)) throw new Error('bolt_holes goes inside the "cut" of the plate the component is bolted to');
    ids = boltHoles(doc, m, c);
  } else if (c.shape === 'component' || c.component) {
    ids = bought(doc, m, c);
    c = { ...c, mirror: undefined };
  } else {
    if (!c.shape) throw new Error('needs a shape, or parts for a group');
    if (c.shape === 'sculpt' && m.coarse) c = { ...c, detail: Math.max(c.detail ?? 0, reach(c.items ?? []) / 24) };
    const b = baseOf(c);
    const t = decompose(b.place);
    if (b.shape === 'pipe' || b.shape === 'profile_sweep') eased(b, m, label);
    const id = addPart(doc, { shape: b.shape, params: b.params, name: c.name ?? (c.ref ? sentence(String(c.ref)) : undefined), position: t.position, rotation: t.rotation, material: c.material, color });
    solidOr(doc, m, id);
    ids = [id];
  }
  const each = (fn: (id: string) => string) => { ids = ids.map(fn); };
  const keepLook = (made: string, from: string) => { const n = doc.nodes[made], o = doc.nodes[from]; n.color = o.color ?? null; n.material = o.material; return made; };
  if (c.add?.length) each((id) => { const name = doc.nodes[id].name; const tools = inside(c.add, 'add', id); const made = keepLook(combine(doc, 'union', id, tools), id); doc.nodes[made].name = name; return made; });
  if (c.cut?.length) each((id) => {
    const tools = inside(c.cut, 'cut', id);
    if (!m.coarse && !c.cut.some((k: Concrete) => k.shape === 'bolt_holes')) for (const [i, t] of tools.entries()) if (apart(doc, m, id, t)) m.warnings.push(`${label}: cut ${i + 1} does not reach it, so it cuts nothing away.`);
    const name = doc.nodes[id].name;
    const made = keepLook(cutInto(doc, id, tools), id);
    doc.nodes[made].name = name;
    return made;
  });
  if (c.keep?.length) each((id) => { const name = doc.nodes[id].name; const made = keepLook(combine(doc, 'intersect', id, inside(c.keep, 'keep', id)), id); doc.nodes[made].name = name; return made; });
  if (c.add?.length || c.cut?.length || c.keep?.length || c.as_one) ids.forEach((id) => solidOr(doc, m, id));
  for (const kind of ['round', 'bevel'] as const) {
    if (!c[kind] || m.coarse) continue;
    const spec = typeof c[kind] === 'number' ? { size: c[kind] } : c[kind];
    for (const id of ids) {
      let done = false;
      for (const f of [1, 0.6, 0.35]) {
        const before = JSON.stringify(doc.nodes[id]);
        try {
          roundEdges(doc, m.engine, id, (spec.which ?? 'all') as EdgeRule, kind === 'bevel' ? 'chamfer' : 'round', spec.size * f);
          solidOr(doc, m, id);
          done = true;
          if (f < 1) m.warnings.push(`${label}: its edges only take a ${kind} of ${Math.round(spec.size * f * 100) / 100} mm, not ${spec.size}.`);
          break;
        } catch { doc.nodes[id] = JSON.parse(before); }
      }
      if (!done) m.warnings.push(`${label}: its edges could not be ${kind === 'round' ? 'rounded' : 'bevelled'}, so they are sharp.`);
    }
  }
  // a group is moved as a whole; a part went to its place already
  if (c.parts && (c.at || c.position || c.turn || c.rotation)) {
    const g = composeMatrix(vec('at', c.at ?? c.position ?? [0, 0, 0]), vec('turn', c.turn ?? c.rotation ?? [0, 0, 0]));
    for (const id of ids) {
      const n = getNode(doc, id);
      const t = decompose(g.clone().multiply(localMatrix(n)));
      n.position = t.position; n.rotation = t.rotation;
    }
  }
  if (c.mirror && m.moves?.has(String(c.ref ?? ''))) {
    // a part that moves on a joint is two parts when mirrored, each turning by itself
    for (const axis of (Array.isArray(c.mirror) ? c.mirror : [c.mirror]) as string[]) {
      if (!MIRROR_PLANE[axis]) throw new Error('mirror must be "x", "y" or "z": the direction it is flipped along');
      const o: Vec3 = [0, 0, 0];
      o['xyz'.indexOf(axis)] = Array.isArray(c.mirror_at) ? c.mirror_at['xyz'.indexOf(axis)] : c.mirror_at ?? 0;
      m.copies = (m.copies ?? 1) * 2;
      ids = [...ids, ...ids.map((id) => {
        const name = doc.nodes[id].name;
        const made = keepLook(createPattern(doc, [duplicate(doc, id)], { type: 'mirror', plane: MIRROR_PLANE[axis], alone: true }, o), id);
        doc.nodes[made].name = uniqueName(doc, name);
        return made;
      })];
    }
    ids.forEach((id) => solidOr(doc, m, id));
  } else if (c.mirror) {
    for (const axis of (Array.isArray(c.mirror) ? c.mirror : [c.mirror]) as string[]) {
      if (!MIRROR_PLANE[axis]) throw new Error('mirror must be "x", "y" or "z": the direction it is flipped along');
      const o: Vec3 = [0, 0, 0];
      o['xyz'.indexOf(axis)] = Array.isArray(c.mirror_at) ? c.mirror_at['xyz'.indexOf(axis)] : c.mirror_at ?? 0;
      each((id) => { const name = doc.nodes[id].name; const made = keepLook(createPattern(doc, [id], { type: 'mirror', plane: MIRROR_PLANE[axis] }, o), id); doc.nodes[made].name = name; return made; });
    }
    ids.forEach((id) => solidOr(doc, m, id));
  }
  return ids;
}

const sentence = (s: string) => { const t = s.replace(/_/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

/** Roughly how far a sculpt reaches, for a coarse grid. */
function reach(items: SculptItem[]): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const add = (x: number, y: number, z: number, r = 0) => [x, y, z].forEach((v, k) => { lo[k] = Math.min(lo[k], v - r); hi[k] = Math.max(hi[k], v + r); });
  for (const it of items) {
    const [ax, ay, az] = it.at ?? [0, 0, 0];
    for (const p of it.path ?? []) add(ax + p[0], ay + p[1], az + p[2], p[3] / 2);
    if (it.size) add(ax, ay, az, Math.max(...it.size) / 2);
    const rings = (r: unknown) => (Array.isArray(r) ? (Array.isArray(r[0]) && typeof r[0][0] === 'number' ? [r] : r) : []) as Vec2[][];
    for (const g of [...rings(it.rings), ...rings(it.front)]) for (const [x, z] of g) add(ax + x, ay, az + z);
    for (const g of rings(it.side)) for (const [y, z] of g) add(ax, ay + y, az + z);
  }
  return Math.max(1, ...lo.map((v, k) => hi[k] - v).filter(Number.isFinite));
}

// ---------------------------------------------------------------- models

export interface ModelChange {
  /** Joints, by ref: those given replace the ones with the same ref; an empty list takes them all away. */
  joints?: JointSpec[];
  vars?: Record<string, number | string>;
  parts?: PartSpec[];
  remove?: string[];
}
export interface ModelReport {
  made: Array<{ ref: string; ids: string[]; changed: boolean }>;
  errors: string[];
  warnings: string[];
  vars: Record<string, number>;
  /** What was laid on surfaces: how many, and the room each has. */
  notes: string[];
  /** How its parts move, when it has joints. */
  joints: Joint[];
  /** What drives what between them. */
  links: JointLink[];
}

/** What a joint is called: its ref, or the part it moves. */
export const jointRef = (j: JointSpec) => String(j.ref ?? j.name ?? (isLink(j) ? `${LINK_KINDS.find((k) => j[k] !== undefined)} ${linkWords(j).join(' and ')}` : [j.part ?? j.parts].flat()[0]) ?? 'joint');

/** The parts with a ref each: given ones kept, the rest named from their name or shape. */
function withRefs(parts: PartSpec[], taken: Set<string>): PartSpec[] {
  return parts.map((p, i) => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error(`parts[${i}] must be an object with a shape`);
    let ref = typeof p.ref === 'string' && p.ref ? p.ref : '';
    if (!ref) {
      const base = String(p.name ?? p.component ?? p.shape ?? 'group').replace(/\{[^}]*\}/g, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'part';
      ref = base;
      for (let n = 2; taken.has(ref); n++) ref = `${base}_${n}`;
    }
    taken.add(ref);
    return { ...p, ...(p.component && !p.parts ? { shape: 'component' } : {}), ref };
  });
}

/** A program with changes put in: sizes set, parts replaced by ref or added, parts removed. */
export function changeProgram(old: ModelProgram | undefined, ch: ModelChange): { program: ModelProgram; sent: Set<string>; gone: string[] } {
  const program: ModelProgram = old ? structuredClone(old) : { vars: {}, parts: [], made: {} };
  Object.assign(program.vars, ch.vars ?? {});
  const gone = (ch.remove ?? []).filter((ref) => program.parts.some((p) => p.ref === ref));
  const dropped = (ch.remove ?? []).filter((ref) => !gone.includes(ref) && program.joints?.some((j) => jointRef(j) === ref));
  if (dropped.length) program.joints = program.joints!.filter((j) => !dropped.includes(jointRef(j)));
  if (ch.joints) {
    if (!Array.isArray(ch.joints) || ch.joints.some((j) => !j || typeof j !== 'object' || Array.isArray(j))) throw new Error('joints must be a list of objects such as {"part": "wheel", "turns_on": "body"}');
    const sent = new Set(ch.joints.map(jointRef));
    program.joints = ch.joints.length ? [...(program.joints ?? []).filter((j) => !sent.has(jointRef(j))), ...ch.joints] : [];
  }
  if (!program.joints?.length) delete program.joints;
  for (const ref of ch.remove ?? []) if (!gone.includes(ref) && !dropped.includes(ref)) throw new Error(`remove: the model has no part "${ref}" (it has ${program.parts.map((p) => p.ref).join(', ') || 'none'})`);
  program.parts = program.parts.filter((p) => !gone.includes(p.ref as string));
  const parts = withRefs(ch.parts ?? [], new Set(program.parts.map((p) => p.ref as string)));
  const seen = new Set<string>();
  for (const p of parts) {
    const ref = p.ref as string;
    if (seen.has(ref)) throw new Error(`two parts are called "${ref}": give each its own ref`);
    seen.add(ref);
    const i = program.parts.findIndex((q) => q.ref === ref);
    if (i < 0) program.parts.push(p);
    // a part sent again with only some settings keeps the rest
    else program.parts[i] = p.shape === 'component' && p.component === program.parts[i].component ? { ...program.parts[i], ...p, options: { ...(program.parts[i].options as object ?? {}), ...(p.options as object ?? {}) } }
      : p.shape || p.parts ? p : Object.fromEntries(Object.entries({ ...program.parts[i], ...p }).filter(([, v]) => v !== null));
  }
  return { program, sent: seen, gone };
}

/** The saved outline a setting names, as "@name" or {"trace": "name"}. */
const namedIn = (v: unknown): string | null =>
  typeof v === 'string' ? (v.startsWith('@') ? v.slice(1) : null) : v && typeof v === 'object' && typeof (v as { trace?: unknown }).trace === 'string' ? (v as { trace: string }).trace : null;

/**
 * A part made from a saved outline has that outline's openings too, written into
 * the part as `holes`, unless it says which holes it wants ("holes": [] for none).
 * What cannot have openings is said, so none goes missing unseen.
 */
function withOpenings(p: PartSpec, sent: PartSpec | null, outlines: Record<string, SavedOutline>, label: string, warnings: string[]): PartSpec {
  const out: PartSpec = { ...p }, holesOf = (v: unknown) => { const n = namedIn(v); return n ? outlines[n]?.holes.length ?? 0 : 0; };
  if (p.shape === 'extrude' || p.shape === 'inlay' || p.shape === 'sweep') {
    const from = p.shape === 'sweep' ? (p.section as { points?: unknown } | undefined)?.points : p.points;
    // holes that came with the outline before go when the outline changes
    const stale = !!sent && sent !== p && (p.shape === 'sweep' ? sent.section : sent.points) !== undefined && sent.holes === undefined && namedIn(p.holes) !== null;
    if (p.holes === undefined || p.holes === null || stale) { if (holesOf(from)) out.holes = structuredClone(from); else delete out.holes; }
  } else if (p.shape === 'loft') {
    const n = Math.max(0, ...((p.sections as Array<{ points?: unknown; section?: { points?: unknown } }> | undefined) ?? []).map((s) => holesOf(s?.section?.points ?? s?.points)));
    if (n) warnings.push(`${label}: its outline has ${n} opening${n === 1 ? '' : 's'}, and a loft is solid. Cut ${n === 1 ? 'it' : 'them'} out with "cut".`);
  } else if (p.shape === 'revolve' && holesOf(p.profile)) warnings.push(`${label}: its outline has openings, and a revolve is made from the outside line only. Cut them out with "cut".`);
  if (Array.isArray(p.items)) {
    out.items = (p.items as Record<string, unknown>[]).map((it) => {
      const named = ['rings', 'front', 'side', 'top'].filter((k) => holesOf(it?.[k]));
      return named.length ? { ...it, ...Object.fromEntries(named.map((k) => [k, { ...(typeof it[k] === 'object' ? it[k] as object : {}), trace: namedIn(it[k]), openings: true }])) } : it;
    });
  }
  for (const k of NESTED) if (p[k]) out[k] = (Array.isArray(p[k]) ? p[k] as PartSpec[] : [p[k] as PartSpec]).map((q, i) => (q && typeof q === 'object' ? withOpenings(q, null, outlines, `${label}, ${k} ${i + 1}`, warnings) : q));
  return out;
}

/** How a body was left, to tell later whether the person changed it by hand. */
function leftAs(doc: Doc, ids: string[]): string {
  let h = 5381;
  for (const id of ids) {
    const n = doc.nodes[id];
    if (!n) return 'gone';
    const t = JSON.stringify([n.position, n.rotation, n.color ?? null, n.kind === 'part' ? n.params : n.children, n.edges ?? null]);
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

/** Notes that a part's bodies now are what the model says, after both were changed the same way. */
export function asBuilt(doc: Doc, program: ModelProgram, ref: string): void {
  const p = program.parts.find((q) => q.ref === ref), was = program.made[ref];
  if (!p || !was) return;
  try { was.key = partKey(program, p, resolvePart(p, resolveVars(program.vars), doc.outlines ?? {})); } catch { was.key = ''; }
  was.left = leftAs(doc, was.ids);
}

function renameNode(doc: Doc, from: string, to: string) {
  if (from === to || doc.nodes[to]) return;
  const n = doc.nodes[from];
  delete doc.nodes[from];
  n.id = to;
  doc.nodes[to] = n;
  doc.order = doc.order.map((o) => (o === from ? to : o));
  if (n.kind !== 'part') for (const k of n.children) doc.nodes[k].parent = to;
}

/**
 * Builds a model, or rebuilds what a change to it touches, in the given draft.
 * A part that cannot be made is reported and the rest still are.
 */
export function buildProgram(doc: Doc, engine: GeometryEngine, name: string, ch: ModelChange): ModelReport {
  const old = doc.models?.[name];
  const { program, sent, gone } = changeProgram(old, ch);
  if (!program.parts.length) throw new Error('the model has no parts: give parts');
  const vars = resolveVars(program.vars);
  const m: Maker = { engine, warnings: [], notes: [], bodies: (ref) => program.made[ref]?.ids };
  for (const [i, p] of program.parts.entries()) {
    const ref = p.ref as string;
    if (sent.has(ref)) program.parts[i] = withOpenings(p, ch.parts?.find((q) => q.ref === ref) ?? null, doc.outlines ?? {}, ref, m.warnings);
  }
  const errors: string[] = [];
  const made: ModelReport['made'] = [];
  const first = doc.order.findIndex((id) => Object.values(old?.made ?? {}).some((x) => x.ids.includes(id)));
  // parts on joints: a mirrored one is made as two parts
  m.moves = new Set((program.joints ?? []).flatMap((j) => (j.fixed_to === undefined && !isLink(j) ? [j.part ?? j.parts].flat().map(String) : [])));
  for (const ref of gone) { deleteNodes(doc, (old?.made[ref]?.ids ?? []).filter((id) => doc.nodes[id])); delete program.made[ref]; }
  for (const p of program.parts) {
    const ref = p.ref as string;
    const was = program.made[ref];
    try {
      const list = resolvePart(p, vars, doc.outlines ?? {});
      const key = partKey(program, p, list) + (p.mirror && m.moves.has(ref) ? 'apart' : '');
      if (was && was.key === key && !(sent.has(ref) && was.ids.some((id) => !doc.nodes[id]))) { made.push({ ref, ids: was.ids.filter((id) => doc.nodes[id]), changed: false }); continue; }
      const nodesBefore = new Set(Object.keys(doc.nodes));
      let ids: string[] = [], each: number[] = [];
      try {
        ids = list.flatMap((c) => {
          m.copies = 1;
          const got = makePart(doc, m, c);
          each.push(...Array.from({ length: m.copies }, () => got.length / m.copies!));
          return got;
        });
        if (p.as_one && !p.parts && ids.length > 1) { const nm = doc.nodes[ids[0]].name; const look = doc.nodes[ids[0]]; const one = combine(doc, 'union', ids[0], ids.slice(1)); Object.assign(doc.nodes[one], { name: nm, color: look.color ?? null, material: look.material }); ids = [one]; each = [1]; }
      } catch (e) {
        deleteNodes(doc, Object.keys(doc.nodes).filter((id) => !nodesBefore.has(id)));
        throw e;
      }
      if (was) {
        const there = was.ids.filter((id) => doc.nodes[id]);
        if (there.length && leftAs(doc, was.ids) !== was.left) m.warnings.push(`${ref} had been changed by hand since it was made; it was made again from the model, so that change is gone.`);
        const names = there.map((id) => doc.nodes[id].name);
        deleteNodes(doc, there);
        if (was.ids.length === ids.length) { ids.forEach((id, i) => renameNode(doc, id, was.ids[i])); ids = was.ids.map((id, i) => (doc.nodes[id] ? id : ids[i])); }
        // "Seat 2" while the old one was still there
        if (names.length === ids.length) ids.forEach((id, i) => { if (doc.nodes[id].name.replace(/ \d+$/, '') === names[i].replace(/ \d+$/, '')) doc.nodes[id].name = names[i]; });
      }
      program.made[ref] = { ids, key, left: leftAs(doc, ids), ...(each.length > 1 || each[0] !== ids.length ? { each } : {}) };
      made.push({ ref, ids, changed: true });
    } catch (e) {
      errors.push(`${ref}: ${(e as Error).message}${was ? ' (left as it was)' : ''}`);
      if (was) made.push({ ref, ids: was.ids.filter((id) => doc.nodes[id]), changed: false });
    }
  }
  if (errors.length && !made.some((x) => x.changed) && !gone.length) throw new Error(errors.join('; '));
  // the model's bodies together, in the order it lists them
  const all = made.flatMap((x) => x.ids);
  const rest = doc.order.filter((id) => !all.includes(id));
  const at = first < 0 ? rest.length : Math.min(first, rest.length);
  doc.order = [...rest.slice(0, at), ...all.filter((id) => doc.nodes[id]?.parent === null), ...rest.slice(at)];
  doc.models = { ...(doc.models ?? {}), [name]: program };
  for (const p of program.parts) {
    if (p.weighs === undefined || p.weighs === null || !made.some((x) => x.ref === p.ref && x.changed)) continue;
    try {
      const kg = evalValue(p.weighs, '#', vars, { outlines: {} }, `${p.ref}.weighs`) as number;
      if (typeof kg !== 'number' || !(kg > 0)) throw new Error(`${p.ref}: weighs must be a weight in kg, above 0`);
      const ids = (program.made[p.ref as string]?.ids ?? []).filter((id) => doc.nodes[id]);
      const each = copiesOf(program, p.ref as string)?.length ?? 1;
      // a group's weight is shared out over its bodies by their size
      const size = ids.map((id) => { const s = engine.worldSolid(doc, id); const v = s?.volume() ?? 0; s?.delete(); return v; });
      const sum = size.reduce((a, b) => a + b, 0);
      doc.physics = { gravity: 9.81, floor: true, speed: 1, ...doc.physics, bodies: { ...(doc.physics?.bodies ?? {}) } };
      ids.forEach((id, i) => { doc.physics!.bodies[id] = { ...doc.physics!.bodies[id], mass: (kg * each * size[i]) / Math.max(1e-9, sum) }; });
    } catch (e) { errors.push((e as Error).message); }
  }
  const joints = modelJoints(doc, engine, name, program, vars, errors, m.warnings);
  return { made, errors, warnings: m.warnings, vars, notes: m.notes ?? [], joints, links: (doc.links ?? []).filter((l) => l.from?.model === name) };
}

/** Settings of a joint that hold words. */
const JOINT_WORDS = new Set(['ref', 'name', 'part', 'parts', 'turns_on', 'slides_on', 'fixed_to', 'follows', 'keys', 'pedal', 'brakes', ...LINK_KINDS]);
/** Whether a joint's setting is kept as it is written: words, a direction by name, and what a link goes to. */
const saysWords = (s: JointSpec, k: string) => JOINT_WORDS.has(k) || ((k === 'axis' || k === 'toward') && typeof s[k] === 'string') || (k === 'to' && isLink(s));

/** The bodies of a model's part, one list for each of its copies. */
export function copiesOf(program: ModelProgram, ref: string): string[][] | null {
  const made = program.made[ref];
  if (!made) return null;
  let at = 0;
  return made.each ? made.each.map((n) => made.ids.slice(at, (at += n))) : [made.ids];
}

/** Makes a model's joints again from what it says, keeping speeds and ranges the person set since. */
function modelJoints(doc: Doc, engine: GeometryEngine, name: string, program: ModelProgram, vars: Record<string, number>, errors: string[], warnings: string[]): Joint[] {
  const was = (doc.joints ?? []).filter((j) => j.from?.model === name);
  const others = (doc.joints ?? []).filter((j) => j.from?.model !== name);
  const put = (list: Joint[]) => { if (list.length) doc.joints = list; else delete doc.joints; };
  const otherLinks = (doc.links ?? []).filter((l) => l.from?.model !== name);
  const putLinks = (list: JointLink[]) => { if (list.length) doc.links = list; else delete doc.links; };
  const oldLinks = doc.links ?? [];
  putLinks(otherLinks);
  if (!program.joints?.length) { if (was.length) put(others); return []; }
  const res: Resolver = { outlines: doc.outlines ?? {} };
  const specs: JointSpec[] = [];
  const refOf: string[] = [];
  for (const raw of program.joints) {
    const label = jointRef(raw);
    try {
      const runs = loops(raw.repeat, vars, res, `joint ${label}`);
      runs.forEach((v, i) => {
        const s: JointSpec = {};
        for (const [k, x] of Object.entries(raw)) {
          if (k === 'repeat' || x === null || x === undefined) continue;
          s[k] = saysWords(raw, k) ? x : evalValue(x, '#', v, res, `joint ${label}.${k}`);
        }
        if (runs.length > 1) s.copy = i;
        specs.push(s);
        refOf.push(label);
      });
    } catch (e) { errors.push((e as Error).message); }
  }
  // a belt or chain that is drawn drives what it goes round, told or not
  for (const p of program.parts) {
    const round = p.shape === 'belt' && program.made[p.ref as string] ? laidOn(p) : [];
    if (round.length < 2 || specs.some((s) => (s.chain ?? s.belt) !== undefined && round.every((r) => linkWords(s).includes(r)))) continue;
    const chain = program.made[p.ref as string].ids.some((id) => { const n = doc.nodes[id]; return n?.kind === 'part' && !!n.params.chain; });
    specs.push({ ref: `${p.ref}_drive`, [chain ? 'chain' : 'belt']: round });
    refOf.push(`${p.ref}_drive`);
  }
  const find = (what: string): string[][] => {
    const own = copiesOf(program, what);
    if (own) { const there = own.map((g) => g.filter((id) => doc.nodes[id])).filter((g) => g.length); if (there.length) return there; }
    const id = doc.nodes[what] ? what : Object.values(doc.nodes).find((n) => n.name === what && n.parent === null)?.id;
    if (id) return [[id]];
    throw new Error(`there is no part "${what}" (the model has ${program.parts.map((p) => p.ref).join(', ')})`);
  };
  // skins go with what they are laid on
  const laid = new Map<string, string>();
  for (const p of program.parts) {
    if (p.shape !== 'inlay' && p.shape !== 'surface_pattern') continue;
    const mine = copiesOf(program, p.ref as string), on = laidOn(p)[0] ? copiesOf(program, laidOn(p)[0]) : null;
    mine?.forEach((g, i) => g.forEach((id) => { const under = on && (on[i] ?? on[0])[0]; if (under) laid.set(id, under); }));
  }
  put(others);
  const jointed = new Set(specs.flatMap((s) => (s.turns_on === undefined ? [] : [s.part ?? s.parts].flat().flatMap((p) => { try { return find(String(p)).flat(); } catch { return []; } }))));
  const turning = turnsAlready(doc, engine, jointed);
  const rest = program.parts.flatMap((p) => program.made[p.ref as string]?.ids ?? []).filter((id) => doc.nodes[id] && !turning.has(id));
  const own = specs.map((s, i) => ({ s, ref: refOf[i] }));
  const moving = own.filter((x) => !isLink(x.s)), linking = own.filter((x) => isLink(x.s));
  const got = makeJoints(doc, engine, moving.map((x) => x.s), find, { rest, model: name, laid });
  errors.push(...got.errors);
  warnings.push(...got.notes);
  const old = new Map(was.map((j) => [j.id, j]));
  const joints = got.joints.map((j, n) => {
    const i = got.specOf[n];
    const from = { model: name, ref: i < 0 ? 'rest' : moving[i].ref, key: i < 0 ? '' : JSON.stringify(moving[i].s) };
    const o = old.get(j.id);
    return o && o.from?.key === from.key && j.kind !== 'fixed' ? { ...j, drive: o.drive, range: o.range, steer: o.steer, pedal: o.pedal ?? j.pedal, name: o.name, from } : { ...j, from };
  });
  put([...others, ...joints]);
  if (linking.length) {
    const l = makeLinks(doc, engine, linking.map((x) => x.s), find, { model: name, taken: otherLinks });
    errors.push(...l.errors);
    warnings.push(...l.notes);
    putLinks([...otherLinks, ...l.links.map((k, i) => {
      const from = { model: name, ref: linking[l.specOf[i]].ref, key: JSON.stringify(linking[l.specOf[i]].s) };
      // a ratio set by hand stays while the model says the same: one from teeth follows them
      const o = oldLinks.find((x) => x.id === k.id && x.from?.key === from.key);
      return o && k.teeth && !o.teeth ? { ...k, ratio: Math.sign(k.ratio) * Math.abs(o.ratio), teeth: undefined, from } : { ...k, from };
    })]);
  }
  letLinksDrive(doc, engine, got.guessed, turning);
  if (got.loose.length) {
    doc.physics = { gravity: 9.81, floor: true, speed: 1, ...doc.physics, bodies: { ...(doc.physics?.bodies ?? {}) } };
    for (const id of got.loose) doc.physics.bodies[id] = { ...doc.physics.bodies[id], hold: 'loose' };
  }
  return joints;
}

/** Which of a model's named sizes each part uses, directly or through other sizes. */
export function varsUsed(program: ModelProgram): Set<string> {
  const used = new Set<string>();
  const words = (v: unknown): void => {
    if (typeof v === 'string') for (const w of v.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) { if (w in program.vars && !used.has(w)) { used.add(w); words(program.vars[w]); } }
    else if (Array.isArray(v)) v.forEach(words);
    else if (v && typeof v === 'object') Object.values(v).forEach(words);
  };
  program.parts.forEach(words);
  program.joints?.forEach(words);
  return used;
}

/** Bodies that touch nothing else in the list: how far each is from its nearest neighbour. */
export function looseBodies(doc: Doc, engine: GeometryEngine, ids: string[], reachMm: number): Array<{ id: string; near: string | null; gap: number }> {
  const solids = ids.map((id) => ({ id, s: engine.worldSolid(doc, id) })).filter((x) => x.s) as Array<{ id: string; s: NonNullable<ReturnType<GeometryEngine['worldSolid']>> }>;
  try {
    if (solids.length < 2) return [];
    const box = solids.map((x) => x.s.boundingBox());
    const group = solids.map((_, i) => i);
    const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
    const close = (i: number, j: number, by: number) => [0, 1, 2].every((k) => box[i].min[k] <= box[j].max[k] + by && box[j].min[k] <= box[i].max[k] + by);
    for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
      if (root(i) === root(j) || !close(i, j, 0.06)) continue;
      if (solids[i].s.minGap(solids[j].s, 0.06) <= 0.05) group[root(i)] = root(j);
    }
    const vol = new Map<number, number>();
    solids.forEach((x, i) => vol.set(root(i), (vol.get(root(i)) ?? 0) + x.s.volume()));
    const main = [...vol].sort((a, b) => b[1] - a[1])[0][0];
    const out: Array<{ id: string; near: string | null; gap: number }> = [];
    const told = new Set<number>();
    for (let i = 0; i < solids.length; i++) {
      const g = root(i);
      if (g === main || told.has(g)) continue;
      told.add(g);
      let best = { near: null as string | null, gap: Infinity };
      // between their boxes first, then exactly for the nearest when that is quick
      const apartBy = (j: number) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, box[i].min[k] - box[j].max[k], box[j].min[k] - box[i].max[k])));
      for (let j = 0; j < solids.length; j++) if (root(j) !== g && apartBy(j) < best.gap) best = { near: solids[j].id, gap: apartBy(j) };
      const j = solids.findIndex((x) => x.id === best.near);
      if (j >= 0 && best.gap < reachMm && solids[i].s.numTri() * solids[j].s.numTri() < 4e7) best.gap = solids[i].s.minGap(solids[j].s, reachMm);
      out.push({ id: solids[i].id, ...best });
    }
    return out;
  } finally { solids.forEach((x) => x.s.delete()); }
}

export const shapeWord = (shape: string) => SHAPE_LABEL[shape as ShapeType] ?? shape;
