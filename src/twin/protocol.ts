/**
 * What passes between the digital twin and a board's firmware, which runs in
 * a worker: the twin says what the outside world does to the pins for a slice
 * of simulated time, and the firmware says what it did with them.
 */
import type { SketchProblem } from './translate';

/** Pins of an Arduino Uno: D0 to D13, then A0 to A5 as 14 to 19. */
export const UNO_PINS = 20;
/** Pins with hardware PWM (analogWrite). */
export const PWM_PINS = [3, 5, 6, 9, 10, 11];
/** Pins with an external interrupt (attachInterrupt). */
export const INTERRUPT_PINS = [2, 3];
export const LED_BUILTIN = 13;

export function pinName(p: number): string {
  return p >= 14 ? `A${p - 14}` : `D${p}`;
}

/** 'D9', '9', 'A0', 'a0' or 14 → the pin number, or null. */
export function parsePin(v: string | number): number | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v < UNO_PINS ? v : null;
  const s = v.trim().toUpperCase();
  const a = /^A([0-5])$/.exec(s);
  if (a) return 14 + Number(a[1]);
  const d = /^D?(\d{1,2})$/.exec(s);
  if (d && Number(d[1]) < UNO_PINS) return Number(d[1]);
  return null;
}

export interface SliceInput {
  /** Run until this simulated time, ms. */
  until: number;
  /** Levels the outside world puts on pins: a switch to ground (0), a sensor's output. */
  drive: Record<number, 0 | 1>;
  /** Voltages on the analog pins (14 to 19), V. */
  volts: Record<number, number>;
  /** HC-SR04 echo pins: the trigger pin that fires it, and the distance it measures in mm (null: nothing in range). */
  echo: Record<number, { trig: number; mm: number | null }>;
  /** Text typed into the serial monitor. */
  serial?: string;
}

export type PinMode = 'input' | 'output' | 'pullup';

export interface PinReport {
  mode: PinMode;
  /** Level at the end of the slice. */
  level: 0 | 1;
  /** Average output over the slice, 0 to 1: the PWM duty, or the share of the time it was high. */
  avg: number;
  /** Rising edges during the slice, for step pulses. */
  rises: number;
  /** The last analogWrite value, 0 to 255, on a PWM pin. */
  pwm?: number;
  /** A servo on this pin: the angle it was told to go to. */
  servo?: number;
  /** A tone on this pin, Hz. */
  tone?: number;
}

export interface SliceOutput {
  /** Simulated time reached, ms. */
  now: number;
  pins: Record<number, PinReport>;
  /** What the firmware printed. */
  serial: string;
  error?: { message: string; line?: number };
  /** Things worth knowing, said once each: a floating input, analogWrite on a pin without PWM... */
  warnings: string[];
  /** The firmware has stopped: an error, or setup() returned with no loop(). */
  stopped?: boolean;
}

export type Firmware = { kind: 'sketch'; code: string } | { kind: 'hex'; hex: string };

export interface LoadResult {
  ok: boolean;
  errors: SketchProblem[];
  warnings: SketchProblem[];
}

/** Firmware running on a simulated board, one slice of time at a time. */
export interface BoardRuntime {
  load(): LoadResult;
  slice(input: SliceInput): Promise<SliceOutput>;
}
