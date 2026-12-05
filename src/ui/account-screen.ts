/**
 * The sign-in screen the website shows until a Kerf account is signed in, and the account
 * dialogs (change password, delete account). See src/account.ts.
 */
import {
  AccountError, MIN_PASSWORD, account, changePassword, deleteAccount, onAccountChange, recover, signIn, signUp, validEmail,
} from '../account';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';

type View = 'signin' | 'signup' | 'recover';

let screen: Promise<void> | null = null;

/** Resolves once an account is signed in; shows the sign-in screen until then. */
export function requireAccount(): Promise<void> {
  if (account()) return Promise.resolve();
  screen ??= showScreen().finally(() => { screen = null; });
  return screen;
}

/** Shows the sign-in screen again whenever the account signs out, while the app is open. */
export function guardAccount() {
  onAccountChange(() => { if (!account()) void requireAccount(); });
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

function textField(id: string, label: string, type: string, autocomplete: string, required = true, hint?: string) {
  const input = h('input', { id, type, autocomplete, required, maxlength: type === 'email' ? 254 : 80, spellcheck: false });
  return { field: h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('p', { class: 'hint' }, hint) : null), input };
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

function showScreen(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let lastEmail = '';
    const card = h('div', { class: 'account-card' });
    const dlg = h('dialog', {
      class: 'account-screen', 'aria-label': 'Sign in to Kerf',
      oncancel: (e: Event) => e.preventDefault(),
      // some browsers close a modal on a second Esc whatever the page says: open it again
      onclose: () => { if (!done) dlg.showModal(); },
    },
    h('div', { class: 'account-wrap' },
      h('a', { class: 'account-mark', href: '../', 'aria-label': 'Kerf home page' }, 'Kerf'),
      card,
      h('p', { class: 'account-foot' }, 'Your designs stay in this browser. Your account holds your email, your name and how much of the free assistant you used today.')));

    const finish = () => {
      done = true;
      dlg.close();
      dlg.remove();
      resolve();
    };

    function render(view: View) {
      card.replaceChildren(view === 'signin' ? signInView() : view === 'signup' ? signUpView() : recoverView());
      (card.querySelector('input') as HTMLInputElement | null)?.focus();
    }

    const link = (label: string, onclick: () => void) => h('button', { class: 'link-btn', type: 'button', onclick }, label);

    function signInView() {
      const email = textField('acct-email', 'Email', 'email', 'username');
      email.input.value = lastEmail;
      const pw = passwordField('acct-password', 'Password', 'current-password');
      const err = errorLine();
      const submit = busyButton('Sign in', 'Signing in…');
      return h('form', {
        class: 'account-form', novalidate: true,
        onsubmit: (e: SubmitEvent) => {
          e.preventDefault();
          err.clear();
          lastEmail = email.input.value;
          if (!validEmail(email.input.value)) return err.show(new AccountError('Enter the email address you signed up with.', 'input'));
          if (!pw.input.value) return err.show(new AccountError('Enter your password.', 'input'));
          void submit.run(async () => {
            try {
              await signIn(email.input.value, pw.input.value);
              finish();
            } catch (x) {
              err.show(x);
              pw.input.select();
            }
          });
        },
      },
      h('h1', {}, 'Sign in to Kerf'),
      email.field, pw.field, err.el, submit.btn,
      h('p', { class: 'account-alt' }, link('Forgot your password?', () => render('recover'))),
      h('div', { class: 'account-switch' }, h('span', {}, 'New to Kerf?'), link('Create an account', () => { lastEmail = email.input.value; render('signup'); })));
    }

    function signUpView() {
      const name = textField('acct-name', 'Name', 'text', 'name', false, 'Optional. Shown only to you.');
      const email = textField('acct-email', 'Email', 'email', 'username');
      email.input.value = lastEmail;
      const pw = passwordField('acct-password', 'Password', 'new-password', `At least ${MIN_PASSWORD} characters.`);
      const err = errorLine();
      const submit = busyButton('Create account', 'Creating your account…');
      return h('form', {
        class: 'account-form', novalidate: true,
        onsubmit: (e: SubmitEvent) => {
          e.preventDefault();
          err.clear();
          lastEmail = email.input.value;
          if (!validEmail(email.input.value)) return err.show(new AccountError('Enter a valid email address.', 'input'));
          if (pw.input.value.length < MIN_PASSWORD) return err.show(new AccountError(`Use a password of at least ${MIN_PASSWORD} characters.`, 'input'));
          void submit.run(async () => {
            try {
              const code = await signUp(email.input.value, pw.input.value, name.input.value);
              card.replaceChildren(codeView(code, 'Your account is ready.'));
            } catch (x) {
              err.show(x);
            }
          });
        },
      },
      h('h1', {}, 'Create your Kerf account'),
      h('p', { class: 'account-lead' }, 'It is free. You need an account to use Kerf, and it comes with a daily allowance of the design assistant.'),
      name.field, email.field, pw.field, err.el, submit.btn,
      h('div', { class: 'account-switch' }, h('span', {}, 'Already have an account?'), link('Sign in', () => { lastEmail = email.input.value; render('signin'); })));
    }

    function recoverView() {
      const email = textField('acct-email', 'Email', 'email', 'username');
      email.input.value = lastEmail;
      const code = textField('acct-code', 'Recovery code', 'text', 'off', true, 'The code you saved when you created your account, like ABCDE-FGHJK-LMNPQ-RSTUV.');
      const pw = passwordField('acct-password', 'New password', 'new-password', `At least ${MIN_PASSWORD} characters.`);
      const err = errorLine();
      const submit = busyButton('Set new password', 'Setting your password…');
      return h('form', {
        class: 'account-form', novalidate: true,
        onsubmit: (e: SubmitEvent) => {
          e.preventDefault();
          err.clear();
          lastEmail = email.input.value;
          if (!validEmail(email.input.value)) return err.show(new AccountError('Enter the email address you signed up with.', 'input'));
          if (code.input.value.replace(/[^a-z0-9]/gi, '').length < 20) return err.show(new AccountError('Enter the whole recovery code: 20 letters and numbers.', 'input'));
          if (pw.input.value.length < MIN_PASSWORD) return err.show(new AccountError(`Use a password of at least ${MIN_PASSWORD} characters.`, 'input'));
          void submit.run(async () => {
            try {
              const next = await recover(email.input.value, code.input.value, pw.input.value);
              card.replaceChildren(codeView(next, 'Your password is changed, and you are signed out on other devices. Your old recovery code no longer works.'));
            } catch (x) {
              err.show(x);
            }
          });
        },
      },
      h('h1', {}, 'Set a new password'),
      h('p', { class: 'account-lead' }, 'Kerf does not send emails, so passwords are reset with the recovery code you saved when you created your account.'),
      email.field, code.field, pw.field, err.el, submit.btn,
      h('p', { class: 'account-alt muted' }, 'Lost the code as well? Then the password cannot be reset. Create a new account; designs in this browser are not affected.'),
      h('div', { class: 'account-switch' }, link('Back to sign in', () => render('signin'))));
    }

    function codeView(code: string, lead: string) {
      const saved = h('input', { type: 'checkbox', id: 'acct-saved' });
      const go = h('button', { class: 'btn primary block', type: 'button', disabled: true, onclick: finish }, 'Continue to Kerf');
      saved.addEventListener('change', () => { go.disabled = !saved.checked; });
      return h('div', { class: 'account-form' },
        h('h1', {}, 'Save your recovery code'),
        h('p', { class: 'account-lead' }, `${lead} If you forget your password, this code is the only way to set a new one. It is shown only this once.`),
        h('div', { class: 'recovery-code', 'aria-label': 'Recovery code' }, code),
        h('div', { class: 'btn-row' },
          h('button', {
            class: 'btn small', type: 'button',
            onclick: async () => {
              try {
                await navigator.clipboard.writeText(code);
                toast('Recovery code copied.');
              } catch {
                toast('Could not copy. Select the code and copy it instead.', 'error');
              }
            },
          }, svgIcon(ICONS.copy, 14), 'Copy'),
          h('button', {
            class: 'btn small', type: 'button',
            onclick: () => {
              const url = URL.createObjectURL(new Blob([`Kerf recovery code for ${account()?.email ?? 'your account'}\n\n${code}\n\nUse it on the Kerf sign-in screen (Forgot your password?) to set a new password.\n`], { type: 'text/plain' }));
              const a = h('a', { href: url, download: 'kerf-recovery-code.txt' });
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            },
          }, svgIcon(ICONS.download, 14), 'Download as a file')),
        h('label', { class: 'check', for: 'acct-saved' }, saved, 'I have saved my recovery code somewhere safe'),
        go);
    }

    document.body.append(dlg);
    dlg.showModal();
    render('signin');
  });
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
    title: 'Change password', text: 'Other devices signed in to this account are signed out. Your recovery code stays the same.',
    confirm: 'Change password', working: 'Changing…', fields: ['current', 'new'],
    run: async ({ current, next }) => { await changePassword(current, next); toast('Password changed.'); },
  });
}

export function openDeleteAccount() {
  passwordDialog({
    title: 'Delete your Kerf account?',
    text: 'Your account is deleted and signed out everywhere, and cannot be brought back. Designs saved in this browser are not deleted. To use Kerf again you would create a new account.',
    confirm: 'Delete account', working: 'Deleting…', danger: true, fields: ['current'],
    run: async ({ current }) => { await deleteAccount(current); },
  });
}
