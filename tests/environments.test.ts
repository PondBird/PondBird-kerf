import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel, GeometryEngine } from '../src/core/kernel';
import { addPart, createDoc } from '../src/core/doc';
import { buildPhysicsModel, DEFAULT_PHYSICS } from '../src/physics/model';
import { buildEnvironment, ENVIRONMENTS, waterAt } from '../src/physics/environments';
import { loadRapier, PhysicsWorld, type Rapier } from '../src/physics/world';
import { TEMPLATES } from '../src/templates';
import type { Doc, EnvironmentId, PhysicsSettings } from '../src/core/types';

let R: Rapier;
beforeAll(async () => {
  await initKernel();
  R = await loadRapier();
});

function world(doc: Doc, set: Partial<PhysicsSettings> = {}) {
  doc.physics = { ...DEFAULT_PHYSICS, ...doc.physics, ...set };
  return new PhysicsWorld(R, buildPhysicsModel(doc, new GeometryEngine()));
}

function block(material: string, at: [number, number, number], size = 100, shape: 'box' | 'sphere' = 'box') {
  const doc = createDoc();
  addPart(doc, { shape, name: 'Block', params: shape === 'sphere' ? { diameter: size } : { width: size, depth: size, height: size }, material, position: at });
  return doc;
}

const at = (w: PhysicsWorld, body = 0) => w.segs[body][0].rb.translation();
const starter = (id: string) => TEMPLATES.find((t) => t.id === id)!.build();

describe('places to simulate in', () => {
  it('stands on a flat grid with nothing in the way when no place is chosen', () => {
    const env = buildEnvironment(DEFAULT_PHYSICS, { lo: [-50, -50, 0], hi: [50, 50, 100], size: 170 });
    expect(env).toMatchObject({ id: 'grid', props: [], wind: [0, 0, 0], air: 1.225, ground: { level: 0 } });
    expect(env.water).toBeUndefined();
    expect(buildEnvironment({ ...DEFAULT_PHYSICS, floor: false }, { lo: [0, 0, 0], hi: [1, 1, 1], size: 2 }).ground.level).toBeNull();
  });

  it('knows each place by a name of its own, with its air and gravity', () => {
    expect(new Set(ENVIRONMENTS.map((e) => e.name)).size).toBe(ENVIRONMENTS.length);
    expect(ENVIRONMENTS.find((e) => e.id === 'moon')).toMatchObject({ air: 0, gravity: 1.62 });
  });

  it('leaves the middle of the room free for the design', () => {
    const box = { lo: [-300, -300, 0], hi: [300, 300, 400] } as const;
    const env = buildEnvironment({ ...DEFAULT_PHYSICS, environment: 'house' }, { lo: [...box.lo], hi: [...box.hi], size: 940 });
    expect(env.props.length).toBeGreaterThan(50);
    for (const p of env.props) if (!p.seen && !p.inward) expect([0, 1, 2].some((k) => p.at[k] - p.size[k] / 2 > box.hi[k] || p.at[k] + p.size[k] / 2 < box.lo[k]), p.name).toBe(true);
  });

  it('floats wood at its own depth, and lets steel sink to the bottom', () => {
    // oak weighs 0.75 of water, so a cube of it goes three quarters under
    const oak = world(block('oak', [0, 0, 60]), { environment: 'water' });
    oak.advance(8, 1e6);
    expect(at(oak).z).toBeGreaterThan(-45);
    expect(at(oak).z).toBeLessThan(-5);
    const steel = world(block('steel_1018', [0, 0, 60]), { environment: 'water' });
    steel.advance(8, 1e6);
    expect(at(steel).z - 50).toBeCloseTo(steel.model.env.water!.bed, -1);
  });

  it('makes waves only when the wind blows', () => {
    const place = { lo: [-50, -50, 0], hi: [50, 50, 100], size: 170 } as { lo: [number, number, number]; hi: [number, number, number]; size: number };
    const calm = buildEnvironment({ ...DEFAULT_PHYSICS, environment: 'water' }, place);
    const blown = buildEnvironment({ ...DEFAULT_PHYSICS, environment: 'water', wind: { speed: 8, to: '+x' } }, place);
    expect(calm.water!.waves).toHaveLength(0);
    const heights = [0, 40, 80, 120, 160].map((x) => waterAt(blown, x, 0, 0));
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.5);
  });

  it('slides far on ice and stops soon on a road', () => {
    const far = (environment: EnvironmentId) => {
      const doc = block('steel_1018', [0, 0, 50]);
      const id = doc.order[0];
      const w = world(doc, { environment, bodies: { [id]: { launch: { speed: 1500, dir: '-y' } } } });
      w.advance(3, 1e6);
      return Math.abs(at(w).y);
    };
    const ice = far('ice'), road = far('road');
    expect(road).toBeLessThan(500);
    expect(ice).toBeGreaterThan(4 * road);
  });

  it('rolls a car over hills, and stops it at the wall of a room', () => {
    const drive = (environment: EnvironmentId, seconds: number) => {
      const w = world(starter('model-car'), { environment });
      w.controls.drive = 1;
      const from = { ...at(w, w.model.driven!) };
      w.advance(seconds, 1e6);
      const p = at(w, w.model.driven!);
      return { w, go: Math.hypot(p.x - from.x, p.y - from.y), up: p.z - from.z, p };
    };
    const hills = drive('hills', 5);
    expect(hills.go).toBeGreaterThan(2500);
    const room = drive('house', 6);
    // it would have gone 6 m, but the wall is nearer than that
    expect(room.p.y).toBeGreaterThan(room.w.model.env.room!.lo[1]);
    expect(room.go).toBeLessThan(2600);
  });

  it('makes no difference to the plain grid whether a place was ever chosen', () => {
    const run = (set: Partial<PhysicsSettings>) => { const w = world(block('oak', [0, 0, 300]), set); w.advance(1, 1e6); return at(w).z; };
    expect(run({ environment: 'grid' })).toBe(run({}));
  });
});

describe('air', () => {
  const fall = (doc: Doc, set: Partial<PhysicsSettings> = {}, seconds = 10) => {
    const w = world(doc, set);
    w.advance(seconds, 1e6);
    return -w.segs[0][0].rb.linvel().z;
  };

  it('holds a light ball to its falling speed, and lets a heavy one go on', () => {
    const foam = fall(block('eva_foam', [0, 0, 200000], 50, 'sphere')), steel = fall(block('steel_1018', [0, 0, 700000], 50, 'sphere'), {}, 5);
    // √(2 m g / ρ A C), C about 0.47 for a ball
    const w = world(block('eva_foam', [0, 0, 0], 50, 'sphere')), m = w.model.bodies[0].mass.mass;
    const ends = Math.sqrt((2 * m * 9.81) / (1.225 * Math.PI * 0.025 ** 2 * 0.47)) * 1000;
    expect(foam).toBeGreaterThan(0.8 * ends);
    expect(foam).toBeLessThan(1.25 * ends);
    expect(steel).toBeGreaterThan(40000);
  });

  it('is not there on the Moon, or when it is taken away', () => {
    const doc = () => block('eva_foam', [0, 0, 200000], 50, 'sphere');
    for (const [set, g] of [[{ environment: 'moon', gravity: 1.62 }, 1620], [{ air: false }, 9810]] as const) {
      const v = fall(doc(), set, 5);
      expect(v).toBeGreaterThan(0.97 * 5 * g);
      expect(v).toBeLessThan(1.01 * 5 * g);
    }
  });

  it('blows light things along when there is a wind', () => {
    const w = world(block('eva_foam', [0, 0, 20000], 50, 'sphere'), { wind: { speed: 5, to: '-x' } });
    w.advance(1.5, 1e6);
    expect(at(w).x).toBeLessThan(-1000);
    expect(Math.abs(at(w).y)).toBeLessThan(100);
  });
});
