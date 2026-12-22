import { beforeAll, describe, expect, it } from 'vitest';
import { initKernel } from '../src/core/kernel';
import { findSubject, type Pixels } from '../src/ai/vision';
import { splitParts } from '../src/ai/parts';

beforeAll(async () => { await initKernel(); });

type Paint = (x: number, y: number) => number[] | null;
/** A picture pixel by pixel, each pixel the average of 3 × 3 samples (soft edges); null is the backdrop, given per point. */
function render(w: number, h: number, paint: Paint, backdrop: (x: number, y: number) => number[]): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const acc = [0, 0, 0];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
      const sx = x + (a + 0.5) / 3, sy = y + (b + 0.5) / 3;
      const c = paint(sx, sy) ?? backdrop(sx, sy);
      for (let k = 0; k < 3; k++) acc[k] += c[k] / 9;
    }
    const i = (y * w + x) * 4;
    data[i] = acc[0]; data[i + 1] = acc[1]; data[i + 2] = acc[2]; data[i + 3] = 255;
  }
  return { data, width: w, height: h };
}
/** A studio backdrop: mid grey lit from the left, falling to near black in the right-hand corners. */
const studio = (w: number, h: number) => (x: number, y: number) => {
  const d = Math.hypot((x - 0.25 * w) / w, (y - 0.45 * h) / h);
  const v = Math.max(18, 120 - 130 * d);
  return [v, v, v];
};
const count = (m: { data: Uint8Array }, inside: (x: number, y: number) => boolean, w: number) => {
  let all = 0, on = 0;
  for (let i = 0; i < m.data.length; i++) { const x = (i % w) + 0.5, y = Math.floor(i / w) + 0.5; if (inside(x, y)) { all++; if (m.data[i]) on++; } }
  return on / Math.max(1, all);
};

describe('a backdrop that changes across the picture', () => {
  // a light body, a black block on its left end and a black pad on a light rod to the right
  const W = 320, H = 200;
  const body = (x: number, y: number) => x > 70 && x < 220 && y > 80 && y < 120;
  const block = (x: number, y: number) => x > 40 && x <= 70 && y > 85 && y < 115;
  const rod = (x: number, y: number) => x >= 220 && x < 270 && y > 97 && y < 103;
  const pad = (x: number, y: number) => x >= 270 && x < 280 && y > 70 && y < 130;
  const paint: Paint = (x, y) => (body(x, y) ? [215, 215, 215] : block(x, y) || pad(x, y) ? [14, 14, 14] : rod(x, y) ? [200, 200, 200] : null);

  it('keeps dark parts against a dark-to-light backdrop', () => {
    const px = render(W, H, paint, studio(W, H));
    const s = findSubject(px);
    expect(count(s.mask, body, W)).toBeGreaterThan(0.97);
    expect(count(s.mask, block, W)).toBeGreaterThan(0.9);
    expect(count(s.mask, pad, W)).toBeGreaterThan(0.8);
    // and the backdrop stays backdrop
    expect(count(s.mask, (x, y) => !body(x, y) && !block(x, y) && !rod(x, y) && !pad(x, y) && (x < 30 || x > 290 || y < 60 || y > 140), W)).toBeLessThan(0.01);
  });

  it('still opens a hole the backdrop shows through, and not a dark slot', () => {
    const holed: Paint = (x, y) => {
      if (Math.hypot(x - 110, y - 100) < 8) return null; // see-through
      if (x > 160 && x < 200 && Math.abs(y - 100) < 5) return [20, 20, 20]; // a dark slot
      return paint(x, y);
    };
    const s = findSubject(render(W, H, holed, studio(W, H)));
    expect(s.holes.length).toBe(1);
    expect(count(s.holes[0], (x, y) => Math.hypot(x - 110, y - 100) < 6, W)).toBeGreaterThan(0.9);
    expect(count(s.mask, (x, y) => x > 162 && x < 198 && Math.abs(y - 100) < 4, W)).toBeGreaterThan(0.95);
  });
});

const white = () => [244, 242, 238];
const partsOf = (px: Pixels, byShape = true) => splitParts(px, findSubject(px).mask, { byShape });

describe('parts told apart by their shape', () => {
  // all one colour: a body, a grip under it and a narrower magazine under that
  const body = (x: number, y: number) => x > 60 && x < 260 && y > 60 && y < 110;
  const grip = (x: number, y: number) => x > 180 && x < 220 && y >= 110 && y < 170;
  const mag = (x: number, y: number) => x > 186 && x < 214 && y >= 170 && y < 240;
  const gun = render(320, 270, (x, y) => (body(x, y) || grip(x, y) || mag(x, y) ? [170, 172, 175] : null), white);

  it('cuts a one-colour picture where its outline narrows between inside corners', () => {
    expect(partsOf(gun, false)).toHaveLength(1);
    const parts = partsOf(gun);
    expect(parts).toHaveLength(3);
    const near = (b: { x0: number; y0: number; x1: number; y1: number }, x0: number, y0: number, x1: number, y1: number) =>
      Math.abs(b.x0 - x0) <= 4 && Math.abs(b.y0 - y0) <= 4 && Math.abs(b.x1 - x1) <= 4 && Math.abs(b.y1 - y1) <= 4;
    expect(parts.some((p) => near(p.box, 60, 60, 260, 110))).toBe(true);
    expect(parts.some((p) => near(p.box, 180, 110, 220, 170))).toBe(true);
    expect(parts.some((p) => near(p.box, 186, 170, 214, 240))).toBe(true);
  });

  it('leaves a plain bar and a plain plate whole', () => {
    const bar = render(320, 120, (x, y) => (x > 40 && x < 280 && y > 50 && y < 70 ? [170, 172, 175] : null), white);
    expect(partsOf(bar)).toHaveLength(1);
    const plate = render(320, 200, (x, y) => (x > 60 && x < 260 && y > 40 && y < 160 && !(x > 200 && y < 70) ? [170, 172, 175] : null), white);
    expect(partsOf(plate)).toHaveLength(1);
  });

  it('keeps a face in shade with the part it belongs to', () => {
    // a block seen a little from above: its lit front and its top, the same grey but darker, as a band along it
    const box = render(320, 200, (x, y) => {
      if (x > 60 && x < 260 && y > 90 && y < 140) return [205, 205, 205];
      if (y > 70 && y <= 90 && x > 60 + (90 - y) && x < 260 + (90 - y)) return [125, 125, 125];
      return null;
    }, white);
    expect(partsOf(box)).toHaveLength(1);
  });

  it('calls a block turned to show two faces flat, not round', () => {
    // upright, 30 wide: a lit face 22 wide and a face in shade 8 wide
    const block = render(200, 260, (x, y) => (y > 40 && y < 220 && x > 80 && x < 110 ? (x < 102 ? [210, 210, 210] : [110, 110, 110]) : null), white);
    const parts = partsOf(block);
    expect(parts).toHaveLength(1);
    expect(parts[0].look).toBe('flat');
    // and a cylinder lit from one side is still round
    const tube = render(200, 260, (x, y) => {
      if (!(y > 40 && y < 220 && x > 80 && x < 110)) return null;
      const t = (x - 95) / 15, v = 60 + 150 * Math.sqrt(Math.max(0, 1 - t * t)) * (0.6 + 0.4 * t);
      return [v, v, v];
    }, white);
    expect(partsOf(tube)[0].look).toBe('round');
  });

  it('calls a level block seen a little from above flat: its face evenly lit, a lit top and a shaded underside', () => {
    const block = render(320, 160, (x, y) => {
      if (!(x > 40 && x < 280 && y > 50 && y < 110)) return null;
      return y < 58 ? [240, 240, 240] : y > 102 ? [95, 95, 95] : [185, 185, 185];
    }, white);
    const parts = partsOf(block);
    expect(parts).toHaveLength(1);
    expect(parts[0].look).toBe('flat');
  });
});
