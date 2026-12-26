/** Circuit parts: boards that run code, motors, drivers, sensors and radio modules. */
import type { Vec2 } from '../core/types';
import { BLACK, BLUE, DARK, GOLD, GREEN, P, PURPLE, RED, STEEL, WHITE, across, ball, board, box, choice, cyl, headerUnder, legs, r2, row, words } from './part-kit';
import type { PartDef, PinDef, Solid } from './types';

const power = choice('usb', 'USB cable', ['Plugged in', 'Not plugged in']);
/** Two rows of pins along x, for boards that push into a breadboard. */
const twoRows = (bottom: string[], top: string[], gap: number): PinDef[] => {
  const x0 = (-(bottom.length - 1) * P) / 2;
  return [...row(bottom, x0, -gap / 2, P, 0, 'l'), ...row(top, x0, gap / 2, P, 0, 'r')];
};
const usbMicro = (x: number, z: number): Solid => box(x, 0, z, 5.6, 7.6, 2.6, STEEL, { m: 1 });
const chipOn = (x: number, y: number, z: number, w: number, d: number, label: string, h = 1): Solid[] => [box(x, y, z, w, d, h, BLACK), ...(label ? [words(x, y, z + h + 0.03, w * 0.86, Math.min(d * 0.4, 2.2), label, '#c9cdd2')] : [])];
/** A module: a small circuit board on one row of header pins, with things on it. */
const onHeader = (pins: PinDef[], w: number, d: number, c: string, extra: Solid[], x = 0, y = 0): Solid[] => [...headerUnder(pins, 2.5), board(w, d, 2.5, c, x, y), ...extra];

const UNO_AT = (x: number, y: number): Vec2 => [r2(x - 34.3), r2(y - 26.65)];
const unoPins: PinDef[] = [
  ...row(['IOREF', 'RST=RESET', '3V3=3.3V', '5V', 'GND', 'GND.2', 'VIN'], ...UNO_AT(30.48, 2.54), P, 0, 'l'),
  ...row(['A0=D14', 'A1=D15', 'A2=D16', 'A3=D17', 'A4=D18', 'A5=D19'], ...UNO_AT(50.8, 2.54), P, 0, 'l'),
  ...row(['D0=RX', 'D1=TX', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7'], ...UNO_AT(63.5, 50.8), -P, 0, 'r'),
  ...row(['D8', 'D9', 'D10=SS', 'D11=MOSI', 'D12=MISO', 'D13=SCK', 'GND.3', 'AREF', 'SDA', 'SCL'], ...UNO_AT(41.66, 50.8), -P, 0, 'r'),
];
const headerBlock = (pins: PinDef[], z: number): Solid[] => { const xs = pins.map((p) => p.at[0]), a = Math.min(...xs), b = Math.max(...xs); return [box((a + b) / 2, pins[0].at[1], z, b - a + P, 2.5, 8.5, BLACK), ...pins.map((p) => box(p.at[0], p.at[1], z + 8.5, 1, 1, 0.02, '#4a4f56'))]; };
const unoSolids = (c: string): Solid[] => [
  box(0, 0, 0, 68.6, 53.3, 1.6, c), box(...UNO_AT(1.8, 38.1), 1.6, 16, 12, 10.9, STEEL, { m: 1 }), box(...UNO_AT(5, 7.6), 1.6, 13.7, 9, 11, BLACK),
  ...headerBlock(unoPins.slice(0, 7), 1.6), ...headerBlock(unoPins.slice(7, 13), 1.6), ...headerBlock(unoPins.slice(13, 21), 1.6), ...headerBlock(unoPins.slice(21), 1.6),
  ...chipOn(...UNO_AT(45.7, 21.6), 1.6, 35.6, 7, 'ATMEGA328P', 4), cyl(...UNO_AT(17.5, 24), 1.6, 6.3, 5.4, '#c3c9cf', { m: 1 }), cyl(...UNO_AT(17.5, 16), 1.6, 6.3, 5.4, '#c3c9cf', { m: 1 }),
  box(...UNO_AT(27.5, 41), 1.6, 2, 1.2, 0.8, '#ffd34d', { live: 'led' }), box(...UNO_AT(64, 40), 1.6, 2, 1.2, 0.8, '#5cff8a', { live: 'on' }), box(...UNO_AT(7, 49), 1.6, 6, 6, 2, STEEL, { m: 1 }),
  words(...UNO_AT(48, 38), 1.65, 26, 6, 'UNO R3', WHITE),
];

const nanoBottom = ['D1=TX', 'D0=RX', 'RST', 'GND', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10=SS', 'D11=MOSI', 'D12=MISO'];
const nanoTop = ['VIN', 'GND.2', 'RST.2', '5V', 'A7=D21', 'A6=D20', 'A5=SCL=D19', 'A4=SDA=D18', 'A3=D17', 'A2=D16', 'A1=D15', 'A0=D14', 'AREF', '3V3', 'D13=SCK'];
const nanoPins = twoRows(nanoBottom, nanoTop, 15.24);
const espBottom = ['VIN=5V', 'GND', 'D13=GPIO13', 'D12=GPIO12', 'D14=GPIO14', 'D27=GPIO27', 'D26=GPIO26', 'D25=GPIO25', 'D33=GPIO33', 'D32=GPIO32', 'D35=GPIO35', 'D34=GPIO34', 'VN=GPIO39=D39', 'VP=GPIO36=D36', 'EN'];
const espTop = ['3V3', 'GND.2', 'D15=GPIO15', 'D2=GPIO2', 'D4=GPIO4', 'RX2=GPIO16=D16', 'TX2=GPIO17=D17', 'D5=GPIO5', 'D18=GPIO18', 'D19=GPIO19', 'D21=GPIO21=SDA', 'RX0=GPIO3=D3', 'TX0=GPIO1=D1', 'D22=GPIO22=SCL', 'D23=GPIO23'];
const espPins = twoRows(espBottom, espTop, 25.4);
const picoBottom = ['GP0=TX', 'GP1=RX', 'GND', 'GP2', 'GP3', 'GP4=SDA', 'GP5=SCL', 'GND.2', 'GP6', 'GP7', 'GP8', 'GP9', 'GND.3', 'GP10', 'GP11', 'GP12', 'GP13', 'GND.4', 'GP14', 'GP15'];
const picoTop = ['VBUS=5V', 'VSYS', 'GND.5', '3V3_EN', '3V3', 'ADC_VREF', 'GP28=A2', 'GND.6=AGND', 'GP27=A1', 'GP26=A0', 'RUN', 'GP22', 'GND.7', 'GP21', 'GP20', 'GP19', 'GP18', 'GND.8', 'GP17', 'GP16'];
const picoPins = twoRows(picoBottom, picoTop, 17.78);
// UPduino 3.0, from its published pinout; the USB end is at -x
const upLeft = ['GND', 'VIO', 'RST', 'DONE', 'P41=gpio_41=LED_RED', 'P39=gpio_39=LED_GREEN', 'P40=gpio_40=LED_BLUE', '5V', '3V3', 'GND.2', 'P23=gpio_23', 'P25=gpio_25', 'P26=gpio_26', 'P27=gpio_27', 'P32=gpio_32', 'P35=gpio_35', 'P31=gpio_31', 'P37=gpio_37', 'P34=gpio_34', 'P43=gpio_43', 'P36=gpio_36', 'P42=gpio_42', 'P38=gpio_38', 'P28=gpio_28'];
const upRight = ['P16=spi_ssn', 'P15=spi_sck', 'P17=spi_mosi', 'P14=spi_miso', 'P20=gpio_20=CLK', 'P10=gpio_10', 'GND.3', 'CLK12', 'P12=gpio_12', 'P21=gpio_21', 'P13=gpio_13', 'P19=gpio_19', 'P18=gpio_18', 'P11=gpio_11', 'P9=gpio_9', 'P6=gpio_6', 'P44=gpio_44', 'P4=gpio_4', 'P3=gpio_3', 'P48=gpio_48', 'P45=gpio_45', 'P47=gpio_47', 'P46=gpio_46', 'P2=gpio_2'];
const upPins = twoRows(upLeft, upRight, 17.78);

const piNames = ['3V3', '5V', 'GPIO2=SDA', '5V.2', 'GPIO3=SCL', 'GND', 'GPIO4', 'GPIO14=TX', 'GND.2', 'GPIO15=RX', 'GPIO17', 'GPIO18', 'GPIO27', 'GND.3', 'GPIO22', 'GPIO23', '3V3.2', 'GPIO24', 'GPIO10=MOSI', 'GND.4', 'GPIO9=MISO', 'GPIO25', 'GPIO11=SCLK', 'GPIO8=CE0', 'GND.5', 'GPIO7=CE1', 'GPIO0', 'GPIO1', 'GPIO5', 'GND.6', 'GPIO6', 'GPIO12', 'GPIO13', 'GND.7', 'GPIO19', 'GPIO16', 'GPIO26', 'GPIO20', 'GND.8', 'GPIO21'];
const piPins: PinDef[] = piNames.flatMap((n, i) => row([n], 8.37 - 42.5 + Math.floor(i / 2) * P, 51.27 - 28 + (i % 2) * P, 0, 0, i % 2 ? 'r' : 'l').map((p) => ({ ...p, also: [...(p.also ?? []), ...(p.id.startsWith('GPIO') ? [`GP${p.id.slice(4)}`, `BCM${p.id.slice(4)}`] : [])] })));

/** The motors there are: what the design library calls each, and what it looks like here. */
export const DC_MOTORS: Record<string, { component: string; options?: Record<string, string>; volts: number; rpm: number; stallAmps: number; noLoadAmps: number; stallTorque: number; inertia: number }> = {
  'TT gear motor (3 to 6 V)': { component: 'tt-gear-motor', volts: 6, rpm: 200, stallAmps: 1.2, noLoadAmps: 0.15, stallTorque: 0.08, inertia: 2e-5 },
  'N20 gear motor (6 V)': { component: 'n20-gear-motor', options: { speed: '300' }, volts: 6, rpm: 300, stallAmps: 0.5, noLoadAmps: 0.04, stallTorque: 0.0646, inertia: 1e-5 },
  '130 motor (3 V)': { component: 'dc-motor-130', volts: 3, rpm: 9100, stallAmps: 2.2, noLoadAmps: 0.2, stallTorque: 0.0026, inertia: 6e-8 },
  '540 motor (7.2 V)': { component: 'dc-motor-540', volts: 7.2, rpm: 21000, stallAmps: 42, noLoadAmps: 1.6, stallTorque: 0.13, inertia: 6e-6 },
  '775 motor (12 V)': { component: 'dc-motor-775', volts: 12, rpm: 12000, stallAmps: 40, noLoadAmps: 0.8, stallTorque: 0.37, inertia: 1.6e-5 },
};
const motorPins: PinDef[] = [{ id: '1', at: [-28, 5], side: 'l', type: 'passive', also: ['+', 'A', 'M+'] }, { id: '2', at: [-28, -5], side: 'l', type: 'passive', also: ['-', 'B', 'M-'] }];
const motorSolids = (o: Record<string, string>): Solid[] => {
  if (/^TT/.test(o.type)) return [box(3, 0, 0, 44, 22.5, 18.8, '#f0c419'), box(-22, 0, 0.6, 12, 21, 17.4, '#f0c419'), cyl(-28, 0, 9.4, 17, 14, '#c3c9cf', { ax: 'x', m: 1 }), cyl(13, 0, 18.8, 5.4, 9, WHITE, { live: 'shaft' }), cyl(13, 0, 20.5, 24, 2, '#33373d', { live: 'shaft', o: 0.9 }), box(20, 0, 22.5, 6, 3, 0.4, '#f0c419', { live: 'shaft' }), box(-28, 5, 8, 1.2, 1.2, 3, STEEL, { m: 1 }), box(-28, -5, 8, 1.2, 1.2, 3, STEEL, { m: 1 })];
  const [d, l, s] = /^N20/.test(o.type) ? [11, 24, 3] : /^130/.test(o.type) ? [20, 25, 2] : /^540/.test(o.type) ? [36, 50, 3.2] : [42, 66, 5];
  return [cyl(-24, 0, d / 2, d, l, '#c3c9cf', { ax: 'x', m: 1 }), cyl(-24 + l, 0, d / 2, s, 12, STEEL, { ax: 'x', m: 1 }), box(-24 + l + 7, 0, d / 2 - 0.8, 1.6, d * 0.9, 1.6, '#e8622a', { live: 'shaft-x' }), box(-26, 5, d / 2 - 0.5, 4, 1, 1, GOLD, { m: 1 }), box(-26, -5, d / 2 - 0.5, 4, 1, 1, GOLD, { m: 1 })];
};
const wire3 = (x: number, y0: number, names: string[]): PinDef[] => row(names, x, y0, 0, -P, 'l');
const servoPins = wire3(-22, P, ['GND=BROWN', 'V+=VCC=5V=RED', 'SIG=SIGNAL=ORANGE=PWM']);
const leads = (pins: PinDef[], z: number, colors: string[], len = 8): Solid[] => pins.map((p, i) => cyl(p.at[0], p.at[1], z, 1.3, len, colors[i] ?? '#888', { ax: 'x' }));
const terminals = (pins: PinDef[], c = '#2f7dc4', dx = 5.08, dy = 7.6, z = 1.6): Solid[] => pins.flatMap((p) => [box(p.at[0], p.at[1], z, dx, dy, 9, c), cyl(p.at[0], p.at[1], z + 9, Math.min(dx, dy) * 0.62, 0.2, STEEL, { m: 1 })]);

const i2c = (vcc: string, more: string[] = []) => across([vcc, 'GND', 'SCL', 'SDA', ...more], 0);
/** A sensor module with its header along the front edge. */
const module = (d: Omit<PartDef, 'pins' | 'size' | 'solids' | 'plugs' | 'pcb'> & { pins: PinDef[]; w: number; dp: number; top: number; c: string; on: (y: number) => Solid[] }): PartDef => {
  const { w, dp, top, c, on, ...def } = d, y = d.pins[0].at[1] + dp / 2 - 1.6;
  return { ...def, size: [w, dp, top], plugs: true, pcb: 'pads', solids: () => onHeader(d.pins, w, dp, c, on(y), 0, y) };
};

export const MODULE_PARTS: PartDef[] = [
  // ------------------------------------------------------------ boards
  { id: 'arduino-uno', name: 'Arduino Uno R3', category: 'Boards', letter: 'U', summary: 'The classic board: 14 digital pins, 6 analog, 5 V, 40 mA a pin at most. Runs Arduino C++ or a compiled .hex.', words: 'microcontroller atmega328p', options: [power], pins: unoPins, size: [75, 53.3, 13], solids: () => unoSolids('#0a6b7c'), sim: 'board', runs: 'uno', pcb: 'header', price: 25, component: () => ({ id: 'arduino-uno' }) },
  {
    id: 'arduino-nano', name: 'Arduino Nano', category: 'Boards', letter: 'U', summary: 'An Uno small enough for a breadboard or a PCB, with two more analog inputs.', words: 'microcontroller atmega328p', options: [power], pins: nanoPins, size: [45, 18, 9], sim: 'board', runs: 'nano', plugs: true, pcb: 'pads', price: 8,
    solids: () => [...headerUnder(nanoPins, 2.5), board(45, 18, 2.5, '#0a5f8f'), usbMicro(-20.5, 4.1), ...chipOn(2, 0, 4.1, 7, 7, ''), box(-6, 0, 4.1, 4, 4, 1.8, STEEL, { m: 1 }), box(11, 3, 4.1, 1.6, 0.9, 0.7, '#ffd34d', { live: 'led' }), box(11, -3, 4.1, 1.6, 0.9, 0.7, '#5cff8a', { live: 'on' }), words(17, 0, 4.15, 8, 3, 'NANO', WHITE)],
  },
  {
    id: 'esp32', name: 'ESP32 dev board', category: 'Boards', letter: 'U', summary: 'Fast 3.3 V board with Wi-Fi, Bluetooth and ESP-NOW built in, so two of them talk without a radio module. Runs Arduino C++ or MicroPython.', words: 'microcontroller wifi bluetooth wireless devkit esp-now', options: [power], pins: espPins, size: [52, 28.4, 9], sim: 'board', runs: 'esp32', plugs: true, pcb: 'pads', price: 9,
    solids: () => [...headerUnder(espPins, 2.5), board(52, 28.4, 2.5, DARK), box(12, 0, 4.1, 18, 16, 3.1, STEEL, { m: 1 }), box(23, 0, 4.1, 6, 18, 0.8, DARK), words(12, 0, 7.25, 14, 3, 'ESP32', '#4a4f56'), usbMicro(-24, 4.1), box(-12, 8, 4.1, 1.6, 0.9, 0.7, '#5b9dff', { live: 'led' }), box(-12, -8, 4.1, 1.6, 0.9, 0.7, '#ff5b4d', { live: 'on' }), box(-19, 9, 4.1, 4, 3, 2, '#c3c9cf'), box(-19, -9, 4.1, 4, 3, 2, '#c3c9cf')],
  },
  {
    id: 'pi-pico', name: 'Raspberry Pi Pico W', category: 'Boards', letter: 'U', summary: '26 pins at 3.3 V, 3 analog. Runs MicroPython or Arduino C++, and has Wi-Fi.', words: 'microcontroller rp2040 micropython wireless', options: [power], pins: picoPins, size: [51, 21, 6], sim: 'board', runs: 'pico', plugs: true, pcb: 'pads', price: 6,
    solids: () => [...headerUnder(picoPins, 2.5), board(51, 21, 2.5, '#1b7a3d'), usbMicro(-24, 4.1), ...chipOn(-2, 0, 4.1, 7, 7, 'RP2040'), box(14, 0, 4.1, 11, 11, 2, STEEL, { m: 1 }), box(-18, 5, 4.1, 1.6, 0.9, 0.7, '#5cff8a', { live: 'led' }), box(-14, -4, 4.1, 4, 3, 1.6, WHITE)],
  },
  {
    id: 'raspberry-pi', name: 'Raspberry Pi 4', category: 'Boards', letter: 'U', summary: 'A whole computer running Linux: programmed in Python with gpiozero or RPi.GPIO. 3.3 V pins, no analog inputs. Needs 5 V at up to 3 A.', words: 'microprocessor computer linux python gpio', options: [{ ...power, label: 'USB-C power' }], pins: piPins, size: [87, 58, 18], sim: 'board', runs: 'pi', pcb: 'header', price: 55, component: () => ({ id: 'raspberry-pi-4' }),
    solids: () => [box(0, 0, 0, 85, 56, 1.4, GREEN), box(-10, 24.5, 1.4, 50.8, 5, 2.5, BLACK), ...piPins.map((p) => box(p.at[0], p.at[1], 1.4, 0.64, 0.64, 8.5, GOLD, { m: 1 })), box(34, 17.7, 1.4, 21, 16, 13.5, STEEL, { m: 1 }), box(35.8, -1, 1.4, 17.5, 14.7, 16, STEEL, { m: 1 }), box(35.8, -19, 1.4, 17.5, 14.7, 16, STEEL, { m: 1 }), box(35.8, -19, 3, 17.6, 12, 5, '#2458c5'), box(-13.5, 4, 1.4, 15, 15, 2.4, STEEL, { m: 1 }), ...chipOn(4, 4, 1.4, 12, 10, ''), box(-31, -26, 1.4, 9, 7.5, 3.2, STEEL, { m: 1 }), box(-16.5, -26, 1.4, 7.5, 6.5, 3, STEEL, { m: 1 }), box(-3, -26, 1.4, 7.5, 6.5, 3, STEEL, { m: 1 }), cyl(11, -28, 4.5, 6, 14, BLACK, { ax: 'y' }), box(-40, -22, 1.4, 1.6, 0.9, 0.7, '#5cff8a', { live: 'on' })],
  },
  {
    id: 'fpga', name: 'FPGA board (UPduino 3, iCE40)', category: 'Boards', letter: 'U', summary: 'Hardware you write yourself, in Verilog: an iCE40 UP5K with a 12 MHz clock, a red, green and blue LED (on when low) and 3.3 V pins.', words: 'fpga verilog ice40 lattice logic hdl', options: [power], pins: upPins, size: [62, 21, 6], sim: 'board', runs: 'fpga', plugs: true, pcb: 'pads', price: 30,
    solids: () => [...headerUnder(upPins, 2.5), board(62, 21, 2.5, '#6b1f8a'), usbMicro(-29.5, 4.1), ...chipOn(4, 0, 4.1, 7, 7, 'iCE40'), ...chipOn(-14, 0, 4.1, 6, 6, 'FT232'), box(-4, 5.4, 4.1, 2, 2, 0.8, '#eef1f3', { live: 'rgb' }), box(18, 0, 4.1, 5, 3.2, 1.2, STEEL, { m: 1 }), words(24, 0, 4.15, 9, 3, 'UPduino', WHITE)],
  },
  // ------------------------------------------------------------ motors
  {
    id: 'dc-motor', name: 'DC motor', category: 'Motors', letter: 'M', summary: 'Turns while it has power; swap its two wires (or use an H-bridge) to turn it the other way. Too hungry for a board\'s pins: use a driver.', words: 'tt gear motor n20 130 540 775 wheel', options: [choice('type', 'Type', Object.keys(DC_MOTORS))], pins: motorPins, size: (o) => (/^TT/.test(o.type) ? [70, 22.5, 28] : [60, 40, 40]), symbol: 'motor', sim: 'motor', pcb: 'header', price: 4, value: (o) => o.type.split(' (')[0], solids: motorSolids,
    component: (o) => { const m = DC_MOTORS[o.type]; return m ? { id: m.component, ...(m.options ? { options: m.options } : {}) } : null; },
  },
  {
    id: 'servo', name: 'Servo motor', category: 'Motors', letter: 'M', summary: 'Goes to an angle, 0 to 180°, and holds it. SIG takes the pulses of the Servo library.', words: 'sg90 mg996r hobby arm gripper steering', options: [choice('type', 'Type', ['SG90 (micro)', 'MG996R (strong)'])], pins: servoPins, size: [44, 14, 32], sim: 'servo', pcb: 'header', price: 4, value: (o) => o.type.split(' ')[0], component: (o) => ({ id: /^MG/.test(o.type) ? 'mg996r-servo' : 'sg90-servo' }),
    solids: (o) => { const c = /^MG/.test(o.type) ? '#23262b' : '#2f63c9'; return [box(0, 0, 0, 22.8, 12.2, 22.7, c), box(0, 0, 15.9, 32.3, 12.2, 2.5, c), cyl(5.5, 0, 22.7, 11.8, 4, c), cyl(5.5, 0, 26.7, 4.8, 3.2, WHITE), cyl(5.5, 0, 28, 7, 3.9, WHITE, { live: 'horn' }), box(11.75, 0, 30.3, 19.5, 5, 1.6, WHITE, { live: 'horn' }), ...leads(servoPins, 3, ['#6b3d1e', '#c62828', '#ef7d1a'], 11)]; },
  },
  {
    id: 'stepper', name: 'Stepper motor (NEMA 17)', category: 'Motors', letter: 'M', summary: 'Turns in exact steps, 200 a turn, driven by an A4988 driver. Coil 1 is 1A and 1B, coil 2 is 2A and 2B.', words: 'nema17 step cnc printer', pins: row(['1A=A+=A1', '1B=A-=A2', '2A=B+=B1', '2B=B-=B2'], -28, 3.81, 0, -P, 'l'), size: [58, 43, 43], sim: 'stepper', pcb: 'header', price: 14, component: () => ({ id: 'nema-17' }),
    solids: () => [box(4, 0, 1, 40, 42.3, 42.3, DARK), box(-14.5, 0, 1, 3, 42.3, 42.3, STEEL, { m: 1 }), box(24, 0, 1, 3, 42.3, 42.3, STEEL, { m: 1 }), cyl(25, 0, 22, 22, 2, STEEL, { ax: 'x', m: 1 }), cyl(27, 0, 22, 5, 22, STEEL, { ax: 'x', m: 1 }), box(40, 0, 21, 2.4, 18, 2, '#e8622a', { live: 'shaft-x' }), box(-20, 0, 4, 8, 13, 6, WHITE)],
  },
  {
    id: 'stepper-28byj', name: 'Stepper motor (28BYJ-48)', category: 'Motors', letter: 'M', summary: 'A small, slow geared stepper, 2048 steps a turn, that plugs into a ULN2003 driver.', words: '5v step geared', pins: row(['1', '2', '3', '4', 'COM=VCC=RED'], -24, 5.08, 0, -P, 'l'), size: [46, 31, 29], sim: 'stepper5', pcb: 'header', price: 3, component: () => ({ id: 'stepper-28byj-48' }),
    solids: () => [cyl(0, 0, 0, 28, 19, '#c3c9cf', { m: 1 }), box(0, 0, 18, 41, 7, 1, '#c3c9cf', { m: 1 }), cyl(8, 0, 19, 9, 1.5, STEEL, { m: 1 }), cyl(8, 0, 20.5, 5, 8, GOLD, { m: 1 }), box(12, 0, 26, 12, 2.4, 1.2, '#e8622a', { live: 'shaft8' }), box(-15, 0, 2, 6, 14, 15, '#2f7dc4')],
  },
  { id: 'fan', name: 'Fan, 5 V or 12 V', category: 'Motors', letter: 'M', summary: 'A brushless fan: + and - only, and it turns one way.', words: 'cooling blower', options: [choice('volts', 'Voltage', ['5', '12'])], pins: [{ id: '+', at: [-24, 2], side: 'l', type: 'passive' }, { id: '-', at: [-24, -2], side: 'l', type: 'passive' }], size: [44, 40, 12], symbol: 'motor', sim: 'fan', pcb: 'header', price: 3, value: (o) => `${o.volts} V`, component: () => ({ id: 'cooling-fan', options: { size: '40' } }), solids: () => [...[-1, 1].flatMap((s) => [box(0, s * 18.7, 0, 40, 2.6, 10, DARK), box(s * 18.7, 0, 0, 2.6, 40, 10, DARK)]), cyl(0, 0, 1, 15, 8, '#33373d'), box(0, 0, 4, 34, 7, 1.2, '#555b63', { live: 'shaft0' }), box(0, 0, 4, 7, 34, 1.2, '#555b63', { live: 'shaft0' })] },
  { id: 'solenoid', name: 'Solenoid', category: 'Motors', letter: 'L', summary: 'Pulls a rod in while it has power. Put a diode across it.', words: 'lock actuator', pins: [{ id: '+', at: [-22, 3], side: 'l', type: 'passive' }, { id: '-', at: [-22, -3], side: 'l', type: 'passive' }], size: [50, 16, 16], symbol: 'inductor', sim: 'solenoid', pcb: 'header', price: 5, solids: () => [box(0, 0, 0, 30, 16, 14, STEEL, { m: 1 }), cyl(15, 0, 7, 6, 14, '#c3c9cf', { ax: 'x', live: 'rod', m: 1 })] },
  // ------------------------------------------------------------ drivers
  {
    id: 'l298n', name: 'L298N motor driver', category: 'Drivers and relays', letter: 'U', summary: 'Drives two DC motors both ways, 5 to 35 V, 2 A each. IN1 to IN4 set the direction, ENA and ENB the speed. It loses about 2 V. Its 5V pin gives 5 V out while VS is 7 V or more.', words: 'h-bridge dual motor driver robot', options: [choice('jumpers', 'ENA and ENB jumpers', ['On (always full speed)', 'Off (PWM on ENA, ENB)'], 'Off (PWM on ENA, ENB)')],
    pins: [...row(['VS=12V=VM=VMOT', 'GND', '5V'], -5.08 - 6, -18, 5.08, 0, 'l'), ...row(['ENA', 'IN1', 'IN2', 'IN3', 'IN4', 'ENB'], 5.08, -18, P, 0, 'l'), ...row(['OUT1', 'OUT2'], -19, 5.08, 0, -5.08, 'r'), ...row(['OUT3', 'OUT4'], 19, -0.0, 0, 5.08, 'r')], size: [43, 43, 27], sim: 'l298n', pcb: 'header', price: 5,
    solids: () => { const p = [[-11.08, -18], [-6, -18], [-0.92, -18]] as Vec2[]; return [board(43, 43, 0, '#b3261e'), box(0, 10, 1.6, 23, 14, 25, DARK), ...[-8, -4, 0, 4, 8].map((x) => box(x, 17.4, 1.6, 1, 3, 25, '#33373d')), box(0, 1.5, 1.6, 20, 4, 14, BLACK), ...terminals(p.map((at) => ({ id: '', at }))), ...terminals([{ id: '', at: [-19, 5.08] }, { id: '', at: [-19, 0] }, { id: '', at: [19, 0] }, { id: '', at: [19, 5.08] }], '#2f7dc4', 7.6, 5.08), ...row(['a', 'b', 'c', 'd', 'e', 'f'], 5.08, -18, P).map((q) => box(q.at[0], q.at[1], 1.6, 0.64, 0.64, 8.5, GOLD, { m: 1 })), box(11.43, -18, 1.6, 15.2, 2.5, 2.5, BLACK), cyl(-14, -9, 1.6, 8, 11, '#22314f')]; },
  },
  {
    id: 'tb6612', name: 'TB6612FNG motor driver', category: 'Drivers and relays', letter: 'U', summary: 'A small, efficient driver for two DC motors, up to 13.5 V and 1.2 A each. STBY must be high.', words: 'h-bridge dual motor driver robot', pins: twoRows(['PWMA', 'AIN2', 'AIN1', 'STBY', 'BIN1', 'BIN2', 'PWMB', 'GND'], ['VM', 'VCC', 'GND.2', 'AO1', 'AO2', 'BO2', 'BO1', 'GND.3'], 15.24), size: [20.5, 18, 6], sim: 'tb6612', plugs: true, pcb: 'pads', price: 5,
    solids: () => { const p = twoRows(['PWMA', 'AIN2', 'AIN1', 'STBY', 'BIN1', 'BIN2', 'PWMB', 'GND'], ['VM', 'VCC', 'GND.2', 'AO1', 'AO2', 'BO2', 'BO1', 'GND.3'], 15.24); return [...headerUnder(p, 2.5), board(20.5, 18, 2.5, RED), ...chipOn(0, 0, 4.1, 8, 6, 'TB6612')]; },
  },
  {
    id: 'a4988', name: 'A4988 stepper driver', category: 'Drivers and relays', letter: 'U', summary: 'Moves a stepper one step for each pulse on STEP; DIR sets the way. ENABLE low (or free) turns it on, and RESET must be joined to SLEEP. 8 to 35 V, 1 A a coil.', words: 'stepper driver step dir cnc drv8825 microstep', pins: twoRows(['ENABLE=EN', 'MS1', 'MS2', 'MS3', 'RESET', 'SLEEP', 'STEP', 'DIR'], ['VMOT=VM', 'GND', '2B', '2A', '1A', '1B', 'VDD=VCC', 'GND.2'], 12.7), size: [20.3, 15.3, 14], sim: 'a4988', plugs: true, pcb: 'pads', price: 3,
    solids: () => [...headerUnder(twoRows(Array(8).fill('x').map((_, i) => `a${i}`), Array(8).fill('x').map((_, i) => `b${i}`), 12.7), 2.5), board(20.3, 15.3, 2.5, RED), ...chipOn(0, 0, 4.1, 5, 5, ''), box(0, 0, 5.1, 9, 9, 8, '#8d959d', { m: 1 }), cyl(-7.5, 0, 4.1, 2.6, 1, GOLD, { m: 1 })],
  },
  {
    id: 'uln2003', name: 'ULN2003 driver', category: 'Drivers and relays', letter: 'U', summary: 'Seven switches to ground, for a 28BYJ-48 stepper, relays or lamps.', words: 'darlington stepper 28byj', pins: [...row(['IN1', 'IN2', 'IN3', 'IN4'], -12, -6, 0, P, 'l'), ...row(['VCC=5V=+', 'GND=-'], -5, -13, P, 0, 'b'), ...row(['OUT1', 'OUT2', 'OUT3', 'OUT4', 'COM'], 12, -6, 0, P, 'r')], size: [32, 29, 12], sim: 'uln2003', pcb: 'header', price: 2,
    solids: () => [board(32, 29, 0, GREEN), ...chipOn(0, 2, 1.6, 20, 7, 'ULN2003A', 4), box(12, -0.9, 1.6, 6, 13, 7, WHITE), ...row(['a', 'b', 'c', 'd'], -12, -6, 0, P).map((p) => box(p.at[0], p.at[1], 1.6, 0.64, 0.64, 8.5, GOLD, { m: 1 })), ...row(['a', 'b'], -5, -13, P).map((p) => box(p.at[0], p.at[1], 1.6, 0.64, 0.64, 8.5, GOLD, { m: 1 })), ...[0, 1, 2, 3].map((i) => box(-6 + i * 4, 10.5, 1.6, 1.8, 1.2, 0.8, '#ff5b4d', { live: `in${i + 1}` }))],
  },
  {
    id: 'relay', name: 'Relay module, 5 V', category: 'Drivers and relays', letter: 'K', summary: 'A switch worked by a pin: COM joins NC at rest and NO when IN is low. Keeps the load quite apart from the board.', words: 'switch mains load', pins: [...row(['VCC=5V', 'GND', 'IN'], -20, P, 0, -P, 'l'), ...row(['NO', 'COM', 'NC'], 20, 5.08, 0, -5.08, 'r')], size: [50, 26, 19], sim: 'relay', pcb: 'header', price: 2,
    solids: () => [board(50, 26, 0, BLUE), box(1, 0, 1.6, 19, 15.5, 15.5, '#1f6fd0'), words(1, 0, 17.15, 14, 4, 'RELAY 10A', WHITE), ...terminals(row(['NO', 'COM', 'NC'], 20, 5.08, 0, -5.08), '#2f7dc4', 7.6, 5.08), ...row(['a', 'b', 'c'], -20, P, 0, -P).map((p) => box(p.at[0], p.at[1], 1.6, 0.64, 0.64, 8.5, GOLD, { m: 1 })), box(-14, 8, 1.6, 1.8, 1.2, 0.8, '#ff5b4d', { live: 'on' })],
  },
  // ------------------------------------------------------------ sensors
  {
    id: 'ultrasonic', name: 'Ultrasonic distance sensor (HC-SR04)', category: 'Sensors', letter: 'S', summary: 'Measures 2 to 400 cm: a pulse on TRIG, then the time ECHO stays high. 5 V.', words: 'hc-sr04 distance range sonar', pins: across(['VCC=5V', 'TRIG', 'ECHO', 'GND'], 0), size: [45, 20, 22], sim: 'ultrasonic', plugs: true, pcb: 'pads', price: 2, component: () => ({ id: 'hc-sr04' }),
    solids: () => { const p = across(['VCC', 'TRIG', 'ECHO', 'GND'], 0); return [...p.map((q) => box(q.at[0], 0, -2.5, 0.64, 0.64, 5, GOLD, { m: 1 })), box(0, 1, 1.5, 45, 1.6, 20, '#0a5f8f'), ...[-13, 13].flatMap((x) => [cyl(x, 0.2, 12, 16, 12, '#c3c9cf', { ax: 'y', h: -12, m: 1 }), cyl(x, -11.7, 12, 13, 0.3, '#3a3f45', { ax: 'y' })]), words(0, 0.1, 18, 10, 2.4, 'HC-SR04', WHITE, { ax: 'y' })]; },
  },
  module({ id: 'line-sensor', name: 'Line sensor (TCRT5000)', category: 'Sensors', letter: 'S', summary: 'Tells dark from light just below it: DO is high over a black line, and AO gives the amount.', words: 'infrared reflectance follower tcrt5000 ir', pins: across(['VCC=5V', 'GND', 'DO=OUT', 'AO'], 0), w: 14, dp: 31, top: 10, c: BLUE, price: 1, sim: 'line', component: () => null, on: (y) => [box(0, y + 11, 4.1, 5.8, 10.2, 7, BLACK), cyl(-1.4, y + 11, 11.1, 3, 0.4, '#3478ff'), cyl(1.4, y + 11, 11.1, 3, 0.4, '#1c1f24'), box(0, y - 3, 4.1, 6, 6, 4.5, '#2b5fa8'), box(4.5, y + 3, 4.1, 1.6, 0.9, 0.7, '#5cff8a', { live: 'on' })] }),
  module({ id: 'ir-obstacle', name: 'Infrared obstacle sensor', category: 'Sensors', letter: 'S', summary: 'OUT goes low when something is within about 2 to 30 cm.', words: 'proximity avoidance fc-51', pins: across(['VCC=5V=3V3', 'GND', 'OUT=DO'], 0), w: 14, dp: 32, top: 10, c: BLUE, price: 1, sim: 'obstacle', on: (y) => [cyl(-3, y + 16, 6.6, 5, 7, '#dfe8f5', { ax: 'y', o: 0.9 }), cyl(3, y + 16, 6.6, 5, 7, '#1c1f24', { ax: 'y' }), box(0, y, 4.1, 6, 6, 4.5, '#2b5fa8'), box(4.5, y + 6, 4.1, 1.6, 0.9, 0.7, '#5cff8a', { live: 'on' })] }),
  module({ id: 'tof', name: 'Laser distance sensor (VL53L0X)', category: 'Sensors', letter: 'S', summary: 'Measures 3 cm to 2 m with light, over I²C.', words: 'lidar time of flight i2c range', pins: i2c('VIN=VCC=3V3'), w: 13, dp: 18, top: 6, c: PURPLE, price: 5, sim: 'tof', on: (y) => [box(0, y + 4, 4.1, 4.4, 2.4, 1, BLACK)] }),
  module({ id: 'mpu6050', name: 'Motion sensor (MPU-6050)', category: 'Sensors', letter: 'S', summary: 'Acceleration and turning on three axes, over I²C: for balancing, tilt and drones.', words: 'gyro accelerometer imu tilt i2c gy-521', pins: across(['VCC=5V=3V3', 'GND', 'SCL', 'SDA', 'XDA', 'XCL', 'AD0', 'INT'], 0), w: 21, dp: 16, top: 6, c: BLUE, price: 3, sim: 'imu', on: (y) => [...chipOn(0, y + 1, 4.1, 4, 4, ''), box(7, y + 4, 4.1, 1.6, 0.9, 0.7, '#5cff8a', { live: 'on' })] }),
  module({ id: 'dht22', name: 'Temperature and humidity sensor (DHT22)', category: 'Sensors', letter: 'S', summary: 'Temperature and humidity on one wire (DATA), read with the DHT library.', words: 'dht11 weather climate', options: [choice('type', 'Type', ['DHT22', 'DHT11'])], pins: across(['VCC=5V=3V3', 'DATA=OUT', 'NC', 'GND'], 0), w: 15, dp: 25, top: 12, c: WHITE, price: 4, sim: 'dht', on: (y) => [box(0, y + 1, 4.1, 14, 20, 7, WHITE), ...[-4, 0, 4].map((x) => box(x, y + 1, 11.1, 2, 14, 0.05, '#5b6168'))] }),
  { id: 'tmp36', name: 'Temperature sensor (TMP36)', category: 'Sensors', letter: 'S', summary: 'Its output is 0.5 V at 0 °C and rises 10 mV a degree.', words: 'lm35 thermometer analog', pins: row(['VCC=5V=3V3', 'OUT', 'GND'], -P, 0, P, 0, 'b'), size: [5.2, 4.2, 9], sim: 'tmp36', plugs: true, pcb: 'pads', price: 1.5, solids: () => [...legs(row(['1', '2', '3'], -P, 0, P), 3), cyl(0, 0, 3, 4.8, 4.8, BLACK), box(0, -1.9, 3, 4.6, 1, 4.8, BLACK), words(0, -2.42, 5.4, 4, 1.4, 'TMP36', '#c9cdd2', { ax: 'y' })] },
  { id: 'ldr', name: 'Light sensor (LDR)', category: 'Sensors', letter: 'R', summary: 'A resistor that falls from about 1 MΩ in the dark to a few hundred ohms in bright light. Pair it with a 10 kΩ resistor.', words: 'photoresistor light dependent', pins: [{ id: '1', at: [-1.27, 0], side: 'l', type: 'passive' }, { id: '2', at: [1.27, 0], side: 'r', type: 'passive' }], size: [5.2, 4.4, 5], symbol: 'ldr', sim: 'ldr', plugs: true, pcb: 'pads', price: 0.3, solids: () => [...legs(row(['1', '2'], -1.27, 0, P), 3), cyl(0, 0, 3, 5, 2, '#c9a27a'), box(0, 0, 5, 3.4, 0.5, 0.05, '#8c3b22'), box(0, 1.1, 5, 2.4, 0.5, 0.05, '#8c3b22'), box(0, -1.1, 5, 2.4, 0.5, 0.05, '#8c3b22')] },
  { id: 'thermistor', name: 'Thermistor, 10 kΩ', category: 'Sensors', letter: 'R', summary: '10 kΩ at 25 °C, less when warmer.', words: 'ntc temperature', pins: [{ id: '1', at: [-1.27, 0], side: 'l', type: 'passive' }, { id: '2', at: [1.27, 0], side: 'r', type: 'passive' }], size: [4, 3, 6], symbol: 'ldr', sim: 'thermistor', plugs: true, pcb: 'pads', price: 0.3, solids: () => [...legs(row(['1', '2'], -1.27, 0, P), 3), ball(0, 0, 5, 3.4, '#1c1f24')] },
  module({ id: 'pir', name: 'Movement sensor (PIR)', category: 'Sensors', letter: 'S', summary: 'OUT goes high for a few seconds when a person moves in front of it.', words: 'hc-sr501 motion people alarm', pins: across(['VCC=5V', 'OUT', 'GND'], 0), w: 32, dp: 24, top: 26, c: GREEN, price: 2, sim: 'pir', on: (y) => [box(0, y, 4.1, 23, 23, 3, WHITE), ball(0, y, 8, 23, '#f7f8f8')] }),
  module({ id: 'soil', name: 'Soil moisture sensor', category: 'Sensors', letter: 'S', summary: 'AO falls as the soil gets wetter; DO goes low when it is wet enough.', words: 'plant water humidity', pins: across(['VCC=5V=3V3', 'GND', 'DO', 'AO'], 0), w: 16, dp: 30, top: 9, c: RED, price: 2, sim: 'soil', on: (y) => [box(0, y - 2, 4.1, 6, 6, 4.5, '#2b5fa8'), box(-4, y + 26, 2.5, 5, 40, 1.6, DARK), box(4, y + 26, 2.5, 5, 40, 1.6, DARK)] }),
  module({ id: 'sound', name: 'Sound sensor', category: 'Sensors', letter: 'S', summary: 'AO follows the loudness and DO goes high on a loud noise.', words: 'microphone clap noise', pins: across(['AO', 'GND', 'VCC=5V=3V3', 'DO'], 0), w: 15, dp: 34, top: 12, c: RED, price: 2, sim: 'sound', on: (y) => [cyl(0, y + 12, 4.1, 9.6, 6, '#c3c9cf', { m: 1 }), cyl(0, y + 12, 10.1, 7, 0.05, '#1c1f24'), box(0, y - 2, 4.1, 10, 4.5, 8, '#2b5fa8')] }),
  { id: 'hall', name: 'Magnet sensor (hall, A3144)', category: 'Sensors', letter: 'S', summary: 'OUT is pulled low while a magnet is near: use INPUT_PULLUP. For wheel speed and doors.', words: 'hall effect encoder rpm magnetic', pins: row(['VCC=5V', 'GND', 'OUT'], -P, 0, P, 0, 'b'), size: [5, 3, 7], sim: 'hall', plugs: true, pcb: 'pads', price: 0.5, solids: () => [...legs(row(['1', '2', '3'], -P, 0, P), 3), box(0, 0, 3, 4.1, 1.6, 3.2, BLACK)] },
  { id: 'limit-switch', name: 'Limit switch', category: 'Sensors', letter: 'SW', summary: 'A click switch with a lever: COM joins NC at rest and NO when pressed.', words: 'microswitch endstop bump bumper', pins: row(['COM=C', 'NO', 'NC'], -5.08, 0, 5.08, 0, 'b'), size: [20, 6.4, 13], symbol: 'spdt', sim: 'limit', plugs: true, pcb: 'pads', price: 0.6, component: () => ({ id: 'limit-switch' }), solids: () => [...legs(row(['1', '2', '3'], -5.08, 0, 5.08), 1), box(0, 0, 0.6, 19.8, 6.4, 10.2, DARK), box(1, 0, 11.6, 17, 4, 0.4, STEEL, { m: 1, live: 'lever' }), cyl(-3, 0, 10.8, 2, 1, RED)] },
  { id: 'ir-receiver', name: 'Infrared receiver (VS1838B)', category: 'Wireless', letter: 'S', summary: 'Hears a TV-style remote control; read it with the IRremote library.', words: 'ir remote control tsop', pins: row(['OUT=SIG', 'GND', 'VCC=5V=3V3'], -P, 0, P, 0, 'b'), size: [7, 5, 10], sim: 'ir', plugs: true, pcb: 'pads', price: 0.8, solids: () => [...legs(row(['1', '2', '3'], -P, 0, P), 3), box(0, 0, 3, 6.2, 3.6, 7, BLACK), ball(0, -1.8, 7, 4.4, BLACK)] },
  // ------------------------------------------------------------ radios
  {
    id: 'nrf24', name: 'Radio module (nRF24L01+)', category: 'Wireless', letter: 'U', summary: 'Sends up to 32 bytes at a time, about 100 m, with the RF24 library. 3.3 V only on VCC. The usual choice for a remote control and the robot it drives.', words: 'wireless rf24 2.4ghz transmitter receiver controller', pins: [...row(['GND', 'CE', 'SCK', 'MISO'], -11, 3.81, 0, -P, 'l'), ...row(['VCC=3V3', 'CSN=CS', 'MOSI', 'IRQ'], -11 + P, 3.81, 0, -P, 'l')], size: [29, 15.2, 12], sim: 'nrf24', pcb: 'pads', price: 2,
    solids: () => [box(-9.7, 0, 0, 5.1, 10.2, 2.5, BLACK), ...[0, 1, 2, 3].flatMap((i) => [box(-11, 3.81 - i * P, -2.5, 0.6, 0.6, 6, GOLD, { m: 1 }), box(-11 + P, 3.81 - i * P, -2.5, 0.6, 0.6, 6, GOLD, { m: 1 })]), board(29, 15.2, 2.5, DARK), ...chipOn(-1, 1, 4.1, 4, 4, ''), box(-2, -5, 4.1, 5, 2.4, 1.6, STEEL, { m: 1 }), ...[0, 1, 2].map((i) => box(9 + i * 1.8, 0, 4.11, 0.5, 12, 0.05, GOLD, { m: 1 })), box(3.5, 4, 4.1, 1.6, 0.9, 0.7, '#5cff8a', { live: 'on' })],
  },
  {
    id: 'hc05', name: 'Bluetooth module (HC-05)', category: 'Wireless', letter: 'U', summary: 'A serial line without the wire: what goes in at RXD on one comes out at TXD on the other. Pairs with another HC-05 on the same channel, or a phone.', words: 'bluetooth wireless serial uart hc-06 phone', options: [choice('channel', 'Paired with', ['Phone', 'Pair A', 'Pair B', 'Pair C'])], pins: across(['STATE', 'RXD=RX', 'TXD=TX', 'GND', 'VCC=5V', 'EN'], 0), size: [15.5, 37, 7], sim: 'hc05', plugs: true, pcb: 'pads', price: 6,
    solids: () => { const p = across(['STATE', 'RXD', 'TXD', 'GND', 'VCC', 'EN'], 0); return [...headerUnder(p, 2.5), board(15.5, 37, 2.5, BLUE, 0, 17), box(0, 20, 4.1, 13, 27, 0.8, GREEN), box(0, 17, 4.9, 10, 10, 1.6, BLACK), box(4, 3.5, 4.1, 1.6, 0.9, 0.7, '#ff5b4d', { live: 'on' }), words(0, 31, 4.95, 10, 3, 'HC-05', WHITE)]; },
  },
  {
    id: 'hc12', name: 'Long-range radio (HC-12)', category: 'Wireless', letter: 'U', summary: 'A serial line by radio, up to 1 km: every HC-12 on the same channel hears it.', words: 'wireless serial 433mhz lora', options: [choice('channel', 'Channel', ['1', '2', '3', '4'])], pins: across(['VCC=5V=3V3', 'GND', 'RXD=RX', 'TXD=TX', 'SET'], 0), size: [15, 28, 7], sim: 'hc12', plugs: true, pcb: 'pads', price: 5,
    solids: () => { const p = across(['VCC', 'GND', 'RXD', 'TXD', 'SET'], 0); return [...headerUnder(p, 2.5), board(15, 28, 2.5, GREEN, 0, 12), box(0, 15, 4.1, 11, 14, 2.4, STEEL, { m: 1 }), cyl(5, 24, 5, 3.5, 12, GOLD, { ax: 'y', m: 1 })]; },
  },
];
