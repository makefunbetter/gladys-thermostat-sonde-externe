# Gladys – Thermostat Sonde Externe

External integration for [Gladys Assistant](https://gladysassistant.com) that regulates
**Sonoff TRVZB** radiator valves (Zigbee2MQTT) on the **real room temperature**, and works
with the Gladys thermostat (Climate widget, schedules, modes, overrides):

- nothing to type: valves, sensors and relay outputs are found in Zigbee2MQTT, and heating
  zones follow the Gladys rooms;
- three regulations per room: valve on/off or valve PID on the room temperature, or forced
  setpoint (the integration regulates, like Better Thermostat's "target temperature");
- real Off: the valve switches to `off` and its frost protection applies;
- boiler demand on one or several circuits, multi-channel relays included;
- per-valve settings from Gladys: max opening, closing, child lock; battery levels.

User documentation: [docs/fr.md](docs/fr.md) · [docs/en.md](docs/en.md).

## Zigbee2MQTT reporting (automatic)

The integration sets the Zigbee reporting of the valves and sensors you add to Gladys
(option **Set Zigbee reporting automatically**, on by default), through the Zigbee2MQTT
request `bridge/request/device/reporting/configure`. Battery devices sleep: the request is
sent right after the device reports something, retried every 10 min at most, and dropped
after 12 failures with a log line. A setting already as reactive is left alone.

| Device                      | Cluster / attribute                          | Min | Max  | Change        |
| --------------------------- | -------------------------------------------- | --- | ---- | ------------- |
| Valve (TRVZB)               | `hvacThermostat` / `runningState`            | 0   | 3600 | 0             |
| Room sensor (e.g. SNZB-02D) | `msTemperatureMeasurement` / `measuredValue` | 30  | 900  | 10 (= 0.1 °C) |

These are standard Zigbee clusters: any sensor exposing them is handled the same way. A
sensor without them (proprietary Tuya cluster…) is skipped. Humidity is left as is. With the
option off, or if a device refuses, set the same values by hand in the Zigbee2MQTT UI,
**Reporting** tab ("Rapports" in French) of each device.

The reporting interval also sets when a sensor counts as silent: after twice its maximum
interval without a message (30 min at 15 min, 2 h with the one-hour factory setting), never
less than the "silent after" setting. The threshold follows reporting changes.

## Architecture

| File                           | Role                                                               |
| ------------------------------ | ------------------------------------------------------------------ |
| `index.js`                     | Entry point (real SDK, shutdown, connect)                          |
| `src/app.js`                   | Wiring SDK + MQTT + controller (tested with the SDK's fake Gladys) |
| `src/controller.js`            | All the logic, without I/O (tested with a fake clock)              |
| `src/regulation.js`            | Pure decisions (hysteresis)                                        |
| `src/profiles/sonoff-trvzb.js` | Everything specific to the TRVZB                                   |
| `src/reporting.js`             | Zigbee reporting set through Zigbee2MQTT                           |
| `src/z2m.js`                   | Zigbee2MQTT catalog: valves, sensors, relay outputs                |
| `src/topology.js`              | Zones from the Gladys rooms                                        |
| `src/devices.js`               | Devices offered in Discovery                                       |
| `src/config.js`                | Configuration defaults                                             |
| `src/mqtt-client.js`           | Minimal MQTT 3.1.1 client, no dependency                           |
| `src/store.js`                 | Setpoints and valve settings persisted in `/data`                  |

Another valve model: add a profile next to `src/profiles/sonoff-trvzb.js`.

## Development

```bash
npm install
npm test               # node --test
npm run lint           # ESLint
npm run format:check   # Prettier
```

### Try it on the Gladys machine without publishing

```bash
git clone https://github.com/makefunbetter/gladys-thermostat-sonde-externe.git
cd gladys-thermostat-sonde-externe
sudo docker build --label "io.gladysassistant.manifest=$(cat gladys-assistant-integration.json)" -t gladys-tse:dev .
```

Then in Gladys: integrations catalog → **Developer mode: install from a Docker image** →
`gladys-tse:dev`. Expected status: `LOADING` → `RUNNING`. Logs: Configuration tab → Logs.

To update a developer install, rebuild **the same tag** (`gladys-tse:dev`) and click
**Update** in the integration's Supervision tab: Gladys recreates the container from that
tag, reads the manifest from the image labels and keeps the configuration and `/data`.

## Release

1. Describe the changes under `## [Unreleased]` in `CHANGELOG.md`.
2. **Actions → Release → Run workflow**, pick `patch`, `minor` or `major`: the workflow bumps
   the versions, tags, builds the multi-arch image to `ghcr.io` and publishes the GitHub
   Release.
3. First release only: make the `ghcr.io` package **public** (Packages → package settings).
4. The repository carries the `gladys-assistant-integration` topic: the store indexer picks
   up the new version within an hour.
   

## License

Apache-2.0
