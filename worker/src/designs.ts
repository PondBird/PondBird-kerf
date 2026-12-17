/**
 * Each account's designs, so they open on any device the account signs in on. The
 * browser packs a design (gzipped JSON) and sends it with when it last changed; the
 * latest change wins, so an older copy arriving late does not overwrite a newer one.
 * A deleted design is kept as a marker for a while, so other devices drop their copies.
 */
import type { Env, User } from './types';
import { apiError, json } from './util';

type Headers = Record<string, string>;

/** Largest packed design: D1 keeps rows up to 2 MB. */
export const MAX_DESIGN = 1_000_000;
/** All of an account's designs together, and how many. */
export const MAX_TOTAL = 50_000_000;
export const MAX_DESIGNS = 1000;
const ID = /^[A-Za-z0-9_-]{4,64}$/;
const DAY = 86_400_000;

export const validDesignId = (id: string) => ID.test(id);

interface Row { id: string; name: string; bodies: number; updated: number; deleted: number }

export async function listDesigns(env: Env, user: User, cors: Headers): Promise<Response> {
  const r = await env.DB.prepare('SELECT id, name, bodies, updated, deleted FROM designs WHERE user_id = ? ORDER BY updated DESC').bind(user.id).all<Row>();
  return json({ designs: r.results.map((d) => ({ id: d.id, name: d.name, bodies: d.bodies, updated: d.updated, deleted: !!d.deleted })) }, 200, { ...cors, 'cache-control': 'no-store' });
}

export async function getDesign(env: Env, user: User, id: string, cors: Headers): Promise<Response> {
  const d = await env.DB.prepare('SELECT id, name, bodies, updated, data FROM designs WHERE user_id = ? AND id = ? AND deleted = 0')
    .bind(user.id, id).first<Row & { data: string }>();
  if (!d) return apiError(404, 'kerf_no_design', 'That design is not in your account. It may have been deleted on another device.', cors);
  return json(d, 200, { ...cors, 'cache-control': 'no-store' });
}

/** A change time from the browser, no later than a day ahead of this server's clock. */
function changeTime(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.round(n), Date.now() + DAY);
}

export async function putDesign(req: Request, env: Env, user: User, id: string, cors: Headers): Promise<Response> {
  const tooBig = () => apiError(413, 'kerf_design_too_big', 'This design is too large to save to your account (over 1 MB packed). Use File, Save to file to keep a copy.', cors);
  if (Number(req.headers.get('content-length') ?? 0) > MAX_DESIGN + 4096) return tooBig();
  const text = await req.text();
  if (text.length > MAX_DESIGN + 4096) return tooBig();
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return apiError(400, 'kerf_bad_input', 'That is not a design.', cors);
  }
  const data = typeof b.data === 'string' && /^[zj]:/.test(b.data) ? b.data : null;
  const updated = changeTime(b.updated);
  if (!data || !updated) return apiError(400, 'kerf_bad_input', 'That is not a design.', cors);
  if (data.length > MAX_DESIGN) return tooBig();
  const name = typeof b.name === 'string' ? b.name.slice(0, 200) : '';
  const bodies = Math.max(0, Math.min(1_000_000, Math.round(Number(b.bodies) || 0)));
  const used = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM designs WHERE user_id = ? AND deleted = 0 AND id != ?')
    .bind(user.id, id).first<{ n: number; bytes: number }>();
  if ((used?.n ?? 0) >= MAX_DESIGNS || (used?.bytes ?? 0) + data.length > MAX_TOTAL) {
    return apiError(507, 'kerf_account_full', 'Your Kerf account has no room for more designs. Delete some in File, My designs.', cors);
  }
  const r = await env.DB.prepare(`INSERT INTO designs (user_id, id, name, bodies, updated, size, data, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT (user_id, id) DO UPDATE SET name = excluded.name, bodies = excluded.bodies, updated = excluded.updated,
      size = excluded.size, data = excluded.data, deleted = 0
    WHERE excluded.updated >= designs.updated`)
    .bind(user.id, id, name, bodies, updated, data.length, data).run();
  if (!r.meta.changes) {
    // a newer change is already here, from another device
    const now = await env.DB.prepare('SELECT updated, deleted FROM designs WHERE user_id = ? AND id = ?').bind(user.id, id).first<{ updated: number; deleted: number }>();
    return json({ saved: false, updated: now?.updated ?? 0, deleted: !!now?.deleted }, 409, cors);
  }
  return json({ saved: true, updated }, 200, cors);
}

export async function deleteDesign(req: Request, env: Env, user: User, id: string, cors: Headers): Promise<Response> {
  let b: Record<string, unknown> = {};
  try { b = await req.json() as Record<string, unknown>; } catch { /* no body: now */ }
  const when = changeTime(b?.updated) ?? Date.now();
  await env.DB.prepare(`INSERT INTO designs (user_id, id, updated, deleted) VALUES (?, ?, ?, 1)
    ON CONFLICT (user_id, id) DO UPDATE SET deleted = 1, data = NULL, size = 0, updated = excluded.updated
    WHERE excluded.updated >= designs.updated`).bind(user.id, id, when).run();
  return json({ ok: true }, 200, cors);
}
