/**
 * The pictures the assistant looks at while it works: a close-up with pixel
 * rulers to read places from, marks and outlines drawn over a picture, and the
 * picture beside the design seen by the same camera.
 */
import type { Vec2 } from '../core/types';
import { canvas, loadImage, put, toDataUrl } from './picture';
import type { Pixels } from './vision';

export type Rect = [number, number, number, number];

export interface Path { pts: Vec2[]; color: string; closed?: boolean; width?: number; dash?: boolean }
export interface Tag { at: Vec2; label: string; color?: string; dot?: boolean }

export interface Panel {
  title: string;
  /** What is shown: pixels of the picture, or an image already drawn (a render of the same crop). */
  px?: Pixels;
  url?: string;
  /** Pixels a line mask or colour wash covers: 1 red, 2 blue, 3 line. */
  wash?: { data: Uint8Array; width: number; height: number; fade: number };
  paths?: Path[];
  tags?: Tag[];
  rulers?: boolean;
}

const nice = (raw: number) => { const p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw * 0.999) ?? 10 * p; };

/**
 * Panels in a row, each showing `crop` ([left, top, right, bottom], pixels of a
 * picture `size` across) at the same scale. Rulers count those pixels.
 */
export async function drawPanels(panels: Panel[], crop: Rect, size: { width: number; height: number }, most = 1500, tall = 760): Promise<string> {
  const [x0, y0, x1, y1] = crop;
  const gap = 14, head = 24, rule = 34;
  const extra = panels.reduce((n, p) => n + (p.rulers ? rule : 0), 0);
  const s = Math.max(0.05, Math.min((most - extra - gap * (panels.length - 1)) / panels.length / (x1 - x0), tall / (y1 - y0), 12));
  const pw = Math.max(40, Math.round((x1 - x0) * s)), ph = Math.max(40, Math.round((y1 - y0) * s));
  const top = panels.some((p) => p.rulers) ? rule - 10 : 0;
  const { el, g } = canvas(panels.length * pw + extra + gap * (panels.length - 1), ph + head + top);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, el.width, el.height);
  g.imageSmoothingQuality = 'high';
  let left = 0;
  for (const p of panels) {
    if (p.rulers) left += rule;
    const oy = head + top;
    const at = ([x, y]: Vec2): Vec2 => [left + (x - x0) * s, oy + (y - y0) * s];
    g.save();
    g.beginPath(); g.rect(left, oy, pw, ph); g.clip();
    if (p.px) {
      const f = p.px.width / size.width, k = p.px.height / size.height;
      g.imageSmoothingEnabled = s / f < 4;
      g.drawImage(put(p.px) as CanvasImageSource, x0 * f, y0 * k, (x1 - x0) * f, (y1 - y0) * k, left, oy, pw, ph);
      g.imageSmoothingEnabled = true;
    } else if (p.url) {
      const bmp = await loadImage(p.url).catch(() => null);
      if (bmp) { g.drawImage(bmp, left, oy, pw, ph); bmp.close(); }
    }
    if (p.wash) {
      if (p.wash.fade) { g.fillStyle = `rgba(255,255,255,${p.wash.fade})`; g.fillRect(left, oy, pw, ph); }
      const { el: ov, g: og } = canvas(p.wash.width, p.wash.height);
      const img = og.createImageData(p.wash.width, p.wash.height);
      const inks = [[0, 0, 0, 0], [225, 20, 30, 190], [0, 95, 255, 190], [10, 30, 90, 255]];
      p.wash.data.forEach((v, i) => { for (let c = 0; c < 4; c++) img.data[4 * i + c] = inks[v]?.[c] ?? 0; });
      og.putImageData(img, 0, 0);
      const a = at([0, 0]), b = at([size.width, size.height]);
      g.imageSmoothingEnabled = false;
      g.drawImage(ov as CanvasImageSource, a[0], a[1], b[0] - a[0], b[1] - a[1]);
      g.imageSmoothingEnabled = true;
    }
    for (const path of p.paths ?? []) {
      if (path.pts.length < 2) continue;
      for (const [ink, w] of [['rgba(255,255,255,0.75)', (path.width ?? 2) + 2], [path.color, path.width ?? 2]] as const) {
        g.strokeStyle = ink; g.lineWidth = w; g.setLineDash(path.dash ? [6, 5] : []);
        g.beginPath();
        path.pts.forEach((q, i) => { const [x, y] = at(q); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
        if (path.closed) g.closePath();
        g.stroke();
      }
      g.setLineDash([]);
    }
    for (const t of p.tags ?? []) {
      const [x, y] = at(t.at), ink = t.color ?? '#d81b60';
      if (t.dot !== false) { g.fillStyle = '#ffffff'; g.beginPath(); g.arc(x, y, 5, 0, 7); g.fill(); g.fillStyle = ink; g.beginPath(); g.arc(x, y, 3.2, 0, 7); g.fill(); }
      g.font = 'bold 13px sans-serif'; g.textBaseline = 'middle';
      const w = g.measureText(t.label).width, lx = Math.min(x + 8, left + pw - w - 4), ly = Math.max(oy + 9, Math.min(y - 9, oy + ph - 9));
      g.fillStyle = 'rgba(255,255,255,0.88)'; g.fillRect(lx - 3, ly - 8, w + 6, 16);
      g.fillStyle = ink; g.fillText(t.label, lx, ly);
    }
    if (p.rulers) {
      const step = nice(70 / s);
      g.strokeStyle = 'rgba(0,120,255,0.28)'; g.lineWidth = 1;
      for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) { g.beginPath(); g.moveTo(...at([x, y0])); g.lineTo(...at([x, y1])); g.stroke(); }
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) { g.beginPath(); g.moveTo(...at([x0, y])); g.lineTo(...at([x1, y])); g.stroke(); }
    }
    g.restore();
    if (p.rulers) {
      const step = nice(70 / s);
      g.fillStyle = '#1b2a44'; g.font = '11px sans-serif'; g.textBaseline = 'middle';
      const word = (v: number) => String(Math.round(v * 100) / 100);
      g.textAlign = 'center';
      for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) { const [a] = at([x, y0]); g.fillText(word(x), a, oy - 9); g.fillRect(a - 0.5, oy - 4, 1, 4); }
      g.textAlign = 'right';
      for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) { const [, b] = at([x0, y]); g.fillText(word(y), left - 6, b); g.fillRect(left - 4, b - 0.5, 4, 1); }
    }
    g.fillStyle = '#1b2a44'; g.font = '14px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillText(p.title, left + 2, 16, pw - 4);
    left += pw + gap;
  }
  return toDataUrl(el);
}

/** The part of a picture to show round a box, with some room, no smaller than `least` across. */
export function cropRound(box: Rect, size: { width: number; height: number }, room = 0.06, least = 40): Rect {
  const pad = Math.max(4, room * Math.max(box[2] - box[0], box[3] - box[1]));
  let [x0, y0, x1, y1] = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
  if (x1 - x0 < least) { const m = (x0 + x1) / 2; x0 = m - least / 2; x1 = m + least / 2; }
  if (y1 - y0 < least) { const m = (y0 + y1) / 2; y0 = m - least / 2; y1 = m + least / 2; }
  return [Math.max(0, x0), Math.max(0, y0), Math.min(size.width, x1), Math.min(size.height, y1)];
}

/** Up to four images in a square, each with its title. */
export async function drawQuad(list: Array<{ title: string; url: string }>, side = 620): Promise<string> {
  const got = await Promise.all(list.map((x) => loadImage(x.url)));
  const h = Math.round((side * got[0].height) / got[0].width), cols = list.length > 1 ? 2 : 1;
  const { el, g } = canvas(cols * side + (cols - 1) * 8, Math.ceil(list.length / cols) * (h + 22));
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, el.width, el.height);
  g.font = '14px sans-serif';
  got.forEach((bmp, i) => {
    const x = (i % cols) * (side + 8), y = Math.floor(i / cols) * (h + 22);
    g.drawImage(bmp, x, y + 20, side, h);
    g.fillStyle = '#1b2a44';
    g.fillText(list[i].title, x + 4, y + 15);
    bmp.close();
  });
  return toDataUrl(el);
}

/** Finished pictures set side by side in rows of `across`, as one. */
export async function gathered(urls: string[], across: number): Promise<string> {
  const pics = await Promise.all(urls.map((u) => loadImage(u))), gap = 18, rows: typeof pics[] = [];
  for (let i = 0; i < pics.length; i += across) rows.push(pics.slice(i, i + across));
  const wide = Array.from({ length: across }, (_, k) => Math.max(0, ...rows.map((row) => row[k]?.width ?? 0))), tall = rows.map((row) => Math.max(...row.map((p) => p.height)));
  const { el, g } = canvas(wide.reduce((a, b) => a + b, 0) + gap * (across - 1), tall.reduce((a, b) => a + b, 0) + gap * (rows.length - 1));
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, el.width, el.height);
  let y = 0;
  rows.forEach((row, i) => { let x = 0; row.forEach((p, k) => { g.drawImage(p, x, y); x += wide[k] + gap; p.close(); }); y += tall[i] + gap; });
  return toDataUrl(el);
}
