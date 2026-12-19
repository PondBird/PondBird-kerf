/**
 * Pins in holes, and the links they move.
 *
 * `pinPairs` finds every pin (a cylinder, a shaft) that sits in a hole, a slot
 * or through the end of a bar on another body, and says how it fits: gripped
 * (they move as one), free to turn, or free to slide along a slot.
 *
 * A body held by a free pin in a hole that a gear or a motor turns, away from
 * its axis, is carried round by it: a crank pin drives a link. `findLinkages`
 * collects those links, and the pins between them and to parts that stay put,
 * into planar linkages, and `solveLinkage` finds where every link is for the
 * angles of the gears that drive it. A link held by one pin only keeps its
 * direction and is carried round; a link pinned to a fixed pivot as well swings
 * about it, as in a four-bar linkage; a pin in a slot slides along it.
 */
import { Box3, Matrix4, Vector3 } from 'three';
import type { Doc } from './types';
import { radialDistance, roundFeatures, type RoundFeature } from './features';

/** gripped: they move as one. free: it turns in the hole. slide: it turns and slides along a slot. */
export type PinFit = 'grip' | 'free' | 'slide';

/** More clearance than this between a pin and its hole lets it turn freely (mm, on the diameter). */
export const FREE_CLEARANCE = 0.1;

export interface PinPair {
  pinBody: string;
  holeBody: string;
  pin: RoundFeature;
  hole: RoundFeature;
  fit: PinFit;
  /** The hole's diameter (a slot's width) less the pin's, mm. Negative: the pin is too big for it. */
  clearance: number;
  /** On the hole's axis (or a slot's middle line), level with the middle of where the pin is in it. World. */
  at: Vector3;
  /** The pin's axis. */
  dir: Vector3;
}

/** A pin that is partly in a hole but off its axis, so it is not really in it. */
export interface NearPin {
  pin: RoundFeature;
  hole: RoundFeature;
  /** How far its axis is from the hole's, mm. */
  off: number;
}

const V = (v: readonly number[]) => new Vector3(v[0], v[1], v[2]);

/** Every pin in a hole, slot or bar end of another body, and the pins that nearly are. */
export function pinPairs(doc: Doc, features: RoundFeature[] = roundFeatures(doc)): { pairs: PinPair[]; near: NearPin[] } {
  const pairs: PinPair[] = [];
  const near: NearPin[] = [];
  const shown = (id: string) => doc.nodes[id]?.visible !== false;
  const pins = features.filter((f) => f.kind === 'shaft' && shown(f.body));
  const holes = features.filter((f) => (f.kind === 'bore' || f.kind === 'slot' || f.kind === 'end') && shown(f.body));
  for (const pin of pins) {
    const dp = V(pin.dir).normalize();
    const po = V(pin.origin);
    for (const hole of holes) {
      if (hole.body === pin.body) continue;
      const dh = V(hole.dir).normalize();
      if (Math.abs(dp.dot(dh)) < 0.9995) continue;
      // how much of the pin is in the hole, along it
      const ho = V(hole.origin);
      const ends = [pin.t0, pin.t1].map((t) => po.clone().addScaledVector(dp, t).sub(ho).dot(dh));
      const lo = Math.max(Math.min(...ends), Math.min(hole.t0, hole.t1));
      const hi = Math.min(Math.max(...ends), Math.max(hole.t0, hole.t1));
      if (hi - lo < Math.min(0.3, 0.25 * Math.abs(hole.t1 - hole.t0))) continue;
      const level = ho.clone().addScaledVector(dh, (lo + hi) / 2);
      const onPin = po.clone().addScaledVector(dp, level.clone().sub(po).dot(dp));
      const off = radialDistance(hole, onPin);
      const clearance = 2 * hole.radius - 2 * pin.radius;
      if (hole.kind === 'end') {
        // a pin through the end of a solid bar is held in it
        if (off <= hole.radius) pairs.push({ pinBody: pin.body, holeBody: hole.body, pin, hole, fit: 'grip', clearance: -2 * pin.radius, at: onPin, dir: dp });
        continue;
      }
      const tol = Math.max(0.05, clearance / 2 + 0.02);
      if (off > tol) {
        if (off < hole.radius + pin.radius) near.push({ pin, hole, off });
        continue;
      }
      // on the hole's axis, or on the slot's middle line
      const at = onPin.clone();
      const toAxis = (o: Vector3) => {
        const rel = at.clone().sub(o);
        at.copy(o).addScaledVector(dh, rel.dot(dh));
      };
      if (hole.slide) {
        const s = V(hole.slide.dir).normalize();
        const along = Math.max(-hole.slide.half, Math.min(hole.slide.half, at.clone().sub(ho).dot(s)));
        toAxis(ho.clone().addScaledVector(s, along));
      } else {
        toAxis(ho);
      }
      const fit: PinFit = hole.kind === 'slot' ? 'slide' : clearance > FREE_CLEARANCE ? 'free' : 'grip';
      pairs.push({ pinBody: pin.body, holeBody: hole.body, pin, hole, fit, clearance, at, dir: dp });
    }
  }
  // a bar's end with a hole in it: the pin is in the hole, not set into the bar
  const inHole = new Set(pairs.filter((p) => p.hole.kind !== 'end').map((p) => `${p.pin.node}|${p.holeBody}`));
  return { pairs: pairs.filter((p) => p.hole.kind !== 'end' || !inHole.has(`${p.pin.node}|${p.holeBody}`)), near };
}

// ---------------------------------------------------------------------------
// Linkages
// ---------------------------------------------------------------------------

type P2 = [number, number];

/** One rigid link: bodies that move together in the linkage's plane. */
export interface LinkBody {
  bodies: string[];
  name: string;
  /** Where it turns about, in the plane, as the design draws it. */
  centre: P2;
  /** About how far it reaches from its centre, mm: what a turn of it is worth against a slide. */
  size: number;
}

/** One side of a joint: a point on a link, on a turning gear group, or on a part that stays put. Plane coordinates, as drawn. */
export type LinkEnd =
  | { kind: 'link'; link: number; at: P2 }
  | { kind: 'group'; group: number; at: P2 }
  | { kind: 'fixed'; at: P2 };

export type LinkJoint =
  /** A pin in a hole: the two points stay together. */
  | { kind: 'pin'; a: LinkEnd; b: LinkEnd; label: string }
  /** A pin in a slot: the pin's point stays on the slot's middle line, within `half` of its middle. */
  | { kind: 'slot'; slot: LinkEnd; dir: P2; half: number; pin: LinkEnd; label: string };

export interface Linkage {
  index: number;
  /** The plane the links move in: a point on it, its normal (the turning axes) and two directions in it. */
  origin: Vector3;
  normal: Vector3;
  u: Vector3;
  v: Vector3;
  links: LinkBody[];
  joints: LinkJoint[];
  /** The turning groups that drive it, and the trains they are in. */
  groups: number[];
  /** Each driving group's axis in the plane, and +1 or -1 as it points along the plane's normal or against it. */
  axes: Map<number, { c: P2; sign: number }>;
  trains: number[];
  /** Why it cannot go all the way round, when it locks up. */
  jammed?: string;
}

/** What `findLinkages` needs to know about the turning groups (a subset of the mechanism's). */
export interface GroupInfo {
  index: number;
  axis: { origin: Vector3; dir: Vector3 };
  bodies: string[];
  train: number;
  ratio: number;
}

export interface LinkageInput {
  pairs: PinPair[];
  groups: GroupInfo[];
  /** The group each turning body is in. */
  owner: Map<string, number>;
  /** Bodies that could move as links (not components, not in a turning group). */
  loose: Set<string>;
  /** Bounding boxes of the loose bodies. */
  boxes: Map<string, Box3>;
  /** Trains that a servo drives: they swing through 180°, not round and round. */
  servoTrains: Set<number>;
  names: (id: string) => string;
  /** Bodies that never move: components (a motor's housing, a battery) and parts nothing drives. */
  still: Set<string>;
  /** Whether two bodies touch. */
  touching: (a: string, b: string) => boolean;
}

type Side = { kind: 'cluster'; id: string } | { kind: 'group'; group: number } | { kind: 'fixed' };
interface RawJoint { pair: PinPair; pin: Side; hole: Side }

/** Finds the linkages that turning gears drive through free pins, and checks each can follow its gears all the way. */
export function findLinkages(input: LinkageInput): { linkages: Linkage[]; notes: string[] } {
  const { pairs, groups, owner, loose, names } = input;
  const notes: string[] = [];

  // loose bodies held together by gripped pins (a pin pressed into a bar) are one link
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  for (const id of loose) parent.set(id, id);
  for (const p of pairs) {
    if (p.fit === 'grip' && loose.has(p.pinBody) && loose.has(p.holeBody)) parent.set(find(p.pinBody), find(p.holeBody));
  }

  // the free pins and slots, as joints between clusters, groups and fixed parts
  const sideOf = (body: string): Side => {
    if (owner.has(body)) return { kind: 'group', group: owner.get(body)! };
    if (loose.has(body)) return { kind: 'cluster', id: find(body) };
    return { kind: 'fixed' };
  };
  const raw: RawJoint[] = [];
  for (const p of pairs) {
    if (p.fit === 'grip') continue;
    const pin = sideOf(p.pinBody), hole = sideOf(p.holeBody);
    if (pin.kind !== 'cluster' && hole.kind !== 'cluster') continue;
    if (pin.kind === 'cluster' && hole.kind === 'cluster' && pin.id === hole.id) continue;
    raw.push({ pair: p, pin, hole });
  }
  const driven = (j: RawJoint) => {
    for (const s of [j.pin, j.hole]) if (s.kind === 'group' && isDrivenPoint(groups[s.group], j.pair.at)) return s.group;
    return null;
  };

  // systems: clusters linked by joints, with at least one driven joint
  const adj = new Map<string, RawJoint[]>();
  for (const j of raw) {
    for (const s of [j.pin, j.hole]) {
      if (s.kind !== 'cluster') continue;
      if (!adj.has(s.id)) adj.set(s.id, []);
      adj.get(s.id)!.push(j);
    }
  }
  const seen = new Set<string>();
  const linkages: Linkage[] = [];
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    const members: string[] = [];
    const joints = new Set<RawJoint>();
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const c = stack.pop()!;
      members.push(c);
      for (const j of adj.get(c) ?? []) {
        joints.add(j);
        for (const s of [j.pin, j.hole]) if (s.kind === 'cluster' && !seen.has(s.id)) { seen.add(s.id); stack.push(s.id); }
      }
    }
    const js = [...joints];
    const drive = js.map(driven).find((g) => g !== null);
    if (drive === undefined || drive === null) continue;
    const n = groups[drive].axis.dir.clone().normalize();
    const usable = js.filter((j) => {
      const square = Math.abs(j.pair.dir.dot(n)) > 0.999
        && [j.pin, j.hole].every((s) => s.kind !== 'group' || Math.abs(groups[s.group].axis.dir.dot(n)) > 0.999);
      if (square) return true;
      notes.push(`${names(j.pair.pinBody)} in ${names(j.pair.holeBody)} is not square to the gear that drives them, so it is left out of the motion.`);
      return false;
    });
    const linkage = buildLinkage(linkages.length, members, usable, drive, input, find);
    if (!linkage) continue;
    linkages.push(linkage);
  }
  return { linkages, notes: [...new Set(notes)] };
}

function buildLinkage(index: number, members: string[], joints: RawJoint[], drive: number, input: LinkageInput, find: (x: string) => string): Linkage | null {
  const { groups, loose, boxes, names } = input;
  const normal = groups[drive].axis.dir.clone().normalize();
  const origin = groups[drive].axis.origin.clone();
  const ref = Math.abs(normal.x) > 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const u = ref.addScaledVector(normal, -ref.dot(normal)).normalize();
  const v = new Vector3().crossVectors(normal, u);
  const to2 = (p: Vector3): P2 => {
    const r = p.clone().sub(origin);
    return [r.dot(u), r.dot(v)];
  };
  const bodiesOf = (c: string) => [...loose].filter((b) => find(b) === c);
  const boxOf = (c: string) => {
    const b = new Box3();
    for (const id of bodiesOf(c)) { const x = boxes.get(id); if (x) b.union(x); }
    return b;
  };
  const volume = (b: Box3) => {
    if (b.isEmpty()) return 0;
    const s = b.getSize(new Vector3());
    return Math.max(s.x, 0.1) * Math.max(s.y, 0.1) * Math.max(s.z, 0.1);
  };
  const mine = (j: RawJoint, c: string) => (j.pin.kind === 'cluster' && j.pin.id === c) || (j.hole.kind === 'cluster' && j.hole.id === c);
  const isDriven = (c: string) => joints.some((j) => mine(j, c) && [j.pin, j.hole].some((s) => s.kind === 'group' && isDrivenPoint(groups[s.group], j.pair.at)));

  // Parts that stay put, among those nothing drives:
  //  - one touching a part that never moves (a post standing in a base plate);
  //  - one joined to the linkage at one place only that is a guide (it has the slot), a post
  //    (no wider than a few pins), or much bigger than the links (a base plate);
  // anything else joined at one place hangs from the linkage and is carried along.
  const idle = members.filter((c) => !isDriven(c));
  const held = new Set(idle.filter((c) => bodiesOf(c).some((b) => [...input.still].some((o) => !members.includes(find(o)) && input.touching(b, o)))));
  const movers = members.filter(isDriven);
  const most = Math.max(0, ...movers.map((c) => volume(boxOf(c))));
  const across = (c: string) => {
    const b = boxOf(c);
    if (b.isEmpty()) return 0;
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
      const p = to2(new Vector3(x, y, z));
      lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])];
      hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])];
    }
    return Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  };
  const big = new Set<string>();
  const fixedLeaf = new Set<string>();
  for (const c of idle) {
    if (held.has(c)) continue;
    const js = joints.filter((j) => mine(j, c));
    if (js.length !== 1) continue;
    const j = js[0];
    const guide = j.pair.fit === 'slide' && j.hole.kind === 'cluster' && j.hole.id === c;
    const post = across(c) <= Math.max(6, 6 * j.pair.pin.radius);
    if (guide || post) fixedLeaf.add(c);
    else if (volume(boxOf(c)) >= 1.5 * most) big.add(c);
  }

  const make = (ground: Set<string>): Linkage => {
    const linkIds = members.filter((c) => !ground.has(c));
    const links: LinkBody[] = linkIds.map((c) => {
      const b = boxOf(c);
      const centre = b.isEmpty() ? new Vector3() : b.getCenter(new Vector3());
      const size = b.isEmpty() ? 10 : Math.max(1, b.getSize(new Vector3()).length() / 2);
      const bodies = bodiesOf(c);
      return { bodies, name: bodies.map(names).join(' and '), centre: to2(centre), size };
    });
    const endOf = (s: Side, at: P2): LinkEnd => {
      if (s.kind === 'cluster' && !ground.has(s.id)) return { kind: 'link', link: linkIds.indexOf(s.id), at };
      if (s.kind === 'group') {
        // a point on a group's axis does not move as it turns
        return isDrivenPoint(groups[s.group], V3(at, origin, u, v)) ? { kind: 'group', group: s.group, at } : { kind: 'fixed', at };
      }
      return { kind: 'fixed', at };
    };
    const js: LinkJoint[] = [];
    for (const j of joints) {
      const at = to2(j.pair.at);
      const label = `${names(j.pair.pinBody)} in ${j.pair.hole.label}`;
      if (j.pair.fit === 'slide' && j.pair.hole.slide) {
        const s = V(j.pair.hole.slide.dir);
        const centre = to2(V(j.pair.hole.origin));
        js.push({ kind: 'slot', slot: endOf(j.hole, centre), dir: norm2([s.dot(u), s.dot(v)]), half: j.pair.hole.slide.half, pin: endOf(j.pin, at), label });
      } else {
        js.push({ kind: 'pin', a: endOf(j.pin, at), b: endOf(j.hole, at), label });
      }
    }
    const used = [...new Set(js.flatMap((j) => (j.kind === 'pin' ? [j.a, j.b] : [j.slot, j.pin])).flatMap((e) => (e.kind === 'group' ? [e.group] : [])))];
    const axes = new Map(used.map((g) => [g, { c: to2(groups[g].axis.origin), sign: groups[g].axis.dir.dot(normal) >= 0 ? 1 : -1 }]));
    return {
      index, origin, normal, u, v, links, joints: js, axes,
      groups: used, trains: [...new Set(used.map((g) => groups[g].train))],
    };
  };

  let linkage = make(new Set([...held, ...fixedLeaf, ...big]));
  let jam = checkSweep(linkage, groups, input.servoTrains);
  if (jam !== null && big.size) {
    // the big part may be meant to move after all
    const free = make(new Set([...held, ...fixedLeaf]));
    if (checkSweep(free, groups, input.servoTrains) === null) {
      linkage = free;
      jam = null;
    }
  }
  if (jam !== null) linkage.jammed = jam;
  return linkage.links.length ? linkage : null;
}

const V3 = (p: P2, o: Vector3, u: Vector3, v: Vector3) => o.clone().addScaledVector(u, p[0]).addScaledVector(v, p[1]);

function isDrivenPoint(g: GroupInfo, p: Vector3): boolean {
  const rel = p.clone().sub(g.axis.origin);
  return rel.addScaledVector(g.axis.dir, -rel.dot(g.axis.dir)).length() > 0.3;
}

function norm2(p: P2): P2 {
  const l = Math.hypot(p[0], p[1]) || 1;
  return [p[0] / l, p[1] / l];
}

/**
 * Turns the gears that drive a linkage through a full turn (a servo through its
 * swing) and returns why it locks up, or null when it can follow all the way.
 */
function checkSweep(L: Linkage, groups: GroupInfo[], servoTrains: Set<number>): string | null {
  if (!L.groups.length) return null;
  const servo = L.trains.some((t) => servoTrains.has(t));
  const minRatio = Math.min(...L.groups.map((g) => Math.abs(groups[g].ratio) || 1));
  const range = servo ? Math.PI : Math.min(20 * Math.PI, (2 * Math.PI) / minRatio);
  const steps = Math.ceil(range / (Math.PI / 90));
  const q = new Float64Array(3 * L.links.length);
  const servoRef = new Map<number, number>();
  for (const g of L.groups) servoRef.set(groups[g].train, groups[g].ratio);
  for (let k = 1; k <= steps; k++) {
    // a servo starts at 90° and swings to 0° and back up to 180°: check from one end to the other
    const phi = servo ? -Math.PI / 2 + (k / steps) * Math.PI : (k / steps) * range;
    const angle = (g: number) => phi * groups[g].ratio / (servo ? (servoRef.get(groups[g].train) ?? 1) : 1);
    if (servo && k === 1) {
      // get to the starting end of the swing first, in small steps
      for (let s = 1; s <= 45; s++) {
        const a = (g: number) => (-Math.PI / 2) * (s / 45) * groups[g].ratio / (servoRef.get(groups[g].train) ?? 1);
        if (!solveLinkage(L, a, q)) return lockMessage(L, -90 * (s / 45), true);
      }
    }
    if (!solveLinkage(L, angle, q)) return lockMessage(L, (phi * 180) / Math.PI, servo);
  }
  return null;
}

function lockMessage(L: Linkage, deg: number, servo: boolean): string {
  const who = L.links.map((l) => l.name).join(', ');
  const at = Math.round(Math.abs(deg));
  return servo
    ? `The linkage locks up: ${who} cannot follow the servo through its whole swing. It gets stuck about ${at}° from the middle.`
    : `The linkage locks up: ${who} cannot follow the gear all the way round. It gets stuck about ${at}° from where it starts. Change the lengths, or where the pins are.`;
}

// ---------------------------------------------------------------------------
// Solving: where each link is for the angles of the groups that drive it
// ---------------------------------------------------------------------------

/** Rotates p about c by angle a. */
function rot(p: P2, c: P2, a: number): P2 {
  const s = Math.sin(a), k = Math.cos(a);
  const x = p[0] - c[0], y = p[1] - c[1];
  return [c[0] + k * x - s * y, c[1] + s * x + k * y];
}

/**
 * Moves the links (q holds x, y and turn of each, from where the design draws
 * them) so every joint holds, for the angles the groups are at. Starts from q
 * as it is, so it follows on from the last answer. False when no way of
 * placing them makes every joint hold: the linkage locks up there.
 */
export function solveLinkage(L: Linkage, angleOf: (group: number) => number, q: Float64Array): boolean {
  const n = q.length;
  // each driving group's axis in the plane, and its angle about the plane's normal
  const groupTurn = new Map<number, { c: P2; a: number }>();
  for (const g of L.groups) {
    const ax = L.axes.get(g) ?? { c: [0, 0] as P2, sign: 1 };
    groupTurn.set(g, { c: ax.c, a: angleOf(g) * ax.sign });
  }
  const turnOf = (e: { group: number }) => groupTurn.get(e.group)!;
  const point = (e: LinkEnd): { p: P2; link: number; r: P2 } => {
    if (e.kind === 'fixed') return { p: e.at, link: -1, r: [0, 0] };
    if (e.kind === 'group') {
      const t = turnOf(e);
      return { p: rot(e.at, t.c, t.a), link: -1, r: [0, 0] };
    }
    const l = L.links[e.link];
    const k = 3 * e.link;
    const p = rot(e.at, l.centre, q[k + 2]);
    const r: P2 = [p[0] - l.centre[0], p[1] - l.centre[1]];
    return { p: [p[0] + q[k], p[1] + q[k + 1]], link: e.link, r };
  };
  const turnAngle = (e: LinkEnd) => (e.kind === 'link' ? q[3 * e.link + 2] : e.kind === 'group' ? turnOf(e).a : 0);


  // A turn costs far more than a slide, so a link that nothing makes turn (one held by a single pin)
  // keeps its direction exactly; joints that need a link to swing still get their way.
  const weights = L.links.flatMap((l) => [1, 1, 1e-6 / (l.size * l.size)]);
  for (let iter = 0; iter < 40; iter++) {
    const C: number[] = [];
    const J: number[][] = [];
    const row = () => { const r = new Array(n).fill(0); J.push(r); return r; };
    let out = false;
    for (const j of L.joints) {
      if (j.kind === 'pin') {
        const A = point(j.a), B = point(j.b);
        C.push(A.p[0] - B.p[0], A.p[1] - B.p[1]);
        const rx = row(), ry = row();
        for (const [E, sgn] of [[A, 1], [B, -1]] as const) {
          if (E.link < 0) continue;
          const k = 3 * E.link;
          rx[k] += sgn; ry[k + 1] += sgn;
          rx[k + 2] += -sgn * E.r[1]; ry[k + 2] += sgn * E.r[0];
        }
      } else {
        const S = point(j.slot), P = point(j.pin);
        const a = turnAngle(j.slot);
        const d: P2 = [Math.cos(a) * j.dir[0] - Math.sin(a) * j.dir[1], Math.sin(a) * j.dir[0] + Math.cos(a) * j.dir[1]];
        const w: P2 = [P.p[0] - S.p[0], P.p[1] - S.p[1]];
        if (Math.abs(d[0] * w[0] + d[1] * w[1]) > j.half + 0.05) out = true;
        C.push(d[0] * w[1] - d[1] * w[0]);
        const r = row();
        if (P.link >= 0) {
          const k = 3 * P.link;
          // d × dP
          r[k] += -d[1]; r[k + 1] += d[0];
          r[k + 2] += d[0] * P.r[0] + d[1] * P.r[1];
        }
        if (S.link >= 0) {
          const k = 3 * S.link;
          r[k] += d[1]; r[k + 1] += -d[0];
          // the line turns with its link: d' × w − d × dS
          const dd: P2 = [-d[1], d[0]];
          r[k + 2] += dd[0] * w[1] - dd[1] * w[0] - (d[0] * S.r[0] + d[1] * S.r[1]);
        }
        // the slot's ends are stops: a pin that reaches one pushes the slot along with it
        // (a free bar hung on a crank pin is dragged round); a slot that cannot move locks up
        const along = d[0] * w[0] + d[1] * w[1];
        if (Math.abs(along) > j.half) {
          C.push(along - Math.sign(along) * j.half);
          const e = row();
          if (P.link >= 0) {
            const k = 3 * P.link;
            e[k] += d[0]; e[k + 1] += d[1];
            e[k + 2] += -d[0] * P.r[1] + d[1] * P.r[0];
          }
          if (S.link >= 0) {
            const k = 3 * S.link;
            e[k] -= d[0]; e[k + 1] -= d[1];
            e[k + 2] += -d[1] * w[0] + d[0] * w[1] - (-d[0] * S.r[1] + d[1] * S.r[0]);
          }
        }
      }
    }
    const worst = Math.max(0, ...C.map(Math.abs));
    if (worst < 1e-6) return !out;
    // the smallest move that fixes it (turns weighted by link size): dq = -W J^T (J W J^T + mu I)^-1 C
    const m = C.length;
    const A: number[][] = [];
    for (let i = 0; i < m; i++) {
      A.push(new Array(m).fill(0));
      for (let k = 0; k < m; k++) {
        let s = 0;
        for (let c = 0; c < n; c++) s += J[i][c] * weights[c] * J[k][c];
        A[i][k] = s;
      }
    }
    let tr = 0;
    for (let i = 0; i < m; i++) tr += A[i][i];
    const mu = 1e-10 * (tr / Math.max(1, m)) + 1e-12;
    for (let i = 0; i < m; i++) A[i][i] += mu;
    const y = solveDense(A, C.map((c) => -c));
    if (!y) return false;
    let step = 0;
    const dq = new Array(n).fill(0);
    for (let c = 0; c < n; c++) {
      let s = 0;
      for (let i = 0; i < m; i++) s += J[i][c] * y[i];
      dq[c] = weights[c] * s;
      step = Math.max(step, Math.abs(c % 3 === 2 ? dq[c] * L.links[(c - 2) / 3].size : dq[c]));
    }
    // no wild jumps: a big step means the linkage cannot be put together here
    const limit = Math.max(2, 0.5 * Math.max(...L.links.map((l) => l.size)));
    const scale = step > limit ? limit / step : 1;
    for (let c = 0; c < n; c++) q[c] += scale * dq[c];
    if (iter === 39) return false;
  }
  return false;
}

/** Gaussian elimination with partial pivoting. Null when the matrix is singular. */
function solveDense(A: number[][], b: number[]): number[] | null {
  const m = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < m; c++) {
    let p = c;
    for (let r = c + 1; r < m; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < m; r++) {
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= m; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(m).fill(0);
  for (let r = m - 1; r >= 0; r--) {
    let s = M[r][m];
    for (let k = r + 1; k < m; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** The world transform that takes a link from where the design draws it to where q puts it. */
export function linkMatrix(L: Linkage, link: number, q: Float64Array, out = new Matrix4()): Matrix4 {
  const l = L.links[link];
  const k = 3 * link;
  const c = V3(l.centre, L.origin, L.u, L.v);
  out.makeRotationAxis(L.normal, q[k + 2]);
  const shift = c.clone().sub(c.clone().applyMatrix4(out)).addScaledVector(L.u, q[k]).addScaledVector(L.v, q[k + 1]);
  out.setPosition(shift);
  return out;
}

