# External Sensor Thermostat

**Works with the Gladys thermostat** (Climate widget, schedules, modes and overrides).

Regulate your **Sonoff TRVZB** radiator valves on the **real room temperature** instead of the head sensor, which is skewed by the radiator's heat. Nothing to type: valves, sensors and relays are found in Zigbee2MQTT, and heating zones follow your Gladys rooms.

- **One thermostat per room**, with one or more valves and one or more sensors (averaged).
- **Three regulations** per room: the valve regulates on/off or with its PID using the room temperature, or Gladys regulates and opens/closes the valve ("forced setpoint", like Better Thermostat).
- **Real Off**: the valve switches to `off` and its frost protection applies.
- **Boiler demand**: a relay (circulator, boiler contact) turns ON as soon as one valve of its circuit heats. **Several circuits** supported (e.g. bathroom and bedrooms), multi-channel modules included.

Supported valves: **Sonoff TRVZB** (firmware 1.3.0+ for hysteresis, 1.4+ for PID).

## 1. Prepare Zigbee2MQTT

**Automatic**: with the option "Set Zigbee reporting automatically" (on by default), the integration sets the Zigbee reporting of the valves and sensors you add to Gladys. Battery devices are set at their next wake-up (a few minutes to an hour); the outcome shows in the **Logs** tab.

- **Valve**: `hvacThermostat` / `runningState`, min `0`, max `3600`, change `0`, so it reports when it starts heating (the integration also polls it every 5 min).
- **Sensor** (e.g. SNZB-02D): `msTemperatureMeasurement` / `measuredValue`, min `30`, max `900`, change `10` (0.1 °C). Many sensors only report a 1 °C change by default, too coarse for regulation. Humidity is left unchanged.

A setting that is already as reactive is left alone. With the option off, or if a device refuses (the logs say so), set the same values by hand in the Zigbee2MQTT UI, **Reporting** tab ("Rapports" in French) of the device — not in "Settings (specific)" — after waking it with a button press.

In each valve's **Settings**, set `frost_protection_temperature` to 7 °C: this is the temperature kept while the room is Off.

## 2. Configure the integration

Copy the broker URL, username and password from the Gladys Zigbee2MQTT integration ("External tools connection" block), replacing `localhost` with the Gladys machine IP, e.g. `mqtt://192.168.1.10:1884`. Pick the default regulation and hysteresis for new rooms.

On startup, the **Logs** tab lists the valves, sensors and outputs found in Zigbee2MQTT.

## 3. Add the devices to their room

In the integration's **Discovery** tab:

1. **Valves** ("Vanne …") and **sensors** ("Sonde …"): add them, choosing **their room**. Two valves and one sensor in the living room form a single zone.
2. The **output** of the relay driving the boiler or circulator (e.g. "Sortie CTRL_CIRCULATEUR – voie 1"): add it, in any room.
3. Every room containing a valve shows a **"Thermostat <room>"**: add it.

## 4. Create the Climate zone

In Gladys, a Climate zone of type **"Real thermostat (the device regulates itself)"**:

- **Setpoint**: _Thermostat <room> - Consigne_
- **Operating state**: _Thermostat <room> - En chauffe_
- **Operating mode**: _Thermostat <room> - Mode_ (required for a real Off)
- **Temperature sensor**: _Thermostat <room> - Température pièce_
- **Power**: leave empty.

Schedules, override until the next slot and Off then work as usual.

## Settings in Gladys

On **Thermostat <room>**:

- **Régulation**: _Vanne – tout-ou-rien_ (valve on/off), _Vanne – PID_ or _Gladys – consigne forcée_ (forced setpoint).
- **Hysteresis** (list in °C: 0.2 to 1 °C, plus 1.5 and 2 °C): the valve closes at the setpoint and reopens at setpoint minus hysteresis. Ignored in PID; rounded to 0.2 °C steps when the valve regulates.
- **Circuit chaudière** (boiler circuit): the output to turn on when this room heats. With a single output, it is selected automatically.

**Valves** and **sensors** report their **battery level** (log warning below 20 %).

On **Vanne …**: **Sécurité enfant** (child lock: locks the valve knob; left untouched until you set it in Gladys), **Max opening** (to balance an oversized radiator) and **Closing** (keep 100 %: below that, the valve lets water through even when closed). Ignored in PID.

## How it works

|                           | Valve (on/off or PID)                                                                                  | Gladys – forced setpoint                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Who regulates             | The valve, on the room temperature                                                                     | The integration                                                                                                              |
| Sent to the valve         | Setpoint + room temperature every 5 min                                                                | Room temperature + the valve's maximum setpoint to open it, its minimum setpoint to make it inactive (it stays in heat mode) |
| If Gladys stops           | The valve falls back to its built-in sensor (after 2 h)                                                | The valve keeps its last setpoint, then falls back to its built-in sensor after 2 h                                          |
| If the sensor goes silent | The integration stops injecting (sensor silent); the valve falls back to its built-in sensor 2 h later | Immediate fallback once the sensor is silent: the valve regulates on its own at the setpoint                                 |

- **Valve knob**: if someone changes the setpoint on a valve, it is adopted for the whole room and sent back to Gladys.
- **Boiler demand**: a valve silent for more than 20 min is ignored; a valve opening for frost protection does trigger the boiler. Outputs are resynchronized every 5 min.
- **Silent sensor**: a sensor is considered silent after **twice its reporting interval** read in Zigbee2MQTT without any message (30 min for a sensor set to 15 min, 2 h with the one-hour factory setting), never less than the "Ignore a silent valve or sensor after" setting. The threshold follows reporting changes automatically. The logs report the silent sensor, then its return.
- **Room without a sensor**: its valves use their built-in sensor.

## Troubleshooting

**Logs** tab: devices found in Zigbee2MQTT, devices without a room or gone, rooms without a sensor, silent valves, every boiler demand change and every setpoint received.
