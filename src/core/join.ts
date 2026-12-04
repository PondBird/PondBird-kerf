/**
 * Join, Cut and Intersect the way people expect them to work. Bodies picked
 * at different levels (a plate inside a joined bracket, and a separate shelf)
 * are combined as the whole bodies they belong to. Bodies that almost touch,
 * a hair apart along one direction, are closed up before they are joined, so
 * the result is one solid with no seam. And the result says when the bodies
 * do not touch at all, or a cutter misses the body it should cut.
 */
import type { CombineOp, Doc, Vec3 } from './types';
import { combine, getNode, setWorldTransform, topLevelOf, worldTransform } from './doc';
import type { GeometryEngine } from './kernel';

/** Bodies at most this far apart along one direction are moved together before joining, mm. */
export const CLOSE_GAP = 0.5;
/** Closer than this, two bodies touch, mm. */
const TOUCH = 1e-4;

export interface CombineResult {
  id: string;
  message: string;
  /** Something the person should know: the bodies do not touch, nothing was cut. */
  warning?: string;
}

const mm = (x: number) => String(Math.round(x * 100) / 100);

/** "A, B and C". */
export function listNames(doc: Doc, ids: string[]): string {
  const n = ids.map((i) => getNode(doc, i).name);
  return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

/**
 * The bodies to combine: the picked ones, or, when they are at different
 * levels, the whole top-level bodies they belong to. The first stays first.
 */
export function combinable(doc: Doc, ids: string[]): string[] {
  const picked = [...new Set(ids)];
  const parents = new Set(picked.map((i) => getNode(doc, i).parent ?? null));
  if (parents.size <= 1) return picked;
  return [...new Set(picked.map((i) => topLevelOf(doc, i)))];
}

/** How far apart two solids are (0 when they touch or overlap), looking no further than `reach`. */
function gapBetween(engine: GeometryEngine, doc: Doc, a: string, b: string, reach: number): number {
  const sa = engine.worldSolid(doc, a), sb = engine.worldSolid(doc, b);
  try {
    if (!sa || !sb || sa.isEmpty() || sb.isEmpty()) return Infinity;
    return sa.minGap(sb, reach);
  } finally {
    sa?.delete();
    sb?.delete();
  }
}

function worldBounds(engine: GeometryEngine, doc: Doc, id: string): { min: Vec3; max: Vec3 } | null {
  const s = engine.worldSolid(doc, id);
  if (!s) return null;
  try {
    if (s.isEmpty()) return null;
    const b = s.boundingBox();
    return { min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] };
  } finally {
    s.delete();
  }
}

/**
 * Moves `id` to touch the nearest of `others` when it is a hair away from
 * it along X, Y or Z. Returns a note on what moved, or null.
 */
function closeGap(doc: Doc, engine: GeometryEngine, id: string, others: string[]): string | null {
  if (others.some((o) => gapBetween(engine, doc, id, o, CLOSE_GAP) <= TOUCH)) return null;
  const mine = worldBounds(engine, doc, id);
  if (!mine) return null;
  let best: { other: string; axis: number; d: number } | null = null;
  for (const o of others) {
    const b = worldBounds(engine, doc, o);
    if (!b) continue;
    const sep = [0, 1, 2].map((k) => Math.max(mine.min[k] - b.max[k], b.min[k] - mine.max[k]));
    const apart = sep.flatMap((s, k) => (s > 0 ? [k] : []));
    if (apart.length !== 1) continue;
    const k = apart[0];
    if (sep[k] > CLOSE_GAP || (best && sep[k] >= Math.abs(best.d))) continue;
    best = { other: o, axis: k, d: mine.min[k] >= b.max[k] ? -sep[k] : sep[k] };
  }
  if (!best) return null;
  const node = getNode(doc, id);
  const before = { position: [...node.position] as Vec3, rotation: [...node.rotation] as Vec3 };
  const at = worldTransform(doc, id).position.slice() as Vec3;
  at[best.axis] += best.d;
  setWorldTransform(doc, id, at);
  if (gapBetween(engine, doc, id, best.other, CLOSE_GAP) > 1e-3) {
    // a tilted body: the boxes touch but the solids still do not
    node.position = before.position;
    node.rotation = before.rotation;
    return null;
  }
  return `${node.name} was ${mm(Math.abs(best.d))} mm from ${getNode(doc, best.other).name}, so it was moved to touch it.`;
}

/** How many separate solids a body is made of. */
export function pieceCount(engine: GeometryEngine, doc: Doc, id: string): number {
  const s = engine.localSolid(doc, id);
  if (!s || s.isEmpty()) return 0;
  const parts = s.decompose();
  const n = parts.length;
  for (const p of parts) p.delete();
  return n;
}

/**
 * Joins, cuts or intersects bodies, as Join, Cut and Intersect do. The first
 * body is the one cut from. Changes the document it is given.
 */
export function combineBodies(doc: Doc, engine: GeometryEngine, op: CombineOp, picked: string[], name?: string): CombineResult {
  const ids = combinable(doc, picked);
  if (ids.length < 2) {
    if (picked.length < 2) throw new Error(op === 'subtract' ? 'Pick the body to cut, then the bodies to cut away from it.' : 'Pick at least two bodies.');
    throw new Error(`${listNames(doc, [...new Set(picked)])} are already parts of one body, ${getNode(doc, ids[0]).name}. Pick another body.`);
  }
  const notes: string[] = [];
  if (ids.some((i) => !picked.includes(i))) notes.push(`They were at different levels, so the whole bodies were used: ${listNames(doc, ids)}.`);
  const [target, ...tools] = ids;
  let warning: string | undefined;
  if (op === 'union') {
    for (const t of ids.slice(1)) {
      const note = closeGap(doc, engine, t, ids.filter((o) => o !== t));
      if (note) notes.push(note);
    }
  } else if (op === 'subtract') {
    const misses = tools.filter((t) => gapBetween(engine, doc, target, t, 0.01) > TOUCH);
    if (misses.length) {
      warning = `${listNames(doc, misses)} ${misses.length === 1 ? 'does' : 'do'} not reach ${getNode(doc, target).name}, so ${misses.length === 1 ? 'it cuts' : 'they cut'} nothing away. Move ${misses.length === 1 ? 'it' : 'them'} so ${misses.length === 1 ? 'it overlaps' : 'they overlap'} the body, or undo with Ctrl+Z.`;
    }
  }
  const before = listNames(doc, ids);
  const targetName = getNode(doc, target).name;
  const toolNames = listNames(doc, tools);
  const id = combine(doc, op, target, tools, name);
  const pieces = pieceCount(engine, doc, id);
  if (op === 'union' && pieces > 1) {
    warning = `${before} do not touch, so ${getNode(doc, id).name} is ${pieces} separate pieces. Move them together (drag them, or use Align) so they touch or overlap, and they become one solid.`;
  } else if (op === 'intersect' && pieces === 0) {
    warning = `${before} do not overlap, so nothing is left. Undo with Ctrl+Z and move them so they overlap.`;
  }
  const what = op === 'union' ? `Joined ${before} into ${getNode(doc, id).name}.`
    : op === 'subtract' ? `Cut ${toolNames} from ${targetName}.`
    : `Kept where ${before} overlap.`;
  return { id, message: [what, ...notes].join(' '), warning };
}
