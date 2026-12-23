/**
 * Designs saved to the Kerf account, so they open on any device the account signs in on.
 * Each change is saved in this browser at once (so nothing is lost when the page closes or
 * the connection drops) and sent to the account a few seconds later. The latest change wins:
 * the server keeps a copy only if it is newer than the one it has. Designs made in this
 * browser before signing in join the first account that signs in here.
 */
import type { Doc } from './core/types';
import { AccountError, accountRequest } from './account';
import { docFrom } from './core/doc-text';
import { BrowserDesigns, metaOf, pack, unpack, type DesignMeta, type DesignStore } from './designs';
import { storage } from './storage';

export interface RemoteMeta extends DesignMeta {
  deleted: boolean;
}

/** The account's side: Kerf's server, or a stand-in in tests. */
export interface Remote {
  list(): Promise<RemoteMeta[]>;
  get(id: string): Promise<{ data: string; updated: number } | null>;
  /** Saved: false when the account already has a newer copy. */
  put(id: string, body: { name: string; bodies: number; updated: number; data: string }, keepalive?: boolean): Promise<{ saved: boolean; updated: number }>;
  remove(id: string, updated: number): Promise<void>;
}

export const serverRemote: Remote = {
  async list() {
    return (await accountRequest<{ designs: RemoteMeta[] }>('GET', '/designs')).designs;
  },
  async get(id) {
    try {
      return await accountRequest<{ data: string; updated: number }>('GET', `/designs/${encodeURIComponent(id)}`);
    } catch (e) {
      if (e instanceof AccountError && e.status === 404) return null;
      throw e;
    }
  },
  put(id, body, keepalive) {
    return accountRequest('PUT', `/designs/${encodeURIComponent(id)}`, body, { keepalive, ok: [409] });
  },
  async remove(id, updated) {
    await accountRequest('DELETE', `/designs/${encodeURIComponent(id)}`, { updated });
  },
};

/** Where an account's copies are kept in this browser. */
export const accountPrefix = (email: string) => `kerf.account.${email.trim().toLowerCase()}`;

const CLAIMED = 'kerf.designs.claimedBy';

/**
 * Designs made in this browser without an account move to the first account that signs
 * in here, and are sent to it. Only once per browser, so a second account on the same
 * computer does not get the first one's designs.
 */
export function claimBrowserDesigns(into: BrowserDesigns, email: string): string[] {
  if (storage.get(CLAIMED) || !into.works) return [];
  const plain = new BrowserDesigns();
  const moved: string[] = [];
  for (const m of plain.readList()) {
    const json = plain.raw(m.id);
    if (!json) continue;
    if (!into.meta(m.id)) {
      try {
        into.saveRaw(m, json);
      } catch {
        // this browser is full: leave the rest where they are
        return moved;
      }
    }
    moved.push(m.id);
  }
  const current = plain.current();
  if (current && !into.current()) into.setCurrent(current);
  for (const id of moved) plain.removeNow(id);
  storage.set(CLAIMED, email.trim().toLowerCase());
  return moved;
}

/** How soon a change is sent to the account. Saves in this browser are at once. */
const SEND_AFTER = 4000;
/** How often the account is asked for changes made on other devices, while the page is in view. */
const LOOK_EVERY = 30_000;
/** keepalive requests, sent as the page closes, may carry this much. */
const KEEPALIVE_BYTES = 60_000;

export class AccountDesigns implements DesignStore {
  readonly where = 'account' as const;
  /** What the account had at the last look. */
  private remoteMeta = new Map<string, RemoteMeta>();
  private sendTimer: ReturnType<typeof setTimeout> | 0 = 0;
  private sending: Promise<void> | null = null;
  private onRemote: ((id: string) => void) | null = null;
  private open: string | null = null;
  /** Why the latest changes are not on the account yet, or null when they are. */
  problem: string | null = null;
  /** Told when `problem` changes. */
  onProblem: ((problem: string | null) => void) | null = null;

  constructor(readonly local: BrowserDesigns, private readonly remote: Remote = serverRemote, claimed: string[] = []) {
    if (claimed.length) {
      const p = this.pending();
      for (const id of claimed) p[id] ??= 'save';
      this.setPending(p);
    }
  }

  // ---- what this browser still has to send: 'save', or the time it was deleted

  private get PENDING() {
    return `${this.local.prefix}.pending`;
  }

  private pending(): Record<string, 'save' | number> {
    try {
      const p = JSON.parse(storage.get(this.PENDING) ?? '{}');
      return p && typeof p === 'object' ? p : {};
    } catch {
      return {};
    }
  }

  private setPending(p: Record<string, 'save' | number>) {
    if (Object.keys(p).length) storage.set(this.PENDING, JSON.stringify(p));
    else storage.remove(this.PENDING);
  }

  /** True when every change here is on the account. */
  get inStep(): boolean {
    return !Object.keys(this.pending()).length;
  }

  private report(problem: string | null) {
    if (problem === this.problem) return;
    this.problem = problem;
    this.onProblem?.(problem);
  }

  // ---- DesignStore

  async list(): Promise<DesignMeta[]> {
    try {
      await this.sync();
    } catch {
      // offline: what this browser has
    }
    const byId = new Map((await this.local.list()).map((m) => [m.id, m]));
    for (const r of this.remoteMeta.values()) {
      if (r.deleted) continue;
      const l = byId.get(r.id);
      if (!l || r.updated > l.updated) byId.set(r.id, { id: r.id, name: r.name, updated: r.updated, bodies: r.bodies });
    }
    return [...byId.values()].sort((a, b) => b.updated - a.updated);
  }

  async load(id: string): Promise<Doc | null> {
    const r = this.remoteMeta.get(id);
    const l = this.local.meta(id);
    if (r && !r.deleted && (!l || r.updated > l.updated) && this.pending()[id] !== 'save') {
      try {
        const got = await this.remote.get(id);
        if (got) {
          const json = await unpack(got.data);
          const doc = docFrom(json);
          if (doc) {
            try {
              this.local.saveRaw(metaOf(id, doc, got.updated), json);
            } catch {
              /* this browser is full: it still opens */
            }
            return doc;
          }
        }
      } catch {
        // offline: the copy here, if there is one
      }
    }
    return this.local.loadNow(id);
  }

  /** Saves in this browser at once, then to the account in a few seconds. Synchronous, for when the page is closing. */
  saveNow(id: string, doc: Doc) {
    this.local.saveNow(id, doc);
    const p = this.pending();
    p[id] = 'save';
    this.setPending(p);
    this.sendSoon();
  }

  async save(id: string, doc: Doc) {
    this.saveNow(id, doc);
  }

  async remove(id: string) {
    this.local.removeNow(id);
    const p = this.pending();
    p[id] = Date.now();
    this.setPending(p);
    const r = this.remoteMeta.get(id);
    if (r) this.remoteMeta.set(id, { ...r, deleted: true, updated: Date.now() });
    await this.send().catch(() => undefined);
  }

  current() {
    return this.local.current();
  }

  setCurrent(id: string) {
    this.open = id;
    this.local.setCurrent(id);
  }

  /** Looks for changes from other devices while the page is in view, and tells `fn` when the open design has one. */
  watch(fn: (id: string) => void) {
    this.onRemote = fn;
    if (typeof window === 'undefined') return;
    const look = () => {
      if (document.visibilityState !== 'visible') return;
      void this.sync().then(() => this.checkOpen()).catch(() => undefined);
    };
    setInterval(look, LOOK_EVERY);
    window.addEventListener('focus', look);
    window.addEventListener('online', look);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') look();
      else void this.send().catch(() => undefined);
    });
  }

  private checkOpen() {
    const id = this.open;
    if (!id) return;
    const r = this.remoteMeta.get(id);
    const l = this.local.meta(id);
    if (r && !r.deleted && l && r.updated > l.updated && this.pending()[id] !== 'save') this.onRemote?.(id);
  }

  /** A design that is newer on the account than here (it changed on another device). */
  newerThere(id: string): boolean {
    const r = this.remoteMeta.get(id);
    const l = this.local.meta(id);
    return !!r && !r.deleted && (!l || r.updated > l.updated);
  }

  // ---- keeping this browser and the account in step

  /** Asks the account what it has, drops copies deleted elsewhere, and sends what this browser has that is newer. */
  async sync(): Promise<void> {
    const remote = await this.remote.list();
    this.remoteMeta = new Map(remote.map((r) => [r.id, r]));
    const p = this.pending();
    for (const r of remote) {
      const l = this.local.meta(r.id);
      // deleted on another device: unless it changed here since, it goes here too
      if (r.deleted && l && !(p[r.id] === 'save' && l.updated > r.updated)) {
        this.local.removeNow(r.id);
        delete p[r.id];
      }
    }
    for (const l of await this.local.list()) {
      const r = this.remoteMeta.get(l.id);
      if (!r || l.updated > r.updated) p[l.id] ??= 'save';
    }
    this.setPending(p);
    await this.send();
  }

  private sendSoon() {
    if (this.sendTimer) return;
    this.sendTimer = setTimeout(() => {
      this.sendTimer = 0;
      void this.send().catch(() => undefined);
    }, SEND_AFTER);
  }

  /** Sends everything waiting, one design at a time. */
  send(): Promise<void> {
    if (this.sending) return this.sending;
    if (this.sendTimer) {
      clearTimeout(this.sendTimer);
      this.sendTimer = 0;
    }
    const run = (async () => {
      try {
        for (let guard = 0; guard < 500; guard++) {
          const p = this.pending();
          const id = Object.keys(p)[0];
          if (!id) break;
          const what = p[id];
          let sentAt = 0;
          if (what === 'save') {
            const meta = this.local.meta(id);
            const json = this.local.raw(id);
            if (meta && json) {
              sentAt = meta.updated;
              try {
                const res = await this.remote.put(id, { name: meta.name, bodies: meta.bodies, updated: meta.updated, data: await pack(json) });
                this.remoteMeta.set(id, res.saved
                  ? { ...meta, deleted: false }
                  : { ...(this.remoteMeta.get(id) ?? meta), updated: res.updated, deleted: false });
              } catch (e) {
                // a design the account cannot take stays in this browser only
                if (e instanceof AccountError && e.status === 413) {
                  this.done(id, what, sentAt);
                  this.report(`${meta.name} is too large to save to your Kerf account, so it is kept in this browser only. Use File, Save to file to keep a copy.`);
                  continue;
                }
                throw e;
              }
            }
          } else {
            await this.remote.remove(id, what);
          }
          this.done(id, what, sentAt);
        }
        this.report(null);
      } catch (e) {
        if (e instanceof AccountError && e.code === 'kerf_signin') this.report('Your sign-in has ended, so changes are saved in this browser only. Sign in again to save them to your account.');
        else if (e instanceof AccountError && e.code === 'kerf_account_full') this.report(e.message);
        else this.report('Saved in this browser. Kerf could not reach your account just now, and will send your changes when it can.');
        throw e;
      }
    })();
    this.sending = run;
    void run.catch(() => undefined).finally(() => {
      if (this.sending === run) this.sending = null;
    });
    return run;
  }

  /** Takes a sent design off the list, unless it changed again while it was being sent. */
  private done(id: string, what: 'save' | number, sentAt: number) {
    const p = this.pending();
    if (p[id] !== what) return;
    if (what === 'save' && (this.local.meta(id)?.updated ?? 0) !== sentAt && this.local.meta(id)) return;
    delete p[id];
    this.setPending(p);
  }

  /**
   * As the page closes: sends small waiting designs with requests that outlive the page.
   * Anything left is sent the next time Kerf opens here.
   */
  flush() {
    const p = this.pending();
    for (const [id, what] of Object.entries(p)) {
      if (what !== 'save') {
        void this.remote.remove(id, what).catch(() => undefined);
        continue;
      }
      const meta = this.local.meta(id);
      const json = this.local.raw(id);
      if (!meta || !json || json.length > KEEPALIVE_BYTES) continue;
      void this.remote.put(id, { name: meta.name, bodies: meta.bodies, updated: meta.updated, data: `j:${json}` }, true)
        .then((r) => { if (r.saved) this.done(id, what, meta.updated); })
        .catch(() => undefined);
    }
  }

  /** On signing out: the copies here go once everything is on the account; if not, they stay to be sent later. */
  leave() {
    if (this.inStep) this.local.clear();
  }
}
