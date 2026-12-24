import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { airboatDoc, quadcopterDoc } from '../src/flyers';
import { buildPhysicsModel } from '../src/physics/model';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import type { Doc, PhysicsSettings } from '../src/core/types';

let R: Rapier;
let engine: GeometryEngine;
beforeAll(async () => {
  await initKernel();
  R = await loadRapier();
  engine = new GeometryEngine();
});

function world(doc: Doc, set: Partial<PhysicsSettings> = {}) {
  doc.physics = { ...doc.physics!, ...set };
  return new PhysicsWorld(R, buildPhysicsModel(doc, engine));
}
const place = (w: PhysicsWorld, body: number) => w.segs[body][0].rb.translation();
const tilt = (w: PhysicsWorld, body: number) => { const q = w.segs[body][0].rb.rotation(); return (Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (q.x * q.x + q.y * q.y)))) * 180) / Math.PI; };

describe('a drone', () => {
  it('takes off by itself, hovers level, flies where it is told and lands', () => {
    const w = world(quadcopterDoc()), c = w.flight.crafts[0];
    expect(w.lacks).toEqual([]);
    expect(c.lift).toBeGreaterThan(2);
    w.advance(5, 1e6);
    expect(c.state).toBe('flying');
    const high = c.height, from = { ...place(w, c.main) };
    expect(high).toBeGreaterThan(300);
    expect(tilt(w, c.main)).toBeLessThan(3);
    w.controls.keys.add('up');
    w.advance(2, 1e6);
    w.controls.keys.clear();
    // its front is at −Y
    expect(place(w, c.main).y).toBeLessThan(from.y - 2000);
    w.advance(3, 1e6);
    expect(Math.abs(c.height - high)).toBeLessThan(150);
    w.controls.keys.add('s');
    w.advance(5, 1e6);
    expect(c.state).toBe('landed');
    expect(c.height).toBeLessThan(30);
  }, 60000);

  it('holds its place in a wind by leaning into it', () => {
    const w = world(quadcopterDoc(), { wind: { speed: 6, to: '+x' } }), c = w.flight.crafts[0];
    w.advance(9, 1e6);
    expect(Math.abs(place(w, c.main).x)).toBeLessThan(500);
    expect(tilt(w, c.main)).toBeGreaterThan(1.5);
  }, 60000);

  it('stays down where there is no air, or next to none, and says why', () => {
    for (const [environment, gravity, why] of [['moon', 1.62, /no air on the Moon/], ['mars', 3.71, /too thin to lift it/]] as const) {
      const w = world(quadcopterDoc(), { environment, gravity });
      w.advance(2, 1e6);
      expect(w.remarks.join(' ')).toMatch(why);
      expect(Math.abs(w.moved(w.leader ?? 0).elements[14])).toBeLessThan(40);
    }
  }, 60000);

  it('does not fly without a flight controller, or without a battery', () => {
    const without = (id: string) => {
      const doc = quadcopterDoc();
      const gone = Object.values(doc.nodes).filter((n) => n.component?.id === id);
      expect(gone.length).toBeGreaterThan(0);
      for (const n of gone) n.visible = false;
      const w = world(doc);
      w.advance(2, 1e6);
      return { lacks: w.lacks, up: Math.max(...w.model.bodies.map((b, i) => w.moved(i).elements[14] - (b.lift ?? 0))) };
    };
    const brain = without('flight-controller'), power = without('lipo-battery');
    expect(brain.lacks.map((l) => l.kind)).toEqual(['controller']);
    expect(brain.up).toBeLessThan(30);
    expect(power.lacks.map((l) => l.kind)).toEqual(['battery']);
    expect(power.up).toBeLessThan(30);
  }, 60000);
});

describe('an airboat', () => {
  it('floats, goes the way its propeller pushes, and turns with its rudder', () => {
    const w = world(airboatDoc()), hull = w.model.driven ?? w.leader!;
    expect(w.lacks).toEqual([]);
    w.controls.drive = 0;
    w.advance(2, 1e6);
    expect(tilt(w, hull)).toBeLessThan(6);
    expect(place(w, hull).z).toBeGreaterThan(-30);
    const from = { ...place(w, hull) };
    w.controls.drive = 1;
    w.advance(3, 1e6);
    expect(place(w, hull).y).toBeLessThan(from.y - 2500);
    const turned = () => { const q = w.segs[hull][0].rb.rotation(); return (2 * Math.atan2(q.z, q.w) * 180) / Math.PI; };
    const was = turned();
    w.controls.steer = 1;
    w.advance(0.8, 1e6);
    // to its right, seen from above that is clockwise
    expect(turned() - was).toBeLessThan(-15);
  }, 60000);
});
