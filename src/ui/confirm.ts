import { h } from './dom';

/** An in-page yes/no question. Resolves true only if the person chose the confirm button. */
export function confirmDialog(opts: { title: string; message: string; confirm: string; cancel?: string }): Promise<boolean> {
  return new Promise((resolve) => {
    let answer = false;
    const yes = h('button', { class: 'btn primary', type: 'submit', value: 'yes' }, opts.confirm);
    const dlg = h('dialog', {
      class: 'dialog confirm', 'aria-labelledby': 'confirm-title', 'aria-describedby': 'confirm-text',
      onclose: () => { dlg.remove(); resolve(answer); },
    },
    h('form', {
      method: 'dialog',
      onsubmit: (e: SubmitEvent) => { answer = (e.submitter as HTMLButtonElement | null)?.value === 'yes'; },
    },
    h('h2', { id: 'confirm-title' }, opts.title),
    h('p', { id: 'confirm-text' }, opts.message),
    h('div', { class: 'dialog-actions' },
      h('button', { class: 'btn', type: 'submit', value: 'no' }, opts.cancel ?? 'Cancel'),
      yes)));
    document.body.append(dlg);
    dlg.showModal();
    yes.focus();
  });
}
