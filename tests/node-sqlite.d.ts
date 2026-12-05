// Just enough of Node's built-in SQLite for the assistant-server tests, which
// stand it in for Cloudflare D1. (The app itself never runs in Node.)
declare module 'node:sqlite' {
  interface StatementSync {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  }
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
  }
}
