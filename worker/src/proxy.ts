/**
 * The Messages API, on this server's key, for signed-in accounts. Kerf Pro accounts choose
 * among the allowed models and get the Pro allowances, a day and a month (from the start of
 * their billing period); free accounts run on the free
 * model, within the free allowance (none by default) and the cap for all free accounts
 * together. Output length is capped, server tools are refused, and every request is
 * counted against the account's allowance.
 */
import { allowanceMonth, isPro } from './billing';
import { addUsage, bump, freeDaySpend, monthSpend, userSpend } from './db';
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
/** Beta features the website asks for, passed on in the anthropic-beta header; any other is dropped. */
const BETAS = new Set(['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18']);

/** The anthropic-beta header to send on, keeping only the features Kerf uses. */
export function betaHeader(v: string | null): string {
  return (v ?? '').split(',').map((s) => s.trim()).filter((b) => BETAS.has(b)).join(',');
}

/**
 * The request as it goes upstream: an allowed model, capped output, only plain fields and
 * the page's own tools. Kerf Pro picks its model from PRO_MODELS; the free plan always
 * runs on MODEL, at no more than high effort.
 */
export function shapeRequest(input: Record<string, unknown>, env: Env, pro = false): Record<string, unknown> | string {
  const lim = limits(env);
  const asked = typeof input.model === 'string' ? input.model : '';
  const out: Record<string, unknown> = { model: pro ? (lim.proModels.includes(asked) ? asked : lim.proModels[0]) : lim.model };
  for (const k of FIELDS) if (k in input) out[k] = input[k];
  // a declined request retried on a fallback model, for Kerf Pro
  if (pro && input.fallbacks === 'default') out.fallbacks = 'default';
  if (!Array.isArray(out.messages) || !out.messages.length) return 'messages must be a non-empty array.';
  const tokens = Number(input.max_tokens);
  out.max_tokens = Math.max(1, Math.min(Number.isFinite(tokens) ? tokens : 4096, lim.maxTokens));
  if (out.tools !== undefined) {
    if (!Array.isArray(out.tools)) return 'tools must be an array.';
    // server tools (web search, code execution, ...) cost extra and are not part of Kerf
    if (out.tools.some((t) => !t || typeof t !== 'object' || ((t as { type?: string }).type ?? 'custom') !== 'custom')) {
      return 'Only Kerf\'s own tools can be used here.';
    }
  }
  const oc = out.output_config as { effort?: string } | undefined;
  if (!pro && oc && typeof oc === 'object' && (oc.effort === 'xhigh' || oc.effort === 'max')) out.output_config = { ...oc, effort: 'high' };
  return out;
}

/** The account's assistant allowance a day, in US dollars: its own if one was set by hand, else its plan's. */
export function allowanceOf(user: User, env: Env): number {
  const lim = limits(env);
  return user.daily_usd ?? (isPro(user) ? lim.proDaily : lim.userDaily);
}

/** The account's assistant allowance a month, in US dollars, or 0 for no monthly cap: Kerf Pro accounts only. */
export function monthlyAllowanceOf(user: User, env: Env): number {
  if (user.monthly_usd != null) return Math.max(0, user.monthly_usd);
  return isPro(user) ? limits(env).proMonthly : 0;
}

/** "January 20", for the day a monthly allowance starts again. */
const dayText = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

function readUsage(into: Usage, u: Partial<Usage> | undefined) {
  if (!u) return;
  for (const k of Object.keys(into) as (keyof Usage)[]) {
    const v = Number(u[k]);
    if (Number.isFinite(v) && v > into[k]) into[k] = v;
  }
}

export async function proxyMessages(req: Request, env: Env, ctx: ExecutionContext, user: User, cors: Record<string, string>, search: string): Promise<Response> {
  const lim = limits(env);
  if (!env.ANTHROPIC_API_KEY) return apiError(503, 'kerf_unavailable', 'The assistant is not switched on yet. Try again later.', cors);

  const pro = isPro(user);
  const allowance = allowanceOf(user, env);
  if (allowance <= 0) {
    return apiError(402, 'kerf_pro_required', 'The assistant comes with Kerf Pro. Get Kerf Pro from the account menu to use it.', cors);
  }
  const monthly = monthlyAllowanceOf(user, env);
  if (monthly > 0) {
    const month = allowanceMonth(user);
    if (await monthSpend(env.DB, user.id, month.from) >= monthly) {
      return apiError(429, 'kerf_month_limit', `You have used this month's assistant allowance. It starts again on ${dayText(month.to)}.`,
        { ...cors, 'x-kerf-resets': new Date(month.to).toISOString() });
    }
  }
  const resets = nextUtcMidnight();
  if (await userSpend(env.DB, user.id) >= allowance) {
    return apiError(429, 'kerf_user_limit', pro
      ? 'You have used today\'s assistant allowance. It starts again at midnight UTC.'
      : 'You have used today\'s free assistant allowance. It starts again at midnight UTC, or get Kerf Pro for a bigger one.', { ...cors, 'x-kerf-resets': resets });
  }
  if (!pro && await freeDaySpend(env.DB) >= lim.daily) {
    return apiError(429, 'kerf_daily_limit', 'The free assistant has reached today\'s limit for everyone. It is back after midnight UTC, and Kerf Pro has its own allowance.', cors);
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
  const shaped = shapeRequest(input, env, pro);
  if (typeof shaped === 'string') return apiError(400, 'invalid_request_error', shaped, cors);
  const betas = betaHeader(req.headers.get('anthropic-beta'));

  const upstream = await fetch(`${env.UPSTREAM ?? 'https://api.anthropic.com'}/v1/messages${search}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': req.headers.get('anthropic-version') ?? '2023-06-01',
      'x-api-key': env.ANTHROPIC_API_KEY,
      ...(betas ? { 'anthropic-beta': betas } : {}),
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
  // the model that answered, which a fallback can change; priced as the one asked for if unknown
  let model = String(shaped.model);
  const served = (m: unknown) => { if (typeof m === 'string' && m in PRICES) model = m; };
  const usage: Usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  let recorded = false;
  const record = () => {
    if (recorded) return;
    recorded = true;
    if (usage.input_tokens + usage.output_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens === 0) return;
    ctx.waitUntil(addUsage(env.DB, user.id, costOf(model, usage), usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens, usage.output_tokens, !pro)
      .catch((e) => console.error('usage not recorded', e)));
  };

  if (!upstream.ok || !upstream.body) {
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  if (!(upstream.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = (await upstream.json()) as { usage?: Usage; model?: string };
    served(data.model);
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
        if (ev.type === 'message_start') {
          served(ev.message?.model);
          readUsage(usage, ev.message?.usage);
        }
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

/** Today's assistant use for the website: the share of the allowance used, and when it starts again. */
export function usageInfo(user: User, spent: number, freeEveryone: number, env: Env, monthSpent = 0) {
  const allowance = allowanceOf(user, env);
  const monthly = monthlyAllowanceOf(user, env);
  return {
    used: allowance > 0 ? Math.min(1, spent / allowance) : 1,
    /** False when the account has no allowance at all. */
    included: allowance > 0,
    everyoneFull: !isPro(user) && freeEveryone >= limits(env).daily,
    resetsAt: nextUtcMidnight(),
    /** The monthly allowance, for accounts that have one. */
    month: monthly > 0 ? { used: Math.min(1, monthSpent / monthly), resetsAt: new Date(allowanceMonth(user).to).toISOString() } : null,
  };
}
