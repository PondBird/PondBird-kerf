/**
 * The designs gallery, for Kerf Pro accounts: publish a design with a picture, a title and
 * a description; browse what others published, newest or most liked first; open or
 * download a copy; give a thumbs up. A published design is a copy taken when it was
 * published, and publishing the same design again updates it. Its author can take it down
 * at any time, Pro or not. Pictures are served to anyone with the link, so that they show
 * in a plain <img>; their ids are random and are only listed to signed-in Pro accounts.
 */
import { isPro } from './billing';
import { bump } from './db';
import { MAX_DESIGN } from './designs';
import type { Env, User } from './types';
import { apiError, json, randomToken } from './util';

type Headers = Record<string, string>;

const PAGE = 24;
const MAX_OFFSET = 2000;
/** A picture as a data URL, under about 300 KB. */
const MAX_THUMB = 400_000;
const THUMB = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
export const MAX_PUBLISHED = 200;
const PUBLISH_PER_DAY = 30;
const ID = /^g_[A-Za-z0-9_-]{16}$/;
const DESIGN_ID = /^[A-Za-z0-9_-]{4,64}$/;
const DAY = 86_400_000;

export const validGalleryId = (id: string) => ID.test(id);

const proOnly = (cors: Headers) => apiError(402, 'kerf_pro_required', 'The designs gallery comes with Kerf Pro. Get Kerf Pro from the account menu to use it.', cors);
const notFound = (cors: Headers) => apiError(404, 'kerf_not_published', 'That design is no longer in the gallery.', cors);

interface Row {
  id: string; user_id: string; design_id: string; title: string; description: string; author: string; bodies: number;
  likes: number; downloads: number; hidden: number; created: number; updated: number; liked: number;
}

/** A listing as the website sees it; which design it came from only for its author. */
function card(r: Row, me: string) {
  const mine = r.user_id === me;
  return {
    id: r.id, title: r.title, description: r.description, author: r.author, bodies: r.bodies,
    likes: r.likes, downloads: r.downloads, liked: !!r.liked, mine, created: r.created, updated: r.updated,
    thumb: `/gallery/${r.id}/thumb?v=${r.updated}`,
    ...(mine ? { designId: r.design_id, hidden: !!r.hidden } : {}),
  };
}

const COLUMNS = `g.id, g.user_id, g.design_id, g.title, g.description, g.author, g.bodies, g.likes, g.downloads, g.hidden, g.created, g.updated,
  (l.user_id IS NOT NULL) AS liked`;

/**
 * GET /gallery?sort=new|top&q=words&offset=N, or ?mine=1 for the account's own listings
 * (which need no Pro, so a lapsed account can still take its designs down).
 */
export async function listGallery(url: URL, env: Env, user: User, cors: Headers): Promise<Response> {
  const mine = url.searchParams.get('mine') === '1';
  if (!mine && !isPro(user)) return proOnly(cors);
  const top = url.searchParams.get('sort') === 'top';
  const offset = Math.max(0, Math.min(MAX_OFFSET, Math.floor(Number(url.searchParams.get('offset')) || 0)));
  const words = (url.searchParams.get('q') ?? '').trim().slice(0, 100).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const where: string[] = [];
  const binds: unknown[] = [user.id];
  if (mine) {
    where.push('g.user_id = ?');
    binds.push(user.id);
  } else where.push('g.hidden = 0');
  for (const w of words) {
    // every word somewhere in the title, description or author
    const like = `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push("(lower(g.title) LIKE ? ESCAPE '\\' OR lower(g.description) LIKE ? ESCAPE '\\' OR lower(g.author) LIKE ? ESCAPE '\\')");
    binds.push(like, like, like);
  }
  const order = mine ? 'g.updated DESC' : top ? 'g.likes DESC, g.created DESC' : 'g.created DESC';
  const r = await env.DB.prepare(`SELECT ${COLUMNS} FROM gallery g
    LEFT JOIN gallery_likes l ON l.gallery_id = g.id AND l.user_id = ?
    WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...binds, PAGE + 1, offset).all<Row>();
  const rows = r.results.slice(0, PAGE);
  return json({ designs: rows.map((x) => card(x, user.id)), more: r.results.length > PAGE && offset + PAGE <= MAX_OFFSET }, 200, { ...cors, 'cache-control': 'no-store' });
}

async function findRow(env: Env, user: User, id: string): Promise<Row | null> {
  return env.DB.prepare(`SELECT ${COLUMNS} FROM gallery g LEFT JOIN gallery_likes l ON l.gallery_id = g.id AND l.user_id = ?
    WHERE g.id = ? AND (g.hidden = 0 OR g.user_id = ?)`).bind(user.id, id, user.id).first<Row>();
}

/** GET /gallery/:id: one listing. */
export async function getListing(env: Env, user: User, id: string, cors: Headers): Promise<Response> {
  if (!isPro(user)) return proOnly(cors);
  const r = await findRow(env, user, id);
  if (!r) return notFound(cors);
  return json({ design: card(r, user.id) }, 200, { ...cors, 'cache-control': 'no-store' });
}

/** GET /gallery/:id/design: the packed design, to open or download; counted as a download. */
export async function getPublishedDesign(env: Env, user: User, id: string, cors: Headers): Promise<Response> {
  if (!isPro(user)) return proOnly(cors);
  const r = await env.DB.prepare('SELECT user_id, title, data FROM gallery WHERE id = ? AND (hidden = 0 OR user_id = ?)')
    .bind(id, user.id).first<{ user_id: string; title: string; data: string }>();
  if (!r) return notFound(cors);
  if (r.user_id !== user.id) await env.DB.prepare('UPDATE gallery SET downloads = downloads + 1 WHERE id = ?').bind(id).run();
  return json({ title: r.title, data: r.data }, 200, { ...cors, 'cache-control': 'no-store' });
}

/** GET /gallery/:id/thumb: the picture, for <img>; no sign-in. */
export async function getThumb(env: Env, id: string): Promise<Response> {
  const r = validGalleryId(id)
    ? await env.DB.prepare('SELECT thumb_type, thumb FROM gallery WHERE id = ? AND hidden = 0').bind(id).first<{ thumb_type: string; thumb: string }>()
    : null;
  if (!r?.thumb) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  const bin = atob(r.thumb);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new Response(bytes, {
    headers: {
      'content-type': r.thumb_type,
      // the website asks with ?v=<updated>, so a changed picture has a new address
      'cache-control': 'public, max-age=31536000, immutable',
      'cross-origin-resource-policy': 'cross-origin',
      'x-content-type-options': 'nosniff',
    },
  });
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max) : '');

/** POST /gallery: publishes a design, or updates the listing it was published to before. */
export async function publish(req: Request, env: Env, user: User, cors: Headers): Promise<Response> {
  if (!isPro(user)) return proOnly(cors);
  const tooBig = () => apiError(413, 'kerf_design_too_big', 'This design is too large to publish (over 1 MB packed).', cors);
  const limit = MAX_DESIGN + MAX_THUMB + 20_000;
  if (Number(req.headers.get('content-length') ?? 0) > limit) return tooBig();
  const raw = await req.text();
  if (raw.length > limit) return tooBig();
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return apiError(400, 'kerf_bad_input', 'That is not a design.', cors);
  }
  const designId = typeof b.designId === 'string' && DESIGN_ID.test(b.designId) ? b.designId : null;
  const data = typeof b.data === 'string' && /^[zj]:/.test(b.data) ? b.data : null;
  if (!designId || !data) return apiError(400, 'kerf_bad_input', 'That is not a design.', cors);
  if (data.length > MAX_DESIGN) return tooBig();
  const title = text(b.title, 80);
  if (!title) return apiError(400, 'kerf_bad_input', 'Give the design a title.', cors);
  const description = text(b.description, 1000);
  const author = text(b.author, 60);
  const bodies = Math.max(0, Math.min(1_000_000, Math.round(Number(b.bodies) || 0)));
  const pic = typeof b.thumb === 'string' && b.thumb.length <= MAX_THUMB ? THUMB.exec(b.thumb) : null;
  if (!pic) return apiError(400, 'kerf_bad_input', 'The picture of the design is missing or too large.', cors);

  const existing = await env.DB.prepare('SELECT id FROM gallery WHERE user_id = ? AND design_id = ?').bind(user.id, designId).first<{ id: string }>();
  if (!existing) {
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM gallery WHERE user_id = ?').bind(user.id).first<{ n: number }>();
    if ((n?.n ?? 0) >= MAX_PUBLISHED) {
      return apiError(507, 'kerf_gallery_full', `You have published ${MAX_PUBLISHED} designs, the most one account can. Take some down to publish more.`, cors);
    }
  }
  if (await bump(env.DB, `g:${user.id}`, Math.floor(Date.now() / DAY)) > PUBLISH_PER_DAY) {
    return apiError(429, 'kerf_slow_down', 'You have published a lot today. Try again tomorrow.', cors);
  }
  const now = Date.now();
  const id = existing?.id ?? `g_${randomToken(12)}`;
  await env.DB.prepare(`INSERT INTO gallery (id, user_id, design_id, title, description, author, bodies, data, size, thumb_type, thumb, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, design_id) DO UPDATE SET title = excluded.title, description = excluded.description, author = excluded.author,
      bodies = excluded.bodies, data = excluded.data, size = excluded.size, thumb_type = excluded.thumb_type, thumb = excluded.thumb,
      updated = excluded.updated`)
    .bind(id, user.id, designId, title, description, author, bodies, data, data.length, pic[1], pic[2], now, now).run();
  const r = await findRow(env, user, id);
  return json({ design: r ? card(r, user.id) : { id }, updated: !!existing }, existing ? 200 : 201, cors);
}

/** DELETE /gallery/:id: the author takes a design down. */
export async function unpublish(env: Env, user: User, id: string, cors: Headers): Promise<Response> {
  const r = await env.DB.prepare('SELECT user_id FROM gallery WHERE id = ?').bind(id).first<{ user_id: string }>();
  if (!r || r.user_id !== user.id) return notFound(cors);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM gallery_likes WHERE gallery_id = ?').bind(id),
    env.DB.prepare('DELETE FROM gallery_reports WHERE gallery_id = ?').bind(id),
    env.DB.prepare('DELETE FROM gallery WHERE id = ?').bind(id),
  ]);
  return json({ ok: true }, 200, cors);
}

/** PUT or DELETE /gallery/:id/like: gives or takes back a thumbs up. */
export async function like(env: Env, user: User, id: string, on: boolean, cors: Headers): Promise<Response> {
  if (!isPro(user)) return proOnly(cors);
  const r = await env.DB.prepare('SELECT user_id FROM gallery WHERE id = ? AND hidden = 0').bind(id).first<{ user_id: string }>();
  if (!r) return notFound(cors);
  if (r.user_id === user.id) return apiError(400, 'kerf_own_design', 'You cannot give your own design a thumbs up.', cors);
  await env.DB.batch([
    on
      ? env.DB.prepare('INSERT INTO gallery_likes (gallery_id, user_id, created) VALUES (?, ?, ?) ON CONFLICT (gallery_id, user_id) DO NOTHING').bind(id, user.id, Date.now())
      : env.DB.prepare('DELETE FROM gallery_likes WHERE gallery_id = ? AND user_id = ?').bind(id, user.id),
    env.DB.prepare('UPDATE gallery SET likes = (SELECT COUNT(*) FROM gallery_likes WHERE gallery_id = ?) WHERE id = ?').bind(id, id),
  ]);
  const n = await env.DB.prepare('SELECT likes FROM gallery WHERE id = ?').bind(id).first<{ likes: number }>();
  return json({ likes: n?.likes ?? 0, liked: on }, 200, cors);
}

/** POST /gallery/:id/report: flags a design for a person to look at. */
export async function report(req: Request, env: Env, user: User, id: string, cors: Headers): Promise<Response> {
  if (!isPro(user)) return proOnly(cors);
  const r = await env.DB.prepare('SELECT user_id FROM gallery WHERE id = ? AND hidden = 0').bind(id).first<{ user_id: string }>();
  if (!r) return notFound(cors);
  let reason = '';
  try {
    reason = text(((await req.json()) as { reason?: unknown })?.reason, 500);
  } catch { /* no reason given */ }
  await env.DB.prepare('INSERT INTO gallery_reports (gallery_id, user_id, reason, created) VALUES (?, ?, ?, ?) ON CONFLICT (gallery_id, user_id) DO UPDATE SET reason = excluded.reason, created = excluded.created')
    .bind(id, user.id, reason, Date.now()).run();
  return json({ ok: true }, 200, cors);
}
