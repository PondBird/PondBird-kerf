/**
 * The view cube, top right of the 3D view. Click a face for a flat 2D view
 * straight at it, with a grid for drawing and measuring (with a part selected,
 * the grid goes on that face of the part); an edge or a corner to look from
 * between them in 3D; or drag the cube to turn the view. The house goes to the Home view; right-click sets Home to the view
 * you have now.
 */
import { Matrix4, Vector3, type Camera } from 'three';
import type { App } from '../app';
import type { GridView } from '../core/workplane';
import { storage } from '../storage';
import { ICONS } from './icons';
import { h, openMenuAt, svgIcon } from './dom';

const SIZE = 84;
const HOME_KEY = 'kerf.view.home';
const ISO: [number, number, number] = [1, -1.15, 0.85];

interface Face { name: GridView; label: string; n: Vector3; u: Vector3; v: Vector3 }

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FACES: Face[] = [
  { name: 'top', label: 'TOP', n: V(0, 0, 1), u: V(1, 0, 0), v: V(0, 1, 0) },
  { name: 'bottom', label: 'BOTTOM', n: V(0, 0, -1), u: V(1, 0, 0), v: V(0, -1, 0) },
  { name: 'front', label: 'FRONT', n: V(0, -1, 0), u: V(1, 0, 0), v: V(0, 0, 1) },
  { name: 'back', label: 'BACK', n: V(0, 1, 0), u: V(-1, 0, 0), v: V(0, 0, 1) },
  { name: 'right', label: 'RIGHT', n: V(1, 0, 0), u: V(0, 1, 0), v: V(0, 0, 1) },
  { name: 'left', label: 'LEFT', n: V(-1, 0, 0), u: V(0, -1, 0), v: V(0, 0, 1) },
];

/** The face a direction looks straight at, if it is one. */
function faceOf(d: Vector3): GridView | null {
  const f = FACES.find((x) => x.n.dot(d) > 0.999);
  return f ? f.name : null;
}

function describe(d: Vector3): string {
  const parts: string[] = [];
  if (d.z > 0.5) parts.push('top'); else if (d.z < -0.5) parts.push('bottom');
  if (d.y < -0.5) parts.push('front'); else if (d.y > 0.5) parts.push('back');
  if (d.x > 0.5) parts.push('right'); else if (d.x < -0.5) parts.push('left');
  return parts.join(', ');
}

export function homeDirection(): Vector3 {
  try {
    const v = JSON.parse(storage.get(HOME_KEY) ?? 'null');
    if (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)) return new Vector3(...v).normalize();
  } catch { /* the default */ }
  return new Vector3(...ISO).normalize();
}

export function goHome(app: App) {
  app.hideGrid();
  app.viewport.lookFrom(homeDirection(), true, app.viewport.sceneBounds());
}

/** The view a cube turns and follows. */
export interface CubeView {
  readonly camera: Camera; readonly isOrtho: boolean; readonly view2d: GridView | null;
  /** What a click on a face gives, after the face's name. */
  readonly flat: string;
  showGrid(face: GridView): void; hideGrid(): void; lookFrom(dir: Vector3): void; orbitBy(azimuth: number, elevation: number): void;
  viewDirection(): Vector3; setProjection(ortho: boolean): void; fitAll(): void; goHome(): void;
  /** The view the house goes to; null for the usual one. */
  setHome(dir: Vector3 | null): void;
}

export const designCube = (app: App): CubeView => ({
  get camera() { return app.viewport.camera; }, get isOrtho() { return app.viewport.isOrtho; }, get view2d() { return app.view2d; }, flat: 'flat, with a grid',
  showGrid: (face) => app.showGrid(face), hideGrid: () => app.hideGrid(), lookFrom: (dir) => app.viewport.lookFrom(dir), orbitBy: (a, e) => app.viewport.orbitBy(a, e),
  viewDirection: () => app.viewport.viewDirection(), setProjection(ortho) { app.viewport.setProjection(ortho); app.emit(); }, fitAll: () => app.viewport.fitAll(), goHome: () => goHome(app),
  setHome(dir) { storage.set(HOME_KEY, JSON.stringify(dir ? dir.toArray() : ISO)); },
});

export function createViewCube(app: CubeView) {
  const faces: { el: HTMLElement; f: Face }[] = [];
  const cube = h('div', { class: 'vc-cube' });
  for (const f of FACES) {
    const zones: HTMLElement[] = [];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      const dir = f.n.clone().addScaledVector(f.u, i - 1).addScaledVector(f.v, 1 - j).normalize();
      const kind = i === 1 && j === 1 ? 'face' : i === 1 || j === 1 ? 'edge' : 'corner';
      zones.push(h('div', {
        class: `vc-zone ${kind}`,
        title: kind === 'face' ? `${f.label[0]}${f.label.slice(1).toLowerCase()} view: ${app.flat}` : `Look from the ${describe(dir)}`,
        dataset: { dir: dir.toArray().map((x) => x.toFixed(4)).join(',') },
      }, kind === 'face' ? h('span', { class: 'vc-label' }, f.label) : null));
    }
    const el = h('div', { class: 'vc-face', dataset: { face: f.name } }, zones);
    faces.push({ el, f });
    cube.append(el);
  }
  const homeBtn = h('button', { class: 'vc-home', type: 'button', title: 'Home view (right-click the cube to change it)', 'aria-label': 'Home view', onclick: () => app.goHome() }, svgIcon(ICONS.home, 15));
  // in a flat 2D view only one face shows: arrows step to the faces around it
  const stepTo = (dx: number, dy: number): Face => {
    const q = app.camera.quaternion;
    const want = new Vector3(1, 0, 0).applyQuaternion(q).multiplyScalar(dx).addScaledVector(new Vector3(0, 1, 0).applyQuaternion(q), dy);
    return FACES.reduce((a, b) => (b.n.dot(want) > a.n.dot(want) ? b : a));
  };
  const arrows = ([['up', 0, 1], ['down', 0, -1], ['left', -1, 0], ['right', 1, 0]] as const).map(([side, dx, dy]) => {
    const b = h('button', {
      class: `vc-step ${side}`, type: 'button',
      onclick: () => app.showGrid(stepTo(dx, dy).name),
    }, svgIcon(ICONS.chevron, 14));
    return { b, dx, dy };
  });
  const steps = h('div', { class: 'vc-steps', hidden: true }, arrows.map((a) => a.b));
  const el = h('div', { class: 'viewcube', role: 'group', 'aria-label': 'View cube' }, h('div', { class: 'vc-scene' }, cube), steps, homeBtn);

  const look = (dir: Vector3) => {
    const name = faceOf(dir);
    if (name) {
      app.showGrid(name);
      return;
    }
    app.hideGrid();
    app.lookFrom(dir);
  };

  // a click looks from that face, edge or corner; a drag turns the view
  let drag: { x: number; y: number; moved: boolean; id: number } | null = null;
  cube.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId };
    cube.setPointerCapture(e.pointerId);
  });
  cube.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) {
      const z = (e.target as HTMLElement).closest('.vc-zone');
      for (const x of cube.querySelectorAll('.vc-zone.hot')) if (x !== z) x.classList.remove('hot');
      z?.classList.add('hot');
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    // turning the view leaves a flat 2D view
    if (!drag.moved) app.hideGrid();
    drag.moved = true;
    drag.x = e.clientX;
    drag.y = e.clientY;
    app.orbitBy(-dx * 0.012, dy * 0.012);
  });
  cube.addEventListener('pointerleave', () => { for (const x of cube.querySelectorAll('.vc-zone.hot')) x.classList.remove('hot'); });
  cube.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = null;
    if (moved) return;
    const under = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.vc-zone');
    if (!under?.dataset.dir) return;
    look(new Vector3(...under.dataset.dir.split(',').map(Number)));
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMenuAt(e.clientX, e.clientY, [
      { label: 'Go Home', hint: 'Home', action: () => app.goHome() },
      { label: 'Set current view as Home', action: () => app.setHome(app.viewDirection()) },
      { label: 'Reset Home', action: () => { app.setHome(null); app.goHome(); } },
      'sep',
      { label: 'Perspective', checked: !app.isOrtho, action: () => app.setProjection(false) },
      { label: 'Orthographic', checked: app.isOrtho, action: () => app.setProjection(true) },
      'sep',
      { label: 'Fit all', hint: 'Shift+F', action: () => app.fitAll() },
    ]);
  });

  // follow the camera
  const R = new Matrix4(), A = new Matrix4(), C = new Matrix4().makeScale(1, -1, 1), T = new Matrix4(), M = new Matrix4();
  const half = SIZE / 2;
  let last = '';
  const update = () => {
    const cam = app.camera;
    R.extractRotation(cam.matrixWorldInverse);
    const key = `${R.elements.map((x) => x.toFixed(4)).join(',')}${app.view2d ?? ''}`;
    if (key === last) return;
    last = key;
    steps.hidden = !app.view2d;
    if (app.view2d) {
      for (const a of arrows) {
        const f = stepTo(a.dx, a.dy);
        const name = `${f.label[0]}${f.label.slice(1).toLowerCase()} view`;
        a.b.title = name;
        a.b.setAttribute('aria-label', name);
      }
    }
    T.makeTranslation(half, half, 0);
    for (const { el: fe, f } of faces) {
      const mv = f.v.clone().negate();
      A.makeBasis(f.u, mv, f.n).setPosition(f.n.clone().multiplyScalar(half).addScaledVector(f.u, -half).addScaledVector(f.v, half));
      M.copy(T).multiply(C).multiply(R).multiply(A);
      fe.style.transform = `matrix3d(${M.elements.map((x) => x.toFixed(5)).join(',')})`;
      // only the faces turned towards you; the cube is convex, so they never overlap
      fe.style.visibility = f.n.clone().applyMatrix4(R).z > 0.02 ? '' : 'hidden';
    }
  };
  return { el, update };
}
