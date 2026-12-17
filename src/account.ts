/**
 * Kerf accounts on the website: an email and a password, held by Kerf's account server
 * (worker/). When the site is built with VITE_KERF_SERVER set, the app opens only for a
 * signed-in account, and that account can use the free assistant. Without it (local
 * development, or before the server is set up) the app opens for anyone. The Claude build
 * has no Kerf accounts: there the viewer's Claude account is used.
 *
 * The password never leaves the browser: it is stretched here (PBKDF2-SHA256, 600,000
 * rounds, salted with the email) and only the result is sent.
 */
import { storage } from './storage';

export const SERVER: string = __ARTIFACT__ ? '' : String(import.meta.env.VITE_KERF_SERVER ?? '').trim().replace(/\/+$/, '');
/** True when the website needs a Kerf account. */
export const ACCOUNTS = !!SERVER;

export const MIN_PASSWORD = 8;
const PASSWORD_ROUNDS = 600_000;
const TOKEN_KEY = 'kerf.session';
const ACCOUNT_KEY = 'kerf.account';

export interface Account { name: string; email: string }
/** The free assistant today: the share used (0 to 1), and when it starts again. */
export interface Usage { used: number; everyoneFull: boolean; resetsAt: string }

export class AccountError extends Error {
  constructor(message: string, readonly code: string, readonly status = 0) {
    super(message);
  }
}

let token = storage.get(TOKEN_KEY) ?? '';
let current: Account | null = (() => {
  try {
    const a = JSON.parse(storage.get(ACCOUNT_KEY) ?? 'null');
    return a && typeof a.email === 'string' ? { name: String(a.name ?? ''), email: a.email } : null;
  } catch {
    return null;
  }
})();
let today: Usage | null = null;
let assistantOn = false;
let model = 'claude-haiku-5-5';
const listeners = new Set<() => void>();

export const sessionToken = () => token;
export const account = () => (token ? current : null);
export const usage = () => today;
/** The model the free assistant runs on. */
export const sharedModel = () => model;
/** True when the free assistant can take a message from this account. */
export const sharedAssistant = () => ACCOUNTS && !!token && assistantOn;

export function onAccountChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

function remember(t: string, a: Account) {
  token = t;
  current = a;
  storage.set(TOKEN_KEY, t);
  storage.set(ACCOUNT_KEY, JSON.stringify(a));
  changed();
}

/** Drops the sign-in here, as when the server says it has ended. */
export function forgetSession() {
  forget();
}

function forget() {
  token = '';
  current = null;
  today = null;
  storage.remove(TOKEN_KEY);
  storage.remove(ACCOUNT_KEY);
  changed();
}

export const normalEmail = (email: string) => email.trim().toLowerCase();
export const validEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalEmail(email));

/** The password as the server sees it. Slow on purpose (about half a second). */
export async function stretch(email: string, password: string, rounds = PASSWORD_ROUNDS): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(`kerf-account-v1:${normalEmail(email)}`), iterations: rounds }, key, 256);
  let s = '';
  for (const b of new Uint8Array(bits)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function api<T>(path: string, body?: object, auth = false, opts: { method?: string; keepalive?: boolean; ok?: number[] } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${SERVER}${path}`, {
      method: opts.method ?? (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(auth ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      keepalive: opts.keepalive,
    });
  } catch {
    throw new AccountError('Could not reach Kerf. Check your connection and try again.', 'network');
  }
  const data = await res.json().catch(() => null) as { error?: { type?: string; message?: string } } | null;
  if (!res.ok && !opts.ok?.includes(res.status)) {
    const code = data?.error?.type ?? 'error';
    if (auth && res.status === 401 && code === 'kerf_signin') forget();
    throw new AccountError(data?.error?.message ?? `Kerf's server answered ${res.status}. Try again in a moment.`, code, res.status);
  }
  return data as T;
}

/** A request to Kerf's server as the signed-in account (designs). `ok` lists statuses that are answers, not errors. */
export function accountRequest<T>(method: 'GET' | 'PUT' | 'DELETE', path: string, body?: object, opts: { keepalive?: boolean; ok?: number[] } = {}): Promise<T> {
  return api<T>(path, body, true, { ...opts, method });
}

interface Config { model: string; assistant: boolean; email?: boolean }
let config: Promise<Config | null> | null = null;

/** What the server offers: the free assistant, and emails to reset a password. Asked once a visit. */
export function serverConfig(): Promise<Config | null> {
  if (!ACCOUNTS) return Promise.resolve(null);
  config ??= api<Config>('/config').catch(() => { config = null; return null; });
  return config;
}

interface Signed { token: string; user: Account; recoveryCode?: string }

/** Creates an account and signs in. Returns the recovery code, to be shown once. */
export async function signUp(email: string, password: string, name: string): Promise<string> {
  const r = await api<Signed>('/auth/signup', { email: normalEmail(email), name: name.trim(), key: await stretch(email, password) });
  remember(r.token, r.user);
  void refresh();
  return r.recoveryCode!;
}

export async function signIn(email: string, password: string): Promise<void> {
  const r = await api<Signed>('/auth/signin', { email: normalEmail(email), key: await stretch(email, password) });
  remember(r.token, r.user);
  void refresh();
}

/** Sets a new password with the recovery code; returns the new recovery code. */
export async function recover(email: string, recoveryCode: string, password: string): Promise<string> {
  const r = await api<Signed>('/auth/recover', { email: normalEmail(email), recoveryCode, key: await stretch(email, password) });
  remember(r.token, r.user);
  void refresh();
  return r.recoveryCode!;
}

/**
 * Emails a link to set a new password, to the address given if it has an account. `home`
 * is the home page the link opens. Throws kerf_no_email when the server sends no emails.
 */
export async function forgotPassword(email: string, home: string): Promise<void> {
  await api('/auth/forgot', { email: normalEmail(email), home });
}

/** The email of the account an emailed link is for; throws kerf_link_expired when it no longer works. */
export async function resetLinkEmail(resetToken: string): Promise<string> {
  return (await api<{ email: string }>('/auth/reset/check', { token: resetToken })).email;
}

/** Sets a new password with an emailed link, and signs in. */
export async function resetPassword(resetToken: string, email: string, password: string): Promise<void> {
  const r = await api<Signed>('/auth/reset', { token: resetToken, key: await stretch(email, password) });
  remember(r.token, r.user);
  void refresh();
}

export async function changePassword(currentPassword: string, password: string): Promise<void> {
  const email = current?.email ?? '';
  await api('/account/password', { current: await stretch(email, currentPassword), key: await stretch(email, password) }, true);
}

export async function deleteAccount(password: string): Promise<void> {
  await api('/account/delete', { key: await stretch(current?.email ?? '', password) }, true);
  forget();
}

export async function signOut(): Promise<void> {
  try {
    await api('/logout', {}, true);
  } catch {
    /* signed out here either way */
  }
  forget();
}

/**
 * Checks the sign-in with the server and fetches today's assistant use.
 * 'offline' keeps a remembered account usable when the server cannot be reached.
 */
export async function refresh(): Promise<'ok' | 'signed-out' | 'offline'> {
  if (!ACCOUNTS || !token) return 'signed-out';
  try {
    const [me, cfg] = await Promise.all([
      api<{ user: Account; usage: Usage; model: string }>('/me', undefined, true),
      api<Config>('/config'),
    ]);
    config = Promise.resolve(cfg);
    current = me.user;
    storage.set(ACCOUNT_KEY, JSON.stringify(me.user));
    today = me.usage;
    model = cfg.model || model;
    assistantOn = cfg.assistant;
    changed();
    return 'ok';
  } catch (e) {
    if (e instanceof AccountError && e.code === 'kerf_signin') return 'signed-out';
    return token ? 'offline' : 'signed-out';
  }
}
