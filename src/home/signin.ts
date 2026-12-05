/**
 * Sign in and create an account, over the home page. When Kerf accounts are on, Open Kerf
 * (and the template cards) open this for anyone not signed in, and the app sends people
 * here when they arrive signed out. Once signed in they go on to the app. See src/account.ts.
 */
import { AccountError, MIN_PASSWORD, account, recover, signIn, signUp, validEmail } from '../account';
import { storage } from '../storage';
import { ICONS } from '../ui/icons';
import { h, svgIcon } from '../ui/dom';

export type SignInView = 'signin' | 'signup' | 'recover';

/** Set once this browser has signed in, so Open Kerf offers Sign in rather than Create account. */
const BEEN_HERE = 'kerf.signedInBefore';

/** The view Open Kerf starts on: create an account, unless this browser has signed in before. */
export const firstView = (): SignInView => (storage.get(BEEN_HERE) ? 'signin' : 'signup');

/**
 * Where to go after signing in, as a path relative to the home page. Only addresses inside
 * the app are allowed, so a link cannot send someone to another site after they sign in.
 */
export function safeNext(raw: string | null | undefined, here: string): string {
  const fallback = 'app/';
  if (!raw) return fallback;
  try {
    const home = new URL('./', here);
    const to = new URL(raw, home);
    const app = new URL('app/', home);
    if (to.origin !== home.origin || !to.pathname.startsWith(app.pathname)) return fallback;
    return to.pathname.slice(home.pathname.length) + to.search + to.hash;
  } catch {
    return fallback;
  }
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
  const btn = h('button', { class: 'btn primary', type: 'submit' }, label);
  return {
    btn,
    async run(task: () => Promise<void>) {
      btn.disabled = true;
      btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), working);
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
  const el = h('p', { class: 'signin-error', role: 'alert' });
  return {
    el,
    show(e: unknown) {
      el.replaceChildren(svgIcon(ICONS.alert, 16), e instanceof AccountError ? e.message : 'Something went wrong. Try again.');
    },
    clear() { el.replaceChildren(); },
  };
}

/**
 * Opens the sign-in box over the page. `next` is where to go once signed in (from
 * safeNext). It can be closed until an account is created; then the recovery code has to
 * be saved first.
 */
export function openSignIn(opts: { view?: SignInView; next: string }) {
  document.querySelector<HTMLDialogElement>('dialog.signin')?.close();
  let lastEmail = '';
  let locked = false;
  const card = h('div', { class: 'signin-body' });
  const close = h('button', { class: 'signin-close', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, svgIcon(ICONS.close, 20));
  const dlg = h('dialog', {
    class: 'signin', 'aria-labelledby': 'signin-title',
    oncancel: (e: Event) => { if (locked) e.preventDefault(); },
    onclose: () => dlg.remove(),
  },
  close, card,
  h('p', { class: 'signin-foot' }, 'Your designs are saved in your browser. Your account holds your email, your name if you give one, and how much of the free assistant you used today.'));

  const go = () => {
    storage.set(BEEN_HERE, '1');
    location.href = opts.next;
  };

  function render(view: SignInView) {
    card.replaceChildren(view === 'signin' ? signInView() : view === 'signup' ? signUpView() : recoverView());
    (card.querySelector('input') as HTMLInputElement | null)?.focus();
  }

  const link = (label: string, onclick: () => void) => h('button', { class: 'link-btn', type: 'button', onclick }, label);
  const title = (text: string) => h('h2', { id: 'signin-title' }, text);

  function signInView() {
    const email = textField('signin-email', 'Email', 'email', 'username');
    email.input.value = lastEmail;
    const pw = passwordField('signin-password', 'Password', 'current-password');
    const err = errorLine();
    const submit = busyButton('Sign in', 'Signing in…');
    return h('form', {
      class: 'signin-form', novalidate: true,
      onsubmit: (e: SubmitEvent) => {
        e.preventDefault();
        err.clear();
        lastEmail = email.input.value;
        if (!validEmail(email.input.value)) return err.show(new AccountError('Enter the email address you signed up with.', 'input'));
        if (!pw.input.value) return err.show(new AccountError('Enter your password.', 'input'));
        void submit.run(async () => {
          try {
            await signIn(email.input.value, pw.input.value);
            go();
          } catch (x) {
            err.show(x);
            pw.input.select();
          }
        });
      },
    },
    title('Sign in to Kerf'),
    email.field, pw.field, err.el, submit.btn,
    h('p', { class: 'signin-alt' }, link('Forgot your password?', () => render('recover'))),
    h('div', { class: 'signin-switch' }, h('span', {}, 'New to Kerf?'), link('Create an account', () => { lastEmail = email.input.value; render('signup'); })));
  }

  function signUpView() {
    const name = textField('signin-name', 'Name', 'text', 'name', false, 'Optional. Shown only to you.');
    const email = textField('signin-email', 'Email', 'email', 'username');
    email.input.value = lastEmail;
    const pw = passwordField('signin-password', 'Password', 'new-password', `At least ${MIN_PASSWORD} characters.`);
    const err = errorLine();
    const submit = busyButton('Create account', 'Creating your account…');
    return h('form', {
      class: 'signin-form', novalidate: true,
      onsubmit: (e: SubmitEvent) => {
        e.preventDefault();
        err.clear();
        lastEmail = email.input.value;
        if (!validEmail(email.input.value)) return err.show(new AccountError('Enter a valid email address.', 'input'));
        if (pw.input.value.length < MIN_PASSWORD) return err.show(new AccountError(`Use a password of at least ${MIN_PASSWORD} characters.`, 'input'));
        void submit.run(async () => {
          try {
            const code = await signUp(email.input.value, pw.input.value, name.input.value);
            showCode(code, 'Your account is ready.');
          } catch (x) {
            err.show(x);
          }
        });
      },
    },
    title('Create your Kerf account'),
    h('p', { class: 'signin-lead' }, 'Kerf is free. You need an account to open it.'),
    name.field, email.field, pw.field, err.el, submit.btn,
    h('div', { class: 'signin-switch' }, h('span', {}, 'Already have an account?'), link('Sign in', () => { lastEmail = email.input.value; render('signin'); })));
  }

  function recoverView() {
    const email = textField('signin-email', 'Email', 'email', 'username');
    email.input.value = lastEmail;
    const code = textField('signin-code', 'Recovery code', 'text', 'off', true, 'The code you saved when you created your account, like ABCDE-FGHJK-LMNPQ-RSTUV.');
    const pw = passwordField('signin-password', 'New password', 'new-password', `At least ${MIN_PASSWORD} characters.`);
    const err = errorLine();
    const submit = busyButton('Set new password', 'Setting your password…');
    return h('form', {
      class: 'signin-form', novalidate: true,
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
            showCode(next, 'Your password is changed, and you are signed out on other devices. Your old recovery code no longer works.');
          } catch (x) {
            err.show(x);
          }
        });
      },
    },
    title('Set a new password'),
    h('p', { class: 'signin-lead' }, 'Kerf does not send emails, so passwords are reset with the recovery code you saved when you created your account.'),
    email.field, code.field, pw.field, err.el, submit.btn,
    h('p', { class: 'signin-alt muted' }, 'Lost the code as well? Then the password cannot be reset. Create a new account; designs in this browser are not affected.'),
    h('div', { class: 'signin-switch' }, link('Back to sign in', () => render('signin'))));
  }

  /** The new recovery code. The box stays open until the person says they have saved it. */
  function showCode(code: string, lead: string) {
    locked = true;
    close.hidden = true;
    const saved = h('input', { type: 'checkbox', id: 'signin-saved' });
    const next = h('button', { class: 'btn primary', type: 'button', disabled: true, onclick: go }, 'Continue to Kerf');
    saved.addEventListener('change', () => { next.disabled = !saved.checked; });
    const copy = h('button', {
      class: 'btn quiet', type: 'button',
      onclick: async () => {
        try {
          await navigator.clipboard.writeText(code);
          copy.replaceChildren(svgIcon(ICONS.copy, 16), 'Copied');
        } catch {
          copy.replaceChildren(svgIcon(ICONS.copy, 16), 'Select the code to copy it');
        }
      },
    }, svgIcon(ICONS.copy, 16), 'Copy');
    card.replaceChildren(h('div', { class: 'signin-form' },
      title('Save your recovery code'),
      h('p', { class: 'signin-lead' }, `${lead} If you forget your password, this code is the only way to set a new one. It is shown only this once.`),
      h('div', { class: 'recovery-code', 'aria-label': 'Recovery code' }, code),
      h('div', { class: 'signin-row' },
        copy,
        h('button', {
          class: 'btn quiet', type: 'button',
          onclick: () => {
            const url = URL.createObjectURL(new Blob([`Kerf recovery code for ${account()?.email ?? 'your account'}\n\n${code}\n\nUse it on the Kerf sign-in screen (Forgot your password?) to set a new password.\n`], { type: 'text/plain' }));
            const a = h('a', { href: url, download: 'kerf-recovery-code.txt' });
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          },
        }, svgIcon(ICONS.download, 16), 'Download as a file')),
      h('label', { class: 'check', for: 'signin-saved' }, saved, 'I have saved my recovery code somewhere safe'),
      next));
    saved.focus();
  }

  document.body.append(dlg);
  dlg.showModal();
  render(opts.view ?? firstView());
}
