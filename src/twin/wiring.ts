/**
 * What can be wired to a board, and how: each kind of device has a few
 * connections (a motor's speed and direction inputs on its driver board, a
 * sensor's trigger and echo), each to one Uno pin.
 */
import { componentOf, componentOptions, type IoSpec } from '../core/components';
import type { BoardSetting, Doc } from '../core/types';
import { PWM_PINS, UNO_PINS, pinName } from './protocol';

export type DeviceKind = 'dc' | 'stepper' | 'servo' | 'fan' | 'led' | 'button' | 'switch' | 'pot' | 'ultrasonic';

/** What a pin has to do for a connection: PWM out, plain out, digital in, or analog in. */
export type PinNeed = 'pwm' | 'out' | 'in' | 'analog';

export interface Role {
  role: string;
  label: string;
  need: PinNeed;
}

export const ROLES: Record<DeviceKind, Role[]> = {
  dc: [
    { role: 'en', label: 'Speed: PWM to the motor driver’s enable (ENA)', need: 'pwm' },
    { role: 'in1', label: 'Direction: driver input IN1', need: 'out' },
    { role: 'in2', label: 'Direction: driver input IN2', need: 'out' },
  ],
  stepper: [
    { role: 'step', label: 'STEP on the stepper driver (A4988 or similar)', need: 'out' },
    { role: 'dir', label: 'DIR on the stepper driver', need: 'out' },
  ],
  servo: [{ role: 'signal', label: 'Signal (orange or white wire)', need: 'out' }],
  fan: [{ role: 'pwm', label: 'Speed: PWM to a MOSFET that switches the fan', need: 'pwm' }],
  led: [{ role: 'pin', label: 'Anode, through a 220 Ω resistor', need: 'pwm' }],
  button: [{ role: 'pin', label: 'One leg; the other leg to GND', need: 'in' }],
  switch: [{ role: 'pin', label: 'NO terminal; COM to GND', need: 'in' }],
  pot: [{ role: 'wiper', label: 'Wiper; the ends to 5 V and GND', need: 'analog' }],
  ultrasonic: [
    { role: 'trig', label: 'Trig', need: 'out' },
    { role: 'echo', label: 'Echo', need: 'in' },
  ],
};

export const DEVICE_WORDS: Record<DeviceKind, string> = {
  dc: 'DC motor (through a motor driver)', stepper: 'stepper motor (through a stepper driver)', servo: 'servo',
  fan: 'fan (through a MOSFET)', led: 'LED', button: 'push button', switch: 'limit switch', pot: 'potentiometer',
  ultrasonic: 'ultrasonic distance sensor',
};

export function ioOf(doc: Doc, id: string): IoSpec | null {
  const c = componentOf(doc, id);
  if (!c?.def.io) return null;
  try {
    return c.def.io(componentOptions(c.def, doc.nodes[id].component!.options));
  } catch {
    return null;
  }
}

/** The kind of device a body is, if it can be wired to a board. */
export function deviceKind(doc: Doc, id: string): DeviceKind | null {
  const c = componentOf(doc, id);
  if (!c) return null;
  const b = c.behaviour;
  if (b && b.kind !== 'battery') return b.kind;
  const io = ioOf(doc, id);
  if (!io || io.kind === 'board') return null;
  return io.kind;
}

export function boardsIn(doc: Doc): string[] {
  return doc.order.filter((id) => ioOf(doc, id)?.kind === 'board');
}

export function devicesIn(doc: Doc): Array<{ id: string; kind: DeviceKind }> {
  const out: Array<{ id: string; kind: DeviceKind }> = [];
  for (const id of doc.order) {
    const kind = deviceKind(doc, id);
    if (kind) out.push({ id, kind });
  }
  return out;
}

/** Pins tried first for each need: PWM pins for speed, 2 and 3 (the interrupt pins) for inputs. */
const PREFER: Record<PinNeed, number[]> = {
  pwm: [5, 6, 3, 11, 10, 9],
  out: [7, 8, 4, 12, 13, 2, 3, 11, 10, 9, 6, 5, 15, 16, 17, 18, 19],
  in: [2, 3, 4, 12, 7, 8, 13, 15, 16, 17, 18, 19],
  analog: [14, 15, 16, 17, 18, 19],
};
/** Servos on 9 and 10 first: the Servo library takes Timer1, which drives the PWM on those two pins anyway. */
const SERVO_PINS = [9, 10, 11, 6, 5, 3, 7, 8, 4, 12];

/** Pins already used on a board, by pin: who uses it. */
export function usedPins(doc: Doc, board: BoardSetting): Map<number, string> {
  const used = new Map<number, string>();
  for (const [dev, links] of Object.entries(board.links)) {
    for (const [role, pin] of Object.entries(links)) used.set(pin, `${doc.nodes[dev]?.name ?? dev} ${role}`);
  }
  return used;
}

/**
 * Wires every device that is not wired yet to free pins that suit it. Returns
 * what it did, and devices it could not wire because the pins ran out.
 */
export function autoWire(doc: Doc, board: BoardSetting): { wired: string[]; full: string[] } {
  const used = new Set(usedPins(doc, board).keys());
  // pins 0 and 1 are the serial port
  used.add(0);
  used.add(1);
  const wired: string[] = [], full: string[] = [];
  for (const { id, kind } of devicesIn(doc)) {
    if (board.links[id] && Object.keys(board.links[id]).length) continue;
    const links: Record<string, number> = {};
    let ok = true;
    for (const r of ROLES[kind]) {
      const order = kind === 'servo' ? SERVO_PINS : PREFER[r.need];
      const pin = order.find((p) => !used.has(p));
      if (pin === undefined) { ok = false; break; }
      used.add(pin);
      links[r.role] = pin;
    }
    if (!ok) {
      for (const p of Object.values(links)) used.delete(p);
      full.push(id);
      continue;
    }
    board.links[id] = links;
    wired.push(id);
  }
  return { wired, full };
}

/** Problems with how a device is wired: a speed input on a pin without PWM, a sensor input on a pin the code drives... */
export function wiringNotes(doc: Doc, board: BoardSetting): string[] {
  const notes: string[] = [];
  const seen = new Map<number, string>();
  for (const [dev, links] of Object.entries(board.links)) {
    const kind = deviceKind(doc, dev);
    const name = doc.nodes[dev]?.name ?? dev;
    if (!kind) { notes.push(`${name} is wired to the board but cannot be driven by it.`); continue; }
    for (const [role, pin] of Object.entries(links)) {
      const r = ROLES[kind].find((x) => x.role === role);
      if (!r) continue;
      const other = seen.get(pin);
      if (other) notes.push(other === name ? `${name} has two connections on ${pinName(pin)}.` : `${pinName(pin)} is used by both ${other} and ${name}.`);
      seen.set(pin, name);
      if (pin < 0 || pin >= UNO_PINS) notes.push(`${name}: pin ${pin} is not on an Uno.`);
      if (r.need === 'pwm' && !PWM_PINS.includes(pin)) notes.push(`${name}: ${pinName(pin)} has no PWM, so analogWrite can only switch it fully on or off. Use 3, 5, 6, 9, 10 or 11.`);
      if (r.need === 'analog' && pin < 14) notes.push(`${name}: a potentiometer needs an analog pin, A0 to A5.`);
      if (pin === 0 || pin === 1) notes.push(`${name}: ${pinName(pin)} is the serial port (USB), so Serial and this device get in each other's way.`);
    }
  }
  return notes;
}
