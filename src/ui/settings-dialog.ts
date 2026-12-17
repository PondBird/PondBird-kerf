import type { App } from '../app';
import { BACKEND } from '@backend';
import { ICONS } from './icons';
import { h, svgIcon, toast } from './dom';

export function openSettings(app: App, onSaved: () => void) {
  const s = app.settings;
  const assistant = BACKEND.settingsFields(app, onSaved);
  const snapMove = h('input', { id: 'set-snap', type: 'number', min: '0', step: '0.5', value: String(s.snapMove) });
  const snapAngle = h('input', { id: 'set-angle', type: 'number', min: '0', step: '5', value: String(s.snapAngle) });
  const autoConnect = h('input', { id: 'set-autoconnect', type: 'checkbox', checked: s.autoConnect });
  const dlg = h('dialog', { class: 'dialog settings', 'aria-labelledby': 'set-title', onclose: () => dlg.remove() },
    h('form', {
      method: 'dialog',
      onsubmit: (e: SubmitEvent) => {
        if ((e.submitter as HTMLButtonElement | null)?.value !== 'save') return;
        app.saveSettings({
          ...app.settings,
          ...assistant.read(),
          snapMove: Math.max(0, Number(snapMove.value) || 0),
          snapAngle: Math.max(0, Number(snapAngle.value) || 0),
          autoConnect: autoConnect.checked,
        });
        toast('Settings saved.');
        onSaved();
      },
    },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'set-title' }, 'Settings'),
      h('button', { class: 'icon-btn', type: 'submit', value: 'cancel', 'aria-label': 'Close' }, svgIcon(ICONS.close, 16))),
    assistant.fieldsets,
    h('fieldset', {}, h('legend', {}, 'Move and rotate'),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' }, h('label', { for: 'set-snap' }, 'Move snap (mm)'), snapMove),
        h('div', { class: 'field' }, h('label', { for: 'set-angle' }, 'Rotate snap (°)'), snapAngle)),
      h('p', { class: 'hint' }, '0 turns snapping off.'),
      h('label', { class: 'check', for: 'set-autoconnect' }, autoConnect, 'Offer to attach a part you move close to where it goes: an Attach button meshes gears, or puts a gear on a shaft or a pin in a hole')),
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn', type: 'submit', value: 'cancel' }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit', value: 'save' }, 'Save settings'))));
  document.body.append(dlg);
  dlg.showModal();
}
