import { describe, expect, it } from 'vitest';
import { axesFor, cameraWords, drawModel, flattenFace, onLine, onPlane, project, solveCamera, solveRobust, snapCorner, type Mark, type PhotoCamera } from '../src/ai/camera';
import { fitCamera, makeTarget, nudgeCamera, together } from '../src/ai/fit';
import type { Vec2, Vec3 } from '../src/core/types';
import type { Pixels } from '../src/ai/vision';

const camera = (turn: number, above: number, dist: number, f: number, centre: Vec3 = [0, 0, 20], u = 640, v = 460): PhotoCamera => ({
  ...axesFor(turn, above), centre, u, v, s: f / dist, k: 1 / dist, cx: 600, cy: 450, width: 1200, height: 900,
});
const W = 120, D = 60, H = 40;
/** The corners of a box standing on the ground that a camera to the front right and above sees. */
const corners: Vec3[] = [[-W / 2, -D / 2, 0], [W / 2, -D / 2, 0], [W / 2, D / 2, 0], [-W / 2, -D / 2, H], [W / 2, -D / 2, H], [W / 2, D / 2, H], [-W / 2, D / 2, H]];
/** Marks off by up to a pixel and a bit, as a careful eye gives them. */
const jitter = (i: number, a: number) => a * Math.sin(12.9898 * (i + 1) * 7.13);

describe('the picture\'s camera', () => {
  it('is found from marked corners, with its lens', () => {
    const c = camera(35, 22, 320, 1400);
    const marks: Mark[] = corners.map((p, i) => { const q = project(c, p); return { px: [q[0] + jitter(i, 0.8), q[1] + jitter(i + 20, 0.8)], at: () => p }; });
    const got = solveCamera(marks, { width: 1200, height: 900 });
    const w = cameraWords(got.camera);
    expect(w.turned_deg).toBeCloseTo(35, 0);
    expect(Math.abs(w.from_above_deg - 22)).toBeLessThan(1);
    expect(got.rms).toBeLessThan(1);
    expect(w.distance_mm! / 320).toBeGreaterThan(0.85);
    expect(w.distance_mm! / 320).toBeLessThan(1.18);
  });

  it('leaves out a corner that was misread', () => {
    const c = camera(35, 22, 320, 1400);
    const marks: Mark[] = corners.map((p, i) => { const q = project(c, p); return { px: [q[0] + jitter(i, 0.5) + (i === 4 ? 45 : 0), q[1] + jitter(i + 20, 0.5) - (i === 4 ? 30 : 0)], at: () => p }; });
    const got = solveRobust(marks, { width: 1200, height: 900 });
    expect(got.left).toEqual([4]);
    expect(got.off[4]).toBeGreaterThan(40);
    expect(Math.abs(cameraWords(got.camera).turned_deg - 35)).toBeLessThan(1.5);
    // and none when all are right
    expect(solveRobust(marks.map((m, i) => (i === 4 ? { ...m, px: [m.px[0] - 45, m.px[1] + 30] as Vec2 } : m)), { width: 1200, height: 900 }).left).toEqual([]);
  });

  it('gives a box\'s other two sizes from one', () => {
    for (const [turn, above, dist] of [[35, 22, 320], [-40, 30, 500], [25, 15, 2500]]) {
      const c = camera(turn, above, dist, 4.4 * dist);
      const seen = turn > 0 ? corners : corners.map(([x, y, z]) => [-x, y, z] as Vec3);
      const marks: Mark[] = seen.map((p, i) => {
        const q = project(c, p);
        return { px: [q[0] + jitter(i, 0.5), q[1] + jitter(i + 9, 0.5)] as Vec2, at: ([d, h]) => [p[0], Math.sign(p[1]) * d / 2, p[2] ? h : 0] as Vec3 };
      });
      const got = solveCamera(marks, { width: 1200, height: 900 }, { sizes: [100, 100] });
      expect(Math.abs(got.sizes[0] - D), `depth at ${turn}: ${got.sizes[0]}`).toBeLessThan(3);
      expect(Math.abs(got.sizes[1] - H), `height at ${turn}: ${got.sizes[1]}`).toBeLessThan(2);
    }
  });

  it('puts pixels on planes and lines', () => {
    const c = camera(35, 22, 320, 1400);
    const p: Vec3 = [23, -30, 31], q = project(c, p);
    const on = onPlane(c, q[0], q[1], [0, 1, 0], -30)!;
    on.forEach((v, i) => expect(v).toBeCloseTo(p[i], 4));
    const up = onLine(c, q[0], q[1], [23, -30, 0], [0, 0, 1]);
    expect(up.point[2]).toBeCloseTo(31, 3);
    expect(up.off).toBeLessThan(1e-3);
    // edge on, there is no answer
    expect(onPlane({ ...c, ...axesFor(0, 0), k: 0 }, 600, 450, [0, 0, 1], 0)).toBeNull();
  });

  it('straightens a face, and finds a corner exactly', () => {
    const c = camera(35, 22, 320, 1400);
    // the front face painted with a disc of radius 12 at (10, 20), on grey
    const data = new Uint8ClampedArray(1200 * 900 * 4);
    for (let y = 0; y < 900; y++) for (let x = 0; x < 1200; x++) {
      const p = onPlane(c, x + 0.5, y + 0.5, [0, 1, 0], -30)!;
      const face = Math.abs(p[0]) < 60 && p[2] > 0 && p[2] < 40, disc = Math.hypot(p[0] - 10, p[2] - 20) < 12;
      const g = !face ? 240 : disc ? 40 : 130, i = (y * 1200 + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = g; data[i + 3] = 255;
    }
    const px: Pixels = { data, width: 1200, height: 900 };
    const flat = flattenFace(px, c, { origin: [0, -30, 0], right: [1, 0, 0], up: [0, 0, 1] }, [-60, 0, 60, 40], 0.25);
    expect([flat.width, flat.height]).toEqual([480, 160]);
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < 160; y++) for (let x = 0; x < 480; x++) if (flat.data[(y * 480 + x) * 4] < 85) { n++; sx += x + 0.5; sy += y + 0.5; }
    expect(n * 0.0625).toBeGreaterThan(0.98 * Math.PI * 144);
    expect(n * 0.0625).toBeLessThan(1.02 * Math.PI * 144);
    expect(-60 + (sx / n) * 0.25).toBeCloseTo(10, 1);
    expect(40 - (sy / n) * 0.25).toBeCloseTo(20, 1);
    const at = project(c, [60, -30, 40]);
    const s = snapCorner(px, [at[0] + 4, at[1] - 3], 9);
    expect(Math.hypot(s[0] - at[0], s[1] - at[1])).toBeLessThan(1);
  });

  it('draws the design as the camera sees it, nearest first', () => {
    const c = camera(0, 0, 400, 1600, [0, 0, 0], 600, 450);
    const quad = (y: number, a: number) => ({ positions: [-a, y, -a, a, y, -a, a, y, a, -a, y, a], indices: [0, 1, 2, 0, 2, 3] });
    const v = drawModel([quad(10, 40), quad(-10, 15)], c, 300, 225);
    expect(v.id[112 * 300 + 150]).toBe(1);
    expect(v.id[112 * 300 + 180]).toBe(0);
    expect(v.id[5 * 300 + 5]).toBe(-1);
    expect(v.depth[112 * 300 + 150]).toBeCloseTo(10, 4);
    expect(v.normal[(112 * 300 + 150) * 3 + 2]).toBeCloseTo(1, 4);
  });

  /** A box with a post on it, as [camera] shows it on a light ground. */
  const scene = (w: number, h: number, post: number) => {
    const cube = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
      const p = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
      return { positions: p.flat(), indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7] };
    };
    return [cube(-w / 2, w / 2, -30, 30, 0, h), cube(-w / 2, -w / 2 + 20, -10, 10, h, h + post)];
  };
  const photo = (c: PhotoCamera, meshes: ReturnType<typeof scene>, w: number, h: number) => {
    const v = drawModel(meshes, c, w, h), data = new Uint8ClampedArray(w * h * 4).fill(255), mask = new Uint8Array(w * h);
    const paint = [[200, 60, 40], [40, 90, 180]];
    for (let i = 0; i < w * h; i++) if (v.id[i] >= 0) {
      const light = 0.55 + 0.45 * Math.abs(v.normal[3 * i + 1]);
      mask[i] = 1;
      for (let k = 0; k < 3; k++) data[4 * i + k] = paint[v.id[i]][k] * light;
    }
    return makeTarget({ data, width: w, height: h }, { data: mask, width: w, height: h }, c);
  };

  it('is lined up with a design that is already the right shape', async () => {
    const c = camera(35, 22, 420, 1400, [0, 0, 30]), meshes = scene(120, 40, 30), t = photo(c, meshes, 240, 180);
    const got = await fitCamera(meshes, t, nudgeCamera(c, [9, -6, 1, 0.03, -0.02, 0.05, 0]), { evals: 400, ms: 20000 });
    expect(got.score.overlap).toBeGreaterThan(0.97);
    const w = cameraWords(got.camera);
    expect(Math.abs(w.turned_deg - 35)).toBeLessThan(2);
    expect(Math.abs(w.from_above_deg - 22)).toBeLessThan(2);
  }, 30000);

  it('brings several sizes to the picture together, and holds back what it leaves open', async () => {
    const c = camera(35, 22, 420, 1400, [0, 0, 30]), t = photo(c, scene(120, 40, 30), 240, 180);
    const draw = (x: number[]) => [drawModel(scene(x[0], x[1], x[2]), c, 240, 180)];
    const got = await together({ targets: [t], draw, lo: [60, 15, 5, -5], hi: [200, 80, 60, 5], pull: [0, 0, 0, 0.01], rest: [0, 0, 0, 1] }, [104, 47, 21, 0], [6, 4, 4, 1], [0.05, 0.022, 0.012], { evals: 300, ms: 20000 });
    expect(Math.abs(got.x[0] - 120)).toBeLessThan(2.5);
    expect(Math.abs(got.x[1] - 40)).toBeLessThan(2);
    expect(Math.abs(got.x[2] - 30)).toBeLessThan(2.5);
    // the picture says nothing of the last one, so it goes where it is pulled to
    expect(got.x[3]).toBeGreaterThan(0.3);
    expect(got.x[3]).toBeLessThan(1.2);
  }, 30000);
});
