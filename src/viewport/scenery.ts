/**
 * The places Simulate can be set in, drawn: sky, ground, water, a road and a
 * furnished room. Everything solid is where the physics has it. The grid is
 * the plain ground and has nothing of its own here.
 */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DoubleSide, Fog, Group, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, OrthographicCamera, PlaneGeometry, Quaternion, RepeatWrapping, ShaderMaterial, SRGBColorSpace, Vector2, Vector3, Vector4, type PerspectiveCamera, type Scene,
} from 'three';
import type { EnvironmentId } from '../core/types';
import type { Environment, Prop } from '../physics/environments';

type Surface = 'grass' | 'asphalt' | 'ice' | 'dust' | 'wood' | 'sand';

interface Look {
  /** Nothing overhead: a room is looked into from outside. */
  sky?: { horizon: string; top: string; clouds?: number; stars?: boolean };
  ground: Surface;
  tint: string;
  /** How far one tile of the ground's picture goes, mm at full size. */
  tile: number;
  rough: number;
  /** Strength of the sun and of the light from all round, against the workshop's. */
  sun: number;
  around: number;
  /** How far can be seen, mm at full size. */
  sight: number;
}

const LOOKS: Record<Exclude<EnvironmentId, 'grid'>, Look> = {
  water: { sky: { horizon: '#dbe7ec', top: '#7badcf', clouds: 0.75 }, ground: 'sand', tint: '#8c8468', tile: 900, rough: 1, sun: 1.15, around: 1, sight: 140000 },
  road: { sky: { horizon: '#e4eaea', top: '#86b3d6', clouds: 0.7 }, ground: 'grass', tint: '#7f9c5f', tile: 2600, rough: 1, sun: 1.2, around: 0.95, sight: 110000 },
  hills: { sky: { horizon: '#e6ebe3', top: '#86b4d4', clouds: 0.7 }, ground: 'grass', tint: '#7f9e5a', tile: 3000, rough: 1, sun: 1.25, around: 0.9, sight: 95000 },
  ice: { sky: { horizon: '#eef3f5', top: '#a9c6d8', clouds: 0.9 }, ground: 'ice', tint: '#a9cbd9', tile: 2600, rough: 0.5, sun: 1, around: 0.95, sight: 110000 },
  moon: { sky: { horizon: '#050507', top: '#000000', stars: true }, ground: 'dust', tint: '#a3a19c', tile: 1500, rough: 1, sun: 1.9, around: 0.32, sight: 110000 },
  mars: { sky: { horizon: '#dcb48d', top: '#b98f6b' }, ground: 'dust', tint: '#b9714a', tile: 1700, rough: 1, sun: 1.1, around: 0.85, sight: 95000 },
  house: { ground: 'wood', tint: '#c79a68', tile: 1500, rough: 0.55, sun: 0.9, around: 1.05, sight: 60000 },
};

// ---------------------------------------------------------------- pictures of the ground

const pictures = new Map<Surface, CanvasTexture>();

/** A square of ground that joins up with itself on every side. */
function picture(kind: Surface): CanvasTexture {
  const had = pictures.get(kind);
  if (had) return had;
  const N = 512, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d')!;
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const grey = (v: number, a = 1) => `rgba(${v},${v},${v},${a})`;
  // drawn again across the edges, so nothing is cut off there
  const wrapped = (x: number, y: number, r: number, draw: (x: number, y: number) => void) => {
    for (const dx of x < r ? [0, N] : x > N - r ? [0, -N] : [0]) for (const dy of y < r ? [0, N] : y > N - r ? [0, -N] : [0]) draw(x + dx, y + dy);
  };
  const blotches = (n: number, r0: number, r1: number, lo: number, hi: number, a: number) => {
    for (let i = 0; i < n; i++) {
      const r = r0 + (r1 - r0) * rnd(), v = Math.round(lo + (hi - lo) * rnd());
      wrapped(rnd() * N, rnd() * N, r, (x, y) => {
        const f = g.createRadialGradient(x, y, 0, x, y, r);
        f.addColorStop(0, grey(v, a)); f.addColorStop(1, grey(v, 0));
        g.fillStyle = f; g.fillRect(x - r, y - r, 2 * r, 2 * r);
      });
    }
  };
  const specks = (n: number, lo: number, hi: number, size: number, a: number) => {
    for (let i = 0; i < n; i++) { g.fillStyle = grey(Math.round(lo + (hi - lo) * rnd()), a); const s = size * (0.5 + rnd()); wrapped(rnd() * N, rnd() * N, s, (x, y) => g.fillRect(x, y, s, s)); }
  };
  g.fillStyle = grey(215); g.fillRect(0, 0, N, N);
  if (kind === 'grass') {
    blotches(70, 40, 130, 150, 255, 0.35);
    for (let i = 0; i < 9000; i++) {
      const v = Math.round(130 + 125 * rnd()), a = -Math.PI / 2 + (rnd() - 0.5) * 1.6, l = 4 + 7 * rnd();
      g.strokeStyle = grey(v, 0.5); g.lineWidth = 1.1;
      wrapped(rnd() * N, rnd() * N, 12, (x, y) => { g.beginPath(); g.moveTo(x, y); g.lineTo(x + l * Math.cos(a), y + l * Math.sin(a)); g.stroke(); });
    }
  } else if (kind === 'asphalt') {
    blotches(40, 50, 140, 175, 250, 0.3);
    specks(16000, 130, 255, 1.7, 0.4);
  } else if (kind === 'ice') {
    g.fillStyle = grey(196); g.fillRect(0, 0, N, N);
    blotches(46, 50, 170, 150, 235, 0.4);
    for (let i = 0; i < 26; i++) {
      let x = rnd() * N, y = rnd() * N, a = rnd() * 7;
      g.strokeStyle = grey(255, i % 3 ? 0.8 : 0.95); g.lineWidth = i % 3 ? 0.8 + rnd() : 2.4 + rnd();
      for (let k = 0; k < (i % 3 ? 9 : 22); k++) {
        const nx = x + 14 * Math.cos(a), ny = y + 14 * Math.sin(a), px = x, py = y;
        for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) { g.beginPath(); g.moveTo(px + dx, py + dy); g.lineTo(nx + dx, ny + dy); g.stroke(); }
        x = nx; y = ny; a += (rnd() - 0.5) * (rnd() < 0.12 ? 2.4 : 0.3);
      }
    }
  } else if (kind === 'wood') {
    const rows = 8, h = N / rows;
    for (let r = 0; r < rows; r++) {
      const cuts = [((r * 0.37) % 1) * N, (((r * 0.37 + 0.5) % 1)) * N].sort((a, b) => a - b);
      for (const [a, b] of [[cuts[0], cuts[1]], [cuts[1], cuts[0] + N]]) {
        const v = Math.round(195 + 55 * rnd());
        for (const dx of [0, -N]) {
          g.fillStyle = grey(v); g.fillRect(a + dx, r * h, b - a, h);
        }
        for (let i = 0; i < 26; i++) {
          const y = r * h + 2 + rnd() * (h - 4), x = a + rnd() * (b - a), l = Math.min(b - x, 30 + 150 * rnd());
          for (const dx of [0, -N]) { g.fillStyle = grey(v - 38, 0.28); g.fillRect(x + dx, y, l, 1.2); }
        }
        for (const dx of [0, -N]) { g.fillStyle = grey(95, 0.7); g.fillRect(a + dx, r * h, 1.6, h); }
      }
      g.fillStyle = grey(95, 0.7); g.fillRect(0, r * h, N, 1.6);
    }
  } else {
    blotches(80, 25, 110, 150, 255, 0.35);
    specks(kind === 'sand' ? 14000 : 9000, 120, 255, 1.6, 0.35);
    if (kind === 'dust') for (let i = 0; i < 60; i++) {
      const s = 2 + 4 * rnd();
      wrapped(rnd() * N, rnd() * N, 2 * s, (x, y) => { g.fillStyle = grey(110, 0.6); g.beginPath(); g.arc(x + s * 0.4, y + s * 0.4, s, 0, 7); g.fill(); g.fillStyle = grey(235, 0.9); g.beginPath(); g.arc(x, y, s * 0.85, 0, 7); g.fill(); });
    }
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 8;
  pictures.set(kind, t);
  return t;
}

/** Ground laid by where it is, however its mesh moves; seen from afar its picture does not repeat in rows. */
function groundMaterial(kind: Surface, tint: string, tile: number, rough: number, about: [number, number] = [0, 0], turn = 0): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ map: picture(kind), color: tint, roughness: rough, metalness: 0, side: DoubleSide });
  const far = kind === 'wood' ? 0 : kind === 'ice' ? 0.3 : 0.55;
  m.onBeforeCompile = (s) => {
    s.uniforms.laid = { value: new Vector4(about[0], about[1], Math.cos(turn) / tile, Math.sin(turn) / tile) };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform vec4 laid;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n{ vec2 at = (modelMatrix * vec4(position, 1.0)).xy - laid.xy; vMapUv = vec2(at.x * laid.z + at.y * laid.w, at.y * laid.z - at.x * laid.w); }');
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `vec3 near = texture2D(map, vMapUv).rgb, wide = texture2D(map, vMapUv * 0.137 + 0.31).rgb;\ndiffuseColor.rgb *= mix(near, wide, ${far.toFixed(2)});`);
  };
  m.customProgramCacheKey = () => `ground${far}`;
  return m;
}

// ---------------------------------------------------------------- sky

const SKY_V = /* glsl */ `
varying vec2 at;
void main() { at = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }`;
const SKY_F = /* glsl */ `
varying vec2 at;
uniform mat4 back;
uniform vec3 eye;
uniform float flatView;
uniform vec3 horizon;
uniform vec3 top;
uniform float clouds;
uniform float stars;
uniform vec3 sun;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
void main() {
  vec4 p = back * vec4(at, 1.0, 1.0);
  vec3 d = flatView > 0.5 ? normalize(vec3(at.x, 1.0, 0.25 + 0.35 * at.y)) : normalize(p.xyz / p.w - eye);
  float up = max(d.z, 0.0);
  vec3 c = mix(horizon, top, pow(smoothstep(0.0, 0.75, up), 0.6));
  if (clouds > 0.0 && d.z > 0.015) {
    vec2 q = d.xy / (d.z + 0.12) * 1.3;
    float n = 0.5 * noise(q) + 0.27 * noise(q * 2.1 + 7.0) + 0.15 * noise(q * 4.3 + 3.0) + 0.08 * noise(q * 8.9);
    c = mix(c, vec3(1.0), clouds * smoothstep(0.5, 0.78, n) * smoothstep(0.015, 0.2, d.z) * 0.85);
  }
  if (stars > 0.5) {
    vec3 a = abs(d);
    vec2 q = a.z > a.x && a.z > a.y ? d.xy / a.z : a.x > a.y ? d.yz / a.x + 7.0 : d.xz / a.y + 13.0;
    q *= 60.0;
    vec2 i = floor(q);
    float h = hash(i);
    if (h > 0.93) { vec2 o = vec2(hash(i + 3.1), hash(i + 9.7)) * 0.6 + 0.2; c += vec3(smoothstep(0.09 + 0.06 * hash(i + 5.0), 0.0, length(fract(q) - o)) * (0.35 + 0.65 * hash(i + 1.0))); }
    float s = dot(d, sun);
    c += vec3(1.0, 0.97, 0.9) * (smoothstep(0.9993, 0.9996, s) + 0.25 * pow(max(s, 0.0), 900.0));
  } else c = mix(c, vec3(1.0, 0.985, 0.94), 0.5 * pow(max(dot(d, sun), 0.0), 60.0));
  gl_FragColor = vec4(c, 1.0);
}`;

/** A colour as the screen shows it, for shaders that write it straight out. */
const shown = (hex: string) => { const c = new Color(hex).getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace); return new Vector3(c.r, c.g, c.b); };

// ---------------------------------------------------------------- water

const WATER_V = /* glsl */ `
uniform vec4 waves[3];
uniform float phases[3];
uniform float time;
varying vec3 at;
varying vec2 tilt;
varying float depthOf;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  tilt = vec2(0.0);
  for (int i = 0; i < 3; i++) {
    // xy: the way it runs times its fineness; z: its speed; w: its height
    float a = dot(waves[i].xy, w.xy) - waves[i].z * time + phases[i];
    w.z += waves[i].w * sin(a);
    tilt += waves[i].w * cos(a) * waves[i].xy;
  }
  at = w.xyz;
  vec4 v = viewMatrix * w;
  depthOf = -v.z;
  gl_Position = projectionMatrix * v;
}`;
const WATER_F = /* glsl */ `
varying vec3 at;
varying vec2 tilt;
varying float depthOf;
uniform float time;
uniform float ripple;
uniform float rough;
uniform vec3 horizon;
uniform vec3 top;
uniform vec3 deep;
uniform vec3 shallow;
uniform vec3 sun;
uniform vec3 eye;
uniform vec3 look;
uniform float flatView;
uniform vec2 haze;
vec2 slope(vec2 p) {
  vec2 s = vec2(0.0);
  float a = 0.6;
  for (int i = 0; i < 5; i++) {
    vec2 d = vec2(cos(a), sin(a));
    float k = 1.0 + 0.62 * float(i);
    s += d * cos(k * dot(d, p) - time * (1.3 + 0.35 * float(i)) + 1.7 * float(i));
    a += 2.17;
  }
  return s;
}
void main() {
  vec2 p = at.xy / ripple;
  // ripples too fine to be seen from here are left out, or they would sparkle
  float px = max(length(dFdx(p)), length(dFdy(p)));
  float fine = 1.0 - smoothstep(0.35, 1.6, px);
  vec2 s = tilt + rough * (0.045 * fine * slope(p) + 0.03 * (1.0 - smoothstep(1.5, 7.0, px)) * slope(p * 0.23 + 4.0));
  vec3 n = normalize(vec3(-s, 1.0));
  vec3 v = flatView > 0.5 ? -look : normalize(eye - at);
  if (v.z < 0.0) n = -n;
  float c = clamp(dot(n, v), 0.0, 1.0);
  float shine = 0.03 + 0.97 * pow(1.0 - c, 5.0);
  vec3 r = reflect(-v, n);
  vec3 sky = mix(horizon, top, pow(smoothstep(0.0, 0.75, max(r.z, 0.0)), 0.6));
  vec3 body = mix(deep, shallow, clamp(0.45 + 2.2 * dot(s, sun.xy) + 0.25 * c, 0.0, 1.0));
  vec3 col = mix(body, sky, shine) + vec3(1.0, 0.97, 0.88) * 0.8 * pow(max(dot(r, sun), 0.0), 220.0);
  float far = flatView > 0.5 ? 0.0 : smoothstep(haze.x, haze.y, depthOf);
  gl_FragColor = vec4(mix(col, horizon, far), max(far, mix(0.72, 1.0, shine)));
}`;

// ---------------------------------------------------------------- meshes

/** Steps out from the middle, in whole cells: even near it, wider and wider further off. */
function steps(even: number, reach: number): number[] {
  const out = [0];
  for (let k = 1, d = 1; k < reach; k += d) { out.push(k); if (k >= even) d = Math.max(1, Math.round(k * 0.12)); }
  out.push(reach);
  return [...out.slice(1).reverse().map((v) => -v), ...out];
}

/** A sheet on those steps, `cell` mm each. */
function sheet(at: number[], cell: number): BufferGeometry {
  const n = at.length, P = new Float32Array(3 * n * n), I: number[] = [];
  for (let i = 0, o = 0; i < n; i++) for (let j = 0; j < n; j++) { P[o++] = at[i] * cell; P[o++] = at[j] * cell; P[o++] = 0; }
  // split the same way as the ground things roll on
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) { const a = i * n + j, b = a + n; I.push(a, b, b + 1, a, b + 1, a + 1); }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(P, 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(2 * n * n), 2));
  g.setIndex(I);
  return g;
}

/** A speed bump: a low arch across the road, 1 × 1 × 1. */
function hump(): BufferGeometry {
  const P: number[] = [], I: number[] = [], n = 14;
  for (let i = 0; i <= n; i++) { const a = -0.5 + i / n, z = Math.cos(a * Math.PI) ** 2; for (const x of [-0.5, 0.5]) P.push(x, a, z); }
  for (let i = 0; i < n; i++) { const a = 2 * i; I.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(P), 3));
  g.setIndex(I);
  g.computeVertexNormals();
  return g;
}

/** A leafy ball, uneven like one, 1 across. */
function leaves(): BufferGeometry {
  const g = new IcosahedronGeometry(0.5, 2), p = g.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 1 + 0.13 * Math.sin(9 * x + 4) * Math.sin(8 * y - 1) + 0.09 * Math.sin(15 * z + 6 * x);
    p.setXYZ(i, x * k, y * k, z * k);
  }
  g.computeVertexNormals();
  return g;
}

const SHAPES: Record<Prop['shape'], () => BufferGeometry> = {
  box: () => new BoxGeometry(1, 1, 1),
  drum: () => new CylinderGeometry(0.5, 0.5, 1, 28).rotateX(Math.PI / 2),
  ball: leaves,
  hump,
};

const HEIGHT_CELLS = 34;

/** The lights a place changes the strength of, as the workshop has them. */
export interface Lights { sun: { intensity: number }; around: { intensity: number }[] }

export class Scenery {
  readonly root = new Group();
  private env: Environment | null = null;
  private look: Look | null = null;
  private sky: Mesh<PlaneGeometry, ShaderMaterial> | null = null;
  private water: Mesh<BufferGeometry, ShaderMaterial> | null = null;
  private ground: Mesh<BufferGeometry, MeshStandardMaterial> | null = null;
  private land: { mesh: Mesh<BufferGeometry, MeshStandardMaterial>; at: number[]; x: number; y: number; known: Map<number, number> } | null = null;
  /** What stands along the road, moved with whatever drives on it. */
  private along = new Group();
  private walls: { mesh: Mesh; at: Vector3; inward: Vector3 }[] = [];
  private fog = new Fog('#ffffff', 1, 2);
  private readonly was: number[];
  private sunWas: number;
  private toSun = new Vector3(120, -160, 300).normalize();
  /** How far can be seen, mm. */
  private sight = 1;

  constructor(private scene: Scene, private lights: Lights) {
    this.was = lights.around.map((l) => l.intensity);
    this.sunWas = lights.sun.intensity;
    this.root.add(this.along);
    scene.add(this.root);
  }

  /** Whether there is a place drawn, instead of the plain grid. */
  get on(): boolean {
    return !!this.env;
  }

  /** Whether it has a sky of its own. */
  get outdoors(): boolean {
    return !!this.sky;
  }

  /** Draws a place; `size` is the design's, mm. */
  show(env: Environment | null, size = 100) {
    this.clear();
    if (!env || env.id === 'grid') return;
    this.env = env;
    const look = LOOKS[env.id], s = env.scale, open = env.id === 'water' || env.id === 'ice';
    this.look = look;
    this.sight = Math.max(look.sight * s, 45 * size);
    this.lights.sun.intensity = this.sunWas * look.sun;
    this.lights.around.forEach((l, i) => { l.intensity = this.was[i] * look.around; });
    if (look.sky) {
      this.sky = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
        vertexShader: SKY_V, fragmentShader: SKY_F, depthTest: false, depthWrite: false, toneMapped: false,
        uniforms: {
          back: { value: new Matrix4() }, eye: { value: new Vector3() }, flatView: { value: 0 }, horizon: { value: shown(look.sky.horizon) }, top: { value: shown(look.sky.top) },
          clouds: { value: look.sky.clouds ?? 0 }, stars: { value: look.sky.stars ? 1 : 0 }, sun: { value: this.toSun },
        },
      }));
      this.sky.frustumCulled = false;
      this.sky.renderOrder = -10;
      this.root.add(this.sky);
      this.fog.color.set(look.sky.horizon);
    }
    // toys sail on ripples their own size
    const tile = open ? look.tile * Math.min(1, Math.max(0.05, size / 1100)) : look.tile * s;
    if (env.room) {
      const { lo, hi } = env.room, floor = new Mesh(new PlaneGeometry(hi[0] - lo[0], hi[1] - lo[1]), groundMaterial(look.ground, look.tint, tile, look.rough, [lo[0], lo[1]]));
      floor.position.set((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, 0);
      floor.receiveShadow = true;
      this.root.add(floor);
    } else if (env.ground.height) {
      const cell = env.ground.cell!, at = steps(HEIGHT_CELLS, Math.ceil(this.sight / cell)), g = sheet(at, cell);
      g.setAttribute('normal', new BufferAttribute(new Float32Array(3 * at.length * at.length), 3));
      const mesh = new Mesh(g, groundMaterial(look.ground, look.tint, tile, look.rough));
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.root.add(mesh);
      this.land = { mesh, at, x: NaN, y: NaN, known: new Map() };
      this.lay(env.centre[0], env.centre[1]);
    } else {
      this.ground = new Mesh(new PlaneGeometry(1, 1), groundMaterial(look.ground, look.tint, tile, look.rough, env.centre, env.heading));
      this.ground.receiveShadow = true;
      this.ground.frustumCulled = false;
      this.root.add(this.ground);
    }
    if (env.water) this.fill(env, look, size);
    if (env.id === 'road') this.pave(env);
    this.furnish(env);
  }

  private fill(env: Environment, look: Look, size: number) {
    const w = env.water!, get = (i: number) => w.waves[i];
    const cell = 0.12 * size;
    this.water = new Mesh(sheet(steps(40, Math.ceil(this.sight / cell)), cell), new ShaderMaterial({
      vertexShader: WATER_V, fragmentShader: WATER_F, transparent: true, depthWrite: false, side: DoubleSide, toneMapped: false,
      uniforms: {
        waves: { value: [0, 1, 2].map((i) => { const q = get(i); return q ? new Vector4(q.k * q.dir[0], q.k * q.dir[1], q.omega, q.amp) : new Vector4(); }) },
        phases: { value: [0, 1, 2].map((i) => get(i)?.phase ?? 0) },
        time: { value: 0 }, ripple: { value: Math.max(2, 0.035 * Math.min(size, 6000)) }, rough: { value: 0.75 + Math.min(1.2, Math.hypot(env.wind[0], env.wind[1]) / 9000) },
        horizon: { value: shown(look.sky!.horizon) }, top: { value: shown(look.sky!.top) }, deep: { value: shown('#1d5a72') }, shallow: { value: shown('#4b96a6') },
        sun: { value: this.toSun }, eye: { value: new Vector3() }, look: { value: new Vector3() }, flatView: { value: 0 }, haze: { value: new Vector2() },
      },
    }));
    this.water.position.z = w.level;
    this.water.frustumCulled = false;
    this.water.renderOrder = 3;
    this.root.add(this.water);
  }

  /** Asphalt with its lines, between the kerbs. */
  private pave(env: Environment) {
    const s = env.scale, long = 5 * 60000 * s, road = new Group();
    const strip = (u: number, w: number, z: number, m: MeshStandardMaterial, from = -long / 2, to = long / 2) => {
      const q = new Mesh(new PlaneGeometry(w * s, to - from), m);
      q.position.set(u * s, (from + to) / 2, z * s);
      q.receiveShadow = true;
      road.add(q);
    };
    strip(1750, 7000, 1, groundMaterial('asphalt', '#5d6064', 1500 * s, 0.95, env.centre, env.heading));
    const paint = new MeshStandardMaterial({ color: '#e9e6dc', roughness: 0.8 });
    for (const u of [-1750 + 260, 5250 - 260]) strip(u, 110, 3, paint);
    const dashes = new InstancedMesh(new PlaneGeometry(120 * s, 2700 * s), paint, 50), m = new Matrix4();
    for (let i = 0; i < 50; i++) dashes.setMatrixAt(i, m.makeTranslation(1750 * s, (i - 24.5) * 6000 * s, 3 * s));
    dashes.receiveShadow = true;
    dashes.frustumCulled = false;
    road.add(dashes);
    road.position.set(env.centre[0], env.centre[1], 0);
    road.rotation.z = env.heading;
    this.along.add(road);
  }

  private furnish(env: Environment) {
    const sets = new Map<string, Prop[]>();
    for (const p of env.props) { const k = `${p.shape}/${p.look ?? ''}/${p.inward ?? ''}/${p.inward ? p.name + p.at : ''}`; sets.set(k, [...(sets.get(k) ?? []), p]); }
    const m = new Matrix4(), q = new Quaternion(), up = new Vector3(0, 0, 1), c = new Color();
    for (const list of sets.values()) {
      const { shape, look, inward } = list[0];
      const mat = new MeshStandardMaterial({
        roughness: look === 'metal' ? 0.45 : look === 'glass' ? 0.1 : look === 'wood' ? 0.65 : 0.92, metalness: look === 'metal' ? 0.4 : 0,
        ...(look === 'light' ? { emissive: '#fff1cf', emissiveIntensity: 0.55 } : {}), ...(look === 'glass' ? { emissive: '#bfe0f2', emissiveIntensity: 0.35 } : {}),
        flatShading: shape === 'ball',
      });
      const mesh = new InstancedMesh(SHAPES[shape](), mat, list.length);
      list.forEach((p, i) => {
        mesh.setMatrixAt(i, m.compose(new Vector3(...p.at), q.setFromAxisAngle(up, p.turn ?? 0), new Vector3(...p.size)));
        mesh.setColorAt(i, c.set(p.color));
      });
      mesh.receiveShadow = true;
      // walls and the ceiling let the light in, as they are looked past
      mesh.castShadow = !inward && look !== 'light';
      mesh.frustumCulled = false;
      this.along.add(mesh);
      if (inward) this.walls.push({ mesh, at: new Vector3(...list[0].at), inward: new Vector3(...inward) });
    }
  }

  /** Lays uneven ground round a place, on the points the physics takes it from. */
  private lay(x: number, y: number) {
    const L = this.land!, g = this.env!.ground, c = g.cell!, cx = Math.round(x / c), cy = Math.round(y / c);
    if (Math.abs(cx - L.x) < 7 && Math.abs(cy - L.y) < 7) return;
    L.x = cx; L.y = cy;
    if (L.known.size > 60000) L.known.clear();
    const height = (i: number, j: number) => {
      const k = (i + 100000) * 262144 + (j + 100000);
      let h = L.known.get(k);
      if (h === undefined) { h = g.height!(i * c, j * c); L.known.set(k, h); }
      return h;
    };
    const pos = L.mesh.geometry.getAttribute('position') as BufferAttribute, nor = L.mesh.geometry.getAttribute('normal') as BufferAttribute, n = L.at.length;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) pos.setZ(i * n + j, height(cx + L.at[i], cy + L.at[j]));
    const v = new Vector3(), z = (i: number, j: number) => pos.getZ(i * n + j);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), d = Math.max(0, j - 1), e = Math.min(n - 1, j + 1);
      v.set(-(z(b, j) - z(a, j)) / ((L.at[b] - L.at[a]) * c), -(z(i, e) - z(i, d)) / ((L.at[e] - L.at[d]) * c), 1).normalize();
      nor.setXYZ(i * n + j, v.x, v.y, v.z);
    }
    pos.needsUpdate = nor.needsUpdate = true;
    L.mesh.position.set(cx * c, cy * c, 0);
  }

  /** Keeps it round what is looked at, for this picture. Returns how far must be seen, mm. */
  update(camera: PerspectiveCamera | OrthographicCamera, target: Vector3, time: number, road: [number, number]): number {
    const env = this.env;
    if (!env || !this.look || !this.root.visible) { this.scene.fog = null; return 0; }
    camera.updateMatrixWorld();
    const flat = camera instanceof OrthographicCamera, off = camera.position.distanceTo(target);
    const sight = Math.max(this.sight, flat ? 0 : 9 * off), high = Math.abs(camera.position.z);
    if (this.sky) {
      const u = this.sky.material.uniforms;
      (u.back.value as Matrix4).copy(camera.projectionMatrixInverse).premultiply(camera.matrixWorld);
      (u.eye.value as Vector3).copy(camera.position);
      u.flatView.value = flat ? 1 : 0;
      this.fog.near = 0.3 * sight; this.fog.far = 0.97 * sight + high;
    }
    // there is no air on the Moon to blur what is far off
    this.scene.fog = this.sky && !flat && env.id !== 'moon' ? this.fog : null;
    if (this.ground) { this.ground.position.set(target.x, target.y, (env.water?.bed ?? 0) - (env.id === 'road' ? 2 * env.scale : 0)); this.ground.scale.set(2 * sight, 2 * sight, 1); }
    if (this.land) this.lay(target.x, target.y);
    if (this.water) {
      const u = this.water.material.uniforms;
      u.time.value = time;
      (u.eye.value as Vector3).copy(camera.position);
      camera.getWorldDirection(u.look.value as Vector3);
      u.flatView.value = flat ? 1 : 0;
      (u.haze.value as Vector2).set(this.fog.near, this.fog.far);
      this.water.position.set(target.x, target.y, env.water!.level);
    }
    this.along.position.set(road[0], road[1], 0);
    const v = new Vector3();
    if (flat) camera.getWorldDirection(v).negate();
    for (const w of this.walls) w.mesh.visible = (flat ? v : v.subVectors(camera.position, w.at)).dot(w.inward) > 0;
    return sight + high;
  }

  /** Takes it away for a picture of the design alone; returns what puts it back. */
  forPicture(): () => void {
    if (!this.env) return () => {};
    const fog = this.scene.fog;
    this.root.visible = false;
    this.scene.fog = null;
    this.light(1, 1);
    return () => { this.root.visible = true; this.scene.fog = fog; this.light(this.look!.sun, this.look!.around); };
  }

  private light(sun: number, around: number) {
    this.lights.sun.intensity = this.sunWas * sun;
    this.lights.around.forEach((l, i) => { l.intensity = this.was[i] * around; });
  }

  private clear() {
    const drop = (o: Mesh) => { o.geometry.dispose(); (o.material as MeshStandardMaterial).dispose(); };
    this.root.traverse((o) => { if (o instanceof Mesh) drop(o); if (o instanceof InstancedMesh) o.dispose(); });
    this.root.clear();
    this.along.clear();
    this.along.position.set(0, 0, 0);
    this.root.add(this.along);
    this.walls = [];
    this.sky = this.water = this.ground = this.land = null;
    this.env = this.look = null;
    this.scene.fog = null;
    this.light(1, 1);
  }
}
