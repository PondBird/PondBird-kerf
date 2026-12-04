/**
 * Real firmware: an Intel HEX file built for an Arduino Uno (Arduino IDE,
 * Sketch > Export compiled binary), run instruction by instruction on an
 * emulated ATmega328P at 16 MHz with avr8js. Timers, PWM, interrupts, the
 * ADC and the serial port are the chip's own, so the timing is the board's.
 */
import {
  AVRADC, AVRIOPort, AVRTimer, AVRUSART, CPU, PinState, adcConfig, avrInstruction,
  portBConfig, portCConfig, portDConfig, timer0Config, timer1Config, timer2Config, usart0Config,
} from 'avr8js';
import { PWM_PINS, UNO_PINS, type BoardRuntime, type LoadResult, type PinMode, type PinReport, type SliceInput, type SliceOutput } from './protocol';
import type { SketchProblem } from './translate';

const HZ = 16_000_000;
const PER_MS = HZ / 1000;
/** Flash an Uno sketch can use: 32 KB less the 512-byte bootloader. */
const FLASH_BYTES = 32 * 1024;
const SKETCH_BYTES = FLASH_BYTES - 512;

/** Reads an Intel HEX file into flash memory. */
export function parseHex(text: string): { flash: Uint8Array; used: number; errors: SketchProblem[] } {
  const flash = new Uint8Array(FLASH_BYTES).fill(0xff);
  const errors: SketchProblem[] = [];
  let base = 0, used = 0, ended = false;
  const lines = text.split(/\r?\n/);
  for (let n = 0; n < lines.length && !ended; n++) {
    const line = lines[n].trim();
    if (!line) continue;
    const bad = (message: string) => errors.push({ line: n + 1, message });
    if (!/^:([0-9A-Fa-f]{2})+$/.test(line)) { bad('This is not a line of an Intel HEX file (each starts with : and then hex digits).'); break; }
    const bytes = line.slice(1).match(/../g)!.map((h) => parseInt(h, 16));
    const count = bytes[0];
    if (bytes.length !== count + 5) { bad('This line is the wrong length for the data it says it holds.'); break; }
    if (bytes.reduce((a, b) => a + b, 0) & 0xff) { bad('This line fails its checksum, so the file is damaged.'); break; }
    const addr = (bytes[1] << 8) | bytes[2];
    const type = bytes[3];
    const data = bytes.slice(4, 4 + count);
    if (type === 0) {
      const at = base + addr;
      if (at + count > FLASH_BYTES) { bad('This data is past the end of the ATmega328P\'s 32 KB of flash. Was it built for an Arduino Uno?'); break; }
      flash.set(data, at);
      used = Math.max(used, at + count);
    } else if (type === 1) {
      ended = true;
    } else if (type === 2) {
      base = ((data[0] << 8) | data[1]) * 16;
    } else if (type === 4) {
      base = ((data[0] << 8) | data[1]) << 16;
    } else if (type !== 3 && type !== 5) {
      bad(`Unknown record type ${type}.`);
      break;
    }
  }
  if (!errors.length && !used) errors.push({ line: 1, message: 'The file holds no program.' });
  return { flash, used, errors };
}

/** Uno pin numbers to ports: D0-D7 on port D, D8-D13 on port B, A0-A5 on port C. */
function portOf(pin: number): [port: 'B' | 'C' | 'D', bit: number] {
  if (pin < 8) return ['D', pin];
  if (pin < 14) return ['B', pin - 8];
  return ['C', pin - 14];
}

interface PinTrack {
  out: 0 | 1;
  since: number;
  acc: number;
  rises: number;
  lastRise: number;
  /** Width and period of the last full high pulse, in cycles, for servo signals. */
  width: number;
  period: number;
}

export class AvrRuntime implements BoardRuntime {
  private cpu: CPU | null = null;
  private ports = {} as Record<'B' | 'C' | 'D', AVRIOPort>;
  private adc: AVRADC | null = null;
  private usart: AVRUSART | null = null;
  private pins: PinTrack[] = [];
  private input: SliceInput = { until: 0, drive: {}, volts: {}, echo: {} };
  private serialOut = '';
  private serialIn: number[] = [];
  private echoHigh = new Set<number>();
  private sliceStart = 0;
  private warnings: string[] = [];
  private said = new Set<string>();

  constructor(private readonly hex: string) {}

  load(): LoadResult {
    const { flash, used, errors } = parseHex(this.hex);
    if (errors.length) return { ok: false, errors, warnings: [] };
    const warnings: SketchProblem[] = [];
    if (used > SKETCH_BYTES) warnings.push({ line: 1, message: 'This file includes the bootloader. Kerf runs it from address 0, which is the bootloader on a real Uno; export the binary without it if the sketch does not start.' });
    const cpu = new CPU(new Uint16Array(flash.buffer));
    this.cpu = cpu;
    new AVRTimer(cpu, timer0Config);
    new AVRTimer(cpu, timer1Config);
    new AVRTimer(cpu, timer2Config);
    this.ports = { B: new AVRIOPort(cpu, portBConfig), C: new AVRIOPort(cpu, portCConfig), D: new AVRIOPort(cpu, portDConfig) };
    this.adc = new AVRADC(cpu, adcConfig);
    const usart = new AVRUSART(cpu, usart0Config, HZ);
    this.usart = usart;
    usart.onByteTransmit = (b) => { this.serialOut += String.fromCharCode(b); };
    usart.onRxComplete = () => this.feedSerial();
    this.pins = Array.from({ length: UNO_PINS }, () => ({ out: 0, since: 0, acc: 0, rises: 0, lastRise: -1, width: 0, period: 0 }));
    for (const [name, port] of Object.entries(this.ports) as Array<['B' | 'C' | 'D', AVRIOPort]>) {
      port.addListener(() => this.portChanged(name));
    }
    return { ok: true, errors: [], warnings };
  }

  private pinOf(name: 'B' | 'C' | 'D', bit: number): number {
    return name === 'D' ? bit : name === 'B' ? (bit < 6 ? 8 + bit : -1) : (bit < 6 ? 14 + bit : -1);
  }

  /** Output levels changed (a write to PORT or DDR, or a timer toggling a PWM pin). */
  private portChanged(name: 'B' | 'C' | 'D') {
    const port = this.ports[name], cycles = this.cpu!.cycles;
    for (let bit = 0; bit < 8; bit++) {
      const pin = this.pinOf(name, bit);
      if (pin < 0) continue;
      const p = this.pins[pin];
      const high: 0 | 1 = port.pinState(bit) === PinState.High ? 1 : 0;
      if (high === p.out) continue;
      p.acc += p.out * (cycles - Math.max(p.since, this.sliceStart));
      p.since = cycles;
      if (high) {
        p.rises++;
        if (p.lastRise >= 0) p.period = cycles - p.lastRise;
        p.lastRise = cycles;
      } else if (p.lastRise >= 0) {
        p.width = cycles - p.lastRise;
        // the falling edge of an HC-SR04 trigger pulse starts a measurement
        for (const [echo, e] of Object.entries(this.input.echo)) if (e.trig === pin) this.startEcho(Number(echo), e.mm);
      }
      p.out = high;
    }
    this.applyInputs();
  }

  /** The module sends its burst, then holds Echo high for the round trip (about 38 ms when nothing answers). */
  private startEcho(pin: number, mm: number | null) {
    const cpu = this.cpu!;
    const us = mm === null ? 38000 : mm * 2 / 0.343;
    cpu.addClockEvent(() => { this.echoHigh.add(pin); this.applyInputs(); }, 450 * 16);
    cpu.addClockEvent(() => { this.echoHigh.delete(pin); this.applyInputs(); }, Math.round((450 + us) * 16));
  }

  /** What the outside world puts on each input pin. Pull-ups hold an undriven input high. */
  private applyInputs() {
    for (let pin = 0; pin < UNO_PINS; pin++) {
      const [name, bit] = portOf(pin);
      const port = this.ports[name];
      const state = port.pinState(bit);
      if (state === PinState.High || state === PinState.Low) continue;
      const echo = this.input.echo[pin];
      const v = echo ? this.echoHigh.has(pin)
        : this.input.drive[pin] !== undefined ? this.input.drive[pin] === 1
        : this.input.volts[pin] !== undefined ? this.input.volts[pin] > 2.5
        : state === PinState.InputPullUp;
      port.setPin(bit, v);
    }
  }

  private feedSerial() {
    const u = this.usart!;
    if (this.serialIn.length && u.rxEnable && !u.rxBusy) u.writeByte(this.serialIn.shift()!);
  }

  private warn(text: string) {
    if (this.said.has(text)) return;
    this.said.add(text);
    this.warnings.push(text);
  }

  async slice(input: SliceInput): Promise<SliceOutput> {
    const cpu = this.cpu!;
    this.input = input;
    this.warnings = [];
    this.sliceStart = cpu.cycles;
    for (const p of this.pins) { p.acc = 0; p.rises = 0; }
    for (let ch = 0; ch < 6; ch++) this.adc!.channelValues[ch] = input.volts[14 + ch] ?? 0;
    if (input.serial) {
      for (const c of input.serial) this.serialIn.push(c.charCodeAt(0) & 0xff);
      if (!this.usart!.rxEnable) this.warn('Text was typed into the serial monitor, but the firmware has not started the serial port (Serial.begin).');
    }
    this.applyInputs();
    const end = Math.round(input.until * PER_MS);
    let n = 0;
    while (cpu.cycles < end) {
      avrInstruction(cpu);
      cpu.tick();
      if ((++n & 0x3ff) === 0) this.feedSerial();
    }
    this.feedSerial();
    const now = cpu.cycles / PER_MS;
    const span = Math.max(1, cpu.cycles - this.sliceStart);
    const pins: Record<number, PinReport> = {};
    this.pins.forEach((p, pin) => {
      const [name, bit] = portOf(pin);
      const state = this.ports[name].pinState(bit);
      const acc = p.acc + p.out * (cpu.cycles - Math.max(p.since, this.sliceStart));
      const mode: PinMode = state === PinState.Input ? 'input' : state === PinState.InputPullUp ? 'pullup' : 'output';
      const report: PinReport = { mode, level: p.out, avg: Math.min(1, acc / span), rises: p.rises };
      if (mode !== 'output') report.level = (this.cpu!.data[name === 'B' ? portBConfig.PIN : name === 'C' ? portCConfig.PIN : portDConfig.PIN] >> bit) & 1 ? 1 : 0;
      // a servo signal: a pulse of 0.5 to 2.5 ms every 20 ms or so
      const us = p.width / 16, period = p.period / 16;
      const recent = p.lastRise >= 0 && cpu.cycles - p.lastRise < 60 * PER_MS;
      if (recent && us >= 400 && us <= 2600 && period > 8000 && period < 40000) report.servo = Math.max(0, Math.min(180, ((us - 544) / (2400 - 544)) * 180));
      else if (PWM_PINS.includes(pin) && p.rises > 0) report.pwm = Math.round(report.avg * 255);
      pins[pin] = report;
    });
    const out: SliceOutput = { now, pins, serial: this.serialOut, warnings: this.warnings };
    this.serialOut = '';
    return out;
  }
}
