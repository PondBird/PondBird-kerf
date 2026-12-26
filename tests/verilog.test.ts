import { describe, expect, it } from 'vitest';
import { build, sim } from './circuit-kit';
import { compileVerilog } from '../src/twin/verilog/compile';
import { VerilogRuntime } from '../src/twin/verilog/runtime';

/** Runs a module with a clk for some cycles and reads its signals. */
function hw(src: string, set: Record<string, number> = {}) {
  const d = compileVerilog(src, (p) => (p === 'clk' ? 12e6 : null)), printed: string[] = [];
  const m = new Function('$h', '$o', '$e', '$t', d.js)(() => false, (f: string) => printed.push(f), (e: string) => { throw new Error(e); }, () => 0) as { start(): void; settle(): void; runs: ((n: number) => number)[]; set: Record<string, (b: number, v: number) => void>; get: Record<string, () => number | bigint> };
  const put = (n: string, v: number) => { const w = d.ports.find((p) => p.name === n)!.sig.w; for (let b = 0; b < w; b++) m.set[n](b, Math.floor(v / 2 ** b) & 1); m.settle(); };
  m.start(); for (const [k, v] of Object.entries(set)) put(k, v);
  return { d, put, run: (n = 1) => { m.runs[0](n); }, get: (n: string) => m.get[n](), printed };
}
const fails = (src: string) => { const l = new VerilogRuntime(src).load(); return l.ok ? '' : `${l.errors[0].line}: ${l.errors[0].message}`; };

describe('Verilog, the language', () => {
  it('works values out in the widths Verilog gives them', () => {
    const h = hw(`module t(input [7:0] a, input [7:0] b, output [8:0] sum, output [7:0] wrap, output [7:0] sh, output lt, output slt, output [15:0] cat, output [3:0] red, output signed [7:0] sr, output [7:0] m, output [7:0] ext, output [39:0] wide, output [7:0] sel, output [7:0] q, output [7:0] r);
  assign sum = a + b; assign wrap = a + b; assign sh = (a << 2) >> 1; assign lt = a < b; assign slt = $signed(a) < $signed(b);
  assign cat = {a[3:0], {2{b[7:6]}}, 8'hA5}; assign red = {&a, |a, ^a, !a}; assign sr = $signed(a) >>> 2; assign m = a * b; assign ext = $signed(a[3:0]); assign wide = {a, b, a, b, a} + 1; assign sel = a[7 -: 4] + b[b[2:0]]; assign q = a / b; assign r = a % b;
endmodule`, { a: 0xf3, b: 0x91 });
    expect([h.get('sum'), h.get('wrap'), h.get('sh'), h.get('lt'), h.get('slt')]).toEqual([0x184, 0x84, 0xcc >> 1, 0, 0]);
    expect(h.get('cat')).toBe(0x3aa5); expect(h.get('red')).toBe(0b0100); expect(h.get('sr')).toBe(0xfc); expect(h.get('m')).toBe((0xf3 * 0x91) & 255); expect(h.get('ext')).toBe(0x03);
    expect(h.get('wide')).toBe(0xf391f391f4n); expect(h.get('sel')).toBe(15); expect(h.get('q')).toBe(1); expect(h.get('r')).toBe(0xf3 - 0x91);
    h.put('a', 0x7c); expect(h.get('slt')).toBe(0); h.put('a', 0x80); expect(h.get('slt')).toBe(1); h.put('a', 0x0c); expect(h.get('ext')).toBe(0xfc);
  });
  it('changes clocked values together, and blocking ones in order', () => {
    const h = hw(`module t(input clk, output reg [3:0] a, output reg [3:0] b, output reg [3:0] c);
  reg [3:0] t; initial begin a = 1; b = 2; end
  always @(posedge clk) begin a <= b; b <= a; t = a + b; c <= t; end
endmodule`);
    h.run(); expect([h.get('a'), h.get('b'), h.get('c')]).toEqual([2, 1, 3]); h.run(2); expect([h.get('a'), h.get('b')]).toEqual([2, 1]);
  });
  it('has modules in modules, parameters, generate, functions, memories and state machines', () => {
    const h = hw(`\`define TOP 3
module counter #(parameter W = 4, parameter MAX = 9)(input clk, input rst_n, input en, output reg [W-1:0] n, output wrap);
  assign wrap = en && n == MAX;
  always @(posedge clk or negedge rst_n) if (!rst_n) n <= 0; else if (en) n <= wrap ? 0 : n + 1'b1;
endmodule
module top(input clk, input rst_n, output [3:0] ones, output [3:0] tens, output [7:0] gray, output reg [1:0] state, output reg [7:0] rd, output [3:0] rev);
  wire w;
  counter u0(.clk(clk), .rst_n(rst_n), .en(1'b1), .n(ones), .wrap(w));
  counter #(.MAX(5)) u1(.clk(clk), .rst_n(rst_n), .en(w), .n(tens), .wrap());
  function [7:0] g(input [7:0] x); g = x ^ (x >> 1); endfunction
  assign gray = g({tens, ones});
  genvar i; generate for (i = 0; i < 4; i = i + 1) begin : flip assign rev[i] = ones[3 - i]; end endgenerate
  localparam IDLE = 2'd0, GO = 2'd1, DONE = 2'd2;
  always @(posedge clk) case (state) IDLE: if (ones == \`TOP) state <= GO; GO: state <= DONE; default: state <= IDLE; endcase
  reg [7:0] mem [0:15]; integer k; initial for (k = 0; k < 16; k = k + 1) mem[k] = k * 3;
  always @(posedge clk) begin rd <= mem[ones]; mem[0] <= 8'd77; end
endmodule`, { rst_n: 1 });
    h.run(4); expect([h.get('ones'), h.get('state')]).toEqual([4, 1]); h.run(); expect([h.get('state'), h.get('rd')]).toEqual([2, 12]);
    h.run(18); expect([h.get('ones'), h.get('tens'), h.get('gray'), h.get('rev')]).toEqual([3, 2, 0x23 ^ 0x11, 0b1100]);
    h.run(8); expect(h.get('rd')).toBe(77); h.put('rst_n', 0); expect(h.get('tens')).toBe(0); h.run(5); expect(h.get('ones')).toBe(0);
  });
  it('settles logic in the order it depends on, with carries and slower clocks made inside', () => {
    const h = hw(`module t(input clk, input [7:0] a, input [7:0] b, output [7:0] s, output reg [3:0] slow, output reg [2:0] y);
  wire [8:0] c; assign y1 = 0; wire y1; assign c[0] = 0;
  genvar i; generate for (i = 0; i < 8; i = i + 1) begin assign s[i] = a[i] ^ b[i] ^ c[i]; assign c[i+1] = (a[i] & b[i]) | (c[i] & (a[i] ^ b[i])); end endgenerate
  reg [2:0] d = 0; always @(posedge clk) d <= d + 1; always @(posedge d[2]) slow <= slow + 1;
  always @(*) begin casez (a[3:0]) 4'b1???: y = 3; 4'b01??: y = 2; 4'b001?: y = 1; default: y = 0; endcase end
endmodule`.replace('assign y1 = 0; wire y1; ', ''), { a: 200, b: 100 });
    expect(h.get('s')).toBe(44); expect(h.get('y')).toBe(3); h.put('a', 5); expect(h.get('s')).toBe(105); expect(h.get('y')).toBe(2); h.run(28); expect(h.get('slow')).toBe(4);
  });
  it('explains what an FPGA cannot do, with the line', () => {
    expect(fails('module top(input clk, output reg led_red);\nalways begin\n#10 led_red = 1; end\nendmodule')).toMatch(/^2: .*@/);
    expect(fails('module top(input clk, output reg led_red);\ninitial begin\n#10 led_red = 1; end\nendmodule')).toMatch(/^3: Delays/);
    expect(fails('module top(input clk, output reg led_red);\nalways @(posedge clk) led_red <= 1;\nalways @(posedge clk) led_red <= 0;\nendmodule')).toMatch(/^3: led_red is set in two places: line 2 and line 3/);
    expect(fails('module top(input clk, output lamp);\nassign lamp = 1;\nendmodule')).toMatch(/^1: Which pin is lamp on\? .*set_io lamp 28/);
    expect(fails('module top(input clk, output led_red);\nassign led_red = foo;\nendmodule')).toMatch(/^2: foo is not declared/);
    expect(fails('module top(input clk, output led_red)\nassign led_red = 1;\nendmodule')).toMatch(/^1: ; is missing/);
    expect(fails('module top(input clk, output led_red);\nassign led_red = 1;')).toMatch(/top has no endmodule/);
    expect(fails('// set_io lamp 28\nmodule top(input clk, output lamp);\nassign lamp = 1;\nendmodule')).toBe('');
  });
});

const fpga = (code: string, parts: Parameters<typeof build>[0], wires: string[]) => build([['fpga', 'U1'], ...parts], wires, { U1: ['verilog', code] });
describe('an FPGA in a circuit', () => {
  it('blinks its own light and an LED, and reads a button', async () => {
    const s = await sim(fpga(`// set_io lamp 28
// set_io -pullup yes btn 38
module top(input clk, input btn, output lamp, output led_red, output led_green, output led_blue);
  reg [23:0] n = 0; always @(posedge clk) n <= n + 1;
  assign lamp = n[21] & btn; assign led_red = ~n[21]; assign led_green = 1; assign led_blue = 1;
endmodule`, [['resistor', 'R1', { value: '220' }], ['led', 'D1'], ['button', 'SW1']], ['U1.28 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'U1.38 SW1.1', 'SW1.2 U1.GND']));
    let on = 0; for (let i = 0; i < 70; i++) { await s.step(10); if ((s.part('D1').amps ?? 0) > 0.002) on++; } expect(s.errors()).toBe(''); expect(on).toBeGreaterThan(28); expect(on).toBeLessThan(42);
    s.set('SW1', 'pressed', 1); await s.step(30); let lit = 0; for (let i = 0; i < 40; i++) { await s.step(10); if ((s.part('D1').amps ?? 0) > 1e-4) lit++; } expect(lit).toBe(0); expect(s.problems).toEqual([]);
  });
  it('dims with PWM, turns a servo and measures distance', async () => {
    const s = await sim(fpga(`module pwm(input clk, input [7:0] duty, output out);
  reg [15:0] c = 0; always @(posedge clk) c <= c + 1; assign out = c[13:6] < duty;
endmodule
module servo(input clk, input [15:0] us, output reg out);
  reg [3:0] d = 0; reg [14:0] t = 0;
  always @(posedge clk) begin if (d == 11) begin d <= 0; t <= t == 19999 ? 0 : t + 1; end else d <= d + 1; out <= t < us; end
endmodule
module top(input clk, input gpio_38, output reg gpio_42, output gpio_28, output gpio_36);
  reg [19:0] n = 0; reg [17:0] high = 0; reg [17:0] last = 0; reg e = 0;
  always @(posedge clk) begin
    n <= n == 720000 ? 0 : n + 1; gpio_42 <= n < 120; e <= gpio_38;
    if (n == 0) high <= 0; else if (e) high <= high + 1; if (n == 719999) begin last <= high; $display("%0d mm", high * 10 / 700); end
  end
  pwm p(clk, 8'd64, gpio_28); servo s(clk, last < 14000 ? 16'd1000 : 16'd2000, gpio_36);
endmodule`, [['resistor', 'R1', { value: '220' }], ['led', 'D1'], ['servo', 'M1'], ['ultrasonic', 'S1'], ['resistor', 'R2', { value: '1k' }], ['resistor', 'R3', { value: '2k' }]],
    ['U1.28 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'M1.SIG U1.36', 'M1.VCC U1.5V', 'M1.GND U1.GND', 'S1.VCC U1.5V', 'S1.GND U1.GND', 'S1.TRIG U1.42', 'S1.ECHO R2.1', 'R2.2 U1.38', 'R2.2 R3.1', 'R3.2 U1.GND']));
    const t0 = Date.now(); s.set('S1', 'cm', 10); await s.step(600); const took = Date.now() - t0;
    expect(s.errors()).toBe(''); expect(s.part('D1').amps!).toBeGreaterThan(0.0004); expect(s.part('D1').amps!).toBeLessThan(0.0022);
    const mm = Number(s.out('U1').trim().split('\r\n').pop()!.split(' ')[0]); expect(mm).toBeGreaterThan(92); expect(mm).toBeLessThan(108);
    const a = s.part('M1').angle!; s.set('S1', 'cm', 60); await s.step(700); expect(s.part('M1').angle! - a).toBeGreaterThan(70);
    expect(took).toBeLessThan(4000);
  });
  it("uses the chip's own oscillator and LED driver, and lets go of a two-way pin", async () => {
    const s = await sim(fpga(`module top(output rgb0, output rgb1, output rgb2, inout gpio_28);
  wire clk; SB_HFOSC #(.CLKHF_DIV("0b11")) osc(.CLKHFPU(1'b1), .CLKHFEN(1'b1), .CLKHF(clk));
  reg [22:0] n = 0; always @(posedge clk) n <= n + 1;
  SB_RGBA_DRV #(.RGB0_CURRENT("0b000001")) rgb(.CURREN(1'b1), .RGBLEDEN(1'b1), .RGB0PWM(1'b0), .RGB1PWM(n[2]), .RGB2PWM(1'b0), .RGB0(rgb0), .RGB1(rgb1), .RGB2(rgb2));
  assign gpio_28 = n[20] ? 1'b0 : 1'bz;
endmodule`, [['resistor', 'R1', { value: '1k' }], ['led', 'D1']], ['U1.3V3 R1.1', 'R1.2 D1.A', 'D1.K U1.28']));
    let on = 0; for (let i = 0; i < 70; i++) { await s.step(10); if ((s.part('D1').amps ?? 0) > 5e-4) on++; } expect(s.errors()).toBe(''); expect(on).toBeGreaterThan(18); expect(on).toBeLessThan(45); expect(s.part('U1').glow!.rgb.c).toBe('#0000ff');
  });
});
