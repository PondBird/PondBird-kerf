/** The program a new board starts with, in each language it can be written in. */
import { profileOf, type BoardLanguage } from '../twin/profiles';
import type { Program } from './types';

export const LANGUAGE_NAME: Record<BoardLanguage, string> = { arduino: 'Arduino C++', python: 'Python', verilog: 'Verilog', hex: 'Compiled .hex' };

export function startCode(board: string, language: BoardLanguage = profileOf(board).languages[0]): Program {
  if (language === 'verilog') return { language, code: `// Runs on the board's 12 MHz clock (pin 20). led_g is the green light on the board.\nmodule top(input clk, output led_g);\n  reg [23:0] count = 0;\n  always @(posedge clk) count <= count + 1;\n  assign led_g = count[22];\nendmodule\n` };
  if (language === 'python') {
    if (board === 'pi') return { language, code: `from gpiozero import LED\nfrom time import sleep\n\nled = LED(17)\n\nwhile True:\n    led.on()\n    sleep(0.5)\n    led.off()\n    sleep(0.5)\n` };
    return { language, code: `from machine import Pin\nfrom time import sleep\n\nled = Pin(${board === 'pico' ? '"LED"' : '2'}, Pin.OUT)\n\nwhile True:\n    led.value(not led.value())\n    sleep(0.5)\n` };
  }
  if (language === 'hex') return { language, code: '' };
  return { language: 'arduino', code: `void setup() {\n  pinMode(LED_BUILTIN, OUTPUT);\n  Serial.begin(${board === 'esp32' ? 115200 : 9600});\n}\n\nvoid loop() {\n  digitalWrite(LED_BUILTIN, HIGH);\n  delay(500);\n  digitalWrite(LED_BUILTIN, LOW);\n  delay(500);\n  Serial.println("Hello from Kerf");\n}\n` };
}
