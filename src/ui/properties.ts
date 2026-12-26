import type { App } from '../app';
import type { AxisDir, DocNode, PartNode, Process, ShapeParams, Vec2, Vec3 } from '../core/types';
import { SHAPE_KEYS, SHAPE_LABEL, getNode, topLevelOf, updateNode, worldTransform } from '../core/doc';
import { AXIS_DIRS, FACE_NAME, OPPOSITE, PROCESSES, PROCESS_LABEL, defaultProcess, makeOf, turnedMake, type DfmReport } from '../core/dfm';
import { MATERIALS, getMaterial } from '../core/materials';
import { CUSTOM_HOLE, HOLE_SIZES } from '../core/holes';
import { SECTION_KINDS } from '../core/types';
import { SECTION_LABEL } from '../core/doc';
import { circuitOf } from '../circuit/placed';
import { roundFeatures } from '../core/features';
import { evalLength, evalNumber, fmt } from '../core/expr';
import { massProperties } from '../core/analysis';
import { componentOptions, getComponent } from '../core/components';
import { describeHardware, suggestionsFor } from '../core/mount';
import { CABLES, GAP, cableType, pathLength, routeIsStale } from '../core/route';
import { centreLine, pathLength as routeLength } from '../core/curves';
import { cornerRadii, sheetOf, shorterEnd, turnAt, withAngle, withRun, withSide } from '../core/bends';
import type { LoftProfile, SculptItem } from '../core/types';
import { h, svgIcon } from './dom';
import { ICONS } from './icons';

const PARAM_LABEL: Partial<Record<keyof ShapeParams, string>> = {
  width: 'Width', depth: 'Depth', height: 'Height', corner_radius: 'Corner radius', edge_radius: 'Edge radius',
  diameter: 'Diameter', outer_diameter: 'Outer diameter', inner_diameter: 'Inner diameter',
  bottom_diameter: 'Bottom diameter', top_diameter: 'Top diameter', major_diameter: 'Ring diameter',
  minor_diameter: 'Section diameter', length: 'Length', size: 'Size', fit: 'Fit', head: 'Head',
  module: 'Module', teeth: 'Teeth', thickness: 'Face width', pressure_angle: 'Pressure angle',
  bore_diameter: 'Bore', points: 'Outline', holes: 'Openings', angle: 'Sweep angle',
  sides: 'Sides', text: 'Text', letter_height: 'Letter height', section: 'Section',
  chamfer: 'Bevel edges', wall: 'Hollow: wall', open_top: 'Open top',
  ends: 'Ends', corners: 'Corners', bend_radius: 'Bend radius', path: 'Route', profiles: 'Sections', smooth: 'Smooth',
  line: 'Line (x, y), seen from the edge', side: 'Line is',
  items: 'Forms', blend: 'Melt together by', detail: 'Detail (0: automatic)',
};

/** Labels that read better for one shape. */
const SHAPE_PARAM_LABEL: Partial<Record<string, Partial<Record<keyof ShapeParams, string>>>> = {
  box: { corner_radius: 'Round corners', edge_radius: 'Round edges' },
  cylinder: { edge_radius: 'Round ends' },
  extrude: { corner_radius: 'Round corners', height: 'Height', edge_radius: 'Round face edges', chamfer: 'Bevel face edges' },
  polygon: { corner_radius: 'Round corners', diameter: 'Across corners' },
  star: { sides: 'Points', outer_diameter: 'Tip diameter', inner_diameter: 'Inner diameter', height: 'Thickness' },
  text: { height: 'Raised by' },
  section: { width: 'Width', height: 'Height', thickness: 'Thickness', corner_radius: 'Inside radius' },
  hole: { diameter: 'Diameter' },
  pipe: { wall: 'Wall (0 = solid rod)' },
  revolve: { smooth: 'Smooth curve through the points', sides: 'Flat sides (0 = round)', sides_turn: 'Turn the flats' },
  loft: { smooth: 'Smooth between sections' },
  sheet: { thickness: 'Thickness', width: 'Width (along the bends)', bend_radius: 'Inside radius' },
};

const UNIT: Partial<Record<keyof ShapeParams, string>> = { teeth: '', sides: '', sides_turn: '°', pressure_angle: '°', angle: '°', module: 'mm' };

let fieldSeq = 0;

/**
 * A numeric input that accepts expressions with units ("25.4 * 2", "1in"). Enter or
 * leaving the field commits; arrow keys step by 1 (Shift ×10, Alt ×0.1).
 */
function numberField(key: string, label: string, value: number, unit: string, commit: (v: number) => void, opts: { integer?: boolean; lengths?: boolean } = {}) {
  const id = `f${++fieldSeq}`;
  const input = h('input', { id, class: 'num', type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: false, value: fmt(value, 4), dataset: { key } });
  let committed = fmt(value, 4);
  const apply = () => {
    if (input.value.trim() === committed) return;
    try {
      let v = opts.lengths === false ? evalNumber(input.value) : evalLength(input.value);
      if (opts.integer) v = Math.round(v);
      input.classList.remove('invalid');
      input.removeAttribute('aria-invalid');
      committed = fmt(v, 4);
      commit(v);
    } catch (e) {
      input.classList.add('invalid');
      input.setAttribute('aria-invalid', 'true');
      input.title = e instanceof Error ? e.message : 'Not a number';
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); apply(); input.select(); }
    else if (e.key === 'Escape') { input.value = committed; input.classList.remove('invalid'); input.blur(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const step = (e.shiftKey ? 10 : e.altKey ? 0.1 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
      let cur: number;
      try { cur = evalNumber(input.value); } catch { cur = value; }
      input.value = fmt(cur + step, 4);
      apply();
    }
  });
  input.addEventListener('blur', apply);
  return h('div', { class: 'field' }, h('label', { for: id }, label), h('div', { class: 'input-wrap' }, input, unit ? h('span', { class: 'unit' }, unit) : null));
}

function selectField(key: string, label: string, value: string, options: { value: string; label: string }[], commit: (v: string) => void) {
  const id = `f${++fieldSeq}`;
  const sel = h('select', { id, dataset: { key }, onchange: () => commit(sel.value) },
    options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
  return h('div', { class: 'field' }, h('label', { for: id }, label), sel);
}

function vecFields(key: string, label: string, v: Vec3, unit: string, commit: (v: Vec3) => void) {
  return h('fieldset', { class: 'vec' }, h('legend', {}, label),
    (['X', 'Y', 'Z'] as const).map((axis, i) =>
      numberField(`${key}.${i}`, axis, v[i], unit, (x) => { const next = [...v] as Vec3; next[i] = x; commit(next); }, { lengths: unit === 'mm' })));
}

function outlineField(key: string, label: string, points: Vec2[], commit: (p: Vec2[]) => void) {
  const id = `f${++fieldSeq}`;
  const ta = h('textarea', { id, rows: Math.min(8, points.length + 1), spellcheck: false, dataset: { key } }, points.map((p) => `${fmt(p[0], 3)}, ${fmt(p[1], 3)}`).join('\n'));
  const err = h('div', { class: 'field-error', role: 'alert' });
  ta.addEventListener('change', () => {
    try {
      const pts = ta.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
        const parts = l.split(/[,\s]+/).filter(Boolean);
        if (parts.length !== 2) throw new Error(`Line ${i + 1}: write two numbers, like "10, 5"`);
        return [evalLength(parts[0]), evalLength(parts[1])] as Vec2;
      });
      err.textContent = '';
      commit(pts);
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    }
  });
  return h('div', { class: 'field wide' }, h('label', { for: id }, label), ta, h('div', { class: 'hint' }, 'One "x, y" point per line'), err);
}

/** A route: one "x, y, z" point per line, in the part's own frame. */
function routeField(key: string, label: string, points: Vec3[], commit: (p: Vec3[]) => void) {
  const id = `f${++fieldSeq}`;
  const ta = h('textarea', { id, rows: Math.min(8, points.length + 1), spellcheck: false, dataset: { key } }, points.map((p) => p.map((c) => fmt(c, 3)).join(', ')).join('\n'));
  const err = h('div', { class: 'field-error', role: 'alert' });
  ta.addEventListener('change', () => {
    try {
      const pts = ta.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
        const parts = l.split(/[,\s]+/).filter(Boolean);
        if (parts.length !== 3) throw new Error(`Line ${i + 1}: write three numbers, like "10, 5, 0"`);
        return parts.map((x) => evalLength(x)) as Vec3;
      });
      err.textContent = '';
      commit(pts);
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    }
  });
  return h('div', { class: 'field wide' }, h('label', { for: id }, label), ta,
    h('div', { class: 'hint' }, 'One "x, y, z" point per line, from the part\'s position'), err);
}

/** A loft's sections: a "z 20" line starts each, then its "x, y" points. */
function sectionsField(key: string, label: string, profiles: LoftProfile[], commit: (p: LoftProfile[]) => void) {
  const id = `f${++fieldSeq}`;
  const text = profiles.map((q) => [`z ${fmt(q.z, 3)}`, ...q.points.map((p) => `${fmt(p[0], 3)}, ${fmt(p[1], 3)}`)].join('\n')).join('\n');
  const ta = h('textarea', { id, rows: 8, spellcheck: false, dataset: { key } }, text);
  const err = h('div', { class: 'field-error', role: 'alert' });
  ta.addEventListener('change', () => {
    try {
      const out: LoftProfile[] = [];
      ta.value.split('\n').map((l) => l.trim()).filter(Boolean).forEach((l, i) => {
        const z = /^z\s*[=:]?\s*(.+)$/i.exec(l);
        if (z) { out.push({ z: evalLength(z[1]), points: [] }); return; }
        if (!out.length) throw new Error(`Line ${i + 1}: start each section with its height, like "z 0"`);
        const parts = l.split(/[,\s]+/).filter(Boolean);
        if (parts.length !== 2) throw new Error(`Line ${i + 1}: write two numbers, like "10, 5"`);
        out[out.length - 1].points.push([evalLength(parts[0]), evalLength(parts[1])]);
      });
      err.textContent = '';
      commit(out);
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    }
  });
  return h('div', { class: 'field wide' }, h('label', { for: id }, label), ta,
    h('div', { class: 'hint' }, 'Each section: a line "z 20" for its height, then one "x, y" point per line'), err);
}

/** A sculpt's forms, one a line. */
function formsField(key: string, label: string, items: SculptItem[], commit: (p: SculptItem[]) => void) {
  const id = `f${++fieldSeq}`;
  const ta = h('textarea', { id, rows: 8, spellcheck: false, dataset: { key } }, items.map((it) => JSON.stringify(it)).join('\n'));
  const err = h('div', { class: 'field-error', role: 'alert' });
  ta.addEventListener('change', () => {
    try {
      const out = ta.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
        try { return JSON.parse(l) as SculptItem; } catch { throw new Error(`Line ${i + 1} is not complete: each line is one form, like {"kind":"ball","at":[0,0,10],"size":[20,20,20]}`); }
      });
      err.textContent = '';
      commit(out);
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
    }
  });
  return h('div', { class: 'field wide' }, h('label', { for: id }, label), ta,
    h('div', { class: 'hint' }, 'One form a line: ball, box, cylinder, torus, limb, outline or views, with "op":"cut" to take away'), err);
}

export function createProperties(app: App) {
  const body = h('div', { class: 'props' });
  const title = h('h2', {}, 'Properties');
  const el = h('section', { class: 'panel-section props-section' }, h('header', { class: 'panel-head' }, title), body);

  const edit = (id: string, label: string, patch: Parameters<typeof updateNode>[2]) => {
    app.tryApply(label, (d) => updateNode(d, id, patch));
  };

  function partFields(n: PartNode): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const key of SHAPE_KEYS[n.shape]) {
      const v = n.params[key];
      const label = SHAPE_PARAM_LABEL[n.shape]?.[key] ?? PARAM_LABEL[key] ?? key;
      const set = (val: unknown) => edit(n.id, `Change ${label.toLowerCase()}`, { params: { [key]: val } as ShapeParams });
      const custom = n.params.size === CUSTOM_HOLE;
      if (n.shape === 'hole' && custom && (key === 'fit' || key === 'head')) continue;
      if (n.shape === 'hole' && !custom && key === 'diameter') continue;
      if (key === 'smooth') {
        const id = `f${++fieldSeq}`;
        out.push(h('label', { class: 'check field', for: id },
          h('input', { id, type: 'checkbox', checked: !!v, dataset: { key }, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), label));
        continue;
      }
      if (key === 'ends') {
        out.push(selectField(key, label, String(v), [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Sealed' }, { value: 'round', label: 'Domed' }], set));
        continue;
      }
      if (key === 'corners') {
        out.push(selectField(key, label, String(v), [{ value: 'smooth', label: 'Smooth curve' }, { value: 'bend', label: 'Bends' }, { value: 'sharp', label: 'Sharp (mitred)' }], set));
        continue;
      }
      if (key === 'bend_radii') continue;
      if (key === 'bend_radius' && n.shape !== 'sheet' && n.params.corners !== 'bend') continue;
      // bends of different sizes each have their own field, below
      if (key === 'bend_radius' && n.params.bend_radii?.length) continue;
      if (key === 'side') {
        // outside and inside go by its first bend
        const at = (n.params.line ?? []).map(([x, y]) => [x, y, 0] as Vec3);
        const first = at.findIndex((_, i) => i > 0 && i + 1 < at.length && turnAt(at, i).angle >= 0.5);
        const left = first < 0 || turnAt(at, first).axis![2] > 0;
        out.push(selectField(key, label, String(v), [{ value: left ? 'left' : 'right', label: 'The outside' }, { value: 'middle', label: 'The middle' }, { value: left ? 'right' : 'left', label: 'The inside' }], set));
        continue;
      }
      if (key === 'line') {
        out.push(outlineField(key, label, (v as Vec2[]) ?? [], set));
        continue;
      }
      if (key === 'path') {
        out.push(routeField(key, label, (v as Vec3[]) ?? [], set));
        const size = n.shape === 'pipe' ? n.params.diameter ?? 10 : 10;
        const all = n.params.bend_radius ?? 15;
        const line = centreLine(n.params.path ?? [], n.params.corners ?? 'smooth', n.params.bend_radii?.length ? cornerRadii(n.params.path?.length ?? 0, all, n.params.bend_radii) : all, size);
        const tight = Number.isFinite(line.tightest) ? `, tightest bend ${fmt(line.tightest, 1)} mm radius` : '';
        out.push(h('p', { class: 'muted small' }, `Route ${fmt(routeLength(line.path), 1)} mm long${tight}.`));
        continue;
      }
      if (key === 'profiles') {
        out.push(sectionsField(key, label, (v as LoftProfile[]) ?? [], set));
        continue;
      }
      if (key === 'items') {
        out.push(formsField(key, label, (v as SculptItem[]) ?? [], set));
        continue;
      }
      if (key === 'open_top') {
        if (!((n.params.wall ?? 0) > 0)) continue;
        const id = `f${++fieldSeq}`;
        out.push(h('label', { class: 'check field', for: id },
          h('input', { id, type: 'checkbox', checked: !!v, dataset: { key }, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), label));
        continue;
      }
      if (key === 'text') {
        const id = `f${++fieldSeq}`;
        const input = h('input', { id, type: 'text', value: String(v ?? ''), dataset: { key }, autocomplete: 'off', maxlength: 60 });
        input.addEventListener('change', () => { if (input.value.trim()) set(input.value); });
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
        out.push(h('div', { class: 'field wide' }, h('label', { for: id }, label), input));
        continue;
      }
      if (key === 'section') {
        out.push(selectField(key, label, String(v), SECTION_KINDS.map((k) => ({ value: k, label: SECTION_LABEL[k] ?? k })), set));
        continue;
      }
      if (key === 'size') out.push(selectField(key, label, String(v), HOLE_SIZES.map((s) => ({ value: s, label: s === CUSTOM_HOLE ? 'Any size' : s })), (val) => {
        // a hole of any size has no screw head
        edit(n.id, 'Change size', { params: (val === CUSTOM_HOLE ? { size: val, head: 'none', diameter: n.params.diameter ?? 6 } : { size: val }) as ShapeParams });
      }));
      else if (key === 'fit') out.push(selectField(key, label, String(v), [
        { value: 'close', label: 'Close clearance' }, { value: 'normal', label: 'Normal clearance' },
        { value: 'loose', label: 'Loose clearance' }, { value: 'tap', label: 'Tapped (tap drill)' }], set));
      else if (key === 'head') out.push(selectField(key, label, String(v), [
        { value: 'none', label: 'None' }, { value: 'counterbore', label: 'Counterbore' }, { value: 'countersink', label: 'Countersink' }], set));
      else if (key === 'points') out.push(outlineField(key, n.shape === 'revolve' ? 'Profile (radius, z)' : n.shape === 'profile_sweep' ? 'Profile (x, y), looking along the route' : 'Outline (x, y)', (v as Vec2[]) ?? [], set));
      else if (key === 'holes') continue;
      else if (typeof v === 'number') {
        const unit = UNIT[key] ?? 'mm';
        out.push(numberField(key, label, v, unit, set, { integer: key === 'teeth' || key === 'sides', lengths: unit === 'mm' }));
      }
    }
    return out;
  }

  /** The sides and bends of a bent sheet, or of a pipe with bends: each length, radius and angle on its own. */
  function bendsSection(n: PartNode): HTMLElement | null {
    if (n.route || (n.shape !== 'sheet' && n.shape !== 'pipe')) return null;
    const sheet = n.shape === 'sheet', p = n.params;
    const out = h('div', { class: 'comp-section bends-section' }, h('h3', {}, 'Bends'));
    const button = h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', title: 'Bend it in the view: click the line where it should bend, or drag a bend (B)', onclick: () => { if (app.tool?.kind !== 'bend') app.startTool('bend'); } }, svgIcon(ICONS.sheet, 14), 'Bend in the view'));
    const pts = sheet ? (p.line ?? []).map(([x, y]) => [x, y, 0] as Vec3) : p.path ?? [];
    if (!sheet && (p.corners !== 'bend' || pts.length < 2)) {
      out.append(h('p', { class: 'muted small' }, pts.length > 2 ? 'Its corners are a smooth curve or mitred. Bending it gives it straight runs with a round bend at each corner.' : 'Bend it anywhere along its length.'), button);
      return out;
    }
    const s = sheet ? sheetOf(p) : null;
    const radii = cornerRadii(pts.length, p.bend_radius ?? 0, p.bend_radii);
    const round = (x: number) => Math.round(x * 1e4) / 1e4 + 0;
    const put = (label: string, next: Vec3[] | null, r = radii) => edit(n.id, label, {
      params: { ...(next ? (sheet ? { line: next.map(([x, y]) => [round(x), round(y)] as Vec2) } : { path: next.map((q) => q.map(round) as Vec3) }) : {}), bend_radii: r },
    });
    const grid = h('div', { class: 'grid2' });
    const many = pts.length <= 14;
    for (let j = 0; many && j + 1 < pts.length; j++) {
      const long = s ? s.sides[j] : routeLength([pts[j], pts[j + 1]]);
      const side = numberField(`side.${j}`, `Side ${j + 1}`, Math.round(long * 100) / 100, 'mm', (v) => {
        if (!(v > 0)) return;
        put(`Change side ${j + 1}`, s ? withSide(p.line!, s, j, v).map(([x, y]) => [x, y, 0] as Vec3) : withRun(pts, j, v));
      });
      side.title = sheet ? 'Measured to the outside of its bends' : 'Between its corners, along the centre line';
      grid.append(side);
      const i = j + 1;
      if (i + 1 >= pts.length) break;
      grid.append(numberField(`angle.${i}`, `Bend ${i} angle`, Math.round(turnAt(pts, i).angle * 100) / 100, '°', (v) => {
        if (Math.abs(v) > 170) return;
        put(`Change bend ${i}`, withAngle(pts, i, v, [0, 0, 1], shorterEnd(pts, i)));
      }, { lengths: false }));
      if (pts.length > 3) {
        grid.append(numberField(`radius.${i}`, `Bend ${i} radius`, radii[i - 1], 'mm', (v) => put(`Change bend ${i}`, null, radii.map((r, k) => (k === i - 1 ? v : r)))), h('span', {}));
      }
    }
    out.append(grid);
    if (s) {
      const inside = [...new Set(s.bends.map((b) => fmt(b.neutral, 2)))];
      out.append(h('p', { class: 'muted small' }, s.bends.length
        ? `Cut ${fmt(s.flat, 1)} × ${fmt(p.width ?? 0, 1)} mm flat, then bend. Sides are measured to the outside; the neutral axis is ${inside.join(' or ')} mm from the inside of the bend.`
        : 'It has no bends yet: bend it in the view.'));
    }
    out.append(button);
    return out;
  }

  /** A body that is part of a circuit: which part it is, and the way back to the circuit. */
  function circuitSection(n: DocNode): HTMLElement | null {
    const c = circuitOf(app.store.doc, n.id), elec = n.kind === 'part' && n.shape === 'electronics';
    if (!c) return elec ? h('p', { class: 'muted small' }, 'The circuit this came from is no longer in the design, so it does nothing in Simulate.') : null;
    const p = c.parts.find((x) => x.body === n.id);
    return h('div', { class: 'comp-section' }, h('h3', {}, 'Circuit'),
      h('p', { class: 'muted small' }, p && !elec ? `${p.ref} of ${c.name}. Its circuit works it in Simulate.` : `Part of ${c.name}. Its code runs in Simulate, and changes to the circuit show up here.`),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', onclick: () => { app.setMode('circuit'); app.circuits.show(c.id, 'circuit'); } }, svgIcon(ICONS.circuit, 14), 'Open the circuit')));
  }

  /** Rounded and bevelled edges added with the Round tool. */
  function edgesSection(n: DocNode): HTMLElement | null {
    const list = n.edges ?? [];
    if ((n.parent && !list.length) || n.route || n.clip || n.component || n.hardware || (n.kind === 'part' && n.shape === 'electronics')) return null;
    const out = h('div', { class: 'comp-section edges-section' }, h('h3', {}, 'Edges'));
    // edges rounded before the body was cut or joined stay on the part they were rounded on
    const inner = n.kind === 'combine' ? getNode(app.store.doc, n.children[0]) : null;
    if (!list.length && inner?.edges?.length) {
      out.append(h('p', { class: 'muted small' }, `${inner.edges.length} rounded edge${inner.edges.length === 1 ? ' is' : 's are'} on ${inner.name}, from before it was ${n.kind === 'combine' && n.op === 'subtract' ? 'cut' : 'combined'}.`),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn small', type: 'button', onclick: () => app.store.select([inner.id]) }, `Change them on ${inner.name}`),
          h('button', { class: 'btn small', type: 'button', onclick: () => app.startTool('edges') }, svgIcon(ICONS.fillet, 14), 'Round more…')));
      return out;
    }
    if (!list.length) {
      out.append(h('p', { class: 'muted small' }, 'Round or bevel this body’s edges to soften them and make it stronger.'),
        h('div', { class: 'btn-row' }, h('button', { class: 'btn small', type: 'button', onclick: () => app.startTool('edges') }, svgIcon(ICONS.fillet, 14), 'Round edges…')));
      return out;
    }
    const setEdges = (label: string, fn: (edges: NonNullable<DocNode['edges']>) => NonNullable<DocNode['edges']>) =>
      app.tryApply(label, (d) => { const x = d.nodes[n.id]; const next = fn([...(x.edges ?? [])]); if (next.length) x.edges = next; else delete x.edges; });
    // edges of one kind and size are listed together
    const groups = new Map<string, number[]>();
    list.forEach((e, i) => { const k = `${e.kind}:${e.size}`; groups.set(k, [...(groups.get(k) ?? []), i]); });
    const ul = h('ul', { class: 'edge-list' });
    for (const [k, idx] of groups) {
      const [kind, size] = k.split(':');
      const what = `${idx.length} ${kind === 'round' ? 'rounded' : 'bevelled'} edge${idx.length === 1 ? '' : 's'}`;
      ul.append(h('li', {},
        numberField(`edge-${k}`, `${capital(what)}: ${kind === 'round' ? 'radius' : 'bevel'}`, Number(size), 'mm', (v) => {
          if (!(v > 0)) return;
          setEdges('Change edge size', (all) => all.map((e, i) => (idx.includes(i) ? { ...e, size: v } : e)));
        }),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove the ${what}`, title: 'Make these edges sharp again',
          onclick: () => setEdges('Remove rounded edges', (all) => all.filter((_e, i) => !idx.includes(i))) }, svgIcon(ICONS.trash, 14))));
    }
    out.append(ul, h('div', { class: 'btn-row' },
      h('button', { class: 'btn small', type: 'button', onclick: () => app.startTool('edges') }, svgIcon(ICONS.fillet, 14), 'Round more…')));
    return out;
  }

  /** Gears: add one that meshes, or put this one on a shaft. */
  function gearSection(n: DocNode): HTMLElement | null {
    if (n.parent || n.component || n.hardware) return null;
    const g = roundFeatures(app.store.doc, n.id).find((f) => f.kind === 'gear');
    if (!g) return null;
    let teeth = Math.max(8, Math.round(g.gear!.teeth * 2));
    const out = h('div', { class: 'comp-section gear-section' }, h('h3', {}, 'Gear'),
      h('p', { class: 'muted small' }, `Module ${fmt(g.gear!.module, 2)}: a gear meshes only with gears of the same module.`));
    const add = h('button', { class: 'btn small', type: 'button', onclick: () => app.addMeshingGear(n.id, teeth) }, svgIcon(ICONS.gear, 14), 'Add a meshing gear');
    out.append(h('div', { class: 'grid2' },
      numberField('mesh-teeth', 'Its teeth', teeth, '', (v) => { teeth = v; }, { integer: true, lengths: false })),
    h('div', { class: 'btn-row' }, add,
      h('button', { class: 'btn small', type: 'button', title: 'Click this gear’s bore, then a shaft', onclick: () => app.startTool('connect') }, svgIcon(ICONS.connect, 14), 'Put on a shaft…')),
    h('p', { class: 'muted small' }, `${teeth} teeth turns at ${fmt(g.gear!.teeth / teeth, 2)}× this gear’s speed. Change the number, then add it.`));
    return out;
  }

  /** Options, mounting and suggestions for a library component. */
  function componentSection(n: DocNode): HTMLElement | null {
    const doc = app.store.doc;
    if (n.hardware) {
      return h('div', { class: 'comp-section' },
        h('h3', {}, 'Fasteners'),
        h('p', { class: 'muted small' }, `${describeHardware(n.hardware)}, added by Mount. Deleting a mount's component does not delete these.`));
    }
    const tag = n.component;
    const def = tag && getComponent(tag.id);
    if (n.parent || !tag || !def) return null;
    let opts: Record<string, string>;
    try {
      opts = componentOptions(def, tag.options);
    } catch {
      return null;
    }
    const out = h('div', { class: 'comp-section' }, h('h3', {}, def.name));
    if (def.options?.length) {
      out.append(h('div', { class: 'grid2' }, def.options.map((o) => (o.range
        ? numberField(`opt-${o.key}`, o.label, Number(opts[o.key]), o.unit ?? 'mm', (v) => app.changeComponent(n.id, { [o.key]: String(v) }), { lengths: o.unit === undefined })
        : selectField(`opt-${o.key}`, o.label, opts[o.key], o.values.map((v) => ({ value: v, label: v })), (v) => app.changeComponent(n.id, { [o.key]: v }))))));
    }
    if (def.words) out.append(h('p', { class: 'muted small' }, def.words(opts)));
    const m = n.mount;
    if (m) {
      const plate = doc.nodes[m.plate];
      const parts = m.hardware.map((id) => doc.nodes[id]?.hardware).filter((x) => !!x).map((x) => describeHardware(x!));
      out.append(h('p', { class: 'small' },
        `Mounted on ${plate?.name ?? 'a body that has been deleted'} (${fmt(m.thickness, 2)} mm thick)${parts.length ? ` with ${parts.join(', ')}` : ''}.`));
      out.append(h('div', { class: 'btn-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => app.startMount(def.id, opts, n.id) }, 'Move to another face'),
        h('button', { class: 'btn', type: 'button', onclick: () => app.unmount(n.id) }, 'Remove mount')));
    } else if (def.mount) {
      out.append(h('div', { class: 'btn-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => app.startMount(def.id, opts, n.id) }, 'Mount on a face')),
      h('p', { class: 'muted small' }, 'Click a face of a plate: Kerf cuts the holes and adds the screws, washers and nuts.'));
    }
    const ideas = suggestionsFor(doc, n.id);
    if (ideas.length) {
      out.append(h('h4', {}, 'Fits this part'), h('ul', { class: 'suggestions' }, ideas.map((s) => h('li', {},
        h('div', {}, h('strong', {}, s.title), h('span', { class: 'muted small' }, s.detail)),
        h('button', {
          class: 'btn small', type: 'button', 'aria-label': `${s.action.kind === 'option' ? 'Use' : 'Add'} ${s.title}`,
          onclick: () => app.applySuggestion(n.id, s.id),
        }, s.action.kind === 'option' ? 'Use' : 'Add')))));
    }
    return out;
  }

  /** A cable laid by Route: where it runs, how tight it bends, and what to look at. */
  function routeSection(n: DocNode): HTMLElement | null {
    const doc = app.store.doc;
    if (n.clip) {
      const c = doc.nodes[n.clip.route];
      return h('div', { class: 'comp-section' }, h('h3', {}, 'Cable clip'),
        h('p', { class: 'muted small' }, `A nylon P-clip for ${n.clip.size}, added by Route${c ? ` to hold ${c.name}` : ''}. Screw it down with an M3 screw. Deleting the cable deletes its clips.`));
    }
    const t = n.route;
    if (!t || n.kind !== 'part') return null;
    const cable = cableType(t.cable);
    const end = (e: typeof t.from) => `${doc.nodes[e.body]?.name ?? 'a deleted part'}${e.terminal ? ` (${e.terminal === '+' ? '+' : '−'})` : ''}`;
    const length = pathLength(n.params.path ?? []) || t.length;
    const tight = t.minBend > 0 && t.minBend < cable.bend - 0.05;
    const row = (k: string, v: string, cls = '') => [h('dt', {}, k), h('dd', { class: cls }, v)];
    const mm = (v: number) => `${fmt(v, v < 10 ? 1 : 0)} mm`;
    const facts = h('dl', { class: 'facts' },
      row('From', end(t.from)), row('To', end(t.to)),
      row('Length', mm(length)),
      row('Tightest bend', t.minBend > 0 ? `${mm(t.minBend)} radius` : 'straight', tight ? 'bad' : ''),
      row('Bend limit', `${mm(cable.bend)} radius`),
      row('Clips', t.clips.length ? String(t.clips.length) : 'none'),
      ...(cable.kind === 'wire'
        ? [row('Resistance', `${fmt(length / 1000 * cable.ohmsPerM! * 1000, 1)} mΩ`), row('Carries', `up to ${cable.amps} A`)]
        : [row('Bore', mm(cable.bore!)), row('Pressure', `up to ${cable.bar} bar`)]),
      row('Mass', `${fmt(length / 1000 * cable.gPerM, 2)} g`));
    const sel = h('select', { id: `f${++fieldSeq}`, dataset: { key: 'cable' }, onchange: () => app.reroute(n.id, sel.value) },
      CABLES.filter((c) => c.kind === cable.kind).map((c) => h('option', { value: c.id, selected: c.id === cable.id }, c.name)));
    const out = h('div', { class: 'comp-section route-section' }, h('h3', {}, capital(cable.name)),
      h('div', { class: 'field wide' }, h('label', { for: sel.id }, t.pair ? 'Cable (changes both wires)' : 'Cable'), sel),
      facts);
    const stale = routeIsStale(doc, n.id);
    const notes = [...(stale ? ['One end has moved since it was routed. Route it again to follow it.'] : []), ...t.notes];
    if (notes.length) {
      out.append(h('ul', { class: 'dfm-issues' }, notes.map((x) => h('li', { class: 'dfm-issue warning' },
        h('div', { class: 'dfm-title' }, h('span', { class: 'dfm-dot', 'aria-hidden': 'true' }), h('span', { class: 'sr-only' }, 'Warning: '), h('span', {}, x))))));
    } else {
      out.append(h('p', { class: 'make-summary ok', role: 'status' }, svgIcon(ICONS.check, 15),
        `Keeps ${GAP.hot} mm from hot parts and ${GAP.moving} mm from moving ones, and bends no tighter than it should.`));
    }
    out.append(h('div', { class: 'btn-row' },
      h('button', { class: `btn${stale ? ' primary' : ''}`, type: 'button', onclick: () => app.reroute(n.id) }, 'Route again')),
    h('p', { class: 'muted small' }, 'Route again after moving parts. Deleting the cable deletes its clips too.'));
    return out;
  }

  /** How close Route may run cables to a body. */
  function keepClearField(n: DocNode): HTMLElement | null {
    if (n.parent || n.route || n.clip || n.hardware || (n.kind === 'part' && n.shape === 'hole')) return null;
    return selectField('keepClear', 'Cables keep', n.keepClear ?? 'auto', [
      { value: 'auto', label: 'Automatic' },
      { value: 'hot', label: `${GAP.hot} mm away (hot)` },
      { value: 'moving', label: `${GAP.moving} mm away (moves)` },
      { value: 'none', label: `${GAP.part} mm away` },
    ], (v) => app.tryApply('Change cable clearance', (d) => {
      const x = d.nodes[n.id];
      if (v === 'auto') delete x.keepClear; else x.keepClear = v as 'hot';
    }));
  }

  /** How the body will be made, and what would stop it being made that way. */
  function makeSection(n: DocNode): HTMLElement | null {
    const doc = app.store.doc;
    const bodyId = topLevelOf(doc, n.id);
    const b = doc.nodes[bodyId];
    if (!b || b.component || b.hardware || b.route || b.clip || (b.kind === 'part' && b.shape === 'hole')) return null;
    const { process, up } = makeOf(doc, bodyId), either = defaultProcess(b) === 'mould';
    const out = h('div', { class: 'comp-section make-section' },
      h('h3', {}, bodyId === n.id ? 'Manufacturing' : `Manufacturing: ${b.name}`));
    const grid = h('div', { class: 'make-fields' },
      // rubber is cast by hand or moulded, whichever costs less for the batch, unless one is asked for
      selectField('make', 'Made by', either && !b.make?.process ? 'either' : process, [...(either ? [{ value: 'either', label: 'Cast or moulded, by batch size' }] : []), ...PROCESSES.map((p) => ({ value: p as string, label: PROCESS_LABEL[p] }))],
        (v) => {
          const turned = b.make?.up ? { up: b.make.up } : {};
          app.setMake(bodyId, v !== 'either' ? { process: v as Process, ...turned } : b.make?.up ? turned : undefined);
        }));
    if (process === 'print') {
      grid.append(selectField('bed', 'Face on the bed', OPPOSITE[up], AXIS_DIRS.map((d) => ({ value: d, label: capital(FACE_NAME[d]) })),
        (v) => app.setMake(bodyId, { process, up: OPPOSITE[v as AxisDir] })));
    } else if (process === 'mould') {
      grid.append(selectField('pull', 'Mould opens along', up[1], ['z', 'x', 'y'].map((a) => ({ value: a, label: a.toUpperCase() })),
        (v) => app.setMake(bodyId, turnedMake(doc, bodyId, `+${v}` as AxisDir))));
    }
    out.append(grid);
    if (process === 'none') {
      out.append(h('p', { class: 'muted small' }, 'Kerf does not check this body. Choose how it will be made to check it for thin walls, deep holes and other problems.'));
      return out;
    }
    const report = app.dfmReport(bodyId);
    if (!report || app.dfmPending && report.process !== process) {
      out.append(h('p', { class: 'muted small' }, 'Checking…'));
      return out;
    }
    const problems = report.issues.filter((i) => i.severity !== 'info');
    const bad = problems.some((i) => i.severity === 'error');
    out.append(h('p', { class: `make-summary ${bad ? 'bad' : problems.length ? 'warn' : 'ok'}`, role: 'status' },
      svgIcon(problems.length ? ICONS.alert : ICONS.check, 15), report.summary));
    if (report.issues.length) {
      out.append(h('ul', { class: 'dfm-issues' }, report.issues.map((i) => {
        const focused = app.dfmFocus?.body === bodyId && app.dfmFocus.issue === i.id;
        return h('li', { class: `dfm-issue ${i.severity}`, 'aria-current': focused ? 'true' : null },
          h('button', {
            class: 'dfm-title', type: 'button', 'aria-expanded': String(focused),
            onclick: () => app.focusDfm(bodyId, focused ? null : i.id),
          }, h('span', { class: 'dfm-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'sr-only' }, i.severity === 'error' ? 'Problem: ' : i.severity === 'warning' ? 'Warning: ' : 'Note: '),
          h('span', {}, i.title)),
          focused ? h('p', { class: 'small' }, i.detail) : null,
          i.fix ? h('div', { class: 'dfm-fix' },
            h('button', { class: 'btn small', type: 'button', title: i.fix.change, onclick: () => app.fixDfm(bodyId, i.id) }, i.fix.label),
            focused ? h('span', { class: 'muted small' }, i.fix.change) : null) : null);
      })));
    } else {
      out.append(h('p', { class: 'muted small' }, makeFacts(report)));
    }
    const markId = `f${++fieldSeq}`;
    out.append(h('label', { class: 'check', for: markId },
      h('input', { id: markId, type: 'checkbox', checked: app.showDfmMarks, onchange: (e: Event) => app.setDfmMarksShown((e.target as HTMLInputElement).checked) }),
      'Mark problems on the selected part'));
    return out;
  }

  function info(n: DocNode): HTMLElement | null {
    if (n.parent || n.route) return null;
    const solid = app.evalResult?.bodies.get(n.id);
    if (!solid) return null;
    const mp = massProperties(app.store.doc, n.id, solid);
    const row = (k: string, v: string) => [h('dt', {}, k), h('dd', {}, v)];
    return h('dl', { class: 'facts' },
      row('Mass', `${fmt(mp.mass, mp.mass < 10 ? 2 : 1)} g`),
      row('Volume', `${fmt(mp.volume / 1000, 2)} cm³`),
      row('Size', mp.size.map((x) => fmt(x, 2)).join(' × ') + ' mm'),
      row('Surface', `${fmt(mp.area / 100, 1)} cm²`));
  }

  function render() {
    const doc = app.store.doc;
    const sel = app.store.selection.filter((id) => doc.nodes[id]);
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.key;
    const hadFocus = body.contains(document.activeElement);
    body.replaceChildren();
    if (sel.length === 0) {
      title.textContent = 'Properties';
      body.append(h('p', { class: 'muted' }, 'Select a part to edit its size, position and material. Type expressions like 25.4*2 or 1in.'));
      return;
    }
    if (sel.length > 1) {
      title.textContent = `${sel.length} selected`;
      const first = getNode(doc, sel[0]).name;
      const bodies = sel.filter((id) => doc.order.includes(id));
      const a = (label: string, title: string, moves: Parameters<typeof app.alignSelected>[0]) =>
        h('button', { class: 'btn small', type: 'button', title, onclick: () => app.alignSelected(moves, label) }, label);
      body.append(
        h('p', { class: 'muted' }, `The first one, ${first}, is the target: Cut removes the others from it, and the others line up with it.`),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn', type: 'button', onclick: () => app.combineSelected('union') }, 'Join'),
          h('button', { class: 'btn', type: 'button', onclick: () => app.combineSelected('subtract') }, 'Cut'),
          h('button', { class: 'btn', type: 'button', onclick: () => app.combineSelected('intersect') }, 'Intersect')));
      if (bodies.length >= 2) {
        body.append(h('div', { class: 'comp-section' }, h('h3', {}, `Line up with ${first}`),
          h('div', { class: 'btn-row wrap' },
            a('Centre inside', 'Middles in line, seen from above', [{ axis: 0, how: 'centre' }, { axis: 1, how: 'centre' }]),
            a('Centre on all axes', 'Middle on middle', [{ axis: 0, how: 'centre' }, { axis: 1, how: 'centre' }, { axis: 2, how: 'centre' }]),
            a('Stack on top', 'Centred, sitting on it', [{ axis: 0, how: 'centre' }, { axis: 1, how: 'centre' }, { axis: 2, how: 'after' }]),
            a('Put beside it', 'To the right, touching, on the same level', [{ axis: 0, how: 'after' }, { axis: 1, how: 'centre' }, { axis: 2, how: 'min' }])),
          h('p', { class: 'muted small' }, 'More ways to line up are under Align in the toolbar.')));
      }
      if (bodies.length === 2) {
        body.append(h('div', { class: 'comp-section' }, h('h3', {}, 'Connect'),
          h('p', { class: 'muted small' }, `Moves ${getNode(doc, bodies[1]).name} onto ${first} by a shaft and hole, or meshes two gears.`),
          h('div', { class: 'btn-row wrap' },
            h('button', { class: 'btn small', type: 'button', onclick: () => app.connectSelected('grip') }, 'Connect: grips'),
            h('button', { class: 'btn small', type: 'button', onclick: () => app.connectSelected('free') }, 'Connect: turns freely'))));
      }
      return;
    }
    const n = getNode(doc, sel[0]);
    title.textContent = n.component && !n.parent ? 'Component' : n.hardware ? 'Fasteners' : n.clip ? 'Cable clip'
      : n.kind === 'part' ? SHAPE_LABEL[n.shape] : n.kind === 'combine' ? 'Combined body' : n.pattern.type === 'mirror' ? 'Mirror' : 'Pattern';
    const nameId = `f${++fieldSeq}`;
    const name = h('input', { id: nameId, type: 'text', value: n.name, dataset: { key: 'name' }, autocomplete: 'off' });
    const commitName = () => { if (name.value.trim() && name.value !== n.name) edit(n.id, 'Rename', { name: name.value }); };
    name.addEventListener('change', commitName);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    body.append(h('div', { class: 'field wide' }, h('label', { for: nameId }, 'Name'), name));

    if (n.kind === 'part' && !n.route && !n.clip) body.append(h('div', { class: 'grid2' }, partFields(n)));
    const bent = n.kind === 'part' && !n.clip ? bendsSection(n) : null;
    if (bent) body.append(bent);
    const routed = routeSection(n);
    if (routed) body.append(routed);
    if (n.kind === 'combine' && !n.component && !n.hardware) {
      body.append(selectField('op', 'Operation', n.op, [
        { value: 'union', label: 'Join' }, { value: 'subtract', label: 'Cut' }, { value: 'intersect', label: 'Intersect' }],
      (v) => edit(n.id, 'Change operation', { op: v as 'union' })));
      body.append(h('p', { class: 'muted small' }, `Target: ${getNode(doc, n.children[0]).name}. Select an input in the parts list to edit it.`));
    }
    if (n.kind === 'pattern') {
      const p = n.pattern;
      const grid = h('div', { class: 'grid2' });
      if (p.type === 'linear') {
        grid.append(numberField('count', 'Count', p.count, '', (v) => edit(n.id, 'Edit pattern', { pattern: { count: v } }), { integer: true, lengths: false }));
        grid.append(numberField('count2', 'Rows', p.count2 ?? 1, '', (v) => edit(n.id, 'Edit pattern', { pattern: { count2: v, step2: p.step2 ?? [0, 20, 0] } }), { integer: true, lengths: false }));
        body.append(grid, vecFields('step', 'Spacing', p.step, 'mm', (v) => edit(n.id, 'Edit pattern', { pattern: { step: v } })));
        if ((p.count2 ?? 1) > 1) body.append(vecFields('step2', 'Row spacing', p.step2 ?? [0, 20, 0], 'mm', (v) => edit(n.id, 'Edit pattern', { pattern: { step2: v } })));
      } else if (p.type === 'circular') {
        grid.append(numberField('count', 'Count', p.count, '', (v) => edit(n.id, 'Edit pattern', { pattern: { count: v } }), { integer: true, lengths: false }));
        grid.append(numberField('angle', 'Sweep', p.angle, '°', (v) => edit(n.id, 'Edit pattern', { pattern: { angle: v } }), { lengths: false }));
        grid.append(selectField('axis', 'Axis', p.axis, [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }], (v) => edit(n.id, 'Edit pattern', { pattern: { axis: v as 'z' } })));
        body.append(grid);
      } else if (p.type === 'places') {
        const of = n.children.length === 1 ? getNode(doc, n.children[0]).name : `${n.children.length} parts`;
        body.append(h('p', { class: 'muted small' }, `${p.places.length} ${p.places.length === 1 ? 'copy' : 'copies'} of ${of}, laid on a surface and curved to fit it. Change ${of} in the parts list and they all change; ask the assistant for another layout.`));
      } else {
        grid.append(selectField('plane', 'Mirror plane', p.plane, [{ value: 'yz', label: 'YZ (left/right)' }, { value: 'xz', label: 'XZ (front/back)' }, { value: 'xy', label: 'XY (top/bottom)' }], (v) => edit(n.id, 'Edit pattern', { pattern: { plane: v as 'yz' } })));
        body.append(grid);
      }
    }

    const comp = componentSection(n);
    if (comp) body.append(comp);
    const wired = circuitSection(n);
    if (wired) body.append(wired);
    const gear = gearSection(n);
    if (gear) body.append(gear);
    const edges = edgesSection(n);
    if (edges) body.append(edges);

    const t = worldTransform(doc, n.id);
    // a cable follows its ends: it is moved by routing it again
    if (!n.route) body.append(
      vecFields('pos', 'Position', t.position, 'mm', (v) => edit(n.id, 'Move', { position: v })),
      vecFields('rot', 'Rotation', t.rotation, '°', (v) => edit(n.id, 'Rotate', { rotation: v })));

    if (!n.parent && !n.route && !(n.kind === 'part' && (n.shape === 'hole' || n.shape === 'electronics'))) {
      const groups = [...new Set(MATERIALS.map((m) => m.group))];
      const id = `f${++fieldSeq}`;
      const sel2 = h('select', { id, dataset: { key: 'material' }, onchange: () => edit(n.id, 'Change material', { material: sel2.value }) },
        groups.map((g) => h('optgroup', { label: g }, MATERIALS.filter((m) => m.group === g).map((m) => h('option', { value: m.id, selected: m.id === n.material }, m.name)))));
      const m = getMaterial(n.material);
      body.append(h('div', { class: 'field wide' }, h('label', { for: id }, 'Material'), sel2,
        h('div', { class: 'hint' }, `${m.density} g/cm³, E ${m.E} GPa, yield ${m.yield} MPa`)));
    }
    const keep = keepClearField(n);
    if (keep) body.append(keep);
    const facts = info(n);
    if (facts) body.append(facts);
    const make = makeSection(n);
    if (make) body.append(make);
    const err = app.evalResult?.errors.get(n.id);
    if (err) body.append(h('p', { class: 'error-note', role: 'alert' }, err));

    if (hadFocus && focusKey) {
      const again = body.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusKey)}"]`);
      again?.focus();
      if (again instanceof HTMLInputElement) again.select();
    }
  }

  return { el, render, isEditing: () => body.contains(document.activeElement) };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the check found, when it found nothing wrong. */
function makeFacts(r: DfmReport): string {
  const wall = r.minWall !== undefined ? `Thinnest wall ${fmt(r.minWall, 2)} mm.` : '';
  if (r.process === 'print') return `${wall} ${r.supportArea ? `${fmt(r.supportArea, 0)} mm² of small overhangs print without support.` : 'Nothing needs support.'}`.trim();
  if (r.process === 'fab') return 'Cut from bought tube, bar or sheet, then bent, drilled and welded.';
  if (r.process === 'cnc') {
    const sides = (r.setups ?? []).map((d) => FACE_NAME[d]);
    return `${wall} ${sides.length ? `Cut from the ${sides.length > 1 ? `${sides.slice(0, -1).join(', ')} and ${sides[sides.length - 1]}` : sides[0]}.` : ''}`.trim();
  }
  return `${wall} No undercuts, and every wall has draft.`.trim();
}
