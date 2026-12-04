/**
 * The toolbox (S): type part of a command's name and press Enter to run it.
 * Arrow keys move through the list; each row shows the command's key.
 */
import type { Command, Commands } from './commands';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

export function openToolbox(commands: Commands, at?: { x: number; y: number }) {
  document.querySelector('.toolbox')?.remove();
  const input = h('input', { class: 'toolbox-input', type: 'search', placeholder: 'Search commands: fillet, hole, extrude…', 'aria-label': 'Search commands', autocomplete: 'off', spellcheck: false });
  const list = h('div', { class: 'toolbox-list', role: 'listbox', 'aria-label': 'Commands' });
  const el = h('div', { class: 'toolbox', role: 'dialog', 'aria-label': 'Toolbox' },
    h('div', { class: 'toolbox-search' }, svgIcon(ICONS.search, 16), input), list);
  let shown: Command[] = [];
  let active = 0;

  const score = (c: Command, q: string): number => {
    if (!q) return 1;
    const name = c.label.toLowerCase();
    if (name.startsWith(q)) return 4;
    if (name.split(/\s+/).some((w) => w.startsWith(q))) return 3;
    if (name.includes(q)) return 2;
    if (`${c.also ?? ''} ${c.hint}`.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 1;
    if (q.length > 2 && c.group.toLowerCase() === q) return 1;
    if (c.key && c.key.toLowerCase() === q) return 3;
    return 0;
  };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    // with nothing typed: the last command first, then the ones with keys
    const ranked = commands.list
      .map((c, i) => ({ c, s: score(c, q), i }))
      .filter((x) => x.s > 0 && x.c.id !== 'toolbox')
      .sort((a, b) => b.s - a.s || (q ? 0 : Number(!!b.c.key) - Number(!!a.c.key)) || a.i - b.i);
    const last = commands.last();
    shown = ranked.map((x) => x.c);
    if (!q && last) shown = [last, ...shown.filter((c) => c !== last)];
    shown = shown.slice(0, 40);
    active = Math.min(active, Math.max(0, shown.length - 1));
    list.replaceChildren(...(shown.length ? shown.map((c, i) => {
      const off = c.enabled ? !c.enabled() : false;
      return h('div', {
        class: `toolbox-row${i === active ? ' active' : ''}${off ? ' off' : ''}`, role: 'option', 'aria-selected': String(i === active), id: `tb-${i}`,
        onpointermove: () => { if (active !== i) { active = i; render(); } },
        onclick: () => go(c),
      },
      svgIcon(ICONS[c.icon], 16),
      h('span', { class: 'toolbox-name' }, c.label, h('span', { class: 'toolbox-hint' }, c.hint)),
      h('span', { class: 'toolbox-group' }, c === last && !q ? 'Last used' : c.group),
      c.key ? h('kbd', {}, c.key) : h('span', {}));
    }) : [h('div', { class: 'toolbox-empty' }, 'No command by that name. Try another word, like round, drill or move.')]));
    input.setAttribute('aria-activedescendant', shown.length ? `tb-${active}` : '');
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => {
    el.remove();
    document.removeEventListener('pointerdown', outside, true);
  };
  const go = (c: Command) => {
    close();
    commands.run(c.id);
  };
  const outside = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
  input.addEventListener('input', () => { active = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(shown.length - 1, active + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[active]) go(shown[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  document.body.append(el);
  if (at) {
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(at.x - 30, window.innerWidth - r.width - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(at.y - 20, window.innerHeight - 420))}px`;
    el.classList.add('at-pointer');
  }
  render();
  input.focus();
  setTimeout(() => document.addEventListener('pointerdown', outside, true));
}
