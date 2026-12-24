import Anthropic from '@anthropic-ai/sdk';
import { ACCOUNTS, SERVER, forgetSession, hasPro, refresh as refreshAccount, sessionToken, sharedModel } from '../account';
import { SYSTEM_PROMPT } from './prompt';
import { executeTool, modelState, toolDefinitions, type ToolContext } from './tools';
import { AssistantError, type AgentEvents, type AssistantBackend, type ChatImage, type Effort } from './types';
import { imageNote } from './images';
import { pictureRef, type PictureRef } from './picture';
import { PictureCheck } from './picture-check';
import { firstLook } from './picture-tools';
import { drawnToFix, showAsItIs } from './sides-tool';
import { Versions, putBack, type Kept } from './keep-better';

export { AssistantError, type AgentEvents, type Effort };

export interface AISettings {
  apiKey: string;
  model: string;
  /** The model for a Kerf Pro account, through Kerf's server. */
  proModel?: string;
  effort: Effort;
}

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Best results (default)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Faster, lower cost' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Fastest, lowest cost' },
];

type Msg = Anthropic.Beta.BetaMessageParam;

const MAX_STEPS = 60;

/**
 * Runs the conversation with Claude. The tools act directly on the design in the
 * browser, so the loop runs here rather than on a server.
 */
export class DesignAssistant implements AssistantBackend {
  messages: Msg[] = [];
  private tools = toolDefinitions();
  private client: Anthropic | null = null;
  private clientKey = '';
  usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  constructor(private ctx: ToolContext, private settings: () => AISettings, private clientFactory?: (key: string) => Anthropic) {}

  /** Pictures of this conversation, attached or made from one, by number, for the image tools. */
  private pictures: PictureRef[] = [];
  /** The sides drawn of an object for the user to check. */
  private sides: NonNullable<ToolContext['sides']> = { now: null };
  /** Told with the next message: that an earlier version of the design was put back after the last reply. */
  private kept: string | null = null;
  private replies = 0;

  reset() {
    this.messages = [];
    this.kept = null;
    this.pictures = [];
    this.sides.now = null;
  }

  /** The design tools, with this conversation's pictures and drawn sides. */
  private toolCtx(): ToolContext {
    return {
      ...this.ctx, sides: this.sides, pictures: () => this.pictures,
      addPicture: (p, instead) => { if (!instead) return this.pictures.push(p); this.pictures[instead - 1] = p; return instead; },
    };
  }

  /** The API takes many pictures a message; a few keeps each request quick. */
  async maxImages(): Promise<number> {
    return 6;
  }

  /**
   * True when replies run through Kerf's server on the account's allowance (Kerf Pro, or a
   * free one), as they always do with Kerf accounts on; otherwise on the person's own key.
   */
  private shared(): boolean {
    return ACCOUNTS;
  }

  private getClient(): Anthropic {
    const { apiKey } = this.settings();
    const shared = this.shared();
    if (shared && !sessionToken()) throw new AssistantError('Sign in to your Kerf account to use the assistant.', 'auth', 'kerf_signin');
    if (!apiKey && !shared) throw new AssistantError('Add your Anthropic API key in Settings to use the assistant.', 'auth');
    const id = shared ? `shared:${sessionToken()}` : apiKey;
    if (!this.client || this.clientKey !== id) {
      this.client = this.clientFactory
        ? this.clientFactory(shared ? sessionToken() : apiKey)
        : shared
          // the server checks the Kerf sign-in and adds its own key
          ? new Anthropic({ apiKey: null, authToken: sessionToken(), baseURL: SERVER, dangerouslyAllowBrowser: true, maxRetries: 1 })
          : new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
      this.clientKey = id;
    }
    return this.client;
  }

  private params(): Anthropic.Beta.MessageCreateParamsStreaming | any {
    const shared = this.shared();
    const pro = shared && hasPro();
    // Kerf Pro picks its model and effort; the free plan runs on the server's model
    const model = shared ? (pro ? this.settings().proModel || 'claude-sonnet-5-5' : sharedModel()) : this.settings().model;
    const effort = shared && !pro ? 'medium' : this.settings().effort;
    const isHaiku = model.startsWith('claude-haiku');
    const p: Record<string, unknown> = {
      model,
      max_tokens: shared ? 32000 : 64000,
      system: [{ type: 'text', text: SYSTEM_PROMPT }],
      tools: this.tools,
      messages: this.messages,
      // Progress notes between tool calls come back as thinking text; reasoning stays hidden.
      thinking: { type: 'adaptive', display: isHaiku ? 'summarized' : 'updates' },
      output_config: { effort },
      cache_control: { type: 'ephemeral' },
    };
    if (!isHaiku) {
      // Kerf's server passes these on for Kerf Pro
      p.betas = ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'];
      // If a safety classifier declines, the API retries on a recommended fallback model.
      p.fallbacks = 'default';
    }
    return p;
  }

  async send(text: string, events: AgentEvents, signal: AbortSignal, images: ChatImage[] = []): Promise<void> {
    const client = this.getClient();
    const shared = this.shared();
    const { store, engine } = this.ctx;
    // whatever the user writes answers the sheet of drawn sides
    const answered = !!this.sides.now?.waiting && this.sides.now.ready;
    if (answered) this.sides.now!.waiting = false;
    const note = imageNote(images, this.pictures.length + 1);
    this.pictures.push(...images.map(pictureRef));
    // each picture once more with rulers in its pixels, so its corners can be marked in the first round
    const ruled: { n: number; data: string }[] = [];
    for (let i = 0; i < Math.min(4, images.length); i++) {
      const n = this.pictures.length - images.length + 1 + i;
      const url = await firstLook(this.toolCtx(), n);
      if (url) ruled.push({ n, data: url.slice(url.indexOf(',') + 1) });
    }
    this.messages.push({
      role: 'user',
      content: [
        // pictures go before the words that refer to them
        ...images.map((img) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: img.mediaType, data: img.base64 } })),
        ...(note ? [{ type: 'text' as const, text: note }] : []),
        ...ruled.flatMap((p) => [
          { type: 'text' as const, text: `[Kerf: picture ${p.n} again, larger, with rulers that count its own pixels. Read corners off them for match_camera.]` },
          { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: p.data } },
        ]),
        ...(this.kept ? [{ type: 'text' as const, text: this.kept }] : []),
        { type: 'text', text },
        { type: 'text', text: modelState(store.doc, engine, store.selection) },
      ],
    });

    this.kept = null;

    store.beginBatch('Assistant changes');
    // a reply built from a picture is compared with it before it ends
    const check = new PictureCheck(store.doc, images.length > 0 || answered);
    const versions = new Versions(store.doc, () => this.toolCtx(), executeTool), row = `kerf-${++this.replies}`;
    let kept: Kept | null = null, nudges = 0;
    const hasBodies = () => store.doc.order.some((id) => store.doc.nodes[id]?.visible);
    try {
      let retries = 0;
      for (let step = 0; step < MAX_STEPS; step++) {
        if (signal.aborted) return;
        events.onStep();
        const stream = client.beta.messages.stream(this.params(), { signal });
        let progressBlock = -1;
        stream.on('streamEvent', (ev) => {
          if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use') {
            events.onToolStart(ev.content_block.id, ev.content_block.name);
          }
          if (ev.type === 'content_block_delta') {
            if (ev.delta.type === 'text_delta') events.onText(ev.delta.text);
            else if (ev.delta.type === 'thinking_delta' && ev.delta.thinking) {
              if (progressBlock !== ev.index) {
                progressBlock = ev.index;
                events.onProgress('');
              }
              events.onProgress(ev.delta.thinking);
            }
          }
        });

        let message: Anthropic.Beta.BetaMessage;
        try {
          message = await stream.finalMessage();
          retries = 0;
        } catch (err) {
          if (signal.aborted) return;
          if (err instanceof Anthropic.APIError) throw shared ? sharedError(err) : toAssistantError(err);
          // Unparseable streamed tool input or a dropped connection: re-issue this step.
          if (retries++ >= 2) throw new AssistantError('The connection to Claude dropped. Try again.', 'network');
          continue;
        }

        const u = message.usage;
        this.usage.input += u.input_tokens ?? 0;
        this.usage.output += u.output_tokens ?? 0;
        this.usage.cacheRead += u.cache_read_input_tokens ?? 0;
        this.usage.cacheWrite += u.cache_creation_input_tokens ?? 0;

        if (message.stop_reason === 'refusal') {
          // Keep the declined turn out of the history so the conversation can continue.
          throw new AssistantError('Claude declined this request. Try rephrasing it.', 'refusal');
        }

        // Append the full content unchanged: thinking and fallback blocks must be echoed back.
        this.messages.push({ role: 'assistant', content: message.content as any });

        if (message.stop_reason === 'pause_turn') continue;

        const toolUses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
        if (toolUses.length === 0) {
          const over = message.stop_reason === 'end_turn' && !signal.aborted, fix = over && nudges < 3 ? drawnToFix(this.toolCtx()) : null;
          if (fix) nudges++;
          const remind = fix ? `[Kerf check] ${fix} Correct it with draw_sides now, then ask the user to check the sheet.` : over ? check.reminder(store.doc, hasBodies()) : null;
          if (!remind) {
            if (signal.aborted) return;
            // a drawing that never lined up is shown as it is, with a warning, so there is something to answer
            const shown = await showAsItIs(this.toolCtx());
            if (shown) { events.onToolStart(`${row}-sides`, 'draw_sides'); events.onToolDone(`${row}-sides`, 'draw_sides', shown); }
            kept = check.active ? await versions.best().catch(() => null) : null;
            return;
          }
          events.onText('\n\n');
          this.messages.push({ role: 'user', content: [{ type: 'text', text: remind }] });
          continue;
        }

        if (message.stop_reason === 'max_tokens') {
          // A tool input cut off by the output limit may parse as a valid but truncated object.
          this.messages.push({
            role: 'user',
            content: toolUses.map((t) => ({
              type: 'tool_result' as const, tool_use_id: t.id, is_error: true,
              content: 'Your output was cut off by the token limit before this call finished, so it was not run. Make smaller calls.',
            })),
          });
          continue;
        }

        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const t of toolUses) {
          if (signal.aborted) {
            // Every tool call needs a result, or the next request is rejected.
            results.push({ type: 'tool_result', tool_use_id: t.id, content: 'Not run: the user pressed Stop.', is_error: true });
            continue;
          }
          const outcome = await versions.compared(t.name, t.input, await executeTool(this.toolCtx(), t.name, t.input, signal));
          events.onToolDone(t.id, t.name, outcome);
          check.ran(t.name, t.input, outcome, store.doc);
          results.push({ type: 'tool_result', tool_use_id: t.id, content: outcome.content, ...(outcome.isError ? { is_error: true } : {}) });
        }
        this.messages.push({ role: 'user', content: results });
        if (signal.aborted) return;
      }
      throw new AssistantError(`Stopped after ${MAX_STEPS} steps. Ask the assistant to continue if it was not finished.`, 'other');
    } finally {
      store.endBatch();
      if (kept && !signal.aborted) {
        const outcome = putBack(this.ctx, kept);
        events.onToolStart(`${row}-keep`, 'keep_better');
        events.onToolDone(`${row}-keep`, 'keep_better', outcome);
        this.kept = `[Kerf: after your last reply, ${outcome.summary.charAt(0).toLowerCase()}${outcome.summary.slice(1)} The design below is what is there now.]`;
      }
      // the allowance left, for the panel
      if (shared) void refreshAccount();
    }
  }
}

/** Errors from Kerf's server, which speaks the API's error format with its own types. */
function sharedError(err: InstanceType<typeof Anthropic.APIError>): AssistantError {
  const body = err.error as { error?: { type?: string; message?: string } } | undefined;
  const type = body?.error?.type ?? '';
  const message = body?.error?.message ?? '';
  if (type === 'kerf_signin') {
    forgetSession();
    return new AssistantError('Your Kerf sign-in has ended. Sign in again, then send your message again.', 'auth', type);
  }
  if (type === 'kerf_user_limit' || type === 'kerf_month_limit' || type === 'kerf_daily_limit' || type === 'kerf_pro_required') return new AssistantError(message, 'usage', type);
  if (type === 'kerf_slow_down') return new AssistantError(message, 'rate', type);
  if (type === 'kerf_blocked' || type === 'kerf_unavailable') return new AssistantError(message, 'unavailable', type);
  if (type === 'request_too_large') return new AssistantError(message, 'other', type);
  if (err instanceof Anthropic.APIConnectionError) return new AssistantError('Could not reach Kerf\'s assistant server. Check your connection.', 'network');
  if (err instanceof Anthropic.InternalServerError || err.status === 529) {
    return new AssistantError('Claude is overloaded right now. Try again in a moment.', 'overloaded');
  }
  if (err instanceof Anthropic.RateLimitError) return new AssistantError('The assistant is busy. Wait a minute and try again.', 'rate');
  return new AssistantError(message || err.message || 'Something went wrong talking to Claude.', 'other', type);
}

function toAssistantError(err: InstanceType<typeof Anthropic.APIError>): AssistantError {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AssistantError('Anthropic did not accept your API key. Check it in Settings, or create a new one in the Claude Console.', 'auth');
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new AssistantError('Rate limit reached for your API key. Wait a minute and try again.', 'rate');
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new AssistantError('That model is not available to your API key. Pick another model in Settings.', 'other');
  }
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message)) {
    return new AssistantError('Your Anthropic account is out of credit. Add credit under Billing in the Claude Console, then try again.', 'billing');
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new AssistantError(`The request was rejected: ${err.message}`, 'other');
  }
  if (err instanceof Anthropic.InternalServerError || err.status === 529) {
    return new AssistantError('Claude is overloaded right now. Try again in a moment.', 'overloaded');
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new AssistantError('Could not reach the Anthropic API. Check your connection.', 'network');
  }
  return new AssistantError(err.message || 'Something went wrong talking to Claude.', 'other');
}
