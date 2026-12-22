/**
 * Pictures in the page, for the assistant's image tools: an attached picture
 * decoded to pixels, and the images it sends back to Claude (a trace drawn over
 * the picture; the picture with the design's outline beside a render of it).
 */
import type { Vec2 } from '../core/types';
import type { ChatImage } from './types';
import type { Pixels } from './vision';

/** An attached picture the image tools can read. */
export interface PictureRef {
  name: string;
  width: number;
  height: number;
  /** The picture's pixels, scaled to at most `maxSide` on the longer side. */
  pixels(maxSide: number): Promise<Pixels>;
}

function canvas(w: number, h: number): { el: HTMLCanvasElement | OffscreenCanvas; g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D } {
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
  const ref: PictureRef = {
    name: img.name,
    width: img.width,
    height: img.height,
    pixels(maxSide) {
      let p = cache.get(maxSide);
      if (!p) {
        p = (async () => {
          const bmp = await createImageBitmap(img.blob);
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
  };
  refs.set(img, ref);
  return ref;
}

/** Pixels onto a canvas, through an ImageData. */
function put(px: Pixels): HTMLCanvasElement | OffscreenCanvas {
  const { el, g } = canvas(px.width, px.height);
  const data = new ImageData(new Uint8ClampedArray(px.data), px.width, px.height);
  g.putImageData(data, 0, 0);
  return el;
}

async function toDataUrl(el: HTMLCanvasElement | OffscreenCanvas): Promise<string> {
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

async function loadImage(url: string): Promise<ImageBitmap> {
  const blob = await (await fetch(url)).blob();
  return createImageBitmap(blob);
}

/**
 * Side by side: the picture cut round its subject with the design's outline drawn
 * over it (scaled to the subject's height and centred on it), and a render of the
 * design from the same view.
 */
export async function drawComparison(px: Pixels, crop: { x0: number; y0: number; x1: number; y1: number }, outline: Vec2[][], render: string, viewName: string): Promise<string> {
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
  const moved = outline.map((ring) => ring.map(([x, y]) => [ox + (x - crop.x0) * s, oy + (y - crop.y0) * s] as Vec2));
  strokeRings(g, moved, '#1f6fff', 2.5);
  if (bmp) {
    g.drawImage(bmp, leftW + gap, head, rightW, H);
    bmp.close();
  }
  g.fillStyle = '#1b2a44';
  g.font = '14px sans-serif';
  g.fillText('Picture, model outline in blue', 4, 18, leftW - 8);
  if (bmp) g.fillText(`Model, ${viewName} view`, leftW + gap + 4, 18, W - leftW - gap - 8);
  return toDataUrl(el);
}
