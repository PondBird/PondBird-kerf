import { describe, expect, it } from 'vitest';
import { translateSketch } from '../src/twin/translate';
import { build, sim } from './circuit-kit';

const uno = (code: string, parts: Parameters<typeof build>[0], wires: string[]) => build([['arduino-uno', 'U1'], ...parts], wires, { U1: code });

describe('boards running code in circuits', () => {
  it('blinks an LED from an Arduino pin, with a button to stop it', async () => {
    const c = uno(`const int led = 13, btn = 2;
void setup() { pinMode(led, OUTPUT); pinMode(btn, INPUT_PULLUP); Serial.begin(9600); Serial.println("ready"); }
void loop() { if (digitalRead(btn) == LOW) { digitalWrite(led, LOW); return; } digitalWrite(led, HIGH); delay(100); digitalWrite(led, LOW); delay(100); }`,
    [['resistor', 'R1', { value: '220' }], ['led', 'D1'], ['button', 'SW1']], ['U1.13 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'U1.2 SW1.1', 'SW1.2 U1.GND']);
    const s = await sim(c);
    let on = 0, n = 0;
    for (let t = 0; t < 1000; t += 10) { await s.step(10); n++; if ((s.part('D1').amps ?? 0) > 0.005) on++; }
    expect(on / n).toBeGreaterThan(0.4); expect(on / n).toBeLessThan(0.6);
    expect(s.out('U1')).toBe('ready\r\n');
    s.set('SW1', 'pressed', 1); await s.step(250);
    expect(s.part('D1').amps!).toBeLessThan(1e-4);
    expect(s.problems).toEqual([]);
  });
  it('dims an LED from a potentiometer', async () => {
    const c = uno('void setup() { pinMode(9, OUTPUT); } void loop() { analogWrite(9, analogRead(A0) / 4); delay(5); }',
      [['resistor', 'R1', { value: '220' }], ['led', 'D1'], ['potentiometer', 'RV1']], ['U1.9 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'RV1.A U1.GND', 'RV1.B U1.5V', 'RV1.W U1.A0']);
    const s = await sim(c), read = async (v: number) => { s.set('RV1', 'turn', v); await s.step(60); return s.part('D1').amps!; };
    const low = await read(10), mid = await read(50), high = await read(100);
    expect(low).toBeGreaterThan(0.0003); expect(mid / high).toBeGreaterThan(0.42); expect(mid / high).toBeLessThan(0.58); expect(low / high).toBeLessThan(0.2);
  });
  it('turns a servo, reads an ultrasonic sensor and says which wire is wrong', async () => {
    const c = uno(`#include <Servo.h>
Servo s;
void setup() { s.attach(9); pinMode(7, OUTPUT); pinMode(8, INPUT); Serial.begin(9600); }
void loop() { digitalWrite(7, LOW); delayMicroseconds(2); digitalWrite(7, HIGH); delayMicroseconds(10); digitalWrite(7, LOW); long us = pulseIn(8, HIGH, 30000); float cm = us * 0.0343 / 2; Serial.println(cm); s.write(cm < 20 ? 20 : 160); delay(60); }`,
    [['servo', 'M1'], ['ultrasonic', 'S1']], ['M1.SIG U1.9', 'M1.VCC U1.5V', 'M1.GND U1.GND', 'S1.VCC U1.5V', 'S1.GND U1.GND', 'S1.TRIG U1.7', 'S1.ECHO U1.8']);
    const s = await sim(c);
    s.set('S1', 'cm', 10); await s.step(900);
    expect(Number(s.out('U1').trim().split('\r\n').pop())).toBeCloseTo(10, 0);
    expect(s.part('M1').angle!).toBeCloseTo(20, 0);
    s.set('S1', 'cm', 50); await s.step(1200);
    expect(s.part('M1').angle!).toBeCloseTo(160, 0);
  });
  it('drives a robot through an L298N', async () => {
    const c = uno(`void setup() { pinMode(8, OUTPUT); pinMode(7, OUTPUT); pinMode(5, OUTPUT); digitalWrite(8, HIGH); digitalWrite(7, LOW); analogWrite(5, 255); delay(700); analogWrite(5, 100); delay(700); digitalWrite(8, LOW); digitalWrite(7, HIGH); analogWrite(5, 255); }
void loop() {}`, [['battery', 'BT1', { type: '2 × 18650' }], ['l298n', 'U2'], ['dc-motor', 'M1']],
    ['BT1.+ U2.12V', 'BT1.- U2.GND', 'U2.GND U1.GND', 'U2.5V U1.5V', 'U1.8 U2.IN1', 'U1.7 U2.IN2', 'U1.5 U2.ENA', 'U2.OUT1 M1.1', 'U2.OUT2 M1.2']);
    const s = await sim(c);
    await s.step(690); const full = s.part('M1').rpm!;
    await s.step(700); const part = s.part('M1').rpm!;
    await s.step(900); const back = s.part('M1').rpm!;
    expect(full).toBeGreaterThan(80); expect(part).toBeGreaterThan(10); expect(part).toBeLessThan(full * 0.75); expect(back).toBeLessThan(-80);
  });
  it('warns when a pin drives a motor by itself', async () => {
    const s = await sim(uno('void setup() { pinMode(9, OUTPUT); digitalWrite(9, HIGH); } void loop() {}', [['dc-motor', 'M1']], ['U1.9 M1.1', 'M1.2 U1.GND']));
    await s.step(300);
    expect(s.notes()).toMatch(/D9 gives .* more than the 40 mA/);
  });
  it('writes on LCDs, OLEDs and NeoPixels, and reads sensors with their libraries', async () => {
    const c = uno(`#include <LiquidCrystal_I2C.h>
#include <Adafruit_SSD1306.h>
#include <Adafruit_NeoPixel.h>
#include <DHT.h>
#include <Adafruit_MPU6050.h>
#define N 8
LiquidCrystal_I2C lcd(0x27, 16, 2);
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
Adafruit_NeoPixel strip(N, 6, NEO_GRB + NEO_KHZ800);
DHT dht(4, DHT22);
Adafruit_MPU6050 mpu;
void setup() {
  Serial.begin(9600);
  lcd.init(); lcd.backlight(); lcd.setCursor(0, 0); lcd.print("Hello"); lcd.setCursor(3, 1); lcd.print(42);
  if (!oled.begin(SSD1306_SWITCHCAPVCC, 0x3C)) { Serial.println("no oled"); }
  oled.clearDisplay(); oled.setTextColor(SSD1306_WHITE); oled.setCursor(0, 0); oled.println("Hi"); oled.display();
  strip.begin(); strip.setPixelColor(1, strip.Color(255, 0, 0)); strip.show();
  dht.begin();
  if (!mpu.begin()) Serial.println("no mpu");
}
void loop() {
  sensors_event_t a, g, t;
  mpu.getEvent(&a, &g, &t);
  Serial.print(dht.readTemperature()); Serial.print(' '); Serial.print(dht.readHumidity(), 1); Serial.print(' '); Serial.println(a.acceleration.x);
  delay(200);
}`, [['lcd-i2c', 'DS1'], ['oled', 'DS2'], ['neopixel', 'LS1'], ['dht22', 'S1'], ['mpu6050', 'S2']],
    ['DS1.SDA U1.A4', 'DS1.SCL U1.A5', 'DS2.SDA U1.A4', 'DS2.SCL U1.A5', 'S2.SDA U1.A4', 'S2.SCL U1.A5', 'LS1.DIN U1.6', 'S1.DATA U1.4', ...['DS1', 'DS2', 'LS1', 'S1', 'S2'].flatMap((r) => [`${r}.VCC U1.5V`, `${r}.GND U1.GND`])]);
    const s = await sim(c);
    s.set('S1', 'temp', 31.5); s.set('S1', 'humidity', 40); s.set('S2', 'pitch', -30);
    await s.step(900);
    expect(s.errors()).toBe('');
    expect(s.part('DS1').text).toMatch(/^Hello +\n {3}42/);
    expect(/[1-9a-f]/.test(s.part('DS2').bitmap!)).toBe(true);
    expect(s.part('LS1').glow!.px1).toMatchObject({ c: '#ff0000', a: 1 });
    expect(s.out('U1').trim().split('\r\n').pop()).toBe('31.50 40.0 4.90');
    expect(s.problems).toEqual([]);
  });
  it('names the wire that is wrong when a library device does not match the code', async () => {
    const s = await sim(uno('#include <DHT.h>\nDHT dht(4, DHT22);\nvoid setup() { dht.begin(); Serial.begin(9600); }\nvoid loop() { Serial.println(dht.readTemperature()); delay(200); }', [['dht22', 'S1']], ['S1.VCC U1.5V', 'S1.GND U1.GND', 'S1.DATA U1.5']));
    await s.step(600);
    expect(s.out('U1')).toMatch(/nan/i);
    expect(s.notes()).toMatch(/DATA should go to D4 and goes to D5/);
  });
  it('reads a keypad', async () => {
    const s = await sim(uno(`#include <Keypad.h>
const byte ROWS = 4, COLS = 4;
char keys[ROWS][COLS] = { {'1','2','3','A'}, {'4','5','6','B'}, {'7','8','9','C'}, {'*','0','#','D'} };
byte rowPins[ROWS] = {9, 8, 7, 6}; byte colPins[COLS] = {5, 4, 3, 2};
Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);
void setup() { Serial.begin(9600); }
void loop() { char key = keypad.getKey(); if (key) { Serial.println(key); } if (key == '#') Serial.println("hash"); }`, [['keypad', 'KP1']],
    ['KP1.R1 U1.9', 'KP1.R2 U1.8', 'KP1.R3 U1.7', 'KP1.R4 U1.6', 'KP1.C1 U1.5', 'KP1.C2 U1.4', 'KP1.C3 U1.3', 'KP1.C4 U1.2']));
    await s.step(50); s.set('KP1', 'key', 5); await s.step(50); s.set('KP1', 'key', -1); await s.step(50); s.set('KP1', 'key', 14); await s.step(50);
    expect(s.errors()).toBe('');
    expect(s.out('U1')).toBe('5\r\n#\r\nhash\r\n');
  });
  it('drives a robot by radio: a controller in one circuit, the robot in another', async () => {
    const wires = ['S1.VCC U1.3V3', 'S1.GND U1.GND', 'S1.CE U1.9', 'S1.CSN U1.10', 'S1.SCK U1.13', 'S1.MOSI U1.11', 'S1.MISO U1.12'];
    const head = '#include <SPI.h>\n#include <nRF24L01.h>\n#include <RF24.h>\nRF24 radio(9, 10);\nconst byte address[6] = "00001";\nstruct Command { int speed; int turn; bool horn; };\nCommand cmd;\n';
    const tx = build([['arduino-uno', 'U1'], ['nrf24', 'S1'], ['joystick', 'JS1']], [...wires, 'JS1.VCC U1.5V', 'JS1.GND U1.GND', 'JS1.VRX U1.A0', 'JS1.VRY U1.A1', 'JS1.SW U1.2'],
      { U1: `${head}void setup() { Serial.begin(9600); radio.begin(); radio.openWritingPipe(address); radio.stopListening(); pinMode(2, INPUT_PULLUP); }
void loop() { cmd.speed = map(analogRead(A1), 0, 1023, -255, 255); cmd.turn = analogRead(A0); cmd.horn = digitalRead(2) == LOW; bool ok = radio.write(&cmd, sizeof(cmd)); Serial.println(ok ? "ok" : "fail"); delay(20); }` }, 'Controller');
    const rx = build([['arduino-uno', 'U1'], ['nrf24', 'S1']], wires,
      { U1: `${head}void setup() { Serial.begin(9600); radio.begin(); radio.openReadingPipe(0, address); radio.startListening(); }
void loop() { if (radio.available()) { radio.read(&cmd, sizeof(cmd)); Serial.print(cmd.speed); Serial.print(','); Serial.println(cmd.horn); } }` }, 'Robot');
    const s = await sim(tx, rx);
    s.set('JS1', 'y', 100); s.set('JS1', 'sw', 1);
    await s.step(400);
    expect(s.errors()).toBe('');
    expect(s.out('U1', tx)).toMatch(/ok/);
    expect(s.out('U1', rx).trim().split('\r\n').pop()).toMatch(/^25\d,1$/);
  });
  it('talks between ESP32s with ESP-NOW and Bluetooth to a phone', async () => {
    const a = build([['esp32', 'U1']], [], { U1: `#include <esp_now.h>
#include <WiFi.h>
uint8_t peer[] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
typedef struct struct_message { char a[32]; int b; float c; } struct_message;
struct_message myData;
esp_now_peer_info_t peerInfo;
void OnDataSent(const uint8_t *mac_addr, esp_now_send_status_t status) { Serial.println(status == ESP_NOW_SEND_SUCCESS ? "sent" : "lost"); }
void setup() { Serial.begin(115200); WiFi.mode(WIFI_STA); if (esp_now_init() != ESP_OK) { return; } esp_now_register_send_cb(OnDataSent); memcpy(peerInfo.peer_addr, peer, 6); peerInfo.channel = 0; peerInfo.encrypt = false; if (esp_now_add_peer(&peerInfo) != ESP_OK) return; }
void loop() { strcpy(myData.a, "HELLO"); myData.b = 70000; myData.c = 1.25; esp_err_t result = esp_now_send(peer, (uint8_t *) &myData, sizeof(myData)); delay(100); }` }, 'A');
    const b = build([['esp32', 'U1']], [], { U1: `#include <esp_now.h>
#include <WiFi.h>
#include "BluetoothSerial.h"
BluetoothSerial SerialBT;
typedef struct { char a[32]; int b; float c; } Msg;
Msg got;
void OnDataRecv(const uint8_t * mac, const uint8_t *incomingData, int len) { memcpy(&got, incomingData, sizeof(got)); Serial.print(got.a); Serial.print(" "); Serial.print(got.b); Serial.print(" "); Serial.println(got.c); }
void setup() { Serial.begin(115200); SerialBT.begin("Robot"); WiFi.mode(WIFI_STA); esp_now_init(); esp_now_register_recv_cb(OnDataRecv); }
void loop() { if (SerialBT.available()) { char c = SerialBT.read(); if (c == 'F') SerialBT.println("forward"); } delay(5); }` }, 'B');
    const s = await sim(a, b);
    await s.step(250);
    s.phoneSend(s.key('U1', b), 'F');
    await s.step(100);
    expect(s.errors()).toBe('');
    expect(s.out('U1', a)).toMatch(/sent/);
    expect(s.out('U1', b)).toMatch(/^HELLO 70000 1\.25/);
    expect(s.phone.get(s.key('U1', b))).toMatch(/forward/);
  });
  it('passes serial text through HC-05 modules to a phone', async () => {
    const s = await sim(uno(`#include <SoftwareSerial.h>
SoftwareSerial bt(10, 11);
void setup() { bt.begin(9600); pinMode(13, OUTPUT); }
void loop() { if (bt.available()) { char c = bt.read(); digitalWrite(13, c == '1' ? HIGH : LOW); bt.print("got "); bt.println(c); } }`, [['hc05', 'U2']], ['U2.VCC U1.5V', 'U2.GND U1.GND', 'U2.TXD U1.10', 'U2.RXD U1.11']));
    await s.step(100); s.phoneSend(s.key('U2'), '1'); await s.step(100);
    expect(s.errors()).toBe('');
    expect(s.phone.get(s.key('U2'))).toBe('got 1\r\n');
  });
  it('turns steppers through an A4988 and a ULN2003', async () => {
    const s = await sim(uno(`#include <Stepper.h>
Stepper small(2048, 8, 10, 9, 11);
void setup() { pinMode(2, OUTPUT); pinMode(3, OUTPUT); digitalWrite(3, HIGH); for (int i = 0; i < 100; i++) { digitalWrite(2, HIGH); delayMicroseconds(800); digitalWrite(2, LOW); delayMicroseconds(800); } small.setSpeed(10); small.step(512); }
void loop() {}`, [['a4988', 'U2'], ['stepper', 'M1'], ['battery', 'BT1', { type: '3S' }], ['uln2003', 'U3'], ['stepper-28byj', 'M2']],
    ['U2.STEP U1.2', 'U2.DIR U1.3', 'U2.VDD U1.5V', 'U2.GND U1.GND', 'U2.VMOT BT1.+', 'BT1.- U2.GND.2', 'U2.EN U1.GND', 'U2.RESET U2.SLEEP', 'U2.1A M1.A+', 'U2.1B M1.A-', 'U2.2A M1.B+', 'U2.2B M1.B-',
      'U3.IN1 U1.8', 'U3.IN2 U1.9', 'U3.IN3 U1.10', 'U3.IN4 U1.11', 'U3.+ U1.5V', 'U3.- U1.GND', 'U3.OUT1 M2.1', 'U3.OUT2 M2.2', 'U3.OUT3 M2.3', 'U3.OUT4 M2.4', 'U3.COM M2.COM']));
    await s.step(400);
    expect(s.errors()).toBe('');
    expect(Math.abs(s.part('M1').shaft!) * (180 / Math.PI)).toBeCloseTo(180, -1);
    await s.step(2000);
    expect(Math.abs(s.part('M2').shaft!) * (180 / Math.PI)).toBeCloseTo(90, -1);
  });
  it('says where a ; is missing, as a compiler would, and leaves good code alone', () => {
    const say = (s: string) => translateSketch(s, { int32: false }).errors.map((e) => `${e.line} ${e.message}`);
    const end = '\nvoid loop() {}';
    expect(say(`void setup() {\n Serial.begin(9600)\n pinMode(1, OUTPUT);\n}${end}`)).toEqual(['2 A ; is missing after this ).']);
    expect(say(`void setup() {\n int a = 5\n int b = 6;\n}${end}`)).toEqual(['2 A ; is missing after 5.']);
    expect(say(`void setup() {\n int a = 1;\n a++\n}${end}`)).toEqual(['3 A ; is missing after ++.']);
    expect(say(`int x = 4\nvoid setup() {}${end}`)).toEqual(['1 A ; is missing after 4.']);
    expect(say(`struct A { int x; }\nvoid setup() {}${end}`)).toEqual(['1 A ; is missing after }.']);
    expect(say(`void setup() { for (int p : {1, 2}) pinMode(p, OUTPUT); }${end}`)[0]).toMatch(/cannot loop over a bare/);
    expect(say(`int a[] = {\n 1, 2,\n 3\n};\nenum M { A,\n B\n};\nstruct P { int x;\n int y; };\nP p = {1,\n 2};\nvoid setup()\n{\n  if (a[0])\n    delay(1);\n  else\n    delay(2);\n  int b = a[0] +\n    a[1];\n  do { b++; } while (b < 3);\n  Serial.println("a"\n "b");\n  switch (b)\n  { case 1:\n b = 2;\n default:\n break; }\n  byte c = (byte)\n 3;\n}${end}`)).toEqual([]);
  });
  it('knows when a board has no power', async () => {
    const s = await sim(build([['arduino-uno', 'U1', { usb: 'Not plugged in' }]], [], { U1: 'void setup() {} void loop() {}' }));
    await s.step(500);
    expect(s.notes()).toMatch(/U1 has no power/);
  });
});
