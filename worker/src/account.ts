/**
 * Kerf accounts: an email and a password. The browser stretches the password itself
 * (PBKDF2-SHA256, 600,000 rounds, salted with the email) and sends only the result, so
 * the password never leaves the browser and the slow hashing does not use the server's
 * small CPU allowance. Here that result is hashed again with a random salt before it is
 * stored. With no email service there are no reset emails: each account gets a recovery
 * code, shown once, that can set a new password.
 */
import { bump, clearCounter, createSession, createUser, deleteUser, endSessions, peek, setPassword, touchUser, userByEmail } from './db';
import type { Env, User } from './types';
import { apiError, json, limits, pbkdf2, randomToken, sameString, sha256 } from './util';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The browser's stretched password: 32 bytes as base64url. */
const KEY = /^[A-Za-z0-9_-]{43}$/;
const QUARTER_HOUR = 900_000;
const DAY = 86_400_000;
/** Wrong passwords allowed per quarter hour, for one account and from one address. */
const FAILS_PER_ACCOUNT = 10;
const FAILS_PER_ADDRESS = 30;

type Headers = Record<string, string>;

export const publicUser = (u: Pick<User, 'name' | 'email'>) => ({ name: u.name, email: u.email });

async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length') ?? 0) > 10_000) return {};
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? b as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function email(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}

const key = (v: unknown): string | null => (typeof v === 'string' && KEY.test(v) ? v : null);

async function hashKey(k: string, env: Env) {
  const passwordSalt = randomToken(16);
  const passwordRounds = limits(env).passwordRounds;
  return { passwordHash: await pbkdf2(k, passwordSalt, passwordRounds), passwordSalt, passwordRounds };
}

async function keyMatches(user: User, k: string): Promise<boolean> {
  return sameString(await pbkdf2(k, user.password_salt, user.password_rounds), user.password_hash);
}

/** 20 characters (100 bits) in groups of five, without look-alike letters. */
export function newRecoveryCode(): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const chars = [...crypto.getRandomValues(new Uint8Array(20))].map((x) => A[x & 31]).join('');
  return chars.match(/.{5}/g)!.join('-');
}

const recoveryHash = (mail: string, code: string) => sha256(`kerf-recovery:${mail}:${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`);

/** The caller's network address, hashed so it is never stored readable. */
async function address(req: Request, env: Env): Promise<string> {
  return (await sha256(`${env.SESSION_SECRET ?? ''}:${req.headers.get('CF-Connecting-IP') ?? 'unknown'}`)).slice(0, 32);
}

/** Wrong-password limits: null if the caller may try, or the refusal. */
async function tooManyFails(env: Env, mail: string, addr: string, cors: Headers): Promise<Response | null> {
  const w = Math.floor(Date.now() / QUARTER_HOUR);
  const [mine, here] = await Promise.all([peek(env.DB, `f:${mail}`, w), peek(env.DB, `f:${addr}`, w)]);
  if (mine >= FAILS_PER_ACCOUNT || here >= FAILS_PER_ADDRESS) {
    return apiError(429, 'kerf_slow_down', 'Too many wrong attempts. Wait 15 minutes, then try again.', { ...cors, 'retry-after': '900' });
  }
  return null;
}

async function failed(env: Env, mail: string, addr: string) {
  const w = Math.floor(Date.now() / QUARTER_HOUR);
  await Promise.all([bump(env.DB, `f:${mail}`, w), bump(env.DB, `f:${addr}`, w)]);
}

const badInput = (cors: Headers, what = 'Enter a valid email address and password.') => apiError(400, 'kerf_bad_input', what, cors);

export async function signUp(req: Request, env: Env, cors: Headers): Promise<Response> {
  const b = await readBody(req);
  const mail = email(b.email);
  const k = key(b.key);
  if (!mail || !k) return badInput(cors);
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 80) : '';
  const addr = await address(req, env);
  const today = Math.floor(Date.now() / DAY);
  if (await peek(env.DB, `s:${addr}`, today) >= limits(env).signupsPerDay) {
    return apiError(429, 'kerf_slow_down', 'Too many new accounts from this network today. Try again tomorrow.', cors);
  }
  const code = newRecoveryCode();
  const user = await createUser(env.DB, { email: mail, name, ...(await hashKey(k, env)), recoveryHash: await recoveryHash(mail, code) });
  if (!user) return apiError(409, 'kerf_email_taken', 'There is already a Kerf account with this email. Sign in instead.', cors);
  await bump(env.DB, `s:${addr}`, today);
  const token = await createSession(env.DB, user.id);
  return json({ token, recoveryCode: code, user: publicUser(user) }, 200, cors);
}

export async function signIn(req: Request, env: Env, cors: Headers): Promise<Response> {
  const b = await readBody(req);
  const mail = email(b.email);
  const k = key(b.key);
  if (!mail || !k) return badInput(cors);
  const addr = await address(req, env);
  const wait = await tooManyFails(env, mail, addr, cors);
  if (wait) return wait;
  const user = await userByEmail(env.DB, mail);
  // the same work whether or not the account exists, so timing does not tell
  const ok = user ? await keyMatches(user, k) : (await pbkdf2(k, 'none', limits(env).passwordRounds), false);
  if (!user || !ok) {
    await failed(env, mail, addr);
    return apiError(401, 'kerf_wrong_password', 'That email and password do not match a Kerf account.', cors);
  }
  if (user.blocked) return apiError(403, 'kerf_blocked', 'This Kerf account has been turned off.', cors);
  await Promise.all([clearCounter(env.DB, `f:${mail}`, Math.floor(Date.now() / QUARTER_HOUR)), touchUser(env.DB, user.id)]);
  const token = await createSession(env.DB, user.id);
  return json({ token, user: publicUser(user) }, 200, cors);
}

/** A new password with the recovery code. Signs out everywhere else and issues a new code. */
export async function recover(req: Request, env: Env, cors: Headers): Promise<Response> {
  const b = await readBody(req);
  const mail = email(b.email);
  const k = key(b.key);
  const code = typeof b.recoveryCode === 'string' && b.recoveryCode.length <= 64 ? b.recoveryCode : null;
  if (!mail || !k || !code) return badInput(cors, 'Enter your email, your recovery code and a new password.');
  const addr = await address(req, env);
  const wait = await tooManyFails(env, mail, addr, cors);
  if (wait) return wait;
  const user = await userByEmail(env.DB, mail);
  if (!user || !sameString(await recoveryHash(mail, code), user.recovery_hash)) {
    await failed(env, mail, addr);
    return apiError(401, 'kerf_wrong_code', 'That email and recovery code do not match.', cors);
  }
  if (user.blocked) return apiError(403, 'kerf_blocked', 'This Kerf account has been turned off.', cors);
  const next = newRecoveryCode();
  await setPassword(env.DB, user.id, { ...(await hashKey(k, env)), recoveryHash: await recoveryHash(mail, next) });
  await endSessions(env.DB, user.id);
  const token = await createSession(env.DB, user.id);
  return json({ token, recoveryCode: next, user: publicUser(user) }, 200, cors);
}

/** Checks the current password for a change made while signed in. */
async function confirmPassword(req: Request, env: Env, user: User, k: string | null, cors: Headers): Promise<Response | null> {
  if (!k) return badInput(cors, 'Enter your password.');
  const addr = await address(req, env);
  const wait = await tooManyFails(env, user.email, addr, cors);
  if (wait) return wait;
  if (!(await keyMatches(user, k))) {
    await failed(env, user.email, addr);
    return apiError(401, 'kerf_wrong_password', 'That password is not right.', cors);
  }
  return null;
}

export async function changePassword(req: Request, env: Env, user: User, sessionHash: string, cors: Headers): Promise<Response> {
  const b = await readBody(req);
  const next = key(b.key);
  if (!next) return badInput(cors, 'Enter a new password.');
  const refused = await confirmPassword(req, env, user, key(b.current), cors);
  if (refused) return refused;
  await setPassword(env.DB, user.id, await hashKey(next, env));
  await endSessions(env.DB, user.id, sessionHash);
  return json({ ok: true }, 200, cors);
}

export async function deleteAccount(req: Request, env: Env, user: User, cors: Headers): Promise<Response> {
  const b = await readBody(req);
  const refused = await confirmPassword(req, env, user, key(b.key), cors);
  if (refused) return refused;
  await deleteUser(env.DB, user.id);
  return json({ ok: true }, 200, cors);
}
