import type { App } from '../app';
import type { FaceRef, SimResolution, Vec3 } from '../core/types';
import { updateNode, worldMatrix } from '../core/doc';
import { MATERIALS, getMaterial } from '../core/materials';
import { evalNumber, fmt } from '../core/expr';
import { describeFace, matchFace } from '../sim/faces';
import { COLORMAP_CSS, RESOLUTION_ELEMENTS_TEXT, verdict } from '../sim/run';
import { ICONS } from './icons';
import { h, svgIcon } from './dom';

const SIDE_NAMES: [Vec3, string][] = [
  [[0, 0, 1], 'Top face'], [[0, 0, -1], 'Bottom face'], [[0, -1, 0], 'Front face'], [[0, 1, 0], 'Back face'],
  [[1, 0, 0], 'Right face'], [[-1, 0, 0], 'Left face'],
];

function faceName(n: Vec3): string {
  for (const [v, name] of SIDE_NAMES) if (v[0] * n[0] + v[1] * n[1] + v[2] * n[2] > 0.999) return name;
  return 'Angled face';
}

/** The simulation workflow: a numbered sequence of steps, each marked when done. */
export function createSimPanel(app: App) {
  const body = h('div', { class: 'sim-steps' });
  const el = h('section', { class: 'panel-section sim-section' },
    h('header', { class: 'panel-head' }, h('h2', {}, 'Stress analysis'), h('span', { class: 'panel-count' }, 'Linear static')),
    body);

  const step = (n: number, title: string, done: boolean, ...content: (HTMLElement | null)[]) =>
    h('section', { class: `step${done ? ' done' : ''}`, 'aria-label': `Step ${n}: ${title}` },
      h('div', { class: 'step-head' },
        h('span', { class: 'step-num', 'aria-hidden': 'true' }, done ? svgIcon(ICONS.check, 13) : String(n)),
        h('h3', {}, title)),
      h('div', { class: 'step-body' }, content));

  function faceInfo(ref: FaceRef) {
    const doc = app.store.doc;
    const id = doc.sim?.body;
    if (!id) return null;
    const f = matchFace(app.viewport.facesOf(id), ref);
    if (!f) return null;
    return describeFace(f, worldMatrix(doc, id));
  }

  function forceRow(i: number, force: Vec3) {
    const inputs = force.map((v, k) => {
      const input = h('input', { class: 'num', type: 'text', inputmode: 'decimal', value: fmt(v, 2), 'aria-label': `Load ${i + 1} force ${'XYZ'[k]} in newtons`, dataset: { key: `load${i}.${k}` } });
      const commit = () => {
        try {
          const next = [...force] as Vec3;
          next[k] = evalNumber(input.value);
          input.classList.remove('invalid');
          if (next[k] !== force[k]) app.setLoadForce(i, next);
        } catch {
          input.classList.add('invalid');
        }
      };
      input.addEventListener('change', commit);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
      return h('label', { class: 'force-axis' }, h('span', {}, 'XYZ'[k]), input);
    });
    return h('div', { class: 'force-row' }, inputs, h('span', { class: 'unit' }, 'N'));
  }

  let shownResult: unknown = null;

  function render() {
    const doc = app.store.doc;
    const sim = doc.sim;
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.key;
    const hadFocus = body.contains(document.activeElement);
    body.replaceChildren();
    const bodyId = sim?.body && doc.nodes[sim.body] ? sim.body : null;
    const candidates = doc.order.filter((id) => {
      const n = doc.nodes[id];
      return !(n.kind === 'part' && n.shape === 'hole');
    });

    // 1. body
    const bodySel = h('select', { 'aria-label': 'Body to analyse', onchange: () => app.setSimBody(bodySel.value || null), dataset: { key: 'body' } },
      h('option', { value: '', selected: !bodyId }, candidates.length ? 'Choose a body' : 'No bodies yet'),
      candidates.map((id) => h('option', { value: id, selected: id === bodyId }, doc.nodes[id].name)));
    body.append(step(1, 'Body', !!bodyId, bodySel,
      !bodyId && candidates.length ? h('p', { class: 'muted small' }, 'Pick the finished part, after holes are cut.') : null));

    // 2. material
    let matBlock: HTMLElement | null = null;
    if (bodyId) {
      const n = doc.nodes[bodyId];
      const m = getMaterial(n.material);
      const groups = [...new Set(MATERIALS.map((x) => x.group))];
      const matSel = h('select', {
        'aria-label': 'Material', dataset: { key: 'material' },
        onchange: () => app.tryApply('Change material', (d) => updateNode(d, bodyId, { material: matSel.value })),
      }, groups.map((g) => h('optgroup', { label: g }, MATERIALS.filter((x) => x.group === g).map((x) => h('option', { value: x.id, selected: x.id === n.material }, x.name)))));
      matBlock = h('div', {}, matSel, h('dl', { class: 'facts compact' },
        h('dt', {}, 'Young\'s modulus'), h('dd', {}, `${m.E} GPa`),
        h('dt', {}, 'Yield strength'), h('dd', {}, `${m.yield} MPa`),
        h('dt', {}, 'Poisson\'s ratio'), h('dd', {}, String(m.nu))));
    }
    body.append(step(2, 'Material', !!bodyId, matBlock ?? h('p', { class: 'muted small' }, 'Choose a body first.')));

    // 3. fixed faces
    const fixed = sim?.fixed ?? [];
    const pickBtn = (kind: 'fixed' | 'load', label: string) => h('button', {
      class: `btn small${app.facePick === kind ? ' active' : ''}`, type: 'button', disabled: !bodyId || !!app.sim.running,
      'aria-pressed': String(app.facePick === kind),
      onclick: () => app.setFacePick(app.facePick === kind ? null : kind),
    }, svgIcon(ICONS[kind === 'fixed' ? 'fixed' : 'force'], 15), app.facePick === kind ? 'Done picking' : label);
    body.append(step(3, 'Fixed supports', fixed.length > 0,
      fixed.length ? h('ul', { class: 'bc-list' }, fixed.map((ref, i) => {
        const f = faceInfo(ref);
        return h('li', { class: 'bc fixed' },
          h('span', { class: 'swatch fixed' }),
          h('span', { class: 'bc-text' }, f ? faceName(f.normal) : 'Face not found', f ? h('span', { class: 'muted' }, ` ${fmt(f.area_mm2, 0)} mm²`) : null),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove fixed face ${i + 1}`, onclick: () => app.removeFixed(i) }, svgIcon(ICONS.close, 14)));
      })) : h('p', { class: 'muted small' }, 'Faces held still: where the part is bolted, clamped or resting.'),
      pickBtn('fixed', 'Pick fixed faces')));

    // 4. loads
    const loads = sim?.loads ?? [];
    body.append(step(4, 'Loads', loads.length > 0,
      loads.length ? h('ul', { class: 'bc-list' }, loads.map((l, i) => {
        const f = faceInfo(l.face);
        const mag = Math.hypot(...l.force);
        return h('li', { class: 'bc load' },
          h('div', { class: 'bc-line' },
            h('span', { class: 'swatch load' }),
            h('span', { class: 'bc-text' }, f ? faceName(f.normal) : 'Face not found', h('span', { class: 'muted' }, ` ${fmt(mag, 1)} N total`)),
            h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove load ${i + 1}`, onclick: () => app.removeLoad(i) }, svgIcon(ICONS.close, 14))),
          forceRow(i, l.force));
      })) : h('p', { class: 'muted small' }, 'A force spread evenly over a flat face. 1 kg weighs about 9.8 N.'),
      pickBtn('load', 'Pick a loaded face')));

    // 5. mesh
    const res = sim?.resolution ?? 'medium';
    body.append(step(5, 'Mesh', !!bodyId,
      h('div', { class: 'segmented wide', role: 'radiogroup', 'aria-label': 'Mesh resolution' },
        (['coarse', 'medium', 'fine'] as SimResolution[]).map((r) => h('button', {
          class: 'seg', type: 'button', role: 'radio', 'aria-checked': String(r === res), disabled: !!app.sim.running,
          onclick: () => app.setResolution(r),
        }, r[0].toUpperCase() + r.slice(1)))),
      h('p', { class: 'muted small' }, RESOLUTION_ELEMENTS_TEXT[res])));

    // 6. run and results
    const ready = !!bodyId && fixed.length > 0 && loads.length > 0;
    const run = app.sim.running
      ? h('div', { class: 'run-state' },
        h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(app.sim.progress * 100)), 'aria-label': 'Simulation progress' },
          h('span', { style: `width:${Math.max(4, app.sim.progress * 100)}%` })),
        h('div', { class: 'run-line' }, h('span', { class: 'muted small' }, app.sim.stage),
          h('button', { class: 'btn small', type: 'button', onclick: () => app.cancelSim() }, 'Stop')))
      : h('button', { class: 'btn primary block', type: 'button', disabled: !ready, onclick: () => app.runSimFromUI() },
        svgIcon(ICONS.play, 15), app.sim.result ? 'Run again' : 'Run simulation');
    const r = app.sim.result;
    let results: HTMLElement | null = null;
    if (r && !app.sim.running) {
      const v = verdict(r.safetyFactor);
      const sf = Number.isFinite(r.safetyFactor) ? fmt(r.safetyFactor, 2) : 'n/a';
      results = h('div', { class: `results ${v.level}` },
        h('div', { class: 'sf' }, h('span', { class: 'sf-value' }, sf), h('span', { class: 'sf-label' }, 'Safety factor')),
        h('p', { class: 'verdict' }, v.text),
        h('dl', { class: 'facts' },
          h('dt', {}, 'Peak stress'), h('dd', {}, `${fmt(r.maxStress, 1)} MPa`),
          h('dt', {}, 'Yield strength'), h('dd', {}, `${fmt(r.yieldStrength, 0)} MPa`),
          h('dt', {}, 'Max displacement'), h('dd', {}, `${fmt(r.maxDisplacement, r.maxDisplacement < 0.1 ? 4 : 3)} mm`),
          h('dt', {}, 'Elements'), h('dd', {}, r.elements.toLocaleString()),
          h('dt', {}, 'Solve time'), h('dd', {}, `${fmt(r.seconds, 1)} s`)),
        h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: app.sim.deformed, onchange: (e: Event) => app.setDeformed((e.target as HTMLInputElement).checked) }),
          'Show deformed shape (exaggerated)'),
        r.warnings.map((w) => h('p', { class: 'warn small' }, svgIcon(ICONS.alert, 14), w)),
        h('p', { class: 'muted small' }, 'Voxel-mesh estimate for linear elastic, static loads. Peaks at sharp inside corners and at fixed edges depend on the mesh.'));
    }
    body.append(step(6, 'Run and results', !!r,
      run,
      app.sim.error && !app.sim.running ? h('p', { class: 'error-note', role: 'alert' }, app.sim.error) : null,
      app.sim.outdated && !r && !app.sim.running ? h('p', { class: 'muted small' }, 'The part or the setup changed since the last run. Run again to update the results.') : null,
      results));

    if (hadFocus && focusKey) body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
    if (r && r !== shownResult) body.querySelector('.results')?.scrollIntoView({ block: 'nearest' });
    shownResult = r;
  }

  return { el, render };
}

/** Colour scale shown over the viewport while results are visible. */
export function createLegend(app: App) {
  const el = h('div', { class: 'legend', hidden: true, 'aria-label': 'Stress colour scale' });
  function render() {
    const r = app.sim.result;
    el.hidden = !r || app.mode !== 'simulate';
    if (!r || el.hidden) return;
    const ticks = [1, 0.75, 0.5, 0.25, 0].map((t) => h('span', { class: 'tick', style: `bottom:${t * 100}%` }, fmt(r.scaleMax * t, r.scaleMax < 10 ? 2 : 1)));
    const yieldMark = r.yieldStrength < r.scaleMax
      ? h('span', { class: 'yield-mark', style: `bottom:${(r.yieldStrength / r.scaleMax) * 100}%` }, `Yield ${fmt(r.yieldStrength, 0)}`)
      : null;
    el.replaceChildren(
      h('div', { class: 'legend-title' }, 'Von Mises stress', h('span', {}, 'MPa')),
      h('div', { class: 'legend-body' }, h('div', { class: 'legend-bar', style: `background:${COLORMAP_CSS}` }), h('div', { class: 'legend-ticks' }, ticks, yieldMark)),
      h('div', { class: 'legend-foot' }, `Max ${fmt(r.maxStress, 1)} MPa`));
  }
  return { el, render };
}
