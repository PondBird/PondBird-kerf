import { AvrRuntime } from './avr-runtime';
import { SketchRuntime } from './sketch-runtime';
import type { BoardRuntime, Firmware } from './protocol';

/** The runtime for a firmware: a sketch in simulated time, or a .hex on an emulated ATmega328P. */
export function createRuntime(fw: Firmware): BoardRuntime {
  return fw.kind === 'hex' ? new AvrRuntime(fw.hex) : new SketchRuntime(fw.code, fw.kind === 'sketch' ? fw.board : 'uno');
}
