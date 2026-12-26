/** The boards firmware can run on: their pins by number, and what each pin can do. */
export type BoardLanguage = 'arduino' | 'python' | 'verilog' | 'hex';

export interface BoardProfile {
  id: string;
  name: string;
  /** What it can be programmed in, the usual one first. */
  languages: BoardLanguage[];
  /** Logic and pin voltage. */
  logic: number;
  /** Pins by the number code uses, with the name printed on the board. */
  pins: Record<number, string>;
  /** Pins that can only read. */
  inputOnly?: number[];
  /** Pins with hardware PWM, or all of them. */
  pwm: number[] | 'all';
  /** Pins that can read a voltage, and the reading at `vref`. */
  analog: number[];
  adcMax: number;
  vref: number;
  /** A0, A1... as pin numbers. */
  a: number[];
  /** Pins with an interrupt, or all of them. */
  interrupts: number[] | 'all';
  led: number;
  /** An int is 32 bits here, 16 on an Uno. */
  int32: boolean;
  /** Second serial ports: [tx, rx] for Serial1, Serial2. */
  serials: [number, number][];
  i2c: [number, number];
  /** Most a pin should give or take, A, and the resistance it has when on. */
  pinAmps: number;
  pinOhms: number;
  /** Speed relative to a 16 MHz Uno. */
  speed: number;
  radio?: boolean;
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const named = (ns: number[], f: (n: number) => string) => Object.fromEntries(ns.map((n) => [n, f(n)]));
const uno: BoardProfile = {
  id: 'uno', name: 'an Uno', languages: ['arduino', 'hex'], logic: 5, pins: { ...named(range(0, 13), (n) => `D${n}`), ...named(range(14, 19), (n) => `A${n - 14}`) },
  pwm: [3, 5, 6, 9, 10, 11], analog: range(14, 19), adcMax: 1023, vref: 5, a: range(14, 19), interrupts: [2, 3], led: 13, int32: false, serials: [], i2c: [18, 19], pinAmps: 0.04, pinOhms: 25, speed: 1,
};
const espPins = [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 39];
const picoPins = [...range(0, 22), 25, 26, 27, 28];
const fpgaPins = [2, 3, 4, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 25, 26, 27, 28, 31, 32, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48];
export const PROFILES: Record<string, BoardProfile> = {
  uno,
  nano: { ...uno, id: 'nano', name: 'a Nano', pins: { ...uno.pins, 20: 'A6', 21: 'A7' }, inputOnly: [20, 21], analog: range(14, 21), a: range(14, 21) },
  esp32: {
    id: 'esp32', name: 'an ESP32', languages: ['arduino', 'python'], logic: 3.3, pins: named(espPins, (n) => `GPIO${n}`), inputOnly: [34, 35, 36, 39], pwm: 'all', analog: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35, 36, 39], adcMax: 4095, vref: 3.3,
    a: [36, 37, 38, 39, 32, 33, 34, 35], interrupts: 'all', led: 2, int32: true, serials: [[17, 16], [17, 16]], i2c: [21, 22], pinAmps: 0.04, pinOhms: 30, speed: 12, radio: true,
  },
  pico: {
    id: 'pico', name: 'a Pico', languages: ['python', 'arduino'], logic: 3.3, pins: named(picoPins, (n) => (n === 25 ? 'LED' : `GP${n}`)), pwm: 'all', analog: [26, 27, 28], adcMax: 1023, vref: 3.3, a: [26, 27, 28], interrupts: 'all', led: 25, int32: true,
    serials: [[0, 1], [4, 5]], i2c: [4, 5], pinAmps: 0.012, pinOhms: 40, speed: 8, radio: true,
  },
  pi: {
    id: 'pi', name: 'a Raspberry Pi', languages: ['python'], logic: 3.3, pins: named(range(0, 27), (n) => `GPIO${n}`), pwm: 'all', analog: [], adcMax: 0, vref: 3.3, a: [], interrupts: 'all', led: -1, int32: true, serials: [[14, 15]], i2c: [2, 3], pinAmps: 0.016, pinOhms: 40, speed: 50,
  },
  fpga: {
    id: 'fpga', name: 'the FPGA board', languages: ['verilog'], logic: 3.3, pins: named(fpgaPins, (n) => `P${n}`), pwm: [], analog: [], adcMax: 0, vref: 3.3, a: [], interrupts: [], led: 41, int32: true, serials: [], i2c: [0, 0], pinAmps: 0.008, pinOhms: 50, speed: 1,
  },
};
export const profileOf = (id?: string): BoardProfile => PROFILES[id ?? 'uno'] ?? uno;

/** The firmware pin number a board's printed pin name stands for; null for power pins and the like. */
export function pinNumber(p: BoardProfile, names: string[]): number | null {
  for (const n of names) {
    const hit = Object.entries(p.pins).find(([, v]) => v.toUpperCase() === n.toUpperCase());
    if (hit) return Number(hit[0]);
  }
  for (const n of names) {
    const m = /^(?:D|GPIO|GP|IO|P)(\d+)$/i.exec(n);
    if (m && Number(m[1]) in p.pins) return Number(m[1]);
  }
  return null;
}
