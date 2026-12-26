import { describe, expect, it } from 'vitest';
import { build, sim } from './circuit-kit';
import { PythonRuntime } from '../src/twin/python/runtime';

/** Runs a program with nothing connected, for its printed lines. */
async function run(code: string, ms = 2000, board = 'pico', type = '') {
  const r = new PythonRuntime(code, board), l = r.load();
  if (!l.ok) return { lines: [] as string[], load: l, error: undefined };
  let text = '', error: { message: string; line: number } | undefined;
  for (let t = 10; t <= ms; t += 10) { const o = await r.slice({ until: t, drive: {}, volts: {}, echo: {}, ...(t === 10 && type ? { serial: type } : {}) }); text += o.serial; error = o.error as never; if (o.stopped) break; }
  return { lines: text.split('\r\n').slice(0, -1), load: l, error };
}
const says = async (code: string) => (await run(code)).lines;

describe('Python, the language', () => {
  it('does numbers and text as Python does', async () => {
    expect(await says(`print(7 / 2, 6 / 2, 7 // 2, -7 // 2, -7 % 3, 2 ** 10, 1e3, 10 ** -1)
print(1 + 1.0, 3 * 2.0, 0.1 + 0.2, round(2.5), round(3.14159, 2), int("42") + int(3.9))
print("a" * 3 + 'b', "hello"[1:4], "hello"[::-1], "a,b".split(","), "-".join(["x", "y"]))
print(f"{3.14159:.2f} {7:03d} {255:#x} {'hi':>5}| {1000000:,} {0.5:.0%} {'x'!r}")
print("%d %.1f %s %5d" % (3, 2.5, "ok", 7), "{} {:>4} {name}".format(1, 2, name="n"))
print(True and 5, 0 or "no", not 1, None is None, 1 < 2 < 3, 1 < 3 < 2, 3 in [1, 2, 3], "z" not in "abc")
print(0b1010, 0x1F, 1_000, 5 & 3, 5 | 3, 5 ^ 3, ~5, 1 << 4, -16 >> 2)`)).toEqual([
      '3.5 3.0 3 -4 2 1024 1000.0 0.1', '2.0 6.0 0.30000000000000004 2 3.14 45', "aaab ell olleh ['a', 'b'] x-y",
      "3.14 007 0xff    hi| 1,000,000 50% 'x'", '3 2.5 ok     7 1    2 n', '5 no False True True False True True', '10 31 1000 1 7 6 -6 16 -4']);
  });
  it('has lists, dictionaries, sets, loops, functions and comprehensions', async () => {
    expect(await says(`a = [3, 1, 2]
a.append(5); a.sort(); b, *c = a
print(a, b, c, sum(a), max(a), len(a), sorted(a, reverse=True), a[-1])
d = {"x": 1, "y": 2}
d["z"] = d.get("w", 9)
for k, v in d.items(): print(k, v, end=";")
print()
print([x * x for x in range(6) if x % 2], {k: v for k, v in zip("ab", (1, 2))}, {1, 2, 2}, (1,))
def f(a, b=2, *rest, key="k", **more): return (a, b, rest, key, more)
print(f(1), f(1, 3, 4, 5, key="q", z=0))
n = 0
while True:
    n += 1
    if n == 3: continue
    if n > 5: break
else: print("never")
for i in range(3): pass
else: print("done", i, n)
def count(n):
    while n: yield n; n -= 1
print(list(count(3)), sum(x for x in count(4)), any(x > 2 for x in a))
total = 0
def add():
    global total
    total += 1
    def inner(): nonlocal_test = 3; return nonlocal_test
    return inner()
print(add(), total, (lambda x: x + 1)(4), [i for i, v in enumerate("abc", 1)], list(map(str, [1, 2])))
m = [[0] * 2 for _ in range(2)]; m[0][1] = 7; print(m, a[1:3])
x = 5 if n > 100 else 6; print(x, "yes" if x else "no")`)).toEqual([
      '[1, 2, 3, 5] 1 [2, 3, 5] 11 5 4 [5, 3, 2, 1] 5', 'x 1;y 2;z 9;', "[1, 9, 25] {'a': 1, 'b': 2} {1, 2} (1,)",
      "(1, 2, (), 'k', {}) (1, 3, (4, 5), 'q', {'z': 0})", 'done 2 6', '[3, 2, 1] 10 True', "3 1 5 [1, 2, 3] ['1', '2']", '[[0, 7], [0, 0]] [2, 3]', '6 yes']);
  });
  it('has classes, exceptions and with', async () => {
    expect(await says(`class Motor:
    count = 0
    def __init__(self, name, speed=0):
        self.name = name; self.speed = speed
        Motor.count += 1
    def __str__(self): return f"<{self.name} {self.speed}>"
    @property
    def fast(self): return self.speed > 50
    @staticmethod
    def kind(): return "dc"
class Fan(Motor):
    def __init__(self, name):
        super().__init__(name, 80)
    def __add__(self, n): return self.speed + n
    def __enter__(self): print("in"); return self
    def __exit__(self, *a): print("out")
f = Fan("fan")
print(f, f.fast, f.kind(), Motor.count, isinstance(f, Motor), f + 1)
with f as g: print(g.name)
try:
    print([1][3])
except (KeyError, IndexError) as e: print("caught", e)
else: print("no")
finally: print("last")
class Bad(Exception): pass
try: raise Bad("oops")
except Bad as e: print(type(e).__name__, e)
try: int("x")
except ValueError as e: print(e)
try: 1 / 0
except ZeroDivisionError: print("div")`)).toEqual(['<fan 80> True dc 1 True 81', 'in', 'fan', 'out', 'caught list index out of range', 'last', 'Bad oops', "invalid syntax for integer with base 10: 'x'", 'div']);
  });
  it('says what is wrong and on which line', async () => {
    const bad = await run('import machine\nx = 3\nif x = 3:\n    pass');
    expect(bad.load.ok).toBe(false); expect(bad.load.errors[0].line).toBe(3);
    const mod = await run('import numpy');
    expect(mod.load.errors[0]).toMatchObject({ line: 1, message: expect.stringMatching(/no module named numpy.*machine/) });
    const at = await run('def f():\n    return missing + 1\nprint("a")\nf()');
    expect(at.load.warnings[0]).toMatchObject({ line: 2 }); expect(at.error).toMatchObject({ line: 2, message: expect.stringMatching(/NameError.*missing/) }); expect(at.lines.join('\n')).toMatch(/a\nTraceback/);
    expect((await run('x = "a" + 1')).error!.message).toMatch(/TypeError/);
  });
  it('gives the board back during a loop that never sleeps, and reads typed lines', async () => {
    const t0 = Date.now(), r = await run('n = 0\nwhile True:\n    n += 1', 500);
    expect(r.error).toBeUndefined(); expect(Date.now() - t0).toBeLessThan(6000);
    expect((await run('name = input("Name? ")\nprint("Hi", name)', 500, 'pi', 'Ada\n')).lines).toEqual(['Name? Ada', 'Hi Ada']);
  });
  it('packs bytes, reads JSON and tells the time', async () => {
    expect(await says(`import struct, json, time, math
b = struct.pack("<hhB", -5, 300, 7)
print(b, len(b), struct.unpack("<hhB", b), struct.calcsize("fi"))
print(json.dumps({"a": [1, 2.5, None, True]}), json.loads('{"b": [3]}')["b"])
t = time.ticks_ms(); time.sleep(0.25); time.sleep_ms(50); print(290 < time.ticks_diff(time.ticks_ms(), t) < 310)
print(math.floor(2.7), round(math.sin(math.pi / 2), 3), math.sqrt(16))
print("temp:22".encode(), b"ab\\x01".decode(), bytearray(3), bytes([65, 66]))`)).toEqual(["b'\\xfb\\xff,\\x01\\x07' 5 (-5, 300, 7) 8", '{"a": [1, 2.5, null, true]} [3]', 'True', '2 1.0 4.0', "b'temp:22' ab\x01 bytearray(b'\\x00\\x00\\x00') b'AB'"]);
  });
});

const board = (type: string, code: string, parts: Parameters<typeof build>[0], wires: string[], name?: string) => build([[type, 'U1'], ...parts], wires, { U1: ['python', code] }, name);
describe('MicroPython on a board', () => {
  it('blinks, dims and reads a knob and a button', async () => {
    const s = await sim(board('pi-pico', `from machine import Pin, PWM, ADC
import time
led = PWM(Pin(15)); led.freq(1000)
knob = ADC(26); btn = Pin(14, Pin.IN, Pin.PULL_UP); lamp = Pin(16, Pin.OUT); presses = 0
def pressed(p):
    global presses
    presses += 1
btn.irq(trigger=Pin.IRQ_FALLING, handler=pressed)
while True:
    led.duty_u16(knob.read_u16())
    lamp.toggle()
    print(presses)
    time.sleep(0.05)`, [['resistor', 'R1', { value: '220' }], ['led', 'D1'], ['potentiometer', 'RV1'], ['button', 'SW1'], ['resistor', 'R2', { value: '220' }], ['led', 'D2']],
    ['U1.GP15 R1.1', 'R1.2 D1.A', 'D1.K U1.GND', 'U1.3V3 RV1.B', 'RV1.A U1.GND', 'RV1.W U1.GP26', 'U1.GP14 SW1.1', 'SW1.2 U1.GND', 'U1.GP16 R2.1', 'R2.2 D2.A', 'D2.K U1.GND']));
    s.set('RV1', 'turn', 25); await s.step(200); const low = s.part('D1').amps!;
    s.set('RV1', 'turn', 100); await s.step(200); const high = s.part('D1').amps!;
    expect(s.errors()).toBe(''); expect(low / high).toBeGreaterThan(0.18); expect(low / high).toBeLessThan(0.33);
    for (let i = 0; i < 3; i++) { s.set('SW1', 'pressed', 1); await s.step(60); s.set('SW1', 'pressed', 0); await s.step(60); }
    await s.step(100); expect(s.out('U1').trim().split('\r\n').pop()).toBe('3');
  });
  it('turns a servo and measures distance on an ESP32', async () => {
    const s = await sim(board('esp32', `from machine import Pin, PWM, time_pulse_us
from time import sleep, sleep_us
trig = Pin(5, Pin.OUT); echo = Pin(18, Pin.IN); servo = PWM(Pin(13), freq=50)
while True:
    trig.off(); sleep_us(2); trig.on(); sleep_us(10); trig.off()
    cm = time_pulse_us(echo, 1, 30000) / 58
    print("%.1f" % cm)
    servo.duty_ns(1000000 if cm < 20 else 2000000)
    sleep(0.1)`, [['servo', 'M1'], ['ultrasonic', 'S1'], ['resistor', 'R1', { value: '1k' }], ['resistor', 'R2', { value: '2k' }]], ['M1.SIG U1.13', 'M1.VCC U1.VIN', 'M1.GND U1.GND', 'S1.VCC U1.VIN', 'S1.GND U1.GND', 'S1.TRIG U1.5', 'S1.ECHO R1.1', 'R1.2 U1.18', 'R1.2 R2.1', 'R2.2 U1.GND']));
    s.set('S1', 'cm', 12); await s.step(900);
    expect(s.errors()).toBe(''); expect(Number(s.out('U1').trim().split('\r\n').pop())).toBeCloseTo(12, 0); const a = s.part('M1').angle!;
    s.set('S1', 'cm', 60); await s.step(1000); expect(s.part('M1').angle! - a).toBeGreaterThan(70);
  });
  it('writes on displays and reads sensors over I2C, one wire and NeoPixels', async () => {
    const s = await sim(board('pi-pico', `from machine import Pin, I2C
from ssd1306 import SSD1306_I2C
from pico_i2c_lcd import I2cLcd
from neopixel import NeoPixel
from imu import MPU6050
import dht
i2c = I2C(0, sda=Pin(4), scl=Pin(5), freq=400000)
print([hex(a) for a in i2c.scan()])
oled = SSD1306_I2C(128, 64, i2c); oled.fill(0); oled.text("Hi", 0, 0); oled.show()
lcd = I2cLcd(i2c, 0x27, 2, 16); lcd.putstr("Hello\\nthere")
np = NeoPixel(Pin(2), 8); np[0] = (255, 0, 0); np[7] = (0, 0, 9); np.write()
d = dht.DHT22(Pin(3)); d.measure(); print(d.temperature(), d.humidity())
imu = MPU6050(i2c); print(round(imu.accel.z, 1))
raw = i2c.readfrom_mem(0x68, 0x75, 1); print(raw[0])`, [['oled', 'DS1'], ['lcd-i2c', 'DS2'], ['neopixel', 'LS1'], ['dht22', 'S1'], ['mpu6050', 'S2']],
    ['DS1.VCC U1.3V3', 'DS1.GND U1.GND', 'DS1.SDA U1.GP4', 'DS1.SCL U1.GP5', 'DS2.VCC U1.VBUS', 'DS2.GND U1.GND', 'DS2.SDA U1.GP4', 'DS2.SCL U1.GP5', 'LS1.5V U1.VBUS', 'LS1.GND U1.GND', 'LS1.DIN U1.GP2', 'S1.VCC U1.3V3', 'S1.GND U1.GND', 'S1.DATA U1.GP3', 'S2.VCC U1.3V3', 'S2.GND U1.GND', 'S2.SDA U1.GP4', 'S2.SCL U1.GP5']));
    s.set('S1', 'temp', 21.5); await s.step(800);
    expect(s.errors()).toBe('');
    const out = s.out('U1').trim().split('\r\n'); expect(out[0]).toBe("['0x27', '0x3c', '0x68']"); expect(out[1]).toMatch(/^21.5 /); expect(out[2]).toBe('1.0'); expect(out[3]).toBe('104');
    expect(s.part('DS2').text).toMatch(/^Hello\s*\nthere/); expect(s.part('DS1').bitmap).toMatch(/[1-9a-f]/); expect(s.part('LS1').glow).toMatchObject({ px0: { c: '#ff0000' } });
  });
  it('talks between two ESP32s by ESP-NOW, and to an Arduino sketch', async () => {
    const tx = board('esp32', `import network, espnow, struct, time
from machine import ADC, Pin
network.WLAN(network.STA_IF).active(True)
e = espnow.ESPNow(); e.active(True)
peer = b"\\xff" * 6; e.add_peer(peer)
stick = ADC(Pin(34)); stick.atten(ADC.ATTN_11DB)
while True:
    e.send(peer, struct.pack("<h", stick.read()))
    time.sleep_ms(50)`, [['potentiometer', 'RV1']], ['RV1.B U1.3V3', 'RV1.A U1.GND', 'RV1.W U1.34'], 'Remote');
    const rx = board('esp32', `import network, espnow, struct
w = network.WLAN(network.STA_IF); w.active(True)
e = espnow.ESPNow(); e.active(True)
while True:
    host, msg = e.recv()
    if msg: print(struct.unpack("<h", msg)[0])`, [], [], 'Robot');
    const s = await sim(tx, rx); s.set('RV1', 'turn', 50); await s.step(600);
    expect(s.errors()).toBe(''); const v = Number(s.out('U1', rx).trim().split('\r\n').pop()); expect(v).toBeGreaterThan(1900); expect(v).toBeLessThan(2200);
  });
});
describe('Python on a Raspberry Pi', () => {
  it('drives motors and reads a button with gpiozero', async () => {
    const s = await sim(board('raspberry-pi', `from gpiozero import Robot, Button, LED
from signal import pause
robot = Robot(left=(17, 18), right=(22, 23)); b = Button(2); led = LED(26)
led.blink(0.1, 0.1)
b.when_pressed = robot.forward
b.when_released = robot.stop
pause()`, [['battery', 'BT1', { type: '2 × 18650' }], ['l298n', 'U2', { jumpers: 'On' }], ['dc-motor', 'M1'], ['dc-motor', 'M2'], ['button', 'SW1'], ['resistor', 'R1', { value: '220' }], ['led', 'D1']],
    ['BT1.+ U2.12V', 'BT1.- U2.GND', 'U2.GND U1.GND', 'U1.GPIO17 U2.IN1', 'U1.GPIO18 U2.IN2', 'U1.GPIO22 U2.IN3', 'U1.GPIO23 U2.IN4', 'U2.OUT1 M1.1', 'U2.OUT2 M1.2', 'U2.OUT3 M2.1', 'U2.OUT4 M2.2', 'U1.GPIO2 SW1.1', 'SW1.2 U1.GND', 'U1.GPIO26 R1.1', 'R1.2 D1.A', 'D1.K U1.GND']));
    await s.step(300); expect(s.errors()).toBe(''); expect(Math.abs(s.part('M1').rpm!)).toBeLessThan(2);
    s.set('SW1', 'pressed', 1); await s.step(800); expect(s.part('M1').rpm!).toBeGreaterThan(50); expect(s.part('M2').rpm!).toBeGreaterThan(50);
    s.set('SW1', 'pressed', 0); await s.step(1500); expect(Math.abs(s.part('M1').rpm!)).toBeLessThan(15);
    let on = 0; for (let i = 0; i < 60; i++) { await s.step(10); if ((s.part('D1').amps ?? 0) > 0.002) on++; } expect(on).toBeGreaterThan(18); expect(on).toBeLessThan(42);
  });
  it('uses RPi.GPIO with pull-downs and PWM', async () => {
    const s = await sim(board('raspberry-pi', `import RPi.GPIO as GPIO, time
GPIO.setmode(GPIO.BCM); GPIO.setup(18, GPIO.OUT); GPIO.setup(4, GPIO.IN, pull_up_down=GPIO.PUD_DOWN)
p = GPIO.PWM(18, 1000); p.start(0)
try:
    while True:
        p.ChangeDutyCycle(100 if GPIO.input(4) else 10)
        time.sleep(0.02)
finally:
    GPIO.cleanup()`, [['button', 'SW1'], ['resistor', 'R1', { value: '220' }], ['led', 'D1']], ['U1.3V3 SW1.1', 'SW1.2 U1.GPIO4', 'U1.GPIO18 R1.1', 'R1.2 D1.A', 'D1.K U1.GND']));
    await s.step(150); expect(s.errors()).toBe(''); const low = s.part('D1').amps!;
    s.set('SW1', 'pressed', 1); await s.step(150); expect(low / s.part('D1').amps!).toBeLessThan(0.2); expect(s.problems).toEqual([]);
  });
});
