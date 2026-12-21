/** The account button at the right of the top bar, on the website when accounts are on. */
import { ACCOUNTS, account, currentPlan, onAccountChange, refresh, sharedAssistant, usage } from '../account';
import { openChangePassword, openDeleteAccount, signOutAndLeave } from './account-screen';
import { h, openMenuAt, type MenuItem } from './dom';
import { openPro } from './pro';

/** How much of today's assistant allowance is used, in words; null when there is nothing to say. */
export function usageText(): string | null {
  const u = usage();
  if (!sharedAssistant() || !u) return null;
  const which = currentPlan().pro ? 'assistant' : 'free assistant';
  const at = new Date(u.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const pct = (f: number) => (f < 0.01 ? 'Under 1%' : `${Math.round(f * 100)}%`);
  const m = u.month;
  if (m && m.used >= 1) {
    const on = new Date(m.resetsAt).toLocaleDateString([], { month: 'long', day: 'numeric' });
    return `This month's ${which} allowance is used up. It starts again on ${on}.`;
  }
  if (u.used >= 1) return `Today's ${which} allowance is used up. It starts again at ${at}.`;
  if (u.everyoneFull) return `The free assistant is busy for today. It starts again at ${at}.`;
  // the month's share matters once it is half gone
  const month = m && m.used >= 0.5 ? ` ${pct(m.used)} of this month's allowance used.` : '';
  if (u.used <= 0) return `None of today's ${which} allowance used yet.${month}`;
  return `${pct(u.used)} of today's ${which} allowance used. It starts again at ${at}.${month}`;
}

export function createAccountButton(openSettings: () => void, more: { openGallery?: () => void } = {}): HTMLElement | null {
  if (!ACCOUNTS) return null;
  const btn = h('button', { class: 'account-btn', type: 'button', 'aria-haspopup': 'menu' });
  const label = () => {
    const a = account();
    const who = a?.name || a?.email || '';
    btn.textContent = (who.trim()[0] ?? '?').toUpperCase();
    btn.classList.toggle('pro', currentPlan().pro);
    btn.setAttribute('aria-label', a ? `Account: ${a.email}${currentPlan().pro ? ', Kerf Pro' : ''}` : 'Account');
    btn.title = a ? a.email : 'Account';
  };
  label();
  onAccountChange(label);
  btn.addEventListener('click', () => {
    const r = btn.getBoundingClientRect();
    const a = account();
    const items: MenuItem[] = [];
    if (a?.name) items.push({ heading: a.name });
    items.push({ heading: a?.email ?? 'Not signed in' });
    const used = usageText();
    if (used) items.push({ heading: used });
    const pro = currentPlan().pro;
    items.push('sep',
      { label: pro ? 'Kerf Pro…' : 'Get Kerf Pro…', hint: pro ? 'your plan' : undefined, action: () => void openPro() },
      ...(more.openGallery ? [{ label: 'Designs gallery…', action: more.openGallery }] : []),
      { label: 'Assistant settings…', action: openSettings },
      { label: 'Change password…', action: openChangePassword },
      { label: 'Sign out', action: signOutAndLeave },
      'sep',
      { label: 'Delete account…', action: openDeleteAccount });
    btn.setAttribute('aria-expanded', 'true');
    const menu = openMenuAt(r.right - 260, r.bottom + 6, items, () => btn.setAttribute('aria-expanded', 'false'));
    menu.style.width = '260px';
    menu.querySelector('.menu-heading')?.classList.add('account-name');
    menu.style.left = `${Math.max(4, r.right - 260)}px`;
    (menu.querySelector('button') as HTMLElement | null)?.focus();
    void refresh();
  });
  return btn;
}
