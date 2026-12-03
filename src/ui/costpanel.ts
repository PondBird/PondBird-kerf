import type { App } from '../app';
import { QUANTITIES, GRID_CO2, formatMoney, stockSearchUrl, type CostLine, type CostReport } from '../core/cost';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

const kg = (v: number) => (v >= 10 ? `${Math.round(v)} kg` : v >= 1 ? `${v.toFixed(1)} kg` : `${Math.round(v * 1000)} g`);
const days = (d: number) => (d <= 0 ? 'now' : `${d} working day${d === 1 ? '' : 's'}`);
const lineCost = (l: CostLine, r: CostReport) => l.unit * l.qty + l.setup / r.quantity;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The short figure shown in the status bar. */
export function costSummary(r: CostReport): string {
  return `${formatMoney(r.perUnit)} each · ${kg(r.co2.total)} CO₂e`;
}

/**
 * A panel at the side of the view with what the design costs to make, how
 * long until it can be built, and its carbon footprint, updated as you model.
 */
export function createCostPanel(app: App) {
  const body = h('div', { class: 'cost-body' });
  const el = h('aside', { class: 'cost-panel', 'aria-labelledby': 'cost-title', hidden: true },
    h('header', { class: 'cost-head' },
      svgIcon(ICONS.tag, 16),
      h('h2', { id: 'cost-title' }, 'Cost and carbon'),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close cost and carbon', onclick: () => app.setCostOpen(false) }, svgIcon(ICONS.close, 15))),
    body);

  let scroll = 0;
  body.addEventListener('scroll', () => { scroll = body.scrollTop; });

  function item(l: CostLine, r: CostReport) {
    const each = lineCost(l, r);
    const co2 = (l.co2Material + l.co2Making + l.co2Bought) * l.qty;
    const selected = l.ids.some((id) => app.store.selection.includes(id));
    return h('li', { class: 'cost-item', 'aria-current': selected ? 'true' : undefined },
      h('div', { class: 'cost-item-head' },
        h('button', { class: 'cost-name', type: 'button', title: 'Select it', onclick: () => app.store.select(l.ids) },
          l.qty > 1 ? `${l.qty} × ${l.name}` : l.name),
        h('span', { class: 'cost-money' }, formatMoney(each))),
      h('p', { class: 'cost-how' }, l.kind === 'bought' ? `${cap(l.detail)}.` : `${l.how}. ${cap(l.detail)}.`),
      h('div', { class: 'cost-meta' },
        h('span', {}, `${kg(co2)} CO₂e`),
        h('span', {}, l.kind === 'bought' ? `usually ${days(l.lead)} if in stock` : `about ${days(l.lead)}`),
        l.search ? h('a', { href: stockSearchUrl(l.search), target: '_blank', rel: 'noopener noreferrer', title: 'Search distributors’ current stock and prices on Octopart' },
          'Check stock', svgIcon(ICONS.external, 12)) : null));
  }

  function render() {
    el.hidden = !app.costOpen || app.mode === 'simulate';
    if (el.hidden) return;
    const doc = app.store.doc;
    if (!doc.order.length) {
      body.replaceChildren(h('p', { class: 'muted' }, 'Add parts to see what they cost to make and their carbon footprint.'));
      return;
    }
    const r = app.costReport();
    const made = r.lines.filter((l) => l.kind === 'made');
    const bought = r.lines.filter((l) => l.kind === 'bought');
    const qty = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Batch size' },
      QUANTITIES.map((q) => h('button', {
        class: 'seg', type: 'button', role: 'radio', 'aria-checked': String(q === r.quantity),
        onclick: () => app.setQuantity(q),
      }, q.toLocaleString('en'))));
    const share = (v: number) => `${r.co2.total > 0 ? (100 * v) / r.co2.total : 0}%`;
    const bar = h('div', { class: 'co2-bar', role: 'img', 'aria-label': `Carbon: ${kg(r.co2.material)} from materials, ${kg(r.co2.making)} from making, ${kg(r.co2.bought)} from bought parts` },
      h('span', { class: 'co2-mat', style: `width:${share(r.co2.material)}` }),
      h('span', { class: 'co2-make', style: `width:${share(r.co2.making)}` }),
      h('span', { class: 'co2-buy', style: `width:${share(r.co2.bought)}` }));
    const key = (cls: string, label: string, v: number) => h('li', {}, h('span', { class: `co2-dot ${cls}`, 'aria-hidden': 'true' }), label, h('strong', {}, kg(v)));

    const parts: (HTMLElement | null)[] = [
      h('div', { class: 'cost-qty' }, h('span', {}, 'Batch of'), qty),
      h('dl', { class: 'cost-figures' },
        h('div', {}, h('dt', {}, 'Each'), h('dd', {}, formatMoney(r.perUnit))),
        h('div', {}, h('dt', {}, r.quantity === 1 ? 'One off' : `${r.quantity.toLocaleString('en')} of them`), h('dd', {}, formatMoney(r.batch))),
        h('div', {}, h('dt', {}, 'Ready in about'), h('dd', {}, days(r.lead.days)), r.lead.what ? h('span', { class: 'cost-sub', title: `Waiting on ${r.lead.what}` }, `waiting on ${r.lead.what}`) : null),
        h('div', {}, h('dt', {}, 'Carbon each'), h('dd', {}, `${kg(r.co2.total)} CO₂e`))),
      r.setup > 0 ? h('p', { class: 'cost-note small' }, r.quantity === 1
        ? `This includes ${formatMoney(r.setup)} of one-off setup and tooling. A bigger batch shares it.`
        : `${formatMoney(r.setup)} of one-off setup and tooling is shared across the batch: ${formatMoney(r.setup / r.quantity)} each.`) : null,
      h('section', { class: 'cost-co2' }, h('h3', {}, 'Where the carbon comes from'), bar,
        h('ul', { class: 'co2-key' }, key('co2-mat', 'Materials', r.co2.material), key('co2-make', 'Making', r.co2.making), key('co2-buy', 'Bought parts', r.co2.bought))),
      r.notes.length ? h('ul', { class: 'cost-notes' }, r.notes.map((n) => h('li', {}, svgIcon(ICONS.alert, 13), h('span', {}, n)))) : null,
      made.length ? h('section', {}, h('h3', {}, 'Made'), h('ul', { class: 'cost-list' }, made.map((l) => item(l, r)))) : null,
      bought.length ? h('section', {}, h('h3', {}, 'Bought'), h('ul', { class: 'cost-list' }, bought.map((l) => item(l, r)))) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn small', type: 'button', onclick: () => app.exportCostCsv() }, svgIcon(ICONS.download, 14), 'Download parts list (CSV)')),
      h('section', { class: 'cost-about' },
        h('h3', {}, 'Estimates, not quotes'),
        h('p', {}, 'Prices are typical US distributor and job-shop rates, and lead times are typical working days. Kerf cannot see live stock or lead times: they need a distributor’s API key, which a public web page cannot keep secret. Check stock opens Octopart, which shows distributors’ current stock and prices.'),
        h('p', {}, `Carbon is cradle to gate: the material’s embodied carbon, electricity at ${GRID_CO2} kg CO₂e per kWh to make each part, and typical figures for bought parts. Shipping, use and disposal are not included.`)),
    ];
    body.replaceChildren(...parts.filter((x): x is HTMLElement => !!x));
    body.scrollTop = scroll;
  }

  return { el, render };
}
