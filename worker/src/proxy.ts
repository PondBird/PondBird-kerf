/**
 * The Messages API, on this server's key, for signed-in accounts. Every request runs on
 * the configured model with a capped output length and no server tools, and is counted
 * against the account's daily allowance and everyone's daily cap.
 */
import { addUsage, bump, daySpend, userSpend } from './db';
import type { Env, ExecutionContext, User } from './types';
import { apiError, limits, nextUtcMidnight } from './util';

/** US dollars per million tokens: input, output, cache write (5 min), cache read. */
const PRICES: Record<string, [number, number, number, number]> = {
  'claude-haiku-5-5': [0.10, 0.50, 0.125, 0.01],
  'claude-sonnet-5-5': [2, 10, 2.5, 0.10],
  'claude-opus-5-5': [4, 20, 5, 0.20],
};
/** Haiku 5.5 costs five times as much for prompts over 100K tokens. */
const HAIKU_LONG = 100_000;

export interface Usage { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number }

export function costOf(model: string, u: Usage): number {
  // an unknown model is charged as the dearest, so the caps stay safe
  let [i, o, w, r] = PRICES[model] ?? PRICES['claude-opus-5-5'];
  const prompt = u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens;
  if (model.startsWith('claude-haiku') && prompt > HAIKU_LONG) [i, o, w, r] = [i * 5, o * 5, w * 5, r * 5];
  return (u.input_tokens * i + u.output_tokens * o + u.cache_creation_input_tokens * w + u.cache_read_input_tokens * r) / 1e6;
}

const FIELDS = ['max_tokens', 'system', 'messages', 'tools', 'tool_choice', 'thinking', 'output_config', 'stream', 'cache_control', 'metadata', 'stop_sequences'];
const MAX_BODY = 12 * 1024 * 1024;

/** The request as it goes upstream: our model, capped output, only plain fields and the page's own tools. */
export function shapeRequest(input: Record<string, unknown>, env: Env): Record<string, unknown> | string {
  const lim = limits(env);
  const out: Record<string, unknown> = { model: lim.model };
  for (const k of FIELDS) if (k in input) out[k] = input[k];
  if (!Array.isArray(out.messages) || !out.messages.length) return 'messages must be a non-empty array.';
  const asked = Number(input.max_tokens);
  out.max_tokens = Math.max(1, Math.min(Number.isFinite(asked) ? asked : 4096, lim.maxTokens));
  if (out.tools !== undefined) {
    if (!Array.isArray(out.tools)) return 'tools must be an array.';
    // server tools (web search, code execution, ...) cost extra and are not part of Kerf
    if (out.tools.some((t) => !t || typeof t !== 'object' || ((t as { type?: string }).type ?? 'custom') !== 'custom')) {
      return 'Only Kerf\'s own tools can be used here.';
    }
  }
  const oc = out.output_config as { effort?: string } | undefined;
  if (oc && typeof oc === 'object' && (oc.effort === 'xhigh' || oc.effort === 'max')) out.output_config = { ...oc, effort: 'high' };
  return out;
}

function readUsage(into: Usage, u: Partial<Usage> | undefined) {
  if (!u) return;
  for (const k of Object.keys(into) as (keyof Usage)[]) {
    const v = Number(u[k]);
    if (Number.isFinite(v) && v > into[k]) into[k] = v;
  }
}

export async function proxyMessages(req: Request, env: Env, ctx: ExecutionContext, user: User, cors: Record<string, string>, search: string): Promise<Response> {
  const lim = limits(env);
  if (!env.ANTHROPIC_API_KEY) return apiError(503, 'kerf_unavailable', 'The free assistant is not set up yet. Use your own API key in Settings for now.', cors);

  const allowance = user.daily_usd ?? lim.userDaily;
  const resets = nextUtcMidnight();
  if (await userSpend(env.DB, user.id) >= allowance) {
    return apiError(429, 'kerf_user_limit', 'You have used today\'s free assistant allowance. It resets at midnight UTC. To keep going now, add your own Anthropic API key in Settings.', { ...cors, 'x-kerf-resets': resets });
  }
  if (await daySpend(env.DB) >= lim.daily) {
    return apiError(429, 'kerf_daily_limit', 'The free assistant has reached today\'s limit for everyone. It is back after midnight UTC. To keep going now, add your own Anthropic API key in Settings.', cors);
  }
  if (await bump(env.DB, `m:${user.id}`, Math.floor(Date.now() / 60_000)) > lim.perMinute) {
    return apiError(429, 'kerf_slow_down', 'Too many requests in a minute. Wait a moment, then try again.', cors);
  }

  const size = Number(req.headers.get('content-length') ?? 0);
  if (size > MAX_BODY) return apiError(413, 'request_too_large', 'This conversation is too large. Start a new conversation.', cors);
  let input: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return apiError(413, 'request_too_large', 'This conversation is too large. Start a new conversation.', cors);
    input = JSON.parse(text);
  } catch {
    return apiError(400, 'invalid_request_error', 'The request is not valid JSON.', cors);
  }
  const shaped = shapeRequest(input, env);
  if (typeof shaped === 'string') return apiError(400, 'invalid_request_error', shaped, cors);

  const upstream = await fetch(`${env.UPSTREAM ?? 'https://api.anthropic.com'}/v1/messages${search}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': req.headers.get('anthropic-version') ?? '2023-06-01',
      'x-api-key': env.ANTHROPIC_API_KEY,
    },
    body: JSON.stringify(shaped),
    signal: req.signal,
  });

  const headers = new Headers(cors);
  for (const h of ['content-type', 'request-id', 'retry-after', 'x-should-retry']) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  headers.set('cache-control', 'no-store');
  const model = String(shaped.model);
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  let recorded = false;
  const record = () => {
    if (recorded) return;
    recorded = true;
    if (usage.input_tokens + usage.output_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens === 0) return;
    ctx.waitUntil(addUsage(env.DB, user.id, costOf(model, usage), usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens, usage.output_tokens)
      .catch((e) => console.error('usage not recorded', e)));
  };

  if (!upstream.ok || !upstream.body) {
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  if (!(upstream.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = (await upstream.json()) as { usage?: Usage };
    readUsage(usage, data.usage);
    record();
    return new Response(JSON.stringify(data), { status: upstream.status, headers });
  }

  // a stream: pass every byte straight on, reading the usage out of message_start and
  // message_delta on the way; Stop in the page cancels the request to Anthropic too
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const scan = (text: string) => {
    buffer += text;
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const event = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = event.split('\n').find((l) => l.startsWith('data:'));
      if (!data || !/message_start|message_delta/.test(data)) continue;
      try {
        const ev = JSON.parse(data.slice(5));
        if (ev.type === 'message_start') readUsage(usage, ev.message?.usage);
        else if (ev.type === 'message_delta') readUsage(usage, ev.usage);
      } catch { /* not ours to judge */ }
    }
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          record();
          controller.close();
          return;
        }
        scan(decoder.decode(value, { stream: true }));
        controller.enqueue(value);
      } catch (e) {
        record();
        controller.error(e);
      }
    },
    async cancel(reason) {
      record();
      await reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(body, { status: upstream.status, headers });
}

export function usageInfo(user: User, spent: number, everyone: number, env: Env) {
  const lim = limits(env);
  const allowance = user.daily_usd ?? lim.userDaily;
  return {
    used: allowance > 0 ? Math.min(1, spent / allowance) : 1,
    everyoneFull: everyone >= lim.daily,
    resetsAt: nextUtcMidnight(),
  };
}
