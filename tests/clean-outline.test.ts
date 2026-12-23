import { describe, expect, it } from 'vitest';
import { despike, detectChecker, findSubject, traceOutline, type Pixels } from '../src/ai/vision';
import { cleanEdge, cleanFitted } from '../src/ai/shapefit';
import type { Vec2 } from '../src/core/types';

/** A light subject on a "transparent" checkerboard (white and light grey squares 10.5 px across), as a cut-out picture saved with its see-through background shows. */
function onChecker(w: number, h: number, inside: (x: number, y: number) => boolean, shade: (x: number, y: number) => number): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const sq = (Math.floor(x / 10.5) + Math.floor(y / 10.5)) & 1;
    const c = inside(x + 0.5, y + 0.5) ? shade(x, y) : sq ? 239 : 255;
    // the subject a little blue-green, as a lit grey metal part is; the squares neutral
    const tint = inside(x + 0.5, y + 0.5) ? 6 : 0;
    data[i] = c - tint; data[i + 1] = c; data[i + 2] = Math.min(255, c + tint); data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}

/** Points round a ring, every pixel or so, each nudged up to `wobble` pixels in or out. */
function ring(pts: Vec2[], wobble: number, seed = 1): Vec2[] {
  let r = seed;
  const rand = () => { r = (r * 16807) % 2147483647; return r / 2147483647 - 0.5; };
  const out: Vec2[] = [];
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k], b = pts[(k + 1) % pts.length];
    const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let j = 0; j < n; j++) {
      const t = j / n;
      out.push([a[0] + (b[0] - a[0]) * t + rand() * 2 * wobble, a[1] + (b[1] - a[1]) * t + rand() * 2 * wobble]);
    }
  }
  return out;
}

describe('cleaner traced outlines', () => {
  it('sees a checkerboard background for what it is, and keeps a light subject on it whole', () => {
    // a light grey bar (shaded 246 down to 222, as light as the squares) with a straight top edge at y = 60
    const px = onChecker(300, 160, (x, y) => x > 40 && x < 260 && y > 60 && y < 110, (x, y) => 246 - Math.round(24 * ((y - 60) / 50) ** 2) - (x % 30 < 15 ? 0 : 6));
    const ch = detectChecker(px);
    expect(ch).not.toBeNull();
    expect(ch!.cell[0]).toBeCloseTo(10.5, 0);
    const s = findSubject(px);
    expect(s.box.x0).toBeLessThanOrEqual(41);
    expect(s.box.x1).toBeGreaterThanOrEqual(259);
    // the top edge is straight: every column's top is at the same height, not following the squares
    const tops: number[] = [];
    for (let x = 50; x < 250; x++) { let y = 0; while (y < 160 && !s.mask.data[y * 300 + x]) y++; tops.push(y); }
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  });

  it('leaves the gap between two legs open, and closes what a highlight eats into', () => {
    const w = 400, h = 300, paint = (at: (x: number, y: number) => number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; data[i] = data[i + 1] = data[i + 2] = at(x + 0.5, y + 0.5); data[i + 3] = 255; }
      return { data, width: w, height: h };
    };
    // two dark legs from one top, leaning apart: the gap starts at nothing and widens slowly
    const gap = (y: number) => 0.06 * (y - 80);
    const legs = findSubject(paint((x, y) => (y > 50 && y < 270 && Math.abs(x - 200) < 30 + gap(y) && Math.abs(x - 200) > gap(y) ? 40 : 240)));
    // four pixels wide at y = 113 and seven at y = 138: both narrower than what is closed
    for (const y of [138, 160, 200, 260]) expect(legs.mask.data[y * w + 200], `gap at ${y}`).toBe(0);
    expect(legs.mask.data[70 * w + 200]).toBe(1);
    // a slit into a grey block where the light fades to the background's own white
    const shiny = findSubject(paint((x, y) => (y > 60 && y < 240 && x > 100 && x < 300 ? Math.max(150, 240 - 22 * Math.max(Math.abs(x - 200) - 0.5, (y - 100) / 6, 0)) : 240)));
    expect(shiny.mask.data[90 * w + 200]).toBe(1);
  });

  it('a plain background is no checkerboard', () => {
    const data = new Uint8ClampedArray(200 * 100 * 4).fill(240);
    expect(detectChecker({ data, width: 200, height: 100 })).toBeNull();
  });

  it('takes off short spikes and fills short slits, and keeps a long thin strut', () => {
    const w = 120, h = 80, m = new Uint8Array(w * h);
    const set = (x0: number, y0: number, x1: number, y1: number, v: number) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = v; };
    set(10, 20, 60, 50, 1); // a block
    set(90, 20, 110, 50, 1); // a second block
    set(60, 34, 90, 36, 1); // a 2 px strut between them
    set(30, 50, 31, 54, 1); // a one-pixel spike hanging under the block
    set(40, 20, 41, 26, 0); // a one-pixel slit into its top
    const out = despike(m, w, h, 8);
    expect(out[52 * w + 30]).toBe(0);
    expect(out[22 * w + 40]).toBe(1);
    expect(out[35 * w + 75]).toBe(1);
  });

  it('rebuilds a wobbly box as four straight, level and upright sides', () => {
    const raw = ring([[20, 20], [180, 20], [180, 100], [20, 100]], 0.8);
    const { segments, points } = cleanEdge(raw, { closed: true, tol: 1.5 });
    expect(segments.every((sg) => sg.kind === 'line')).toBe(true);
    expect(points).toHaveLength(4);
    for (const p of points) expect(Math.min(...[[20, 20], [180, 20], [180, 100], [20, 100]].map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))).toBeLessThan(1.5);
    // level and upright exactly
    const ys = points.map((p) => Math.round(p[1] * 1000) / 1000), xs = points.map((p) => Math.round(p[0] * 1000) / 1000);
    expect(new Set(ys).size).toBe(2);
    expect(new Set(xs).size).toBe(2);
  });

  it('rebuilds a round end as an arc with its radius', () => {
    // a slot: two straight sides and two half-circle ends of radius 30
    const pts: Vec2[] = [];
    for (let x = 60; x <= 200; x++) pts.push([x, 40]);
    for (let a = -90; a <= 90; a += 2) pts.push([200 + 30 * Math.cos((a * Math.PI) / 180), 70 + 30 * Math.sin((a * Math.PI) / 180)]);
    for (let x = 200; x >= 60; x--) pts.push([x, 100]);
    for (let a = 90; a <= 270; a += 2) pts.push([60 + 30 * Math.cos((a * Math.PI) / 180), 70 + 30 * Math.sin((a * Math.PI) / 180)]);
    const f = cleanFitted(ring(pts, 0.6), { closed: true, tol: 1.2 });
    expect(f.curves.length).toBe(2);
    for (const c of f.curves) { expect(c.radius).toBeGreaterThan(28); expect(c.radius).toBeLessThan(32); expect(c.turn).toBeGreaterThan(150); }
    expect(f.points.length).toBeLessThan(40);
  });

  it('cleans the traced outline of a pixel mask without losing its shape', () => {
    const w = 200, h = 120, m = new Uint8Array(w * h);
    // an L-shaped bracket with a speck of noise on its edge
    for (let y = 20; y < 100; y++) for (let x = 20; x < 180; x++) if (y >= 70 || x < 60) m[y * w + x] = 1;
    m[69 * w + 120] = 1;
    const f = cleanFitted(traceOutline({ data: m, width: w, height: h }), { closed: true, tol: 1.5 });
    expect(f.points.length).toBe(6);
    expect(f.corners.length).toBe(6);
    expect(f.straight).toBe(true);
  });
});
