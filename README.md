# Gladys – Thermostat Sonde Externe

External integration for [Gladys Assistant](https://gladysassistant.com) that regulates
**Sonoff TRVZB** radiator valves (Zigbee2MQTT) on the **real room temperature**:

- room sensor sent to the valve (`injectee` mode), on/off or PID;
- forced setpoint mode (`forcee`), like Better Thermostat's "target temperature";
- Gladys Off puts the valves in `off` (frost protection handled by the valve);
- boiler demand driving a relay (circulator / boiler contact);
- per-valve settings from Gladys: max opening, closing;
- nothing to type: devices found in Zigbee2MQTT, zones from the Gladys rooms;
- several boiler circuits, multi-channel relays included.

User documentation: [docs/fr.md](docs/fr.md) · [docs/en.md](docs/en.md).

## Architecture

| File                           | Role                                                  |
| ------------------------------ | ----------------------------------------------------- |
| `index.js`                     | Wiring: Gladys SDK, MQTT, controller                  |
| `src/controller.js`            | All the logic, without I/O (tested with a fake clock) |
| `src/regulation.js`            | Pure decisions: hysteresis, boiler demand             |
| `src/profiles/sonoff-trvzb.js` | Everything specific to the TRVZB                      |
| `src/devices.js`               | Devices published to Gladys                           |
| `src/config.js`                | Configuration defaults and zone parsing               |
| `src/mqtt-client.js`           | Minimal MQTT 3.1.1 client, no dependency              |
| `src/store.js`                 | Setpoints and valve settings persisted in `/data`     |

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
