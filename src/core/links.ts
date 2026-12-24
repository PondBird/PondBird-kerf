/**
 * Links: how turning parts drive each other. Gears in mesh, a chain or belt
 * round two wheels, a differential that shares one shaft between two wheels, a
 * pinion that pushes a rack, a screw that moves a nut. How fast each turns
 * comes from the teeth or sizes of the parts themselves, and which way from
 * where they sit.
 */
import { Vector3 } from 'three';
import type { Doc, Joint, JointLink, JointSpec } from './types';
import { CHAINS } from './chain';
import { sprocketOf } from './components';
import { topLevelOf } from './doc';
import type { GeometryEngine } from './kernel';
import { liveJoints, rigidSets, type FindBodies } from './joints';
import { analyzeMechanism } from './mechanism';

export const LINK_KINDS = ['gears', 'chain', 'belt', 'differential', 'rack', 'screw'] as const;
/** Whether an entry of a model's joints is a link between shafts instead. */
export const isLink = (s: JointSpec) => LINK_KINDS.some((k) => s[k] !== undefined);
const kindOf = (s: JointSpec) => LINK_KINDS.find((k) => s[k] !== undefined)!;

/** The parts a link names. */
export const linkWords = (s: JointSpec): string[] => [s[kindOf(s)], s.to].flat().filter((x): x is string => typeof x === 'string');

const KNOWN = new Set(['ref', 'name', ...LINK_KINDS, 'to', 'teeth', 'ratio', 'lead', 'copy']);

/** Where something turns or slides, world. */
interface Shaft { at: Vector3; axis: Vector3; slides: boolean; joint: Joint | null; set: string }

/** What each body turns or slides on: the joint its rigid piece moves by, or the motor of the library whose shaft it is on. */
function shaftFinder(doc: Doc, engine: GeometryEngine) {
  const live = liveJoints(doc), sets = rigidSets(doc, live);
  let mech: ReturnType<typeof analyzeMechanism> | null = null;
  return (id: string): Shaft | null => {
    const top = topLevelOf(doc, id), s = sets.of.get(top);
    if (s !== undefined) {
      const j = sets.free.find((x) => sets.of.get(x.parts[0]) === s);
      if (j) return { at: j.at, axis: j.axis, slides: j.joint.kind === 'slide', joint: j.joint, set: `s${s}` };
    }
    mech ??= analyzeMechanism(doc, engine);
    const g = mech.groups.find((x) => x.bodies.includes(top));
    return g ? { at: g.axis.origin.clone(), axis: g.axis.dir.clone(), slides: false, joint: null, set: `g${g.index}` } : null;
  };
}

/** The gear a body is, or holds: its teeth and pitch radius. */
function gearOf(doc: Doc, id: string): { teeth: number; r: number } | null {
  const n = doc.nodes[id];
  if (!n) return null;
  const s = sprocketOf(doc, id);
  if (s) return s;
  if (n.kind === 'part') return n.shape === 'gear' && n.params.teeth ? { teeth: n.params.teeth, r: (n.params.module ?? 1) * n.params.teeth / 2 } : null;
  let best: { teeth: number; r: number } | null = null;
  for (const c of Object.values(doc.nodes)) if (c.parent === id) { const g = gearOf(doc, c.id); if (g && (!best || g.r > best.r)) best = g; }
  return best;
}

/** A wheel on its shaft: the middle of it on the axis, its radius and how thick it is. */
function wheelOf(doc: Doc, engine: GeometryEngine, id: string, s: Shaft): { at: Vector3; r: number; half: number; teeth: number | null; chain?: string } {
  // a sprocket's teeth are to one side of its hub
  const sp = sprocketOf(doc, id);
  if (sp) return { at: s.at.clone().addScaledVector(s.axis, new Vector3().setFromMatrixPosition(sp.frame).sub(s.at).dot(s.axis)), r: sp.r, half: CHAINS[sp.chain].tooth / 2, teeth: sp.teeth, chain: sp.chain };
  return measured(doc, engine, id, s);
}

function measured(doc: Doc, engine: GeometryEngine, id: string, s: Shaft): { at: Vector3; r: number; half: number; teeth: number | null } {
  const solid = engine.worldSolid(doc, id);
  if (!solid) throw new Error(`${doc.nodes[id]?.name ?? id} has no solid shape`);
  try {
    const m = solid.getMesh(), n = m.numProp, P = m.vertProperties, p = new Vector3();
    let lo = Infinity, hi = -Infinity, r = 0;
    for (let i = 0; i < P.length; i += n) {
      p.set(P[i], P[i + 1], P[i + 2]).sub(s.at);
      const t = p.dot(s.axis);
      lo = Math.min(lo, t); hi = Math.max(hi, t);
      r = Math.max(r, Math.sqrt(Math.max(0, p.lengthSq() - t * t)));
    }
    const g = gearOf(doc, id);
    return { at: s.at.clone().addScaledVector(s.axis, (lo + hi) / 2), r: g?.r ?? r, half: (hi - lo) / 2, teeth: g?.teeth ?? null };
  } finally { solid.delete(); }
}

/** Whether two gears in mesh turn the same way about their own axes (1) or not (-1). */
function meshSign(A: { at: Vector3; r: number }, a: Vector3, B: { at: Vector3; r: number }, b: Vector3): number {
  const d = B.at.clone().sub(A.at), dot = a.dot(b);
  if (Math.abs(dot) > 0.98) {
    const apart = d.clone().addScaledVector(a, -d.dot(a)).length();
    // one inside the other (a ring gear) turns the same way
    return (apart < Math.max(A.r, B.r) ? 1 : -1) * Math.sign(dot);
  }
  // where their rims meet, both teeth go the same way
  const rim = (at: Vector3, axis: Vector3, r: number, to: Vector3) => {
    const out = to.clone().addScaledVector(axis, -to.dot(axis));
    return at.clone().addScaledVector(out.lengthSq() > 1e-9 ? out.normalize() : out, r);
  };
  const p = rim(A.at, a, A.r, d).add(rim(B.at, b, B.r, d.clone().negate())).multiplyScalar(0.5);
  const va = a.clone().cross(p.clone().sub(A.at)), vb = b.clone().cross(p.sub(B.at));
  return va.dot(vb) >= 0 ? 1 : -1;
}

export interface MadeLinks { links: JointLink[]; notes: string[]; errors: string[]; specOf: number[] }

/**
 * Links from the short form, once the joints they work on are in the design:
 * {"gears": ["pinion", "wheel_gear"]}, {"chain": [...]}, {"belt": [...]},
 * {"differential": "ring_gear", "to": [left, right]}, {"rack": ["pinion", "rack"]},
 * {"screw": ["leadscrew", "nut"], "lead": 5}.
 */
export function makeLinks(doc: Doc, engine: GeometryEngine, specs: JointSpec[], find: FindBodies, o: { model?: string; taken?: JointLink[] } = {}): MadeLinks {
  const links: JointLink[] = [], notes: string[] = [], errors: string[] = [], specOf: number[] = [];
  if (!specs.length) return { links, notes, errors, specOf };
  const shaftOf = shaftFinder(doc, engine);
  const ids = new Set((o.taken ?? []).map((l) => l.id));
  const newId = (base: string) => { let id = base; for (let n = 2; ids.has(id); n++) id = `${base}_${n}`; ids.add(id); return id; };
  const named = (id: string) => doc.nodes[id]?.name ?? id;
  const n1 = (v: number) => String(Number(v.toFixed(1)));
  specs.forEach((s, at) => {
    const kind = kindOf(s);
    const label = String(s.ref ?? s.name ?? `${kind} ${linkWords(s).join(' and ')}`);
    try {
      const odd = Object.keys(s).find((k) => !KNOWN.has(k));
      if (odd) throw new Error(`unknown setting "${odd}" (a link takes ref, name, teeth, ratio, lead, and "to" for a differential)`);
      const names = (Array.isArray(s[kind]) ? s[kind] : [s[kind]]) as unknown[];
      if (names.some((x) => typeof x !== 'string')) throw new Error(`"${kind}" lists refs of parts`);
      const groups = (names as string[]).map((x) => find(x).map((g) => g[0]));
      const teeth = s.teeth === undefined ? [] : [s.teeth].flat() as number[];
      if (teeth.some((t) => typeof t !== 'number' || !(t > 0))) throw new Error('teeth is a list of numbers, one for each part');
      const number = (k: 'ratio' | 'lead') => { const v = s[k]; if (v === undefined) return undefined; if (typeof v !== 'number' || !v || !Number.isFinite(v)) throw new Error(`${k} must be a number other than 0`); return v; };
      const ratio = number('ratio'), lead = number('lead');
      const shaft = (id: string, slides = false): Shaft => {
        const x = shaftOf(id);
        if (!x) throw new Error(`${named(id)} does not turn on anything: give it a joint with turns_on, or fix it to the shaft it sits on with fixed_to`);
        if (x.slides !== slides) throw new Error(slides ? `${named(id)} has to slide: give it a joint with slides_on` : `${named(id)} slides, so it cannot be one of the ${kind}`);
        return x;
      };
      const put = (parts: string[], turns: number, t: (number | null)[]) => {
        const many = specOf.includes(at);
        links.push({ id: newId([o.model, s.ref ?? `${kind}_${names.join('_')}`].filter(Boolean).join(':')), name: String(s.name ?? `${named(parts[0])} to ${parts.slice(1).map(named).join(' and ')}`) + (s.name && many ? ` ${links.length}` : ''), kind, parts, ratio: turns, ...(t.some((x) => x) ? { teeth: t } : {}) });
        specOf.push(at);
      };
      if (kind === 'differential') {
        const outs = [s.to].flat().filter((x): x is string => typeof x === 'string').flatMap((x) => find(x).map((g) => g[0]));
        if (names.length !== 1 || outs.length !== 2) throw new Error('is written {"differential": "what drives it", "to": ["left_wheel", "right_wheel"]}: one input and two outputs');
        const a = shaft(groups[0][0]), l = shaft(outs[0]), r = shaft(outs[1]);
        if (a.set === l.set || a.set === r.set || l.set === r.set) throw new Error('its input and its two outputs must each turn by themselves: three joints');
        if (l.axis.dot(r.axis) < 0.98) throw new Error('its two outputs turn about the same line');
        put([groups[0][0], ...outs], (1 / Math.abs(ratio ?? 1)) * (Math.abs(a.axis.dot(l.axis)) > 0.5 ? Math.sign(a.axis.dot(l.axis)) : 1), []);
        return;
      }
      if (names.length < 2) throw new Error(`"${kind}" needs two parts: what drives and what is driven`);
      if (kind === 'rack' || kind === 'screw') {
        const [p, q] = [groups[0][0], groups[1][0]], a = shaft(p), b = shaft(q, true);
        if (kind === 'screw') {
          if (Math.abs(a.axis.dot(b.axis)) < 0.98) throw new Error('a nut slides along its screw: their axes must be parallel');
          put([p, q], (lead ?? 5) * Math.sign(a.axis.dot(b.axis)), []);
          if (lead === undefined) notes.push(`${label}: no "lead" given, so it moves 5 mm for each turn.`);
          return;
        }
        const w = wheelOf(doc, engine, p, a), box = engine.worldSolid(doc, q);
        if (!box) throw new Error(`${named(q)} has no solid shape`);
        const c = box.boundingBox(); box.delete();
        const mid = new Vector3((c.min[0] + c.max[0]) / 2, (c.min[1] + c.max[1]) / 2, (c.min[2] + c.max[2]) / 2);
        // toward the rack, square to the pinion's axis and the way the rack goes
        const out = a.axis.clone().cross(b.axis);
        if (out.length() < 0.7) throw new Error('a rack goes past its pinion, square to the axis it turns on');
        out.normalize();
        if (out.dot(mid.sub(w.at)) < 0) out.negate();
        const along = a.axis.clone().cross(out).dot(b.axis);
        put([p, q], (lead !== undefined ? Math.abs(lead) : 2 * Math.PI * w.r) * Math.sign(along), [w.teeth]);
        return;
      }
      // gears along a train, or everything one chain or belt goes round, driven from the first
      for (let k = 1; k < groups.length; k++) {
        const from = kind === 'gears' ? k - 1 : 0;
        const G = groups[from], H = groups[k], most = Math.max(G.length, H.length);
        for (let i = 0; i < most; i++) {
          const p = G[Math.min(i, G.length - 1)], q = H[Math.min(i, H.length - 1)];
          if (s.copy !== undefined && i !== s.copy && most > 1) continue;
          const a = shaft(p), b = shaft(q);
          if (a.set === b.set) throw new Error(`${named(p)} and ${named(q)} turn as one already: each has to turn by itself`);
          const A = wheelOf(doc, engine, p, a), B = wheelOf(doc, engine, q, b);
          const ta = teeth[from] ?? A.teeth, tb = teeth[k] ?? B.teeth;
          const size = ratio !== undefined && groups.length === 2 ? 1 / Math.abs(ratio) : ta && tb ? ta / tb : A.r / B.r;
          const line = Math.abs(a.axis.dot(b.axis)) > 0.98;
          if (kind !== 'gears' && !line) throw new Error(`${named(p)} and ${named(q)} turn about different directions, so one ${kind} cannot go round both`);
          const sign = kind === 'gears' ? meshSign(A, a.axis, B, b.axis) : Math.sign(a.axis.dot(b.axis));
          put([p, q], size * sign, [ta ?? null, tb ?? null]);
          if (!line) continue;
          if (kind === 'chain' && !(A.chain && B.chain)) notes.push(`${[!A.chain && named(p), !B.chain && named(q)].filter(Boolean).join(' and ')} cannot carry a chain you could buy: use the component "sprocket" (or "centrifugal-clutch" on a petrol engine) with the same chain size at both ends.`);
          if (kind === 'chain' && A.chain && B.chain && A.chain !== B.chain) throw new Error(`${named(p)} is for ${A.chain} chain and ${named(q)} for ${B.chain}: give them the same chain`);
          if (kind === 'gears' && (A.chain || B.chain)) throw new Error(`${named(A.chain ? p : q)} is a sprocket: its teeth fit a chain, not another gear`);
          // drawn where they can work?
          const d = B.at.clone().sub(A.at), off = Math.abs(d.dot(a.axis)), dist = d.addScaledVector(a.axis, -d.dot(a.axis)).length();
          if (kind === 'gears') {
            const inner = dist < Math.max(A.r, B.r), want = inner ? Math.abs(A.r - B.r) : A.r + B.r;
            if (Math.abs(dist - want) > Math.max(0.3, 0.05 * want)) notes.push(`${named(p)} and ${named(q)} are drawn ${n1(dist)} mm apart, but their teeth meet at ${n1(want)} mm: move one so it looks right.`);
          }
          if (off > (A.chain && B.chain ? 1.5 : A.half + B.half)) notes.push(`${named(p)} and ${named(q)} are ${n1(off)} mm out of line along their shafts, so the ${kind === 'gears' ? 'teeth do' : `${kind} does`} not meet: line them up.`);
        }
      }
    } catch (e) {
      errors.push(`link ${label}: ${(e as Error).message}`);
    }
  });
  return { links, notes, errors, specOf };
}

/**
 * Wheels told only which way to roll are turned by what they are linked to, or
 * by the motor on their shaft, not by a drive of their own.
 */
export function letLinksDrive(doc: Doc, engine: GeometryEngine, guessed: Set<string>, turning: Set<string>): void {
  if (!guessed.size) return;
  const shaftOf = shaftFinder(doc, engine);
  const linked = new Set((doc.links ?? []).flatMap((l) => l.parts.map((p) => shaftOf(p)?.joint?.id)));
  // on a motor's shaft, or geared to one: seen without the drives they were only given in case
  let driven = new Set<string>();
  if (Object.values(doc.nodes).some((n) => n.component)) {
    const mech = analyzeMechanism({ ...doc, joints: (doc.joints ?? []).map((j) => (guessed.has(j.id) ? { ...j, drive: undefined } : j)) }, engine);
    driven = new Set(mech.groups.filter((g) => mech.trains[g.train]?.drivers.length).flatMap((g) => g.bodies));
  }
  for (const j of doc.joints ?? []) if (guessed.has(j.id) && (linked.has(j.id) || j.parts.some((p) => turning.has(p) || driven.has(p)))) delete j.drive;
}

const WORDS: Record<JointLink['kind'], string> = { gears: 'meshes with', chain: 'drives', belt: 'drives', differential: 'shares its turning between', rack: 'pushes', screw: 'moves' };

/** A link in a few words: "Pinion (12 teeth) meshes with Axle gear (48 teeth), 4 turns to 1". */
export function sayLink(doc: Doc, l: JointLink): string {
  const name = (id: string, i: number) => `${doc.nodes[id]?.name ?? 'a part that is gone'}${l.teeth?.[i] ? ` (${l.teeth[i]} teeth)` : ''}`;
  const r = Math.abs(l.ratio), n = (x: number) => String(Number(x.toFixed(2)));
  const rate = l.kind === 'rack' || l.kind === 'screw' ? `${n(r)} mm a turn` : Math.abs(r - 1) < 0.005 ? 'turn for turn' : r < 1 ? `${n(1 / r)} turns to 1` : `1 turn to ${n(r)}`;
  return `${name(l.parts[0], 0)} ${WORDS[l.kind]} ${l.parts.slice(1).map((p, i) => name(p, i + 1)).join(' and ')}${l.kind === 'chain' || l.kind === 'belt' ? ` by ${l.kind}` : ''}, ${rate}`;
}
