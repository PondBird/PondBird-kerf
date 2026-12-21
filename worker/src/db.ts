import type { D1Database, User } from './types';
import { randomToken, sha256, utcDay } from './util';

const DAY_MS = 86_400_000;
export const SESSION_DAYS = 60;

export interface NewUser { email: string; name: string; passwordHash: string; passwordSalt: string; passwordRounds: number; recoveryHash: string }

export async function userByEmail(db: D1Database, email: string): Promise<User | null> {
  return db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<User>();
}

/** Adds an account; null if the email is taken. */
export async function createUser(db: D1Database, u: NewUser, now = Date.now()): Promise<User | null> {
  const id = `u_${randomToken(12)}`;
  const r = await db.prepare(`INSERT INTO users (id, email, name, password_hash, password_salt, password_rounds, recovery_hash, created_at, last_seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING`)
    .bind(id, u.email, u.name, u.passwordHash, u.passwordSalt, u.passwordRounds, u.recoveryHash, now, now).run();
  if (!r.meta.changes) return null;
  return { id, email: u.email, name: u.name, password_hash: u.passwordHash, password_salt: u.passwordSalt, password_rounds: u.passwordRounds, recovery_hash: u.recoveryHash, blocked: 0, daily_usd: null };
}

export async function setPassword(db: D1Database, userId: string, p: { passwordHash: string; passwordSalt: string; passwordRounds: number; recoveryHash?: string }) {
  await db.prepare('UPDATE users SET password_hash = ?, password_salt = ?, password_rounds = ?, recovery_hash = COALESCE(?, recovery_hash) WHERE id = ?')
    .bind(p.passwordHash, p.passwordSalt, p.passwordRounds, p.recoveryHash ?? null, userId).run();
}

export async function touchUser(db: D1Database, userId: string, now = Date.now()) {
  await db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(now, userId).run();
}

/** Signs an account out everywhere, except perhaps the session given. */
export async function endSessions(db: D1Database, userId: string, keepHash = '') {
  await db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(userId, keepHash).run();
}

/** Starts a session; the token goes to the browser, only its hash is stored. */
export async function createSession(db: D1Database, userId: string, now = Date.now()): Promise<string> {
  const token = randomToken(32);
  await db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, now, now + SESSION_DAYS * DAY_MS).run();
  return token;
}

export async function sessionUser(db: D1Database, token: string, now = Date.now()): Promise<{ user: User; hash: string } | null> {
  if (!token || token.length > 200) return null;
  const hash = await sha256(token);
  const row = await db.prepare('SELECT u.*, s.expires_at AS session_expires FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?')
    .bind(hash).first<User & { session_expires: number }>();
  if (!row || row.session_expires < now) return null;
  const { session_expires, ...user } = row;
  // keep a session that is in use from running out
  if (session_expires - now < (SESSION_DAYS / 2) * DAY_MS) {
    await db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(now + SESSION_DAYS * DAY_MS, hash).run();
  }
  return { user, hash };
}

export async function endSession(db: D1Database, hash: string) {
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash).run();
}

/**
 * Deletes the account, its designs and what it published, takes back its thumbs up, and
 * signs it out everywhere. Usage rows keep only the opaque id, for today's totals.
 */
export async function deleteUser(db: D1Database, userId: string) {
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM designs WHERE user_id = ?').bind(userId),
    db.prepare('UPDATE gallery SET likes = MAX(0, likes - 1) WHERE id IN (SELECT gallery_id FROM gallery_likes WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM gallery_likes WHERE user_id = ? OR gallery_id IN (SELECT id FROM gallery WHERE user_id = ?)').bind(userId, userId),
    db.prepare('DELETE FROM gallery_reports WHERE user_id = ? OR gallery_id IN (SELECT id FROM gallery WHERE user_id = ?)').bind(userId, userId),
    db.prepare('DELETE FROM gallery WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);
}

/** Stores a password-reset link's hash; any earlier link for the account stops working. */
export async function addReset(db: D1Database, userId: string, tokenHash: string, expiresAt: number) {
  await db.batch([
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(userId),
    db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(tokenHash, userId, expiresAt),
  ]);
}

/** The account a password-reset link is for, while it still works. */
export async function resetUser(db: D1Database, tokenHash: string, now = Date.now()): Promise<User | null> {
  return db.prepare('SELECT u.* FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ? AND r.expires_at > ?')
    .bind(tokenHash, now).first<User>();
}

export async function endResets(db: D1Database, userId: string) {
  await db.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(userId).run();
}

export async function userSpend(db: D1Database, userId: string, day = utcDay()): Promise<number> {
  const r = await db.prepare('SELECT usd FROM usage WHERE day = ? AND user_id = ?').bind(day, userId).first<{ usd: number }>();
  return r?.usd ?? 0;
}

export async function daySpend(db: D1Database, day = utcDay()): Promise<number> {
  const r = await db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM usage WHERE day = ?').bind(day).first<{ usd: number }>();
  return r?.usd ?? 0;
}

/**
 * What an account used on Kerf Pro since a moment, in US dollars, counted in whole UTC days
 * (the day it starts on counts in full). Free-allowance use is left out.
 */
export async function monthSpend(db: D1Database, userId: string, from: number): Promise<number> {
  const r = await db.prepare('SELECT COALESCE(SUM(usd - free_usd), 0) AS usd FROM usage WHERE user_id = ? AND day >= ?')
    .bind(userId, utcDay(from)).first<{ usd: number }>();
  return Math.max(0, r?.usd ?? 0);
}

/** What free accounts used today, together. */
export async function freeDaySpend(db: D1Database, day = utcDay()): Promise<number> {
  const r = await db.prepare('SELECT COALESCE(SUM(free_usd), 0) AS usd FROM usage WHERE day = ?').bind(day).first<{ usd: number }>();
  return r?.usd ?? 0;
}

export async function addUsage(db: D1Database, userId: string, usd: number, input: number, output: number, free = false, day = utcDay()) {
  await db.prepare(`INSERT INTO usage (day, user_id, requests, usd, input_tokens, output_tokens, free_usd) VALUES (?, ?, 1, ?, ?, ?, ?)
    ON CONFLICT (day, user_id) DO UPDATE SET requests = requests + 1, usd = usd + excluded.usd,
      input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
      free_usd = free_usd + excluded.free_usd`)
    .bind(day, userId, usd, input, output, free ? usd : 0).run();
}

/** Adds one to a rate counter for this window; returns the count so far. */
export async function bump(db: D1Database, key: string, window: number): Promise<number> {
  const r = await db.prepare(`INSERT INTO counters (key, window, count) VALUES (?, ?, 1)
    ON CONFLICT (key, window) DO UPDATE SET count = count + 1 RETURNING count`).bind(key, window).first<{ count: number }>();
  return r?.count ?? 1;
}

export async function peek(db: D1Database, key: string, window: number): Promise<number> {
  const r = await db.prepare('SELECT count FROM counters WHERE key = ? AND window = ?').bind(key, window).first<{ count: number }>();
  return r?.count ?? 0;
}

export async function clearCounter(db: D1Database, key: string, window: number) {
  await db.prepare('DELETE FROM counters WHERE key = ? AND window = ?').bind(key, window).run();
}

/** Clears out old rate counters and expired sessions. */
export async function tidy(db: D1Database, now = Date.now()) {
  await db.batch([
    // windows are minutes, quarter hours or days since 1970; every key kind is cleared after two days
    db.prepare(`DELETE FROM counters WHERE ((key LIKE 'm:%' OR key LIKE 'b:%') AND window < ?) OR (key LIKE 'f:%' AND window < ?)
      OR ((key LIKE 's:%' OR key LIKE 'g:%') AND window < ?) OR ((key LIKE 'r:%' OR key LIKE 'p:%') AND window < ?)`)
      .bind(Math.floor(now / 60_000) - 10, Math.floor(now / 900_000) - 4, Math.floor(now / 86_400_000) - 2, Math.floor(now / 3_600_000) - 48),
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    db.prepare('DELETE FROM password_resets WHERE expires_at < ?').bind(now),
    // deleted designs are remembered for 90 days, for devices that have not been back since
    db.prepare('DELETE FROM designs WHERE deleted = 1 AND updated < ?').bind(now - 90 * 86_400_000),
  ]);
}
