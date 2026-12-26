/**
 * The assistant for the build of Kerf that runs inside Claude. It asks Claude
 * through the viewer's own Claude account (the artifact `sample` capability), so
 * there is no API key. Claude gets a few tool rounds per message, so the design
 * tools are offered as one batch tool, run_steps.
 */
import { getSample, type SampleError, type SampleFn, type SampleTool, type Turn } from '../claude';
import { buildPrompt } from './prompt';
import { describeDesign, describeNode, executeTool, modelState, type ToolContext, type ToolOutcome } from './tools';
import { imageNote } from './images';
import { dataUrlBlob, pictureRef, type PictureRef } from './picture';
import { PictureCheck, outcomeData } from './picture-check';
import { firstLook } from './picture-tools';
import { saySides } from './sides';
import { drawnToFix, showAsItIs } from './sides-tool';
import { Versions, putBack, type Kept } from './keep-better';
import { AssistantError, type AgentEvents, type AssistantBackend, type ChatImage, type ModelTier } from './types';

/** Step ops that map straight onto a design tool. */
const DIRECT_OPS = new Set([
  'create_part', 'add_component', 'update_part', 'combine', 'create_pattern', 'duplicate_part', 'delete_parts', 'ungroup',
  'select_parts', 'get_properties', 'check_fit', 'run_mechanism', 'mount_component', 'change_component',
  'check_manufacturing', 'route_cable', 'estimate_cost', 'drill_hole', 'round_edges', 'connect_parts', 'attach_parts', 'align_bodies',
  'add_meshing_gear', 'prepare_print', 'add_belt', 'set_physics', 'slice_parts', 'revolve', 'loft', 'sweep', 'pipe',
  'trace_image', 'compare_with_image', 'carve_with_image', 'fit_to_image', 'inspect_part', 'draw_sides',
  'build_model', 'look_at_picture', 'match_camera', 'measure_in_picture', 'outline_in_picture', 'paint_from_image', 'refine_to_image', 'capture_view',
  'add_joints', 'test_motion',
  'circuit_parts', 'build_circuit', 'read_circuit', 'write_code', 'run_circuit', 'make_pcb', 'add_circuit_to_design',
]);
const ALL_OPS = [...DIRECT_OPS, 'stress_test'];
/** Ops whose result is a new part, so later steps can refer to it as "$N". */
const MAKES_PART = new Set(['create_part', 'add_component', 'combine', 'create_pattern', 'duplicate_part', 'mount_component', 'route_cable', 'drill_hole', 'add_meshing_gear', 'add_belt', 'revolve', 'loft', 'sweep', 'pipe', 'trace_image', 'build_model', 'add_circuit_to_design', 'build_circuit']);
/** Steps run only to see something: the reply goes on when they have been seen. */
const LOOKS = new Set(['draw_sides', 'look_at_picture', 'capture_view', 'match_camera', 'outline_in_picture', 'inspect_part']);
/** Steps whose numbers are given again with the next call, which does not see earlier results. */
const KEEPS = new Set(['draw_sides', 'match_camera', 'measure_in_picture', 'outline_in_picture', 'trace_image', 'compare_with_image', 'refine_to_image', 'inspect_part', 'build_model', 'look_at_picture', 'test_motion', 'run_circuit', 'make_pcb', 'add_circuit_to_design', 'circuit_parts']);

/** A tool result goes back to Claude as JSON of at most 32 KB. */
const RESULT_LIMIT = 30_000;
/** Kept well under the 256 KiB input limit, leaving room for the design summary. */
const HISTORY_LIMIT = 120_000;

export const TIER_LABEL: Record<ModelTier, string> = { default: 'Balanced', complex: 'Most capable', quick: 'Quick' };

/** Calls to Claude for one message, at most: it sees its pictures and comparisons between them. */
const MOST_CALLS = 10;

const RULES = buildPrompt('sample');

const FALLBACK_NOTE = `<format>
This view cannot run your tools while you write. Reply with only one JSON object and no other text:
{"reply": "what you say to the user", "steps": [ ...the run_steps steps to apply, in order... ]}
Kerf runs the steps after you reply and shows their results (measurements, stress test numbers) to the user next to your reply, so do not state numbers you have not seen. Use "steps": [] when nothing needs to change.
</format>`;

/** Every failure the sample capability reports, in words for the viewer. */
function errorFor(e: SampleError): AssistantError {
  switch (e.code) {
    case 'not_granted':
      return new AssistantError('Kerf is not allowed to use Claude in this view, so the assistant is off. Reload the page to be asked again. Everything else in Kerf still works.', 'unavailable');
    case 'sampling_disabled':
      return new AssistantError('Claude is not available to your account here, so the assistant is off. Everything else in Kerf still works.', 'unavailable');
    case 'not_declared':
    case 'capability_disabled':
    case 'capability_removed':
      return new AssistantError('The assistant is not available in this view. Everything else in Kerf still works.', 'unavailable');
    case 'rate_limited':
      return e.reason === 'usage_limit'
        ? new AssistantError('You have reached your Claude usage limit. The assistant works again when your limit resets.', 'usage')
        : new AssistantError('Too many requests to Claude right now. Wait a minute, then try again.', 'rate');
    case 'session_expired':
      return new AssistantError('Your Claude sign-in has expired. Sign in to Claude again, then send your message again.', 'auth');
    case 'refused':
      return new AssistantError('Claude declined this request. Try rephrasing it.', 'refusal');
    case 'empty_completion':
      return new AssistantError('Claude did not write a reply. Try asking in a different way.', 'other');
    case 'prompt_too_large':
      return new AssistantError('This conversation is now too long for Claude. Start a new conversation with the button at the top of this panel.', 'other');
    case 'images_unavailable':
      return new AssistantError('Pictures cannot be sent to Claude in this view. Describe the part in words instead, or remove the picture.', 'other');
    case 'image_rejected':
      return new AssistantError('Claude could not take that picture. Try a JPEG or PNG under 20 MB, or fewer pictures at once.', 'other');
    case 'invalid_json':
      return new AssistantError('Claude\'s reply could not be read. Send your message again.', 'other');
    case 'invalid_request':
    case 'transform_error':
    case 'queue_overflow':
    case 'tools_unavailable':
      return new AssistantError('Kerf sent Claude a request it could not use. Start a new conversation and try again.', 'other');
    default:
      return new AssistantError('Claude could not finish the reply. Send your message again.', 'network');
  }
}

const isSampleError = (e: unknown): e is SampleError =>
  !!e && typeof e === 'object' && typeof (e as SampleError).code === 'string' && !(e instanceof Error);

function contentText(o: ToolOutcome): string {
  return typeof o.content === 'string' ? o.content : JSON.stringify(o.content);
}

function parseData(o: ToolOutcome): unknown {
  const t = contentText(o);
  try { return JSON.parse(t); } catch { return t; }
}

/** Replaces "$N" strings with the id made by step N. */
function resolveRefs(value: unknown, made: (string | undefined)[], step: number): unknown {
  if (typeof value === 'string') {
    const m = value.match(/^\$(\d+)$/);
    if (!m) return value;
    const n = Number(m[1]);
    if (n < 1 || n >= step) throw new Error(`"${value}" must refer to an earlier step of this call (1 to ${step - 1}).`);
    const id = made[n - 1];
    if (!id) throw new Error(`"${value}" refers to step ${n}, which did not make a part.`);
    return id;
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, made, step));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveRefs(v, made, step)]));
  }
  return value;
}

interface StepResult { step: number; op: string; done: string; id?: string; result?: unknown }

/** JSON within the size limit: drops detail from the oldest steps first, keeping ids and summaries. */
function fitResults(results: StepResult[], extra: Record<string, unknown> = {}): string {
  let out = JSON.stringify({ steps: results, ...extra });
  for (let i = 0; out.length > RESULT_LIMIT && i < results.length; i++) {
    results[i] = { step: results[i].step, op: results[i].op, done: results[i].done, ...(results[i].id ? { id: results[i].id } : {}) };
    out = JSON.stringify({ steps: results, ...extra });
  }
  return out.length > RESULT_LIMIT ? out.slice(0, RESULT_LIMIT) : out;
}

export class SampleAssistant implements AssistantBackend {
  private turns: Turn[] = [];
  private calls = 0;
  /** Set once this view can never use Claude (declined or switched off), so later sends fail at once. */
  static blocked: AssistantError | null = null;

  constructor(private ctx: ToolContext, private tier: () => ModelTier) {}

  /** Pictures of this conversation, attached or made from one, by number, for the image steps. */
  private pictures: PictureRef[] = [];
  /** The pictures the user attached last, shown again with each call that goes on with them. */
  private latestImages: Blob[] = [];
  /** What steps drew and Claude has not seen yet: a step's result cannot carry a picture here. */
  private unseen: Array<{ op: string; about: string; url: string }> = [];
  /** Results worth giving again with the next call. */
  private facts: string[] = [];
  /** The picture check for the reply in progress. */
  private check: PictureCheck | null = null;
  /** The versions of the design during the reply in progress, to keep the one that matches its picture best. */
  private versions: Versions | null = null;

  /** The sides drawn of an object for the user to check. */
  private sides: NonNullable<ToolContext['sides']> = { now: null };

  reset() {
    this.turns = [];
    this.pictures = [];
    this.latestImages = [];
    this.sides.now = null;
  }

  /** Whether this view can show Claude pictures. */
  private canShow = false;

  /** The design tools, with this conversation's pictures. What they draw waits in `unseen`. */
  private toolCtx(): ToolContext {
    return {
      ...this.ctx, sides: this.sides, images: this.canShow, pictures: () => this.pictures,
      addPicture: (p, instead) => { if (!instead) return this.pictures.push(p); this.pictures[instead - 1] = p; return instead; },
    };
  }

  async maxImages(): Promise<number> {
    const sample = await getSample();
    const limits = sample ? await sample.limits().catch(() => null) : null;
    return limits?.images?.maxCount ?? 0;
  }

  async send(text: string, events: AgentEvents, signal: AbortSignal, images: ChatImage[] = []): Promise<void> {
    if (SampleAssistant.blocked) throw SampleAssistant.blocked;
    const sample = await getSample();
    if (!sample) throw new AssistantError('The assistant works when Kerf is open in Claude and you are signed in. Everything else in Kerf still works here.', 'unavailable');
    const limits = await sample.limits().catch(() => null);
    const { store, engine } = this.ctx;
    const call = ++this.calls;
    const tier = this.tier();
    const log: string[] = [];
    if (images.length && !limits?.images) {
      throw new AssistantError('Pictures cannot be sent to Claude in this view. Describe the part in words instead, or remove the picture.', 'other');
    }
    const note = imageNote(images, this.pictures.length + 1);
    this.pictures.push(...images.map(pictureRef));
    if (images.length) this.latestImages = images.map((i) => i.blob);
    this.canShow = (limits?.images?.maxCount ?? 0) > 0;
    this.unseen = [];
    this.facts = [];
    // each picture once more with rulers in its pixels, so its corners can be marked in the first round
    const ruled: Blob[] = [];
    const room = (limits?.images?.maxCount ?? 0) - images.length, firstNew = this.pictures.length - images.length + 1;
    for (let i = 0; i < Math.min(images.length, room); i++) {
      const url = await firstLook(this.toolCtx(), firstNew + i);
      if (url) ruled.push(dataUrlBlob(url));
    }
    const look = ruled.length ? `[Kerf: ${ruled.length === 1 ? `the last image attached is picture ${firstNew}` : `the last ${ruled.length} images attached are pictures ${firstNew} to ${firstNew + ruled.length - 1}`} again, larger, with rulers that count its own pixels. Read corners off them for match_camera.]` : '';
    // the user answers the sheet of drawn sides: Claude remembers nothing, so the pictures, the sheet and the drawing go with it
    const drawn = this.sides.now, answered = !!drawn?.waiting && drawn.ready, unfinished = !!drawn?.waiting && !drawn.ready;
    if (answered) drawn!.waiting = false;
    const again = (answered || unfinished) && !images.length && this.canShow ? [...this.latestImages.slice(0, Math.max(1, (limits?.images?.maxCount ?? 0) - 1)), ...(drawn!.sheet ? [dataUrlBlob(drawn!.sheet)] : [])] : [];
    const recall = drawn ? `[Kerf: ${answered ? `the user answers the sheet of sides you drew for picture ${drawn.image}.` : `the sides you drew earlier for picture ${drawn.image}.`}${again.length ? ` Attached again: ${this.latestImages.length > 1 ? 'the user\'s pictures' : 'the user\'s picture'}${drawn.sheet ? ', then that sheet' : ''}.` : ''} ${this.pictures[drawn.image - 1]?.camera ? `Picture ${drawn.image} has its camera already. ` : ''}The drawing as it stands:\n${saySides(drawn, answered ? 9000 : 3000)}]` : '';
    const latest = `${note ? `${note}\n\n` : ''}${recall ? `${recall}\n\n` : ''}${look ? `${look}\n\n` : ''}${text}\n\n${modelState(store.doc, engine, store.selection)}`;
    const pictures = images.length ? { images: [...images.map((i) => i.blob), ...ruled] } : again.length ? { images: again } : {};
    events.onStep();

    store.beginBatch('Assistant changes');
    // a reply built from a picture is compared with it before it ends
    const check = new PictureCheck(store.doc, images.length > 0 || answered);
    this.check = check;
    const versions = new Versions(store.doc, () => this.toolCtx(), executeTool);
    this.versions = versions;
    let kept: Kept | null = null;
    try {
      let reply: string;
      let applied: ModelTier | undefined;
      if (limits?.tools) {
        const result = await sample(this.input(latest), {
          tools: this.tools(call, events, log, limits.tools.maxCount),
          modelTier: tier,
          cache: false,
          signal,
          ...pictures,
          onText: ({ delta }) => events.onText(delta),
        });
        reply = result.text;
        applied = result.modelTierApplied;
        if (result.truncated) events.onProgress('The reply was cut short. Ask the assistant to continue.');
        else if (!signal.aborted) reply += await this.goOn(sample, latest, reply, log, call, events, signal, tier, limits.tools.maxCount, limits.images?.maxCount ?? 0);
      } else {
        reply = await this.withoutTools(sample, latest, call, events, log, tier, signal, pictures.images);
      }
      if (!signal.aborted) {
        // a drawing that never lined up is shown as it is, with a warning, so there is something to answer
        const shown = await showAsItIs(this.toolCtx());
        if (shown) { events.onToolStart(`${call}.sides`, 'draw_sides'); events.onToolDone(`${call}.sides`, 'draw_sides', shown); log.push('showed the user the drawn sides as they are, with a warning'); }
        kept = check.active ? await versions.best().catch(() => null) : null;
        if (kept) log.push(`Kerf kept the ${kept.from === 'start' ? 'design from before this reply' : 'earlier version of the design'}, which matches the picture better (${kept.then}% against ${kept.now}%), not the one you ended with`);
      }
      if (applied && applied !== tier) {
        events.onProgress(`Answered by the ${TIER_LABEL[applied]} model, because your Claude plan does not include ${TIER_LABEL[tier]} here.`);
      }
      // Claude remembers nothing between calls, so the page keeps the conversation,
      // with a note of the steps that ran.
      const ran = log.length ? `\n\n[Kerf: steps run during this reply: ${log.join('; ')}]` : '';
      // pictures are not sent again later, so the turn keeps a note that there was one
      this.turns.push({ role: 'user', content: note ? `${note}\n\n${text}` : text }, { role: 'assistant', content: reply + ran });
    } catch (e) {
      if (!isSampleError(e)) throw e;
      if (e.code === 'cancelled') return;
      if (e.code === 'refused') events.onRetract?.();
      const err = errorFor(e);
      if (err.kind === 'unavailable') SampleAssistant.blocked = err;
      throw err;
    } finally {
      this.check = null;
      this.versions = null;
      store.endBatch();
      if (kept && !signal.aborted) {
        events.onToolStart(`${call}.keep`, 'keep_better');
        events.onToolDone(`${call}.keep`, 'keep_better', putBack(this.ctx, kept));
      }
    }
  }

  /**
   * Goes on with the reply while there is something to see or fix. A step's
   * result cannot carry a picture in this view, so what the steps drew (a picture
   * looked at closer, the design's render, the comparison) is shown to Claude with
   * another call. A design built from a picture is compared here first when the
   * reply did not, and Claude is sent back while the match keeps getting better.
   * Returns what this adds to the reply.
   */
  private async goOn(
    sample: SampleFn, latest: string, first: string, log: string[], call: number, events: AgentEvents,
    signal: AbortSignal, tier: ModelTier, maxTools: number, maxImages: number,
  ): Promise<string> {
    const check = this.check!;
    const { store, engine } = this.ctx;
    const turns = this.input(latest);
    let reply = first, added = '', logged = 0, sheets = 0, nudges = 0;
    for (let round = 1; round < MOST_CALLS && !signal.aborted; round++) {
      const hasBodies = store.doc.order.some((id) => store.doc.nodes[id]?.visible);
      if (check.unchecked(store.doc, hasBodies)) await this.compareHere(`${call}.check${round}`, events, log, signal);
      const looked = maxImages > 0 && this.unseen.some((p) => LOOKS.has(p.op));
      const differs = check.failedEarly(store.doc);
      const waiting = !!this.sides.now?.waiting;
      // a drawing that does not line up yet goes back to be corrected, even when the reply ended without seeing it
      const fix = drawnToFix(this.toolCtx());
      // then what the picture shows inside the outline: every detail is added, or left out for a reason
      const owes = !differs && !waiting && !fix && check.owesDetails(store.doc);
      if (signal.aborted || (!looked && !differs && !owes && !(fix && nudges < 2))) break;
      if (fix && !looked) nudges++;
      if (waiting && !fix) sheets++;
      if (fix && maxImages > 0 && this.sides.now?.sheet && !this.unseen.some((p) => p.op === 'draw_sides')) this.unseen.push({ op: 'draw_sides', about: 'draw_sides: the sheet of sides as you drew it last, not shown to the user yet', url: this.sides.now.sheet });
      if (differs) { check.sentBack(); await this.closeUps(check.last!.closer, maxImages, signal); }
      let large = false;
      if (owes) { check.askedDetails(); large = await this.showDetails(check.last!.input, maxImages, signal); }

      // the user's own pictures first, then the newest of what was drawn
      const own = this.latestImages.slice(0, Math.max(1, maxImages - 1));
      const drawn = maxImages > own.length ? this.unseen.slice(-(maxImages - own.length)) : [];
      this.unseen = [];
      const last = check.last;
      const ask = [
        '[Kerf] You go on with the same message here: this is the next step of your work, not a new request.',
        own.length || drawn.length ? `Attached: ${[...own.map((_, i) => `${own.length === 1 ? 'the user\'s picture' : `the user's picture ${i + 1}`}`), ...drawn.map((d) => d.about)].map((t, i) => `(${i + 1}) ${t}`).join('; ')}.` : '',
        this.facts.length ? `Results of your steps:\n${this.facts.join('\n')}` : '',
        differs && last ? `The design does not match the picture yet: ${last.overlap}% overlap. Differences:\n${last.differences.join('\n')}${last.missing.length ? `\nDetails the picture shows and the design has nothing for:\n${last.missing.join('\n')}` : ''}${last.before ? `\n${last.before}` : ''}` : '',
        differs
          ? 'Look at the picture and the design side by side. Close gaps between parts first, then fix wrong shapes (rebuild a part another way if its outline differs, not only its size), then add what the picture shows and the design lacks (details, openings, edges, colours), tune sizes with refine_to_image, and end with a compare_with_image step. If what is left cannot be fixed (perspective, a hidden side), say so.'
          : fix
            ? `${fix} Give one draw_sides step (after match_camera, if the camera was wrong), and end the reply; you then see the sheet again. Do not build, and do not ask the user anything yet.`
          : waiting
            ? `You see the sheet of sides you drew. Hold every side up against the user's picture: parts missing, shapes too plain, a depth such an object would not have, and whatever the result says does not add up or differs. ${sheets < 3 ? 'If something is wrong, correct it with one draw_sides step that gives only the parts that change, and end the reply; you then see the sheet again. If it is right, do' : 'You have corrected it enough: draw no more, and do'} not build: write two or three short sentences saying which guesses matter most, and ask the user to check the sheet and tell you what to change.`
            : owes
              ? check.detailWords(large)
              : 'Use what you see, and carry on with run_steps until the request is done.',
        `The user has read what you wrote so far. While you still work, write one short sentence about what you are doing${waiting ? '' : '; when nothing is left to do, write the closing summary'}.`,
        modelState(store.doc, engine, store.selection),
      ].filter(Boolean).join('\n\n');
      this.facts = [];
      const steps = log.slice(logged);
      logged = log.length;
      turns.push({ role: 'assistant', content: (reply.trim() || 'Working on it.') + (steps.length ? `\n\n[Kerf: steps run during this reply: ${steps.join('; ')}]` : '') }, { role: 'user', content: ask });
      events.onText('\n\n');
      events.onStep();
      try {
        const blobs = [...own, ...drawn.map((d) => dataUrlBlob(d.url))];
        const more = await sample(turns, {
          tools: this.tools(call + round / 10, events, log, maxTools),
          modelTier: tier,
          cache: false,
          signal,
          ...(blobs.length ? { images: blobs } : {}),
          onText: ({ delta }) => events.onText(delta),
        });
        reply = more.text;
        added += `\n\n${more.text}`;
        if (more.truncated) { events.onProgress('The reply was cut short. Ask the assistant to continue.'); break; }
      } catch (e) {
        // what was done so far stands; only a Stop ends the turn here
        if (isSampleError(e) && e.code === 'cancelled') throw e;
        if (isSampleError(e) && e.code === 'rate_limited') events.onProgress(`${errorFor(e).message} The design is as far as it got: ask the assistant to continue later.`);
        break;
      }
    }
    return added;
  }

  /** Compares the design with its picture here (free: it runs in the page), when the reply left that out. */
  private async compareHere(rowId: string, events: AgentEvents, log: string[], signal: AbortSignal): Promise<void> {
    const check = this.check!;
    events.onToolStart(rowId, 'compare_with_image');
    const asked = check.last?.input ?? {};
    const keep = Object.fromEntries(['image', 'focus_ids', 'region', 'background', 'view'].filter((k) => k in asked).map((k) => [k, asked[k]]));
    const input = { view: 'auto', ...keep, show: true };
    const outcome = await this.weighed('compare_with_image', input, await executeTool(this.toolCtx(), 'compare_with_image', input, signal));
    events.onToolDone(rowId, 'compare_with_image', outcome);
    if (outcome.isError) return;
    log.push(outcome.summary);
    this.note('compare_with_image', input, outcome);
  }

  /** A comparison, with a word on an earlier version of the design that matched better. */
  private async weighed(op: string, input: unknown, outcome: ToolOutcome): Promise<ToolOutcome> {
    return this.versions ? this.versions.compared(op, input, outcome) : outcome;
  }

  /** Where the design differs most, large and beside the design, as far as there is room for more images. */
  private async closeUps(places: Record<string, unknown>[], maxImages: number, signal: AbortSignal): Promise<void> {
    if (!this.canShow || this.unseen.some((p) => p.op === 'look_at_picture')) return;
    const own = Math.min(this.latestImages.length, Math.max(1, maxImages - 1));
    for (const input of places.slice(0, Math.max(0, maxImages - own - this.unseen.length))) {
      if (signal.aborted) return;
      const o = await executeTool(this.toolCtx(), 'look_at_picture', input, signal);
      if (!o.isError && o.image) this.unseen.push({ op: 'look_at_picture', about: 'a close-up where the design differs most: the picture, the picture with the design\'s lines, and the design from there', url: o.image });
    }
  }

  /** All details the design still lacks, large, in place of the other pictures; whether there was one to show. */
  private async showDetails(asked: Record<string, unknown>, maxImages: number, signal: AbortSignal): Promise<boolean> {
    if (!this.canShow || maxImages < 2) return false;
    const o = await executeTool(this.toolCtx(), 'look_at_picture', { ...(asked.image ? { image: asked.image } : {}), details: true }, signal);
    if (o.isError || !o.image) return false;
    this.unseen = [...this.unseen.filter((p) => p.op === 'compare_with_image'), { op: 'look_at_picture', about: 'every place where the picture has detail and the design has none, lettered: left the picture, right the design', url: o.image }];
    return true;
  }

  /** Keeps what a step found and drew for the next call. */
  private note(op: string, input: Record<string, unknown>, outcome: ToolOutcome): void {
    this.check?.ran(op, input, outcome, this.ctx.store.doc);
    if (outcome.isError) return;
    if (outcome.image && this.canShow) {
      const caption = Array.isArray(outcome.content) ? outcome.content.flatMap((b) => (b.type === 'text' && !b.text.startsWith('{') ? [b.text] : [])).join(' ') : '';
      // a comparison shows what the steps before it drew, and more; one that passes leaves nothing to look at
      if (op === 'draw_sides') this.unseen = this.unseen.filter((p) => p.op !== op);
      if (!LOOKS.has(op)) this.unseen = this.unseen.filter((p) => p.op === 'look_at_picture' || p.op === 'capture_view');
      if (op === 'compare_with_image' && this.check?.last?.pass) this.unseen = [];
      else this.unseen.push({ op, about: `${op}: ${caption || outcome.summary}`, url: outcome.image });
    }
    if (KEEPS.has(op) && op !== 'compare_with_image') {
      const text = JSON.stringify(outcomeData(outcome) ?? {});
      this.facts = [...this.facts, `- ${op}: ${text.length > (op === 'draw_sides' ? 4200 : 1600) ? `${text.slice(0, op === 'draw_sides' ? 4200 : 1600)}…` : text}`].slice(-14);
    }
  }

  /** The instructions, the recent conversation, and the new message with the design summary. */
  private input(latest: string): Turn[] {
    const history = [...this.turns];
    let size = history.reduce((n, t) => n + t.content.length, 0);
    while (history.length && size > HISTORY_LIMIT) {
      size -= history.shift()!.content.length + (history[0]?.role === 'assistant' ? history.shift()!.content.length : 0);
    }
    while (history[0]?.role === 'assistant') history.shift();
    return [{ role: 'user', content: RULES }, ...history, { role: 'user', content: latest }];
  }

  private tools(call: number, events: AgentEvents, log: string[], maxCount: number): SampleTool[] {
    let batch = 0;
    const tools: SampleTool[] = [
      {
        name: 'run_steps',
        description: 'Runs design steps in order: create, edit, combine, pattern, copy, delete and select parts, measure, check fit, and run a stress test. Returns what each step did, with part ids and world bounding boxes. The step formats are in the instructions. "$N" in an id field means the id made by step N of this call.',
        inputSchema: {
          type: 'object',
          properties: {
            steps: {
              type: 'array',
              description: 'Steps to run in order. Put a whole build in one call.',
              items: {
                type: 'object',
                properties: { op: { type: 'string', enum: ALL_OPS } },
                required: ['op'],
              },
            },
          },
          required: ['steps'],
        },
        execute: async (input, { signal }) => {
          const r = await this.runSteps(input.steps, `${call}.${++batch}`, events, log, signal);
          if (r.error) throw new Error(r.error);
          return r.json;
        },
      },
      {
        name: 'get_design',
        description: 'Returns the full feature tree: every part\'s id, parameters, world position, rotation, material and world bounding box. The summary in the latest message is usually enough.',
        execute: () => {
          const id = `${call}.d${++batch}`;
          events.onToolStart(id, 'get_design');
          const { store, engine } = this.ctx;
          let json = JSON.stringify(describeDesign(store.doc, engine));
          if (json.length > RESULT_LIMIT) {
            json = JSON.stringify({ note: 'Large design: top-level bodies only.', parts: store.doc.order.map((pid) => describeNode(store.doc, engine, pid, true)) }).slice(0, RESULT_LIMIT);
          }
          events.onToolDone(id, 'get_design', { content: '', isError: false, summary: 'Read the design' });
          return json;
        },
      },
    ];
    return tools.slice(0, Math.max(1, maxCount));
  }

  /**
   * Runs a list of steps. Stops at the first failure: the steps before it stay
   * applied, and the error says which ids they made.
   */
  private async runSteps(raw: unknown, prefix: string, events: AgentEvents, log: string[], signal: AbortSignal): Promise<{ json: string; error?: string }> {
    if (!Array.isArray(raw) || raw.length === 0) {
      return { json: '', error: 'steps must be a non-empty array of step objects, each with an "op" field.' };
    }
    const made: (string | undefined)[] = [];
    const results: StepResult[] = [];
    for (let i = 0; i < raw.length; i++) {
      const stepNo = i + 1;
      const failAt = (message: string) => {
        const applied = results.length
          ? ` Steps 1 to ${i} were applied and stay in the design: ${fitResults(results.map((r) => ({ step: r.step, op: r.op, done: r.done, ...(r.id ? { id: r.id } : {}) })))}. Fix step ${stepNo} and send only the steps from ${stepNo} on, using these ids instead of "$N" for the applied steps.`
          : ' Nothing was changed.';
        return { json: '', error: `Step ${stepNo} failed: ${message.replace(/\.+$/, '')}.${applied}` };
      };
      if (signal.aborted) return failAt('the user pressed Stop');
      const step = raw[i] as Record<string, unknown> | null;
      if (!step || typeof step !== 'object' || typeof step.op !== 'string') return failAt('each step must be an object with an "op" field');
      const { op, ...args } = step as { op: string } & Record<string, unknown>;
      if (op !== 'stress_test' && !DIRECT_OPS.has(op)) return failAt(`unknown op "${op}". Use one of: ${ALL_OPS.join(', ')}`);
      let input: Record<string, unknown>;
      try {
        input = resolveRefs(args, made, stepNo) as Record<string, unknown>;
      } catch (e) {
        return failAt((e as Error).message);
      }
      const rowId = `${prefix}.${i}`;
      events.onToolStart(rowId, op);
      const outcome = op === 'stress_test'
        ? await this.stressTest(input, signal)
        : await this.weighed(op, input, await executeTool(this.toolCtx(), op, input, signal));
      events.onToolDone(rowId, op, outcome);
      this.note(op, input, outcome);
      log.push(outcome.summary);
      if (outcome.isError) return failAt(`${op}: ${contentText(outcome)}`);
      const data = outcome.image && this.canShow && Array.isArray(outcome.content)
        ? { ...(outcomeData(outcome) ?? {}), picture: 'Drawn. You see it when this reply ends: finish with one short sentence, and Kerf shows it to you so you can go on.' }
        : parseData(outcome);
      const id = MAKES_PART.has(op) && data && typeof data === 'object' ? String((data as { id?: unknown }).id ?? '') || undefined : undefined;
      made[i] = id;
      results.push({ step: stepNo, op, done: outcome.summary, ...(id ? { id } : {}), result: data });
    }
    return { json: fitResults(results) };
  }

  /** Sets up and runs a stress test in one step; with no setup given, re-runs the current one. */
  private async stressTest(input: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
    const hasSetup = input.body_id !== undefined || input.fixed_faces !== undefined || input.loads !== undefined;
    let setup: unknown;
    if (hasSetup) {
      const s = await executeTool(this.toolCtx(), 'setup_simulation', input, signal);
      if (s.isError) return s;
      setup = parseData(s);
    }
    const run = await executeTool(this.toolCtx(), 'run_simulation', {}, signal);
    if (run.isError) return run;
    return { ...run, content: JSON.stringify({ ...(setup ? { setup } : {}), result: parseData(run) }) };
  }

  /**
   * For a view that cannot run page tools: Claude replies with JSON holding its
   * message and the steps, and the steps run afterwards.
   */
  private async withoutTools(
    sample: SampleFn, latest: string, call: number, events: AgentEvents, log: string[], tier: ModelTier, signal: AbortSignal, images?: Blob[],
  ): Promise<string> {
    const answer = await sample.json<{ reply?: unknown; steps?: unknown }>(this.input(`${latest}\n\n${FALLBACK_NOTE}`), {
      modelTier: tier, cache: false, signal, ...(images ? { images } : {}),
    });
    const reply = typeof answer?.reply === 'string' && answer.reply.trim() ? answer.reply : 'Done.';
    events.onText(reply);
    const steps = Array.isArray(answer?.steps) ? answer.steps : [];
    if (steps.length) {
      events.onStep();
      const r = await this.runSteps(steps, `${call}.j`, events, log, signal);
      if (r.error) events.onProgress(r.error.replace(/ Steps 1 to .*$/, ' The steps before it were applied.'));
    }
    return reply;
  }
}
