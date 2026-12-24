/**
 * The places a design can be tried out in: the plain grid, water, a road, a
 * room of a house, hills, ice, the Moon and Mars. Each is told once, here, as
 * plain data: the shape and grip of its ground, what stands in it, its water,
 * its air. The physics makes its shapes from that and the 3D view draws the
 * same, so what a machine runs into is what is seen.
 *
 * Lengths in mm. Roads and hills are laid out at a scale that suits the
 * design, as a toy car would find a real road a plain. Rooms are life-size.
 */
import type { EnvironmentId, PhysicsSettings } from '../core/types';
import type { V3 } from './mass';

export interface EnvironmentInfo {
  id: EnvironmentId;
  name: string;
  /** "on water", for saying where. */
  where: string;
  /** What it is good for, in a few words. */
  about: string;
  /** kg/m³. */
  air: number;
  /** m/s², where it is not the Earth's. */
  gravity: number;
}

/** Air at sea level, 15 °C. */
export const AIR = 1.225;

export const ENVIRONMENTS: EnvironmentInfo[] = [
  { id: 'grid', where: 'on the plain grid', name: 'Grid', about: 'A plain, flat floor', air: AIR, gravity: 9.81 },
  { id: 'water', where: 'on water', name: 'Water', about: 'Things float, or sink', air: AIR, gravity: 9.81 },
  { id: 'road', where: 'on a road', name: 'Road', about: 'Asphalt, kerbs and a speed bump', air: AIR, gravity: 9.81 },
  { id: 'house', where: 'in a house', name: 'House', about: 'A living room with furniture', air: AIR, gravity: 9.81 },
  { id: 'hills', where: 'in the hills', name: 'Hills', about: 'Bumpy grass that goes up and down', air: AIR, gravity: 9.81 },
  { id: 'ice', where: 'on ice', name: 'Ice', about: 'A frozen lake with hardly any grip', air: 1.29, gravity: 9.81 },
  { id: 'moon', where: 'on the Moon', name: 'Moon', about: 'Craters, weak gravity and no air', air: 0, gravity: 1.62 },
  { id: 'mars', where: 'on Mars', name: 'Mars', about: 'Red dust, less gravity, very thin air', air: 0.02, gravity: 3.71 },
];

const byId = new Map(ENVIRONMENTS.map((e) => [e.id, e]));
export const environmentInfo = (id: string | undefined): EnvironmentInfo => byId.get((id ?? 'grid') as EnvironmentId) ?? ENVIRONMENTS[0];
export const isEnvironment = (id: string): id is EnvironmentId => byId.has(id as EnvironmentId);

/** Something that stands in an environment and does not move. */
export interface Prop {
  name: string;
  /** ball: round. hump: a low arch, `size` across, along and up. drum: a cylinder standing up. */
  shape: 'box' | 'drum' | 'ball' | 'hump';
  /** Its middle (a hump's: the middle of its flat underside). */
  at: V3;
  size: V3;
  /** Radians it is turned about the upright. */
  turn?: number;
  color: string;
  /** Only seen: things go through it (a rug, a window, a lamp's glow). */
  seen?: boolean;
  /** Which way it can be seen from: a wall is not in the way from outside the room. */
  inward?: V3;
  look?: 'wood' | 'glass' | 'light' | 'metal' | 'fabric';
}

export interface Environment {
  id: EnvironmentId;
  name: string;
  /** kg/m³. */
  air: number;
  /** Which way the wind blows, mm/s. */
  wind: V3;
  /** How large it is against the real thing. */
  scale: number;
  /** Radians the road is turned about the upright, so what drives goes along it. */
  heading: number;
  /** The middle of the design on the ground: where it is laid out around. */
  centre: [number, number];
  ground: {
    /** Height of flat ground, or null where there is none. */
    level: number | null;
    friction: number;
    restitution: number;
    /** The ground alone says how much grip there is (ice, loose dirt), however good the tyre. */
    slippery?: boolean;
    /** Height at a place, for ground that is not flat. */
    height?: (x: number, y: number) => number;
    /** mm between the points it is told at. */
    cell?: number;
  };
  /** Its water: the surface when still, and the bed. */
  water?: { level: number; bed: number; waves: Wave[] };
  props: Prop[];
  /** Goes on for ever along `heading`, the same again every so many mm. */
  repeat?: number;
  /** Walls round it: from, to, height. */
  room?: { lo: [number, number]; hi: [number, number]; height: number };
}

export interface Wave { dir: [number, number]; k: number; omega: number; amp: number; phase: number }

/** How high the water stands at a place and time. */
export function waterAt(env: Environment, x: number, y: number, t: number): number {
  const w = env.water!;
  let h = w.level;
  for (const s of w.waves) h += s.amp * Math.sin(s.k * (s.dir[0] * x + s.dir[1] * y) - s.omega * t + s.phase);
  return h;
}

/** Water rougher with the wind, in proportion to what floats on it. */
function wavesFor(wind: V3, size: number): Wave[] {
  const v = Math.hypot(wind[0], wind[1]) / 1000;
  if (v < 0.3) return [];
  const a = Math.atan2(wind[1], wind[0]), high = size * Math.min(0.06, 0.012 * (v / 4) ** 1.5);
  return ([[0, 2.6, 0.6, 0.4], [0.5, 1.7, 0.28, 2.1], [-0.7, 1.15, 0.12, 4.4]] as const).map(([off, long, share, phase]) => {
    const k = (2 * Math.PI) / (long * size);
    return { dir: [Math.cos(a + off), Math.sin(a + off)] as [number, number], k, omega: Math.sqrt(9810 * k), amp: high * share, phase };
  });
}

// ---------------------------------------------------------------- ground that is not flat

const smooth = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** The same number for the same place every time, 0 to 1. */
const chance = (x: number, y: number, n: number) => { const s = Math.sin(x * 127.1 + y * 311.7 + n * 74.7) * 43758.5453; return s - Math.floor(s); };

/** Rolling ground with small bumps on it, in mm at full size. */
function hilly(x: number, y: number): number {
  const m = 1000;
  return 420 * Math.sin(x / (5.1 * m) + 0.7) * Math.sin(y / (6.3 * m) - 0.4) + 240 * Math.sin((x + 0.6 * y) / (3.2 * m) + 1.9) + 60 * Math.sin((0.8 * x - y) / (1.15 * m)) + 26 * Math.sin((x + 1.7 * y) / 640) * Math.sin((1.4 * x - y) / 710);
}

/** Craters of all sizes, each a bowl with a raised rim, in mm at full size. */
function cratered(x: number, y: number, deep: number): number {
  let h = 70 * Math.sin(x / 2900 + 1.1) * Math.sin(y / 3400) + 18 * Math.sin((x + y) / 830);
  for (const [cell, most, seed] of [[9000, 3000, 1], [3600, 1050, 2], [1500, 420, 3]] as const) {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
      if (chance(i, j, seed) < 0.35) continue;
      const r = most * (0.45 + 0.55 * chance(i, j, seed + 10));
      const d = Math.hypot(x - (i + 0.2 + 0.6 * chance(i, j, seed + 20)) * cell, y - (j + 0.2 + 0.6 * chance(i, j, seed + 30)) * cell) / r;
      if (d >= 1.8) continue;
      const depth = r * 0.24 * deep;
      h += d < 1 ? -depth + (depth + 0.22 * depth) * d * d : 0.22 * depth * (1 - smooth(1, 1.8, d));
    }
  }
  return h;
}

// ---------------------------------------------------------------- the places

export interface Place {
  /** The design's box, mm. */
  lo: V3;
  hi: V3;
  /** From corner to corner. */
  size: number;
  /** Which way what drives goes, when anything does. */
  front?: V3;
}

const WIND: Record<NonNullable<PhysicsSettings['wind']>['to'], V3> = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0] };

export function buildEnvironment(set: PhysicsSettings, place: Place): Environment {
  const info = environmentInfo(set.environment);
  const air = set.air === false ? 0 : info.air;
  const wind = (air && set.wind ? WIND[set.wind.to].map((c) => c * set.wind!.speed * 1000) : [0, 0, 0]) as V3;
  const known = Number.isFinite(place.lo[0]);
  const lo = known ? place.lo : [0, 0, 0], hi = known ? place.hi : [0, 0, 0], size = Math.max(10, place.size);
  const centre: [number, number] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
  const wide = Math.max(hi[0] - lo[0], hi[1] - lo[1], 10);
  const base = { id: info.id, name: info.name, air, wind, heading: 0, centre, props: [] as Prop[], scale: 1 };
  const flat = { level: 0, friction: 0.6, restitution: 0.3 };

  if (info.id === 'grid') return { ...base, ground: { ...flat, level: set.floor ? 0 : null } };

  if (info.id === 'water') {
    const bed = -Math.max(2 * size, 300);
    return { ...base, ground: { level: bed, friction: 0.5, restitution: 0.05 }, water: { level: 0, bed, waves: wavesFor(wind, size) } };
  }

  if (info.id === 'ice') return { ...base, ground: { level: 0, friction: 0.03, restitution: 0.25, slippery: true } };

  if (info.id === 'hills' || info.id === 'moon' || info.id === 'mars') {
    const s = groundScale(size), near = 0.6 * wide + 250 * s, far = near + 4500 * s;
    const shape = info.id === 'hills' ? hilly : info.id === 'moon' ? (x: number, y: number) => cratered(x, y, 1) : (x: number, y: number) => cratered(x + 40000, y, 0.55) + 0.5 * hilly(x, y);
    const at = shape(centre[0] / s, centre[1] / s);
    // level where the design stands, so it starts on its feet
    const height = (x: number, y: number) => {
      const off = Math.hypot(x - centre[0], y - centre[1]);
      return off <= near ? 0 : s * (shape(x / s, y / s) - at) * smooth(near, far, off);
    };
    return { ...base, scale: s, ground: { level: 0, friction: info.id === 'hills' ? 0.55 : 0.6, restitution: 0.1, slippery: info.id === 'hills', height, cell: 340 * s } };
  }

  if (info.id === 'road') {
    const s = Math.max(groundScale(size), (1.5 * Math.min(hi[0] - lo[0], hi[1] - lo[1])) / 3500), along = place.front && Math.abs(place.front[0]) > Math.abs(place.front[1]);
    // the way it goes is "down the page" (−Y) for most, and to −X or +X for the rest
    const heading = !along ? (place.front && place.front[1] > 0 ? Math.PI : 0) : place.front![0] > 0 ? Math.PI / 2 : -Math.PI / 2;
    const c = Math.cos(heading), n = Math.sin(heading);
    const props: Prop[] = [], every = 60000 * s, far = 2;
    // u across the road (the other lane is at +u), v along it, from the middle of the design's lane
    const put = (name: string, shape: Prop['shape'], u: number, v: number, z: number, dims: V3, color: string, more: Partial<Prop> = {}) =>
      props.push({ name, shape, at: [centre[0] + s * (u * c - v * n), centre[1] + s * (u * n + v * c), s * z], size: dims.map((d) => d * s) as V3, turn: heading, color, ...more });
    const long = (2 * far + 1) * 60000;
    for (const [side, edge] of [[-1, -1750], [1, 5250]] as const) {
      put('Kerb', 'box', edge + side * 65, 0, 60, [130, long, 120], '#b9b6ae');
      put('Pavement', 'box', edge + side * (130 + 900), 0, 55, [1800, long, 110], '#a19e97');
      put('Grass', 'box', edge + side * (1930 + 6000), 0, 50, [12000, long, 100], '#6f8d52');
    }
    for (let k = -far; k <= far; k++) {
      const v = k * 60000;
      put('Speed bump', 'hump', 1750, v - 22000, 0, [6600, 900, 65], '#3b3c3f');
      for (const [side, u] of [[-1, -1750 - 420], [1, 5250 + 420]] as const) for (const w of side < 0 ? [-9000, 21000] : [6000, -24000]) {
        put('Lamp post', 'drum', u, v + w, 2600, [130, 130, 5000], '#565c62', { look: 'metal' });
        put('Lamp arm', 'box', u - side * 520, v + w, 5060, [1200, 90, 70], '#565c62', { look: 'metal', seen: true });
        put('Lamp', 'box', u - side * 1040, v + w, 5010, [420, 170, 60], '#f3efe2', { look: 'light', seen: true });
      }
      for (const [u, w, h] of [[-5200, -15000, 5200], [-6400, 6000, 4300], [-4900, 26000, 5600], [8900, -4000, 4800], [10300, 13000, 5900], [8600, -27000, 4500]] as const) {
        put('Tree trunk', 'drum', u, v + w, 0.22 * h + 100, [0.06 * h, 0.06 * h, 0.44 * h], '#6d5641', { look: 'wood' });
        put('Tree', 'ball', u, v + w, 0.68 * h + 100, [0.62 * h, 0.58 * h, 0.72 * h], '#587a45', { seen: true });
      }
    }
    return { ...base, scale: s, heading, repeat: every, ground: { level: 0, friction: 0.85, restitution: 0.2 }, props };
  }

  // ---- a room, life-size unless the design needs a larger one
  const s = Math.max(1, (2 * (hi[0] - lo[0])) / 5200, (2 * (hi[1] - lo[1])) / 4600, (1.35 * (hi[2] - Math.min(0, lo[2]))) / 2500);
  const W = 2600, D = 2300, H = 2500;
  const props: Prop[] = [];
  const put = (name: string, shape: Prop['shape'], x: number, y: number, z: number, dims: V3, color: string, more: Partial<Prop> = {}) =>
    props.push({ name, shape, at: [centre[0] + s * x, centre[1] + s * y, s * z], size: dims.map((d) => d * s) as V3, color, ...more });
  const T = 60;
  put('Wall', 'box', 0, D + T, H / 2, [2 * W + 4 * T, 2 * T, H], '#e9e4da', { inward: [0, -1, 0] });
  put('Wall', 'box', 0, -D - T, H / 2, [2 * W + 4 * T, 2 * T, H], '#e9e4da', { inward: [0, 1, 0] });
  put('Wall', 'box', -W - T, 0, H / 2, [2 * T, 2 * D, H], '#dfe3dd', { inward: [1, 0, 0] });
  put('Wall', 'box', W + T, 0, H / 2, [2 * T, 2 * D, H], '#dfe3dd', { inward: [-1, 0, 0] });
  put('Ceiling', 'box', 0, 0, H + T, [2 * W, 2 * D, 2 * T], '#f4f2ec', { inward: [0, 0, -1] });
  for (const [x, y, w, d, i] of [[0, D - 8, 2 * W, 16, [0, -1, 0]], [0, -D + 8, 2 * W, 16, [0, 1, 0]], [-W + 8, 0, 16, 2 * D, [1, 0, 0]], [W - 8, 0, 16, 2 * D, [-1, 0, 0]]] as [number, number, number, number, V3][]) put('Skirting board', 'box', x, y, 50, [w, d, 100], '#f6f4ef', { inward: i });
  // the sofa, along the far wall
  const cloth = '#5d7687';
  put('Sofa', 'box', -300, D - 470, 250, [1950, 840, 300], cloth, { look: 'fabric' });
  put('Sofa back', 'box', -300, D - 170, 590, [1950, 240, 460], cloth, { look: 'fabric' });
  for (const k of [-1, 1]) {
    put('Sofa arm', 'box', -300 + k * 885, D - 470, 470, [180, 840, 260], cloth, { look: 'fabric' });
    put('Sofa cushion', 'box', -300 + k * 395, D - 545, 460, [780, 640, 120], '#6c8798', { look: 'fabric' });
    for (const y of [-840, -120]) put('Sofa foot', 'drum', -300 + k * 880, D + y, 50, [50, 50, 100], '#4a3a2c', { look: 'wood' });
  }
  // a coffee table by its side of the room, where the middle stays free
  const tx = W - 620, ty = 150;
  put('Coffee table', 'box', tx, ty, 405, [620, 1050, 30], '#a9794c', { look: 'wood' });
  for (const i of [-1, 1]) for (const j of [-1, 1]) put('Table leg', 'box', tx + i * 270, ty + j * 480, 195, [45, 45, 390], '#8f6540', { look: 'wood' });
  put('Book', 'box', tx - 90, ty + 210, 433, [150, 215, 26], '#b4483a', { turn: 0.3 });
  put('Mug', 'drum', tx + 130, ty - 180, 466, [82, 82, 92], '#f2f0ea');
  // a bookshelf against the left wall
  const bx = -W + 165, by = -250;
  for (const k of [-1, 1]) put('Bookshelf side', 'box', bx, by + k * 440, 900, [290, 24, 1800], '#b98d5f', { look: 'wood' });
  put('Bookshelf back', 'box', bx - 139, by, 900, [12, 856, 1800], '#a67c51', { look: 'wood' });
  for (let i = 0; i < 6; i++) put('Shelf', 'box', bx, by, 30 + i * 349, [290, 856, 22], '#b98d5f', { look: 'wood' });
  const spines = ['#b4483a', '#3f6b8a', '#d9a441', '#4f7a5b', '#7a5b86', '#d8d3c6', '#2f4858'];
  for (let i = 0; i < 5; i++) {
    let y = by - 410;
    for (let k = 0; k < 14 && y < by + 230 - 110 * (i % 3); k++) {
      const thick = 26 + 26 * chance(i, k, 5), tall = 200 + 95 * chance(i, k, 6);
      put('Book', 'box', bx - 20, y + thick / 2, 41 + i * 349 + tall / 2, [180, thick - 2, tall], spines[(i * 3 + k) % spines.length], { seen: true });
      y += thick;
    }
  }
  // a lamp and a plant in the corners
  put('Lamp foot', 'drum', W - 320, D - 330, 15, [300, 300, 30], '#3a3f45', { look: 'metal' });
  put('Lamp pole', 'drum', W - 320, D - 330, 740, [28, 28, 1430], '#3a3f45', { look: 'metal' });
  put('Lampshade', 'drum', W - 320, D - 330, 1580, [380, 380, 270], '#f6e7c4', { look: 'light' });
  put('Plant pot', 'drum', -W + 340, D - 360, 150, [320, 320, 300], '#c9774f');
  put('Plant', 'ball', -W + 340, D - 360, 700, [620, 620, 860], '#4c7a4a', { seen: true });
  // seen only: a window, a door, a picture and a rug
  put('Window frame', 'box', 600, D - 6, 1500, [1500, 40, 1150], '#ffffff', { seen: true, inward: [0, -1, 0] });
  put('Window', 'box', 600, D - 12, 1500, [1400, 40, 1050], '#bfe0f2', { seen: true, look: 'glass', inward: [0, -1, 0] });
  put('Window bar', 'box', 600, D - 16, 1500, [45, 40, 1050], '#ffffff', { seen: true, inward: [0, -1, 0] });
  put('Picture', 'box', -900, D - 8, 1550, [620, 30, 460], '#c98f5a', { seen: true, inward: [0, -1, 0] });
  put('Picture', 'box', -900, D - 12, 1550, [540, 34, 380], '#e8d9bf', { seen: true, inward: [0, -1, 0] });
  put('Door', 'box', W - 10, -1350, 1015, [40, 850, 2030], '#cfc6b6', { seen: true, look: 'wood', inward: [-1, 0, 0] });
  put('Door handle', 'box', W - 45, -1680, 1000, [50, 120, 22], '#9aa0a6', { seen: true, look: 'metal', inward: [-1, 0, 0] });
  put('Rug', 'box', -300, D - 1370, 3, [2100, 900, 6], '#dcd6c8', { seen: true, look: 'fabric' });
  // nothing stands where the design does
  const pad = 40;
  const free = props.filter((p) => p.inward || p.seen || [0, 1, 2].some((k) => p.at[k] - p.size[k] / 2 > hi[k] + pad || p.at[k] + p.size[k] / 2 < lo[k] - pad));
  return {
    ...base, scale: s, ground: { level: 0, friction: 0.45, restitution: 0.35 }, props: free,
    room: { lo: [centre[0] - s * W, centre[1] - s * D], hi: [centre[0] + s * W, centre[1] + s * D], height: s * H },
  };
}

/** Life-size for what a person could ride, smaller for toys, larger for giants. */
function groundScale(size: number): number {
  return size < 1100 ? Math.max(0.01, size / 1100) : Math.max(1, size / 9000);
}
