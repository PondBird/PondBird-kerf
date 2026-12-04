/**
 * Where designs are kept: a list of them, each saved as you work. On the
 * website they stay in this browser. Inside Claude each viewer's designs are
 * saved to their own private space on the artifact, so their Claude account
 * is their Kerf account: the designs follow them to any device, and nobody
 * else (the artifact's owner included) can read them.
 */
import type { Doc } from './core/types';
import { storage } from './storage';

export interface DesignMeta {
  id: string;
  name: string;
  /** When it was last saved, ms since 1970. */
  updated: number;
  bodies: number;
}

export interface DesignStore {
  /** 'browser': this browser only. 'claude': the viewer's Claude account. */
  readonly where: 'browser' | 'claude';
  list(): Promise<DesignMeta[]>;
  load(id: string): Promise<Doc | null>;
  /** Rejects with a message a person can act on when it cannot be saved. */
  save(id: string, doc: Doc): Promise<void>;
  remove(id: string): Promise<void>;
  /** The design that was open last time. */
  current(): string | null;
  setCurrent(id: string): void;
  /** Another tab or device saved a design. */
  watch(fn: (id: string) => void): void;
}

export function newDesignId(): string {
  const r = Math.random().toString(36).slice(2, 8);
  return `d${Date.now().toString(36)}${r}`;
}

export function isDoc(doc: unknown): doc is Doc {
  const d = doc as Doc | null;
  return !!d && d.version === 1 && typeof d.nodes === 'object' && !!d.nodes && Array.isArray(d.order);
}

const metaOf = (id: string, doc: Doc): DesignMeta => ({ id, name: doc.name, updated: Date.now(), bodies: doc.order.length });

// ---------------------------------------------------------------- this browser

const INDEX = 'kerf.designs';
const CURRENT = 'kerf.current';
const OLD_AUTOSAVE = 'kerf.autosave';
const key = (id: string) => `kerf.design.${id}`;

export class BrowserDesigns implements DesignStore {
  readonly where = 'browser' as const;
  /** False when the browser will not store anything (private browsing, storage switched off). */
  readonly works: boolean;

  constructor() {
    this.works = storage.set('kerf.probe', '1');
    storage.remove('kerf.probe');
    this.migrate();
  }

  /** Earlier versions kept one design, overwritten by each new one; it becomes the first in the list. */
  private migrate() {
    const old = storage.get(OLD_AUTOSAVE);
    if (!old) return;
    try {
      const doc = JSON.parse(old);
      if (isDoc(doc) && doc.order.length) {
        const id = newDesignId();
        if (storage.set(key(id), old)) {
          this.writeIndex([metaOf(id, doc), ...this.readIndex()]);
          storage.set(CURRENT, id);
        } else return;
      }
    } catch {
      /* not a design */
    }
    storage.remove(OLD_AUTOSAVE);
  }

  private readIndex(): DesignMeta[] {
    try {
      const list = JSON.parse(storage.get(INDEX) ?? '[]');
      return Array.isArray(list) ? list.filter((m) => m && typeof m.id === 'string') : [];
    } catch {
      return [];
    }
  }

  private writeIndex(list: DesignMeta[]): boolean {
    return storage.set(INDEX, JSON.stringify(list));
  }

  /** Synchronous, so the page opens straight onto the last design. */
  loadNow(id: string): Doc | null {
    try {
      const doc = JSON.parse(storage.get(key(id)) ?? 'null');
      return isDoc(doc) ? doc : null;
    } catch {
      return null;
    }
  }

  async list() {
    return this.readIndex().sort((a, b) => b.updated - a.updated);
  }

  async load(id: string) {
    return this.loadNow(id);
  }

  /** Synchronous, so it can run while the page is closing. */
  saveNow(id: string, doc: Doc) {
    if (!storage.set(key(id), JSON.stringify(doc))) {
      throw new Error('This browser would not store the design (its storage is full or switched off). Use File, Save to file to keep a copy.');
    }
    const list = this.readIndex().filter((m) => m.id !== id);
    this.writeIndex([metaOf(id, doc), ...list]);
  }

  async save(id: string, doc: Doc) {
    this.saveNow(id, doc);
  }

  async remove(id: string) {
    storage.remove(key(id));
    this.writeIndex(this.readIndex().filter((m) => m.id !== id));
  }

  current() {
    const id = storage.get(CURRENT);
    return id && storage.get(key(id)) ? id : this.readIndex().sort((a, b) => b.updated - a.updated)[0]?.id ?? null;
  }

  setCurrent(id: string) {
    storage.set(CURRENT, id);
  }

  watch(fn: (id: string) => void) {
    window.addEventListener('storage', (e) => {
      if (e.key?.startsWith('kerf.design.')) fn(e.key.slice('kerf.design.'.length));
    });
  }
}

// ---------------------------------------------------------------- the viewer's Claude account

/** The parts of the artifact runtime's db capability this uses. */
interface DbDoc {
  get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
  set(data: Record<string, unknown>): Promise<void>;
  delete(): Promise<void>;
  onSnapshot(next: (snap: { exists: boolean; data(): Record<string, unknown> | undefined; metadata: { hasPendingWrites: boolean } }) => void, error?: (e: unknown) => void): () => void;
}
interface DbCollection {
  doc(id: string): DbDoc;
  where(field: string, op: string, value: unknown): { get(): Promise<{ docs: Array<{ id: string; data(): Record<string, unknown> | undefined }> }> };
}
export interface Db {
  collection(path: string): DbCollection;
}

/** A document body may be 256 KiB; designs are stored gzipped, which shrinks them several times. */
const MAX_BYTES = 250 * 1024;

async function pack(text: string): Promise<string> {
  if (typeof CompressionStream === 'undefined') return `j:${text}`;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `z:${btoa(bin)}`;
}

async function unpack(s: string): Promise<string> {
  if (s.startsWith('j:')) return s.slice(2);
  const bin = atob(s.slice(2));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

export class ClaudeDesigns implements DesignStore {
  readonly where = 'claude' as const;
  private readonly col: DbCollection;
  private writing = new Map<string, Promise<void>>();
  private watching: string | null = null;
  private unwatch: (() => void) | null = null;
  private onRemote: ((id: string) => void) | null = null;
  /** What this page wrote last, per design, so its own writes do not count as someone else's. */
  private mine = new Map<string, number>();

  constructor(db: Db, userId: string) {
    // the viewer's own subtree, private to them
    this.col = db.collection(`data/users/${userId}`);
  }

  private ref(id: string) {
    return this.col.doc(`design-${id}`);
  }

  async list(): Promise<DesignMeta[]> {
    const snap = await this.col.where('kind', '==', 'design').get();
    return snap.docs.map((d) => {
      const v = d.data() ?? {};
      return { id: String(v.id ?? d.id.replace(/^design-/, '')), name: String(v.name ?? 'Untitled design'), updated: Number(v.updated) || 0, bodies: Number(v.bodies) || 0 };
    }).sort((a, b) => b.updated - a.updated);
  }

  async load(id: string): Promise<Doc | null> {
    const snap = await this.ref(id).get();
    const v = snap.exists ? snap.data() : undefined;
    if (!v || typeof v.doc !== 'string') return null;
    try {
      const doc = JSON.parse(await unpack(v.doc));
      return isDoc(doc) ? doc : null;
    } catch {
      return null;
    }
  }

  async save(id: string, doc: Doc): Promise<void> {
    // one write at a time per design
    const before = this.writing.get(id);
    const run = (async () => {
      if (before) await before.catch(() => undefined);
      const body = await pack(JSON.stringify(doc));
      if (body.length > MAX_BYTES) throw new Error('This design is too large to save to your Claude account. Use File, Save to file to keep a copy.');
      const meta = metaOf(id, doc);
      this.mine.set(id, meta.updated);
      try {
        await this.ref(id).set({ kind: 'design', ...meta, doc: body });
      } catch (e) {
        const code = (e as { code?: string } | null)?.code;
        if (code === 'quota_exceeded') throw new Error('Your Claude account has no room for more designs here. Delete some in File, My designs.');
        if (code === 'unavailable') {
          await new Promise((r) => setTimeout(r, 500 + Math.random() * 1000));
          await this.ref(id).set({ kind: 'design', ...meta, doc: body });
          return;
        }
        throw new Error('The design could not be saved to your Claude account just now. Kerf will try again when you next change it.');
      }
    })();
    this.writing.set(id, run);
    try {
      await run;
    } finally {
      if (this.writing.get(id) === run) this.writing.delete(id);
    }
  }

  async remove(id: string) {
    await this.ref(id).delete();
  }

  current() {
    return storage.get(CURRENT);
  }

  setCurrent(id: string) {
    storage.set(CURRENT, id);
    this.follow(id);
  }

  watch(fn: (id: string) => void) {
    this.onRemote = fn;
  }

  /** Listens to the open design, so a change from another device shows here. */
  private follow(id: string) {
    if (this.watching === id) return;
    this.unwatch?.();
    this.watching = id;
    this.unwatch = this.ref(id).onSnapshot((snap) => {
      const v = snap.data();
      if (!snap.exists || !v || snap.metadata.hasPendingWrites) return;
      const updated = Number(v.updated) || 0;
      if (updated > (this.mine.get(id) ?? 0)) this.onRemote?.(id);
    }, () => undefined);
  }
}
