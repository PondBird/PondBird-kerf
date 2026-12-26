/** Ready-made circuits: each one works when Run is pressed, and is a start for something larger. */
import { addPart, connect, layOutBench, newCircuit, setProgram } from './model';
import { tidySchematic } from './schematic';
import type { Circuit, Language } from './types';

export type PartLine = [type: string, ref?: string, opts?: Record<string, string>, name?: string];
/** A circuit from a short list: parts, then wires as 'U1.D9 R1.1'. */
export function quickCircuit(name: string, parts: PartLine[], wires: string[], code: Record<string, [Language, string]> = {}): Circuit {
  const c = newCircuit(name);
  for (const [type, ref, opts, label] of parts) addPart(c, { type, ...(ref ? { ref } : {}), ...(opts ? { opts } : {}), ...(label ? { name: label } : {}) });
  for (const w of wires) { const [a, b] = w.trim().split(/\s+/); connect(c, a, b); }
  for (const [ref, [language, text]] of Object.entries(code)) setProgram(c, ref, { language, code: text });
  tidySchematic(c); layOutBench(c, true);
  return c;
}

const RADIO = `#include <SPI.h>
#include <nRF24L01.h>
#include <RF24.h>

RF24 radio(9, 10);  // CE, CSN
const byte address[6] = "KERF1";

struct Command {
  int speed;  // -255 to 255
  int turn;   // -255 to 255
  bool horn;
};
Command cmd;
`;
const DRIVE = `
const int PWMA = 3, AIN1 = 4, AIN2 = 2, PWMB = 6, BIN1 = 7, BIN2 = 8;
const int DRIVER[] = {PWMA, AIN1, AIN2, PWMB, BIN1, BIN2};

// speed: -255 to 255
void side(int in1, int in2, int pwm, int speed) {
  digitalWrite(in1, speed > 0);
  digitalWrite(in2, speed < 0);
  analogWrite(pwm, constrain(abs(speed), 0, 255));
}
void drive(int left, int right) {
  side(AIN1, AIN2, PWMA, left);
  side(BIN1, BIN2, PWMB, right);
}
`;
const PINS = 'for (int pin : DRIVER) pinMode(pin, OUTPUT);';
const TT = { type: 'TT gear motor (3 to 6 V)' }, PACK = { type: '2 × 18650 (7.4 V)' };
const DRIVER = ['U2.PWMA U1.D3', 'U2.AIN1 U1.D4', 'U2.AIN2 U1.D2', 'U2.PWMB U1.D6', 'U2.BIN1 U1.D7', 'U2.BIN2 U1.D8', 'U2.STBY U1.5V', 'U2.VCC U1.5V', 'U2.GND U1.GND', 'U2.VM BT1.+', 'BT1.- U1.GND', 'U1.VIN BT1.+', 'U2.AO1 M1.1', 'U2.AO2 M1.2', 'U2.BO1 M2.1', 'U2.BO2 M2.2'];
const LINK = ['U3.VCC U1.3V3', 'U3.GND U1.GND', 'U3.CE U1.D9', 'U3.CSN U1.D10', 'U3.MOSI U1.D11', 'U3.MISO U1.D12', 'U3.SCK U1.D13', 'C1.+ U1.3V3', 'C1.- U1.GND'];
const UNPLUGGED = { usb: 'Not plugged in' };

export interface Starter { id: string; name: string; about: string; make: () => Circuit[] }
export const STARTERS: Starter[] = [
  {
    id: 'blink', name: 'Button and light', about: 'An Arduino Nano lights an LED while a button is held. The best place to begin.',
    make: () => [quickCircuit('Button and light', [['arduino-nano', 'U1'], ['resistor', 'R1', { value: '220' }], ['led', 'D1', { color: 'Green' }], ['button', 'S1']], ['U1.D9 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'S1.1 U1.D2', 'S1.2 U1.GND.2'], {
      U1: ['arduino', `const int LED = 9;
const int BUTTON = 2;

void setup() {
  pinMode(LED, OUTPUT);
  pinMode(BUTTON, INPUT_PULLUP);  // reads LOW while it is pressed
  Serial.begin(9600);
}

void loop() {
  bool pressed = digitalRead(BUTTON) == LOW;
  digitalWrite(LED, pressed ? HIGH : LOW);
  Serial.println(pressed ? "On" : "Off");
  delay(50);
}
`] })],
  },
  {
    id: 'avoider', name: 'Robot that avoids things', about: 'Two geared motors, a motor driver and a distance sensor. It drives until something is near, backs off and turns.',
    make: () => [quickCircuit('Avoiding robot', [['arduino-nano', 'U1', UNPLUGGED], ['tb6612', 'U2'], ['battery', 'BT1', PACK], ['dc-motor', 'M1', TT, 'Left motor'], ['dc-motor', 'M2', TT, 'Right motor'], ['ultrasonic', 'U3', undefined, 'Front distance sensor']],
      [...DRIVER, 'U3.VCC U1.5V', 'U3.GND U1.GND', 'U3.TRIG U1.A0', 'U3.ECHO U1.A1'], {
        U1: ['arduino', `const int TRIG = A0, ECHO = A1;
${DRIVE}
// distance to what is in front, in cm
long distance() {
  digitalWrite(TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG, LOW);
  long time = pulseIn(ECHO, HIGH, 25000);
  return time == 0 ? 400 : time / 58;
}

void setup() {
  ${PINS}
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
  Serial.begin(9600);
}

void loop() {
  long cm = distance();
  Serial.println(cm);
  if (cm < 25) {
    drive(-150, -150);
    delay(400);
    drive(160, -160);
    delay(450);
  } else {
    drive(180, 180);
  }
  delay(40);
}
`] })],
  },
  {
    id: 'radio', name: 'Radio robot and wireless controller', about: 'Two circuits: a hand controller with a joystick, and a robot that follows it by radio. Run both and move the stick.',
    make: () => [
      quickCircuit('Wireless controller', [['arduino-nano', 'U1', UNPLUGGED], ['nrf24', 'U3'], ['joystick', 'JS1'], ['button', 'S1', undefined, 'Horn'], ['battery', 'BT1', { type: '9 V block' }], ['slide-switch', 'SW1', undefined, 'Power'], ['electrolytic', 'C1', { value: '10u' }]],
        [...LINK, 'JS1.5V U1.5V', 'JS1.GND U1.GND', 'JS1.VRX U1.A0', 'JS1.VRY U1.A1', 'S1.1 U1.D2', 'S1.2 U1.GND.2', 'BT1.+ SW1.C', 'SW1.A U1.VIN', 'BT1.- U1.GND'], {
          U1: ['arduino', `${RADIO}
void setup() {
  pinMode(2, INPUT_PULLUP);
  Serial.begin(9600);
  radio.begin();
  radio.openWritingPipe(address);
  radio.stopListening();
}

// the middle of the stick reads about 512; a little either side of it counts as still
int stick(int pin) {
  int v = map(analogRead(pin), 0, 1023, -255, 255);
  return abs(v) < 20 ? 0 : v;
}

void loop() {
  cmd.speed = stick(A1);
  cmd.turn = stick(A0);
  cmd.horn = digitalRead(2) == LOW;
  bool heard = radio.write(&cmd, sizeof(cmd));
  Serial.println(heard ? "Robot heard it" : "No answer");
  delay(30);
}
`] }),
      quickCircuit('Radio robot', [['arduino-nano', 'U1', UNPLUGGED], ['tb6612', 'U2'], ['nrf24', 'U3'], ['battery', 'BT1', PACK], ['dc-motor', 'M1', TT, 'Left motor'], ['dc-motor', 'M2', TT, 'Right motor'], ['buzzer', 'BZ1', { type: 'Active' }, 'Horn'], ['electrolytic', 'C1', { value: '10u' }]],
        [...DRIVER, ...LINK, 'BZ1.+ U1.D5', 'BZ1.- U1.GND'], {
          U1: ['arduino', `${RADIO}${DRIVE}
const int HORN = 5;
unsigned long lastHeard = 0;

void setup() {
  ${PINS}
  pinMode(HORN, OUTPUT);
  Serial.begin(9600);
  radio.begin();
  radio.openReadingPipe(0, address);
  radio.startListening();
}

void loop() {
  if (radio.available()) {
    radio.read(&cmd, sizeof(cmd));
    lastHeard = millis();
    drive(cmd.speed + cmd.turn, cmd.speed - cmd.turn);
    digitalWrite(HORN, cmd.horn);
  }
  // stop if the controller goes quiet
  if (millis() - lastHeard > 500) drive(0, 0);
}
`] }),
    ],
  },
  {
    id: 'wired', name: 'Wired controller', about: 'A joystick and two buttons on a cable work two motors and an arm servo through an L298N driver.',
    make: () => [quickCircuit('Wired controller', [['arduino-uno', 'U1', UNPLUGGED], ['joystick', 'JS1'], ['button', 'S1', undefined, 'Arm up'], ['button', 'S2', undefined, 'Arm down'], ['l298n', 'U2'], ['dc-motor', 'M1', TT, 'Left motor'], ['dc-motor', 'M2', TT, 'Right motor'], ['servo', 'M3', undefined, 'Arm'], ['battery', 'BT1', PACK]],
      ['BT1.+ U2.VS', 'BT1.- U2.GND', 'U1.VIN BT1.+', 'U1.GND U2.GND', 'JS1.5V U1.5V', 'JS1.GND U1.GND', 'JS1.VRX U1.A0', 'JS1.VRY U1.A1', 'S1.1 U1.D2', 'S1.2 U1.GND', 'S2.1 U1.D4', 'S2.2 U1.GND', 'U2.ENA U1.D5', 'U2.IN1 U1.D7', 'U2.IN2 U1.D8', 'U2.IN3 U1.D10', 'U2.IN4 U1.D11', 'U2.ENB U1.D6', 'U2.OUT1 M1.1', 'U2.OUT2 M1.2', 'U2.OUT3 M2.1', 'U2.OUT4 M2.2', 'M3.V+ U2.5V', 'M3.GND U2.GND', 'M3.SIG U1.D9'], {
        U1: ['arduino', `#include <Servo.h>

const int ENA = 5, IN1 = 7, IN2 = 8, ENB = 6, IN3 = 10, IN4 = 11;
const int DRIVER[] = {ENA, IN1, IN2, ENB, IN3, IN4};
const int UP = 2, DOWN = 4;
Servo arm;
int angle = 90;

void side(int in1, int in2, int en, int speed) {
  digitalWrite(in1, speed > 0);
  digitalWrite(in2, speed < 0);
  analogWrite(en, constrain(abs(speed), 0, 255));
}
int stick(int pin) {
  int v = map(analogRead(pin), 0, 1023, -255, 255);
  return abs(v) < 20 ? 0 : v;
}

void setup() {
  for (int pin : DRIVER) pinMode(pin, OUTPUT);
  pinMode(UP, INPUT_PULLUP);
  pinMode(DOWN, INPUT_PULLUP);
  arm.attach(9);
}

void loop() {
  int speed = stick(A1), turn = stick(A0);
  side(IN1, IN2, ENA, speed + turn);
  side(IN3, IN4, ENB, speed - turn);
  if (digitalRead(UP) == LOW) angle = min(angle + 2, 180);
  if (digitalRead(DOWN) == LOW) angle = max(angle - 2, 0);
  arm.write(angle);
  delay(20);
}
`] })],
  },
  {
    id: 'weather', name: 'Weather display', about: 'An ESP32 running Python reads temperature and humidity and writes them on a small screen.',
    make: () => [quickCircuit('Weather display', [['esp32', 'U1'], ['dht22', 'U2'], ['oled', 'DS1'], ['resistor', 'R1', { value: '10k' }]], ['U2.VCC U1.3V3', 'U2.GND U1.GND', 'U2.DATA U1.D4', 'R1.1 U1.3V3', 'R1.2 U1.D4', 'DS1.VCC U1.3V3', 'DS1.GND U1.GND.2', 'DS1.SCL U1.D22', 'DS1.SDA U1.D21'], {
      U1: ['python', `from machine import Pin, I2C
from time import sleep
import dht
import ssd1306

sensor = dht.DHT22(Pin(4))
screen = ssd1306.SSD1306_I2C(128, 64, I2C(0, scl=Pin(22), sda=Pin(21)))

while True:
    sensor.measure()
    t = sensor.temperature()
    h = sensor.humidity()
    print(t, h)
    screen.fill(0)
    screen.text("Weather", 0, 0)
    screen.text("{:.1f} C".format(t), 0, 22)
    screen.text("{:.0f} % humid".format(h), 0, 40)
    screen.show()
    sleep(1)
`] })],
  },
  {
    id: 'fpga', name: 'FPGA counter', about: 'Verilog on an iCE40 FPGA counts on a 7-segment display; a button holds the count.',
    make: () => { const seg = ['a', 'b', 'c', 'd', 'e', 'f', 'g'], pins = [23, 25, 26, 27, 32, 35, 31]; return [quickCircuit('FPGA counter', [['fpga', 'U1'], ['seven-segment', 'DS1'], ['button', 'S1', undefined, 'Hold'], ...seg.map((_, i): PartLine => ['resistor', `R${i + 1}`, { value: '220' }])], [...seg.flatMap((g, i) => [`U1.P${pins[i]} R${i + 1}.1`, `R${i + 1}.2 DS1.${g}`]), 'DS1.COM U1.GND', 'S1.1 U1.P2', 'S1.2 U1.GND.2'], {
      U1: ['verilog', `// Counts 0 to 9 on a common-cathode display, two steps a second.
// The button's pin needs its pull-up, set in the pin file:
// set_io -pullup yes P2 2
module top(
  input clk,            // 12 MHz, from the board
  input P2,             // the button, low while it is pressed
  output P23, output P25, output P26, output P27, output P32, output P35, output P31
);
  reg [22:0] slow = 0;
  reg [3:0] digit = 0;
  reg [6:0] lit;

  always @(posedge clk) begin
    if (slow == 23'd5_999_999) begin
      slow <= 0;
      if (P2) digit <= (digit == 9) ? 4'd0 : digit + 4'd1;
    end else slow <= slow + 1;
  end

  always @(*) case (digit)
    0: lit = 7'b0111111;
    1: lit = 7'b0000110;
    2: lit = 7'b1011011;
    3: lit = 7'b1001111;
    4: lit = 7'b1100110;
    5: lit = 7'b1101101;
    6: lit = 7'b1111101;
    7: lit = 7'b0000111;
    8: lit = 7'b1111111;
    default: lit = 7'b1101111;
  endcase

  assign {P31, P35, P32, P27, P26, P25, P23} = lit;
endmodule
`] })]; },
  },
];
