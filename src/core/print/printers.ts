/**
 * Printers and filaments Kerf can prepare a print for. Sizes and limits are
 * the makers' published figures; speeds are conservative defaults that print
 * well without tuning, not each machine's top speed.
 */

/** How the printer wants its file. */
export type Flavor = 'marlin' | 'klipper' | 'prusa' | 'bambu';

export interface Printer {
  id: string;
  name: string;
  /** Build volume, mm. */
  bed: [number, number, number];
  nozzle: number;
  flavor: Flavor;
  /** Travel speed, mm/s, and acceleration, mm/s², for time estimates. */
  travel: number;
  accel: number;
  /** Fastest it prints walls and infill well, mm/s. */
  maxSpeed: number;
  /** Filament pulled back before a travel move, mm (long for Bowden tubes). */
  retract: number;
  /** A heated chamber or enclosure, which ABS and ASA need. */
  enclosed: boolean;
  /** Where its files go, said to the user. */
  howToPrint: string;
}

export const PRINTERS: Printer[] = [
  { id: 'bambu-a1-mini', name: 'Bambu Lab A1 mini', bed: [180, 180, 180], nozzle: 0.4, flavor: 'bambu', travel: 300, accel: 6000, maxSpeed: 200, retract: 0.8, enclosed: false, howToPrint: 'Open the 3MF in Bambu Studio, check it and send it to the printer.' },
  { id: 'bambu-a1', name: 'Bambu Lab A1', bed: [256, 256, 256], nozzle: 0.4, flavor: 'bambu', travel: 300, accel: 6000, maxSpeed: 200, retract: 0.8, enclosed: false, howToPrint: 'Open the 3MF in Bambu Studio, check it and send it to the printer.' },
  { id: 'bambu-p1s', name: 'Bambu Lab P1S / X1 Carbon', bed: [256, 256, 256], nozzle: 0.4, flavor: 'bambu', travel: 300, accel: 8000, maxSpeed: 220, retract: 0.8, enclosed: true, howToPrint: 'Open the 3MF in Bambu Studio, check it and send it to the printer.' },
  { id: 'prusa-mk4', name: 'Prusa MK4 / MK4S', bed: [250, 210, 220], nozzle: 0.4, flavor: 'prusa', travel: 180, accel: 2500, maxSpeed: 120, retract: 0.7, enclosed: false, howToPrint: 'Copy the G-code to a USB stick, or open the 3MF in PrusaSlicer.' },
  { id: 'prusa-mini', name: 'Prusa MINI+', bed: [180, 180, 180], nozzle: 0.4, flavor: 'prusa', travel: 150, accel: 1500, maxSpeed: 80, retract: 3.2, enclosed: false, howToPrint: 'Copy the G-code to a USB stick, or open the 3MF in PrusaSlicer.' },
  { id: 'ender-3-v3', name: 'Creality Ender-3 V3 SE / KE', bed: [220, 220, 250], nozzle: 0.4, flavor: 'marlin', travel: 200, accel: 2500, maxSpeed: 120, retract: 0.8, enclosed: false, howToPrint: 'Copy the G-code to the printer\'s memory card, or open the 3MF in Creality Print or Cura.' },
  { id: 'ender-3', name: 'Creality Ender-3 / Pro / V2', bed: [220, 220, 250], nozzle: 0.4, flavor: 'marlin', travel: 150, accel: 500, maxSpeed: 60, retract: 5, enclosed: false, howToPrint: 'Copy the G-code to the printer\'s memory card, or open the 3MF in Cura.' },
  { id: 'kobra-2', name: 'Anycubic Kobra 2', bed: [220, 220, 250], nozzle: 0.4, flavor: 'marlin', travel: 200, accel: 2500, maxSpeed: 120, retract: 0.8, enclosed: false, howToPrint: 'Copy the G-code to the printer\'s memory card, or open the 3MF in Anycubic Slicer or Cura.' },
  { id: 'voron-350', name: 'Voron 2.4 (350 mm)', bed: [350, 350, 340], nozzle: 0.4, flavor: 'klipper', travel: 300, accel: 5000, maxSpeed: 180, retract: 0.5, enclosed: true, howToPrint: 'Upload the G-code in Mainsail or Fluidd. It calls your PRINT_START and PRINT_END macros.' },
  { id: 'generic', name: 'Another printer (220 mm, Marlin)', bed: [220, 220, 220], nozzle: 0.4, flavor: 'marlin', travel: 150, accel: 1000, maxSpeed: 60, retract: 2, enclosed: false, howToPrint: 'Copy the G-code to the printer, or open the 3MF in your printer\'s slicer.' },
];

export interface Filament {
  id: string;
  name: string;
  /** g/cm³ */
  density: number;
  /** $/kg, a typical 1 kg spool. */
  price: number;
  nozzleTemp: number;
  bedTemp: number;
  /** Part cooling fan, 0 to 1. */
  fan: number;
  /** Most plastic the hot end can melt, mm³/s, which caps speed. */
  maxFlow: number;
  /** Warps without an enclosure. */
  needsEnclosure: boolean;
  /** Kerf's material ids this filament stands for. */
  materials: string[];
  note: string;
}

export const FILAMENTS: Filament[] = [
  { id: 'pla', name: 'PLA', density: 1.24, price: 20, nozzleTemp: 210, bedTemp: 60, fan: 1, maxFlow: 15, needsEnclosure: false, materials: ['pla'], note: 'Easy to print and stiff. Softens above about 55 °C, so not for hot places.' },
  { id: 'petg', name: 'PETG', density: 1.27, price: 22, nozzleTemp: 240, bedTemp: 80, fan: 0.4, maxFlow: 10, needsEnclosure: false, materials: ['petg'], note: 'Tougher than PLA and fine to about 70 °C. Strings a little.' },
  { id: 'abs', name: 'ABS', density: 1.04, price: 22, nozzleTemp: 250, bedTemp: 100, fan: 0, maxFlow: 12, needsEnclosure: true, materials: ['abs'], note: 'Heat resistant to about 90 °C, but warps and gives off fumes: print it enclosed.' },
  { id: 'asa', name: 'ASA', density: 1.07, price: 28, nozzleTemp: 255, bedTemp: 100, fan: 0.2, maxFlow: 12, needsEnclosure: true, materials: [], note: 'Like ABS but stands up to sunlight: good for outdoor parts. Print it enclosed.' },
  { id: 'tpu', name: 'TPU 95A (flexible)', density: 1.21, price: 35, nozzleTemp: 225, bedTemp: 50, fan: 0.6, maxFlow: 3.5, needsEnclosure: false, materials: ['tpu'], note: 'Rubbery: for grips, feet and seals. Print it slowly.' },
  { id: 'nylon', name: 'Nylon (PA)', density: 1.08, price: 45, nozzleTemp: 260, bedTemp: 80, fan: 0, maxFlow: 10, needsEnclosure: true, materials: ['nylon_pa12', 'acetal_pom'], note: 'Very tough and slippery, good for gears and hinges. Keep the spool dry.' },
  { id: 'pc', name: 'Polycarbonate', density: 1.2, price: 40, nozzleTemp: 270, bedTemp: 110, fan: 0, maxFlow: 10, needsEnclosure: true, materials: ['polycarbonate'], note: 'Strong and heat resistant to about 110 °C. Needs a hot, enclosed printer.' },
];

export interface Quality {
  id: 'draft' | 'standard' | 'fine';
  name: string;
  layer: number;
}

export const QUALITIES: Quality[] = [
  { id: 'draft', name: 'Draft, 0.28 mm layers', layer: 0.28 },
  { id: 'standard', name: 'Standard, 0.2 mm layers', layer: 0.2 },
  { id: 'fine', name: 'Fine, 0.12 mm layers', layer: 0.12 },
];

export type SupportMode = 'auto' | 'none';
export type Adhesion = 'skirt' | 'brim';

export interface PrintSettings {
  printer: string;
  filament: string;
  quality: Quality['id'];
  /** Sparse infill, 0 to 1. */
  infill: number;
  walls: number;
  supports: SupportMode;
  adhesion: Adhesion;
}

export const DEFAULT_PRINT: PrintSettings = {
  printer: 'bambu-a1', filament: 'pla', quality: 'standard', infill: 0.15, walls: 2, supports: 'auto', adhesion: 'skirt',
};

export const printerOf = (id: string) => PRINTERS.find((p) => p.id === id) ?? PRINTERS[PRINTERS.length - 1];
export const filamentOf = (id: string) => FILAMENTS.find((f) => f.id === id) ?? FILAMENTS[0];
export const qualityOf = (id: string) => QUALITIES.find((q) => q.id === id) ?? QUALITIES[1];
/** The filament a design material is printed in. */
export const filamentFor = (material: string) => FILAMENTS.find((f) => f.materials.includes(material));
