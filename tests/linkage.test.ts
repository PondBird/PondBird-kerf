import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, combine, createDoc, worldMatrix } from '../src/core/doc';
import { insertComponent } from '../src/core/components';
import { attachAll, cutInto, drillHole } from '../src/core/build';
import { analyzeMechanism, solveMechanism } from '../src/core/mechanism';
import { Motion } from '../src/core/motion';
import { connect, featureAt, roundFeatures } from '../src/core/features';
import { Store } from '../src/core/store';
import { executeTool } from '../src/ai/tools';
import type { Doc } from '../src/core/types';

beforeAll(async () => { await initKernel(); });

/**
 * A motor standing at the origin (shaft up to z = 9.5) with a 40-tooth gear on
 * its shaft, a Ø3 hole drilled 12 mm from the gear's middle, a bar (slot) lying
 * on the gear, and a Ø2.7 pin through the bar's end, down into the hole.
 */
function crank(doc: Doc, engine: GeometryEngine, pinD = 2.7) {
  const motor = insertComponent(doc, 'dc-motor-130');
  let gear = addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
  gear = drillHole(doc, engine, { body: gear, point: [12, 0, 8], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' }).body;
  const bar = addPart(doc, { shape: 'slot', name: 'Bar', params: { length: 40, width: 8, height: 3 }, position: [12 + 16, 0, 9.5] });
  const pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: pinD, height: 8 }, position: [12, 0, 7] });
  return { motor, gear, bar, pin };
}

const at = (doc: Doc, id: string) => new Vector3().setFromMatrixPosition(worldMatrix(doc, id));

/** A bar (slot shape) whose rounded ends are centred on A and B, at height z. */
function barBetween(doc: Doc, name: string, A: Vector3, B: Vector3, z: number) {
  const len = A.distanceTo(B);
  const mid = A.clone().add(B).multiplyScalar(0.5);
  return addPart(doc, {
    shape: 'slot', name, params: { length: len + 8, width: 8, height: 3 },
    position: [mid.x, mid.y, z], rotation: [0, 0, (Math.atan2(B.y - A.y, B.x - A.x) * 180) / Math.PI],
  });
}

let B0 = new Vector3();

/**
 * A crank-rocker: the crank is the hole 12 mm out on the gear, the coupler is
 * 50 mm long, the rocker `c` mm long, turning on a post 50 mm from the gear's
 * axis that stands in a base plate.
 */
function fourBar(doc: Doc, engine: GeometryEngine, c: number, b = 50, ax = 12) {
  const motor = insertComponent(doc, 'dc-motor-130');
  let gear = addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
  gear = drillHole(doc, engine, { body: gear, point: [ax, 0, 8], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' }).body;
  const A = new Vector3(ax, 0, 0), O = new Vector3(50, 0, 0);
  // where coupler and rocker meet: b from A, c from O
  const x = (b * b - c * c + O.x * O.x - A.x * A.x) / (2 * (O.x - A.x));
  const y = Math.sqrt(b * b - (x - A.x) ** 2);
  expect(Number.isFinite(y)).toBe(true);
  const B = new Vector3(x, y, 0);
  B0 = new Vector3(x, y, 12.5);
  let coupler = barBetween(doc, 'Coupler', A, B, 9.5);
  coupler = drillHole(doc, engine, { body: coupler, point: [B.x, B.y, 11], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' }).body;
  let rocker = barBetween(doc, 'Rocker', B, O, 12.5);
  rocker = drillHole(doc, engine, { body: rocker, point: [O.x, O.y, 14], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' }).body;
  addPart(doc, { shape: 'cylinder', name: 'Crank pin', params: { diameter: 2.7, height: 8 }, position: [A.x, A.y, 7] });
  addPart(doc, { shape: 'cylinder', name: 'Joint pin', params: { diameter: 2.7, height: 5.5 }, position: [B.x, B.y, 11.25] });
  addPart(doc, { shape: 'box', name: 'Base', params: { width: 40, depth: 40, height: 4 }, position: [50, 0, -8] });
  addPart(doc, { shape: 'cylinder', name: 'Post', params: { diameter: 2.7, height: 22 }, position: [O.x, O.y, 3] });
  return { motor, gear, coupler, rocker, m: analyzeMechanism(doc, engine) };
}

describe('pins and links', () => {
  it('carries a link round by a pin turning freely in a hole in a gear, keeping its direction', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const { gear, bar, pin } = crank(doc, engine);
    const m = analyzeMechanism(doc, engine);
    expect(m.groups[0].bodies).toContain(gear);
    expect(m.groups.flatMap((g) => g.bodies)).not.toContain(pin);
    expect(m.linkages).toHaveLength(1);
    const L = m.linkages[0];
    expect(L.jammed).toBeUndefined();
    // the pin and the bar it goes through move as one link
    expect(L.links).toHaveLength(1);
    expect(L.links[0].bodies.sort()).toEqual([bar, pin].sort());
    const s = solveMechanism(m, { drives: {}, loads: {} });
    expect([...s.drivers.values()][0].status).toBe('running');

    const motion = new Motion(m);
    motion.setState(s);
    // a quarter turn of the gear
    const t = (Math.PI / 2) / Math.abs(s.trains[0].omega);
    for (let k = 0; k < 10; k++) motion.tick(t / 10);
    const angle = motion.groupAngle(m.groups[0].index);
    expect(Math.abs(angle)).toBeCloseTo(Math.PI / 2, 3);
    const M = motion.linkTransform(0, 0);
    // the pin's axis follows the hole: 12 mm out, turned with the gear
    const p = new Vector3(12, 0, 7).applyMatrix4(M);
    const want = new Vector3(12, 0, 0).applyAxisAngle(m.groups[0].axis.dir, angle);
    expect(Math.hypot(p.x - want.x, p.y - want.y)).toBeLessThan(0.01);
    expect(p.z).toBeCloseTo(7, 6);
    // the bar does not turn: its far end moves the same way as the pin
    const end = new Vector3(44, 0, 9.5).applyMatrix4(M);
    expect(end.x - p.x).toBeCloseTo(32, 3);
    expect(end.y - p.y).toBeCloseTo(0, 3);
  });

  it('swings a rocker on a fixed pivot: a four-bar linkage', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const { rocker, m } = fourBar(doc, engine, 30);
    expect(m.linkages).toHaveLength(1);
    const L = m.linkages[0];
    expect(L.jammed).toBeUndefined();
    // coupler (with the crank pin) and rocker (with its pin) move; the post stays in the base
    expect(L.links).toHaveLength(2);
    const s = solveMechanism(m, { drives: {}, loads: {} });
    const motion = new Motion(m);
    motion.setState(s);
    const ri = L.links.findIndex((l) => l.bodies.includes(rocker));
    // the rocker's free end stays 30 mm from the pivot, and it rocks rather than going round
    const pivot = new Vector3(50, 0, 0);
    let lo = Infinity, hi = -Infinity;
    const dt = (2 * Math.PI / Math.abs(s.trains[0].omega)) / 72;
    for (let k = 0; k < 72; k++) {
      motion.tick(dt);
      const B = B0.clone().applyMatrix4(motion.linkTransform(0, ri));
      expect(Math.hypot(B.x - pivot.x, B.y - pivot.y)).toBeCloseTo(30, 3);
      const a = Math.atan2(B.y, B.x - pivot.x);
      lo = Math.min(lo, a); hi = Math.max(hi, a);
    }
    expect(hi - lo).toBeGreaterThan(0.3);
    expect(hi - lo).toBeLessThan(Math.PI);
  });

  it('carries a slotted bar hanging freely on a pin joined into a gear, and the gear keeps turning', () => {
    // as in the picture: a pin made one solid with the gear, a bar with a slot hung on it, nothing else holding the bar
    const doc = createDoc();
    const engine = new GeometryEngine();
    const motor = insertComponent(doc, 'dc-motor-130');
    const gear0 = addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
    const pin = addPart(doc, { shape: 'cylinder', name: 'Cylinder', params: { diameter: 2.7, height: 8 }, position: [12, 0, 11] });
    const gear = combine(doc, 'union', gear0, [pin], 'Gear');
    // the slot's left end is on the pin: the bar runs out to the right
    const bar = addPart(doc, { shape: 'slot', name: 'Bar', params: { length: 60, width: 10, height: 3 }, position: [12 + 25, 0, 12.5] });
    const cut = addPart(doc, { shape: 'slot', name: 'Slot cut', params: { length: 30, width: 3.3, height: 5 }, position: [12 + 13.35, 0, 12.5] });
    const slotted = cutInto(doc, bar, [cut]);
    const m = analyzeMechanism(doc, engine);
    expect(m.groups[0].bodies).toContain(gear);
    expect(m.linkages).toHaveLength(1);
    const L = m.linkages[0];
    expect(L.jammed).toBeUndefined();
    expect(L.links[0].bodies).toEqual([slotted]);
    const s = solveMechanism(m, { drives: {}, loads: {} });
    expect(s.drivers.get(motor)!.status).toBe('running');
    expect(Math.abs(s.groups[0].rpm)).toBeGreaterThan(100);
    // turning, the pin stays in the slot and drags the bar along at the slot's ends
    const motion = new Motion(m);
    motion.setState(s);
    const dt = (2 * Math.PI / Math.abs(s.trains[0].omega)) / 36;
    for (let k = 0; k < 36; k++) {
      motion.tick(dt);
      const th = motion.groupAngle(m.groups[0].index) * Math.sign(m.groups[0].axis.dir.z);
      const pinAt = new Vector3(12 * Math.cos(th), 12 * Math.sin(th), 0);
      const M = motion.linkTransform(0, 0);
      // the slot's middle line, where the bar is now
      const a = new Vector3(12 - 0.0, 0, 0).applyMatrix4(M), b = new Vector3(12 + 26.7, 0, 0).applyMatrix4(M);
      const d = b.clone().sub(a).normalize();
      const w = pinAt.clone().sub(a);
      expect(Math.abs(d.x * w.y - d.y * w.x)).toBeLessThan(0.01);
      const along = w.dot(d);
      expect(along).toBeGreaterThan(-0.06);
      expect(along).toBeLessThan(26.7 + 0.06);
    }
  });

  it('says when a linkage locks up, and the motor jams', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    // crank 12, coupler 60, rocker 15, 50 apart: 12 + 60 > 15 + 50, so the crank cannot go round
    const { motor, m } = fourBar(doc, engine, 15, 60, -12);
    expect(m.linkages[0].jammed).toMatch(/locks up: .* cannot follow the gear all the way round/);
    const s = solveMechanism(m, { drives: {}, loads: {} });
    expect(s.drivers.get(motor)!.status).toBe('jammed');
  });

  it('slides a pin along a slot: a slider-crank', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const motor = insertComponent(doc, 'dc-motor-130');
    void motor;
    let gear = addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
    gear = drillHole(doc, engine, { body: gear, point: [12, 0, 8], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' }).body;
    barBetween(doc, 'Rod', new Vector3(12, 0, 0), new Vector3(62, 0, 0), 9.5);
    addPart(doc, { shape: 'cylinder', name: 'Crank pin', params: { diameter: 2.7, height: 8 }, position: [12, 0, 7] });
    const slider = addPart(doc, { shape: 'cylinder', name: 'Slider pin', params: { diameter: 2.7, height: 6 }, position: [62, 0, 11] });
    const plate = addPart(doc, { shape: 'box', name: 'Guide', params: { width: 50, depth: 20, height: 3 }, position: [55, 0, 12.5] });
    const cut = addPart(doc, { shape: 'slot', name: 'Guide slot', params: { length: 30, width: 3, height: 5 }, position: [50, 0, 12.5] });
    cutInto(doc, plate, [cut]);
    const m = analyzeMechanism(doc, engine);
    expect(m.linkages).toHaveLength(1);
    const L = m.linkages[0];
    expect(L.jammed).toBeUndefined();
    expect(L.joints.some((j) => j.kind === 'slot')).toBe(true);
    const s = solveMechanism(m, { drives: {}, loads: {} });
    const motion = new Motion(m);
    motion.setState(s);
    const li = L.links.findIndex((l) => l.bodies.includes(slider));
    const dt = (2 * Math.PI / Math.abs(s.trains[0].omega)) / 36;
    for (let k = 0; k < 36; k++) {
      motion.tick(dt);
      const th = motion.groupAngle(m.groups[0].index) * Math.sign(m.groups[0].axis.dir.z);
      const p = new Vector3(62, 0, 11).applyMatrix4(motion.linkTransform(0, li));
      expect(p.y).toBeCloseTo(0, 3);
      expect(p.x).toBeCloseTo(12 * Math.cos(th) + Math.sqrt(2500 - (12 * Math.sin(th)) ** 2), 2);
    }
  });

  it('turns a pin held tight in a gear with the gear, and drives a bar turning freely on it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    insertComponent(doc, 'dc-motor-130');
    let gear = addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
    gear = drillHole(doc, engine, { body: gear, point: [12, 0, 8], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' }).body;
    const pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 3, height: 8 }, position: [12, 0, 7] });
    let bar = barBetween(doc, 'Bar', new Vector3(12, 0, 0), new Vector3(52, 0, 0), 9.5);
    bar = drillHole(doc, engine, { body: bar, point: [12, 0, 11], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3.3, depth: 'through' }).body;
    const m = analyzeMechanism(doc, engine);
    expect(m.groups[0].bodies).toEqual(expect.arrayContaining([gear, pin]));
    expect(m.linkages).toHaveLength(1);
    expect(m.linkages[0].links[0].bodies).toEqual([bar]);
  });

  it('lets Connect put a pin through the end of a bar, and into a hole drilled in a gear', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const gear = drillHole(doc, engine, {
      body: addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 } }),
      point: [12, 0, 2], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through',
    }).body;
    const bar = addPart(doc, { shape: 'slot', name: 'Bar', params: { length: 40, width: 8, height: 3 }, position: [50, 30, 20], rotation: [0, 0, 30] });
    const pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 2.7, height: 8 }, position: [-40, 0, 0] });
    let feats = roundFeatures(doc);
    // clicking on the bar near its end picks the end; clicking just beside the small hole picks the hole
    const barEnd = featureAt(feats, bar, [50 + 16 * Math.cos(Math.PI / 6), 30 + 16 * Math.sin(Math.PI / 6), 21.5])!;
    expect(barEnd.kind).toBe('end');
    const hole = featureAt(feats, gear, [12 + 1.5 + 0.4, 0, 2])!;
    expect(hole.kind).toBe('bore');
    expect(hole.radius).toBeCloseTo(1.5);
    const pinF = feats.find((f) => f.body === pin)!;
    // pin through the bar's end, gripped: joined into one part
    const r = connect(doc, pinF, barEnd, 'grip');
    expect(r.message).toMatch(/joined into one part/);
    const link = r.body!;
    expect(doc.nodes[link].kind).toBe('combine');
    // then the link's pin into the gear's hole, turning freely
    feats = roundFeatures(doc);
    const linkPin = feats.find((f) => f.body === link && f.kind === 'shaft')!;
    const hole2 = feats.find((f) => f.body === gear && f.kind === 'bore' && Math.abs(f.radius - 1.5) < 1e-6)!;
    const r2 = connect(doc, linkPin, hole2, 'keep');
    expect(r2.message).toMatch(/0.3 mm of clearance/);
    feats = roundFeatures(doc);
    const placed = feats.find((f) => f.body === link && f.kind === 'shaft')!;
    const o = new Vector3(...placed.origin);
    expect(Math.hypot(o.x - 12, o.y)).toBeLessThan(1e-3);
    void at;
  });

  it('attaches everything roughly in place in one go: the pin to the bar, then into the hole, and Run carries the bar round', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    insertComponent(doc, 'dc-motor-130');
    let gear = addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
    gear = drillHole(doc, engine, { body: gear, point: [12, 0, 8], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' }).body;
    // as in the photo: the pin pushed through the bar's end by eye, a little off, and not quite over the hole
    const bar = addPart(doc, { shape: 'slot', name: 'Slot', params: { length: 40, width: 8, height: 3 }, position: [29.2, 0.5, 9.5] });
    const pin = addPart(doc, { shape: 'cylinder', name: 'Cylinder', params: { diameter: 2.7, height: 8 }, position: [13.6, 0.9, 7] });
    // before: the pin is off the hole, so it would pass through the gear
    const before = analyzeMechanism(doc, engine);
    expect(before.linkages).toHaveLength(0);
    expect(before.notes.join(' ')).toMatch(/Cylinder is .* off the middle of the Ø3 mm hole in Gear/);

    const res = attachAll(doc, engine);
    expect(res.made).toHaveLength(2);
    expect(res.made[0]).toMatch(/Cylinder goes through the left end of Slot.*joined into one part/);
    expect(res.made[1]).toMatch(/is in the Ø3 mm hole in Gear/);
    expect(res.already).toBe(1); // the gear on the motor shaft
    expect(doc.nodes[bar].parent).toBe(doc.nodes[pin].parent);
    expect(doc.nodes[pin].parent).toBeTruthy();
    const link = res.bodies[0];
    const m = analyzeMechanism(doc, engine);
    expect(m.linkages).toHaveLength(1);
    expect(m.linkages[0].links[0].bodies).toEqual([link]);
    expect(m.notes).toEqual([]);
    // and again: nothing left to do
    expect(attachAll(doc, engine).made).toHaveLength(0);
  });

  it('cuts a hole through a bar end when the pin should turn freely in it', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const bar = addPart(doc, { shape: 'slot', name: 'Bar', params: { length: 40, width: 8, height: 3 }, position: [0, 0, 1.5] });
    const pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 2.7, height: 8 }, position: [30, 10, 4] });
    const vol = engine.worldSolid(doc, bar)!.volume();
    let feats = roundFeatures(doc);
    const end = feats.find((f) => f.body === bar && f.kind === 'end' && f.origin[0] > 0)!;
    const r = connect(doc, feats.find((f) => f.body === pin)!, end, 'free');
    expect(r.message).toMatch(/Ø3 mm hole cut so Bar turns freely on it/);
    // the bar was cut, so it is a new body; the pin was the one moved
    expect(r.body).toBeUndefined();
    const cut = doc.order.find((id) => id !== pin)!;
    expect(cut).not.toBe(bar);
    expect(engine.worldSolid(doc, cut)!.volume()).toBeLessThan(vol - 15);
    feats = roundFeatures(doc);
    const hole = feats.find((f) => f.body === cut && f.kind === 'bore')!;
    expect(hole.radius).toBeCloseTo(1.5);
    expect(hole.origin[0]).toBeCloseTo(16, 3);
    const p = at(doc, pin);
    expect(Math.hypot(p.x - 16, p.y)).toBeLessThan(1e-3);
    // turning freely, so the pin and the bar stay separate bodies
    expect(doc.order).toEqual(expect.arrayContaining([cut, pin]));
  });

  it('lets Connect put a pin in a slot cut in a plate, and widens the slot so it slides', () => {
    const doc = createDoc();
    const engine = new GeometryEngine();
    const plate = addPart(doc, { shape: 'box', name: 'Guide', params: { width: 50, depth: 20, height: 3 } });
    const cutter = addPart(doc, { shape: 'slot', name: 'Guide slot', params: { length: 30, width: 2.5, height: 5 } });
    const guide = cutInto(doc, plate, [cutter]);
    const pin = addPart(doc, { shape: 'cylinder', name: 'Pin', params: { diameter: 2.7, height: 8 }, position: [40, 30, 10] });
    const feats = roundFeatures(doc);
    const slot = feats.find((f) => f.kind === 'slot')!;
    expect(slot.slide!.half).toBeCloseTo(13.75, 3);
    const r = connect(doc, feats.find((f) => f.body === pin)!, slot);
    expect(r.warning).toBeUndefined();
    expect(r.message).toMatch(/Pin is in the .*slot.*It can slide/);
    expect(r.message).toMatch(/from 2.5 to 3 mm wide so it slides freely/);
    const p = at(doc, pin);
    // the pin went to the nearest point of the slot's middle line, through the plate
    expect(Math.abs(p.y)).toBeLessThan(1e-3);
    // the slot's ends moved in by 0.25 mm when it widened, so the pin is not left in its end wall
    expect(p.x).toBeCloseTo(13.5, 3);
    expect(r.message).toMatch(/slide 27 mm/);
    void guide;
    void engine;
  });

  it('gives the assistant attach_parts, one undo step for everything it attached', async () => {
    const store = new Store();
    const engine = new GeometryEngine();
    const ctx = { store, engine, capture: () => '', focus: () => {}, simulate: () => Promise.reject(new Error('no')) };
    store.apply('Build', (doc) => {
      insertComponent(doc, 'dc-motor-130');
      const gear = addPart(doc, { shape: 'gear', name: 'Gear', params: { module: 1, teeth: 40, thickness: 4, bore_diameter: 2 }, position: [0, 0, 6] });
      drillHole(doc, engine, { body: gear, point: [12, 0, 8], normal: [0, 0, 1], size: 'CUSTOM', diameter: 3, depth: 'through' });
      addPart(doc, { shape: 'slot', name: 'Slot', params: { length: 40, width: 8, height: 3 }, position: [29.2, 0.5, 9.5] });
      addPart(doc, { shape: 'cylinder', name: 'Cylinder', params: { diameter: 2.7, height: 8 }, position: [13.6, 0.9, 7] });
    });
    const before = JSON.stringify(store.doc);
    const res = await executeTool(ctx, 'attach_parts', {});
    expect(res.isError, res.content as string).toBe(false);
    expect(res.summary).toMatch(/^Attached 2: /);
    expect(JSON.parse(res.content as string).attached).toHaveLength(2);
    expect(analyzeMechanism(store.doc, engine).linkages).toHaveLength(1);
    const again = await executeTool(ctx, 'attach_parts', {});
    expect(again.summary).toMatch(/already attached/);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    engine.dispose();
  });
});
