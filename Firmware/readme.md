## Prerequisite
Before flashing any of the firmware, you should ensure the proper wiring of the sensors, encoders, buttons to the MCU board. Any wiring mistake may cause function failure or permanent damage to the components.

While the overall assembly instruction is available [here](https://rynho.github.io/Millenium-Falcon/Assembly) (WIP), the pins on MCU (ESP32 S2) are defined as:
1. Dual PAW3805EK Sensors (7 Pins)
   - Shared SCLK:         GPIO 3
   - Shared QB (MFIO):    GPIO 5
   - SDIO Sensor A (90E): GPIO 7
   -   CS Sensor A:       GPIO 9
   - SDIO Sensor B (90W): GPIO 11
   -   CS Sensor B:       GPIO 12

2. Optical Scroll Ring Interrupters (2 Pins)
   - Phase A (Ch1, South): GPIO 16
   - Phase B (Ch2, North): GPIO 18

3. Primary Mouse Buttones (4 Pins)
   - Lower Right (B, Right Click):        GPIO 33
   - Upper Right (C, Middle Click):       GPIO 35
   - Lower Left  (A, Left Click):         GPIO 37
   - Upper Left  (D, Forward/Back Macro): GPIO 39

## Firmware Editions 
### 1. Trackball_Basic.ino (USB CDC on Boot: Enabled)
This is the first working firmware, implemented:
 - Dual sensor cursor motion
 - Twist precision scroll
 - dedicated scroll ring with dual-channel optical quadrature encoder, and
 - four buttons.

All sensor registers using default value:
 - About 1,000 CPI per sensor (equivalent to 1400 DPI).
 - 125Hz Polling-rate.
 - Sensor IR LED step = 14.

This firmware using the sensors' standard register read for motion reporting.

### 2. Sensor_Tuning.ino (USB CDC on Boot: Enabled)
This sketch is to monitor the sensor telemetry (framerate, image quality, shutter speed/exposure and overflow) over serial interface and allows tuning the IR LED current to best suit your implementation.  The main factor affecting the LED current are distance between ball surface and sensor mounting point, as well as the ball's surface color and smoothness. Be aware that this firmware does not implementing any mouse function that would not disturb the OS interaction - in another word, you need another mouse to work with this.

### 3. Trackball_QB (USB CDC on Boot: Enabled)
This is the improved firmware, implemented below in addition to Basic:
 - Still 1,000 CPI per sensor (1400 DPI), and 125Hz polling rate.
 - Still hardcoded button functions.
 - Enabled sensor deeper Sleep 3.
 - Implemented dynamic ratio to blend cursor motion and twist scroll.
 - Moved to Quick-Burst motion reporting.
 - Moved to MCU direct register reading from per pin manipulation to increase speed.

This firmware hardcoded all parameters, though you can tweak and reflash.

### 4. Millenium Falcon (USB CDC on Boot: Disabled)
The professional level firmware.
- [Product Page](https://rynho.github.io/Millenium-Falcon/)
- [User Manual](https://rynho.github.io/Millenium-Falcon/Manual/)
- [Configuration Page](https://rynho.github.io/Millenium-Falcon/WebHID/)

Key features:
- Native precession trackball + 6DOF multi-axis manipulator on CAD apps such as Blender and Fusion
- Two 6DOF modes (Standard vs SpaceMouse) for improving compatibility
- Geometrically calculated motion reporting corresponding 1:1 to the real rotation of the ball
- Configurable CPI 400 - 2400 (equivalent DPI 600 - 3400)
- Configurable Polling Rate 125 / 1000 Hz
- Configurable motion sensitivity on all axis, twist scroll, and dedicated scroll ring
- Freely map any of 6DOF (Rx, Ry, Rz, Tx, Ty, Tz) to any axis
- 128 configurable button combos on countless layers
- Configurable timing on button combos

*This is built from scratch and **NOT** based on QMK, or other generic implementation.
