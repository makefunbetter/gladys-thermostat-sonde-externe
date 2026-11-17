# External Sensor Thermostat

Regulate your **Sonoff TRVZB** radiator valves on the **real room temperature** instead of the head sensor, which is skewed by the radiator's heat. The integration keeps the Gladys Climate widget, its schedule and its modes, and adds:

- **Room sensor sent to the valve** (`injectee` mode): the valve regulates itself, on/off or PID, using your room sensor.
- **Forced setpoint mode** (`forcee` mode): the integration regulates with your sensor and its own hysteresis, and opens or closes the valve, like Better Thermostat's "target temperature" mode.
- **Frost-safe Off**: the Climate widget's Off puts the valve in `off`, so its own frost protection (`frost_protection_temperature`) applies.
- **Boiler demand**: a relay (circulator, boiler contact) turns ON as soon as one valve heats, and OFF as soon as none does.
- **Per-valve settings from Gladys**: PID, accuracy, opening and closing, without opening Zigbee2MQTT.

Supported valves: **Sonoff TRVZB** (firmware 1.3.0+ for accuracy, 1.4+ for PID).

## 1. Prepare Zigbee2MQTT

In the Zigbee2MQTT UI, **Reporting** tab of each device (wake the device with a button press before applying):

- **Valve**: add `hvacThermostat` / `runningState`, min `0`, max `3600`, change `0`. Without it, the valve does not report on its own when it starts heating (the integration still polls it every 5 min).
- **Sensor** (e.g. SNZB-02D): set `msTemperatureMeasurement` / `measuredValue` to min `30`, max `900`, change `10` (0.1 °C). Many sensors only report a 1 °C change by default, too coarse for regulation.

In the valve **Settings**, set `frost_protection_temperature` to 7 °C: this is the temperature kept while the room is Off.

## 2. Configure the integration

**Broker**: copy the URL, username and password from the Gladys Zigbee2MQTT integration ("External tools connection" block), replacing `localhost` with the Gladys machine IP, e.g. `mqtt://192.168.1.10:1884`.

**Zones**: one per line or separated by `;`, using Zigbee2MQTT friendly names:

```
Bedroom : TH_BEDROOM > TRV_BEDROOM : injectee
Living  : TH_LIVING > TRV_LIVING_1, TRV_LIVING_2 : injectee
Office  : TH_OFFICE > TRV_OFFICE : forcee
```

**Boiler relay** (optional): friendly name of a Zigbee2MQTT relay accepting `{"state":"ON"}` and `{"state":"OFF"}`.

## 3. Create the devices and Climate zones

In the integration's **Discovery** tab, create:

- **Thermostat <zone>**: setpoint, room temperature, heating;
- **Vanne <name>**: heating, external sensor active, PID regulation, accuracy (tenths of °C: 4 = 0.4 °C), max opening, closing;
- **Demande chaudière** (boiler demand).

Then in Gladys create one Climate zone per room, of type **"Real thermostat (the device regulates itself)"**, on the **Thermostat <zone>** device (not on the valve). Schedule, override until the next slot and Off work as usual.

## How it works

|                           | `injectee` mode                                         | `forcee` mode                                            |
| ------------------------- | ------------------------------------------------------- | -------------------------------------------------------- |
| Who regulates             | The valve, on the room temperature                      | The integration (adjustable hysteresis)                  |
| Sent to the valve         | Setpoint + room temperature every 5 min                 | `heat` + high setpoint to open, `off` to close           |
| If Gladys stops           | The valve falls back to its built-in sensor (after 2 h) | The valve keeps its last state                           |
| If the sensor goes silent | Same, valve fallback                                    | Fallback: the valve regulates on its own at the setpoint |

- **Off**: Gladys sends the minimum setpoint (4 °C). The integration then puts the zone's valves in `off`.
- **Valve knob** (`injectee` mode): if someone changes the setpoint on the valve, it is adopted for the whole zone and sent back to Gladys.
- **Several valves per zone**: they get the same temperature and setpoint, each keeps its own settings. Avoid mixing PID and on/off in one zone.
- **In PID**, the valve accepts neither opening, closing nor accuracy: those settings are kept and applied when PID is turned off.
- **Closing**: keep 100 %. Below that, the valve lets water through even when closed, and the room heats whenever the circulator runs for another room.
- **Boiler demand**: a valve silent for more than 20 min is ignored. A valve opening for frost protection does trigger the boiler.

## Troubleshooting

Configuration tab → **Logs**: the integration reports valves or sensors not found in Zigbee2MQTT, unsupported models, silent valves and every boiler demand change.
