/**
 * Sign in and create an account, over the home page. When Kerf accounts are on, Open Kerf
 * (and the template cards) open this for anyone not signed in, and the app sends people
 * here when they arrive signed out. Once signed in they go on to the app. See src/account.ts.
 */
import {
  AccountError, MIN_PASSWORD, account, forgotPassword, recover, resetLinkEmail, resetPassword, serverConfig, signIn, signUp, validEmail,
} from '../account';
import { storage } from '../storage';
import { ICONS } from '../ui/icons';
import { h, svgIcon } from '../ui/dom';

export type SignInView = 'signin' | 'signup' | 'recover' | 'forgot' | 'reset';

/** The token of an emailed reset link (#reset=…), or null. */
export function resetTokenIn(hash: string): string | null {
  const m = /^#reset=([A-Za-z0-9_-]{20,100})$/.exec(hash);
  return m ? m[1] : null;
}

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
 * safeNext). It can be closed until an account is created; then, when Kerf cannot send
 * emails, the recovery code has to be saved first. `resetToken` is an emailed link's.
 */
export function openSignIn(opts: { view?: SignInView; next: string; resetToken?: string }) {
  document.querySelector<HTMLDialogElement>('dialog.signin')?.close();
  let lastEmail = '';
  let locked = false;
  // whether the server sends emails to reset a password; asked once, in the background
  let emails = false;
  const asked = serverConfig().then((c) => { emails = !!c?.email; return emails; });
  const card = h('div', { class: 'signin-body' });
  const close = h('button', { class: 'signin-close', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, svgIcon(ICONS.close, 20));
  const dlg = h('dialog', {
    class: 'signin', 'aria-labelledby': 'signin-title',
    oncancel: (e: Event) => { if (locked) e.preventDefault(); },
    onclose: () => dlg.remove(),
  },
  close, card,
  h('p', { class: 'signin-foot' }, 'Your designs are saved to your account, so they open on any device where you sign in. Your account also holds your email, your name if you give one, and how much of the free assistant you used today.'));

  const go = () => {
    storage.set(BEEN_HERE, '1');
    location.href = opts.next;
  };

  function render(view: SignInView) {
    card.replaceChildren(
      view === 'signin' ? signInView()
        : view === 'signup' ? signUpView()
          : view === 'forgot' ? forgotView()
            : view === 'reset' && opts.resetToken ? resetView(opts.resetToken)
              : recoverView());
    (card.querySelector('input:not([hidden])') as HTMLInputElement | null)?.focus();
  }

  /** Forgot your password: an emailed link when Kerf sends emails, otherwise the recovery code. */
  const forgot = async () => render((await asked) ? 'forgot' : 'recover');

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
    h('p', { class: 'signin-alt' }, link('Forgot your password?', () => { lastEmail = email.input.value; void forgot(); })),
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
            // with emailed reset links there is nothing to save
            if (await asked) go();
            else showCode(code, 'Your account is ready.');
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
    h('p', { class: 'signin-lead' }, emails
      ? 'Use the recovery code you saved when you created your account.'
      : 'Kerf cannot send emails yet, so passwords are reset with the recovery code you saved when you created your account.'),
    email.field, code.field, pw.field, err.el, submit.btn,
    emails
      ? h('p', { class: 'signin-alt' }, link('Email me a link instead', () => { lastEmail = email.input.value; render('forgot'); }))
      : h('p', { class: 'signin-alt muted' }, 'Lost the code as well? Then the password cannot be reset, and you will need to create a new account.'),
    h('div', { class: 'signin-switch' }, link('Back to sign in', () => render('signin'))));
  }

  /** Asks for an email with a link to set a new password. */
  function forgotView() {
    const email = textField('signin-email', 'Email', 'email', 'username');
    email.input.value = lastEmail;
    const err = errorLine();
    const submit = busyButton('Email me a link', 'Sending…');
    return h('form', {
      class: 'signin-form', novalidate: true,
      onsubmit: (e: SubmitEvent) => {
        e.preventDefault();
        err.clear();
        lastEmail = email.input.value;
        if (!validEmail(email.input.value)) return err.show(new AccountError('Enter the email address you signed up with.', 'input'));
        void submit.run(async () => {
          try {
            // the link opens the home page, which opens this box on the new-password step
            await forgotPassword(email.input.value, new URL('./', location.href).href);
            card.replaceChildren(sentView(email.input.value.trim()));
          } catch (x) {
            if (x instanceof AccountError && x.code === 'kerf_no_email') {
              emails = false;
              render('recover');
            } else {
              err.show(x);
            }
          }
        });
      },
    },
    title('Reset your password'),
    h('p', { class: 'signin-lead' }, 'Enter the email you signed up with, and Kerf will send you a link to set a new password.'),
    email.field, err.el, submit.btn,
    h('p', { class: 'signin-alt' }, link('Use a recovery code instead', () => { lastEmail = email.input.value; render('recover'); })),
    h('div', { class: 'signin-switch' }, link('Back to sign in', () => render('signin'))));
  }

  function sentView(to: string) {
    const back = h('button', { class: 'btn primary', type: 'button', onclick: () => render('signin') }, 'Back to sign in');
    queueMicrotask(() => back.focus());
    return h('div', { class: 'signin-form', role: 'status' },
      title('Check your email'),
      h('p', { class: 'signin-lead' }, 'If there is a Kerf account for ', h('strong', {}, to), ', an email with a link to set a new password is on its way. The link works for an hour.'),
      h('p', { class: 'signin-alt muted' }, 'Nothing after a few minutes? Check your spam folder, and that the address is the one you signed up with.'),
      back,
      h('div', { class: 'signin-switch' }, link('Send another link', () => render('forgot'))));
  }

  /** Opened from an emailed link: checks the link, then asks for the new password. */
  function resetView(resetToken: string) {
    const box = h('div', { class: 'signin-form', 'aria-busy': 'true' },
      title('Set a new password'),
      h('p', { class: 'signin-lead' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Checking your link…'));
    const ask = (email: string) => {
      lastEmail = email;
      // a username field lets password managers save the new password against the account
      const user = h('input', { type: 'email', autocomplete: 'username', value: email, readonly: true, hidden: true, tabindex: -1 });
      const pw = passwordField('signin-password', 'New password', 'new-password', `At least ${MIN_PASSWORD} characters.`);
      const err = errorLine();
      const submit = busyButton('Set new password', 'Setting your password…');
      box.replaceWith(h('form', {
        class: 'signin-form', novalidate: true,
        onsubmit: (e: SubmitEvent) => {
          e.preventDefault();
          err.clear();
          if (pw.input.value.length < MIN_PASSWORD) return err.show(new AccountError(`Use a password of at least ${MIN_PASSWORD} characters.`, 'input'));
          void submit.run(async () => {
            try {
              await resetPassword(resetToken, email, pw.input.value);
              go();
            } catch (x) {
              if (x instanceof AccountError && x.code === 'kerf_link_expired') failed(x);
              else err.show(x);
            }
          });
        },
      },
      title('Set a new password'),
      h('p', { class: 'signin-lead' }, 'For ', h('strong', {}, email), '. Setting it signs you in here and out on your other devices.'),
      user, pw.field, err.el, submit.btn));
      pw.input.focus();
    };
    const failed = (x: unknown) => {
      const expired = x instanceof AccountError && x.code === 'kerf_link_expired';
      const again = h('button', { class: 'btn primary', type: 'button', onclick: () => (expired ? render('forgot') : check()) }, expired ? 'Send a new link' : 'Try again');
      card.replaceChildren(h('div', { class: 'signin-form' },
        title(expired ? 'This link no longer works' : 'Could not check your link'),
        h('p', { class: 'signin-lead' }, expired
          ? 'Links to set a new password work once, for an hour. Ask for a new one.'
          : x instanceof AccountError ? x.message : 'Something went wrong. Try again.'),
        again,
        h('div', { class: 'signin-switch' }, link('Back to sign in', () => render('signin')))));
      again.focus();
    };
    const check = () => {
      if (!box.isConnected) card.replaceChildren(box);
      resetLinkEmail(resetToken).then(ask, failed);
    };
    queueMicrotask(check);
    return box;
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
