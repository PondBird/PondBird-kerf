/**
 * Pictures for the assistant: a photo, sketch or drawing the user attaches,
 * pastes or drops. Each is shrunk to what Claude reads best (at most 1568 px
 * on the long side and about 1.15 megapixels) and sent as a JPEG.
 */
import type { ChatImage } from './types';

const MAX_SIDE = 1568;
const MAX_PIXELS = 1_150_000;
/** The copy kept in the page to look closer at and to measure. */
const FULL_SIDE = 3000;
/** Bigger files than this are refused before decoding. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export function isImageFile(f: Blob): boolean {
  return f.type.startsWith('image/');
}

function blobToBase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('Could not read the picture.'));
    r.readAsDataURL(b);
  });
}

/** The scale that keeps a picture within the size Claude reads best. */
export function fitScale(width: number, height: number): number {
  return Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
}

export async function prepareImage(file: Blob, name = 'picture'): Promise<ChatImage> {
  if (!isImageFile(file)) throw new Error(`${name} is not a picture. Use a JPEG, PNG, WebP or GIF.`);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${name} is larger than 20 MB. Use a smaller picture.`);
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(`${name} could not be opened. Use a JPEG, PNG, WebP or GIF (iPhone HEIC photos: export as JPEG first).`);
  }
  const draw = (s: number, quality: number): Promise<{ blob: Blob; w: number; h: number }> => {
    const w = Math.max(1, Math.round(bmp.width * s));
    const h = Math.max(1, Math.round(bmp.height * s));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d')!;
    // transparent drawings go on white, as on paper
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, w, h);
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve({ blob: b, w, h }) : reject(new Error(`${name} could not be prepared.`))), 'image/jpeg', quality));
  };
  const s = fitScale(bmp.width, bmp.height), big = Math.min(1, FULL_SIDE / Math.max(bmp.width, bmp.height));
  const { blob, w, h } = await draw(s, 0.88);
  const full = big > 1.15 * s ? (await draw(big, 0.92).catch(() => null))?.blob : undefined;
  bmp.close();
  return { blob, mediaType: 'image/jpeg', base64: await blobToBase64(blob), url: URL.createObjectURL(blob), name, width: w, height: h, ...(full ? { full } : {}) };
}

/**
 * How the pictures are named in the conversation Claude keeps reading later, with
 * their numbers in it (the image tools take the number). `first` is the number of
 * the first of them.
 */
export function imageNote(images: ChatImage[], first = 1): string {
  if (!images.length) return '';
  const names = images.map((i, k) => `picture ${first + k} (${i.name}, ${i.width}×${i.height} px)`).join(', ');
  return `[The user attached ${images.length === 1 ? 'a picture' : `${images.length} pictures`} with this message: ${names}. The picture commands take a picture's number, and places in it as pixels of that size.]`;
}
