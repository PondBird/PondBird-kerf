import type { Env } from './types';

const enc = new TextEncoder();

export function base64url(bytes: ArrayBuffer | Uint8Array): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** PBKDF2-SHA256, 32 bytes, as base64url. */
export async function pbkdf2(secret: string, salt: string, rounds: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: rounds }, key, 256);
  return base64url(bits);
}

/** Compares two strings in time that does not depend on where they differ. */
export function sameString(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function hex(bytes: ArrayBuffer | Uint8Array): string {
  return [...(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function utcDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The same moment n months later (or earlier), in UTC; the 31st becomes the month's last day. */
export function addMonths(ms: number, n: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

export function nextUtcMidnight(now = Date.now()): string {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

export function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
}

export function originAllowed(env: Env, origin: string | null): origin is string {
  return !!origin && allowedOrigins(env).includes(origin);
}

/** CORS headers for the website's origin; none for anyone else, so other sites cannot use this server. */
export function corsHeaders(env: Env, req: Request): Record<string, string> {
  const origin = req.headers.get('Origin');
  if (!originAllowed(env, origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': req.headers.get('Access-Control-Request-Headers') ?? 'authorization, content-type',
    'Access-Control-Expose-Headers': 'request-id, retry-after, x-should-retry',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/**
 * An error in the Anthropic API's own shape, so the website's API client reads it like any
 * other. `type` starts with kerf_ for this server's own limits; x-should-retry stops the
 * client retrying them.
 */
export function apiError(status: number, type: string, message: string, headers: Record<string, string> = {}): Response {
  return json({ type: 'error', error: { type, message } }, status, { 'x-should-retry': 'false', ...headers });
}

export function num(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : fallback;
}

const PRO_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'];

export function limits(env: Env) {
  const proModels = (env.PRO_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    /** The free plan's model. */
    model: env.MODEL || 'claude-haiku-5-5',
    /** Each free account a day; 0 means the assistant is for Kerf Pro only. */
    userDaily: num(env.USER_DAILY_USD, 0),
    /** Free accounts together a day. */
    daily: num(env.DAILY_USD, 3),
    /** Each Kerf Pro account a day. */
    proDaily: num(env.PRO_DAILY_USD, 2),
    /** A Kerf Pro account a month (its billing period); 0 for no monthly cap. */
    proMonthly: num(env.PRO_MONTHLY_USD, 15),
    proModels: proModels.length ? proModels : PRO_MODELS,
    perMinute: num(env.PER_MINUTE, 40),
    maxTokens: num(env.MAX_TOKENS, 32000),
    signupsPerDay: num(env.SIGNUPS_PER_DAY, 5),
    passwordRounds: num(env.PASSWORD_ROUNDS, 1000),
  };
}
