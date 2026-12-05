/** The account button at the right of the top bar, on the website when accounts are on. */
import { ACCOUNTS, account, onAccountChange, refresh, sharedAssistant, usage } from '../account';
import { openChangePassword, openDeleteAccount, signOutAndLeave } from './account-screen';
import { h, openMenuAt, type MenuItem } from './dom';

/** How much of today's free assistant is used, in words; null when there is nothing to say. */
export function usageText(): string | null {
  const u = usage();
  if (!sharedAssistant() || !u) return null;
  const at = new Date(u.resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (u.used >= 1) return `Today's free assistant allowance is used up. It starts again at ${at}.`;
  if (u.everyoneFull) return `The free assistant is busy for today. It starts again at ${at}.`;
  if (u.used <= 0) return 'None of today\'s free assistant allowance used yet.';
  const pct = u.used < 0.01 ? 'Under 1%' : `${Math.round(u.used * 100)}%`;
  return `${pct} of today's free assistant allowance used. It starts again at ${at}.`;
}

export function createAccountButton(openSettings: () => void): HTMLElement | null {
  if (!ACCOUNTS) return null;
  const btn = h('button', { class: 'account-btn', type: 'button', 'aria-haspopup': 'menu' });
  const label = () => {
    const a = account();
    const who = a?.name || a?.email || '';
    btn.textContent = (who.trim()[0] ?? '?').toUpperCase();
    btn.setAttribute('aria-label', a ? `Account: ${a.email}` : 'Account');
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
    items.push('sep',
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
