import type { App } from '../app';
import type { EnvironmentId } from '../core/types';
import { ENVIRONMENTS } from '../physics/environments';
import { h } from './dom';

/** A small picture of each place, 64 × 40. */
const PICTURES: Record<EnvironmentId, string> = {
  grid: '<path fill="#f3f6fa" d="M0 0h64v40H0z"/><path stroke="#b9c6d6" fill="none" d="M0 19h64M0 24h64M0 31h64M32 14v26M26 14 8 40M38 14l18 26M21 14-8 34M43 14l29 20M0 15.5h64"/>',
  water: '<path fill="#a9cbe0" d="M0 0h64v40H0z"/><path fill="#e6eff3" d="M0 11h64v8H0z"/><path fill="#2f7690" d="M0 18h64v22H0z"/><path fill="none" stroke="#9fd0dc" stroke-width="1.5" stroke-linecap="round" d="M5 24q4-3 8 0t8 0M34 22q4-3 8 0t8 0M16 31q5-4 10 0t10 0M43 33q5-4 10 0t10 0"/>',
  road: '<path fill="#a7c8df" d="M0 0h64v40H0z"/><path fill="#7f9c5f" d="M0 16h64v24H0z"/><path fill="#5d6064" d="M28 16h8l18 24H10z"/><path fill="#fff" d="M31.5 18h1l.5 4h-2zM31 25h2l.6 5h-3.2zM30.2 33h3.6l.8 7h-5.2z"/>',
  house: '<path fill="#e9e4da" d="M0 0h64v40H0z"/><path fill="#c79a68" d="M0 27h64v13H0z"/><path fill="#bfe0f2" stroke="#fff" stroke-width="2" d="M40 6h15v12H40z"/><path fill="#5d7687" d="M7 15h26v9H7z"/><path fill="#6c8798" d="M4 20h5v11H4zM31 20h5v11h-5zM9 23h22v6H9z"/>',
  hills: '<path fill="#a9cbdf" d="M0 0h64v40H0z"/><path fill="#a3bd84" d="M0 24q14-14 30-3t34-6v25H0z"/><path fill="#7f9e5a" d="M0 32q18-13 34-2t30-3v13H0z"/>',
  ice: '<path fill="#c9dce6" d="M0 0h64v40H0z"/><path fill="#e9f3f7" d="M0 15h64v25H0z"/><path fill="none" stroke="#9fc3d3" stroke-width="1.2" d="M6 40l12-13 14 3 9-9 23 2M18 27l-7-8M32 30l5 10M41 21l-3-6"/>',
  moon: '<path fill="#07080c" d="M0 0h64v40H0z"/><path fill="#a3a19c" d="M0 26q32-11 64 0v14H0z"/><g fill="#7f7d79"><ellipse cx="18" cy="31" rx="7" ry="2.5"/><ellipse cx="44" cy="27" rx="4" ry="1.4"/><ellipse cx="51" cy="35" rx="6" ry="2.2"/></g><g fill="#fff"><circle cx="9" cy="8" r=".8"/><circle cx="24" cy="14" r=".6"/><circle cx="39" cy="6" r=".9"/><circle cx="56" cy="12" r=".7"/></g>',
  mars: '<path fill="#d8ac83" d="M0 0h64v40H0z"/><path fill="#c98a5f" d="M0 22l12-6 10 4 13-9 12 8 17-4v25H0z"/><path fill="#b0663f" d="M0 28q20-7 36-1t28-2v15H0z"/><path fill="#8f4f30" d="M10 33h5l1 3H8zM42 31h4l1 2h-6z"/>',
};

function picture(id: EnvironmentId): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 64 40" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${PICTURES[id]}</svg>`;
  return t.content.firstElementChild as SVGSVGElement;
}

/** Where a design is tried out, chosen by its picture. */
export function placePicker(app: App): HTMLElement {
  const now = app.store.doc.physics?.environment ?? 'grid';
  const group = h('div', { class: 'places', role: 'radiogroup', 'aria-labelledby': 'ph-place' });
  const pick = (id: EnvironmentId) => { if (id !== now) app.setEnvironment(id); };
  ENVIRONMENTS.forEach((e, i) => {
    const b = h('button', {
      class: 'place', id: `ph-place-${e.id}`, type: 'button', role: 'radio', 'aria-checked': String(e.id === now), tabindex: e.id === now ? '0' : '-1', title: e.about,
      // picked with the mouse, the arrow keys are for driving again
      onclick: (k: MouseEvent) => { if (k.detail) (k.currentTarget as HTMLElement).blur(); pick(e.id); },
    }, picture(e.id), h('span', {}, e.name));
    // the arrow keys go through the pictures, as in any set of choices
    b.addEventListener('keydown', (k) => {
      const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 } as Record<string, number>)[k.key];
      if (!step) return;
      k.preventDefault(); k.stopPropagation();
      const next = ENVIRONMENTS[(i + step + ENVIRONMENTS.length) % ENVIRONMENTS.length].id;
      document.getElementById(`ph-place-${next}`)?.focus();
      pick(next);
    });
    group.append(b);
  });
  const about = ENVIRONMENTS.find((e) => e.id === now)!.about;
  return h('div', { class: 'field' }, h('span', { class: 'field-label', id: 'ph-place' }, 'Where it is'), group, h('p', { class: 'muted small place-about' }, `${about}.`));
}
