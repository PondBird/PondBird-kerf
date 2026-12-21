/**
 * Kerf Pro: a monthly subscription sold through Stripe Checkout. The website asks this
 * server for a checkout page and sends the person there; Stripe tells this server how the
 * subscription stands through a signed webhook, and the website can also ask for a check
 * when the person comes back from paying. Card details never reach Kerf: Stripe's pages
 * take them. The Stripe customer portal is where people change their card or cancel.
 */
import type { Env, User } from './types';
import { addMonths, allowedOrigins, apiError, hex, json, sameString } from './util';

type Headers = Record<string, string>;

/** Stripe statuses that keep Kerf Pro on. past_due: a renewal failed and Stripe is still retrying. */
const ON = new Set(['active', 'trialing', 'past_due']);

export const billingOn = (env: Env) => !!(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE);

/** True when the account has Kerf Pro: paid for, or given by hand. */
export function isPro(user: Pick<User, 'plan_status' | 'pro_grant'>): boolean {
  return !!user.pro_grant || ON.has(user.plan_status ?? '');
}

/** True when the account pays for Kerf Pro through Stripe. */
export const paying = (user: Pick<User, 'plan_status'>) => ON.has(user.plan_status ?? '');

/** What the website shows about the account's plan. */
export function planInfo(user: User) {
  return {
    pro: isPro(user),
    /** Stripe's status, '' when the account never subscribed. */
    status: user.plan_status ?? '',
    /** When the period paid for ends: it renews then, or Kerf Pro ends then when `cancels`. */
    until: user.plan_until ?? null,
    cancels: !!user.plan_cancels,
    /** Kerf Pro given by hand, with nothing to pay. */
    granted: !!user.pro_grant && !paying(user),
    /** True when there is a Stripe customer to manage: card, invoices, cancelling. */
    manage: !!user.stripe_customer,
  };
}

export class StripeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** A request to the Stripe API; params go form-encoded, as Stripe expects. */
export async function stripe<T = Record<string, any>>(env: Env, method: 'GET' | 'POST' | 'DELETE', path: string, params: Record<string, string> = {}): Promise<T> {
  const base = env.STRIPE_API ?? 'https://api.stripe.com';
  const form = new URLSearchParams(params).toString();
  const res = await fetch(`${base}${path}${method !== 'POST' && form ? `?${form}` : ''}`, {
    method,
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY ?? ''}`,
      ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: method === 'POST' ? form : undefined,
  });
  const data = await res.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!res.ok) throw new StripeError(res.status, data?.error?.message ?? `Stripe answered ${res.status}.`);
  return data as T;
}

const idOf = (v: unknown): string => (typeof v === 'string' ? v : (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : ''));

interface Subscription {
  id: string;
  customer: string | { id: string };
  status: string;
  cancel_at_period_end?: boolean;
  cancel_at?: number | null;
  current_period_start?: number;
  current_period_end?: number;
  metadata?: Record<string, string>;
  items?: { data?: { current_period_start?: number; current_period_end?: number; price?: { id?: string } }[] };
}

/**
 * Reads a subscription from Stripe and stores how it stands on its account: the account
 * named in its metadata, the one given, or the one with its customer. Returns the account
 * id, or null when no account goes with it.
 */
export async function syncSubscription(env: Env, subscriptionId: string, userHint = ''): Promise<string | null> {
  if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) return null;
  const sub = await stripe<Subscription>(env, 'GET', `/v1/subscriptions/${subscriptionId}`);
  // a subscription to something else sold on the same Stripe account is not Kerf Pro
  if (env.STRIPE_PRICE && sub.items?.data?.length && !sub.items.data.some((i) => i.price?.id === env.STRIPE_PRICE)) return null;
  const customer = idOf(sub.customer);
  let user: User | null = null;
  for (const id of [sub.metadata?.kerf_user, userHint]) {
    if (!user && id) user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<User>();
  }
  if (!user && customer) user = await env.DB.prepare('SELECT * FROM users WHERE stripe_customer = ?').bind(customer).first<User>();
  if (!user) return null;
  // news of an old, ended subscription does not replace a live one
  if (user.stripe_subscription && user.stripe_subscription !== sub.id && paying(user) && !ON.has(sub.status)) return user.id;
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null;
  const start = sub.current_period_start ?? sub.items?.data?.[0]?.current_period_start ?? null;
  await env.DB.prepare('UPDATE users SET stripe_customer = ?, stripe_subscription = ?, plan_status = ?, plan_from = ?, plan_until = ?, plan_cancels = ? WHERE id = ?')
    .bind(customer || user.stripe_customer || null, sub.id, sub.status, start ? start * 1000 : null, end ? end * 1000 : null, sub.cancel_at_period_end || sub.cancel_at ? 1 : 0, user.id).run();
  return user.id;
}

/**
 * Checks a Stripe-Signature header: t=<seconds>,v1=<hex HMAC-SHA256 of "t.body">, signed
 * with the webhook's secret. Old signatures are refused, so a copied request cannot be
 * sent again later.
 */
export async function verifySignature(body: string, header: string | null, secret: string, now = Date.now(), tolerance = 300): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(',').map((p) => {
    const i = p.indexOf('=');
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
  });
  const t = parts.find(([k]) => k === 't')?.[1] ?? '';
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!/^\d+$/.test(t) || !sigs.length || Math.abs(now / 1000 - Number(t)) > tolerance) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${body}`)));
  return sigs.some((s) => sameString(s, mac));
}

/** Stripe's news about subscriptions. Anything this server does not use is acknowledged and dropped. */
export async function stripeWebhook(req: Request, env: Env): Promise<Response> {
  if (!env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_SECRET_KEY) return new Response('Kerf Pro is not set up on this server.', { status: 503 });
  const body = await req.text();
  if (!(await verifySignature(body, req.headers.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET))) {
    return new Response('The signature does not match.', { status: 400 });
  }
  let event: { type?: string; data?: { object?: Record<string, any> } };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response('Not JSON.', { status: 400 });
  }
  const obj = event.data?.object ?? {};
  try {
    if (event.type === 'checkout.session.completed' && obj.mode === 'subscription') {
      await syncSubscription(env, idOf(obj.subscription), typeof obj.client_reference_id === 'string' ? obj.client_reference_id : '');
    } else if (event.type?.startsWith('customer.subscription.')) {
      await syncSubscription(env, idOf(obj.id));
    }
  } catch (e) {
    // Stripe sends it again later
    console.error('subscription not synced', e);
    return new Response('Could not update the account just now.', { status: 500 });
  }
  return json({ received: true });
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length') ?? 0) > 10_000) return {};
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? b as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** The page to come back to after Stripe: only on the website itself. */
function returnUrl(v: unknown, env: Env): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (!allowedOrigins(env).includes(u.origin)) return null;
  return `${u.origin}${u.pathname}`;
}

const off = (cors: Headers) => apiError(503, 'kerf_billing_off', 'Kerf Pro is not on sale yet. Try again later.', cors);
const stripeFailed = (cors: Headers, e: unknown) => {
  console.error('stripe', e);
  return apiError(502, 'kerf_billing_error', 'Could not reach the payment service just now. Try again in a moment.', cors);
};

/** A Stripe Checkout page for Kerf Pro, for this account. */
export async function startCheckout(req: Request, env: Env, user: User, cors: Headers): Promise<Response> {
  if (!billingOn(env)) return off(cors);
  if (paying(user)) return apiError(409, 'kerf_already_pro', 'This account already has Kerf Pro. Manage it from Kerf Pro in the account menu.', cors);
  const back = returnUrl((await readJson(req)).return, env);
  if (!back) return apiError(400, 'kerf_bad_input', 'Open Kerf Pro from the Kerf website.', cors);
  const params: Record<string, string> = {
    mode: 'subscription',
    'line_items[0][price]': env.STRIPE_PRICE!,
    'line_items[0][quantity]': '1',
    success_url: `${back}?pro=done&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?pro=cancel`,
    client_reference_id: user.id,
    'metadata[kerf_user]': user.id,
    'subscription_data[metadata][kerf_user]': user.id,
    allow_promotion_codes: 'true',
  };
  if (user.stripe_customer) params.customer = user.stripe_customer;
  else params.customer_email = user.email;
  if (env.STRIPE_TAX === 'on') {
    params['automatic_tax[enabled]'] = 'true';
    if (user.stripe_customer) params['customer_update[address]'] = 'auto';
  }
  try {
    const s = await stripe<{ url: string }>(env, 'POST', '/v1/checkout/sessions', params);
    return json({ url: s.url }, 200, cors);
  } catch (e) {
    return stripeFailed(cors, e);
  }
}

/** Stripe's customer portal for this account: card, invoices, cancelling. */
export async function openPortal(req: Request, env: Env, user: User, cors: Headers): Promise<Response> {
  if (!env.STRIPE_SECRET_KEY) return off(cors);
  if (!user.stripe_customer) return apiError(404, 'kerf_no_subscription', 'This account has no Kerf Pro subscription to manage.', cors);
  const back = returnUrl((await readJson(req)).return, env);
  if (!back) return apiError(400, 'kerf_bad_input', 'Open Kerf Pro from the Kerf website.', cors);
  try {
    const s = await stripe<{ url: string }>(env, 'POST', '/v1/billing_portal/sessions', { customer: user.stripe_customer, return_url: back });
    return json({ url: s.url }, 200, cors);
  } catch (e) {
    return stripeFailed(cors, e);
  }
}

/**
 * Asks Stripe how the account's subscription stands, after the person comes back from a
 * checkout (whose id the website passes on) or whenever the stored state may be old.
 */
export async function refreshPlan(env: Env, user: User, checkoutSession = ''): Promise<User> {
  if (!env.STRIPE_SECRET_KEY) return user;
  let sub = user.stripe_subscription ?? '';
  if (/^cs_[A-Za-z0-9_]+$/.test(checkoutSession)) {
    const s = await stripe<{ client_reference_id?: string; subscription?: unknown }>(env, 'GET', `/v1/checkout/sessions/${checkoutSession}`);
    if (s.client_reference_id === user.id && idOf(s.subscription)) sub = idOf(s.subscription);
  }
  if (sub) await syncSubscription(env, sub, user.id);
  return (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first<User>()) ?? user;
}

export async function syncPlan(req: Request, env: Env, user: User, cors: Headers): Promise<Response> {
  const b = await readJson(req);
  try {
    const u = await refreshPlan(env, user, typeof b.session === 'string' ? b.session : '');
    return json({ plan: planInfo(u) }, 200, cors);
  } catch (e) {
    return stripeFailed(cors, e);
  }
}

/** True when the stored period has ended, so Stripe may know of a renewal or an end that was missed. */
/**
 * The month a Kerf Pro account's monthly allowance counts over: for a subscription, the
 * period Stripe last reported, carried on a month at a time if news of a renewal is late;
 * for Pro given by hand, the calendar month in UTC.
 */
export function allowanceMonth(user: User, now = Date.now()): { from: number; to: number } {
  if (user.stripe_subscription && user.plan_until && paying(user)) {
    let to = user.plan_until;
    let from = user.plan_from && user.plan_from < to ? user.plan_from : addMonths(to, -1);
    for (let i = 0; to <= now && i < 36; i++) {
      from = to;
      to = addMonths(to, 1);
    }
    if (from <= now && now < to) return { from, to };
  }
  const d = new Date(now);
  return { from: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), to: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) };
}

export const planStale = (user: User, now = Date.now()) => !!(user.stripe_subscription && user.plan_until && user.plan_until < now && paying(user));

/** Ends the account's subscription at once, when the account is deleted. */
export async function cancelForDeletion(env: Env, user: User): Promise<void> {
  if (!user.stripe_subscription || !paying(user) || !env.STRIPE_SECRET_KEY) return;
  try {
    await stripe(env, 'DELETE', `/v1/subscriptions/${user.stripe_subscription}`);
  } catch (e) {
    // already cancelled is fine
    if (!(e instanceof StripeError && e.status === 404)) throw e;
  }
}
