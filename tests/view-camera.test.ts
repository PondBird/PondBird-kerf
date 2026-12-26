/** The camera of the circuit's 3D view, which is moved like the Design view's. */
import { MOUSE, Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { turnAbout, ViewCamera } from '../src/viewport/camera';

const box = new Box3(new Vector3(-80, -30, 0), new Vector3(80, 30, 25));
const make = () => { const cam = new ViewCamera(null, () => {}); cam.resize(1200, 500); cam.lookFrom(new Vector3(0, -0.6, 0.9), box, false); return cam; };
const corners = (cam: ViewCamera) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => { cam.camera.updateMatrixWorld(true); return new Vector3(i & 1 ? 80 : -80, i & 2 ? 30 : -30, i & 4 ? 25 : 0).project(cam.camera); });
const close = (a: Vector3, x: number, y: number, z: number) => { expect(a.x).toBeCloseTo(x, 2); expect(a.y).toBeCloseTo(y, 2); expect(a.z).toBeCloseTo(z, 2); };

describe('the camera of the circuit view', () => {
  it('shows all of a circuit from any side, clear of the bar along the bottom, and no smaller than it must', () => {
    const cam = make();
    for (const way of [[0, -0.6, 0.9], [1, -1, 0.8], [0, 0, 1], [0, 0, -1], [0, -1, 0], [-1, 0, 0]]) for (const flat of [false, true]) {
      cam.setProjection(flat); cam.lookFrom(new Vector3(...way), box, false); const at = corners(cam);
      for (const c of at) { expect(Math.abs(c.x)).toBeLessThan(0.92); expect(Math.abs(c.y)).toBeLessThan(0.8); expect(Math.abs(c.z)).toBeLessThan(1); }
      expect(Math.max(...at.map((c) => Math.max(Math.abs(c.x) / 0.9, Math.abs(c.y) / 0.78)))).toBeGreaterThan(0.8);
    }
  });

  it('turns round what it looks at, as far as straight up or down, from above or below', () => {
    const cam = make(), far = cam.camera.position.distanceTo(cam.target), at = cam.target.clone();
    cam.orbitBy(Math.PI / 2, 0); expect(cam.viewDirection().x).toBeGreaterThan(0.5); expect(cam.camera.position.distanceTo(cam.target)).toBeCloseTo(far, 3); close(cam.target, at.x, at.y, at.z);
    cam.orbitBy(0, 9); expect(cam.viewDirection().z).toBeGreaterThan(0.99); cam.orbitBy(0, -9); expect(cam.viewDirection().z).toBeLessThan(-0.99);
    expect(turnAbout(new Vector3(0, 0, 10), 0, -0.5, cam.camera.quaternion).length()).toBeCloseTo(10, 6);
  });

  it('has flat views that slide instead of turning, and goes back to one that turns', () => {
    const cam = make(); expect(cam.controls.mouseButtons.LEFT).toBe(MOUSE.ROTATE);
    cam.showFace('top', box); cam.lookFrom(new Vector3(0, 0, 1), box, false);
    expect(cam.isOrtho).toBe(true); expect(cam.controls.enableRotate).toBe(false); expect(cam.controls.mouseButtons.LEFT).toBe(MOUSE.PAN); close(cam.viewDirection(), 0, 0, 1);
    const right = new Vector3(1, 0, 0).applyQuaternion(cam.camera.quaternion); close(right, 1, 0, 0);
    cam.showFace('front', box); cam.lookFrom(new Vector3(0, -1, 0), box, false); expect(cam.view2d).toBe('front');
    const seen = cam.seen; cam.leaveFace(); expect(cam.isOrtho).toBe(false); expect(cam.view2d).toBeNull(); expect(cam.controls.enableRotate).toBe(true); expect(cam.controls.mouseButtons.LEFT).toBe(MOUSE.ROTATE); expect(cam.seen).toBeCloseTo(seen, 1);
    cam.setNavMode('zoom'); expect(cam.controls.mouseButtons.LEFT).toBe(MOUSE.DOLLY); cam.setNavMode('pan'); expect(cam.controls.mouseButtons.LEFT).toBe(MOUSE.PAN);
  });

  it('keeps near and far things in the picture at any zoom', () => {
    const cam = make(); for (const d of [4, 300, 40000]) { cam.camera.position.copy(cam.target).addScaledVector(new Vector3(0, -0.6, 0.8), d); cam.update(4 * cam.seen); expect(cam.persp.near).toBeLessThan(d / 10); expect(cam.persp.far).toBeGreaterThan(d + 4 * cam.seen); }
  });
});
