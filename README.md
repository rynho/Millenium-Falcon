# [Millenium Falcon](https://rynho.github.io/Millenium-Falcon)
A wired, configurable trackball with dual optical sensors, a dedicated scroll ring, twist scrolling, four MX-style buttons, and optional 6-axis navigation.
<img width="800" alt="C063-Millenium Falcon Finish" src="https://github.com/user-attachments/assets/aa0fd4ac-10aa-4846-85c6-8515b92b37ca" />
<!-- <img width="631" height="426" alt="Millenium Falcon" src="https://github.com/user-attachments/assets/92c85410-1cc7-4a62-a5aa-11267ed08af2" /> -->

- [Product Manual](https://rynho.github.io/Millenium-Falcon/Manual/)
- [Assembly Instruction](https://rynho.github.io/Millenium-Falcon/Assembly/)

# Where to Start
## 1. Prepare the Plastic Parts
   Download the 3D model from [here](https://github.com/rynho/Millenium-Falcon/tree/main/3D%20Model), and print the plastic parts. You have two options:
   - Download the [3MF](https://github.com/rynho/Millenium-Falcon/blob/main/3D%20Model/BroD%20Trackball_Centauri%202.3mf) model, which contains all parts, and fine tuned (by part) for Rapid PLA+ on Elegoo Centauri 2 printer.
   - Download individual parts in [STL](https://github.com/rynho/Millenium-Falcon/tree/main/3D%20Model/STL).
   - Create Issues Report if you find any part requires some tweak.

## 2. Prepare Other Parts
   - Acquire the other parts and tools according to the BOM [here](https://github.com/rynho/Millenium-Falcon/blob/main/BOM/readme.md).
   - Create Issue Report if you find any critical part missing.

## 3. Set Up Arduino IDE and Test MCU Board

   I have built the firmware using Arduino IDE (successfully compiled in version 2.3.2) with ESP32 Board Package (v4.0.0). Below are for Windows, if you use other systems, please find similar settings.
   - Install ESP32 Board Package
     1. Download and install new version of Arduino IDE.
     2. Open File > Preferences... menu;
     3. Add Board Manager URL (https://espressif.github.io/arduino-esp32/package_esp32_index.json) in "Additional Boards Manager URLs", and click "OK" (Note: If you already have another URL there, separate them with a comma);
     4. Install the package by open the Board Manager from the left sidebar (or Tools > Board > Boards Manager in menu), search for ESP32, and install "esp32 by Espressif Systems".

   - Connect and Configure the Board before flashing the sketch
     1. Connect your ESP32-S2 Mini board to PC using the USB-C cable (make sure it's not power-charge only);
     2. Select board from menu: Tools > Board > esp32 > Lolin S2 Mini;
     3. Select right port from menu: Tools > Port.

   - Upload a test sketch before flash the real firmware.
     1. Open an example, e.g., File > Examples > 01.Basic > Blink;
     2. Click Upload (right arrow button on top) to compile and flash the code;
     3. Check the on-board LED is blinking, which indicates you have a good board, and successfully configured the Arduino IDE for programing ESP32.

## 4. Assembly
   - Following the [Assembly Instruction](https://rynho.github.io/Millenium-Falcon/Assembly/) to assemble the device.
   - Do **NOT** connect the MCU before you test and wipe it.  While the testing sketch should be safe, other wrong sketches flashed in MCU might damage other parts.

## 5. Flash the Firmware
   - In [Firmware folder](https://github.com/rynho/Millenium-Falcon/tree/main/Firmware), you can find a few different sketches.
   - This [document](https://github.com/rynho/Millenium-Falcon/blob/main/Firmware/readme.md) explains the different firmwares.
   - Before connecting Millenium Falcon to PC, confirm again the MCU pins are connected to other parts accurately, especially the power pins. A mistake in connection may permanently damage MCU or other parts.
   - Now connect the USB cable, choose the right board and port in Arduino IDE.
   - Choose and download a sketch edition from the [Firmware folder](https://github.com/rynho/Millenium-Falcon/tree/main/Firmware), put it in a local folder with same name of sketch, and open it in Arduino IDE.
   - In Tools menu, choose the right options for:
     - USB CDC On Boot: ("Enabled" for simpler firmware to allow re-flashing without reaching for onboard button; but Disabled for advanced firmware to claim device identity. See [document](https://github.com/rynho/Millenium-Falcon/blob/main/Firmware/readme.md) for detail);
     - Core Debug Level: "None";
     - USB DFU on Boot: "Disabled";
     - USB Firmware MSC On Boot: "Disabled";
     - Partition Scheme: "Default 4MB with spiffs (1.2M APP/1.5MB SPIFFS)".
   - Open the Serial Monitor, then upload the sketch.
   - If everything goes well, you should have the right firmware flashed. The Serial Monitor should print some strings with "[SUCCESS]" wording to indicate you properly flashed the firmware, and the device can be used now.

## 6. Configuration
   - If you flashed the advanced firmware (Millenium_Falcon), launch the [Hangar Bay](https://rynho.github.io/Millenium-Falcon/WebHID/), and connect to your device to start configuration.
   - Alternatively, you can download the "index.html" and "app.js" from [here](https://github.com/rynho/Millenium-Falcon/tree/main/Homepage/WebHID), and use a light-weight HTTP Server app to host the configuration page locally.
   - There's no host application needed to be installed for any advanced feature to function.

# Comparison with a few balls I own
| | Millinium Falcon | Elecom Deft | Kensington Orbit with Scroll Ring | Kensington SlimBlade | Logitech MX Ergo |
|-|-|-|-|-|-|
| Type | Finger Ball | Finger Ball | Finger Ball | Finger Ball | Thumb Ball |
| Connection | Wired | Wireless | Wired | Wired | Wireless |
| Ball Size (Φ mm)| 56 | 34 | 40 | 55 | 34 |
| DPI | 600-3400🏆 | 750/1500 | 400 | 400 | 512-2048 |
| Polling Rate (Hz) | 125/1000🏆 | 125 | 125 | 125 | 125 |
| Launch time | 2026 | 2015 | 2009 | 2009 | 2017 |
| Button | 4 | 10🏆 | 2 | 4 | 8 |
| Switch Replace | Easy🏆 | Hard | Okay | Hard | Hard |
| Twist Scroll | Good🏆 | No | No | Okay<br> (leak to cursor move) | No |
| Dedicated Scroll | Ring | Wheel | Ring | No | Wheel |
| Precision Scroll | Yes🏆 | No | No | No | No |
| Horizontal Scroll | Configurable | Tilt | No | No | Tilt |
| 6DOF | Yes🏆 | No | No | No | No |
| Ergonomic | Great🏆 | Good | Good | Okay | Good |
| Comfort | Great🏆 | Okay | Good | Okay | Bad<br> (thumb pain, maybe personal issue) |
| Stiction/Rolling Friction | Good/Good | Bad/Good | Great/Great🏆 | Great/Great🏆 | Good/Good | 
| Size | Huge | Big | Big | Big | Big |
| Driverless Config | Fully🏆 | DPI | No | No | Precision/ Multi connection |
| Driver Config | N/A | TBC | TBC | Button/ Combo remap, Sensitivity | TBC |


# License
- **Hardware, 3D Models, BOM & Docs:** [CC BY-NC-SA 4.0](https://creativecommons.org) — Free to build, modify, and share for **personal, non-commercial use** with attribution.
- **Firmware & WebHID Configurator:** [PolyForm Noncommercial 1.0.0](https://polyformproject.org) — Free to use and modify for **non-commercial purposes**.

Commercial manufacturing, sales, or distribution are strictly prohibited without prior written permission. See [LICENSE.md](./LICENSE.md) for full details.
