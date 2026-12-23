/**
 * The designs gallery on Kerf's server, for Kerf Pro accounts: browse, publish, take down,
 * thumbs up, report, and fetch a published design to open or download. The server checks
 * the plan; this module only speaks to it (worker/src/gallery.ts).
 */
import { SERVER, accountRequest } from './account';
import { docFrom, docText } from './core/doc-text';
import { pack, unpack } from './designs';
import type { Doc } from './core/types';

export interface Listing {
  id: string;
  title: string;
  description: string;
  /** The name shown with it; '' when its author gave none. */
  author: string;
  bodies: number;
  likes: number;
  downloads: number;
  /** True when this account gave it a thumbs up. */
  liked: boolean;
  /** True when this account published it. */
  mine: boolean;
  created: number;
  updated: number;
  /** The picture's address on the server. */
  thumb: string;
  /** For the author: which of their designs it came from, and whether it was taken down. */
  designId?: string;
  hidden?: boolean;
}

export const thumbUrl = (l: Listing) => `${SERVER}${l.thumb}`;
export const byline = (l: Listing) => (l.author ? `by ${l.author}` : 'by a Kerf designer');

export interface Browse { sort?: 'new' | 'top'; q?: string; offset?: number; mine?: boolean }

export function browse(o: Browse = {}): Promise<{ designs: Listing[]; more: boolean }> {
  const q = new URLSearchParams();
  if (o.mine) q.set('mine', '1');
  if (o.sort === 'top') q.set('sort', 'top');
  if (o.q?.trim()) q.set('q', o.q.trim());
  if (o.offset) q.set('offset', String(o.offset));
  const qs = q.toString();
  return accountRequest('GET', `/gallery${qs ? `?${qs}` : ''}`);
}

export interface NewListing { designId: string; title: string; description: string; author: string; doc: Doc; thumb: string }

/** Publishes a design, or updates its listing when it was published before. */
export async function publishDesign(p: NewListing): Promise<{ design: Listing; updated: boolean }> {
  return accountRequest('POST', '/gallery', {
    designId: p.designId, title: p.title, description: p.description, author: p.author,
    bodies: p.doc.order.length, data: await pack(docText(p.doc)), thumb: p.thumb,
  });
}

export function takeDown(id: string): Promise<unknown> {
  return accountRequest('DELETE', `/gallery/${encodeURIComponent(id)}`);
}

export function setLike(id: string, on: boolean): Promise<{ likes: number; liked: boolean }> {
  return accountRequest(on ? 'PUT' : 'DELETE', `/gallery/${encodeURIComponent(id)}/like`);
}

export function reportListing(id: string, reason: string): Promise<unknown> {
  return accountRequest('POST', `/gallery/${encodeURIComponent(id)}/report`, { reason });
}

/** A published design, unpacked; counted as a download. Throws if it is not a design. */
export async function fetchPublished(id: string): Promise<{ title: string; doc: Doc }> {
  const r = await accountRequest<{ title: string; data: string }>('GET', `/gallery/${encodeURIComponent(id)}/design`);
  const doc = docFrom(await unpack(r.data));
  if (!doc) throw new Error('not a design');
  return { title: r.title, doc };
}
