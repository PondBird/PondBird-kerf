import { AvrRuntime } from './avr-runtime';
import { PythonRuntime } from './python/runtime';
import { SketchRuntime } from './sketch-runtime';
import type { BoardRuntime, Firmware } from './protocol';

/** The runtime for a firmware: a sketch or a Python program in simulated time, or a .hex on an emulated ATmega328P. */
export function createRuntime(fw: Firmware): BoardRuntime {
  if (fw.kind === 'python') return new PythonRuntime(fw.code, fw.board);
  if (fw.kind === 'verilog') throw new Error('Verilog is not ready yet.');
  return fw.kind === 'hex' ? new AvrRuntime(fw.hex) : new SketchRuntime(fw.code, fw.board);
}
