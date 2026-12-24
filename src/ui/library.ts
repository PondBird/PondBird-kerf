import type { App } from '../app';
import { hasPro, onAccountChange } from '../account';
import {
  COMPONENTS, COMPONENT_CATEGORIES, FREE_COMPONENTS, componentOptions, insertComponent, type ComponentCategory, type ComponentDef,
} from '../core/components';
import { createDoc, getNode } from '../core/doc';
import { GeometryEngine } from '../core/kernel';
import { SolidPreview } from '../viewport/preview';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';
import { openPro } from './pro';

/** True when this account may add the component: free ones always, the rest with Kerf Pro. */
export const componentOpen = (id: string) => FREE_COMPONENTS.has(id) || hasPro();

const CATEGORY_ICON: Record<ComponentCategory, keyof typeof ICONS> = {
  Motors: 'motor', Drivetrain: 'belt', Bearings: 'bearing', Couplings: 'gear', Fasteners: 'screw', Frame: 'profile', Electronics: 'chip', Power: 'battery', Flight: 'propeller',
};

/** Options picked earlier in this visit, so reopening the library keeps them. */
const remembered = new Map<string, Record<string, string>>();
let lastPicked = COMPONENTS[0].id;

/** The component library: browse, preview, choose a size, insert. */
export function openLibrary(app: App) {
  let category: ComponentCategory | 'All' = 'All';
  let query = '';
  let current: ComponentDef = COMPONENTS.find((c) => c.id === lastPicked) ?? COMPONENTS[0];
  let preview: SolidPreview | null = null;
  try {
    preview = new SolidPreview(320, 180);
  } catch {
    preview = null; // no WebGL: the library still works without pictures
  }

  const close = () => dlg.close();
  const search = h('input', {
    type: 'search', class: 'lib-search', placeholder: 'Search, for example "stepper", "608" or "M3"',
    'aria-label': 'Search components', autocomplete: 'off',
  });
  const chips = h('div', { class: 'lib-cats', role: 'group', 'aria-label': 'Category' });
  const list = h('div', { class: 'lib-list', role: 'listbox', 'aria-label': 'Components', tabindex: 0 });
  const detail = h('div', { class: 'lib-detail', 'aria-live': 'polite' });
  const insertBtn = h('button', { class: 'btn', type: 'button', onclick: () => insert() }, svgIcon(ICONS.plus, 16), 'Insert');
  const mountBtn = h('button', {
    class: 'btn primary', type: 'button', onclick: () => mount(),
    title: 'Click a face of a plate to put it there. Kerf cuts the holes and adds the screws, washers and nuts.',
  }, svgIcon(ICONS.screw, 16), 'Mount on a face');
  const picture = h('div', { class: 'lib-preview' }, preview ? preview.canvas : h('span', { class: 'muted small' }, 'No preview in this browser'));

  /** What it does at the sizes picked, or why they cannot be made. */
  const about = h('p', { class: 'small', role: 'status' });
  const getPro = h('button', {
    class: 'btn primary', type: 'button', onclick: () => openPro({ kind: 'component', name: current.name }),
  }, h('span', { class: 'pro-badge' }, 'Pro'), 'Get Kerf Pro to use it');
  const offAccount = onAccountChange(() => { renderList(); renderDetail(); });

  const dlg = h('dialog', {
    class: 'dialog library', 'aria-labelledby': 'lib-title',
    onclose: () => { offAccount(); preview?.dispose(); dlg.remove(); },
  },
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'lib-title' }, 'Components'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
    h('p', { class: 'lib-intro' }, 'Motors, engines, chain sprockets, bearings, fasteners and boards at their real sizes, to design mounts and enclosures around. Each one is inserted as a group of ordinary parts you can edit.'),
    h('div', { class: 'lib-filter' }, search, chips),
    h('div', { class: 'lib-body' }, list, h('div', { class: 'lib-side' }, picture, detail, h('div', { class: 'lib-actions' }, getPro, mountBtn, insertBtn))));

  const matches = (c: ComponentDef) => {
    if (category !== 'All' && c.category !== category) return false;
    if (!query) return true;
    const hay = `${c.name} ${c.summary} ${c.category} ${c.options?.flatMap((o) => o.values).join(' ') ?? ''}`.toLowerCase();
    return query.split(/\s+/).every((w) => hay.includes(w));
  };

  function renderChips() {
    chips.replaceChildren(...(['All', ...COMPONENT_CATEGORIES] as const).map((c) => h('button', {
      class: 'lib-cat', type: 'button', 'aria-pressed': String(c === category),
      onclick: () => { category = c; renderChips(); renderList(); },
    }, c)));
  }

  function renderList() {
    const shown = COMPONENTS.filter(matches);
    if (shown.length && !shown.includes(current)) select(shown[0], false);
    list.replaceChildren(...shown.map((c) => h('div', {
      class: 'lib-item', role: 'option', 'aria-selected': String(c === current), dataset: { id: c.id },
      onclick: () => select(c),
      ondblclick: () => insert(),
    },
      h('span', { class: 'lib-icon' }, svgIcon(ICONS[CATEGORY_ICON[c.category]], 20)),
      h('span', { class: 'lib-text' }, h('strong', {}, c.name), h('span', {}, c.summary)),
      componentOpen(c.id) ? null : h('span', { class: 'pro-badge', title: 'Comes with Kerf Pro' }, 'Pro'))));
    if (!shown.length) list.append(h('p', { class: 'lib-none' }, `Nothing matches "${query}". Try a size such as 608 or M4, or a kind of part such as motor.`));
  }

  function select(c: ComponentDef, rerenderList = true) {
    current = c;
    lastPicked = c.id;
    if (rerenderList) {
      for (const el of list.querySelectorAll<HTMLElement>('.lib-item')) el.setAttribute('aria-selected', String(el.dataset.id === c.id));
      list.querySelector<HTMLElement>('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
    }
    renderDetail();
  }

  function options(): Record<string, string> {
    return componentOptions(current, remembered.get(current.id) ?? {});
  }

  function renderDetail() {
    const c = current;
    const opts = options();
    const fields = (c.options ?? []).map((o) => {
      const id = `lib-opt-${o.key}`;
      if (o.range) {
        const [lo, hi] = o.range;
        const num = h('input', {
          id, type: 'number', min: String(lo), max: String(hi), step: 'any', value: opts[o.key], onchange: () => {
            const v = Number(num.value);
            num.value = String(Number.isFinite(v) && num.value ? Math.min(hi, Math.max(lo, v)) : opts[o.key]);
            remembered.set(c.id, { ...options(), [o.key]: num.value });
            drawPreview();
          },
        });
        return h('div', { class: 'field' }, h('label', { for: id }, `${o.label} (${lo} to ${hi}${o.unit === '' ? '' : ` ${o.unit ?? 'mm'}`})`), num);
      }
      const sel = h('select', {
        id, onchange: () => {
          remembered.set(c.id, { ...options(), [o.key]: sel.value });
          drawPreview();
        },
      }, o.values.map((v) => h('option', { value: v, selected: v === opts[o.key] }, v)));
      return h('div', { class: 'field' }, h('label', { for: id }, o.label), sel);
    });
    const open = componentOpen(c.id);
    detail.replaceChildren(
      h('h3', {}, c.name),
      h('p', {}, c.summary),
      ...(fields.length ? [h('div', { class: 'lib-options' }, fields)] : []),
      about,
      h('p', { class: 'muted small' }, `Origin: ${c.origin}.`),
      ...(open ? [] : [h('p', { class: 'lib-pro-note' }, h('span', { class: 'pro-badge' }, 'Pro'), 'This component comes with Kerf Pro, along with the assistant and the designs gallery.')]),
    );
    insertBtn.setAttribute('aria-label', `Insert ${c.name}`);
    getPro.hidden = open;
    insertBtn.hidden = !open;
    const mountable = !!c.mount && open;
    mountBtn.hidden = !mountable;
    mountBtn.setAttribute('aria-label', `Mount ${c.name} on a face`);
    insertBtn.classList.toggle('primary', !mountable);
    drawPreview();
  }

  function drawPreview() {
    try { about.textContent = current.words?.(options()) ?? ''; } catch { about.textContent = ''; }
    about.hidden = !about.textContent;
    insertBtn.disabled = false;
    if (!preview) return;
    const engine = new GeometryEngine();
    try {
      const doc = createDoc();
      const id = insertComponent(doc, current.id, options());
      const solid = engine.worldSolid(doc, id);
      if (solid) {
        preview.show(solid, getNode(doc, id).color ?? '#a9b0b7');
        solid.delete();
      }
    } catch (e) {
      // sizes that cannot be made: say why, and leave the picture as it was
      about.textContent = e instanceof Error ? e.message : String(e);
      about.hidden = false;
      insertBtn.disabled = true;
    } finally {
      engine.dispose();
    }
  }

  function insert() {
    if (!componentOpen(current.id)) {
      void openPro({ kind: 'component', name: current.name });
      return;
    }
    const opts = options();
    close();
    app.addComponent(current.id, opts);
  }

  function mount() {
    if (!componentOpen(current.id)) {
      void openPro({ kind: 'component', name: current.name });
      return;
    }
    const opts = options();
    close();
    app.startMount(current.id, opts);
  }

  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); renderList(); });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (list.querySelector('.lib-item')) insert(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); list.focus(); }
  });
  list.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    if (e.key === 'Enter') { e.preventDefault(); insert(); }
  });
  function move(step: number) {
    const shown = COMPONENTS.filter(matches);
    const i = shown.indexOf(current);
    const next = shown[Math.max(0, Math.min(shown.length - 1, i + step))];
    if (next) select(next);
  }

  renderChips();
  renderList();
  renderDetail();
  document.body.append(dlg);
  dlg.showModal();
  search.focus();
}
