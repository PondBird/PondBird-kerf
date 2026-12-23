/** Adding joints to parts already in a design, by the assistant or by hand. */
import type { Doc, Joint, JointLink, JointSpec } from './types';
import { topLevelOf } from './doc';
import type { GeometryEngine } from './kernel';
import { makeJoints } from './joints';
import { isLink, letLinksDrive, makeLinks } from './links';
import { turnsAlready } from './mechanism';
import { copiesOf, jointRef } from './program';

export interface AddedJoints { made: Joint[]; links: JointLink[]; errors: string[]; notes: string[] }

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
export function addJointsTo(doc: Doc, engine: GeometryEngine, all: JointSpec[], fixRest: boolean): AddedJoints {
  const specs = all.filter((s) => !isLink(s)), linking = all.filter(isLink);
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
  const turning = fixRest ? turnsAlready(doc, engine, new Set(specs.flatMap((s) => (s.turns_on === undefined ? [] : [s.part ?? s.parts].flat().flatMap((p) => { try { return find(String(p)).flat(); } catch { return []; } }))))) : new Set<string>();
  const rest = fixRest ? doc.order.filter((id) => !loose(id) && !turning.has(id)) : [];
  const got = makeJoints(doc, engine, specs, find, { rest, taken });
  if (!got.joints.length && !got.loose.length && !linking.length && got.errors.length) throw new Error(got.errors.join('; '));
  // a model remembers its joints, so one replaced here must not come back when it is built again
  for (const j of was) if (j.kind !== 'fixed' && moved.has(j.parts[0])) forget(doc, j);
  const next = [...taken, ...got.joints];
  if (next.length) doc.joints = next; else delete doc.joints;
  const l = makeLinks(doc, engine, linking, find, { taken: doc.links });
  if (l.links.length) {
    // a link between the same parts takes the old one's place
    const same = (a: JointLink, b: JointLink) => a.parts.join() === b.parts.join();
    doc.links = [...(doc.links ?? []).filter((o) => !l.links.some((n) => same(o, n))), ...l.links];
  }
  letLinksDrive(doc, engine, got.guessed, turning);
  if (!got.joints.length && !got.loose.length && !l.links.length && l.errors.length) throw new Error([...got.errors, ...l.errors].join('; '));
  if (got.loose.length) {
    doc.physics = { gravity: 9.81, floor: true, speed: 1, ...doc.physics, bodies: { ...(doc.physics?.bodies ?? {}) } };
    for (const id of got.loose) doc.physics.bodies[id] = { ...doc.physics.bodies[id], hold: 'loose' };
  }
  return { made: got.joints, links: l.links, errors: [...got.errors, ...l.errors], notes: [...got.notes, ...l.notes] };
}

/** Takes joints away by id or name; "all" for every one. */
export function removeJoints(doc: Doc, which: string[]): number {
  const all = which.includes('all'), every = [...(doc.joints ?? []), ...(doc.links ?? [])];
  for (const r of which) if (r !== 'all' && !every.some((j) => j.id === r || j.name === r)) throw new Error(`There is no joint "${r}"${every.length ? ` (there is ${every.map((j) => j.id).join(', ')})` : ''}.`);
  const gone = (doc.joints ?? []).filter((j) => all || which.includes(j.id) || which.includes(j.name));
  for (const j of gone) forget(doc, j);
  doc.joints = (doc.joints ?? []).filter((j) => !gone.includes(j));
  if (!doc.joints.length) delete doc.joints;
  // a link goes with the joints its parts turned on
  const parts = new Set(gone.filter((j) => j.kind !== 'fixed').flatMap((j) => j.parts));
  const cut = (doc.links ?? []).filter((l) => all || which.includes(l.id) || which.includes(l.name) || l.parts.some((p) => parts.has(p)));
  for (const l of cut) forget(doc, l);
  doc.links = (doc.links ?? []).filter((l) => !cut.includes(l));
  if (!doc.links.length) delete doc.links;
  return gone.length + cut.length;
}

function forget(doc: Doc, j: Joint | JointLink) {
  const m = j.from ? doc.models?.[j.from.model] : undefined;
  if (!m?.joints) return;
  m.joints = m.joints.filter((x) => jointRef(x) !== j.from!.ref);
  if (!m.joints.length) delete m.joints;
}
