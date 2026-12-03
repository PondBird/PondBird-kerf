import type { App } from '../app';
import { MODELS } from '../ai/agent';
import { CONSOLE_BILLING_URL, CONSOLE_KEYS_URL, testKey } from '../ai/keycheck';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';

let uid = 0;

export function modelLabel(id: string): string {
  return MODELS.find((m) => m.id === id)?.label ?? id;
}

/** Shows the end of a key so people can tell which one is saved without revealing it. */
export function maskKey(key: string): string {
  return key ? `sk-ant-…${key.slice(-4)}` : '';
}

/** A link that opens outside the app. */
export function extLink(href: string, text: string, cls = 'ext') {
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: cls }, text, svgIcon(ICONS.external, 13));
}

/**
 * Step-by-step setup of a person's own Anthropic API key: where to get one, then
 * paste, test and save. Used in the assistant panel and in Settings.
 */
export function keySetup(app: App, onSaved: () => void): HTMLElement {
  const id = `key-${++uid}`;
  const input = h('input', {
    id, type: 'password', autocomplete: 'off', spellcheck: false, placeholder: 'sk-ant-api…',
    'aria-describedby': `${id}-status`,
  });
  const status = h('p', { class: 'key-status', id: `${id}-status`, role: 'status', 'aria-live': 'polite' });
  const save = h('button', { class: 'btn primary', type: 'button' }, 'Test and save');
  let busy = false;

  async function run() {
    if (busy) return;
    busy = true;
    save.disabled = true;
    status.className = 'key-status pending';
    status.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Checking the key with Anthropic…');
    const model = app.settings.model;
    const r = await testKey(input.value, model, modelLabel(model));
    busy = false;
    save.disabled = false;
    if (!r.ok) {
      status.className = 'key-status bad';
      status.replaceChildren(svgIcon(ICONS.alert, 15), r.message);
      input.focus();
      return;
    }
    const stored = app.saveSettings({ ...app.settings, apiKey: input.value.trim() });
    status.className = 'key-status good';
    status.replaceChildren(svgIcon(ICONS.check, 15), r.message);
    toast(stored ? 'Key saved in this browser.' : 'Key works, but this browser blocks storage, so you will need to paste it again next visit.');
    onSaved();
  }
  save.addEventListener('click', run);
  // preventDefault stops Enter from also submitting a surrounding form (the Settings dialog)
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });

  return h('div', { class: 'key-setup' },
    h('ol', { class: 'key-steps' },
      h('li', {},
        h('strong', {}, 'Open the Claude Console and sign in.'),
        ' New accounts are free to create. ',
        extLink(CONSOLE_KEYS_URL, 'Open API keys page', 'btn small ext-btn')),
      h('li', {},
        h('strong', {}, 'Add credit if your account is new.'),
        ' Anthropic bills your account for what the assistant uses. ',
        extLink(CONSOLE_BILLING_URL, 'Billing')),
      h('li', {},
        h('strong', {}, 'Create a key.'),
        ' Choose Create key, name it "Kerf", and copy it. It starts with sk-ant-.'),
      h('li', {},
        h('label', { for: id }, h('strong', {}, 'Paste it here.')),
        h('div', { class: 'key-row' }, input, save),
        status)),
    h('p', { class: 'key-privacy' }, svgIcon(ICONS.lock, 14),
      h('span', {}, 'Your key stays in this browser only and is sent straight to Anthropic. No Kerf server ever sees it. Everyone who uses Kerf sets up their own.')));
}
