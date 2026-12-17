/**
 * The app's side of Kerf accounts on the website: sending a signed-out visitor to sign in
 * on the home page (src/home/signin.ts), and the account dialogs (change password, delete
 * account). See src/account.ts.
 */
import { AccountError, MIN_PASSWORD, account, changePassword, deleteAccount, onAccountChange, signOut } from '../account';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';

/**
 * Sends someone who is not signed in to the home page, where the sign-in box opens over
 * the website, and back to this page (with its template, if any) once they are in.
 */
export function sendToSignIn() {
  location.replace(`../?signin=1&next=${encodeURIComponent(`app/${location.search}`)}`);
}

/** Set when the person signs out or deletes the account, as opposed to the sign-in expiring. */
let leaving = false;

/**
 * Leaves the app when the account signs out while it is open: to the home page after
 * Sign out or Delete account, and to the sign-in box when the server ended the sign-in.
 * The design is saved as the page closes.
 */
export function guardAccount() {
  onAccountChange(() => {
    if (account()) return;
    if (leaving) location.replace('../');
    else sendToSignIn();
  });
}

/** Signs out and goes to the home page. */
export function signOutAndLeave() {
  leaving = true;
  void signOut();
}

function passwordField(id: string, label: string, autocomplete: string, hint?: string) {
  const input = h('input', { id, type: 'password', autocomplete, required: true, minlength: autocomplete === 'new-password' ? MIN_PASSWORD : undefined, maxlength: 200 });
  const show = h('button', {
    class: 'pw-show', type: 'button', 'aria-label': 'Show password', 'aria-pressed': 'false',
    onclick: () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      show.setAttribute('aria-pressed', String(!showing));
      show.textContent = showing ? 'Show' : 'Hide';
    },
  }, 'Show');
  const field = h('div', { class: 'field' },
    h('label', { for: id }, label),
    h('div', { class: 'pw-wrap' }, input, show),
    hint ? h('p', { class: 'hint' }, hint) : null);
  return { field, input };
}

/** A submit button that shows it is working; returns a function to run a task with it. */
function busyButton(label: string, working: string) {
  const btn = h('button', { class: 'btn primary block', type: 'submit' }, label);
  return {
    btn,
    async run(task: () => Promise<void>) {
      btn.disabled = true;
      btn.replaceChildren(h('span', { class: 'spinner light', 'aria-hidden': 'true' }), working);
      try {
        await task();
      } finally {
        btn.disabled = false;
        btn.replaceChildren(label);
      }
    },
  };
}

function errorLine() {
  const el = h('p', { class: 'account-error', role: 'alert' });
  return {
    el,
    show(e: unknown) {
      el.replaceChildren(svgIcon(ICONS.alert, 15), e instanceof AccountError ? e.message : 'Something went wrong. Try again.');
    },
    clear() { el.replaceChildren(); },
  };
}

/** A small dialog with a password form. */
function passwordDialog(opts: {
  title: string; text: string; confirm: string; working: string; danger?: boolean;
  fields: ('current' | 'new')[]; run: (values: { current: string; next: string }) => Promise<void>;
}) {
  const cur = passwordField('acct-current', opts.fields.includes('new') ? 'Current password' : 'Password', 'current-password');
  const next = passwordField('acct-new', 'New password', 'new-password', `At least ${MIN_PASSWORD} characters.`);
  const err = errorLine();
  const submit = busyButton(opts.confirm, opts.working);
  if (opts.danger) submit.btn.classList.add('danger-fill');
  const dlg = h('dialog', { class: 'dialog confirm', onclose: () => dlg.remove() },
    h('form', {
      novalidate: true,
      onsubmit: (e: SubmitEvent) => {
        e.preventDefault();
        err.clear();
        if (!cur.input.value) return err.show(new AccountError('Enter your password.', 'input'));
        if (opts.fields.includes('new') && next.input.value.length < MIN_PASSWORD) {
          return err.show(new AccountError(`Use a new password of at least ${MIN_PASSWORD} characters.`, 'input'));
        }
        void submit.run(async () => {
          try {
            await opts.run({ current: cur.input.value, next: next.input.value });
            dlg.close();
          } catch (x) {
            err.show(x);
          }
        });
      },
    },
    h('h2', {}, opts.title),
    h('p', {}, opts.text),
    // lets password managers know which account this is
    h('input', { type: 'email', autocomplete: 'username', value: account()?.email ?? '', hidden: true, readonly: true }),
    cur.field,
    opts.fields.includes('new') ? next.field : null,
    err.el,
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
      submit.btn)));
  document.body.append(dlg);
  dlg.showModal();
  cur.input.focus();
}

export function openChangePassword() {
  passwordDialog({
    title: 'Change password', text: 'Other devices signed in to this account are signed out. A recovery code you saved still works.',
    confirm: 'Change password', working: 'Changing…', fields: ['current', 'new'],
    run: async ({ current, next }) => { await changePassword(current, next); toast('Password changed.'); },
  });
}

export function openDeleteAccount() {
  passwordDialog({
    title: 'Delete your Kerf account?',
    text: 'Your account and the designs saved to it are deleted, you are signed out everywhere, and none of it can be brought back. To keep a design, open it and use File, Save to file first. To use Kerf again you would create a new account.',
    confirm: 'Delete account', working: 'Deleting…', danger: true, fields: ['current'],
    run: async ({ current }) => {
      leaving = true;
      try {
        await deleteAccount(current);
      } catch (e) {
        leaving = false;
        throw e;
      }
    },
  });
}
