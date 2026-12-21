import { DatabaseSync } from 'node:sqlite';
import init from '../worker/migrations/0001_init.sql?raw';
import designs from '../worker/migrations/0002_designs.sql?raw';
import pro from '../worker/migrations/0003_pro.sql?raw';
import monthly from '../worker/migrations/0004_monthly.sql?raw';
import type { D1Database, D1PreparedStatement } from '../worker/src/types';

/** Cloudflare D1, played by an in-memory SQLite database. */
export function d1(): D1Database & { raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  for (const m of [init, designs, pro, monthly]) raw.exec(m);
  const stmt = (sql: string, params: unknown[] = []): D1PreparedStatement => ({
    bind: (...v: unknown[]) => stmt(sql, v),
    first: async <T>() => (raw.prepare(sql).get(...params) ?? null) as T | null,
    all: async <T>() => ({ results: raw.prepare(sql).all(...params) as T[], success: true, meta: {} }),
    run: async () => { const r = raw.prepare(sql).run(...params); return { results: [], success: true, meta: { changes: Number(r.changes) } }; },
  });
  return { raw, prepare: (sql) => stmt(sql), batch: async (list) => Promise.all(list.map((s) => s.run())) };
}

