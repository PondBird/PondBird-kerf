/** Adding joints to parts already in a design, by the assistant or by hand. */
import type { Doc, Joint, JointSpec } from './types';
import { topLevelOf } from './doc';
import type { GeometryEngine } from './kernel';
import { makeJoints } from './joints';
import { turnsAlready } from './mechanism';
import { copiesOf, jointRef } from './program';

export interface AddedJoints { made: Joint[]; errors: string[]; notes: string[] }

/** What a joint asks for: a body id, a name, or the ref of a model's part (one list for each of its copies). */
export function findBodies(doc: Doc, what: string): string[][] {
  if (doc.nodes[what]) return [[topLevelOf(doc, what)]];
  for (const m of Object.values(doc.models ?? {})) {
    const own = copiesOf(m, what)?.map((g) => g.filter((id) => doc.nodes[id])).filter((g) => g.length);
    if (own?.length) return own;
  }
  const same = doc.order.filter((id) => doc.nodes[id].name.toLowerCase() === what.toLowerCase());
  if (same.length) return same.map((id) => [id]);
  throw new Error(`there is no part "${what}"`);
}

/**
 * Adds joints to a design. A part that had one gets the new one instead. With
 * `fixRest`, what no joint names is fixed to what carries the moving parts.
 */
export function addJointsTo(doc: Doc, engine: GeometryEngine, specs: JointSpec[], fixRest: boolean): AddedJoints {
  const find = (what: string) => findBodies(doc, what);
  const moved = new Set(specs.flatMap((s) => [s.part ?? s.parts].flat().flatMap((p) => { try { return find(String(p)).flat(); } catch { return []; } })));
  // a joint for a part that had one takes its place, and what was only fixed there is let go
  const was = doc.joints ?? [];
  const taken = was.flatMap((j) => (j.kind === 'fixed'
    ? [{ ...j, parts: j.parts.filter((p) => !moved.has(p)) }].filter((k) => k.parts.length)
    : moved.has(j.parts[0]) ? [] : [j]));
  const loose = (id: string) => {
    const n = doc.nodes[id];
    return !n.visible || doc.physics?.bodies?.[id]?.hold === 'loose' || (n.kind === 'part' && n.shape === 'belt');
  };
  // told as it was before: what a motor turns must not be fixed to its frame
  const turning = fixRest ? turnsAlready(doc, engine) : new Set<string>();
  const rest = fixRest ? doc.order.filter((id) => !loose(id) && !turning.has(id)) : [];
  const got = makeJoints(doc, engine, specs, find, { rest, taken });
  if (!got.joints.length && !got.loose.length && got.errors.length) throw new Error(got.errors.join('; '));
  // a model remembers its joints, so one replaced here must not come back when it is built again
  for (const j of was) if (j.kind !== 'fixed' && moved.has(j.parts[0])) forget(doc, j);
  const next = [...taken, ...got.joints];
  if (next.length) doc.joints = next; else delete doc.joints;
  if (got.loose.length) {
    doc.physics = { gravity: 9.81, floor: true, speed: 1, ...doc.physics, bodies: { ...(doc.physics?.bodies ?? {}) } };
    for (const id of got.loose) doc.physics.bodies[id] = { ...doc.physics.bodies[id], hold: 'loose' };
  }
  return { made: got.joints, errors: got.errors, notes: got.notes };
}

/** Takes joints away by id or name; "all" for every one. */
export function removeJoints(doc: Doc, which: string[]): number {
  const all = which.includes('all');
  for (const r of which) if (r !== 'all' && !doc.joints?.some((j) => j.id === r || j.name === r)) throw new Error(`There is no joint "${r}"${doc.joints?.length ? ` (there is ${doc.joints.map((j) => j.id).join(', ')})` : ''}.`);
  const gone = (doc.joints ?? []).filter((j) => all || which.includes(j.id) || which.includes(j.name));
  for (const j of gone) forget(doc, j);
  doc.joints = (doc.joints ?? []).filter((j) => !gone.includes(j));
  if (!doc.joints.length) delete doc.joints;
  return gone.length;
}

function forget(doc: Doc, j: Joint) {
  const m = j.from ? doc.models?.[j.from.model] : undefined;
  if (!m?.joints) return;
  m.joints = m.joints.filter((x) => jointRef(x) !== j.from!.ref);
  if (!m.joints.length) delete m.joints;
}
