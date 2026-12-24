/**
 * Kerf Pro, in the app: what it includes, buying it through Stripe Checkout, and managing
 * it in Stripe's customer portal. Opened from the account menu, the Get Pro button, and
 * wherever a Pro feature is asked for (the assistant, a Pro component, the gallery).
 */
import {
  ACCOUNTS, AccountError, currentPlan, hasPro, onAccountChange, openBillingPortal, serverConfig, startCheckout, syncPlan, usage,
} from '../account';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';

/** The price, as it is shown everywhere. Change it here and on the home page together with the price in Stripe. */
export const PRO_PRICE = '$20 a month';

/** Why the dialog was opened: names the feature that was asked for. */
export type ProReason =
  | { kind: 'assistant' }
  | { kind: 'component'; name: string }
  | { kind: 'gallery' }
  | { kind: 'publish' };

const REASON: Record<ProReason['kind'], (r: ProReason) => string> = {
  assistant: () => 'The design assistant comes with Kerf Pro.',
  component: (r) => `${(r as { name: string }).name} is one of the components that come with Kerf Pro.`,
  gallery: () => 'The designs gallery comes with Kerf Pro.',
  publish: () => 'Publishing to the designs gallery comes with Kerf Pro.',
};

const longDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/** Typical replies an allowance buys on Sonnet 5.5, at about 20 to 40 cents a reply, e.g. "40 to 75". */
export function sonnetReplies(usd: number): string {
  const nice = (n: number) => (n < 20 ? Math.max(1, Math.round(n)) : Math.round(n / 5) * 5);
  return `${nice(usd / 0.4)} to ${nice(usd / 0.2)}`;
}

/** The three things Kerf Pro adds, as a list. */
export function proFeatures(daily = 2, monthly = 15): HTMLElement {
  const usd = (n: number) => `$${n % 1 ? n.toFixed(2) : n}`;
  const limit = monthly > 0
    ? `Up to ${usd(daily)} of use a day and ${usd(monthly)} a month: about ${sonnetReplies(monthly)} replies a month on Claude Sonnet 5.5, at most ${sonnetReplies(daily)} in a day`
    : `Up to ${usd(daily)} of use a day: about ${sonnetReplies(daily)} replies a day on Claude Sonnet 5.5`;
  const item = (icon: keyof typeof ICONS, title: string, text: string) =>
    h('li', {}, h('span', { class: 'pro-feature-icon' }, svgIcon(ICONS[icon], 18)), h('span', {}, h('strong', {}, title), h('span', {}, text)));
  return h('ul', { class: 'pro-features' },
    item('sparkle', 'The design assistant',
      `Describe a part and Claude builds it, checks it and runs the stress test. ${limit}. Haiku 5.5 gives about 20 times as many, for small edits and questions; Opus 5.5 about half as many.`),
    item('motor', 'Every component',
      'Gear motors, servos and steppers, Arduino and Raspberry Pi boards, sensors, couplings, T-slot frame and the conveyor belt. Free accounts have the basics: a small motor, bearings, screws, springs, nuts, washers, standoffs, a battery, an LED and a button.'),
    item('designs', 'The designs gallery',
      'Publish your designs, open and download other people\'s, and give the ones you like a thumbs up.'));
}

/** Sends the person to Stripe Checkout, or explains why not. */
export async function buyPro(button?: HTMLButtonElement): Promise<void> {
  const label = button?.textContent ?? '';
  if (button) {
    button.disabled = true;
    button.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Opening checkout…');
  }
  try {
    await startCheckout();
  } catch (e) {
    toast(e instanceof AccountError ? e.message : 'Checkout could not be opened just now. Try again in a moment.', 'error');
    if (button) {
      button.disabled = false;
      button.textContent = label;
    }
  }
}

async function manage(button: HTMLButtonElement) {
  button.disabled = true;
  try {
    await openBillingPortal();
  } catch (e) {
    toast(e instanceof AccountError ? e.message : 'The subscription page could not be opened just now. Try again in a moment.', 'error');
    button.disabled = false;
  }
}

/** The Kerf Pro dialog. */
export async function openPro(reason?: ProReason): Promise<void> {
  if (!ACCOUNTS) return;
  const close = () => dlg.close();
  const body = h('div', { class: 'pro-body' }, h('p', { class: 'muted' }, 'Loading…'));
  const dlg = h('dialog', { class: 'dialog pro', 'aria-labelledby': 'pro-title', onclose: () => { off(); dlg.remove(); } },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'pro-title' }, h('span', { class: 'pro-badge' }, 'Pro'), 'Kerf Pro'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    body);
  document.body.append(dlg);
  dlg.showModal();

  const cfg = await serverConfig();
  const render = () => {
    const plan = currentPlan();
    const parts: (HTMLElement | null)[] = [];
    if (reason && !plan.pro) parts.push(h('p', { class: 'pro-reason' }, REASON[reason.kind](reason)));
    if (plan.pro) {
      let status: string;
      if (plan.granted) status = 'Kerf Pro is on for this account, at no charge.';
      else if (plan.status === 'past_due') status = 'Your last payment did not go through. Update your card in Manage subscription to keep Kerf Pro.';
      else if (plan.cancels && plan.until) status = `You have Kerf Pro until ${longDate(plan.until)}. It will not renew; to keep it, turn renewal back on in Manage subscription.`;
      else if (plan.until) status = `You have Kerf Pro. It renews on ${longDate(plan.until)}, at ${PRO_PRICE}.`;
      else status = 'You have Kerf Pro.';
      parts.push(h('p', { class: `pro-status${plan.status === 'past_due' ? ' warn' : ''}`, role: 'status' }, svgIcon(ICONS[plan.status === 'past_due' ? 'alert' : 'check'], 16), status));
      const month = usage()?.month;
      if (month) {
        const on = new Date(month.resetsAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
        const share = month.used >= 1 ? 'All' : month.used < 0.01 ? 'Under 1%' : `${Math.round(month.used * 100)}%`;
        parts.push(h('p', { class: 'muted small pro-month' }, `${share} of this month's assistant allowance used. It starts again on ${on}.`));
      }
    } else {
      parts.push(h('p', { class: 'pro-price' }, h('strong', {}, PRO_PRICE.split(' ')[0]), ` ${PRO_PRICE.split(' ').slice(1).join(' ')}. Cancel at any time.`));
    }
    parts.push(proFeatures(cfg?.proDaily ?? 2, cfg?.proMonthly ?? 15));
    const actions = h('div', { class: 'dialog-actions' });
    if (plan.pro) {
      if (plan.manage) {
        const btn = h('button', { class: 'btn', type: 'button', onclick: () => manage(btn) }, svgIcon(ICONS.external, 15), 'Manage subscription');
        actions.append(btn);
      }
      actions.append(h('button', { class: 'btn primary', type: 'button', onclick: close }, 'Done'));
    } else if (cfg?.pro) {
      const buy = h('button', { class: 'btn primary', type: 'button', onclick: () => buyPro(buy) }, `Get Kerf Pro, ${PRO_PRICE}`);
      actions.append(h('button', { class: 'btn', type: 'button', onclick: close }, 'Not now'), buy);
    } else {
      parts.push(h('p', { class: 'pro-note' }, cfg ? 'Kerf Pro is not on sale yet. Check back soon.' : 'Kerf could not reach its server. Check your connection and try again.'));
      actions.append(h('button', { class: 'btn primary', type: 'button', onclick: close }, 'Close'));
    }
    parts.push(actions);
    if (!plan.granted) parts.push(h('p', { class: 'muted small pro-fine' }, 'Payments are handled by Stripe: Kerf never sees your card. Manage subscription is where you change your card, see invoices or cancel.'));
    body.replaceChildren(...parts.filter((p): p is HTMLElement => !!p));
    (actions.querySelector('.btn.primary') as HTMLElement | null)?.focus();
  };
  const off = onAccountChange(render);
  render();
}

/** The "Get Pro" button in the top bar: shown to free accounts while Kerf Pro is on sale. */
export function createProButton(): HTMLElement | null {
  if (!ACCOUNTS) return null;
  const btn = h('button', { class: 'top-btn pro-btn', type: 'button', title: `Kerf Pro, ${PRO_PRICE}: the assistant, every component and the designs gallery`, onclick: () => openPro() },
    h('span', { class: 'pro-badge' }, 'Pro'), 'Get Pro');
  btn.hidden = true;
  const update = async () => {
    const cfg = await serverConfig();
    btn.hidden = hasPro() || !cfg?.pro;
  };
  onAccountChange(() => void update());
  void update();
  return btn;
}

/**
 * Back from Stripe: ?pro=done&session_id=… after paying, ?pro=cancel after turning back.
 * Takes the query out of the address and says how it went.
 */
export async function handleCheckoutReturn(): Promise<void> {
  if (!ACCOUNTS) return;
  const q = new URLSearchParams(location.search);
  const how = q.get('pro');
  if (!how) return;
  const session = q.get('session_id') ?? '';
  q.delete('pro');
  q.delete('session_id');
  const rest = q.toString();
  history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  if (how === 'cancel') {
    toast('Checkout closed. Nothing was charged.');
    return;
  }
  if (how !== 'done') return;
  try {
    // the webhook may not have arrived yet: ask a few times
    for (let i = 0; i < 4; i++) {
      if ((await syncPlan(session)).pro) {
        toast('Welcome to Kerf Pro. The assistant, every component and the designs gallery are yours.');
        return;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    toast('Thanks! Your payment is going through. Kerf Pro turns on as soon as Stripe confirms it, usually within a minute.');
  } catch {
    toast('Thanks! Kerf Pro turns on as soon as Stripe confirms your payment. Reload the page in a minute if it has not.');
  }
}
