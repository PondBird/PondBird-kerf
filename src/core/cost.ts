/**
 * Cost, lead time and carbon estimates for a design.
 *
 * Everything here is an estimate from typical published prices and rates, not
 * a quote. Live supplier stock and lead times need a distributor's API key,
 * which a public web page cannot keep secret, so Kerf links to a stock search
 * instead (see `stockSearchUrl`).
 *
 * - Made parts: material (stock for machining, filament for printing, pellets
 *   for moulding) plus machine time and, per batch, setups or the mould tool.
 *   Parts of the same shape share them. Rubber is cast by hand in printed
 *   moulds until there are enough pieces to pay for a metal one.
 * - Bought parts: typical one-off prices from distributors, cheaper in bulk.
 * - Carbon: cradle to gate, in kg CO2e: the material's embodied carbon,
 *   electricity to make the part, and a typical figure for each bought part.
 *   Shipping, use and end of life are not included.
 */
import type { Manifold } from 'manifold-3d';
import type { Doc, DocNode, HardwareTag, Process } from './types';
import type { GeometryEngine } from './kernel';
import type { DfmReport } from './dfm';
import { makeOf } from './dfm';
import { isCable, sayStock, stockOf } from './stock';
import { getMaterial } from './materials';
import { compareShapes, shapePrint, type ShapePrint } from './alike';
import { massProperties } from './analysis';
import { CHAINS } from './chain';
import { getComponent, knownKg } from './components';
import { cableType, pathLength } from './route';
import { elecKg, elecPrice } from '../circuit/electronics';

/** Batch sizes the estimate can be made for. */
export const QUANTITIES = [1, 10, 100, 1000] as const;

/** kg CO2e per kWh of electricity: a rough world average. */
export const GRID_CO2 = 0.4;

/** Rates used for making parts, so they can be shown next to the estimate. */
export const RATES = {
  /** FDM printer, $/h: electricity, wear and a little attention. */
  print: 4,
  /** Printed mass as a share of the solid: about 3 walls and 25 % infill. */
  printFill: 0.6,
  /** Grams an FDM printer lays down per hour at 0.2 mm layers. */
  printRate: 15,
  /** Printer power, kW. */
  printKw: 0.15,
  /** CNC machining, $/h with an operator. */
  cnc: 80,
  /** Per batch: programming, and fixturing for each side it is cut from. */
  cncProgram: 60,
  cncSetup: 50,
  /** Minutes to load, clamp and deburr, per side, per part. */
  cncHandling: 5,
  /** Machine power while cutting, kW. */
  cncKw: 3,
  /** Stock left round the part on every side, mm. */
  cncStock: 3,
  /** Surface a finishing pass covers, cm²/min. */
  cncFinish: 40,
  /** Plain cylinders, tubes and blocks: sawn from bar or plate and faced, minutes and setup $ a batch. */
  sawMinutes: 4,
  sawSetup: 20,
  /** Cutting, bending, drilling and welding stock, $/h, and minutes for each piece cut, bend, hole and weld. */
  fab: 70,
  fabCut: 3,
  fabBend: 3,
  fabHole: 2,
  fabWeld: 6,
  /** Injection moulding machine, $/h. */
  mould: 50,
  /** Electricity per kg of plastic moulded, kWh. */
  mouldKwhPerKg: 1.5,
  /** Embodied carbon of a small aluminium mould tool, kg CO2e. */
  mouldToolCo2: 150,
  /** Rubber cast by hand: minutes to mix, pour, open and trim each piece, at the workshop's rate. */
  castMinutes: 15,
  /** A printed mould: its wall all round the piece, mm, and how many pieces it lasts for. */
  castWall: 5,
  castLife: 25,
} as const;

/**
 * Per material: stock price ($/kg, bar or plate for metals, filament for
 * printing plastics), pellet price for moulding ($/kg), embodied carbon
 * (kg CO2e/kg, cradle to gate, typical values from the ICE database and
 * producers' declarations) and roughing removal rate on a small mill (cm³/min).
 * Rubbers also have the price of the two-part liquid that is cast by hand
 * ($/kg, between what a gallon and a pint kit work out at).
 */
interface MaterialData { kg: number; pellet?: number; pour?: number; co2: number; mrr: number }
const MATERIAL_DATA: Record<string, MaterialData> = {
  aluminum_6061: { kg: 9, co2: 12, mrr: 40 },
  aluminum_7075: { kg: 16, co2: 13, mrr: 35 },
  steel_1018: { kg: 2.5, co2: 1.9, mrr: 12 },
  steel_4140: { kg: 4, co2: 2.4, mrr: 10 },
  stainless_304: { kg: 7, co2: 6.2, mrr: 8 },
  stainless_316: { kg: 9, co2: 7, mrr: 7 },
  brass_c360: { kg: 11, co2: 3.9, mrr: 45 },
  copper_c110: { kg: 14, co2: 3.8, mrr: 20 },
  titanium_ti64: { kg: 70, co2: 40, mrr: 4 },
  pla: { kg: 22, pellet: 3, co2: 2, mrr: 50 },
  petg: { kg: 24, pellet: 3, co2: 3, mrr: 50 },
  abs: { kg: 22, pellet: 2.5, co2: 3.8, mrr: 50 },
  nylon_pa12: { kg: 60, pellet: 8, co2: 7.5, mrr: 50 },
  acetal_pom: { kg: 40, pellet: 3.5, co2: 3.8, mrr: 60 },
  polycarbonate: { kg: 30, pellet: 4, co2: 7.6, mrr: 50 },
  tpu: { kg: 35, pellet: 6, co2: 4.5, mrr: 30 },
  rubber: { kg: 6, pellet: 3, pour: 30, co2: 3.2, mrr: 30 },
  silicone: { kg: 15, pellet: 8, pour: 40, co2: 4, mrr: 30 },
  eva_foam: { kg: 8, co2: 2.5, mrr: 200 },
  oak: { kg: 5, co2: 0.9, mrr: 80 },
  // cut from sheet and ground to shape
  glass: { kg: 4, co2: 1.4, mrr: 6 },
  glass_tinted: { kg: 8, co2: 1.8, mrr: 6 },
};
const materialData = (id: string | undefined) => MATERIAL_DATA[getMaterial(id).id] ?? MATERIAL_DATA.aluminum_6061;

/** Typical working days before parts arrive. */
const LEAD = { print: 1, cnc: 7, mouldTool: 25, bought: 3 } as const;

export interface CostLine {
  key: string;
  /** Bodies this line covers. */
  ids: string[];
  name: string;
  kind: 'made' | 'bought';
  /** How it is made or bought, in a few words. */
  how: string;
  /** How many go into one assembly. */
  qty: number;
  /** Cost of one piece at this batch size, without the one-off costs, $. */
  unit: number;
  /** One-off cost per batch: programming, setups, the mould tool, $. */
  setup: number;
  /** kg CO2e per piece: from its material, from making it, from a bought part. */
  co2Material: number;
  co2Making: number;
  co2Bought: number;
  /** Mass of one piece, g. */
  mass: number;
  /** Working days until this line is ready. */
  lead: number;
  /** What the estimate is made of, one line. */
  detail: string;
  /** Words to search a distributor's catalogue for, for bought parts. */
  search?: string;
}

export interface CostReport {
  quantity: number;
  lines: CostLine[];
  /** Cost of one assembly at this batch size, one-off costs shared out, $. */
  perUnit: number;
  /** One-off costs in the batch, $. */
  setup: number;
  /** The whole batch, $. */
  batch: number;
  /** kg CO2e per assembly. */
  co2: { material: number; making: number; bought: number; total: number };
  /** Working days for the slowest line, and which it is. */
  lead: { days: number; what: string };
  /** g per assembly. */
  mass: number;
  notes: string[];
}

/** Opens a search on Octopart, which lists distributors' current stock and prices. */
export function stockSearchUrl(terms: string): string {
  return `https://octopart.com/search?q=${encodeURIComponent(terms)}`;
}

/** Distributors' price breaks: a share of the one-off price. */
function priceBreak(q: number): number {
  return q >= 1000 ? 0.5 : q >= 100 ? 0.65 : q >= 10 ? 0.85 : 1;
}

const sizeOf = (size: string) => Number(size.replace(/^M/, '')) || 3;
/** Mass of a steel screw, g: the shank and a socket head. */
const screwMass = (d: number, L: number) => 0.785 * d * d * (L + 1.2 * d) * 7.85e-3;

interface Bought { name: string; price: number; mass: number; co2: number; search: string; detail?: string }

function hardwarePrice(kind: HardwareTag['kind'], size: string, length?: number): Bought {
  const d = sizeOf(size);
  const base = d <= 2.5 ? 0.08 : d <= 3 ? 0.08 : d <= 4 ? 0.1 : d <= 5 ? 0.12 : d <= 6 ? 0.16 : 0.28;
  const L = length ?? 10;
  // zinc-plated steel: about 3 kg CO2e/kg
  switch (kind) {
    case 'screw': {
      const m = screwMass(d, L);
      return { name: `${size} × ${L} socket head screw`, price: base * (1 + L / 40), mass: m, co2: m / 1000 * 3, search: `${size} x ${L} socket head cap screw` };
    }
    case 'nut': {
      const m = 0.8 * d * d * d * 7.85e-3 * 0.55;
      return { name: `${size} hex nut`, price: base * 0.4, mass: m, co2: m / 1000 * 3, search: `${size} hex nut` };
    }
    case 'washer': {
      const m = 0.785 * (4 * d * d - d * d) * 0.2 * d * 7.85e-3;
      return { name: `${size} washer`, price: base * 0.25, mass: m, co2: m / 1000 * 3, search: `${size} flat washer` };
    }
    case 'standoff': {
      // brass hex standoffs
      const m = 0.9 * (d + 2) * (d + 2) * L * 8.5e-3 * 0.7;
      return { name: `${size} × ${L} standoff`, price: 0.2 + L * 0.01, mass: m, co2: m / 1000 * 3.9, search: `${size} x ${L}mm hex standoff` };
    }
  }
}

/** Typical one-off price, mass and carbon of a library component. */
function componentPrice(id: string, o: Record<string, string>, fallbackName: string): Bought {
  switch (id) {
    case 'dc-motor-130': return { name: '130 size DC motor', price: 1.2, mass: 18, co2: 0.25, search: '130 DC motor' };
    case 'n20-gear-motor': return { name: `N20 gear motor, ${o.speed ?? '100'} rpm`, price: 4.5, mass: 10, co2: 0.15, search: `N20 gear motor ${o.speed ?? '100'} rpm` };
    case 'tt-gear-motor': return { name: 'TT gear motor', price: 2, mass: 30, co2: 0.35, search: 'TT gear motor 1:48' };
    case 'tt-wheel': return { name: 'Robot wheel, 65 mm', price: 1.2, mass: 38, co2: 0.2, search: 'TT motor wheel 65mm' };
    case 'ball-caster': return { name: 'Ball caster', price: 1.8, mass: 12, co2: 0.08, search: 'ball caster robot' };
    case 'mg996r-servo': return { name: 'MG996R servo', price: 7, mass: 55, co2: 0.9, search: 'MG996R servo' };
    case 'stepper-28byj-48': return { name: '28BYJ-48 geared stepper', price: 3, mass: 34, co2: 0.5, search: '28BYJ-48 5V stepper' };
    case 'dc-motor-540': return { name: '540 size DC motor', price: 6, mass: 160, co2: 1.8, search: 'RS-540 DC motor' };
    case 'dc-motor-775': return { name: '775 size DC motor', price: 9, mass: 330, co2: 3.6, search: '775 DC motor' };
    case 'sg90-servo': return { name: 'SG90 micro servo', price: 2.5, mass: 9, co2: 0.2, search: 'SG90 servo' };
    case 'nema-17':
    case 'nema-23': {
      const big = id === 'nema-23';
      const geared = o.gearbox && o.gearbox !== 'None';
      return {
        name: `NEMA ${big ? 23 : 17} stepper${o.length ? `, ${o.length} mm` : ''}${geared ? `, ${o.gearbox} gearbox` : ''}`,
        price: (big ? 25 : 12) + (geared ? (big ? 45 : 25) : 0),
        mass: (big ? 700 : 280) + (geared ? (big ? 700 : 300) : 0),
        co2: (big ? 7 : 2.8) + (geared ? (big ? 6 : 2.5) : 0),
        search: `NEMA ${big ? 23 : 17} stepper motor${geared ? ` planetary gearbox ${o.gearbox}` : ''}`,
      };
    }
    case 'ball-bearing': {
      const size = o.size ?? '608';
      const dims: Record<string, [number, number, number]> = {
        '623': [3, 10, 4], '625': [5, 16, 5], '688': [8, 16, 5], '608': [8, 22, 7],
        '6000': [10, 26, 8], '6001': [12, 28, 8], '6200': [10, 30, 9], '6201': [12, 32, 10], '6202': [15, 35, 11], '6203': [17, 40, 12],
      };
      const [d, D, w] = dims[size] ?? [8, 22, 7];
      const m = 0.785 * (D * D - d * d) * w * 7.85e-3 * 0.55;
      return { name: `${size} ball bearing`, price: 0.5 + D * 0.03, mass: m, co2: m / 1000 * 3.5, search: `${size} ball bearing` };
    }
    case 'socket-head-screw': return hardwarePrice('screw', o.size ?? 'M3', Number(o.length ?? 10));
    case 'screw': {
      const h = o.head ?? 'Pan', b = hardwarePrice('screw', o.size ?? 'M4', Number(o.length ?? 20)), say = { Pan: 'pan head screw', Countersunk: 'countersunk screw', Button: 'button head screw', Socket: 'socket head screw', Hex: 'hex bolt' }[h] ?? 'screw';
      return { ...b, name: `${o.size} × ${o.length} ${say}`, search: `${o.size} x ${o.length} ${say.replace('socket head', 'socket head cap')}` };
    }
    case 'spring': {
      const w = Number(o.wire ?? 1.5), D = Number(o.diameter ?? 15), m = 0.785 * w * w * Math.PI * (D - w) * Number(o.coils ?? 8) * 7.85e-3;
      return { name: `Compression spring Ø${o.diameter} × ${o.length}, ${o.wire} mm wire`, price: 0.35 + m * 0.02, mass: m, co2: m / 1000 * 3, search: `compression spring ${o.wire}mm wire ${o.diameter}mm OD ${o.length}mm` };
    }
    case 'hex-nut': return hardwarePrice('nut', o.size ?? 'M3');
    case 'washer': return hardwarePrice('washer', o.size ?? 'M3');
    case 'standoff': return hardwarePrice('standoff', o.size ?? 'M3', Number(o.length ?? 10));
    case 'shaft-coupling': return { name: `Shaft coupling ${o.bore1 ?? 5} to ${o.bore2 ?? 8} mm`, price: 3, mass: 15, co2: 0.2, search: `shaft coupling ${o.bore1 ?? 5}mm ${o.bore2 ?? 8}mm` };
    case 't-slot-2020': {
      const L = Number(o.length ?? 200);
      // about 0.5 kg/m of extruded aluminium at about 10 kg CO2e/kg
      return { name: `2020 T-slot extrusion, ${L} mm`, price: 1 + 6 * L / 1000, mass: 0.5 * L, co2: 0.5 * L / 1000 * 10, search: '2020 aluminum extrusion', detail: 'cut to length' };
    }
    case 'arduino-uno': return { name: 'Arduino Uno', price: 27, mass: 25, co2: 3, search: 'Arduino Uno Rev3' };
    case 'raspberry-pi-4': return { name: 'Raspberry Pi 4', price: 55, mass: 46, co2: 6, search: 'Raspberry Pi 4 Model B' };
    case 'hc-sr04': return { name: 'HC-SR04 ultrasonic sensor', price: 3.5, mass: 9, co2: 0.6, search: 'HC-SR04 ultrasonic sensor' };
    case 'limit-switch': return { name: 'Micro limit switch with lever', price: 1.2, mass: 2, co2: 0.05, search: 'micro switch lever KW12' };
    case 'push-button': return { name: `${o.color ?? 'Red'} 16 mm push button`, price: 2.5, mass: 10, co2: 0.1, search: '16mm momentary push button' };
    case 'potentiometer': return { name: '10 kΩ potentiometer, 16 mm', price: 1.5 + (o.knob === 'None' ? 0 : 0.8), mass: 12, co2: 0.1, search: '16mm potentiometer 10k linear' };
    case 'led-5mm': return { name: `${o.color ?? 'Red'} 5 mm LED`, price: 0.1, mass: 0.35, co2: 0.01, search: `5mm LED ${(o.color ?? 'red').toLowerCase()}` };
    case 'cooling-fan': {
      const s = Number(o.size ?? 40);
      return { name: `${s} mm fan`, price: 2.5 + s * 0.04, mass: s * s * 0.004, co2: 0.1 + s * 0.004, search: `${s}mm DC fan` };
    }
    case 'battery': {
      const t = o.type ?? 'AA';
      const cells: Record<string, [number, number, number]> = { AA: [0.5, 23, 0.1], AAA: [0.45, 11.5, 0.07], '18650': [5, 47, 0.9], '9V': [2.5, 46, 0.3], CR2032: [0.4, 3, 0.02] };
      const [price, mass, co2] = cells[t] ?? cells.AA;
      return { name: `${t} battery`, price, mass, co2, search: `${t} battery` };
    }
    // engines, chain drives and kart parts: about what they cost one at a time, steel and aluminium at 3 to 6 kg CO2e/kg
    case 'petrol-engine': return o.size === '390 cc' ? { name: '390 cc petrol engine', price: 420, mass: 31500, co2: 160, search: '390cc horizontal shaft engine 1 inch keyed shaft' } : { name: '212 cc petrol engine', price: 170, mass: 16000, co2: 85, search: '212cc horizontal shaft engine 3/4 inch keyed shaft' };
    case 'electric-kart-motor': return { name: 'MY1020 motor, 48 V 1000 W', price: 95, mass: 5100, co2: 30, search: 'MY1020 48V 1000W brushed motor' };
    case 'centrifugal-clutch': return { name: `Centrifugal clutch, ${o.type}`, price: 35, mass: 1400, co2: 5, search: `centrifugal clutch ${(o.type ?? '').replace(/,/g, '')}` };
    case 'sprocket': {
      const t = Number(o.teeth ?? 60), c = CHAINS[o.chain ?? '#35'] ?? CHAINS['#35'], r = c.pitch * t / (2 * Math.PI), m = Math.PI * r * r * c.tooth * 7.85e-3 * 0.8 + 60;
      return { name: `${t}-tooth ${o.chain ?? '#35'} sprocket, ${o.bore ?? ''} bore`, price: 9 + m * 0.018, mass: m, co2: m / 1000 * 3, search: `${o.chain ?? '#35'} sprocket ${t} tooth ${(o.bore ?? '').replace(' in', ' inch')} bore keyed` };
    }
    case 'keyed-shaft': {
      const inch: Record<string, number> = { '1/2 in': 12.7, '5/8 in': 15.875, '3/4 in': 19.05, '1 in': 25.4, '1-1/4 in': 31.75 }, d = inch[o.diameter] ?? (Number.parseFloat(o.diameter) || 25.4), L = Number(o.length ?? 1000);
      const m = 0.785 * d * d * L * 7.85e-3;
      return { name: `${o.diameter} keyed shaft, ${L} mm`, price: 6 + m * 0.011, mass: m, co2: m / 1000 * 3, search: `${(o.diameter ?? '').replace(' in', ' inch')} keyed shaft ${L}mm`, detail: 'cut to length' };
    }
    case 'pillow-block': {
      const m: Record<string, number> = { '3/4 in': 660, '20 mm': 660, '25 mm': 800, '1 in': 800, '30 mm': 1300, '1-1/4 in': 1300, '40 mm': 2000 }, g = m[o.bore] ?? 800;
      return { name: `Pillow block bearing, ${o.bore}`, price: 6 + g * 0.007, mass: g, co2: g / 1000 * 3.5, search: `UCP pillow block bearing ${(o.bore ?? '').replace(' in', ' inch')}` };
    }
    case 'steering-wheel': return { name: 'Kart steering wheel, 300 mm', price: 32, mass: 900, co2: 5, search: 'go kart steering wheel 300mm 3 bolt' };
    case 'kart-seat': return { name: 'Kart seat', price: 48, mass: 3200, co2: 13, search: 'go kart seat plastic' };
    case 'kart-tyre': return { name: `Kart tyre ${o.size}`, price: o.size?.startsWith('11') ? 38 : 28, mass: o.size?.startsWith('11') ? 2200 : 1400, co2: 7, search: `${o.size} go kart tire` };
    case 'kart-wheel': return { name: `5 inch kart wheel, ${o.bore}`, price: o.size?.startsWith('11') ? 45 : 32, mass: o.size?.startsWith('11') ? 3300 : 2600, co2: o.size?.startsWith('11') ? 30 : 24, search: `5 inch go kart rim ${(o.bore ?? '').replace(' in', ' inch').replace(',', '')}` };
    default:
      return { name: fallbackName, price: 5, mass: 50, co2: 1, search: fallbackName, detail: 'no price data: a placeholder of $5' };
  }
}

/** Price per metre, end fittings, and carbon per kg of a cable type. */
function cablePrice(id: string): { perM: number; fitting: number; co2PerKg: number; search: string } {
  const c = cableType(id);
  if (c.kind === 'wire') return { perM: { 'wire-26': 0.15, 'wire-22': 0.2, 'wire-18': 0.35, 'wire-14': 0.8 }[id] ?? 0.3, fitting: 0.05, co2PerKg: 5, search: `${c.name.replace(/ wire$/, '')} hook-up wire` };
  if (c.kind === 'tube') return { perM: { 'pu-4': 0.6, 'pu-6': 0.8, 'pu-8': 1.1 }[id] ?? 1, fitting: 1.5, co2PerKg: 4.5, search: `${c.od}mm polyurethane tubing` };
  return { perM: id === 'hose-6' ? 15 : 12, fitting: id === 'hose-6' ? 10 : 8, co2PerKg: 4, search: `${c.name.replace(/"/g, ' inch')}` };
}

/** "a" or "an" before a price as it is read out: an $8,260 mould, an $18 one. */
const aOr = (v: number) => (/^(8|11(,|$)|18(,|$))/.test(money(v).slice(1).replace(/\..*/, '')) ? 'an' : 'a');
const money = (v: number) => (v >= 100 ? `$${Math.round(v).toLocaleString('en')}` : `$${v.toFixed(2)}`);

interface Made { unit: number; setup: number; co2Material: number; co2Making: number; mass: number; lead: number; how: string; detail: string; waste?: number }

/** Rubber mixed from two liquids and poured by hand into 3D printed moulds: how `all` pieces are made when they are few. */
function castCost(mass: number, area: number, all: number, md: MaterialData, name: string): Made & { /** Share of a mould that each piece uses up. */ perCast: number } {
  const moulds = Math.ceil(all / RATES.castLife), pla = MATERIAL_DATA.pla;
  const shell = area * (RATES.castWall / 10) * getMaterial('pla').density * RATES.printFill, hours = 0.2 + shell / RATES.printRate;
  const mould = shell * 1.1 / 1000 * pla.kg + hours * RATES.print, poured = mass * 1.1 / 1000, pour = md.pour ?? md.kg;
  return {
    unit: poured * pour + RATES.castMinutes / 60 * RATES.fab, setup: mould * moulds, mass, perCast: mould / RATES.castLife,
    co2Material: poured * md.co2, co2Making: (shell * 1.1 / 1000 * pla.co2 + hours * RATES.printKw * GRID_CO2) * moulds / all,
    // the moulds are printed first, then each gives a piece a day
    lead: Math.ceil(hours * moulds / 20) + Math.ceil(all / moulds),
    how: `Cast by hand in ${moulds > 1 ? `${moulds} printed moulds` : 'a printed mould'}, ${name}`,
    detail: `${moulds > 1 ? `${money(mould * moulds)} of printed moulds` : `${aOr(mould)} ${money(mould)} printed mould`}, ${fmt1(poured * 1000)} g of two-part rubber at $${pour}/kg, about ${RATES.castMinutes} min by hand at $${RATES.fab}/h`,
  };
}

/**
 * What one piece takes in a batch of `q` assemblies that hold `count` of it each. A mould that
 * nobody asked for (not `chosen`) gives way to casting by hand while that costs less.
 */
function madeCost(n: DocNode, process: Process, solid: Manifold, doc: Doc, id: string, q: number, dfm: DfmReport | null, count: number, chosen: boolean): Made {
  const mp = massProperties(doc, id, solid);
  const mat = getMaterial(n.material);
  const md = materialData(n.material);
  const mass = mp.mass;
  const volume = mp.volume / 1000; // cm³
  const area = mp.area / 100; // cm²
  if (process === 'print') {
    const printed = Math.max(Math.min(mass, 1), mass * RATES.printFill);
    const hours = 0.2 + printed / RATES.printRate;
    const material = printed * 1.1 / 1000 * md.kg;
    // one printer, about 20 hours of printing a day
    const lead = Math.max(LEAD.print, Math.ceil(hours * q / 20));
    return {
      unit: material + hours * RATES.print, setup: 0, mass,
      co2Material: printed * 1.1 / 1000 * md.co2, co2Making: hours * RATES.printKw * GRID_CO2, lead,
      how: `3D printed in ${mat.name}`,
      detail: `${fmt1(printed)} g of filament at $${md.kg}/kg, about ${hoursText(hours)} on the printer at $${RATES.print}/h`,
    };
  }
  // cut from bought tube, bar and sheet, bent, drilled and welded
  if (process === 'fab') {
    const stock = stockOf(doc, id), s = stock ?? { pieces: [{ kind: 'bar' as const, long: 0, thick: 0, bends: 0 }], holes: 0 };
    const bends = s.pieces.reduce((t, p) => t + p.bends, 0), welds = s.pieces.length - 1;
    const minutes = 5 + s.pieces.length * RATES.fabCut + bends * RATES.fabBend + s.holes * RATES.fabHole + welds * RATES.fabWeld;
    // tube and section cost more a kilo than bar and plate
    const rate = md.kg * (s.pieces.some((p) => p.kind === 'tube' || p.kind === 'section') ? 1.8 : 1.2), kg = (mass * 1.12) / 1000;
    const some = (k: number, what: string) => (k ? `, ${k} ${what}${k === 1 ? '' : 's'}` : '');
    return {
      unit: Math.max(kg * rate, 1) + minutes / 60 * RATES.fab, setup: 0, mass,
      co2Material: kg * md.co2, co2Making: minutes / 60 * RATES.cncKw * GRID_CO2, lead: Math.max(3, Math.ceil(minutes * q / 60 / 8)),
      how: `${stock ? capital(sayStock(s)) : 'Cut and welded'}, ${mat.name}`,
      detail: `${fmt1(kg * 1000)} g of stock at about ${money(rate)}/kg${some(s.pieces.length, 'cut')}${some(bends, 'bend')}${some(s.holes, 'hole')}${some(welds, 'weld')}: about ${minutes} min in the workshop at ${money(RATES.fab)}/h`,
    };
  }
  // a plain cylinder, tube or block is sawn from bar or plate and faced, not milled from a block
  const shape = n.kind === 'part' ? n.shape : null;
  const params = n.kind === 'part' ? n.params : {};
  const plain = shape === 'cylinder' || shape === 'tube' || (shape === 'box' && !(params.edge_radius ?? 0));
  if (process === 'cnc' && plain) {
    const round = shape !== 'box';
    // 2 mm of extra length for the saw and the facing cut
    const stockMass = round
      ? volume * ((mp.size[2] + 2) / Math.max(mp.size[2], 1e-6)) * mat.density
      : ((mp.size[0] * mp.size[1] * mp.size[2] + 2 * Math.max(mp.size[0] * mp.size[1], mp.size[1] * mp.size[2], mp.size[0] * mp.size[2])) / 1000) * mat.density;
    const minutes = RATES.sawMinutes + (shape === 'box' && (params.corner_radius ?? 0) > 0 ? 4 : 0);
    const material = Math.max(stockMass / 1000 * md.kg, 0.5);
    return {
      unit: material + minutes / 60 * RATES.cnc, setup: RATES.sawSetup, mass,
      co2Material: stockMass / 1000 * md.co2, co2Making: minutes / 60 * RATES.cncKw * GRID_CO2,
      lead: Math.max(2, Math.ceil(minutes * q / 60 / 8)),
      how: `Cut from ${round ? (shape === 'tube' ? 'tube' : 'round bar') : 'plate or bar'}, ${mat.name}`,
      detail: `${fmt1(stockMass)} g of stock at $${md.kg}/kg, about ${minutes} min to saw and face at $${RATES.cnc}/h`,
    };
  }
  if (process === 'cnc') {
    const s = mp.size.map((v) => v + 2 * RATES.cncStock);
    const stockCm3 = (s[0] * s[1] * s[2]) / 1000;
    const stockMass = stockCm3 * mat.density;
    const sides = Math.max(1, dfm?.setups?.length ?? 1);
    const minutes = Math.max(0, stockCm3 - volume) / md.mrr + area / RATES.cncFinish + RATES.cncHandling * sides;
    const material = Math.max(stockMass / 1000 * md.kg, 2);
    const lead = LEAD.cnc + Math.ceil(minutes * q / 60 / 8);
    return {
      unit: material + minutes / 60 * RATES.cnc, setup: RATES.cncProgram + RATES.cncSetup * sides, mass,
      co2Material: stockMass / 1000 * md.co2, co2Making: minutes / 60 * RATES.cncKw * GRID_CO2, lead,
      how: `${mat.group === 'Glass' ? 'Cut and ground' : 'Machined'} from ${mat.name}`,
      detail: `${fmt1(stockMass)} g block of stock at $${md.kg}/kg (${Math.round(100 * (1 - mass / stockMass))} % machined away), about ${Math.round(minutes)} min on the mill at $${RATES.cnc}/h from ${sides} side${sides > 1 ? 's' : ''}, and $${RATES.cncProgram + RATES.cncSetup * sides} of programming and setup a batch`,
      waste: 1 - mass / stockMass,
    };
  }
  if (process === 'mould') {
    const dims = [...mp.size].sort((a, b) => b - a);
    const footprint = (dims[0] * dims[1]) / 100; // cm²
    const tool = Math.min(30000, 2500 + 40 * footprint);
    const wall = Math.max(1, dfm?.minWall ?? 2);
    const cycle = 12 + 1.5 * wall * wall;
    const pellet = md.pellet ?? md.kg;
    const material = mass * 1.05 / 1000 * pellet;
    const all = q * count, unit = material + cycle / 3600 * RATES.mould;
    if (!chosen && md.pour) {
      const cast = castCost(mass, area, all, md, mat.name);
      if (cast.unit + cast.setup / all < unit + tool / all) {
        // how many it takes to pay for the metal mould, to two figures
        const even = Number((tool / (cast.unit + cast.perCast - unit)).toPrecision(2));
        return { ...cast, detail: `${cast.detail}. Injection moulding, with ${aOr(tool)} ${money(tool)} mould, costs less from about ${even.toLocaleString('en')} pieces` };
      }
    }
    const lead = LEAD.mouldTool + Math.ceil(all * cycle / 3600 / 8);
    return {
      unit, setup: tool, mass,
      co2Material: mass * 1.05 / 1000 * md.co2,
      co2Making: mass / 1000 * RATES.mouldKwhPerKg * GRID_CO2 + RATES.mouldToolCo2 / all, lead,
      how: `Injection moulded in ${mat.name}`,
      detail: `${aOr(tool)} ${money(tool)} single-cavity aluminium mould, ${fmt1(mass)} g of pellets at $${pellet}/kg, ${Math.round(cycle)} s a shot at $${RATES.mould}/h`,
    };
  }
  return {
    unit: mass / 1000 * md.kg, setup: 0, mass, co2Material: mass / 1000 * md.co2, co2Making: 0, lead: 0,
    how: `${mat.name}, made some other way`,
    detail: mat.group === 'Glass' ? `${fmt1(mass)} g of glass by weight: ask a glass supplier for the shaping` : 'material only: choose how it is made in Properties to add the making',
  };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const fmt1 = (v: number) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
const hoursText = (h: number) => (h < 1 ? `${Math.max(5, Math.round(h * 60 / 5) * 5)} min` : `${h < 10 ? h.toFixed(1) : Math.round(h)} h`);

/** A part to be made, and every body or piece of a body that is that same part: they share a mould or a setup. */
interface MadePart {
  id: string; n: DocNode; process: Process;
  /** The person set how it is made, rather than its material. */
  chosen: boolean;
  solid: Manifold;
  /** The solid is all of the body, not one piece of it. */
  whole: boolean;
  print: ShapePrint | null; volume: number; area: number; kg: number | null;
  ids: string[]; names: string[]; count: number;
  /** The mirror image of a part listed before it. */
  mirrored: boolean;
  line: CostLine;
}

/** What to call parts that are the same: "Wheel" for Wheel, Wheel 2 and Wheel 3, or all their names. */
function sharedName(names: string[]): string {
  if (names.length === 1) return names[0];
  const stems = [...new Set(names.map((s) => s.replace(/( \d+)+$/, '')))];
  return stems.length <= 3 ? stems.join(' / ') : `${stems[0]} and others like it`;
}

/**
 * Estimates what one assembly costs in a batch of `quantity`, how long until
 * it can be built, and its carbon footprint.
 */
export function estimateCost(doc: Doc, engine: GeometryEngine, quantity = 1, opts: {
  solids?: Map<string, Manifold>;
  dfm?: (id: string) => DfmReport | null;
} = {}): CostReport {
  const q = Math.max(1, Math.round(quantity));
  const brk = priceBreak(q);
  const lines: CostLine[] = [];
  const wasteful: string[] = [];
  const parts: MadePart[] = [], pieces: Manifold[] = [];
  const bought = new Map<string, CostLine>();
  const buy = (key: string, id: string, b: Bought, count: number, how = 'Bought') => {
    const cur = bought.get(key);
    if (cur) {
      cur.qty += count;
      cur.ids.push(id);
      return;
    }
    const line: CostLine = {
      key, ids: [id], name: b.name, kind: 'bought', how, qty: count, unit: b.price * brk, setup: 0,
      co2Material: 0, co2Making: 0, co2Bought: b.co2, mass: b.mass, lead: LEAD.bought,
      detail: `about ${money(b.price)} each from a distributor${brk < 1 ? `, ${money(b.price * brk)} each in hundreds` : ''}${b.detail ? `, ${b.detail}` : ''}`,
      search: b.search,
    };
    if (brk < 1) line.detail = `about ${money(b.price)} each for one, ${money(b.price * brk)} each at ${q.toLocaleString('en')}${b.detail ? `, ${b.detail}` : ''}`;
    bought.set(key, line);
    lines.push(line);
  };

  for (const id of doc.order) {
    const n = doc.nodes[id];
    if (!n || (n.kind === 'part' && n.shape === 'hole')) continue;
    if (n.route && n.kind === 'part') {
      const c = cableType(n.route.cable);
      const p = cablePrice(c.id);
      const L = pathLength(n.params.path ?? []) / 1000;
      // a little extra for the ends and for slack
      const cut = L * 1.05 + 0.02;
      const key = `cable:${c.id}`;
      const fittings = 2 * p.fitting;
      const price = cut * p.perM + fittings;
      const mass = c.gPerM * cut;
      const cur = bought.get(key);
      if (cur) {
        // keep one line per cable type, priced per cable
        const total = cur.unit * cur.qty + price * brk;
        const co2 = cur.co2Bought * cur.qty + mass / 1000 * p.co2PerKg;
        cur.qty += 1;
        cur.unit = total / cur.qty;
        cur.co2Bought = co2 / cur.qty;
        cur.mass = (cur.mass * (cur.qty - 1) + mass) / cur.qty;
        cur.ids.push(id);
        cur.detail = `${Math.round(cur.ids.reduce((s, x) => s + pathLength((doc.nodes[x] as { params: { path?: [number, number, number][] } }).params.path ?? []), 0))} mm in all at $${p.perM.toFixed(2)}/m, with ${c.kind === 'wire' ? 'terminals' : 'fittings'}`;
        continue;
      }
      const line: CostLine = {
        key, ids: [id], name: c.name.charAt(0).toUpperCase() + c.name.slice(1), kind: 'bought', how: 'Cut to length', qty: 1,
        unit: price * brk, setup: 0, co2Material: 0, co2Making: 0, co2Bought: mass / 1000 * p.co2PerKg, mass, lead: LEAD.bought,
        detail: `${Math.round(L * 1000)} mm at $${p.perM.toFixed(2)}/m, with ${c.kind === 'wire' ? 'terminals' : 'fittings'}`,
        search: p.search,
      };
      bought.set(key, line);
      lines.push(line);
      continue;
    }
    if (isCable(n) && n.kind === 'part' && !n.make?.process) {
      const long = pathLength(n.params.path ?? []) / 1000, d = n.params.diameter ?? 5;
      buy(`cord:${d}:${Math.round(long * 1000)}`, id, {
        name: `${Number(d.toFixed(1))} mm cable, ${Math.round(long * 1000).toLocaleString('en')} mm`, price: 3 + 5 * long, mass: 1000 * long * 0.0036 * d * d, co2: 0.25 * long, search: `${Math.round(d)}mm bowden control cable`,
        detail: 'cut to length, with its end fittings',
      }, 1);
      continue;
    }
    if (n.clip) {
      const big = /hose/.test(n.clip.size);
      buy(`clip:${big ? 'hose' : 'small'}`, id, {
        name: big ? 'Cushioned P-clip for hose' : 'Nylon P-clip', price: big ? 1.5 : 0.15, mass: big ? 12 : 1, co2: big ? 0.08 : 0.01,
        search: big ? 'cushioned P clip hose' : 'nylon P clip cable',
      }, 1);
      continue;
    }
    if (n.hardware) {
      const h = n.hardware;
      buy(`hw:${h.kind}:${h.size}:${h.length ?? ''}`, id, hardwarePrice(h.kind, h.size, h.length), h.count);
      continue;
    }
    // the covers of an engine come with it
    if (n.cover) continue;
    if (n.kind === 'part' && n.params.chain && n.params.rollers) {
      const c = CHAINS[n.params.chain], m = (n.params.rollers.length * c.pitch) / 1000, per: Record<string, number> = { '#25': 6, '#35': 6, '#41': 7, '#40': 8, '#50': 12 };
      buy(`chain:${n.params.chain}:${n.params.rollers.length}`, id, {
        name: `${n.params.chain} roller chain, ${n.params.rollers.length} links`, price: 2 + m * (per[n.params.chain] ?? 8), mass: m * c.kgPerMetre * 1000, co2: m * c.kgPerMetre * 3, search: `${n.params.chain} roller chain`,
      }, 1);
      continue;
    }
    // a component with holes cut in it is still that component
    let from: DocNode = n;
    while (!from.component && from.kind === 'combine' && from.op === 'subtract') from = doc.nodes[from.children[0]];
    if (from.component) {
      const def = getComponent(from.component.id);
      const o = from.component.options ?? {};
      const b = componentPrice(from.component.id, o, def?.name ?? n.name);
      buy(`comp:${from.component.id}:${JSON.stringify(Object.entries(o).sort())}`, id, b, 1, def?.category === 'Frame' ? 'Bought, cut to length' : 'Bought');
      continue;
    }
    if (from.kind === 'part' && from.shape === 'electronics') {
      const p = from.params, price = elecPrice(p), g = elecKg(p) * 1000;
      buy(`elec:${JSON.stringify([p.board, p.parts])}`, id, { name: n.name, price, mass: g, co2: 0.3 + g * 0.03, search: '', detail: `${p.board ? 'the board and ' : ''}${p.parts!.length} part${p.parts!.length === 1 ? '' : 's'}` }, 1);
      continue;
    }
    const solid = opts.solids?.get(id) ?? engine.localSolid(doc, id);
    if (!solid) continue;
    const { process } = makeOf(doc, id);
    // copies in one body that do not touch are pieces of their own, made one at a time
    const apart = n.kind === 'pattern' && (process === 'cnc' || process === 'mould') ? solid.decompose() : [];
    pieces.push(...apart);
    for (const s of apart.length > 1 ? apart : [solid]) {
      const it: MadePart = {
        id, n, process, chosen: !!n.make?.process, solid: s, whole: s === solid, print: null, volume: s.volume(), area: s.surfaceArea(), kg: knownKg(doc, id),
        ids: [id], names: [n.name], count: 1, mirrored: false, line: {} as CostLine,
      };
      const like = parts.find((p) => {
        if (p.process !== it.process || p.n.material !== n.material || p.kg !== it.kg) return false;
        if (Math.abs(p.volume - it.volume) > 1e-4 * it.volume || Math.abs(p.area - it.area) > 1e-4 * it.area) return false;
        const same = compareShapes(p.print ??= shapePrint(p.solid), it.print ??= shapePrint(s));
        if (same === 'mirrored') it.mirrored = true;
        return same === 'same';
      });
      if (like) {
        like.count++;
        // a metal mould asked for one of them does for the rest
        like.chosen ||= it.chosen;
        if (!like.ids.includes(id)) { like.ids.push(id); like.names.push(n.name); }
      } else {
        // its place in the list is where the design has the first of them
        parts.push(it);
        lines.push(it.line);
      }
    }
  }
  const named = new Set<string>();
  for (const [i, p] of parts.entries()) {
    const dfm = p.whole ? opts.dfm?.(p.id) ?? null : null;
    const m = madeCost(p.n, p.process, p.solid, doc, p.id, q, dfm && dfm.process === p.process ? dfm : null, p.count, p.chosen);
    const shared = sharedName(p.names), name = p.mirrored && named.has(shared) ? `${shared}, mirrored` : shared;
    named.add(shared);
    Object.assign(p.line, {
      key: `made:${p.id}${parts.findIndex((o) => o.id === p.id) < i ? `:${i}` : ''}`, ids: p.ids, name, kind: 'made', how: m.how, qty: p.count, unit: m.unit, setup: m.setup,
      co2Material: m.co2Material, co2Making: m.co2Making, co2Bought: 0, mass: m.mass, lead: m.lead, detail: m.detail,
    } satisfies CostLine);
    if ((m.waste ?? 0) > 0.7) {
      wasteful.push(`${name}: ${Math.round(100 * m.waste!)} % of its block ends up as chips, and the carbon of that metal counts too. A thinner stock size, bent plate, an extrusion or a casting would use less.`);
    }
  }
  for (const s of pieces) s.delete();

  const setup = lines.reduce((s, l) => s + l.setup, 0);
  const perUnit = lines.reduce((s, l) => s + l.unit * l.qty, 0) + setup / q;
  const co2 = {
    material: lines.reduce((s, l) => s + l.co2Material * l.qty, 0),
    making: lines.reduce((s, l) => s + l.co2Making * l.qty, 0),
    bought: lines.reduce((s, l) => s + l.co2Bought * l.qty, 0),
    total: 0,
  };
  co2.total = co2.material + co2.making + co2.bought;
  const slow = lines.reduce<CostLine | null>((a, l) => (!a || l.lead > a.lead ? l : a), null);
  const notes: string[] = [];
  for (const l of lines) {
    if (l.kind === 'made' && l.setup > 0 && l.setup / q > l.unit * l.qty) {
      const all = q * l.qty, what = l.how.startsWith('Injection') ? 'mould' : l.how.startsWith('Cast') ? 'printed mould' : 'setup';
      notes.push(`${l.name}: the one-off ${what} (${money(l.setup)}) is most of its cost at ${all.toLocaleString('en')} ${all === 1 ? 'piece' : 'pieces'}.`);
    }
  }
  notes.push(...wasteful);
  if (lines.some((l) => l.detail.includes('no price data'))) notes.push('Some parts have no price data and count as $5 each.');
  return {
    quantity: q,
    lines,
    perUnit,
    setup,
    batch: perUnit * q,
    co2,
    lead: slow ? { days: slow.lead, what: slow.name } : { days: 0, what: '' },
    mass: lines.reduce((s, l) => s + l.mass * l.qty, 0),
    notes,
  };
}

/** The bill of materials as CSV, for a spreadsheet. */
export function costCsv(r: CostReport): string {
  const esc = (s: string | number) => (typeof s === 'number' ? String(s) : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const rows = [
    ['Item', 'Made or bought', 'How', 'Qty per assembly', 'Unit cost (USD)', 'One-off per batch (USD)', 'Line cost per assembly (USD)', 'kg CO2e per assembly', 'Mass per assembly (g)', 'Working days', 'Basis', 'Stock search'],
    ...r.lines.map((l) => [
      l.name, l.kind, l.how, l.qty, Number(l.unit.toFixed(4)), Number(l.setup.toFixed(2)),
      Number((l.unit * l.qty + l.setup / r.quantity).toFixed(4)),
      Number(((l.co2Material + l.co2Making + l.co2Bought) * l.qty).toFixed(4)), Number((l.mass * l.qty).toFixed(2)), l.lead, l.detail,
      l.search ? stockSearchUrl(l.search) : '',
    ]),
    [],
    ['Batch size', r.quantity],
    ['Cost per assembly (USD)', Number(r.perUnit.toFixed(2))],
    ['Batch cost (USD)', Number(r.batch.toFixed(2))],
    ['kg CO2e per assembly', Number(r.co2.total.toFixed(3))],
    ['Estimates from typical prices, not quotes. Carbon is cradle to gate: materials, making and bought parts.'],
  ];
  return rows.map((row) => row.map(esc).join(',')).join('\n') + '\n';
}

export { money as formatMoney };
