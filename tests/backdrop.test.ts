import { describe, expect, it } from 'vitest';
import { detectChecker, findSubject, shrinkPixels, withoutChecker, type Pixels } from '../src/ai/vision';

const W = 420, H = 500;
/** Leaves fanned out over a round body, close together near its top. */
const inside = (x: number, y: number) => {
  if (((x - 210) / 80) ** 2 + ((y - 350) / 105) ** 2 <= 1) return true;
  for (const a of [-50, -30, -10, 10, 30, 50]) {
    const q = (a * Math.PI) / 180, dx = x - 210, dy = 260 - y, along = dx * Math.sin(q) + dy * Math.cos(q), off = Math.abs(dx * Math.cos(q) - dy * Math.sin(q));
    if (along > 0 && along < 200 && off < 11 * (1 - along / 200) + 1) return true;
  }
  return false;
};
/** A soft shadow on the ground to the left: deepest at the body, gone at x = 40. */
const shadow = (x: number, y: number) => (x < 210 && x > 40 && Math.abs(y - 446) < 9 ? 0.55 * ((x - 40) / 170) * Math.min(1, (9 - Math.abs(y - 446)) / 3) : 0);

function picture(o: { checker: boolean; shadow: boolean }): Pixels {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = 4 * (y * W + x), sq = o.checker ? ((Math.floor(x / 10.5) + Math.floor(y / 10.5)) & 1 ? 239 : 255) : 255;
    const c = inside(x + 0.5, y + 0.5) ? [70 + 40 * Math.sin(x / 6) * Math.sin(y / 6), 110 + 30 * Math.sin(y / 9), 60] : [1, 0.93, 0.75].map((tint) => sq * (1 - (o.shadow ? shadow(x, y) : 0) * (2 - tint)));
    data.set([...c.map((v) => v + ((x * 7 + y * 13) % 5) - 2), 255], i);
  }
  return { data, width: W, height: H };
}
const agree = (m: Uint8Array, w: number, h: number) => {
  let both = 0, any = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const a = inside(((x + 0.5) * W) / w, ((y + 0.5) * H) / h), b = !!m[y * w + x]; if (a && b) both++; if (a || b) any++; }
  return both / any;
};

describe('what is behind a subject', () => {
  it('a drawn checkerboard goes at full size, so the subject is clean at every size', () => {
    const px = picture({ checker: true, shadow: true });
    expect(detectChecker(px)).not.toBeNull();
    const plain = withoutChecker(px)!;
    for (const side of [500, 300, 170]) {
      const k = side / 500, q = shrinkPixels(plain, Math.round(W * k), Math.round(H * k)), s = findSubject(q);
      expect(agree(s.mask.data, q.width, q.height), `at ${side}`).toBeGreaterThan(side > 200 ? 0.93 : 0.88);
    }
    expect(withoutChecker(picture({ checker: false, shadow: false }))).toBeNull();
  });

  it('a soft shadow on the ground is not part of the subject', () => {
    for (const checker of [true, false]) {
      const s = findSubject(picture({ checker, shadow: true }));
      let left = 0;
      for (let y = 430; y < 460; y++) for (let x = 0; x < 140; x++) left += s.mask.data[y * W + x];
      expect(left, `checker ${checker}`).toBe(0);
      expect(agree(s.mask.data, W, H)).toBeGreaterThan(checker ? 0.93 : 0.85);
    }
  });

  it('a solid foot that reaches out stays', () => {
    const px = picture({ checker: false, shadow: false });
    for (let y = 437; y < 455; y++) for (let x = 40; x < 210; x++) px.data.set([120, 118, 112, 255], 4 * (y * W + x));
    const s = findSubject(px);
    expect(s.mask.data[446 * W + 42]).toBe(1);
    expect(s.mask.data[446 * W + 100]).toBe(1);
  });
});
