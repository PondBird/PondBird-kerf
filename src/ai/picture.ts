/**
 * Pictures in the page, for the assistant's image tools: an attached picture
 * decoded to pixels, and the images it sends back to Claude (a trace drawn over
 * the picture; the picture with the design's outline beside a render of it).
 */
import type { Vec2, Vec3 } from '../core/types';
import type { ChatImage } from './types';
import { shrinkPixels, withoutChecker, type Mask, type Pixels } from './vision';
import type { PhotoCamera } from './camera';

/** An attached picture the image tools can read. */
export interface PictureRef {
  name: string;
  width: number;
  height: number;
  /** The picture's pixels, scaled to at most `maxSide` on the longer side (from the finest copy kept). */
  pixels(maxSide: number): Promise<Pixels>;
  /** The same for telling the subject from what is behind it: a drawn checkerboard is painted over in one plain colour. */
  plain?(maxSide: number): Promise<Pixels>;
  /** The camera it was taken with, once match_camera has found it. */
  camera?: PhotoCamera;
  /** The direction the assistant judged it to be taken from: weighed against how well rough shapes fit. */
  judged?: Vec3;
  /** The angle was measured in the picture, from marked points that agree or from its straight lines: surer than rough shapes, so it stays as it is. */
  exact?: boolean;
  /** The marked points also say where things are in the world: a drawing is moved to the picture, not the picture's camera to the drawing. */
  marked?: boolean;
  /** The object's true height or width in mm, as the assistant gave it with an angle: all the scale there is then. */
  known?: { height?: number; width?: number };
  /** The object has straight edges along its length, depth and height, so the angle can be measured: an estimate will not do. */
  cornered?: boolean;
  /** A side the assistant drew because no picture shows it: what is on it is partly guessed. */
  drawn?: boolean;
  /** The subject, where it is known without looking for it. */
  subject?: Mask;
  /** A face straightened from another picture: what it shows, and mm per pixel. */
  face?: { of: string; plane: { axis: 'x' | 'y' | 'z'; at: number }; mm: number };
}

export function canvas(w: number, h: number): { el: HTMLCanvasElement | OffscreenCanvas; g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D } {
  const el = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = el.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!g) throw new Error('This browser cannot read pictures here.');
  return { el, g };
}

const refs = new WeakMap<ChatImage, PictureRef>();

/** A picture from the chat, decoded when a tool first needs it (and kept). */
export function pictureRef(img: ChatImage): PictureRef {
  const known = refs.get(img);
  if (known) return known;
  const cache = new Map<number, Promise<Pixels>>();
  let clean: Promise<Pixels | null> | null = null;
  const ref: PictureRef = {
    name: img.name,
    width: img.width,
    height: img.height,
    pixels(maxSide) {
      let p = cache.get(maxSide);
      if (!p) {
        p = (async () => {
          const bmp = await createImageBitmap(img.full && maxSide > Math.max(img.width, img.height) ? img.full : img.blob);
          const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
          const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
          const { g } = canvas(w, h);
          g.drawImage(bmp, 0, 0, w, h);
          bmp.close();
          const d = g.getImageData(0, 0, w, h);
          return { data: d.data, width: w, height: h };
        })();
        cache.set(maxSide, p);
      }
      return p;
    },
    async plain(maxSide) {
      clean ??= ref.pixels(1600).then(withoutChecker).catch(() => null);
      const px = await clean;
      if (!px) return ref.pixels(maxSide);
      const { width: w, height: h } = await ref.pixels(maxSide);
      return w >= px.width ? (w === px.width ? px : ref.pixels(maxSide)) : shrinkPixels(px, w, h);
    },
  };
  refs.set(img, ref);
  return ref;
}

/** A picture's pixels for finding its subject: without a drawn checkerboard behind it. */
export const plainPixels = (pic: PictureRef, maxSide: number): Promise<Pixels> => (pic.plain ? pic.plain(maxSide) : pic.pixels(maxSide));

/** A picture made in the page (a face straightened, a part cut out), for the picture tools. */
export function madePicture(name: string, px: Pixels, extra: Partial<PictureRef> = {}): PictureRef {
  const cache = new Map<number, Pixels>();
  return {
    name, width: px.width, height: px.height, ...extra,
    async pixels(maxSide) {
      const s = Math.min(1, maxSide / Math.max(px.width, px.height));
      if (s >= 1) return px;
      let small = cache.get(maxSide);
      if (!small) { small = shrinkPixels(px, Math.max(1, Math.round(px.width * s)), Math.max(1, Math.round(px.height * s))); cache.set(maxSide, small); }
      return small;
    },
  };
}

/** Pixels onto a canvas, through an ImageData. */
export function put(px: Pixels): HTMLCanvasElement | OffscreenCanvas {
  const { el, g } = canvas(px.width, px.height);
  const data = new ImageData(new Uint8ClampedArray(px.data), px.width, px.height);
  g.putImageData(data, 0, 0);
  return el;
}

export async function toDataUrl(el: HTMLCanvasElement | OffscreenCanvas): Promise<string> {
  if ('convertToBlob' in el) {
    const blob = await el.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }
  return el.toDataURL('image/jpeg', 0.85);
}

function strokeRings(g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, rings: Vec2[][], color: string, width: number) {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.lineJoin = 'round';
  for (const ring of rings) {
    if (ring.length < 2) continue;
    g.beginPath();
    ring.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.stroke();
  }
}

/** The picture with the traced outline (in its pixels) drawn over it. */
export async function drawTrace(px: Pixels, rings: Vec2[][], line?: Vec2[]): Promise<string> {
  const el = put(px);
  const g = el.getContext('2d') as CanvasRenderingContext2D;
  const w = Math.max(2, Math.round(Math.max(px.width, px.height) / 220));
  strokeRings(g, rings, '#1f6fff', w);
  if (line && line.length > 1) {
    g.strokeStyle = '#d93a3a';
    g.lineWidth = w;
    g.beginPath();
    line.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  }
  return toDataUrl(el);
}

/** A picture's parts, each filled in a colour of its own over the faded picture and numbered, with bar centre lines and round parts' axes. */
export async function drawParts(px: Pixels, parts: Array<{ n: number; ring: Vec2[]; label: Vec2; line?: Vec2[] }>): Promise<string> {
  const el = put(px);
  const g = el.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = 'rgba(255,255,255,0.5)';
  g.fillRect(0, 0, px.width, px.height);
  const hues = [350, 140, 50, 210, 25, 280, 180, 315, 90, 240, 0, 160];
  const w = Math.max(1.5, Math.max(px.width, px.height) / 300);
  for (const p of parts) {
    const hue = hues[(p.n - 1) % hues.length];
    if (p.ring.length > 2) {
      g.beginPath();
      p.ring.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
      g.fillStyle = `hsla(${hue}, 85%, 50%, 0.45)`;
      g.fill();
      g.strokeStyle = `hsl(${hue}, 90%, 30%)`;
      g.lineWidth = w;
      g.stroke();
    }
    if (p.line && p.line.length > 1) {
      g.strokeStyle = `hsl(${hue}, 90%, 25%)`;
      g.setLineDash([3 * w, 2 * w]);
      g.lineWidth = w;
      g.beginPath();
      p.line.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      g.setLineDash([]);
    }
  }
  const fs = Math.max(11, Math.round(Math.max(px.width, px.height) / 34));
  g.font = `bold ${fs}px sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const p of parts) {
    const [x, y] = p.label;
    const t = String(p.n);
    const rw = g.measureText(t).width / 2 + fs * 0.35;
    g.fillStyle = 'rgba(255,255,255,0.92)';
    g.strokeStyle = '#111';
    g.lineWidth = 1;
    g.beginPath();
    g.ellipse(x, y, Math.max(rw, fs * 0.6), fs * 0.6, 0, 0, 2 * Math.PI);
    g.fill();
    g.stroke();
    g.fillStyle = '#111';
    g.fillText(t, x, y + 0.5);
  }
  return toDataUrl(el);
}

/**
 * One part seen close up: the picture round it enlarged, its outline, dashed lines where its bands of
 * shade meet (the edges between faces), and beside it how light it is across, lined up with the picture
 * (lighter to the right, or upward), its main face's level as a line.
 */
export async function drawInspect(px: Pixels, box: { x0: number; y0: number; x1: number; y1: number }, ring: Vec2[], across: 'up-down' | 'left-right', span: [number, number], cuts: number[], profile: Vec2[]): Promise<string> {
  const pad = Math.max(6, Math.round(0.12 * Math.min(box.x1 - box.x0, box.y1 - box.y0)));
  const c = { x0: Math.max(0, box.x0 - pad), y0: Math.max(0, box.y0 - pad), x1: Math.min(px.width, box.x1 + pad), y1: Math.min(px.height, box.y1 + pad) };
  const cw = c.x1 - c.x0, ch = c.y1 - c.y0;
  const wide = across === 'up-down';
  const z = Math.max(1, Math.min(760 / Math.max(cw, ch), Math.max(2, 220 / (wide ? ch : cw))));
  const W = Math.round(cw * z), H = Math.round(ch * z), plot = 190;
  const { el, g } = canvas(wide ? W + plot : W, wide ? H : H + plot);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, wide ? W + plot : W, wide ? H : H + plot);
  g.imageSmoothingEnabled = false;
  g.drawImage(put(px) as CanvasImageSource, c.x0, c.y0, cw, ch, 0, 0, W, H);
  const at = ([x, y]: Vec2): Vec2 => [(x - c.x0) * z, (y - c.y0) * z];
  const lw = Math.max(1.5, z / 2);
  if (ring.length > 2) strokeRings(g, [ring.map(at)], 'rgba(20,90,220,0.9)', lw);
  // where the bands meet, across the whole part
  g.setLineDash([4 * lw, 3 * lw]);
  g.strokeStyle = '#e02424';
  g.lineWidth = lw;
  const pos = (u: number) => (span[0] + u * (span[1] - span[0]) - (wide ? c.y0 : c.x0)) * z;
  for (const u of cuts) {
    g.beginPath();
    if (wide) { g.moveTo((box.x0 - c.x0) * z, pos(u)); g.lineTo((box.x1 - c.x0) * z, pos(u)); } else { g.moveTo(pos(u), (box.y0 - c.y0) * z); g.lineTo(pos(u), (box.y1 - c.y0) * z); }
    g.stroke();
  }
  g.setLineDash([]);
  // lightness across, lined up with the picture
  const mid = wide ? W + plot / 2 : H + plot / 2, k = (plot / 2 - 14) / Math.max(20, ...profile.map(([, v]) => Math.abs(v)));
  g.strokeStyle = '#999';
  g.lineWidth = 1;
  g.beginPath();
  if (wide) { g.moveTo(mid, pos(0)); g.lineTo(mid, pos(1)); } else { g.moveTo(pos(0), mid); g.lineTo(pos(1), mid); }
  g.stroke();
  g.strokeStyle = '#111';
  g.lineWidth = 2;
  g.beginPath();
  profile.forEach(([u, v], i) => {
    const [x, y] = wide ? [mid + v * k, pos(u)] : [pos(u), mid - v * k];
    if (i) g.lineTo(x, y); else g.moveTo(x, y);
  });
  g.stroke();
  g.fillStyle = '#111';
  g.font = '12px sans-serif';
  g.textAlign = 'center';
  if (wide) g.fillText('darker   ·   lighter', mid, Math.max(14, pos(0) - 8));
  else { g.save(); g.translate(Math.min(W - 14, pos(1) + 14), mid); g.rotate(-Math.PI / 2); g.fillText('darker   ·   lighter', 0, 0); g.restore(); }
  return toDataUrl(el);
}

/** A data URL as a bitmap. Decoded here: inside Claude a page may not request anything, its own data URLs included. */
export async function loadImage(url: string): Promise<ImageBitmap> {
  return createImageBitmap(dataUrlBlob(url));
}

/** A base64 data URL as a Blob, without a request (decoded here). */
export function dataUrlBlob(url: string): Blob {
  const [head, body] = url.split(',', 2);
  const type = /data:([^;,]+)/.exec(head)?.[1] ?? 'image/jpeg';
  const bin = atob(body ?? '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

/** What to draw over the picture: each compared pixel's difference, placed over the picture, and numbered spots. */
export interface DiffOverlay {
  /** 0 the same, 1 only in the picture, 2 only in the design. */
  data: Uint8Array;
  width: number;
  height: number;
  /** Where its frame lies on the picture, in the picture's pixels. */
  x0: number; y0: number; x1: number; y1: number;
  labels: Array<{ n: number; x: number; y: number }>;
}

/**
 * Side by side: the picture cut round its subject with the differences coloured
 * over it (red where the picture has material the design does not, blue the other
 * way) and numbered, the design's outline in dark blue, and a render of the design
 * from the same view.
 */
export async function drawComparison(px: Pixels, crop: { x0: number; y0: number; x1: number; y1: number }, outline: Vec2[][], render: string, viewName: string, overlay?: DiffOverlay): Promise<string> {
  const H = 440, gap = 16, head = 26;
  const cw = crop.x1 - crop.x0, ch = crop.y1 - crop.y0;
  // a tall, narrow subject is drawn smaller rather than stretched sideways
  const s = Math.min(H / ch, 720 / cw);
  const picW = Math.round(cw * s), picH = Math.round(ch * s);
  const bmp = render ? await loadImage(render).catch(() => null) : null;
  const rightW = bmp ? Math.round((bmp.width * H) / bmp.height) : 0;
  // each half is at least wide enough for its caption, the picture centred in its half
  const leftW = Math.max(picW, 230);
  const W = leftW + (bmp ? gap + Math.max(rightW, 160) : 0);
  const { el, g } = canvas(W, H + head);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H + head);
  const ox = Math.round((leftW - picW) / 2), oy = head + Math.round((H - picH) / 2);
  g.drawImage(put(px) as CanvasImageSource, crop.x0, crop.y0, cw, ch, ox, oy, picW, picH);
  if (overlay) {
    // the picture faded, so the coloured differences stand out on any colour of subject
    g.fillStyle = 'rgba(255,255,255,0.55)';
    g.fillRect(ox, oy, picW, picH);
  }
  const at = (x: number, y: number): Vec2 => [ox + (x - crop.x0) * s, oy + (y - crop.y0) * s];
  g.save();
  g.beginPath();
  g.rect(ox, oy, picW, picH);
  g.clip();
  if (overlay) {
    const { el: ov, g: og } = canvas(overlay.width, overlay.height);
    const img = og.createImageData(overlay.width, overlay.height);
    for (let i = 0; i < overlay.data.length; i++) {
      const v = overlay.data[i];
      if (!v) continue;
      const k = i * 4;
      if (v === 1) { img.data[k] = 225; img.data[k + 1] = 20; img.data[k + 2] = 30; img.data[k + 3] = 225; }
      else { img.data[k] = 0; img.data[k + 1] = 95; img.data[k + 2] = 255; img.data[k + 3] = 225; }
    }
    og.putImageData(img, 0, 0);
    const [ax, ay] = at(overlay.x0, overlay.y0), [bx, by] = at(overlay.x1, overlay.y1);
    g.imageSmoothingEnabled = false;
    g.drawImage(ov as CanvasImageSource, ax, ay, bx - ax, by - ay);
    g.imageSmoothingEnabled = true;
  }
  strokeRings(g, outline.map((ring) => ring.map(([x, y]) => at(x, y))), overlay ? '#0b2a6b' : '#1f6fff', overlay ? 1.5 : 2.5);
  g.restore();
  if (overlay) {
    g.font = 'bold 13px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    // each number just outside its spot, away from the middle, with a short line to it
    const [mx, my] = [ox + picW / 2, oy + picH / 2];
    for (const l of overlay.labels) {
      const [x, y] = at(l.x, l.y);
      const d = Math.hypot(x - mx, y - my) || 1;
      const lx = Math.min(Math.max(x + ((x - mx) / d) * 20, ox + 10), ox + picW - 10);
      const ly = Math.min(Math.max(y + ((y - my) / d) * 20, oy + 10), oy + picH - 10);
      g.strokeStyle = '#1b2a44';
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(lx, ly);
      g.stroke();
      const cx = lx, cy = ly;
      g.fillStyle = '#ffffff';
      g.strokeStyle = '#1b2a44';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(cx, cy, 9, 0, 2 * Math.PI);
      g.fill();
      g.stroke();
      g.fillStyle = '#1b2a44';
      g.fillText(String(l.n), cx, cy + 0.5);
    }
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
  }
  if (bmp) {
    g.drawImage(bmp, leftW + gap, head, rightW, H);
    bmp.close();
  }
  g.fillStyle = '#1b2a44';
  g.font = '14px sans-serif';
  g.fillText(overlay ? 'Picture: red only here, blue only in model' : 'Picture, model outline in blue', 4, 18, leftW - 8);
  if (bmp) g.fillText(`Model, ${/^[a-z]+$/.test(viewName) ? `${viewName} view` : viewName}`, leftW + gap + 4, 18, W - leftW - gap - 8);
  return toDataUrl(el);
}
