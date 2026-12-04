import type { App } from '../app';
import { h, svgIcon, toast } from './dom';
import { ICONS } from './icons';
import { storage } from '../storage';
import { DEFAULT_PRINT, FILAMENTS, PRINTERS, QUALITIES, filamentOf, printerOf, type PrintSettings } from '../core/print/printers';
import { defaultItems, plateGcode, preparePrint, type PrintJob } from '../core/print/job';
import { plateParts, printableBodies, type PrintItem } from '../core/print/layout';
import { durationText } from '../core/print/gcode';
import type { PathKind } from '../core/print/slicer';
import { fileBase, toPlate3MF } from '../core/export';
import { getNode } from '../core/doc';

const KEY = 'kerf.print';
const COLOR: Record<PathKind, string> = {
  outer: '#e8590c', inner: '#f2a516', solid: '#8b5cf6', infill: '#2f7fd8', support: '#2f9e44', skirt: '#7b8794', brim: '#7b8794',
};
const LEGEND: Array<[PathKind, string]> = [['outer', 'Outer wall'], ['inner', 'Inner walls'], ['solid', 'Top and bottom'], ['infill', 'Infill'], ['support', 'Support'], ['skirt', 'Skirt or brim']];
const PART_FILL = ['#cfe0fb', '#fde2c4', '#d3f0dc', '#ead9fb', '#fbd5dc', '#d6eef5'];
const PART_LINE = ['#2f6fd0', '#c66a10', '#2b8a4b', '#7c4bc9', '#c23a54', '#23849d'];

/** The print settings the user last chose. */
export function savedPrintSettings(): Partial<PrintSettings> {
  try { return JSON.parse(storage.get(KEY) ?? '{}'); } catch { return {}; }
}

/**
 * The 3D print dialog: printer and filament, the parts turned and laid out on
 * the bed, a layer-by-layer preview, time, filament and cost, and the files
 * to print from.
 */
export function openPrint(app: App, preset?: { settings?: PrintSettings; items?: PrintItem[] }) {
  document.querySelector<HTMLDialogElement>('dialog.print')?.close();
  const doc = app.store.doc;
  const engine = app.engine;
  const bodies = printableBodies(doc);
  if (!bodies.length) {
    toast('There is nothing to print yet: add a part first. Library components and screws are bought, not printed.');
    return;
  }
  const def = defaultItems(doc);
  const items: PrintItem[] = bodies.map((id) => {
    const asked = preset?.items?.find((i) => i.id === id);
    if (preset?.items) return { id, copies: asked?.copies ?? 0, orient: asked?.orient ?? 'best' };
    return { id, copies: def.items.some((i) => i.id === id) ? 1 : 0, orient: 'best' };
  });
  const settings: PrintSettings = { ...DEFAULT_PRINT, ...savedPrintSettings() };
  // the design's own plastic, when it has one
  if (def.filament) settings.filament = def.filament;
  if (preset?.settings) Object.assign(settings, preset.settings);

  let job: PrintJob | null = null;
  let plate = 0;
  let view: 'plate' | 'layers' = 'plate';
  let layer = 0;
  let running: AbortController | null = null;
  let timer = 0;
  /** Each plate's part outlines seen from above, for the plate view. */
  let footprints: Array<Array<{ body: string; polys: number[][][] }>> = [];

  // ---------------------------------------------------------------- controls
  const select = <T extends string>(label: string, options: Array<[T, string]>, value: T, change: (v: T) => void, hint?: () => string) => {
    const id = `print-${label.toLowerCase().replace(/\W+/g, '-')}`;
    const sel = h('select', { id, onchange: () => { change(sel.value as T); refreshHints(); schedule(); } },
      options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
    const note = h('p', { class: 'hint print-note' });
    if (hint) hints.push(() => { note.textContent = hint(); });
    return h('div', { class: 'field wide' }, h('label', { for: id }, label), sel, hint ? note : null);
  };
  const hints: Array<() => void> = [];
  const refreshHints = () => hints.forEach((f) => f());
  const set = <K extends keyof PrintSettings>(k: K) => (v: PrintSettings[K]) => { settings[k] = v; storage.set(KEY, JSON.stringify(settings)); };

  const printerField = select('Printer', PRINTERS.map((p) => [p.id, p.name]), settings.printer, set('printer'),
    () => { const p = printerOf(settings.printer); return `Builds parts up to ${p.bed.join(' × ')} mm.`; });
  const filamentField = select('Filament', FILAMENTS.map((f) => [f.id, f.name]), settings.filament, set('filament'),
    () => filamentOf(settings.filament).note);
  const qualityField = select('Quality', QUALITIES.map((q) => [q.id, q.name]), settings.quality, set('quality'),
    () => (settings.quality === 'fine' ? 'Smoother sides and finer detail, but takes about twice as long.' : settings.quality === 'draft' ? 'Quicker, with visible layer lines.' : 'A good balance of looks and time.'));
  const infillField = select('Strength', [['0.1', 'Light: 10% infill'], ['0.15', 'Standard: 15% infill'], ['0.25', 'Strong: 25% infill'], ['0.4', 'Very strong: 40% infill'], ['1', 'Solid: 100% infill']],
    String(settings.infill) as '0.15', (v) => set('infill')(Number(v)));
  const wallsField = select('Walls', [['2', '2 walls'], ['3', '3 walls, stronger'], ['4', '4 walls, strongest']], String(settings.walls) as '2', (v) => set('walls')(Number(v)));
  const supportField = select('Supports', [['auto', 'Where needed'], ['none', 'Off']], settings.supports, set('supports'),
    () => (settings.supports === 'auto' ? 'Added under faces that lean out more than 45°. Break them off after printing.' : 'Faces leaning out more than 45° may sag.'));
  const adhesionField = select('Bed grip', [['skirt', 'Skirt'], ['brim', 'Brim']], settings.adhesion, set('adhesion'),
    () => (settings.adhesion === 'brim' ? 'A flat rim round each part that holds it down. Peel it off after.' : 'A loop round the parts to start the plastic flowing.'));

  const partsList = h('ul', { class: 'print-parts' });
  function renderParts() {
    const placedHow = new Map<string, string>();
    for (const p of job?.layout.plates.flat() ?? []) {
      if (p.copy) continue;
      placedHow.set(p.body, `Printed ${p.how}${p.support > 25 ? `, about ${Math.round(p.support)} mm² on supports` : ', no supports needed'}`);
    }
    for (const t of job?.layout.tooBig ?? []) placedHow.set(t.body, `Too big for this printer: ${t.size.map((v) => Math.round(v)).join(' × ')} mm`);
    partsList.replaceChildren(...items.map((it, i) => {
      const n = getNode(doc, it.id);
      const on = h('input', { type: 'checkbox', id: `print-on-${i}`, checked: it.copies > 0, onchange: () => { it.copies = on.checked ? Math.max(1, it.copies || 1) : 0; copies.value = String(it.copies || 1); schedule(); } });
      const copies = h('input', { type: 'number', min: '1', max: '50', step: '1', value: String(Math.max(1, it.copies)), 'aria-label': `Copies of ${n.name}`, class: 'print-copies',
        onchange: () => { it.copies = Math.min(50, Math.max(1, Math.round(Number(copies.value) || 1))); copies.value = String(it.copies); on.checked = true; schedule(); } });
      const orient = h('select', { 'aria-label': `How to stand ${n.name}`, onchange: () => { it.orient = orient.value as PrintItem['orient']; schedule(); } },
        h('option', { value: 'best', selected: it.orient === 'best' }, 'Best way up'),
        h('option', { value: 'as-is', selected: it.orient === 'as-is' }, 'As modelled'));
      const how = placedHow.get(it.id);
      return h('li', { class: it.copies ? '' : 'off' },
        h('div', { class: 'print-part-row' },
          on, h('label', { for: `print-on-${i}` }, n.name),
          h('span', { class: 'print-part-ctrls' }, copies, h('span', { class: 'muted small' }, '×'), orient)),
        it.copies && how ? h('p', { class: 'hint' }, how) : null);
    }));
  }

  // ---------------------------------------------------------------- preview
  const canvas = h('canvas', { class: 'print-canvas', role: 'img', 'aria-label': 'Build plate' }) as HTMLCanvasElement;
  const viewBtns = (['plate', 'layers'] as const).map((v) => h('button', {
    type: 'button', class: 'seg', role: 'radio', 'aria-checked': String(view === v), onclick: () => { view = v; draw(); },
  }, v === 'plate' ? 'Build plate' : 'Layers'));
  const plateBtns = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Plate' });
  const slider = h('input', { type: 'range', min: '1', max: '1', value: '1', class: 'print-slider', 'aria-label': 'Layer', oninput: () => { layer = Number(slider.value) - 1; draw(); } });
  const layerText = h('span', { class: 'print-layer-text' });
  const legend = h('ul', { class: 'print-legend' }, LEGEND.map(([k, t]) => h('li', {}, h('span', { class: 'swatch', style: `background:${COLOR[k]}` }), t)));
  const layerBar = h('div', { class: 'print-layer-bar' }, slider, layerText);
  const progress = h('div', { class: 'print-progress', role: 'status' });
  const summary = h('div', { class: 'print-summary' });
  const warnings = h('ul', { class: 'print-warnings' });
  const gcodeBtn = h('button', { type: 'button', class: 'btn primary', onclick: () => void downloadGcode() }, svgIcon(ICONS.download, 16), 'Download G-code');
  const mfBtn = h('button', { type: 'button', class: 'btn', onclick: () => void download3mf() }, svgIcon(ICONS.download, 16), 'Download 3MF');
  const howText = h('p', { class: 'hint print-how' });
  const savedText = h('span', { class: 'print-saved', role: 'status' });

  function draw() {
    viewBtns.forEach((b, i) => b.setAttribute('aria-checked', String((i === 0 ? 'plate' : 'layers') === view)));
    const plates = job?.layout.plates ?? [];
    plateBtns.hidden = plates.length < 2;
    plateBtns.replaceChildren(...(plates.length > 1 ? plates.map((_, i) => h('button', {
      type: 'button', class: 'seg', role: 'radio', 'aria-checked': String(i === plate), onclick: () => { plate = i; layer = 0; update(); },
    }, `Plate ${i + 1}`)) : []));
    const sliced = job?.plates[plate];
    layerBar.hidden = view !== 'layers' || !sliced;
    legend.hidden = view !== 'layers' || !sliced;
    if (sliced) {
      slider.max = String(sliced.layers.length);
      slider.value = String(layer + 1);
      const L = sliced.layers[layer];
      layerText.textContent = L ? `Layer ${layer + 1} of ${sliced.layers.length}, ${L.z.toFixed(2)} mm` : '';
    }
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || 600, ch = canvas.clientHeight || 440;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    const P = printerOf(settings.printer);
    const [W, D] = P.bed;
    // what to fit in view: the whole bed, or the parts when looking at layers
    let fx0 = -8, fy0 = -8, fx1 = W + 8, fy1 = D + 8;
    if (view === 'layers' && plates[plate]?.length) {
      const pl = plates[plate];
      fx0 = Math.min(...pl.map((p) => p.x)) - 10; fy0 = Math.min(...pl.map((p) => p.y)) - 10;
      fx1 = Math.max(...pl.map((p) => p.x + p.size[0])) + 10; fy1 = Math.max(...pl.map((p) => p.y + p.size[1])) + 10;
    }
    const s = Math.min(cw / (fx1 - fx0), ch / (fy1 - fy0));
    const ox = (cw - s * (fx1 - fx0)) / 2 - s * fx0, oy = (ch + s * (fy1 - fy0)) / 2 + s * fy0;
    const X = (x: number) => ox + s * x, Y = (y: number) => oy - s * y;
    // the bed, with a 10 mm grid
    g.fillStyle = '#eef1f5';
    g.fillRect(X(0), Y(D), s * W, s * D);
    g.strokeStyle = 'rgba(20, 33, 61, 0.07)';
    g.lineWidth = 1;
    g.beginPath();
    for (let x = 10; x < W; x += 10) { g.moveTo(X(x), Y(0)); g.lineTo(X(x), Y(D)); }
    for (let y = 10; y < D; y += 10) { g.moveTo(X(0), Y(y)); g.lineTo(X(W), Y(y)); }
    g.stroke();
    g.strokeStyle = '#9aa5b4';
    g.strokeRect(X(0), Y(D), s * W, s * D);
    if (view === 'plate' || !sliced) {
      const fp = footprints[plate] ?? [];
      const colour = new Map(items.map((it, i) => [it.id, i % PART_FILL.length]));
      for (const f of fp) {
        const c = colour.get(f.body) ?? 0;
        g.beginPath();
        for (const ring of f.polys) {
          ring.forEach(([x, y], k) => (k ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
          g.closePath();
        }
        g.fillStyle = PART_FILL[c];
        g.fill('evenodd');
        g.strokeStyle = PART_LINE[c];
        g.lineWidth = 1.2;
        g.stroke();
      }
      g.fillStyle = '#14213d';
      g.font = '500 12px "IBM Plex Sans", system-ui, sans-serif';
      g.textAlign = 'center';
      for (const p of plates[plate] ?? []) {
        const label = p.copy ? `${p.name} (${p.copy + 1})` : p.name;
        if (g.measureText(label).width < s * p.size[0] + 20) g.fillText(label, X(p.x + p.size[0] / 2), Y(p.y + p.size[1] / 2) + 4);
      }
      g.textAlign = 'left';
      g.fillStyle = '#5b6678';
      g.fillText(`${P.name}: ${W} × ${D} mm`, X(0) + 6, Y(0) - 8);
      return;
    }
    const lw = Math.max(1, s * P.nozzle * 1.05 * 0.85);
    const drawLayer = (i: number, faint: boolean) => {
      const L = sliced.layers[i];
      if (!L) return;
      g.lineWidth = faint ? Math.max(1, lw * 0.6) : lw;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (const p of L.paths) {
        g.strokeStyle = faint ? 'rgba(20, 33, 61, 0.12)' : COLOR[p.kind];
        g.beginPath();
        for (let k = 0; k < p.pts.length; k += 2) (k ? g.lineTo(X(p.pts[k]), Y(p.pts[k + 1])) : g.moveTo(X(p.pts[k]), Y(p.pts[k + 1])));
        if (p.closed) g.closePath();
        g.stroke();
      }
    };
    if (layer > 0) drawLayer(layer - 1, true);
    drawLayer(layer, false);
  }

  function update() {
    renderParts();
    draw();
    const P = printerOf(settings.printer);
    howText.textContent = P.howToPrint;
    const bambu = P.flavor === 'bambu';
    gcodeBtn.hidden = bambu;
    mfBtn.className = bambu ? 'btn primary' : 'btn';
    const sliced = job?.plates.length ? job : null;
    gcodeBtn.disabled = !sliced;
    mfBtn.disabled = !job?.layout.plates.length;
    if (!job) { summary.replaceChildren(); warnings.replaceChildren(); return; }
    const t = job.total;
    const many = job.layout.plates.length > 1;
    const F = filamentOf(settings.filament);
    summary.replaceChildren(
      ...(job.plates.length ? [
        h('div', { class: 'print-stat' }, h('strong', {}, durationText(t.seconds)), h('span', {}, many ? `printing, ${job.layout.plates.length} plates` : 'printing')),
        h('div', { class: 'print-stat' }, h('strong', {}, `${Math.round(t.grams)} g`), h('span', {}, `of ${F.name}, ${(t.filament / 1000).toFixed(1)} m`)),
        h('div', { class: 'print-stat' }, h('strong', {}, `$${t.cost.toFixed(2)}`), h('span', {}, `of filament at $${F.price}/kg`)),
      ] : [h('p', { class: 'muted small' }, 'Working out the layers…')]));
    warnings.replaceChildren(...job.warnings.map((w) => h('li', {}, svgIcon(ICONS.alert, 14), h('span', {}, w))));
  }

  async function run() {
    running?.abort();
    const ctrl = new AbortController();
    running = ctrl;
    const chosen = items.filter((i) => i.copies > 0);
    if (!chosen.length) {
      job = null;
      footprints = [];
      progress.textContent = 'Tick at least one part to print.';
      update();
      return;
    }
    try {
      progress.textContent = 'Laying the parts out…';
      const laid = await preparePrint(doc, engine, chosen, { ...settings }, { layoutOnly: true });
      if (ctrl.signal.aborted) return;
      job = laid;
      if (plate >= laid.layout.plates.length) plate = 0;
      footprints = laid.layout.plates.map((pl) => plateParts(doc, engine, pl).map((part) => {
        const cs = part.solid.project();
        const polys = cs.toPolygons().map((r) => r.map(([x, y]) => [x, y]));
        cs.delete();
        part.solid.delete();
        return { body: part.body, polys };
      }));
      update();
      const full = await preparePrint(doc, engine, chosen, { ...settings }, {
        signal: ctrl.signal,
        onProgress: (f, what) => { progress.textContent = `${what}… ${Math.round(f * 100)}%`; },
      });
      if (ctrl.signal.aborted) return;
      job = full;
      layer = Math.min(layer, (full.plates[plate]?.layers.length ?? 1) - 1);
      progress.textContent = '';
      update();
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      progress.textContent = `Could not prepare the print: ${(e as Error).message}`;
    }
  }
  function schedule() {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(), 250);
  }

  async function downloadGcode() {
    if (!job?.plates[plate]) return;
    const base = fileBase(doc);
    const name = job.layout.plates.length > 1 ? `${base}-plate${plate + 1}.gcode` : `${base}.gcode`;
    const text = plateGcode(job, plate, doc.name);
    if (await app.saveFile(name, new Blob([text], { type: 'text/x.gcode' }))) savedText.textContent = `Saved ${name}.`;
  }
  async function download3mf() {
    if (!job?.layout.plates[plate]) return;
    const base = fileBase(doc);
    const name = job.layout.plates.length > 1 ? `${base}-plate${plate + 1}.3mf` : `${base}.3mf`;
    const parts = plateParts(doc, engine, job.layout.plates[plate]);
    const blob = toPlate3MF(doc.name, parts);
    for (const p of parts) p.solid.delete();
    if (await app.saveFile(name, blob)) savedText.textContent = `Saved ${name}, with the parts laid out on the plate.`;
  }

  // ---------------------------------------------------------------- dialog
  const close = () => dlg.close();
  const dlg = h('dialog', {
    class: 'dialog print', 'aria-labelledby': 'print-title',
    onclose: () => { running?.abort(); window.clearTimeout(timer); ro.disconnect(); dlg.remove(); },
  },
  h('div', { class: 'dialog-head' },
    h('h2', { id: 'print-title' }, svgIcon(ICONS.printer3d, 18), '3D print'),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, svgIcon(ICONS.close, 16))),
  h('div', { class: 'print-body' },
    h('div', { class: 'print-settings' },
      printerField, filamentField, qualityField,
      h('div', { class: 'grid2' }, infillField, wallsField),
      h('div', { class: 'grid2' }, supportField, adhesionField),
      h('h3', {}, 'Parts to print'),
      partsList),
    h('div', { class: 'print-preview' },
      h('div', { class: 'print-preview-bar' }, h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Preview' }, viewBtns), plateBtns, progress),
      h('div', { class: 'print-canvas-wrap' }, canvas),
      layerBar, legend,
      summary,
      warnings,
      h('div', { class: 'print-actions' }, gcodeBtn, mfBtn, savedText),
      howText)));
  const ro = new ResizeObserver(() => draw());
  document.body.append(dlg);
  dlg.showModal();
  ro.observe(canvas);
  refreshHints();
  update();
  void run();
}
