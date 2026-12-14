# ESP32-C6 Water Pump Control Circuit

## 1. Overview

The circuit controls a 5 V DC water pump using GPIO17 of the ESP32-C6 and an IRLZ44N N-channel MOSFET. The MOSFET acts as a low-side electronic switch, allowing the microcontroller to control the pump without supplying motor current directly through its GPIO.

## 2. Hardware Components

| Component | Specification |
|---|---|
| Microcontroller | ESP32-C6 |
| Control pin | GPIO17 |
| MOSFET | IRLZ44N |
| Water pump | 5 V DC |
| Motor winding resistance | Approximately 15 Ω |
| Gate resistor | 100 Ω |
| Gate pull-down resistor | 10 kΩ |
| Flyback diode | Schottky diode, measured forward voltage of 0.198 V |
| Power supply | 5 V USB VBUS |
| Decoupling capacitor | 470 µF, optional |

## 3. Wiring Connections

| Source | Destination |
|---|---|
| GPIO17 | 100 Ω resistor → MOSFET Gate |
| MOSFET Gate (Pin 1) | 10 kΩ resistor → GND |
| MOSFET Drain (Pin 2) | Pump negative terminal |
| MOSFET Source (Pin 3) | GND |
| Pump positive terminal | 5 V VBUS |
| Diode cathode (striped end) | 5 V VBUS |
| Diode anode | Pump negative terminal |
| ESP32-C6 GND | Common ground |

## 4. GPIO Control

- **GPIO:** GPIO17
- **Direction:** Digital output
- **Logic level:** 3.3 V
- **Control logic:** Active HIGH
- **Default state:** LOW (pump disabled)

| GPIO17 State | Gate Voltage | MOSFET State | Pump State |
|---|---|---|---|
| LOW (0) | 0 V | OFF | OFF |
| HIGH (1) | 3.3 V | ON | ON |

## 5. Operating Principle

When GPIO17 outputs HIGH, the MOSFET becomes conductive, connecting the negative terminal of the pump to ground and completing the power circuit.

When GPIO17 outputs LOW, the MOSFET stops conducting, disconnecting the pump from ground.

The 100 Ω gate resistor limits transient gate charging and discharging current. The 10 kΩ pull-down resistor prevents unintended pump activation when GPIO17 is floating during startup or reset.

The flyback diode is connected in reverse bias across the pump. During normal operation, negligible current flows through the diode. When the MOSFET switches off, the diode provides a path for the motor's inductive current, suppressing voltage spikes.

## 6. Firmware Requirements

- Configure GPIO17 as a digital output.
- Initialize GPIO17 to LOW during system startup.
- Set GPIO17 to HIGH to activate the pump.
- Set GPIO17 to LOW to deactivate the pump.
- Disable the pump upon entering an error or shutdown state.
- Optionally support timed activation and automatic shutdown.
- Optionally use the LEDC peripheral for PWM-based speed control if supported by the pump.

## 7. Electrical Considerations

- Estimated motor stall current: 5 V / 15 Ω ≈ 333 mA, assuming a brushed DC motor.
- The USB power supply and board power path must support the combined current consumption of the ESP32-C6 and pump.
- The IRLZ44N is not guaranteed to achieve its specified on-resistance at 3.3 V gate voltage. Verify its voltage drop and operating temperature under load.
- The flyback diode's exact model and current rating must be verified.
- All components must share a common ground.
- The pump must not be powered directly from a GPIO or the 3.3 V power rail.
- Do not connect an unregulated 7.2 V supply directly to the pump.
