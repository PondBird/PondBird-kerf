/**
 * A camera that is moved the way the Design view's is: drag to turn, right-drag
 * to slide, scroll to zoom, glide to a face, edge or corner of the view cube,
 * and flat views straight at a face. The circuit's 3D view is worked with it.
 */
import { Box3, MathUtils, MOUSE, OrthographicCamera, PerspectiveCamera, Vector3, type Quaternion } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { GridView } from '../core/workplane';

export const reducedMotion = () => !!globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export const FACE_DIRS: Record<GridView, [number, number, number]> = { top: [0, 0, 1], bottom: [0, 0, -1], front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0] };

/** Turns the way from what is looked at to the camera: round the world's up, and up or down to just short of it. Radians. */
export function turnAbout(off: Vector3, azimuth: number, elevation: number, facing: Quaternion): Vector3 {
  const out = off.clone().applyAxisAngle(new Vector3(0, 0, 1), azimuth), el = Math.asin(MathUtils.clamp(out.z / out.length(), -1, 1));
  const next = MathUtils.clamp(el + elevation, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02), right = new Vector3().crossVectors(out, new Vector3(0, 0, 1));
  if (right.lengthSq() < 1e-9) right.set(1, 0, 0).applyQuaternion(facing);
  return out.applyAxisAngle(right.normalize(), next - el);
}

export const glide = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

/** How tall what the flat camera sees is at zoom 1, mm. */
const TALL = 500;
interface Pose { position: Vector3; target: Vector3; up: Vector3; zoom: number }

export class ViewCamera {
  readonly persp = new PerspectiveCamera(32, 1, 1, 6000);
  readonly ortho = new OrthographicCamera(-TALL / 2, TALL / 2, TALL / 2, -TALL / 2, 1, 20000);
  camera: PerspectiveCamera | OrthographicCamera = this.persp;
  readonly controls: OrbitControls;
  /** The face looked straight at in a flat view, which slides and zooms but does not turn. */
  view2d: GridView | null = null;
  /** What a left-drag does. */
  navMode: 'orbit' | 'pan' | 'zoom' = 'orbit';
  private before = false;
  /** The share of the height a fitted view may fill, which leaves the bar along the bottom clear. */
  private high = 0.78;
  private tween: { from: Pose; to: Pose; t0: number } | null = null;

  /** `el`: what is dragged on. `changed`: called when another picture is needed. */
  constructor(el: HTMLElement | null, private changed: () => void) {
    this.persp.up.set(0, 0, 1); this.ortho.up.set(0, 0, 1); this.persp.position.set(60, -260, 230);
    this.controls = new OrbitControls(this.camera, el);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.12; this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', changed);
    this.controls.addEventListener('start', () => { this.tween = null; });
  }

  get isOrtho() { return this.camera === this.ortho; }
  get target() { return this.controls.target; }
  /** How tall what is seen is where the camera looks, mm. */
  get seen() { return this.isOrtho ? TALL / this.ortho.zoom : 2 * this.persp.position.distanceTo(this.target) * Math.tan(MathUtils.degToRad(this.persp.fov / 2)); }
  viewDirection() { return this.camera.position.clone().sub(this.target).normalize(); }

  resize(w: number, h: number) {
    this.high = MathUtils.clamp(1 - 108 / h, 0.5, 0.86);
    this.persp.aspect = w / h; this.ortho.right = (TALL * w) / h / 2; this.ortho.left = -this.ortho.right;
    this.persp.updateProjectionMatrix(); this.ortho.updateProjectionMatrix(); this.changed();
  }

  /** Moves on by a frame. True while there is more to come. `reach`: how far must be seen past what is looked at, mm. */
  update(reach: number): boolean {
    if (this.tween) {
      const { from, to, t0 } = this.tween, k = Math.min(1, (performance.now() - t0) / 380), e = glide(k);
      this.camera.position.lerpVectors(from.position, to.position, e); this.target.lerpVectors(from.target, to.target, e); this.camera.up.lerpVectors(from.up, to.up, e).normalize();
      if (this.isOrtho) { this.ortho.zoom = from.zoom * (to.zoom / from.zoom) ** e; this.ortho.updateProjectionMatrix(); }
      if (k >= 1) this.tween = null;
    }
    const moving = this.controls.update() || !!this.tween, d = this.persp.position.distanceTo(this.target), near = MathUtils.clamp(d / 60, 0.1, 50), far = d + 2 * reach;
    if (!this.isOrtho && (Math.abs(near - this.persp.near) > near * 0.02 || far > this.persp.far || far < this.persp.far / 2)) { this.persp.near = near; this.persp.far = far * 1.2; this.persp.updateProjectionMatrix(); }
    return moving;
  }

  /** As near as shows every corner of a box from a direction, with room for the bar along the bottom. */
  private frame(dir: Vector3, box: Box3): Pose {
    const away = dir.clone().normalize(), flat = Math.abs(away.z) > 0.99, target = box.getCenter(new Vector3()), t = Math.tan(MathUtils.degToRad(this.persp.fov / 2)), aspect = this.persp.aspect;
    const up = flat ? new Vector3(0, Math.sign(away.z), 0) : new Vector3(0, 0, 1), right = up.clone().cross(away).normalize(), high = away.clone().cross(right);
    let tall = 8, dist = 8 / t / 2;
    for (let i = 0; i < 8; i++) {
      const v = new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(target), half = Math.max(Math.abs(v.dot(right)) / aspect / 0.9, Math.abs(v.dot(high)) / this.high);
      tall = Math.max(tall, 2 * half); dist = Math.max(dist, v.dot(away) + half / t);
    }
    return { position: target.clone().addScaledVector(away, this.isOrtho ? 5000 : dist), target, up, zoom: TALL / tall };
  }

  /** Looks at a box from a direction: a face, edge or corner of the view cube. */
  lookFrom(dir: Vector3, box: Box3, animate = true) {
    const to = this.frame(dir, box);
    this.tween = { from: { position: this.camera.position.clone(), target: this.target.clone(), up: this.camera.up.clone(), zoom: this.ortho.zoom }, to, t0: animate && !reducedMotion() ? performance.now() : -1e9 };
    if (this.tween.t0 < 0) this.update(1000);
    this.changed();
  }

  /** Turns the view about what it looks at. Radians. */
  orbitBy(azimuth: number, elevation: number) {
    this.tween = null;
    const off = turnAbout(this.camera.position.clone().sub(this.target), azimuth, elevation, this.camera.quaternion);
    this.camera.position.copy(this.target).add(off); this.camera.up.set(0, 0, 1); this.controls.update(); this.changed();
  }

  setProjection(ortho: boolean) {
    if (ortho === this.isOrtho) return;
    const from = this.camera, dir = this.viewDirection(), seen = this.seen; this.tween = null;
    this.camera = ortho ? this.ortho : this.persp; this.camera.up.copy(from.up);
    if (ortho) this.ortho.zoom = TALL / seen;
    this.camera.position.copy(this.target).addScaledVector(dir, ortho ? 5000 : seen / (2 * Math.tan(MathUtils.degToRad(this.persp.fov / 2))));
    this.camera.updateProjectionMatrix(); this.controls.object = this.camera; this.controls.update(); this.changed();
  }

  /** A flat view straight at a face. */
  showFace(face: GridView, box: Box3) {
    if (!this.view2d) this.before = this.isOrtho;
    this.view2d = face; this.setProjection(true); this.setNavMode(this.navMode); this.lookFrom(new Vector3(...FACE_DIRS[face]), box);
  }
  /** Back from a flat view to one that turns. */
  leaveFace() {
    if (!this.view2d) return;
    this.view2d = null; this.tween = null; this.camera.up.set(0, 0, 1); this.setProjection(this.before); this.setNavMode(this.navMode); this.controls.update(); this.changed();
  }

  /** What a left-drag does: turn (the usual), slide or zoom. In a flat view it slides instead of turning. */
  setNavMode(mode: 'orbit' | 'pan' | 'zoom') {
    this.navMode = mode; this.controls.enableRotate = !this.view2d;
    this.controls.mouseButtons.LEFT = mode === 'zoom' ? MOUSE.DOLLY : mode === 'pan' || this.view2d ? MOUSE.PAN : MOUSE.ROTATE;
  }
}
