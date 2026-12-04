// Test firmware for Kerf's emulated Uno, built with:
//   avr-gcc -mmcu=atmega328p -DF_CPU=16000000UL -Os -o uno-test.elf uno-test.c
//   avr-objcopy -O ihex -R .eeprom uno-test.elf uno-test.hex   (pasted into uno-test-hex.ts)
// D13 blinks at 2 Hz, D9 runs 25% PWM, falling edges on D2 (INT0) are counted,
// and the serial port (9600 baud) prints A0 and the count, and echoes letters in capitals.
#include <avr/io.h>
#include <avr/interrupt.h>
#include <util/delay.h>
#include <stdio.h>

volatile unsigned int presses = 0;
ISR(INT0_vect) { presses++; }

static void put(char c) { while (!(UCSR0A & (1 << UDRE0))) {} UDR0 = c; }
static void puts0(const char *s) { while (*s) put(*s++); }

int main(void) {
  DDRB |= (1 << PB5) | (1 << PB1);           // D13 and D9 outputs
  PORTD |= (1 << PD2);                       // D2 pull-up
  EICRA = (1 << ISC01);                      // INT0 on a falling edge
  EIMSK = (1 << INT0);
  TCCR1A = (1 << COM1A1) | (1 << WGM10);     // 8-bit fast PWM on OC1A (D9)
  TCCR1B = (1 << WGM12) | (1 << CS11) | (1 << CS10);
  OCR1A = 64;
  UBRR0 = 103;                               // 9600 baud at 16 MHz
  UCSR0B = (1 << RXEN0) | (1 << TXEN0);
  UCSR0C = (1 << UCSZ01) | (1 << UCSZ00);
  ADMUX = (1 << REFS0);                      // AVcc reference, A0
  ADCSRA = (1 << ADEN) | 7;
  sei();
  puts0("ready\n");
  char line[32];
  for (;;) {
    PORTB ^= (1 << PB5);
    ADCSRA |= (1 << ADSC);
    while (ADCSRA & (1 << ADSC)) {}
    snprintf(line, sizeof line, "a0=%u n=%u\n", ADC, presses);
    puts0(line);
    for (int i = 0; i < 250; i++) {
      if (UCSR0A & (1 << RXC0)) { char c = UDR0; put(c >= 'a' && c <= 'z' ? c - 32 : c); }
      _delay_ms(1);
    }
  }
}
