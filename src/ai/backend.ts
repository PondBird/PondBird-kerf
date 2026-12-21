/**
 * The website build's assistant: Claude through the Anthropic API. With Kerf accounts on,
 * it runs through Kerf's server and comes with Kerf Pro; without them (local development,
 * or a copy of Kerf with no account server) it runs on each person's own API key. The
 * Claude build swaps this module for backend.claude.ts (see vite.config.ts), so the SDK is
 * left out of that build.
 */
import type { App } from '../app';
import type { Settings } from '../settings';
import { DesignAssistant, MODELS } from './agent';
import { CONSOLE_BILLING_URL, testKey } from './keycheck';
import type { ToolContext } from './tools';
import type { AssistantBackend, AssistantError, Effort } from './types';
import { extLink, keySetup, maskKey, modelLabel } from '../ui/keysetup';
import { ICONS } from '../ui/icons';
import { h, svgIcon, toast } from '../ui/dom';
import { ACCOUNTS, assistantAvailable, hasPro, onAccountChange, serverConfig, sharedAssistant, sharedModel } from '../account';
import { usageText } from '../ui/account-menu';
import { PRO_PRICE, buyPro, openPro } from '../ui/pro';

/** "Haiku 5.5" from "claude-haiku-5-5". */
const shortModel = (id: string) => (MODELS.find((m) => m.id === id)?.label ?? id).replace('Claude ', '');

/** Kerf inside Claude, where the assistant runs on the viewer's own Claude account. */
export const KERF_IN_CLAUDE_URL = 'https://claude.ai/artifact/JRBmHtc2Ac1oaJmGnAmHKz';

export function createBackend(ctx: ToolContext, settings: () => Settings): AssistantBackend {
  return new DesignAssistant(ctx, settings);
}

/** What a Kerf Pro account can choose, and how fast each uses the daily allowance. */
const PRO_MODEL_NOTES: Record<string, string> = {
  'claude-haiku-5-5': 'the most replies a day (default)',
  'claude-sonnet-5-5': 'more careful; uses the daily allowance about 20 times faster',
  'claude-opus-5-5': 'the most capable; uses the daily allowance about 40 times faster',
};

/** The model a Kerf Pro account's replies run on. */
export const proModelOf = (s: Settings) => (s.proModel in PRO_MODEL_NOTES ? s.proModel : 'claude-haiku-5-5');

export const BACKEND = {
  settingsTitle: ACCOUNTS ? 'Settings' : 'Settings and API key',
  intro: 'Ask for a part, a change, or a check. The assistant builds in the viewport, looks at the result, and can run a stress test.',

  /** The line under the message box. */
  composerNote(_app: App): string {
    if (ACCOUNTS) {
      if (!sharedAssistant()) return hasPro() ? 'The assistant is not available just now.' : 'The assistant comes with Kerf Pro.';
      return `${usageText() ?? (hasPro() ? 'Kerf Pro assistant, with a daily allowance.' : 'Free assistant, with a daily allowance.')} Every reply is one undo step.`;
    }
    return 'The assistant edits your design directly. Every reply is one undo step.';
  },

  /** Calls back when something the assistant panel shows may have changed (sign-in, allowance). */
  onChange(fn: () => void): void {
    onAccountChange(fn);
  },

  chipLabel(s: Settings): string {
    if (ACCOUNTS) {
      if (hasPro()) return `${shortModel(proModelOf(s))}, Pro`;
      return sharedAssistant() ? `${shortModel(sharedModel())}, free` : 'Kerf Pro';
    }
    return shortModel(s.model);
  },

  /** True when the assistant can take a message: Kerf Pro (or a free allowance) with accounts on, else the person's own key. */
  ready(app: App): boolean {
    return ACCOUNTS ? sharedAssistant() : !!app.settings.apiKey;
  },

  /** Shown in the chat panel until the assistant is ready. */
  setupCard(app: App, onReady: () => void): HTMLElement {
    if (ACCOUNTS) {
      void onReady;
      if (!assistantAvailable() && hasPro()) {
        // the server has no Anthropic key yet, or cannot be reached
        return h('div', { class: 'key-card' },
          h('h3', {}, 'The assistant is not switched on yet'),
          h('p', {}, 'Kerf\'s assistant is not available just now. Everything else in Kerf works as usual; try the assistant again later.'));
      }
      const buy = h('button', { class: 'btn primary', type: 'button', onclick: () => buyPro(buy) }, `Get Kerf Pro, ${PRO_PRICE}`);
      const more = h('button', { class: 'btn', type: 'button', onclick: () => openPro({ kind: 'assistant' }) }, 'What\'s included');
      const row = h('div', { class: 'btn-row' }, buy, more);
      const card = h('div', { class: 'key-card pro-card' },
        h('h3', {}, h('span', { class: 'pro-badge' }, 'Pro'), 'The assistant comes with Kerf Pro'),
        h('p', {}, 'Describe a part and Claude builds it in front of you, checks it, and can run the stress test. Kerf Pro also unlocks every component and the designs gallery.'),
        row);
      void serverConfig().then((cfg) => {
        if (cfg?.pro) return;
        buy.remove();
        row.before(h('p', { class: 'muted small' }, 'Kerf Pro is not on sale yet. Check back soon.'));
      });
      return card;
    }
    return h('div', { class: 'key-card' },
      h('h3', {}, 'Set up the assistant'),
      h('p', {}, 'The assistant is Claude, working directly on your design. It runs on your own Anthropic API key, and setup takes about two minutes.'),
      keySetup(app, onReady),
      h('div', { class: 'key-alt' },
        h('p', {}, h('strong', {}, 'No API key? '), 'Open Kerf in Claude instead. There the assistant uses your Claude account and plan: no key, no separate bill. Save your design to a file first (File, Save to file) and open it there.'),
        extLink(KERF_IN_CLAUDE_URL, 'Open Kerf in Claude', 'btn small ext-btn')));
  },

  /** A control shown with an error, such as a link to fix it. */
  errorAction(err: AssistantError, openSettings: () => void): HTMLElement | null {
    if (ACCOUNTS) {
      const upsell = err.code === 'kerf_pro_required' || ((err.code === 'kerf_user_limit' || err.code === 'kerf_daily_limit') && !hasPro());
      return upsell ? h('button', { class: 'btn small', type: 'button', onclick: () => openPro({ kind: 'assistant' }) }, 'Get Kerf Pro') : null;
    }
    if (err.code === 'kerf_signin') return null;
    if (err.kind === 'auth') return h('button', { class: 'btn small', type: 'button', onclick: openSettings }, 'Open settings');
    if (err.kind === 'billing') return extLink(CONSOLE_BILLING_URL, 'Open Billing', 'btn small ext-btn');
    return null;
  },

  /** The assistant's part of the Settings dialog, and how to read it back on save. */
  settingsFields(app: App, onChanged: () => void): { fieldsets: HTMLElement[]; read(): Partial<Settings> } {
    const s = app.settings;
    if (ACCOUNTS) return accountSettings(app);
    const model = h('select', { id: 'set-model' }, MODELS.map((m) => h('option', { value: m.id, selected: m.id === s.model }, `${m.label}: ${m.note}`)));
    const effort = h('select', { id: 'set-effort' },
      ([['low', 'Low: quickest replies'], ['medium', 'Medium: balanced (default)'], ['high', 'High: more careful'], ['xhigh', 'Extra high: most thorough']] as [Effort, string][])
        .map(([v, l]) => h('option', { value: v, selected: v === s.effort }, l)));

    // The key is saved as soon as it passes the test, separately from the other settings.
    const keyBox = h('div', { class: 'key-box' });
    function renderKey(replacing = false) {
      const key = app.settings.apiKey;
      if (!key || replacing) {
        keyBox.replaceChildren(keySetup(app, () => { renderKey(); onChanged(); }));
        return;
      }
      const status = h('p', { class: 'key-status', role: 'status', 'aria-live': 'polite' });
      const test = h('button', {
        class: 'btn small', type: 'button',
        onclick: async () => {
          test.disabled = true;
          status.className = 'key-status pending';
          status.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Checking…');
          const r = await testKey(app.settings.apiKey, model.value, modelLabel(model.value));
          test.disabled = false;
          status.className = `key-status ${r.ok ? 'good' : 'bad'}`;
          status.replaceChildren(svgIcon(r.ok ? ICONS.check : ICONS.alert, 15), r.message);
        },
      }, 'Test key');
      keyBox.replaceChildren(
        h('div', { class: 'key-saved' },
          svgIcon(ICONS.lock, 16),
          h('span', { class: 'key-mask' }, maskKey(key)),
          h('span', { class: 'muted small' }, 'saved in this browser'),
          h('div', { class: 'btn-row' },
            test,
            h('button', { class: 'btn small', type: 'button', onclick: () => renderKey(true) }, 'Replace'),
            h('button', {
              class: 'btn small danger', type: 'button',
              onclick: () => {
                app.saveSettings({ ...app.settings, apiKey: '' });
                toast('Key removed from this browser.');
                renderKey();
                onChanged();
              },
            }, 'Remove'))),
        status);
    }
    renderKey();

    return {
      fieldsets: [
        h('fieldset', {}, h('legend', {}, ACCOUNTS ? 'Your own Anthropic API key (optional)' : 'Your Anthropic API key'),
          ACCOUNTS ? h('p', { class: 'hint' }, `Without one, the assistant runs on ${shortModel(sharedModel())} with your account's free daily allowance. With your own key there is no daily limit, you choose the model, and Anthropic bills your account.`) : null,
          keyBox),
        h('fieldset', {}, h('legend', {}, ACCOUNTS ? 'Assistant with your own key' : 'Assistant'),
          h('div', { class: 'field wide' }, h('label', { for: 'set-model' }, 'Model'), model),
          h('div', { class: 'field wide' }, h('label', { for: 'set-effort' }, 'Effort'), effort,
            h('p', { class: 'hint' }, 'Higher effort plans and checks more before replying, and uses more tokens.'))),
      ],
      read: () => ({ model: model.value, effort: effort.value as Effort }),
    };
  },
};

/** The assistant's settings with Kerf accounts: the model and effort for Kerf Pro, or what Pro adds. */
function accountSettings(app: App): { fieldsets: HTMLElement[]; read(): Partial<Settings> } {
  const s = app.settings;
  if (!hasPro()) {
    return {
      fieldsets: [h('fieldset', {}, h('legend', {}, 'Assistant'),
        h('p', { class: 'hint' }, 'The design assistant comes with Kerf Pro, with every component and the designs gallery.'),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', onclick: () => openPro({ kind: 'assistant' }) }, 'See Kerf Pro')))],
      read: () => ({}),
    };
  }
  const current = proModelOf(s);
  const model = h('select', { id: 'set-model' }, MODELS.filter((m) => m.id in PRO_MODEL_NOTES)
    .map((m) => h('option', { value: m.id, selected: m.id === current }, `${m.label}: ${PRO_MODEL_NOTES[m.id]}`)));
  const effort = h('select', { id: 'set-effort' },
    ([['low', 'Low: quickest replies'], ['medium', 'Medium: balanced (default)'], ['high', 'High: more careful'], ['xhigh', 'Extra high: most thorough']] as [Effort, string][])
      .map(([v, l]) => h('option', { value: v, selected: v === s.effort }, l)));
  return {
    fieldsets: [h('fieldset', {}, h('legend', {}, 'Assistant (Kerf Pro)'),
      h('div', { class: 'field wide' }, h('label', { for: 'set-model' }, 'Model'), model,
        h('p', { class: 'hint' }, 'Every model draws on the same daily allowance; it starts again at midnight UTC.')),
      h('div', { class: 'field wide' }, h('label', { for: 'set-effort' }, 'Effort'), effort,
        h('p', { class: 'hint' }, 'Higher effort plans and checks more before replying, and uses more of the allowance.')))],
    read: () => ({ proModel: model.value, effort: effort.value as Effort }),
  };
}
