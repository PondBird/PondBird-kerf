/** Circuit parts as 3D objects: their coloured pieces, and the ones that light up, turn or show writing while running. */
import {
  BoxGeometry, CanvasTexture, Color, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SphereGeometry, SRGBColorSpace,
  type BufferGeometry, type Material, type Object3D,
} from 'three';
import type { PartLive } from '../../circuit/devices';
import type { Solid } from '../../circuit/types';

const shared = new Map<string, MeshStandardMaterial>();
const material = (s: Solid): MeshStandardMaterial => {
  const make = () => new MeshStandardMaterial({ color: new Color(s.c), metalness: s.m ? 0.85 : 0.05, roughness: s.m ? 0.35 : 0.6, ...(s.o ? { transparent: true, opacity: s.o } : {}) });
  if (s.live) return make();
  const key = `${s.c}|${s.m ?? 0}|${s.o ?? 1}`;
  return shared.get(key) ?? shared.set(key, make()).get(key)!;
};
const cylinders = new Map<string, CylinderGeometry>(), cube = new BoxGeometry(1, 1, 1), ballShape = new SphereGeometry(0.5, 20, 14);
function cylinder(d: number, d2: number, h: number): CylinderGeometry {
  const key = `${d}|${d2}|${h}`;
  let g = cylinders.get(key);
  // drawn standing up from 0
  if (!g) { g = new CylinderGeometry(d2 / 2, d / 2, h, d > 12 ? 40 : d > 2 ? 24 : 10); g.rotateX(Math.PI / 2); g.translate(0, 0, h / 2); cylinders.set(key, g); }
  return g;
}

/** Writing on a part, painted on a canvas the size of the space it has. */
function writing(s: Solid): { mesh: Mesh; paint: (live?: PartLive) => void } {
  const [w, h] = s.s!, k = Math.min(24, 512 / w), canvas = document.createElement('canvas');
  canvas.width = Math.max(8, Math.round(w * k)); canvas.height = Math.max(8, Math.round(h * k));
  const tex = new CanvasTexture(canvas); tex.colorSpace = SRGBColorSpace; tex.anisotropy = 4;
  const mesh = new Mesh(new PlaneGeometry(w, h), s.live ? new MeshBasicMaterial({ map: tex, transparent: true }) : new MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.7 }));
  if (s.ax === 'y') mesh.rotation.x = Math.PI / 2;
  let shown = '\n';
  const paint = (live?: PartLive) => {
    const say = live?.bitmap ?? live?.text ?? s.text ?? '', id = (live?.bitmap ? 'b' : 't') + say;
    if (id === shown) return;
    shown = id;
    const g = canvas.getContext('2d')!, [W, H] = [canvas.width, canvas.height];
    g.clearRect(0, 0, W, H); g.fillStyle = s.c;
    if (live?.bitmap) {
      const n = Math.floor(live.bitmap.length / 64), dw = W / 128, dh = H / 64;
      for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) if (parseInt(live.bitmap[y * n + (x >> 2)] ?? '0', 16) & (8 >> (x & 3))) g.fillRect(x * dw, y * dh, dw + 0.4, dh + 0.4);
    } else if (say) {
      const lines = say.split('\n'), lcd = s.live === 'screen' && lines.length > 1 && w / h > 3, size = lcd ? H * 0.42 : Math.min(H / lines.length, (W / Math.max(...lines.map((l) => l.length), 1)) * 1.65) * 0.9;
      g.textBaseline = 'middle'; g.font = `600 ${size}px ${lcd ? 'ui-monospace, monospace' : "'IBM Plex Sans', system-ui, sans-serif"}`;
      if (lcd) { const cw = W / 16; g.textAlign = 'center'; lines.slice(0, 2).forEach((l, i) => [...l].slice(0, 16).forEach((q, x) => g.fillText(q, (x + 0.5) * cw, (i + 0.5) * (H / 2)))); }
      else { g.textAlign = 'center'; lines.forEach((l, i) => g.fillText(l, W / 2, H / 2 + (i - (lines.length - 1) / 2) * size * 1.05, W * 0.98)); }
    }
    tex.needsUpdate = true;
  };
  paint();
  return { mesh, paint };
}

export interface Built {
  group: Group;
  /** Shows what the part is doing: lights, angles, writing. `set` is where its knobs and buttons are. */
  show(live: PartLive | undefined, set: Record<string, number>): void;
  dispose(): void;
}

/** Pieces that turn together about the middle of the first of them. */
const TURNS = new Set(['shaft', 'shaft-x', 'horn', 'knob', 'stick', 'shaft0', 'shaft8', 'lever']);

export function buildPart(solids: Solid[]): Built {
  const group = new Group(), own: (BufferGeometry | Material)[] = [], pivots = new Map<string, Group>(), lit = new Map<string, Mesh[]>(), moved = new Map<string, Object3D[]>(), screens: ((l?: PartLive) => void)[] = [];
  for (const s of solids) {
    let mesh: Mesh;
    if (s.k === 't') { const w = writing(s); mesh = w.mesh; mesh.position.set(...s.at); mesh.renderOrder = 2; own.push(mesh.geometry, mesh.material as Material); if (s.live === 'screen') screens.push(w.paint); } else {
      const mat = material(s); if (s.live) own.push(mat);
      if (s.k === 'b') { mesh = new Mesh(cube, mat); mesh.scale.set(s.s![0], s.s![1], s.s![2]); mesh.position.set(s.at[0], s.at[1], s.at[2] + s.s![2] / 2); }
      else if (s.k === 's') { mesh = new Mesh(ballShape, mat); mesh.scale.setScalar(s.d!); mesh.position.set(...s.at); }
      else {
        const h = Math.abs(s.h!) || 0.01; mesh = new Mesh(cylinder(s.d!, s.d2 ?? s.d!, h), mat); mesh.position.set(...s.at);
        if (s.ax === 'x') mesh.rotation.y = (s.h! < 0 ? -1 : 1) * (Math.PI / 2); else if (s.ax === 'y') mesh.rotation.x = (s.h! < 0 ? 1 : -1) * (Math.PI / 2);
      }
      mesh.castShadow = !s.o || s.o > 0.6; mesh.receiveShadow = true;
    }
    mesh.userData.live = s.live;
    if (s.live) (lit.get(s.live) ?? lit.set(s.live, []).get(s.live)!).push(mesh);
    if (s.live && TURNS.has(s.live)) {
      let p = pivots.get(s.live);
      if (!p) { p = new Group(); const at = mesh.position; p.position.set(at.x, at.y, s.live === 'lever' ? s.at[2] : s.live === 'stick' ? 0 : at.z); if (s.live === 'lever') p.position.x -= s.s![0] / 2; pivots.set(s.live, p); group.add(p); }
      mesh.position.sub(p.position); p.add(mesh);
    } else {
      group.add(mesh);
      if (s.live) (moved.get(s.live) ?? moved.set(s.live, []).get(s.live)!).push(mesh);
    }
  }
  const home = new Map<Object3D, number[]>();
  for (const l of moved.values()) for (const m of l) home.set(m, m.position.toArray());
  const shift = (name: string, x: number, z: number) => { for (const m of moved.get(name) ?? []) { const [a, , c] = home.get(m)!; m.position.x = a + x; m.position.z = c + z; } };
  const show = (live: PartLive | undefined, set: Record<string, number>) => {
    for (const [name, meshes] of lit) {
      const g = live?.glow?.[name];
      for (const m of meshes) { const mat = m.material as MeshStandardMaterial; if (!mat.emissive) continue; if (g && g.a > 0.004) { mat.emissive.set(g.c); mat.emissiveIntensity = 0.25 + 2.2 * g.a; } else if (mat.emissiveIntensity) { mat.emissive.set('#000'); mat.emissiveIntensity = 0; } }
    }
    for (const p of screens) p(live ?? {});
    const spin = live?.shaft ?? 0, at = (k: string) => pivots.get(k);
    at('shaft')?.rotation.set(0, 0, spin); at('shaft0')?.rotation.set(0, 0, spin); at('shaft8')?.rotation.set(0, 0, spin); at('shaft-x')?.rotation.set(spin, 0, 0);
    at('horn')?.rotation.set(0, 0, ((live?.angle ?? 90) * Math.PI) / 180);
    at('knob')?.rotation.set(0, 0, set.turn !== undefined ? (Math.abs(set.turn) > 100 || set.pressed !== undefined ? -set.turn * 0.31 : ((50 - set.turn) / 100) * 4.7) : 0);
    at('stick')?.rotation.set(-((set.y ?? 0) / 100) * 0.35, ((set.x ?? 0) / 100) * 0.35, 0);
    at('lever')?.rotation.set(0, set.pressed ? 0.12 : 0, 0);
    shift('cap', 0, set.pressed ? -0.7 : 0); shift('slide', set.to ? 2 : 0, 0); shift('rod', live?.on ? -8 : 0, 0);
  };
  return { group, show, dispose: () => own.forEach((o) => { const map = (o as MeshBasicMaterial).map; map?.dispose(); o.dispose(); }) };
}
