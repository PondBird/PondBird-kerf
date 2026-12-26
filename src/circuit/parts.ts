/** The catalogue of circuit parts, and how to look things up in it. */
import type { Vec2, Vec3 } from '../core/types';
import { BASIC_PARTS } from './parts-basic';
import { MODULE_PARTS } from './parts-modules';
import type { CircuitPart, PartDef, PinDef, Turn } from './types';

export const CIRCUIT_PARTS: PartDef[] = [...MODULE_PARTS.filter((p) => p.category === 'Boards'), ...BASIC_PARTS, ...MODULE_PARTS.filter((p) => p.category !== 'Boards')];
const BY_ID = new Map(CIRCUIT_PARTS.map((p) => [p.id.toLowerCase(), p]));

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
export function partDef(type: string): PartDef {
  const d = BY_ID.get(type.toLowerCase());
  if (!d) throw new Error(`There is no circuit part "${type}".`);
  return d;
}
/** Finds a part by its id, name or a word it is known by; null when it is none of them. `near`: also one that is only like it. */
export function findPartDef(name: string, near = false): PartDef | null {
  const n = plain(name);
  if (!n) return null;
  return BY_ID.get(name.toLowerCase()) ?? CIRCUIT_PARTS.find((p) => plain(p.id) === n || plain(p.name) === n) ?? CIRCUIT_PARTS.find((p) => (p.words ?? '').split(' ').some((w) => plain(w) === n)) ?? (near ? CIRCUIT_PARTS.find((p) => plain(p.name).includes(n) || (n.length > 3 && n.includes(plain(p.id)))) : null) ?? null;
}

export function optsOf(part: Pick<CircuitPart, 'type' | 'opts'>): Record<string, string> {
  const o: Record<string, string> = {};
  for (const d of partDef(part.type).options ?? []) o[d.key] = part.opts[d.key] ?? d.default;
  return o;
}
const pinCache = new Map<string, PinDef[]>();
export function pinsOf(part: Pick<CircuitPart, 'type' | 'opts'>): PinDef[] {
  const d = partDef(part.type);
  if (typeof d.pins !== 'function') return d.pins;
  const o = optsOf(part), key = `${d.id}|${JSON.stringify(o)}`;
  let p = pinCache.get(key);
  if (!p) pinCache.set(key, (p = d.pins(o)));
  return p;
}
export const sizeOf = (part: Pick<CircuitPart, 'type' | 'opts'>): Vec3 => { const d = partDef(part.type); return typeof d.size === 'function' ? d.size(optsOf(part)) : d.size; };
export const valueOf = (part: Pick<CircuitPart, 'type' | 'opts'>): string => partDef(part.type).value?.(optsOf(part)) ?? '';

/** A pin by its id or any other name it goes by, whatever the case. A number that is on no pin is never counted out: makers number the same part differently. */
export function findPin(part: Pick<CircuitPart, 'type' | 'opts'>, name: string): PinDef | null {
  const pins = pinsOf(part), runs = partDef(part.type).runs;
  let n = name.trim().toUpperCase().replace(/^(GPIO|GP|IO|D|P)_(\d+)$/, '$1$2');
  // on a Raspberry Pi a bare number could mean the header's pin or the GPIO, so it has to be said
  if (runs && runs !== 'pi' && /^\d+$/.test(n) && !pins.some((p) => [p.id, ...(p.also ?? [])].includes(n))) n = `GPIO${n}`;
  const hit = (test: (p: PinDef) => boolean) => pins.find(test) ?? null;
  return hit((p) => p.id.toUpperCase() === n) ?? hit((p) => (p.also ?? []).some((a) => a.toUpperCase() === n)) ??
    hit((p) => /^\d+$/.test(n) && p.id.toUpperCase() === `D${n}`) ?? hit((p) => /^(GPIO|GP|IO|D|P)\d+$/.test(n) && [p.id, ...(p.also ?? [])].some((a) => new RegExp(`^(GPIO|GP|IO|D|P)${n.replace(/\D/g, '')}$`, 'i').test(a))) ??
    hit((p) => /^(GROUND|G|-|0V)$/.test(n) && p.type === 'ground');
}

/** Pins joined inside the part: GND with GND.2, the two sides of a button. */
export function insideOf(part: Pick<CircuitPart, 'type' | 'opts'>): string[][] {
  const groups = new Map<string, string[]>();
  for (const p of pinsOf(part)) {
    const base = part.type === 'button' ? p.id.replace('B', '') : part.type === 'seven-segment' ? p.id.replace(/^COM2$/, 'COM') : p.id.replace(/\.\d+$/, '');
    groups.set(base, [...(groups.get(base) ?? []), p.id]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

export function turned(at: Vec2, turn: Turn): Vec2 {
  return turn === 90 ? [-at[1], at[0]] : turn === 180 ? [-at[0], -at[1]] : turn === 270 ? [at[1], -at[0]] : [at[0], at[1]];
}
