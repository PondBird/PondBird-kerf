import Anthropic from '@anthropic-ai/sdk';
import { SYSTEM_PROMPT } from './prompt';
import { executeTool, modelState, toolDefinitions, type ToolContext, type ToolOutcome } from './tools';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh';

export interface AISettings {
  apiKey: string;
  model: string;
  effort: Effort;
}

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'Best results (default)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'Faster, lower cost' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'Fastest, lowest cost' },
];

export interface AgentEvents {
  /** Text the assistant writes to the user. */
  onText(delta: string): void;
  /** A short progress note between tool calls. */
  onProgress(text: string): void;
  onToolStart(id: string, name: string): void;
  onToolDone(id: string, name: string, outcome: ToolOutcome): void;
  /** Called when a new assistant message starts, so the UI can open a new text block. */
  onStep(): void;
}

export class AssistantError extends Error {
  constructor(message: string, readonly kind: 'auth' | 'billing' | 'rate' | 'overloaded' | 'refusal' | 'network' | 'other') {
    super(message);
  }
}

type Msg = Anthropic.Beta.BetaMessageParam;

const MAX_STEPS = 40;

/**
 * Runs the conversation with Claude. The tools act directly on the design in the
 * browser, so the loop runs here rather than on a server.
 */
export class DesignAssistant {
  messages: Msg[] = [];
  private tools = toolDefinitions();
  private client: Anthropic | null = null;
  private clientKey = '';
  usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  constructor(private ctx: ToolContext, private settings: () => AISettings, private clientFactory?: (key: string) => Anthropic) {}

  reset() {
    this.messages = [];
  }

  private getClient(): Anthropic {
    const { apiKey } = this.settings();
    if (!apiKey) throw new AssistantError('Add your Anthropic API key in Settings to use the assistant.', 'auth');
    if (!this.client || this.clientKey !== apiKey) {
      this.client = this.clientFactory
        ? this.clientFactory(apiKey)
        : new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
      this.clientKey = apiKey;
    }
    return this.client;
  }

  private params(): Anthropic.Beta.MessageCreateParamsStreaming | any {
    const { model, effort } = this.settings();
    const isHaiku = model.startsWith('claude-haiku');
    const p: Record<string, unknown> = {
      model,
      max_tokens: 64000,
      system: [{ type: 'text', text: SYSTEM_PROMPT }],
      tools: this.tools,
      messages: this.messages,
      // Progress notes between tool calls come back as thinking text; reasoning stays hidden.
      thinking: { type: 'adaptive', display: isHaiku ? 'summarized' : 'updates' },
      output_config: { effort },
      cache_control: { type: 'ephemeral' },
    };
    if (!isHaiku) {
      p.betas = ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'];
      // If a safety classifier declines, the API retries on a recommended fallback model.
      p.fallbacks = 'default';
    }
    return p;
  }

  async send(text: string, events: AgentEvents, signal: AbortSignal): Promise<void> {
    const client = this.getClient();
    const { store, engine } = this.ctx;
    this.messages.push({
      role: 'user',
      content: [
        { type: 'text', text },
        { type: 'text', text: modelState(store.doc, engine, store.selection) },
      ],
    });

    store.beginBatch('Assistant changes');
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
          if (err instanceof Anthropic.APIError) throw toAssistantError(err);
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
        if (toolUses.length === 0) return;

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
          const outcome = await executeTool(this.ctx, t.name, t.input, signal);
          events.onToolDone(t.id, t.name, outcome);
          results.push({ type: 'tool_result', tool_use_id: t.id, content: outcome.content, ...(outcome.isError ? { is_error: true } : {}) });
        }
        this.messages.push({ role: 'user', content: results });
        if (signal.aborted) return;
      }
      throw new AssistantError(`Stopped after ${MAX_STEPS} steps. Ask the assistant to continue if it was not finished.`, 'other');
    } finally {
      store.endBatch();
    }
  }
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
