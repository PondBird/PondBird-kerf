/**
 * Kerf's account server: holds Kerf accounts (email and password), which the website
 * needs to open, and lets signed-in accounts use the design assistant on the server's
 * API key, up to a daily allowance. Runs as a Cloudflare Worker with a D1
 * database. Setup: worker/README.md.
 */
import { changePassword, deleteAccount, publicUser, recover, signIn, signUp } from './account';
import { daySpend, endSession, sessionUser, tidy, touchUser, userSpend } from './db';
import { proxyMessages, usageInfo } from './proxy';
import type { Env, ExecutionContext } from './types';
import { apiError, corsHeaders, json, limits, originAllowed } from './util';

function bearer(req: Request): string {
  const h = req.headers.get('authorization') ?? '';
  return h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    const cors = corsHeaders(env, req);
    if (req.method === 'OPTIONS') {
      return originAllowed(env, req.headers.get('Origin')) ? new Response(null, { status: 204, headers: cors }) : new Response(null, { status: 403 });
    }
    // everything below is for the website only
    if (path !== '/' && !originAllowed(env, req.headers.get('Origin'))) {
      return apiError(403, 'permission_error', 'This server only answers the Kerf website.');
    }

    if (path === '/') return new Response('Kerf assistant server. Sign in from the Kerf website.', { headers: { 'content-type': 'text/plain' } });

    if (path === '/config' && req.method === 'GET') {
      return json({ model: limits(env).model, assistant: !!env.ANTHROPIC_API_KEY }, 200, cors);
    }
    if (req.method === 'POST' && path === '/auth/signup') return signUp(req, env, cors);
    if (req.method === 'POST' && path === '/auth/signin') return signIn(req, env, cors);
    if (req.method === 'POST' && path === '/auth/recover') return recover(req, env, cors);

    const session = await sessionUser(env.DB, bearer(req));
    if (!session) return apiError(401, 'kerf_signin', 'Your Kerf sign-in has ended. Sign in again.', cors);
    const { user, hash } = session;
    if (user.blocked) return apiError(403, 'kerf_blocked', 'This Kerf account has been turned off.', cors);
    if (Math.random() < 0.02) ctx.waitUntil(tidy(env.DB).catch(() => {}));

    if (path === '/me' && req.method === 'GET') {
      ctx.waitUntil(touchUser(env.DB, user.id).catch(() => {}));
      const [spent, everyone] = await Promise.all([userSpend(env.DB, user.id), daySpend(env.DB)]);
      return json({
        user: publicUser(user),
        usage: usageInfo(user, spent, everyone, env),
        model: limits(env).model,
      }, 200, { ...cors, 'cache-control': 'no-store' });
    }
    if (path === '/logout' && req.method === 'POST') {
      await endSession(env.DB, hash);
      return json({ ok: true }, 200, cors);
    }
    if (path === '/account/password' && req.method === 'POST') return changePassword(req, env, user, hash, cors);
    if (path === '/account/delete' && req.method === 'POST') return deleteAccount(req, env, user, cors);
    if (path === '/v1/messages' && req.method === 'POST') {
      return proxyMessages(req, env, ctx, user, cors, url.search);
    }
    return apiError(404, 'not_found_error', 'Not found.', cors);
  },
};
