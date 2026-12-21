import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import worker from '../worker/src/index';
import type { Env } from '../worker/src/types';
import { d1 } from './d1';

// The website's account module against the real server code, over a stubbed network.
const SERVER = 'https://kerf-server.test';
let env: Env;
let acct: typeof import('../src/account');

beforeAll(async () => {
  env = { DB: d1(), ANTHROPIC_API_KEY: 'sk-ant-x', SESSION_SECRET: 's', ALLOWED_ORIGINS: 'https://pondbird.github.io', MODEL: 'claude-haiku-5-5', USER_DAILY_USD: '0.25' };
  vi.stubEnv('VITE_KERF_SERVER', `${SERVER}/`);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    expect(String(url).startsWith(SERVER)).toBe(true);
    const headers = new Headers(init.headers);
    headers.set('Origin', 'https://pondbird.github.io');
    return worker.fetch(new Request(String(url), { ...init, headers }), env, { waitUntil: () => {} });
  });
  acct = await import('../src/account');
});
afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('Kerf accounts on the website', () => {
  it('turns accounts on when the server address is built in', () => {
    expect(acct.ACCOUNTS).toBe(true);
    expect(acct.SERVER).toBe(SERVER);
    expect(acct.account()).toBeNull();
  });

  it('stretches the password in the browser: the same for any spelling of the email, never the password itself', async () => {
    const a = await acct.stretch('Ada@Example.com ', 'hunter22', 1000);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await acct.stretch('ada@example.com', 'hunter22', 1000)).toBe(a);
    expect(await acct.stretch('ada@example.com', 'hunter23', 1000)).not.toBe(a);
    expect(await acct.stretch('bob@example.com', 'hunter22', 1000)).not.toBe(a);
  });

  it('creates an account, signs out and back in, and sets a new password with the recovery code', async () => {
    let changes = 0;
    acct.onAccountChange(() => changes++);
    const code = await acct.signUp('ada@example.com', 'correct horse', 'Ada');
    expect(acct.account()).toEqual({ name: 'Ada', email: 'ada@example.com' });
    expect(await acct.refresh()).toBe('ok');
    expect(acct.sharedAssistant()).toBe(true);
    expect(acct.usage()?.used).toBe(0);
    expect(changes).toBeGreaterThan(0);

    await acct.signOut();
    expect(acct.account()).toBeNull();
    expect(acct.sharedAssistant()).toBe(false);

    await expect(acct.signIn('ada@example.com', 'wrong password')).rejects.toThrow('do not match');
    await acct.signIn('ADA@example.com', 'correct horse');
    expect(acct.account()?.email).toBe('ada@example.com');

    const next = await acct.recover('ada@example.com', code, 'battery staple');
    expect(next).not.toBe(code);
    await acct.signOut();
    await acct.signIn('ada@example.com', 'battery staple');
    await acct.changePassword('battery staple', 'new one here');
    await acct.deleteAccount('new one here');
    expect(acct.account()).toBeNull();
    await expect(acct.signIn('ada@example.com', 'new one here')).rejects.toThrow();
  }, 30_000);

  it('says so when the email is taken', async () => {
    await acct.signUp('bob@example.com', 'password1', '');
    await acct.signOut();
    await expect(acct.signUp('bob@example.com', 'password2', '')).rejects.toMatchObject({ code: 'kerf_email_taken' });
  }, 30_000);
});
