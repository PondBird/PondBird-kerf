import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { d1 } from './d1';
import worker from '../worker/src/index';
import { allowanceMonth, verifySignature } from '../worker/src/billing';
import type { Env, User } from '../worker/src/types';
import { addMonths } from '../worker/src/util';
import { COMPONENTS, FREE_COMPONENTS } from '../src/core/components';

const SITE = 'https://kerfcreate.com';
const BASE = 'https://kerf-assistant.example.workers.dev';
const STRIPE = 'https://stripe.test';
const WHSEC = 'whsec_test_secret';

let env: Env & { DB: ReturnType<typeof d1> };
const ctx = { waitUntil: (p: Promise<unknown>) => { void p; } };
const call = (path: string, init: RequestInit & { origin?: string | null } = {}) => {
  const headers = new Headers(init.headers);
  if (init.origin !== null) headers.set('Origin', init.origin ?? SITE);
  return worker.fetch(new Request(`${BASE}${path}`, { ...init, headers }), env, ctx);
};
const keyFor = (p: string) => (p + '_'.repeat(43)).slice(0, 43);
const json = (path: string, method: string, body: unknown, token = '', headers: Record<string, string> = {}) => call(path, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.9', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
});
const get = (path: string, token: string) => call(path, { headers: { authorization: `Bearer ${token}` } });

let n = 0;
async function account(name = 'Ada') {
  n++;
  const r = await json('/auth/signup', 'POST', { email: `user${n}@example.com`, name, key: keyFor(`pw${n}`) });
  expect(r.status).toBe(200);
  const { token } = await r.json() as { token: string };
  const id = (env.DB.raw.prepare('SELECT id FROM users WHERE email = ?').get(`user${n}@example.com`) as { id: string }).id;
  return { token, id };
}
const makePro = (id: string) => env.DB.raw.prepare('UPDATE users SET pro_grant = 1 WHERE id = ?').run(id);

/** Stripe, played here: subscriptions by id, checkout sessions by id, and every request made. */
let stripe: { subs: Record<string, object>; sessions: Record<string, object>; calls: { method: string; url: string; body: URLSearchParams }[] };
let anthropic: { headers: Headers; body: any }[];

function stubNetwork() {
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    if (u.startsWith(STRIPE)) {
      const method = init.method ?? 'GET';
      stripe.calls.push({ method, url: u, body: new URLSearchParams(typeof init.body === 'string' ? init.body : '') });
      const path = new URL(u).pathname;
      const reply = (status: number, data: object) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
      if (path === '/v1/checkout/sessions' && method === 'POST') return reply(200, { id: 'cs_test_1', url: 'https://checkout.stripe.test/c/cs_test_1' });
      if (path === '/v1/billing_portal/sessions' && method === 'POST') return reply(200, { url: 'https://billing.stripe.test/p/1' });
      let m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(path);
      if (m) return stripe.sessions[m[1]] ? reply(200, stripe.sessions[m[1]]) : reply(404, { error: { message: 'No such session' } });
      m = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(path);
      if (m && method === 'GET') return stripe.subs[m[1]] ? reply(200, stripe.subs[m[1]]) : reply(404, { error: { message: 'No such subscription' } });
      if (m && method === 'DELETE') return reply(200, { ...stripe.subs[m[1]], status: 'canceled' });
      return reply(404, { error: { message: `unexpected ${method} ${path}` } });
    }
    anthropic.push({ headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    const events = [
      { type: 'message_start', message: { id: 'm', model: anthropic.at(-1)!.body.model, role: 'assistant', content: [], usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 100 } },
      { type: 'message_stop' },
    ];
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  });
}

/** HMAC-SHA256 in hex, as Stripe signs. */
async function hmac(secret: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const signed = async (payload: object, t = Math.floor(Date.now() / 1000), secret = WHSEC) => {
  const body = JSON.stringify(payload);
  return { body, header: `t=${t},v1=${await hmac(secret, `${t}.${body}`)}` };
};
const hook = async (payload: object, header?: string) => {
  const s = await signed(payload);
  return call('/stripe/webhook', { method: 'POST', origin: null, body: s.body, headers: { 'stripe-signature': header ?? s.header } });
};
const DAY = 86_400;
const sub = (id: string, user: string, status = 'active', extra: object = {}) => ({
  id, object: 'subscription', customer: 'cus_ada', status, cancel_at_period_end: false, metadata: { kerf_user: user },
  items: { data: [{ price: { id: 'price_pro' }, current_period_end: Math.floor(Date.now() / 1000) + 30 * DAY }] }, ...extra,
});

beforeEach(() => {
  env = {
    DB: d1(), ANTHROPIC_API_KEY: 'sk-ant-server', SESSION_SECRET: 'secret-secret', ALLOWED_ORIGINS: `${SITE},http://localhost:5173`,
    MODEL: 'claude-haiku-5-5', DAILY_USD: '3', PER_MINUTE: '40', MAX_TOKENS: '32000', UPSTREAM: 'https://anthropic.test',
    STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_PRICE: 'price_pro', STRIPE_API: STRIPE,
  };
  stripe = { subs: {}, sessions: {}, calls: [] };
  anthropic = [];
  stubNetwork();
});
afterEach(() => { vi.unstubAllGlobals(); });

const ask = (token: string, body: object = {}, headers: Record<string, string> = {}) => json('/v1/messages', 'POST',
  { model: 'claude-haiku-5-5', max_tokens: 1000, stream: true, messages: [{ role: 'user', content: 'hi' }], ...body }, token,
  { 'anthropic-version': '2023-06-01', ...headers });

describe('Kerf Pro: the plan', () => {
  it('keeps the assistant for Kerf Pro: a free account is told so, and nothing reaches Anthropic', async () => {
    const { token } = await account();
    const me = await (await get('/me', token)).json();
    expect(me.plan).toEqual({ pro: false, status: '', until: null, cancels: false, granted: false, manage: false });
    expect(me.usage.included).toBe(false);
    const r = await ask(token);
    expect(r.status).toBe(402);
    expect((await r.json()).error.type).toBe('kerf_pro_required');
    expect(anthropic).toHaveLength(0);
  });

  it('says when Kerf Pro is on sale', async () => {
    expect((await (await call('/config')).json()).pro).toBe(true);
    env.STRIPE_PRICE = '';
    expect((await (await call('/config')).json()).pro).toBe(false);
  });

  it('starts a Stripe Checkout for this account, coming back to the website only', async () => {
    const { token, id } = await account();
    const r = await json('/billing/checkout', 'POST', { return: `${SITE}/app/?x=1#y` }, token);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ url: 'https://checkout.stripe.test/c/cs_test_1' });
    const c = stripe.calls[0];
    expect(c.method).toBe('POST');
    expect(c.body.get('mode')).toBe('subscription');
    expect(c.body.get('line_items[0][price]')).toBe('price_pro');
    expect(c.body.get('client_reference_id')).toBe(id);
    expect(c.body.get('subscription_data[metadata][kerf_user]')).toBe(id);
    expect(c.body.get('customer_email')).toBe(`user${n}@example.com`);
    expect(c.body.get('success_url')).toBe(`${SITE}/app/?pro=done&session_id={CHECKOUT_SESSION_ID}`);
    expect(c.body.get('cancel_url')).toBe(`${SITE}/app/?pro=cancel`);
    // somewhere else to come back to is refused
    expect((await json('/billing/checkout', 'POST', { return: 'https://evil.example/app/' }, token)).status).toBe(400);
    env.STRIPE_SECRET_KEY = '';
    expect((await (await json('/billing/checkout', 'POST', { return: `${SITE}/app/` }, token)).json()).error.type).toBe('kerf_billing_off');
  });

  it('turns Kerf Pro on from a signed webhook, and refuses unsigned, wrongly signed and old ones', async () => {
    const { token, id } = await account();
    stripe.subs.sub_1 = sub('sub_1', id);
    const event = { type: 'customer.subscription.created', data: { object: { id: 'sub_1' } } };
    expect((await hook(event, 't=1,v1=00')).status).toBe(400);
    expect((await hook(event, (await signed(event, undefined, 'whsec_other')).header)).status).toBe(400);
    expect((await hook(event, (await signed(event, Math.floor(Date.now() / 1000) - 3600)).header)).status).toBe(400);
    expect((await call('/stripe/webhook', { method: 'POST', origin: null, body: JSON.stringify(event) })).status).toBe(400);
    expect((await get('/me', token).then((r) => r.json())).plan.pro).toBe(false);

    expect((await hook(event)).status).toBe(200);
    const me = await (await get('/me', token)).json();
    expect(me.plan).toMatchObject({ pro: true, status: 'active', cancels: false, granted: false, manage: true });
    expect(me.plan.until).toBeGreaterThan(Date.now() + 29 * DAY * 1000);
    expect(me.usage).toMatchObject({ used: 0, included: true, everyoneFull: false });
  });

  it('checks a signature like Stripe does', async () => {
    const body = '{"a":1}';
    const t = 1_700_000_000;
    const good = await hmac(WHSEC, `${t}.${body}`);
    expect(await verifySignature(body, `t=${t},v1=bad,v1=${good}`, WHSEC, t * 1000)).toBe(true);
    expect(await verifySignature(body, `t=${t},v0=${good}`, WHSEC, t * 1000)).toBe(false);
    expect(await verifySignature('{"a":2}', `t=${t},v1=${good}`, WHSEC, t * 1000)).toBe(false);
    expect(await verifySignature(body, `t=${t},v1=${good}`, WHSEC, (t + 301) * 1000)).toBe(false);
  });

  it('picks up the subscription straight away when the website comes back from checkout', async () => {
    const { token, id } = await account();
    stripe.subs.sub_2 = sub('sub_2', id);
    stripe.sessions.cs_test_2 = { id: 'cs_test_2', client_reference_id: id, subscription: 'sub_2' };
    stripe.sessions.cs_test_other = { id: 'cs_test_other', client_reference_id: 'u_someone_else', subscription: 'sub_2' };
    // someone else's checkout does not count
    expect((await (await json('/billing/sync', 'POST', { session: 'cs_test_other' }, token)).json()).plan.pro).toBe(false);
    const r = await (await json('/billing/sync', 'POST', { session: 'cs_test_2' }, token)).json();
    expect(r.plan).toMatchObject({ pro: true, status: 'active' });
  });

  it('follows renewals, cancelling at the period end, failed payments and the end', async () => {
    const { token, id } = await account();
    const plan = async () => (await (await get('/me', token)).json()).plan;
    const update = (s: object) => {
      stripe.subs.sub_3 = s;
      return hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_3' } } });
    };
    await update(sub('sub_3', id));
    await update(sub('sub_3', id, 'active', { cancel_at_period_end: true }));
    expect(await plan()).toMatchObject({ pro: true, cancels: true });
    await update(sub('sub_3', id, 'past_due'));
    expect(await plan()).toMatchObject({ pro: true, status: 'past_due' });
    stripe.subs.sub_3 = sub('sub_3', id, 'canceled');
    await hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_3' } } });
    expect(await plan()).toMatchObject({ pro: false, status: 'canceled' });
    // news of an older, ended subscription does not end a newer, live one
    stripe.subs.sub_4 = sub('sub_4', id);
    await hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_4' } } });
    expect(await plan()).toMatchObject({ pro: true });
    await hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_3' } } });
    expect(await plan()).toMatchObject({ pro: true, status: 'active' });
    // a subscription to something else sold on the same Stripe account is not Kerf Pro
    stripe.subs.sub_5 = { ...sub('sub_5', id, 'canceled'), items: { data: [{ price: { id: 'price_other' } }] } };
    await hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_5' } } });
    expect(await plan()).toMatchObject({ pro: true });
  });

  it('asks Stripe again when the stored period has ended, at most once an hour', async () => {
    const { token, id } = await account();
    stripe.subs.sub_6 = sub('sub_6', id);
    await hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_6' } } });
    env.DB.raw.prepare('UPDATE users SET plan_until = ? WHERE id = ?').run(Date.now() - 1000, id);
    stripe.subs.sub_6 = sub('sub_6', id, 'canceled');
    stripe.calls = [];
    expect((await (await get('/me', token)).json()).plan.pro).toBe(false);
    expect(stripe.calls.filter((c) => c.url.includes('/v1/subscriptions/'))).toHaveLength(1);
    await get('/me', token);
    expect(stripe.calls).toHaveLength(1);
  });

  it('opens the customer portal for an account that subscribed', async () => {
    const { token, id } = await account();
    expect((await json('/billing/portal', 'POST', { return: `${SITE}/app/` }, token)).status).toBe(404);
    stripe.subs.sub_7 = sub('sub_7', id);
    await hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_7' } } });
    const r = await json('/billing/portal', 'POST', { return: `${SITE}/app/` }, token);
    expect(await r.json()).toEqual({ url: 'https://billing.stripe.test/p/1' });
    expect(stripe.calls.at(-1)!.body.get('customer')).toBe('cus_ada');
    expect(stripe.calls.at(-1)!.body.get('return_url')).toBe(`${SITE}/app/`);
  });

  it('cancels the subscription when the account is deleted', async () => {
    const { token, id } = await account();
    stripe.subs.sub_8 = sub('sub_8', id);
    await hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_8' } } });
    const r = await json('/account/delete', 'POST', { key: keyFor(`pw${n}`) }, token);
    expect(r.status).toBe(200);
    expect(stripe.calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/v1/subscriptions/sub_8'))).toBe(true);
  });
});

describe('Kerf Pro: the assistant', () => {
  it('gives Pro its own allowance and model choice, and is not stopped by the free accounts\' cap', async () => {
    const { token, id } = await account();
    makePro(id);
    // the stream is read to the end, as the website does, so its cost is counted
    const sonnet = await ask(token, { model: 'claude-sonnet-5-5' });
    expect(sonnet.status).toBe(200);
    await sonnet.text();
    expect(anthropic.at(-1)!.body.model).toBe('claude-sonnet-5-5');
    await (await ask(token, { model: 'claude-haiku-5-5' })).text();
    expect(anthropic.at(-1)!.body.model).toBe('claude-haiku-5-5');
    // a model Pro cannot choose runs on the default, Sonnet 5.5
    await (await ask(token, { model: 'claude-mystery-9' })).text();
    expect(anthropic.at(-1)!.body.model).toBe('claude-sonnet-5-5');
    // free accounts used up their cap for everyone; Pro carries on
    const day = new Date().toISOString().slice(0, 10);
    env.DB.raw.prepare('INSERT INTO usage (day, user_id, requests, usd, free_usd) VALUES (?, ?, 1, 50, 50)').run(day, 'free-crowd');
    const more = await ask(token);
    expect(more.status).toBe(200);
    await more.text();
    // what Pro uses does not count towards the free cap
    const free = env.DB.raw.prepare('SELECT SUM(free_usd) AS f FROM usage WHERE user_id = ?').get(id) as { f: number };
    expect(free.f).toBe(0);
    // the $2 a day
    env.DB.raw.prepare('UPDATE usage SET usd = 2.01 WHERE user_id = ?').run(id);
    const r = await ask(token);
    expect(r.status).toBe(429);
    expect((await r.json()).error.type).toBe('kerf_user_limit');
  });

  it('passes on only the beta features Kerf uses, and fallbacks only for Pro', async () => {
    const { token, id } = await account();
    makePro(id);
    await ask(token, { model: 'claude-opus-5-5', fallbacks: 'default' }, { 'anthropic-beta': 'thinking-display-updates-2026-08-18, files-api-2025-04-14' });
    expect(anthropic.at(-1)!.headers.get('anthropic-beta')).toBe('thinking-display-updates-2026-08-18');
    expect(anthropic.at(-1)!.body.fallbacks).toBe('default');
    env.USER_DAILY_USD = '0.25';
    const free = await account();
    await ask(free.token, { model: 'claude-opus-5-5', fallbacks: 'default', output_config: { effort: 'max' } });
    expect(anthropic.at(-1)!.body).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'high' } });
    expect(anthropic.at(-1)!.body.fallbacks).toBeUndefined();
  });
});

const PIC = `data:image/jpeg;base64,${btoa('fake jpeg bytes')}`;
const design = (over: object = {}) => ({ designId: 'd_bracket', title: 'Shelf bracket', description: 'A strong L-bracket', author: 'Ada', bodies: 3, data: 'j:{"version":1}', thumb: PIC, ...over });

describe('Kerf Pro: the designs gallery', () => {
  it('is for Kerf Pro accounts', async () => {
    const { token } = await account();
    expect((await get('/gallery', token)).status).toBe(402);
    expect((await json('/gallery', 'POST', design(), token)).status).toBe(402);
    // their own listings stay reachable, to take them down
    expect((await get('/gallery?mine=1', token)).status).toBe(200);
  });

  it('publishes, updates, lists, likes, downloads, searches, reports and takes down', async () => {
    const ada = await account('Ada');
    const bob = await account('Bob');
    makePro(ada.id);
    makePro(bob.id);

    const first = await json('/gallery', 'POST', design(), ada.token);
    expect(first.status).toBe(201);
    const pub = (await first.json()).design;
    expect(pub).toMatchObject({ title: 'Shelf bracket', author: 'Ada', likes: 0, mine: true, designId: 'd_bracket' });
    expect(pub.id).toMatch(/^g_[A-Za-z0-9_-]{16}$/);
    // publishing the same design again updates it
    const again = await json('/gallery', 'POST', design({ title: 'Shelf bracket, thicker' }), ada.token);
    expect(again.status).toBe(200);
    expect((await again.json()).design.id).toBe(pub.id);
    await json('/gallery', 'POST', design({ designId: 'd_gear', title: 'Gear drive', description: 'Motor and gears' }), ada.token);

    // the picture, for <img>: no sign-in, no Origin
    const pic = await call(`/gallery/${pub.id}/thumb`, { origin: null });
    expect(pic.status).toBe(200);
    expect(pic.headers.get('content-type')).toBe('image/jpeg');
    expect(new TextDecoder().decode(await pic.arrayBuffer())).toBe('fake jpeg bytes');

    // Bob browses: newest first, nothing to say which design of Ada's it came from
    const list = await (await get('/gallery', bob.token)).json();
    expect(list.designs.map((d: { title: string }) => d.title)).toEqual(['Gear drive', 'Shelf bracket, thicker']);
    expect(list.designs[1]).not.toHaveProperty('designId');
    expect(list.designs[1].mine).toBe(false);

    // thumbs up: once each, never your own
    const liked = await call(`/gallery/${pub.id}/like`, { method: 'PUT', headers: { authorization: `Bearer ${bob.token}` } });
    expect(await liked.json()).toEqual({ likes: 1, liked: true });
    await call(`/gallery/${pub.id}/like`, { method: 'PUT', headers: { authorization: `Bearer ${bob.token}` } });
    expect((await (await get(`/gallery/${pub.id}`, bob.token)).json()).design).toMatchObject({ likes: 1, liked: true });
    expect((await call(`/gallery/${pub.id}/like`, { method: 'PUT', headers: { authorization: `Bearer ${ada.token}` } })).status).toBe(400);
    const top = await (await get('/gallery?sort=top', bob.token)).json();
    expect(top.designs[0].id).toBe(pub.id);

    // searching: every word, in the title, description or author
    expect((await (await get('/gallery?q=motor%20gears', bob.token)).json()).designs.map((d: { title: string }) => d.title)).toEqual(['Gear drive']);
    expect((await (await get('/gallery?q=ada%20bracket', bob.token)).json()).designs).toHaveLength(1);
    expect((await (await get('/gallery?q=100%25', bob.token)).json()).designs).toHaveLength(0);

    // download: the packed design, counted
    const dl = await (await get(`/gallery/${pub.id}/design`, bob.token)).json();
    expect(dl).toEqual({ title: 'Shelf bracket, thicker', data: 'j:{"version":1}' });
    expect((await (await get(`/gallery/${pub.id}`, bob.token)).json()).design.downloads).toBe(1);

    // report, for a person to look at
    expect((await json(`/gallery/${pub.id}/report`, 'POST', { reason: 'Not a bracket' }, bob.token)).status).toBe(200);
    expect(env.DB.raw.prepare('SELECT reason FROM gallery_reports').get()).toEqual({ reason: 'Not a bracket' });

    // taken down by hand: gone for others, still listed for its author
    env.DB.raw.prepare('UPDATE gallery SET hidden = 1 WHERE id = ?').run(pub.id);
    expect((await get(`/gallery/${pub.id}`, bob.token)).status).toBe(404);
    expect((await call(`/gallery/${pub.id}/thumb`, { origin: null })).status).toBe(404);
    expect((await (await get('/gallery?mine=1', ada.token)).json()).designs.find((d: { id: string }) => d.id === pub.id).hidden).toBe(true);

    // only the author can take it down
    expect((await call(`/gallery/${pub.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${bob.token}` } })).status).toBe(404);
    expect((await call(`/gallery/${pub.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${ada.token}` } })).status).toBe(200);
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM gallery_likes').get()).toEqual({ n: 0 });
  });

  it('refuses a design without a title, picture or data, and a picture that is too large', async () => {
    const { token, id } = await account();
    makePro(id);
    expect((await json('/gallery', 'POST', design({ title: '  ' }), token)).status).toBe(400);
    expect((await json('/gallery', 'POST', design({ thumb: 'data:image/svg+xml;base64,PHN2Zz4=' }), token)).status).toBe(400);
    expect((await json('/gallery', 'POST', design({ data: '{"version":1}' }), token)).status).toBe(400);
    expect((await json('/gallery', 'POST', design({ thumb: `data:image/jpeg;base64,${'A'.repeat(400_000)}` }), token)).status).toBe(400);
  });

  it('removes what an account published, and its thumbs up, when the account is deleted', async () => {
    const ada = await account('Ada');
    const bob = await account('Bob');
    makePro(ada.id);
    makePro(bob.id);
    const a = (await (await json('/gallery', 'POST', design(), ada.token)).json()).design;
    const rb = await json('/gallery', 'POST', design({ designId: 'd_bob' }), bob.token);
    const b = (await rb.json()).design;
    expect(rb.status, JSON.stringify(b)).toBe(201);
    await call(`/gallery/${a.id}/like`, { method: 'PUT', headers: { authorization: `Bearer ${bob.token}` } });
    await call(`/gallery/${b.id}/like`, { method: 'PUT', headers: { authorization: `Bearer ${ada.token}` } });
    const adaPw = keyFor(`pw${n - 1}`);
    expect((await json('/account/delete', 'POST', { key: adaPw }, ada.token)).status).toBe(200);
    expect(env.DB.raw.prepare('SELECT id, likes FROM gallery').all()).toEqual([{ id: b.id, likes: 0 }]);
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM gallery_likes').get()).toEqual({ n: 0 });
  });
});

describe('Kerf Pro: the monthly allowance', () => {
  const who = (o: Partial<User>) => o as User;
  const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const spend = (id: string, ms: number, usd: number, free = 0) => env.DB.raw.prepare(`INSERT INTO usage (day, user_id, requests, usd, free_usd) VALUES (?, ?, 1, ?, ?)
    ON CONFLICT (day, user_id) DO UPDATE SET usd = usd + excluded.usd, free_usd = free_usd + excluded.free_usd`).run(dayOf(ms), id, usd, free);

  it('counts over the billing period Stripe reports, carried on a month at a time if a renewal is late', () => {
    const t = Date.UTC(2027, 0, 20, 14);
    const paid = who({ stripe_subscription: 'sub_1', plan_status: 'active', plan_from: Date.UTC(2027, 0, 5), plan_until: Date.UTC(2027, 1, 5) });
    expect(allowanceMonth(paid, t)).toEqual({ from: Date.UTC(2027, 0, 5), to: Date.UTC(2027, 1, 5) });
    expect(allowanceMonth(paid, Date.UTC(2027, 1, 10))).toEqual({ from: Date.UTC(2027, 1, 5), to: Date.UTC(2027, 2, 5) });
    // no start stored: the month before the end
    expect(allowanceMonth({ ...paid, plan_from: null }, t)).toEqual({ from: Date.UTC(2027, 0, 5), to: Date.UTC(2027, 1, 5) });
    // Pro given by hand, or after a subscription ended: the calendar month
    const month = { from: Date.UTC(2027, 0, 1), to: Date.UTC(2027, 1, 1) };
    expect(allowanceMonth(who({ pro_grant: 1 }), t)).toEqual(month);
    expect(allowanceMonth({ ...paid, plan_status: 'canceled', pro_grant: 1 }, t)).toEqual(month);
    // the 31st becomes the month's last day
    expect(addMonths(Date.UTC(2027, 0, 31), 1)).toBe(Date.UTC(2027, 1, 28));
    expect(addMonths(Date.UTC(2027, 2, 31), -1)).toBe(Date.UTC(2027, 1, 28));
    expect(addMonths(Date.UTC(2027, 11, 15), 1)).toBe(Date.UTC(2028, 0, 15));
  });

  it('stops Pro at $15 in its billing period, counting only Pro use since the period began', async () => {
    const { token, id } = await account();
    const now = Math.floor(Date.now() / 1000);
    const start = now - 10 * DAY;
    const end = now + 20 * DAY;
    stripe.subs.sub_m = sub('sub_m', id, 'active', { items: { data: [{ price: { id: 'price_pro' }, current_period_start: start, current_period_end: end }] } });
    await hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_m' } } });
    expect((env.DB.raw.prepare('SELECT plan_from FROM users WHERE id = ?').get(id) as { plan_from: number }).plan_from).toBe(start * 1000);
    // $2 on each of the last 7 days; before the period, and on a free allowance, does not count
    const ms = now * 1000;
    for (let d = 1; d <= 7; d++) spend(id, ms - d * 86_400_000, 2);
    spend(id, ms - 12 * 86_400_000, 40);
    spend(id, ms - 2 * 86_400_000, 5, 5);
    let me = await (await get('/me', token)).json();
    expect(me.usage.month.used).toBeCloseTo(14 / 15, 5);
    expect(me.usage.month.resetsAt).toBe(new Date(end * 1000).toISOString());
    const ok = await ask(token);
    expect(ok.status).toBe(200);
    await ok.text();
    // one more dollar uses up the month, though not today
    spend(id, ms - 3 * 86_400_000, 1);
    const r = await ask(token);
    expect(r.status).toBe(429);
    expect(r.headers.get('x-kerf-resets')).toBe(new Date(end * 1000).toISOString());
    const body = await r.json();
    expect(body.error.type).toBe('kerf_month_limit');
    expect(body.error.message).toMatch(/^You have used this month's assistant allowance\. It starts again on [A-Z][a-z]+ \d{1,2}\.$/);
    me = await (await get('/me', token)).json();
    expect(me.usage.month.used).toBe(1);
    // set by hand for one account: a bigger allowance, or 0 for none
    env.DB.raw.prepare('UPDATE users SET monthly_usd = 100 WHERE id = ?').run(id);
    const more = await ask(token);
    expect(more.status).toBe(200);
    await more.text();
    env.DB.raw.prepare('UPDATE users SET monthly_usd = 0 WHERE id = ?').run(id);
    me = await (await get('/me', token)).json();
    expect(me.usage.month).toBeNull();
  });

  it('leaves free accounts without a monthly figure, and says what Pro includes', async () => {
    const { token } = await account();
    expect((await (await get('/me', token)).json()).usage.month).toBeNull();
    expect(await (await call('/config')).json()).toMatchObject({ proDaily: 2, proMonthly: 15 });
  });
});

describe('free components', () => {
  it('names eleven components that are in the library, and leaves the rest to Kerf Pro', () => {
    const ids = new Set(COMPONENTS.map((c) => c.id));
    expect(FREE_COMPONENTS.size).toBe(11);
    for (const id of FREE_COMPONENTS) expect(ids.has(id), id).toBe(true);
    expect(COMPONENTS.length).toBeGreaterThan(FREE_COMPONENTS.size);
  });
});
