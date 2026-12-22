import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { d1 } from './d1';
import worker from '../worker/src/index';
import { costOf } from '../worker/src/proxy';
import type { Env } from '../worker/src/types';

const SITE = 'https://pondbird.github.io';
const BASE = 'https://kerf-assistant.example.workers.dev';

let env: Env & { DB: ReturnType<typeof d1> };
let pending: Promise<unknown>[];
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
const call = async (path: string, init: RequestInit & { origin?: string | null } = {}) => {
  const headers = new Headers(init.headers);
  if (init.origin !== null) headers.set('Origin', init.origin ?? SITE);
  const res = await worker.fetch(new Request(`${BASE}${path}`, { ...init, headers }), env, ctx);
  return res;
};

let upstream: { url: string; init: RequestInit; body: any }[];
function mockFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    upstream.push({ url: u, init, body: typeof init.body === 'string' ? (() => { try { return JSON.parse(init.body as string); } catch { return init.body; } })() : init.body });
    return handler(u, init);
  });
}

beforeEach(() => {
  pending = [];
  upstream = [];
  env = {
    DB: d1(),
    ANTHROPIC_API_KEY: 'sk-ant-server-key',
    SESSION_SECRET: 'test-secret-test-secret',
    ALLOWED_ORIGINS: `${SITE},http://localhost:5173`,
    MODEL: 'claude-haiku-5-5', USER_DAILY_USD: '0.25', DAILY_USD: '3', PER_MINUTE: '40', MAX_TOKENS: '32000',
    UPSTREAM: 'https://upstream.test',
  };
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A stand-in for the browser's stretched password (any 32 bytes as base64url). */
const keyFor = (password: string) => (password + '_'.repeat(43)).slice(0, 43).replace(/[^A-Za-z0-9_-]/g, '_');
const post = (path: string, body: object, headers: Record<string, string> = {}) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...headers }, body: JSON.stringify(body) });
const authed = (token: string) => ({ authorization: `Bearer ${token}` });

/** Creates an account; returns its session token and recovery code. */
async function signUp(email = 'ada@example.com', password = 'correct-horse', name = 'Ada Lovelace') {
  const r = await post('/auth/signup', { email, name, key: keyFor(password) });
  expect(r.status).toBe(200);
  const body = await r.json() as { token: string; recoveryCode: string; user: object };
  expect(body.user).toEqual({ name, email: email.trim().toLowerCase() });
  return body;
}
async function signIn(sub = '1') { return (await signUp(`user${sub}@example.com`)).token; }

const sse = (events: object[]) => new Response(events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
  headers: { 'content-type': 'text/event-stream', 'request-id': 'req_1' },
});
const STREAM = [
  { type: 'message_start', message: { id: 'm', role: 'assistant', content: [], usage: { input_tokens: 2000, output_tokens: 1, cache_creation_input_tokens: 18000, cache_read_input_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1500 } },
  { type: 'message_stop' },
];
const ask = (token: string, body: object = {}, headers: Record<string, string> = {}) => call('/v1/messages?beta=true', {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...headers },
  body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 64000, stream: true, messages: [{ role: 'user', content: 'Make a bracket' }], ...body }),
});

describe('account server: website only', () => {
  it('answers the website\'s preflight and refuses other sites', async () => {
    const ok = await call('/v1/messages', { method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': 'authorization,content-type,x-stainless-os' } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(SITE);
    expect(ok.headers.get('access-control-allow-headers')).toContain('x-stainless-os');
    expect((await call('/v1/messages', { method: 'OPTIONS', origin: 'https://evil.example' })).status).toBe(403);
    expect((await call('/config', { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('says whether the assistant is set up', async () => {
    const r = await call('/config');
    expect(await r.json()).toEqual({
      model: 'claude-haiku-5-5', assistant: true, email: false,
      pro: false, proDaily: 2, proMonthly: 15, proModels: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'], freeDaily: 0.25,
    });
  });
});

describe('account server: accounts', () => {
  it('creates an account with an email and password, and knows who you are', async () => {
    const { token, recoveryCode } = await signUp(' Ada@Example.com ');
    expect(recoveryCode).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
    const me = await (await call('/me', { headers: authed(token) })).json();
    expect(me.user).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' });
    expect(me.usage.used).toBe(0);
    // nothing stored can be used to sign in: not the key, not the token, not the code
    const stored = JSON.stringify([env.DB.raw.prepare('SELECT * FROM users').all(), env.DB.raw.prepare('SELECT * FROM sessions').all()]);
    for (const secret of [keyFor('correct-horse'), token, recoveryCode]) expect(stored).not.toContain(secret);
  });

  it('refuses a second account on the same email, and bad input', async () => {
    await signUp();
    const again = await post('/auth/signup', { email: 'ADA@example.com', key: keyFor('other') });
    expect(again.status).toBe(409);
    expect((await again.json()).error.type).toBe('kerf_email_taken');
    expect((await post('/auth/signup', { email: 'not-an-email', key: keyFor('x') })).status).toBe(400);
    expect((await post('/auth/signup', { email: 'b@example.com', key: 'short' })).status).toBe(400);
  });

  it('signs in with the right password only, and slows down guessing', async () => {
    await signUp();
    const ok = await post('/auth/signin', { email: 'ada@example.com', key: keyFor('correct-horse') });
    expect(ok.status).toBe(200);
    const { token } = await ok.json();
    expect((await call('/me', { headers: authed(token) })).status).toBe(200);
    const wrong = await post('/auth/signin', { email: 'ada@example.com', key: keyFor('wrong') });
    expect(wrong.status).toBe(401);
    expect((await wrong.json()).error.type).toBe('kerf_wrong_password');
    // an unknown email gets the same answer
    expect((await (await post('/auth/signin', { email: 'nobody@example.com', key: keyFor('x') })).json()).error.type).toBe('kerf_wrong_password');
    for (let i = 0; i < 9; i++) await post('/auth/signin', { email: 'ada@example.com', key: keyFor('wrong') });
    const locked = await post('/auth/signin', { email: 'ada@example.com', key: keyFor('correct-horse') });
    expect(locked.status).toBe(429);
    expect((await locked.json()).error.type).toBe('kerf_slow_down');
  });

  it('sets a new password with the recovery code, and signs out everywhere else', async () => {
    const { token, recoveryCode } = await signUp();
    expect((await post('/auth/recover', { email: 'ada@example.com', recoveryCode: 'AAAAA-AAAAA-AAAAA-AAAAA', key: keyFor('new-pass') })).status).toBe(401);
    const r = await post('/auth/recover', { email: 'ada@example.com', recoveryCode: recoveryCode.toLowerCase().replace(/-/g, ' '), key: keyFor('new-pass') });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.recoveryCode).not.toBe(recoveryCode);
    expect((await call('/me', { headers: authed(token) })).status).toBe(401);
    expect((await post('/auth/signin', { email: 'ada@example.com', key: keyFor('correct-horse') })).status).toBe(401);
    expect((await post('/auth/signin', { email: 'ada@example.com', key: keyFor('new-pass') })).status).toBe(200);
    // the old code is used up
    expect((await post('/auth/recover', { email: 'ada@example.com', recoveryCode, key: keyFor('x') })).status).toBe(401);
  });

  it('changes the password when the current one is given', async () => {
    const { token } = await signUp();
    const other = (await (await post('/auth/signin', { email: 'ada@example.com', key: keyFor('correct-horse') })).json()).token;
    expect((await post('/account/password', { current: keyFor('nope'), key: keyFor('next') }, authed(token))).status).toBe(401);
    expect((await post('/account/password', { current: keyFor('correct-horse'), key: keyFor('next') }, authed(token))).status).toBe(200);
    expect((await call('/me', { headers: authed(token) })).status).toBe(200);
    expect((await call('/me', { headers: authed(other) })).status).toBe(401);
  });

  it('limits new accounts from one network address', async () => {
    env.SIGNUPS_PER_DAY = '2';
    await signUp('a@example.com');
    await signUp('b@example.com');
    const third = await post('/auth/signup', { email: 'c@example.com', key: keyFor('x') });
    expect(third.status).toBe(429);
    expect((await post('/auth/signup', { email: 'c@example.com', key: keyFor('x') }, { 'CF-Connecting-IP': '198.51.100.1' })).status).toBe(200);
  });

  it('signs out, and deletes the account only with its password', async () => {
    const a = await signIn('1');
    expect((await call('/logout', { method: 'POST', headers: authed(a) })).status).toBe(200);
    expect((await call('/me', { headers: authed(a) })).status).toBe(401);
    const { token: b } = await signUp('b@example.com', 'pass-b');
    expect((await post('/account/delete', { key: keyFor('wrong') }, authed(b))).status).toBe(401);
    expect((await post('/account/delete', { key: keyFor('pass-b') }, authed(b))).status).toBe(200);
    expect((await call('/me', { headers: authed(b) })).status).toBe(401);
    expect(env.DB.raw.prepare('SELECT email FROM users').all()).toEqual([{ email: 'user1@example.com' }]);
  });

  it('turns away requests without a session', async () => {
    const r = await ask('not-a-token');
    expect(r.status).toBe(401);
    expect((await r.json()).error.type).toBe('kerf_signin');
  });
});

describe('account server: the Messages API on the server key', () => {
  it('runs on the server model with capped output, passes the stream through and counts its cost', async () => {
    const token = await signIn();
    mockFetch(() => sse(STREAM));
    const r = await ask(token, { betas: ['x'], fallbacks: 'default', tools: [{ name: 'create_part', input_schema: { type: 'object' } }] }, { 'anthropic-beta': 'some-beta' });
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe(SITE);
    const text = await r.text();
    expect(text).toContain('Hello');
    expect(text).toContain('message_stop');
    await Promise.all(pending);
    const sent = upstream[0];
    expect(sent.url).toBe('https://upstream.test/v1/messages?beta=true');
    expect(sent.body.model).toBe('claude-haiku-5-5');
    expect(sent.body.max_tokens).toBe(32000);
    expect(sent.body.betas).toBeUndefined();
    expect(sent.body.fallbacks).toBeUndefined();
    const h = new Headers(sent.init.headers);
    expect(h.get('x-api-key')).toBe('sk-ant-server-key');
    expect(h.get('anthropic-beta')).toBeNull();
    expect(h.get('authorization')).toBeNull();
    const row = env.DB.raw.prepare('SELECT * FROM usage').get() as { usd: number; requests: number; output_tokens: number };
    expect(row.requests).toBe(1);
    expect(row.output_tokens).toBe(1500);
    expect(row.usd).toBeCloseTo((2000 * 0.10 + 1500 * 0.50 + 18000 * 0.125) / 1e6, 9);
  });

  it('refuses server tools', async () => {
    const token = await signIn();
    mockFetch(() => sse(STREAM));
    const r = await ask(token, { tools: [{ type: 'web_search_20260209', name: 'web_search' }] });
    expect(r.status).toBe(400);
    expect(upstream).toHaveLength(0);
  });

  it('stops at the account\'s daily allowance, then at everyone\'s, without retries', async () => {
    const token = await signIn('1');
    const day = new Date().toISOString().slice(0, 10);
    const id = (env.DB.raw.prepare('SELECT id FROM users').get() as { id: string }).id;
    env.DB.raw.prepare('INSERT INTO usage (day, user_id, requests, usd) VALUES (?, ?, 10, 0.26)').run(day, id);
    mockFetch(() => sse(STREAM));
    const mine = await ask(token);
    expect(mine.status).toBe(429);
    expect(mine.headers.get('x-should-retry')).toBe('false');
    expect((await mine.json()).error.type).toBe('kerf_user_limit');
    const me = await (await call('/me', { headers: { authorization: `Bearer ${token}` } })).json();
    expect(me.usage.used).toBe(1);
    // a raised allowance for this one account lets it carry on
    env.DB.raw.prepare('UPDATE users SET daily_usd = 1 WHERE id = ?').run(id);
    expect((await ask(token)).status).toBe(200);
    // everyone together
    // free accounts together (Kerf Pro use does not count towards this)
    env.DB.raw.prepare('INSERT INTO usage (day, user_id, requests, usd, free_usd) VALUES (?, ?, 1, 3, 3)').run(day, 'someone-else');
    const other = await signIn('2');
    upstream = [];
    const all = await ask(other);
    expect(all.status).toBe(429);
    expect((await all.json()).error.type).toBe('kerf_daily_limit');
    expect(upstream).toHaveLength(0);
  });

  it('slows down a flood of requests', async () => {
    env.PER_MINUTE = '2';
    const token = await signIn();
    mockFetch(() => sse(STREAM));
    expect((await ask(token)).status).toBe(200);
    expect((await ask(token)).status).toBe(200);
    const third = await ask(token);
    expect(third.status).toBe(429);
    expect((await third.json()).error.type).toBe('kerf_slow_down');
  });

  it('prices Haiku 5.5, and long prompts at the higher rate', () => {
    const u = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    expect(costOf('claude-haiku-5-5', { ...u, input_tokens: 50_000, output_tokens: 0 })).toBeCloseTo(0.005, 9);
    expect(costOf('claude-haiku-5-5', u)).toBeCloseTo(0.5 + 2.5, 6);
    expect(costOf('claude-unknown', { ...u, output_tokens: 0 })).toBe(4);
  });
});

describe('account server: designs on the account', () => {
  const put = (token: string, id: string, body: object) =>
    call(`/designs/${id}`, { method: 'PUT', headers: { ...authed(token), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const list = async (token: string) => ((await (await call('/designs', { headers: authed(token) })).json()) as { designs: { id: string; updated: number; deleted: boolean; name: string }[] }).designs;

  it('lets the website save and list with PUT and DELETE', async () => {
    const pre = await call('/designs/dabc123', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'PUT' } });
    expect(pre.headers.get('Access-Control-Allow-Methods')).toMatch(/PUT/);
    expect(pre.headers.get('Access-Control-Allow-Methods')).toMatch(/DELETE/);
  });

  it('keeps each account\'s designs, the latest change winning', async () => {
    const a = await signIn('1');
    const b = await signIn('2');
    expect((await put(a, 'dabc123', { name: 'Bracket', bodies: 2, updated: 1000, data: 'j:{"v":1}' })).status).toBe(200);
    expect(await list(a)).toEqual([{ id: 'dabc123', name: 'Bracket', bodies: 2, updated: 1000, deleted: false }]);
    const got = await (await call('/designs/dabc123', { headers: authed(a) })).json() as { data: string; name: string };
    expect(got).toMatchObject({ name: 'Bracket', data: 'j:{"v":1}' });
    // an older copy arriving late does not overwrite it; a newer one does
    const late = await put(a, 'dabc123', { name: 'Old', bodies: 1, updated: 900, data: 'j:{"v":0}' });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ saved: false, updated: 1000 });
    expect((await put(a, 'dabc123', { name: 'Bracket 2', bodies: 3, updated: 2000, data: 'j:{"v":2}' })).status).toBe(200);
    expect((await list(a))[0]).toMatchObject({ name: 'Bracket 2', updated: 2000 });
    // nobody else sees it
    expect(await list(b)).toEqual([]);
    expect((await call('/designs/dabc123', { headers: authed(b) })).status).toBe(404);
    expect((await call('/designs', {})).status).toBe(401);
  });

  it('remembers a deletion so other devices drop their copies, until a newer save', async () => {
    const a = await signIn();
    // recent times: the server's occasional clean-up forgets deletions older than 90 days
    const t = Date.now() - 60_000;
    await put(a, 'dabc123', { name: 'Bracket', bodies: 1, updated: t + 1000, data: 'j:{}' });
    expect((await call('/designs/dabc123', { method: 'DELETE', headers: { ...authed(a), 'content-type': 'application/json' }, body: JSON.stringify({ updated: t + 3000 }) })).status).toBe(200);
    expect(await list(a)).toEqual([{ id: 'dabc123', name: 'Bracket', bodies: 1, updated: t + 3000, deleted: true }]);
    expect((await call('/designs/dabc123', { headers: authed(a) })).status).toBe(404);
    // a device that changed it before the deletion does not bring it back; one after does
    expect((await put(a, 'dabc123', { name: 'Bracket', bodies: 1, updated: t + 2500, data: 'j:{}' })).status).toBe(409);
    expect((await put(a, 'dabc123', { name: 'Bracket', bodies: 1, updated: t + 4000, data: 'j:{}' })).status).toBe(200);
    expect((await list(a))[0].deleted).toBe(false);
  });

  it('refuses designs that are too large or not designs, and deletes them with the account', async () => {
    const a = await signUp('ada@example.com', 'correct-horse');
    const big = await put(a.token, 'dbig0001', { name: 'Big', bodies: 1, updated: 1000, data: `z:${'A'.repeat(1_000_001)}` });
    expect(big.status).toBe(413);
    expect((await put(a.token, 'dbad0001', { name: 'Bad', updated: 1000, data: '{"not":"packed"}' })).status).toBe(400);
    expect((await put(a.token, 'bad id!', { name: 'Bad', updated: 1000, data: 'j:{}' })).status).toBe(404);
    await put(a.token, 'dabc123', { name: 'Bracket', bodies: 1, updated: 1000, data: 'j:{}' });
    expect((await post('/account/delete', { key: keyFor('correct-horse') }, authed(a.token))).status).toBe(200);
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM designs').get()).toEqual({ n: 0 });
  });
});

describe('account server: forgotten passwords by email', () => {
  const HOME = `${SITE}/PondBird-kerf/`;
  const emailEnv = () => Object.assign(env, { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Kerf <accounts@example.com>', EMAIL_API: 'https://email.test/emails' });
  const sentLink = () => {
    const mail = upstream.find((u) => u.url === 'https://email.test/emails');
    return mail ? String(mail.body.text).match(/https:\S+#reset=([A-Za-z0-9_-]+)/) : null;
  };

  it('says when there is no email service, and the recovery code still works then', async () => {
    const cfg = await (await call('/config')).json();
    expect(cfg.email).toBe(false);
    const r = await post('/auth/forgot', { email: 'ada@example.com', home: HOME });
    expect(r.status).toBe(501);
    expect((await r.json()).error.type).toBe('kerf_no_email');
  });

  it('emails a one-time link, sets a new password with it, and signs out everywhere else', async () => {
    emailEnv();
    expect((await (await call('/config')).json()).email).toBe(true);
    const { token: old } = await signUp('ada@example.com', 'correct-horse', 'Ada');
    mockFetch(() => new Response('{"id":"e1"}', { status: 200 }));
    const r = await post('/auth/forgot', { email: 'ADA@example.com ', home: `${HOME}?signin=1#x` });
    expect(r.status).toBe(200);
    await Promise.all(pending);
    const mail = upstream.find((u) => u.url === 'https://email.test/emails')!;
    expect(mail.init.headers).toMatchObject({ authorization: 'Bearer re_test' });
    expect(mail.body).toMatchObject({ from: 'Kerf <accounts@example.com>', to: ['ada@example.com'], subject: 'Set a new Kerf password' });
    expect(mail.body.text).toMatch(/Hello Ada,/);
    const link = sentLink()!;
    expect(link[0].startsWith(`${HOME}#reset=`)).toBe(true);
    // the link says whose account it is, then sets the password
    const check = await post('/auth/reset/check', { token: link[1] });
    expect(await check.json()).toEqual({ email: 'ada@example.com' });
    const reset = await post('/auth/reset', { token: link[1], key: keyFor('new-horse-battery') });
    expect(reset.status).toBe(200);
    const body = await reset.json() as { token: string; user: object };
    expect(body.user).toEqual({ name: 'Ada', email: 'ada@example.com' });
    expect((await call('/me', { headers: authed(body.token) })).status).toBe(200);
    expect((await call('/me', { headers: authed(old) })).status).toBe(401);
    expect((await post('/auth/signin', { email: 'ada@example.com', key: keyFor('new-horse-battery') })).status).toBe(200);
    expect((await post('/auth/signin', { email: 'ada@example.com', key: keyFor('correct-horse') })).status).toBe(401);
    // it works once
    expect((await post('/auth/reset', { token: link[1], key: keyFor('another-one-here') })).status).toBe(410);
    expect((await post('/auth/reset/check', { token: link[1] })).status).toBe(410);
  });

  it('answers the same for an unknown email, sends nothing, and refuses other sites\' links', async () => {
    emailEnv();
    mockFetch(() => new Response('{}', { status: 200 }));
    const r = await post('/auth/forgot', { email: 'nobody@example.com', home: HOME });
    expect(r.status).toBe(200);
    await Promise.all(pending);
    expect(sentLink()).toBeNull();
    await signUp('ada@example.com');
    expect((await post('/auth/forgot', { email: 'ada@example.com', home: 'https://evil.example/' })).status).toBe(400);
    await Promise.all(pending);
    expect(sentLink()).toBeNull();
  });

  it('limits reset emails, and a link stops working after an hour', async () => {
    emailEnv();
    await signUp('ada@example.com');
    mockFetch(() => new Response('{}', { status: 200 }));
    for (let i = 0; i < 3; i++) expect((await post('/auth/forgot', { email: 'ada@example.com', home: HOME })).status).toBe(200);
    expect((await post('/auth/forgot', { email: 'ada@example.com', home: HOME })).status).toBe(429);
    await Promise.all(pending);
    const link = [...upstream].reverse().map((u) => String(u.body?.text ?? '').match(/#reset=([A-Za-z0-9_-]+)/)).find(Boolean)!;
    env.DB.raw.prepare('UPDATE password_resets SET expires_at = ?').run(Date.now() - 1);
    expect((await post('/auth/reset', { token: link[1], key: keyFor('new-horse-battery') })).status).toBe(410);
  });
});
