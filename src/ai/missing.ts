/**
 * Details the picture shows and the design does not: the picture's own lines that
 * no line of the design explains, gathered into places. An outline can match to
 * the pixel while the vents, screws, ribs and mounts inside it are still missing;
 * these are where to look next.
 */
import { modelLines } from './camera';
import { distanceTo } from './fit';
import { patches } from './picture-tools';
import type { Evidence } from './sides-check';

export interface Missing {
  /** Index of the part it is on. */
  part: number;
  /** [x0, y0, x1, y1] of the picture, 0 to 1. */
  region: [number, number, number, number];
  /** Its middle and its size in pixels of the evidence. */
  at: [number, number];
  size: [number, number];
  /** How many pixels of lines there are to it: how much detail. */
  lines: number;
}

/** The places inside the subject with lines that the design has nothing for, the richest first. */
export function missingDetails(e: Evidence, most = 8): Missing[] {
  const { w, h, view } = e, { on, gx, gy } = e.lines, n = w * h, near = Math.max(4, 0.0075 * e.size);
  const drawn = Uint8Array.from(view.id, (v) => (v >= 0 ? 1 : 0)), off = Uint8Array.from(drawn, (v) => 1 - v);
  const toLine = distanceTo(modelLines(view, 20), w, h, near + 1), toOut = distanceTo(off, w, h, 2 * near);
  const odd = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (on[i] && drawn[i] && toLine[i] > near && toOut[i] > 1.4 * near && Math.hypot(gx[i], gy[i]) > 3) odd[i] = 1;
  // lines that lie close together are one detail; when that joins too much, only closer ones are
  const out: Missing[] = [];
  const gather = (m: Uint8Array, gap: number) => {
    const d = distanceTo(m, w, h, gap + 1), grown = Uint8Array.from(d, (v) => (v <= gap ? 1 : 0));
    for (const reg of patches(grown, w, h, 1)) {
      const mine = reg.pixels.filter((i) => m[i]);
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      const parts = new Map<number, number>();
      for (const i of mine) { const x = i % w, y = Math.floor(i / w); x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); parts.set(view.id[i], (parts.get(view.id[i]) ?? 0) + 1); }
      if (mine.length < 0.022 * e.size || Math.max(x1 - x0, y1 - y0) < 0.014 * e.size) continue;
      if (gap > 2.5 && (Math.max(x1 - x0, y1 - y0) > 0.2 * e.size || parts.size > 2)) { const only = new Uint8Array(n); for (const i of mine) only[i] = 1; gather(only, gap / 1.8); continue; }
      const room = 0.35 * Math.max(x1 - x0, y1 - y0) + 0.012 * e.size;
      out.push({ part: [...parts].sort((a, b) => b[1] - a[1])[0][0], region: [Math.max(0, (x0 - room) / w), Math.max(0, (y0 - room) / h), Math.min(1, (x1 + room) / w), Math.min(1, (y1 + room) / h)], at: [(x0 + x1) / 2, (y0 + y1) / 2], size: [x1 - x0, y1 - y0], lines: mine.length });
    }
  };
  gather(odd, 0.011 * e.size);
  return out.sort((a, b) => b.lines - a.lines).slice(0, most);
}
