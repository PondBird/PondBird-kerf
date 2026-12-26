/** The Arduino libraries sketches can include: their headers, the classes they give, and which calls wait for time to pass. */
export const LIB_HEADERS = new Set([
  'Arduino.h', 'Servo.h', 'ESP32Servo.h', 'math.h', 'stdint.h', 'stdlib.h', 'string.h', 'avr/pgmspace.h', 'SPI.h', 'Wire.h', 'LiquidCrystal.h', 'LiquidCrystal_I2C.h', 'Adafruit_NeoPixel.h', 'Adafruit_GFX.h', 'Adafruit_SSD1306.h',
  'DHT.h', 'RF24.h', 'nRF24L01.h', 'SoftwareSerial.h', 'HardwareSerial.h', 'Stepper.h', 'AccelStepper.h', 'Keypad.h', 'Adafruit_MPU6050.h', 'Adafruit_Sensor.h', 'MPU6050.h', 'I2Cdev.h', 'VL53L0X.h', 'Adafruit_VL53L0X.h', 'IRremote.h', 'IRremote.hpp', 'NewPing.h', 'EEPROM.h',
  'BluetoothSerial.h', 'esp_now.h', 'WiFi.h', 'esp_wifi.h',
]);
const SERIAL_WAITS = ['readString', 'readStringUntil', 'parseInt', 'parseFloat', 'readBytes', 'readBytesUntil', 'find', 'findUntil', 'flush'];
export const LIB_CLASSES: Record<string, string[]> = {
  Servo: [], LiquidCrystal: [], LiquidCrystal_I2C: ['begin', 'init'], Adafruit_NeoPixel: [], Adafruit_SSD1306: ['begin'], DHT: ['readTemperature', 'readHumidity', 'read'],
  RF24: ['begin', 'write', 'writeFast', 'isChipConnected'], SoftwareSerial: SERIAL_WAITS, HardwareSerial: SERIAL_WAITS, BluetoothSerial: [...SERIAL_WAITS, 'connect'],
  Stepper: ['step'], AccelStepper: ['runToPosition', 'runToNewPosition'], Keypad: ['waitForKey'], Adafruit_MPU6050: ['begin', 'getEvent'], MPU6050: ['initialize', 'testConnection', 'getMotion6', 'getAcceleration', 'getRotation'],
  VL53L0X: ['init', 'readRangeContinuousMillimeters', 'readRangeSingleMillimeters'], Adafruit_VL53L0X: ['begin', 'rangingTest', 'readRange'], IRrecv: [], NewPing: ['ping', 'ping_cm', 'ping_median'],
  sensors_event_t: [], decode_results: [], esp_now_peer_info_t: [], VL53L0X_RangingMeasurementData_t: [],
};
/** Ready-made objects whose calls wait. */
export const LIB_OBJECTS: Record<string, string[]> = { Serial: SERIAL_WAITS, Serial1: SERIAL_WAITS, Serial2: SERIAL_WAITS, Wire: ['endTransmission', 'requestFrom'], WiFi: [], IrReceiver: [], EEPROM: [], SPI: [] };
/** Types that are plain numbers. */
export const LIB_NUMBERS = new Set(['esp_err_t', 'esp_now_send_status_t', 'esp_now_recv_info_t', 'esp_now_recv_info', 'wifi_tx_info_t', 'wl_status_t', 'rf24_pa_dbm_e', 'rf24_datarate_e', 'esp_now_recv_cb_t', 'esp_now_send_cb_t']);
export const LIB_WAIT_FUNCTIONS = new Set(['esp_now_send']);
