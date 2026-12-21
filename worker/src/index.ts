/**
 * Kerf's account server: holds Kerf accounts (email and password), which the website
 * needs to open, and their saved designs. Kerf Pro, a monthly subscription sold through
 * Stripe, adds the design assistant on the server's API key (up to a daily allowance), all
 * components, and the designs gallery. Runs as a Cloudflare Worker with a D1 database.
 * Setup: worker/README.md.
 */
import { changePassword, checkReset, deleteAccount, forgotPassword, publicUser, recover, resetPassword, signIn, signUp } from './account';
import { allowanceMonth, billingOn, openPortal, planInfo, planStale, refreshPlan, startCheckout, stripeWebhook, syncPlan } from './billing';
import { deleteDesign, getDesign, listDesigns, putDesign, validDesignId } from './designs';
import { emailOn } from './email';
import { bump, endSession, freeDaySpend, monthSpend, sessionUser, tidy, touchUser, userSpend } from './db';
import { getListing, getPublishedDesign, getThumb, like, listGallery, publish, report, unpublish, validGalleryId } from './gallery';
import { monthlyAllowanceOf, proxyMessages, usageInfo } from './proxy';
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

    // from Stripe and from <img>, not from the website's scripts: no Origin to check
    if (path === '/stripe/webhook' && req.method === 'POST') return stripeWebhook(req, env);
    const pic = /^\/gallery\/([^/]+)\/thumb$/.exec(path);
    if (pic && req.method === 'GET') return getThumb(env, decodeURIComponent(pic[1]));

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
      const lim = limits(env);
      return json({
        model: lim.model, assistant: !!env.ANTHROPIC_API_KEY, email: emailOn(env),
        // Kerf Pro: on sale, its daily assistant allowance, and the models it may choose
        pro: billingOn(env), proDaily: lim.proDaily, proMonthly: lim.proMonthly, proModels: lim.proModels, freeDaily: lim.userDaily,
      }, 200, cors);
    }
    if (req.method === 'POST' && path === '/auth/signup') return signUp(req, env, cors);
    if (req.method === 'POST' && path === '/auth/signin') return signIn(req, env, cors);
    if (req.method === 'POST' && path === '/auth/recover') return recover(req, env, cors);
    if (req.method === 'POST' && path === '/auth/forgot') return forgotPassword(req, env, ctx, cors);
    if (req.method === 'POST' && path === '/auth/reset/check') return checkReset(req, env, cors);
    if (req.method === 'POST' && path === '/auth/reset') return resetPassword(req, env, cors);

    const session = await sessionUser(env.DB, bearer(req));
    if (!session) return apiError(401, 'kerf_signin', 'Your Kerf sign-in has ended. Sign in again.', cors);
    let { user } = session;
    const { hash } = session;
    if (user.blocked) return apiError(403, 'kerf_blocked', 'This Kerf account has been turned off.', cors);
    if (Math.random() < 0.02) ctx.waitUntil(tidy(env.DB).catch(() => {}));

    if (path === '/me' && req.method === 'GET') {
      ctx.waitUntil(touchUser(env.DB, user.id).catch(() => {}));
      // the period paid for has ended: ask Stripe whether it renewed (at most once an hour)
      if (planStale(user) && await bump(env.DB, `p:${user.id}`, Math.floor(Date.now() / 3_600_000)) === 1) {
        user = await refreshPlan(env, user).catch(() => user);
      }
      const [spent, everyone, month] = await Promise.all([userSpend(env.DB, user.id), freeDaySpend(env.DB),
        monthlyAllowanceOf(user, env) > 0 ? monthSpend(env.DB, user.id, allowanceMonth(user).from) : 0]);
      return json({
        user: publicUser(user),
        usage: usageInfo(user, spent, everyone, env, month),
        model: limits(env).model,
        plan: planInfo(user),
      }, 200, { ...cors, 'cache-control': 'no-store' });
    }
    if (path.startsWith('/billing/') && req.method === 'POST') {
      if (await bump(env.DB, `b:${user.id}`, Math.floor(Date.now() / 60_000)) > 10) {
        return apiError(429, 'kerf_slow_down', 'Too many requests in a minute. Wait a moment, then try again.', cors);
      }
      if (path === '/billing/checkout') return startCheckout(req, env, user, cors);
      if (path === '/billing/portal') return openPortal(req, env, user, cors);
      if (path === '/billing/sync') return syncPlan(req, env, user, cors);
    }
    if (path === '/gallery') {
      if (req.method === 'GET') return listGallery(url, env, user, cors);
      if (req.method === 'POST') return publish(req, env, user, cors);
    }
    const g = /^\/gallery\/([^/]+)(\/(?:design|like|report))?$/.exec(path);
    if (g) {
      const id = decodeURIComponent(g[1]);
      if (!validGalleryId(id)) return apiError(404, 'kerf_not_published', 'That design is no longer in the gallery.', cors);
      const sub = g[2] ?? '';
      if (sub === '' && req.method === 'GET') return getListing(env, user, id, cors);
      if (sub === '' && req.method === 'DELETE') return unpublish(env, user, id, cors);
      if (sub === '/design' && req.method === 'GET') return getPublishedDesign(env, user, id, cors);
      if (sub === '/like' && (req.method === 'PUT' || req.method === 'DELETE')) return like(env, user, id, req.method === 'PUT', cors);
      if (sub === '/report' && req.method === 'POST') return report(req, env, user, id, cors);
    }
    if (path === '/logout' && req.method === 'POST') {
      await endSession(env.DB, hash);
      return json({ ok: true }, 200, cors);
    }
    if (path === '/account/password' && req.method === 'POST') return changePassword(req, env, user, hash, cors);
    if (path === '/account/delete' && req.method === 'POST') return deleteAccount(req, env, user, cors);
    if (path === '/designs' && req.method === 'GET') return listDesigns(env, user, cors);
    if (path.startsWith('/designs/')) {
      const id = decodeURIComponent(path.slice('/designs/'.length));
      if (!validDesignId(id)) return apiError(404, 'not_found_error', 'Not found.', cors);
      if (req.method === 'GET') return getDesign(env, user, id, cors);
      if (req.method === 'PUT') return putDesign(req, env, user, id, cors);
      if (req.method === 'DELETE') return deleteDesign(req, env, user, id, cors);
    }
    if (path === '/v1/messages' && req.method === 'POST') {
      return proxyMessages(req, env, ctx, user, cors, url.search);
    }
    return apiError(404, 'not_found_error', 'Not found.', cors);
  },
};
