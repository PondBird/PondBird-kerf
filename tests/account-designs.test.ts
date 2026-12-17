import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountDesigns, accountPrefix, claimBrowserDesigns, type Remote, type RemoteMeta } from '../src/account-designs';
import { AccountError } from '../src/account';
import { BrowserDesigns, unpack } from '../src/designs';
import { addPart, createDoc } from '../src/core/doc';

/** localStorage, played by a map (one per test: one browser). */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
    keys: () => [...m.keys()],
  };
}

/** Kerf's server, played by a map: the latest change wins, deletions are remembered. */
function fakeServer() {
  const rows = new Map<string, RemoteMeta & { data: string | null }>();
  let offline = false;
  const check = () => { if (offline) throw new AccountError('Could not reach Kerf.', 'network'); };
  const remote: Remote = {
    async list() { check(); return [...rows.values()].map(({ data: _d, ...m }) => m); },
    async get(id) { check(); const r = rows.get(id); return r && !r.deleted ? { data: r.data!, updated: r.updated } : null; },
    async put(id, b) {
      check();
      const r = rows.get(id);
      if (r && b.updated < r.updated) return { saved: false, updated: r.updated };
      rows.set(id, { id, name: b.name, bodies: b.bodies, updated: b.updated, data: b.data, deleted: false });
      return { saved: true, updated: b.updated };
    },
    async remove(id, updated) {
      check();
      const r = rows.get(id);
      if (r && updated < r.updated) return;
      rows.set(id, { id, name: r?.name ?? '', bodies: 0, updated, data: null, deleted: true });
    },
  };
  return { remote, rows, setOffline: (v: boolean) => { offline = v; } };
}

const design = (name: string, boxes = 1) => {
  const doc = createDoc(name);
  for (let i = 0; i < boxes; i++) addPart(doc, { shape: 'box', params: { width: 10 + i, depth: 10, height: 10 } });
  return doc;
};

let now = 1_000_000;
let otherDevice: ReturnType<typeof fakeStorage>;
beforeEach(() => {
  vi.stubGlobal('localStorage', fakeStorage());
  otherDevice = fakeStorage();
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** A second device: its own browser storage, the same account. */
function onAnotherDevice<T>(fn: () => Promise<T>): Promise<T> {
  const mine = globalThis.localStorage;
  vi.stubGlobal('localStorage', otherDevice);
  return fn().finally(() => vi.stubGlobal('localStorage', mine));
}

describe('designs saved to the Kerf account', () => {
  it('saves in this browser at once and to the account soon after', async () => {
    const server = fakeServer();
    const a = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
    a.saveNow('d1', design('Bracket', 2));
    expect(a.local.loadNow('d1')?.name).toBe('Bracket');
    expect(a.inStep).toBe(false);
    await a.send();
    expect(a.inStep).toBe(true);
    const row = server.rows.get('d1')!;
    expect(row).toMatchObject({ name: 'Bracket', bodies: 2, deleted: false });
    expect(JSON.parse(await unpack(row.data!)).name).toBe('Bracket');
  });

  it('opens on another device, and shows changes made there', async () => {
    const server = fakeServer();
    const a = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
    a.saveNow('d1', design('Bracket'));
    await a.send();
    await onAnotherDevice(async () => {
      const b = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
      expect((await b.list()).map((m) => m.name)).toEqual(['Bracket']);
      expect((await b.load('d1'))?.order).toHaveLength(1);
      // now kept on this device too, and changed here
      expect(b.local.meta('d1')).not.toBeNull();
      b.saveNow('d1', design('Bracket v2', 3));
      await b.send();
    });
    await a.sync();
    expect(a.newerThere('d1')).toBe(true);
    const doc = await a.load('d1');
    expect(doc?.name).toBe('Bracket v2');
    expect(doc?.order).toHaveLength(3);
    expect(a.newerThere('d1')).toBe(false);
  });

  it('deletes on every device, and an older copy never overwrites a newer one', async () => {
    const server = fakeServer();
    const a = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
    a.saveNow('d1', design('Keep'));
    a.saveNow('d2', design('Bin'));
    await a.send();
    await onAnotherDevice(async () => {
      const b = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
      await b.list();
      await b.load('d2');
      expect(b.local.meta('d2')).not.toBeNull();
    });
    await a.remove('d2');
    expect(server.rows.get('d2')?.deleted).toBe(true);
    await onAnotherDevice(async () => {
      const b = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
      expect((await b.list()).map((m) => m.name)).toEqual(['Keep']);
      expect(b.local.meta('d2')).toBeNull();
    });
    // a copy saved before a newer one on the account does not replace it
    server.rows.set('d1', { ...server.rows.get('d1')!, updated: now + 1_000_000, name: 'Newer' });
    await a.sync();
    expect(server.rows.get('d1')?.name).toBe('Newer');
  });

  it('keeps working offline and sends the changes when the account answers again', async () => {
    const server = fakeServer();
    const a = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
    const problems: (string | null)[] = [];
    a.onProblem = (p) => problems.push(p);
    server.setOffline(true);
    a.saveNow('d1', design('Offline work'));
    await expect(a.send()).rejects.toThrow();
    expect(a.problem).toMatch(/Saved in this browser/);
    expect(a.local.loadNow('d1')?.name).toBe('Offline work');
    // listing still shows what is here
    expect((await a.list()).map((m) => m.name)).toEqual(['Offline work']);
    server.setOffline(false);
    await a.sync();
    expect(a.problem).toBeNull();
    expect(server.rows.get('d1')?.name).toBe('Offline work');
    expect(problems.at(-1)).toBeNull();
  });

  it('gives designs made here before signing in to the first account only, and clears copies on leaving', async () => {
    const plain = new BrowserDesigns();
    plain.saveNow('old1', design('Made before signing in'));
    const server = fakeServer();
    const mine = new BrowserDesigns(accountPrefix('ada@example.com'));
    const claimed = claimBrowserDesigns(mine, 'Ada@Example.com');
    expect(claimed).toEqual(['old1']);
    expect(plain.readList()).toEqual([]);
    const a = new AccountDesigns(mine, server.remote, claimed);
    await a.send();
    expect(server.rows.get('old1')?.name).toBe('Made before signing in');
    // a second account on this browser gets nothing of the first's
    expect(claimBrowserDesigns(new BrowserDesigns(accountPrefix('bob@example.com')), 'bob@example.com')).toEqual([]);
    // signing out: the copies go, since the account has them
    a.leave();
    expect(mine.readList()).toEqual([]);
    expect((globalThis.localStorage as unknown as { keys(): string[] }).keys().filter((k) => k.startsWith(accountPrefix('ada@example.com')))).toEqual([]);
  });

  it('keeps copies on leaving while changes are still waiting to be sent', async () => {
    const server = fakeServer();
    server.setOffline(true);
    const a = new AccountDesigns(new BrowserDesigns(accountPrefix('ada@example.com')), server.remote);
    a.saveNow('d1', design('Not sent yet'));
    await a.send().catch(() => undefined);
    a.leave();
    expect(a.local.loadNow('d1')?.name).toBe('Not sent yet');
  });
});
