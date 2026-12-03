import type { App } from '../app';
import { MODELS, type Effort } from '../ai/agent';
import { testKey } from '../ai/keycheck';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';
import { keySetup, maskKey, modelLabel } from './keysetup';

export function openSettings(app: App, onSaved: () => void) {
  const s = app.settings;
  const model = h('select', { id: 'set-model' }, MODELS.map((m) => h('option', { value: m.id, selected: m.id === s.model }, `${m.label}: ${m.note}`)));
  const effort = h('select', { id: 'set-effort' },
    ([['low', 'Low: quickest replies'], ['medium', 'Medium: balanced (default)'], ['high', 'High: more careful'], ['xhigh', 'Extra high: most thorough']] as [Effort, string][])
      .map(([v, l]) => h('option', { value: v, selected: v === s.effort }, l)));
  const snapMove = h('input', { id: 'set-snap', type: 'number', min: '0', step: '0.5', value: String(s.snapMove) });
  const snapAngle = h('input', { id: 'set-angle', type: 'number', min: '0', step: '5', value: String(s.snapAngle) });

  // The key is saved as soon as it passes the test, separately from the other settings.
  const keyBox = h('div', { class: 'key-box' });
  function renderKey(replacing = false) {
    const key = app.settings.apiKey;
    if (!key || replacing) {
      keyBox.replaceChildren(keySetup(app, () => { renderKey(); onSaved(); }));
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
              onSaved();
            },
          }, 'Remove'))),
      status);
  }
  renderKey();

  const dlg = h('dialog', { class: 'dialog settings', 'aria-labelledby': 'set-title', onclose: () => dlg.remove() },
    h('form', {
      method: 'dialog',
      onsubmit: (e: SubmitEvent) => {
        if ((e.submitter as HTMLButtonElement | null)?.value !== 'save') return;
        app.saveSettings({
          ...app.settings,
          model: model.value,
          effort: effort.value as Effort,
          snapMove: Math.max(0, Number(snapMove.value) || 0),
          snapAngle: Math.max(0, Number(snapAngle.value) || 0),
        });
        toast('Settings saved.');
        onSaved();
      },
    },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'set-title' }, 'Settings'),
      h('button', { class: 'icon-btn', type: 'submit', value: 'cancel', 'aria-label': 'Close' }, svgIcon(ICONS.close, 16))),
    h('fieldset', {}, h('legend', {}, 'Your Anthropic API key'), keyBox),
    h('fieldset', {}, h('legend', {}, 'Assistant'),
      h('div', { class: 'field wide' }, h('label', { for: 'set-model' }, 'Model'), model),
      h('div', { class: 'field wide' }, h('label', { for: 'set-effort' }, 'Effort'), effort,
        h('p', { class: 'hint' }, 'Higher effort plans and checks more before replying, and uses more tokens.'))),
    h('fieldset', {}, h('legend', {}, 'Move and rotate'),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { for: 'set-snap' }, 'Move snap (mm)'), snapMove),
        h('div', { class: 'field' }, h('label', { for: 'set-angle' }, 'Rotate snap (°)'), snapAngle)),
      h('p', { class: 'hint' }, '0 turns snapping off.')),
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn', type: 'submit', value: 'cancel' }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit', value: 'save' }, 'Save settings'))));
  document.body.append(dlg);
  dlg.showModal();
}
