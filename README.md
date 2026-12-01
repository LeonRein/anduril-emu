# Anduril Emulator

Runs the real, compiled [Anduril](https://github.com/ToyKeeper/anduril)
flashlight firmware in the browser. You press the switch with Enter (or the
space bar, or the mouse), and the page shows what the light does: main LED
brightness, the RGB aux LEDs and the button LED.

There is no re-implementation of Anduril's UI here. The emulator loads the
`.elf` or `.hex` file that the Anduril build produces and executes it
instruction by instruction, with models of the microcontroller's peripherals
and of the circuit board around it.

Supported hardware (for now):

- `&hank-lume-x1-c` (Emisar/Noctigon Lume-X1-C, AVR32DD20, aw2016 RGB aux)

## Use it

Serve the folder with any static web server and open `index.html`:

```
npm run serve      # python3 -m http.server 8000
```

The page starts with the firmware in `firmware/default.js`. Other builds for
the same hardware can be loaded with "Load other firmware".

Settings (EEPROM) are kept in the browser's local storage per firmware file,
so they survive a reload, like a battery change on the real light.
"Remove and reinsert battery" restarts the MCU with the same EEPROM; holding the
switch while doing that is Anduril's factory reset.

## Menu assistant

Anduril's config menus are driven by timing: hold until the right item
blinks, let go, then click N times while the light buzzes. The page reads
the menu state from the running firmware (`config_step`, `entry_step`,
`number_entry_value`, the state stack) and explains each step: which item
is selected, when to let go, how many clicks were counted, and when the
value gets saved. It covers all config menus (ramp, Simple UI, ramp extras,
misc, voltage, thermal, auto-lock, tactical, channel modes). The number of
items per menu comes from the firmware itself; only the item names and
explanations are built in (`src/anduril.js`).

## How it works

| Part | File | What it does |
| --- | --- | --- |
| CPU | `src/avr/core.js` | AVRxt instruction set (tinyAVR 0/1/2, AVR Dx), interrupts the AVRxt way (I flag stays set, CPUINT level bits), sleep |
| Loader | `src/avr/loader.js` | Intel HEX and ELF, including symbols (for the debug view) |
| MCU | `src/mcu/avrdd.js` | AVR32DD20 memory map and peripherals: PORT/VPORT with pin-change interrupts, RTC/PIT, CLKCTRL (clock speed and prescaler), SLPCTRL, ADC0 (VDD/10 and temperature), VREF, DAC0, TWI host, NVMCTRL/EEPROM, RSTCTRL, WDT, SIGROW |
| aw2016 | `src/devices/aw2016.js` | I2C RGB LED driver after datasheet V1.4: registers, standby write rules, software reset, IMAX/CUR/PWM current, breathing patterns |
| Board | `src/boards/lume-x1-c.js` | Wiring of the Lume-X1-C: e-switch on PD4, boost enable, the three current-sense paths, DAC + Vref to lumens, button LED, aw2016 on the I2C bus |
| Anduril | `src/anduril.js` | Reads Anduril's state from RAM via ELF symbols: state stack, menus, enabled channels |
| Page | `index.html`, `app.js` | Front view of the light, switch, readouts, menu assistant, battery and temperature sliders |

Time is kept in emulated seconds. While the MCU sleeps (most of the time, for
Anduril), the emulator skips ahead to the next wake-up event, so it is
much faster than real time and the page can run in real time easily.

### What is exact and what is modeled

- Exact: everything the firmware decides. Click timing, modes, menus,
  ramping, thermal and low-voltage logic, EEPROM layout, the order and timing
  of register writes.
- Modeled: how the hardware reacts. The peripheral models follow the
  datasheets for the features Anduril uses; anything else in the I/O space
  just stores values.
- Approximated:
  - Main LED lumens come from the DAC voltage and the current-sense path,
    scaled with the gains implied by the ramp tables (`dac-scale.py`).
  - The aw2016 datasheet calls its PWM "exponential" but doesn't say whether
    that applies to fixed PWM values. The page can switch between a linear and
    an exponential curve.
  - ADC readings are ideal plus a little noise; the board adds the ~1 %
    offset that the firmware's `VOLTAGE_SLOPE` calibrates out.

## Tests

```
npm test
```

- `test/cpu.test.mjs` runs `test/cputest/alu.c`, compiled for the AVR32DD20
  with `-Os` and `-O2`, and compares its results with a native build.
- `test/firmware.test.mjs` runs the real Anduril firmware and checks
  booting, on/off, ramping, turbo, battery check digits, lockout, saving
  settings across a battery change, low-voltage behavior, and enabling a
  channel through the 9H menu.

## Updating the default firmware

Build Anduril (`./make hank-lume-x1-c`), then:

```
avr-strip --strip-debug -o firmware/anduril.hank-lume-x1-c.elf ../anduril/ui/anduril/anduril.elf
npm run embed
```

`--strip-debug` keeps the symbol table, which the debug view uses.

## License

GPL-3.0-or-later, like Anduril.
