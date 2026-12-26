/** Circuits as bodies of a design: putting them in, keeping them up to date, and finding their parts and wires there. */
import { Matrix4, Vector3 } from 'three';
import { componentOf, placeComponent } from '../core/components';
import { addPart, deleteNodes, getNode, worldMatrix } from '../core/doc';
import type { GeometryEngine } from '../core/kernel';
import type { Doc, PartNode, Vec3 } from '../core/types';
import { elecKg } from './electronics';
import { bodyPlans, leadsOf, libraryPart, type BodyPlan, type Lead, type LeadEnd, type PlaceAs } from './placing';
import { optsOf, partDef, pinsOf } from './parts';
import type { Circuit, CircuitPart } from './types';

const rad = Math.PI / 180;
export const elecNode = (doc: Doc, id: string | undefined): PartNode | null => { const n = id ? doc.nodes[id] : undefined; return n?.kind === 'part' && n.shape === 'electronics' ? n : null; };
/** Which of a circuit's bodies one is. */
const keyOf = (n: PartNode) => (n.params.board ? 'board' : n.params.parts?.[0]?.ref ?? '');

/** The bodies of a design that are parts of a circuit and still there. */
export function bodiesOf(doc: Doc, c: Circuit): string[] {
  const own = Object.values(doc.nodes).filter((n) => elecNode(doc, n.id)?.params.circuit === c.id).map((n) => n.id);
  return [...new Set([...own, ...c.parts.flatMap((p) => (p.body && doc.nodes[p.body] ? [p.body] : []))])];
}
export const isPlaced = (doc: Doc, c: Circuit) => !!c.placed && bodiesOf(doc, c).length > 0;
/** The circuit a body of the design is part of. */
export function circuitOf(doc: Doc, id: string): Circuit | null {
  const own = elecNode(doc, id)?.params.circuit;
  return doc.circuits?.find((c) => c.id === own || c.parts.some((p) => p.body === id)) ?? null;
}

/** Bodies already in the design that could be one of a circuit's parts: the same component, not taken by another part. */
export function couldBe(doc: Doc, c: Circuit, p: CircuitPart): string[] {
  const want = partDef(p.type).component?.(optsOf(p)), taken = new Set((doc.circuits ?? []).flatMap((q) => q.parts.filter((x) => x !== p && !(q.id === c.id && x.ref === p.ref)).map((x) => x.body)));
  return want ? Object.values(doc.nodes).filter((n) => n.component?.id === want.id && Object.entries(want.options ?? {}).every(([k, v]) => String(n.component!.options?.[k]) === String(v)) && !taken.has(n.id)).map((n) => n.id) : [];
}

/** Lying on its side with its shaft level, as motors with a shaft up from their face do on a bench. */
const LIES = new Set(['n20-gear-motor', 'dc-motor-130', 'dc-motor-540', 'dc-motor-775', 'nema-17', 'nema-23']);
function addPlan(doc: Doc, plan: BodyPlan): string {
  if (plan.component) {
    const frame = new Matrix4().makeTranslation(plan.at[0], plan.at[1], 0).multiply(new Matrix4().makeRotationZ(plan.turn * rad));
    if (LIES.has(plan.component.id)) frame.multiply(new Matrix4().makeRotationY(Math.PI / 2));
    return placeComponent(doc, plan.component.id, plan.component.options ?? {}, frame, { name: plan.name })[0];
  }
  const id = addPart(doc, { shape: 'electronics', params: plan.params, name: plan.name, position: [plan.at[0], plan.at[1], 0], rotation: [0, 0, plan.turn], material: 'abs' }, true);
  getNode(doc, id).kg = elecKg(plan.params);
  return id;
}

/** The box round some bodies, or null when there are none. */
function boxOf(doc: Doc, engine: GeometryEngine, ids: string[]): { min: Vec3; max: Vec3 } | null {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const id of ids) {
    const s = engine.worldSolid(doc, id);
    if (!s) continue;
    if (!s.isEmpty()) { const b = s.boundingBox(); for (const k of [0, 1, 2]) { min[k] = Math.min(min[k], b.min[k]); max[k] = Math.max(max[k], b.max[k]); } }
    s.delete();
  }
  return min[0] <= max[0] ? { min, max } : null;
}

/**
 * Puts a circuit in the design beside what is there. `use`: parts that are bodies the design has already,
 * by designator. `skip`: parts with a body of their own to leave out. Bodies of it that are there stay; only
 * what is missing is added. Returns the new bodies.
 */
export function placeCircuit(doc: Doc, engine: GeometryEngine, circuitId: string, as: PlaceAs, use: Record<string, string> = {}, skip: readonly string[] = []): string[] {
  const c = doc.circuits?.find((q) => q.id === circuitId);
  if (!c) throw new Error('That circuit is not in this design.');
  if (!c.parts.length) throw new Error('This circuit has no parts yet.');
  // made the other way, its motors stay where they were put, on whatever they turn
  const motors = c.placed && c.placed.as !== as ? c.parts.flatMap((p) => (p.body && doc.nodes[p.body] && !elecNode(doc, p.body) ? [{ p, body: p.body, own: c.placed!.bodies.includes(p.body) }] : [])) : [];
  if (c.placed && c.placed.as !== as) { takeOut(doc, c, motors.map((m) => m.body)); for (const m of motors) m.p.body = m.body; }
  for (const [ref, id] of Object.entries(use)) { const p = c.parts.find((q) => q.ref === ref); if (p && doc.nodes[id]) p.body = id; }
  const all = bodyPlans(c, as), plans = all.filter((plan) => findBody(doc, c, plan) || !skip.includes(plan.key)), have = new Map<string, string>(), others = doc.order.filter((id) => doc.nodes[id].visible);
  for (const plan of plans) { const id = findBody(doc, c, plan); if (id) have.set(plan.key, id); }
  const was = boxOf(doc, engine, others), base = was ? Math.min(0, was.min[2]) : 0, added: string[] = [];
  for (const plan of plans) if (!have.has(plan.key)) { const id = addPlan(doc, plan); have.set(plan.key, id); added.push(id); }
  // each stands on the ground, and all of them beside the design
  const boxes = added.map((id) => boxOf(doc, engine, [id]));
  added.forEach((id, i) => { const n = getNode(doc, id), b = boxes[i]; if (b) n.position = [n.position[0], n.position[1], n.position[2] + base - b.min[2]]; });
  const mine = boxes.filter((b) => b !== null);
  if (mine.length) {
    const lo = Math.min(...mine.map((b) => b.min[0])), ys = [Math.min(...mine.map((b) => b.min[1])), Math.max(...mine.map((b) => b.max[1]))], hi = Math.max(...mine.map((b) => b.max[0]));
    const dx = was ? was.max[0] + 30 - lo : -(lo + hi) / 2, dy = was ? (was.min[1] + was.max[1] - ys[0] - ys[1]) / 2 : -(ys[0] + ys[1]) / 2;
    for (const id of added) { const n = getNode(doc, id); n.position = [Math.round((n.position[0] + dx) * 100) / 100, Math.round((n.position[1] + dy) * 100) / 100, Math.round(n.position[2] * 1000) / 1000]; }
  }
  for (const plan of plans) for (const ref of plan.refs) c.parts.find((p) => p.ref === ref)!.body = have.get(plan.key);
  c.placed = { as, body: have.get(plans[0].key)!, bodies: [...new Set([...(c.placed?.bodies ?? motors.filter((m) => m.own).map((m) => m.body)).filter((id) => doc.nodes[id]), ...added])] };
  return added;
}
function findBody(doc: Doc, c: Circuit, plan: BodyPlan): string | undefined {
  const own = Object.values(doc.nodes).find((n) => { const e = elecNode(doc, n.id); return e?.params.circuit === c.id && keyOf(e) === plan.key; });
  if (own) return own.id;
  // a part that is a body of its own: the motor it was linked to
  const p = plan.refs.length === 1 ? c.parts.find((q) => q.ref === plan.refs[0]) : undefined;
  return p?.body && doc.nodes[p.body] && elecNode(doc, p.body)?.params.circuit !== c.id ? p.body : undefined;
}

/** Takes a circuit's own bodies out of the design, except what has been joined into something and those to `keep`. */
export function takeOut(doc: Doc, c: Circuit, keep: readonly string[] = []) {
  const ids = [...new Set([...(c.placed?.bodies ?? []), ...bodiesOf(doc, c).filter((id) => elecNode(doc, id))])].filter((id) => doc.nodes[id] && !doc.nodes[id].parent && !keep.includes(id));
  if (ids.length) deleteNodes(doc, ids);
  delete c.placed;
  for (const p of c.parts) delete p.body;
}

/** Bodies the circuit should have in the design and does not. */
export function missing(doc: Doc, c: Circuit): string[] {
  if (!c.placed) return [];
  try { return bodyPlans(c, c.placed.as).filter((p) => !findBody(doc, c, p)).flatMap((p) => p.refs); } catch { return []; }
}

const otherMotor = (doc: Doc, p: CircuitPart) => { const is = doc.nodes[p.body!].component?.id, want = libraryPart(p)?.id; return !!is && !!want && is !== want; };

/** After an edit to a circuit that is in the design: its bodies become what the circuit is now. */
export function refreshPlaced(doc: Doc, c: Circuit) {
  if (!c.placed) return;
  // gone from the design, or another motor in the circuit now than the one there, which is then the design's own
  for (const p of c.parts) if (p.body && (!doc.nodes[p.body] || otherMotor(doc, p))) delete p.body;
  let plans: BodyPlan[];
  try { plans = bodyPlans(c, c.placed.as); } catch { return; }
  const gone: string[] = [];
  for (const n of Object.values(doc.nodes)) {
    const e = elecNode(doc, n.id);
    if (!e || e.params.circuit !== c.id) continue;
    const plan = plans.find((p) => p.key === keyOf(e));
    if (!plan) { if (!e.parent) gone.push(e.id); continue; }
    if (JSON.stringify(plan.params) !== JSON.stringify(e.params)) { e.params = plan.params; e.kg = elecKg(plan.params); }
    for (const ref of plan.refs) c.parts.find((p) => p.ref === ref)!.body = e.id;
  }
  // a motor whose part has gone from the circuit is the design's own now; bodies drawn for a part go with it
  if (gone.length) deleteNodes(doc, gone);
  for (const p of c.parts) if (p.body && !doc.nodes[p.body]) delete p.body;
}

/** Where a part of a circuit is in the design: the body it is in, and its own frame there (its middle, standing on z 0). */
export function partFrame(doc: Doc, c: Circuit, ref: string): { body: string; frame: Matrix4; component: boolean } | null {
  const p = c.parts.find((q) => q.ref === ref), id = p?.body;
  if (!p || !id || !doc.nodes[id]) return null;
  const e = elecNode(doc, id);
  if (e) {
    const q = e.params.parts?.find((x) => x.ref === ref);
    return q ? { body: id, component: false, frame: worldMatrix(doc, id).multiply(new Matrix4().makeTranslation(...q.at)).multiply(new Matrix4().makeRotationZ((q.turn ?? 0) * rad)) } : null;
  }
  return { body: id, component: true, frame: componentOf(doc, id)?.frame ?? worldMatrix(doc, id) };
}

/** A lead between two bodies of the design, its ends where they are drawn (world, mm). */
export interface DocLead { id: string; color: string; a: { body: string; at: Vector3 }; b: { body: string; at: Vector3 } }
/** Every wire of the circuits that are in the design. */
export function docLeads(doc: Doc): DocLead[] {
  return (doc.circuits ?? []).flatMap((c) => {
    if (!isPlaced(doc, c)) return [];
    let list: Lead[], plans: BodyPlan[];
    try { plans = bodyPlans(c, c.placed!.as); list = leadsOf(c, c.placed!.as, plans); } catch { return []; }
    const bodies = new Map(plans.map((p) => [p.key, findBody(doc, c, p)]));
    const end = (e: LeadEnd) => {
      const id = bodies.get(e.key);
      if (!id || !doc.nodes[id]?.visible) return null;
      if (elecNode(doc, id)) return { body: id, at: new Vector3(...e.at).applyMatrix4(worldMatrix(doc, id)) };
      return { body: id, at: terminal(doc, id, c.parts.find((p) => p.ref === e.ref), e.pin) };
    };
    return list.flatMap((l) => { const a = end(l.a), b = end(l.b); return a && b ? [{ id: `${c.id}/${l.id}`, color: l.color, a, b }] : []; });
  });
}
/** Where a wire to a library component's pin goes on. */
function terminal(doc: Doc, id: string, p: CircuitPart | undefined, pin: string): Vector3 {
  const k = componentOf(doc, id), t = k?.behaviour && 'terminals' in k.behaviour ? k.behaviour.terminals : null, pins = p ? pinsOf(p) : [], i = Math.max(0, pins.findIndex((q) => q.id === pin));
  if (!k || !t) return new Vector3().setFromMatrixPosition(k?.frame ?? worldMatrix(doc, id));
  return new Vector3(...t[0]).lerp(new Vector3(...t[1]), pins.length > 1 ? i / (pins.length - 1) : 0).applyMatrix4(k.frame);
}
