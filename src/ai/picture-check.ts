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
  /** look_at_picture inputs for where it differs most. */
  closer: Record<string, unknown>[];
  /** Details of the picture that the design has nothing for. */
  missing: string[];
  /** An earlier version that matched better, in words for the assistant. */
  before: string | null;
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

/** Commands that read a picture: a reply using one works from it. */
const READS_PICTURE = new Set(['trace_image', 'match_camera', 'outline_in_picture', 'measure_in_picture', 'refine_to_image', 'compare_with_image', 'carve_with_image', 'fit_to_image']);
/** How often a reply is sent back to look again, and how much better it must get each time to go on. */
const MOST_REMINDERS = 4;
const LEAST_GAIN = 0.4;

export class PictureCheck {
  /** This reply works from a picture: one is attached, or a picture tool ran. */
  active = false;
  private docAtCompare: unknown = undefined;
  private docAtStart: unknown;
  rounds = 0;
  last: LastCompare | null = null;
  private reminders = 0;
  private overlapThen = -1;
  /** The design as it was when last told to compare: told again only after it changes. */
  private toldAt: unknown = undefined;

  constructor(doc: unknown, hasPictures: boolean) {
    this.docAtStart = doc;
    this.active = hasPictures;
  }

  /** After each tool runs, with the design as it is now. */
  ran(name: string, input: unknown, outcome: ToolOutcome, doc: unknown) {
    if (READS_PICTURE.has(name)) this.active = true;
    if (name !== 'compare_with_image' || outcome.isError) return;
    const d = outcomeData(outcome);
    // against a side the assistant drew itself: useful, but not the check with the real picture
    if (!d || d.drawn) return;
    this.rounds++;
    this.docAtCompare = doc;
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    this.last = {
      pass: d.pass === true,
      overlap: typeof d.overlap_percent === 'number' ? d.overlap_percent : 0,
      differences: [...list(d.gaps_to_close), ...list(d.differences), ...list(d.inside)],
      missing: list(d.details_missing),
      closer: Array.isArray(d.look_closer) ? (d.look_closer as unknown[]).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [],
      before: typeof d.matched_better_before === 'string' ? d.matched_better_before : null,
      input: input && typeof input === 'object' ? { ...(input as Record<string, unknown>) } : {},
    };
  }

  /** The design changed during this reply and has not been compared since. */
  unchecked(doc: unknown, designHasBodies: boolean): boolean {
    return this.active && designHasBodies && doc !== this.docAtStart && doc !== this.docAtCompare;
  }

  /** The last comparison failed, nothing changed after it, and going on is worth it: the last round made it better. */
  failedEarly(doc: unknown): boolean {
    return this.active && !!this.last && !this.last.pass && doc === this.docAtCompare && this.reminders < MOST_REMINDERS && this.last.overlap >= this.overlapThen + LEAST_GAIN;
  }

  /** Notes that the assistant is being sent back once more. */
  sentBack() {
    this.reminders++;
    if (this.last) this.overlapThen = Math.max(this.overlapThen, this.last.overlap);
  }

  /** The last comparison found daylight between parts that belong together. */
  gaps(): boolean { return !!this.last?.differences.some((t) => /there is a gap of|separate pieces/.test(t)); }

  /** What to tell the assistant before it may finish, or null to let it. */
  reminder(doc: unknown, designHasBodies: boolean): string | null {
    if (this.reminders < MOST_REMINDERS && doc !== this.toldAt && this.unchecked(doc, designHasBodies)) {
      this.toldAt = doc;
      this.sentBack();
      return '[Kerf check] You built or changed the design from a picture but have not compared it since. Before you finish, run compare_with_image for each picture it is built from, look at the result, fix what differs, then reply.';
    }
    if (this.failedEarly(doc)) {
      this.sentBack();
      return `[Kerf check] The last comparison did not pass (${this.last!.overlap}% overlap). ${this.last!.before ? `${this.last!.before} ` : ''}${this.last!.closer.length ? 'Run look_at_picture with each entry of look_closer from its result to see the worst places large, beside the design. ' : ''}Look at the picture and the design side by side: ${this.gaps() ? 'close the gaps between parts first (gaps_to_close); then ' : ''}fix wrong shapes (rebuild a part another way if its outline differs, not only its size), add what the picture shows and the design lacks${this.last!.missing.length ? ` (details_missing: ${this.last!.missing.slice(0, 6).join('; ')})` : ''}, tune sizes with refine_to_image, and compare again. If what is left cannot be fixed (perspective, a hidden side), say so in your reply.`;
    }
    return null;
  }
}
