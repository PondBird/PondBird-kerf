import type { App } from '../app';
import { MODELS, type Effort } from '../ai/agent';
import { h, toast } from './dom';

export function openSettings(app: App, onSaved: () => void) {
  const s = app.settings;
  const key = h('input', { id: 'set-key', type: 'password', value: s.apiKey, autocomplete: 'off', spellcheck: false, placeholder: 'sk-ant-…' });
  const show = h('button', {
    class: 'btn small ghost', type: 'button',
    onclick: () => { key.type = key.type === 'password' ? 'text' : 'password'; show.textContent = key.type === 'password' ? 'Show' : 'Hide'; },
  }, 'Show');
  const model = h('select', { id: 'set-model' }, MODELS.map((m) => h('option', { value: m.id, selected: m.id === s.model }, `${m.label}: ${m.note}`)));
  const effort = h('select', { id: 'set-effort' },
    ([['low', 'Low: quickest replies'], ['medium', 'Medium: balanced (default)'], ['high', 'High: more careful'], ['xhigh', 'Extra high: most thorough']] as [Effort, string][])
      .map(([v, l]) => h('option', { value: v, selected: v === s.effort }, l)));
  const snapMove = h('input', { id: 'set-snap', type: 'number', min: '0', step: '0.5', value: String(s.snapMove) });
  const snapAngle = h('input', { id: 'set-angle', type: 'number', min: '0', step: '5', value: String(s.snapAngle) });

  const dlg = h('dialog', { class: 'dialog settings', 'aria-labelledby': 'set-title', onclose: () => dlg.remove() },
    h('form', {
      method: 'dialog',
      onsubmit: (e: SubmitEvent) => {
        if ((e.submitter as HTMLButtonElement | null)?.value !== 'save') return;
        app.saveSettings({
          apiKey: key.value.trim(),
          model: model.value,
          effort: effort.value as Effort,
          snapMove: Math.max(0, Number(snapMove.value) || 0),
          snapAngle: Math.max(0, Number(snapAngle.value) || 0),
        });
        toast('Settings saved.');
        onSaved();
      },
    },
    h('h2', { id: 'set-title' }, 'Settings'),
    h('fieldset', {}, h('legend', {}, 'Assistant'),
      h('div', { class: 'field wide' }, h('label', { for: 'set-key' }, 'Anthropic API key'), h('div', { class: 'key-row' }, key, show),
        h('p', { class: 'hint' }, 'Stored only in this browser (local storage) and sent only to api.anthropic.com. Leave empty to remove it.')),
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
