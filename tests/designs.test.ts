import { describe, expect, it } from 'vitest';
import { ClaudeDesigns, type Db } from '../src/designs';
import { addPart, createDoc } from '../src/core/doc';

/** A stand-in for the artifact db: documents in a map, with the calls ClaudeDesigns makes. */
function fakeDb(opts: { failWith?: string } = {}) {
  const docs = new Map<string, Record<string, unknown>>();
  const listeners = new Map<string, Array<(s: unknown) => void>>();
  const snap = (path: string, pending = false) => ({ exists: docs.has(path), data: () => docs.get(path), metadata: { hasPendingWrites: pending } });
  let writes = 0;
  const db: Db = {
    collection(col: string) {
      return {
        doc(id: string) {
          const path = `${col}/${id}`;
          return {
            async get() { return snap(path); },
            async set(data: Record<string, unknown>) {
              if (opts.failWith) throw { code: opts.failWith, message: 'no' };
              writes++;
              docs.set(path, structuredClone(data));
              for (const l of listeners.get(path) ?? []) l(snap(path));
            },
            async delete() { docs.delete(path); },
            onSnapshot(next: (s: never) => void) {
              listeners.set(path, [...(listeners.get(path) ?? []), next as (s: unknown) => void]);
              return () => undefined;
            },
          };
        },
        where(field: string, _op: string, value: unknown) {
          return {
            async get() {
              return { docs: [...docs].filter(([p, v]) => p.startsWith(`${col}/`) && v[field] === value).map(([p, v]) => ({ id: p.slice(col.length + 1), data: () => v })) };
            },
          };
        },
      };
    },
  };
  return { db, docs, writes: () => writes, write: (path: string, data: Record<string, unknown>) => { docs.set(path, data); for (const l of listeners.get(path) ?? []) l(snap(path)); } };
}

describe('designs saved to the Claude account', () => {
  it('saves, lists, loads and deletes designs in the viewer’s own space', async () => {
    const f = fakeDb();
    const store = new ClaudeDesigns(f.db, 'user-1');
    const doc = createDoc('Motor mount');
    addPart(doc, { shape: 'box', params: { width: 40, depth: 30, height: 5 } });
    await store.save('a1', doc);
    await store.save('b2', createDoc('Second'));
    expect([...f.docs.keys()].sort()).toEqual(['data/users/user-1/design-a1', 'data/users/user-1/design-b2']);
    const saved = f.docs.get('data/users/user-1/design-a1')!;
    expect(saved).toMatchObject({ kind: 'design', id: 'a1', name: 'Motor mount', bodies: 1 });
    // stored compressed
    expect(String(saved.doc).startsWith('z:')).toBe(true);
    const list = await store.list();
    expect(list.map((m) => m.name).sort()).toEqual(['Motor mount', 'Second']);
    expect(await store.load('a1')).toEqual(doc);
    expect(await store.load('nope')).toBeNull();
    await store.remove('b2');
    expect((await store.list()).map((m) => m.id)).toEqual(['a1']);
  });

  it('writes one at a time, in order', async () => {
    const f = fakeDb();
    const store = new ClaudeDesigns(f.db, 'u');
    const docs = [1, 2, 3].map((i) => createDoc(`v${i}`));
    await Promise.all(docs.map((d) => store.save('x', d)));
    expect((await store.load('x'))!.name).toBe('v3');
    expect(f.writes()).toBe(3);
  });

  it('says why a save failed', async () => {
    const store = new ClaudeDesigns(fakeDb({ failWith: 'quota_exceeded' }).db, 'u');
    await expect(store.save('x', createDoc())).rejects.toThrow(/no room/);
    const other = new ClaudeDesigns(fakeDb({ failWith: 'revoked' }).db, 'u');
    await expect(other.save('x', createDoc())).rejects.toThrow(/could not be saved/);
  });

  it('tells the page when another device saves the open design, but not for its own saves', async () => {
    const f = fakeDb();
    const store = new ClaudeDesigns(f.db, 'u');
    const seen: string[] = [];
    store.watch((id) => seen.push(id));
    store.setCurrent('x');
    await store.save('x', createDoc('mine'));
    expect(seen).toEqual([]);
    f.write('data/users/u/design-x', { kind: 'design', id: 'x', name: 'theirs', updated: Date.now() + 1000, bodies: 0, doc: 'j:{}' });
    expect(seen).toEqual(['x']);
  });
});
