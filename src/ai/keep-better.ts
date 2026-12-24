/**
 * Building something again does not always make it better. During a reply that
 * works from a picture, this remembers the design as it was when the reply began
 * and at every comparison, tells the assistant when an earlier version matched
 * the picture better, and at the end names the version to keep. Used by both
 * assistant versions.
 */
import { GeometryEngine } from '../core/kernel';
import { visibleBodies } from '../core/doc';
import type { Doc } from '../core/types';
import { bodiesOf } from './picture-tools';
import { outcomeData } from './picture-check';
import { lineUp } from './sides-check';
import type { ToolContext, ToolOutcome } from './toolkit';

/** What another version must gain to be kept instead, in points of overlap, and what it must reach at all. */
const BETTER = 2.5, LEAST = 60;
/** Versions weighed at the end: the newest of those compared, and the one the reply began with. */
const MOST = 3;

interface Match { overlap: number; total: number }
export interface Kept { doc: Doc; now: number; then: number; from: 'start' | 'earlier' }

type Run = (ctx: ToolContext, name: string, input: unknown) => Promise<ToolOutcome>;

export class Versions {
  private seen: Doc[] = [];
  private asked: Record<string, unknown> | null = null;
  private pictures = new Set<number>();
  private onPurpose = false;
  private known = new WeakMap<Doc, { key: string; m: Match | null }>();

  constructor(private start: Doc, private ctx: () => ToolContext, private run: Run) {}

  /**
   * After a comparison of the whole design with one of the user's own pictures:
   * the result, with a word on an earlier version that matched better.
   */
  async compared(name: string, input: unknown, outcome: ToolOutcome): Promise<ToolOutcome> {
    if (name !== 'compare_with_image' || outcome.isError) return outcome;
    const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>, d = outcomeData(outcome);
    if (i.differs_on_purpose === true) this.onPurpose = true;
    if (!d || d.drawn || i.focus_ids || i.region) return outcome;
    const n = typeof d.picture === 'number' ? d.picture : (d.picture as { number?: number } | undefined)?.number;
    if (!n) return outcome;
    const doc = this.ctx().store.doc;
    this.pictures.add(n);
    this.asked = { ...(d.view ? { view: d.view } : {}), ...(i.background ? { background: i.background } : {}), show: false };
    if (!this.seen.includes(doc)) this.seen.push(doc);
    if (this.onPurpose || d.pass === true) return outcome;
    const best = await this.best().catch(() => null);
    if (!best) return outcome;
    return withData(outcome, {
      matched_better_before: `The design as it was ${best.from === 'start' ? 'when this reply began' : 'at an earlier comparison in this reply'} overlaps the picture by ${best.then}%, and this one by ${best.now}%, each from its own best camera. Find what this one lost (a part left out, a shape made plainer, a size changed) and put it back. When your reply ends, Kerf keeps the version that matches better. If the user asked for something that the picture does not show, so that it should differ, compare again with "differs_on_purpose": true.`,
    });
  }

  /** The version that matches the pictures clearly better than the design as it is now, if there is one. */
  async best(): Promise<Kept | null> {
    const doc = this.ctx().store.doc;
    if (this.onPurpose || !this.pictures.size || !visibleBodies(doc).length) return null;
    const others = [...this.seen.filter((d) => d !== doc).slice(-MOST)];
    if (this.start !== doc && !others.includes(this.start) && rebuilt(this.start, doc)) others.unshift(this.start);
    if (!others.length) return null;
    const now = await this.match(doc);
    if (!now) return null;
    let best: Kept | null = null, total = now.total;
    for (const d of others) {
      const m = await this.match(d);
      if (!m || m.overlap < LEAST || m.overlap < now.overlap + BETTER || m.total > total + 1e-6) continue;
      if (best && m.overlap <= best.then) continue;
      best = { doc: d, now: Math.round(now.overlap), then: Math.round(m.overlap), from: d === this.start ? 'start' : 'earlier' };
      total = Math.max(m.total, now.total);
    }
    return best;
  }

  /** How well a version matches the pictures it was compared with, each through the camera that suits that version best. */
  private async match(doc: Doc): Promise<Match | null> {
    const ctx = this.ctx(), pics = [...this.pictures].map((n) => ({ n, pic: ctx.pictures!()[n - 1] })).filter((p) => p.pic && !p.pic.drawn);
    const key = JSON.stringify(pics.map((p) => [p.n, p.pic.camera ?? null]));
    const hit = this.known.get(doc);
    if (hit?.key === key) return hit.m;
    const engine = new GeometryEngine();
    const own = { ...ctx, store: { doc, selection: [] } as unknown as ToolContext['store'], engine, images: false };
    let m: Match | null = null;
    try {
      const list: Match[] = [];
      const b = visibleBodies(doc).length ? bodiesOf(own) : null;
      for (const { n, pic } of b?.ids.length ? pics : []) {
        if (pic.camera) {
          const s = await lineUp(pic, { meshes: b!.meshes }, { turn: !pic.exact });
          if (s) list.push({ overlap: s.best, total: s.total });
        } else {
          const d = outcomeData(await this.run(own, 'compare_with_image', { ...this.asked, image: n }));
          if (typeof d?.overlap_percent === 'number') list.push({ overlap: d.overlap_percent, total: 1 - d.overlap_percent / 100 });
        }
      }
      if (list.length) m = { overlap: list.reduce((s, q) => s + q.overlap, 0) / list.length, total: list.reduce((s, q) => s + q.total, 0) / list.length };
    } finally {
      engine.dispose();
    }
    this.known.set(doc, { key, m });
    return m;
  }
}

/** Whether at least half of what the design showed was made again or taken away: a new version, not a change to it. */
export function rebuilt(was: Doc, now: Doc): boolean {
  const ids = visibleBodies(was);
  const same = (id: string): boolean => {
    const a = was.nodes[id], b = now.nodes[id];
    if (!a || !b || a.kind !== b.kind) return false;
    const shape = (n: typeof a) => JSON.stringify([n.kind === 'part' ? [n.shape, n.params] : 'children' in n ? n.children : null, n.edges ?? null, n.position, n.rotation]);
    return shape(a) === shape(b) && (!('children' in a) || a.children.every(same));
  };
  return ids.length > 0 && ids.filter((id) => !same(id)).length >= 0.5 * ids.length;
}

/** Puts a version back as a change of its own, so that Undo brings the other one back. */
export function putBack(ctx: ToolContext, kept: Kept): ToolOutcome {
  ctx.store.apply('Keep the earlier version', (d) => {
    const outlines = { ...(d.outlines ?? {}), ...(kept.doc.outlines ?? {}) }, own = d as unknown as Record<string, unknown>;
    for (const k of Object.keys(own)) delete own[k];
    Object.assign(own, structuredClone(kept.doc));
    // outlines measured since stay, for the next build
    if (Object.keys(outlines).length) d.outlines = structuredClone(outlines);
  });
  ctx.store.select([]);
  const text = `Kept the ${kept.from === 'start' ? 'version from before this reply' : 'earlier version'}: it matches your picture better (${kept.then}% against ${kept.now}%). Undo brings the newer one back.`;
  return { content: text, isError: false, summary: text, whole: true };
}

/** A result with more in its data. */
function withData(o: ToolOutcome, more: Record<string, unknown>): ToolOutcome {
  const add = (t: string) => JSON.stringify({ ...JSON.parse(t), ...more });
  if (typeof o.content === 'string') return { ...o, content: add(o.content) };
  let done = false;
  return { ...o, content: (o.content ?? []).map((b) => { if (done || b.type !== 'text') return b; done = true; return { ...b, text: add(b.text) }; }) };
}
