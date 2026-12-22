/**
 * Keeps a reply built from a picture honest: notes the picture tools as they run
 * and whether the design changed after the last comparison, and says when the
 * assistant should be sent back to compare (or to fix what the comparison found)
 * before it finishes. Used by both assistant versions.
 */
import type { ToolOutcome } from './tools';

export interface LastCompare {
  pass: boolean;
  overlap: number;
  differences: string[];
  /** What it was asked, to run it again the same way. */
  input: Record<string, unknown>;
}

/** The data a picture tool returned, from its result content. */
export function outcomeData(outcome: ToolOutcome): Record<string, unknown> | null {
  const c = outcome.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b) => b.type === 'text') as { text?: string } | undefined)?.text : undefined;
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

export class PictureCheck {
  /** This reply works from a picture: one is attached, or a picture tool ran. */
  active = false;
  private docAtCompare: unknown = undefined;
  private docAtStart: unknown;
  rounds = 0;
  last: LastCompare | null = null;
  private told = { unchecked: false, failed: false };

  constructor(doc: unknown, hasPictures: boolean) {
    this.docAtStart = doc;
    this.active = hasPictures;
  }

  /** After each tool runs, with the design as it is now. */
  ran(name: string, input: unknown, outcome: ToolOutcome, doc: unknown) {
    if (name === 'trace_image') this.active = true;
    if (name !== 'compare_with_image' || outcome.isError) return;
    this.active = true;
    const d = outcomeData(outcome);
    if (!d) return;
    this.rounds++;
    this.docAtCompare = doc;
    this.last = {
      pass: d.pass === true,
      overlap: typeof d.overlap_percent === 'number' ? d.overlap_percent : 0,
      differences: Array.isArray(d.differences) ? d.differences.map(String) : [],
      input: input && typeof input === 'object' ? { ...(input as Record<string, unknown>) } : {},
    };
  }

  /** The design changed during this reply and has not been compared since. */
  unchecked(doc: unknown, designHasBodies: boolean): boolean {
    return this.active && designHasBodies && doc !== this.docAtStart && doc !== this.docAtCompare;
  }

  /** The last comparison failed, nothing changed after it, and there is room for another round. */
  failedEarly(doc: unknown): boolean {
    return this.active && !!this.last && !this.last.pass && doc === this.docAtCompare && this.rounds < 2;
  }

  /**
   * What to tell the assistant before it may finish, or null to let it. Each
   * reminder is sent once a reply at most, so it cannot loop.
   */
  reminder(doc: unknown, designHasBodies: boolean, sample: boolean): string | null {
    const tool = sample ? 'a compare_with_image step' : 'compare_with_image';
    if (!this.told.unchecked && this.unchecked(doc, designHasBodies)) {
      this.told.unchecked = true;
      return `[Kerf check] You built or changed the design from a picture but have not compared it since. Before you finish, run ${tool} (view auto, or the view that matches the picture) and fix the numbered differences until it passes, then reply.`;
    }
    if (!this.told.failed && this.failedEarly(doc)) {
      this.told.failed = true;
      return `[Kerf check] The last comparison did not pass (${this.last!.overlap}% overlap). Fix the numbered differences, largest first, and compare again; if one cannot be fixed (perspective in the photo, a hidden side), say so in your reply.`;
    }
    return null;
  }
}
