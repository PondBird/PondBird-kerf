/** The parts of the Cloudflare runtime this server uses, typed here to keep it dependency-free. */

export interface D1Result<T = unknown> {
  results: T[];
  success: boolean;
  meta: { changes?: number };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Env {
  DB: D1Database;
  /** Secret: the Anthropic API key everyone's requests are billed to. */
  ANTHROPIC_API_KEY?: string;
  /** Secret: mixed into stored network addresses so they cannot be read back. Any long random string. */
  SESSION_SECRET?: string;
  /** Comma-separated origins of the website, e.g. https://pondbird.github.io */
  ALLOWED_ORIGINS?: string;
  /** The model every request runs on. */
  MODEL?: string;
  /** Each account's allowance per UTC day, in US dollars of API use. */
  USER_DAILY_USD?: string;
  /** Everyone together per UTC day, in US dollars. */
  DAILY_USD?: string;
  /** Requests per account per minute (one assistant reply is several requests). */
  PER_MINUTE?: string;
  /** Largest max_tokens a request may ask for. */
  MAX_TOKENS?: string;
  /** New accounts a day from one network address. */
  SIGNUPS_PER_DAY?: string;
  /** Rounds of PBKDF2 on the server, on top of the browser's. */
  PASSWORD_ROUNDS?: string;
  /** Testing only: where to send API requests instead of api.anthropic.com. */
  UPSTREAM?: string;
  /** Secret: a Resend API key, for the emails that reset passwords. */
  RESEND_API_KEY?: string;
  /** Who those emails come from, at a domain verified with Resend: Kerf <accounts@example.com> */
  EMAIL_FROM?: string;
  /** Testing only: where to send emails instead of Resend's API. */
  EMAIL_API?: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  password_salt: string;
  password_rounds: number;
  recovery_hash: string;
  blocked: number;
  daily_usd: number | null;
}
