/**
 * A print job from start to finish: which bodies, turned and packed onto
 * plates, sliced, with time, filament and cost, and the things worth knowing
 * before printing (support, warping, parts that would be better machined).
 */
import type { GeometryEngine } from '../kernel';
import type { Doc } from '../types';
import { getNode } from '../doc';
import { getMaterial } from '../materials';
import { layoutPlates, plateSolid, printableBodies, type PlateLayout, type PrintItem } from './layout';
import { slice, sliceOptions, type Layer } from './slicer';
import { toGcode, type PrintStats } from './gcode';
import { filamentFor, filamentOf, printerOf, qualityOf, type Filament, type Printer, type PrintSettings } from './printers';

export interface PlateResult {
  layers: Layer[];
  stats: PrintStats;
}

export interface PrintJob {
  settings: PrintSettings;
  printer: Printer;
  filament: Filament;
  layout: PlateLayout;
  plates: PlateResult[];
  /** All plates together. */
  total: { seconds: number; grams: number; cost: number; filament: number };
  warnings: string[];
}

/** Which bodies to print by default, and the filament the design's materials suggest. */
export function defaultItems(doc: Doc): { items: PrintItem[]; filament?: string } {
  const ids = printableBodies(doc);
  const plastic = ids.filter((id) => getMaterial(getNode(doc, id).material).group === 'Plastic' || getNode(doc, id).material === 'tpu' || getNode(doc, id).make?.process === 'print');
  const chosen = plastic.length ? plastic : ids;
  const mats = chosen.map((id) => filamentFor(getNode(doc, id).material)?.id).filter(Boolean) as string[];
  return { items: chosen.map((id) => ({ id, copies: 1, orient: 'best' })), filament: mats[0] };
}

/** Turns, packs and (unless `layoutOnly`) slices. */
export async function preparePrint(
  doc: Doc, engine: GeometryEngine, items: PrintItem[], settings: PrintSettings,
  opts: { layoutOnly?: boolean; onProgress?: (f: number, what: string) => void; signal?: AbortSignal } = {},
): Promise<PrintJob> {
  const printer = printerOf(settings.printer);
  const filament = filamentOf(settings.filament);
  const quality = qualityOf(settings.quality);
  const layout = layoutPlates(doc, engine, items.filter((i) => i.copies > 0), printer, { brim: settings.adhesion === 'brim' });
  const warnings = [...layout.notes];
  if (filament.needsEnclosure && !printer.enclosed) {
    warnings.push(`${filament.name} tends to warp and crack on an open printer like the ${printer.name}. Print it in an enclosure, use a brim, or choose PETG.`);
  }
  const metal = items.filter((it) => it.copies > 0 && doc.nodes[it.id] && !['Plastic', 'Rubber and foam'].includes(getMaterial(doc.nodes[it.id].material).group)).map((it) => doc.nodes[it.id]);
  if (metal.length) {
    const list = metal.slice(0, 3).map((n) => n.name);
    if (metal.length > 3) list.push(`${metal.length - 3} more`);
    const names = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
    const mat = getMaterial(metal[0].material).name;
    warnings.push(`${names} ${metal.length > 1 ? 'are' : 'is'} ${metal.every((n) => n.material === metal[0].material) ? mat : 'metal or wood'} in the design. Printed in ${filament.name} ${metal.length > 1 ? 'they' : 'it'} will be lighter and bend more: fine for trying the design out.`);
  }
  for (const pl of layout.plates) {
    for (const p of pl) {
      if (p.copy) continue;
      if (p.support > 100 && settings.supports === 'none') warnings.push(`${p.name} has ${Math.round(p.support)} mm² leaning out past 45° and supports are off: those faces will sag or fail. Turn supports on.`);
      else if (p.support > 400) warnings.push(`${p.name} needs support under about ${Math.round(p.support)} mm² even turned ${p.how}: it will use more filament and leave rough faces where the support comes off.`);
      if (p.base < 30 && p.size[2] > 15) warnings.push(`${p.name} stands on only ${Math.round(p.base)} mm² of the bed, so it may come loose. A brim helps.`);
    }
  }
  const plates: PlateResult[] = [];
  if (!opts.layoutOnly) {
    const so = sliceOptions({ layer: quality.layer, nozzle: printer.nozzle, walls: settings.walls, infill: settings.infill, supports: settings.supports === 'auto', adhesion: settings.adhesion });
    for (let i = 0; i < layout.plates.length; i++) {
      const solid = plateSolid(doc, engine, layout.plates[i]);
      if (!solid) continue;
      try {
        const what = layout.plates.length > 1 ? `Slicing plate ${i + 1} of ${layout.plates.length}` : 'Slicing';
        const layers = await slice(solid, so, (f) => opts.onProgress?.((i + f) / layout.plates.length, what), opts.signal);
        const { stats } = toGcode(layers, { printer, filament, settings, lineWidth: so.lineWidth, title: doc.name });
        plates.push({ layers, stats });
      } finally {
        solid.delete();
      }
    }
  }
  const total = plates.reduce((t, p) => ({
    seconds: t.seconds + p.stats.seconds, grams: t.grams + p.stats.grams, cost: t.cost + p.stats.cost, filament: t.filament + p.stats.filament,
  }), { seconds: 0, grams: 0, cost: 0, filament: 0 });
  return { settings, printer, filament, layout, plates, total, warnings };
}

/** The G-code for one sliced plate. */
export function plateGcode(job: PrintJob, plate: number, title: string): string {
  const so = sliceOptions({ layer: qualityOf(job.settings.quality).layer, nozzle: job.printer.nozzle, walls: job.settings.walls, infill: job.settings.infill, supports: job.settings.supports === 'auto', adhesion: job.settings.adhesion });
  return toGcode(job.plates[plate].layers, { printer: job.printer, filament: job.filament, settings: job.settings, lineWidth: so.lineWidth, title, text: true }).gcode;
}
