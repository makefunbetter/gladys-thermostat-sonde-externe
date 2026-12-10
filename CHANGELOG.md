# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.6.2] - 2026-12-10

## [0.6.1] - 2026-12-10

### Added

- Nothing to type: valves (Sonoff TRVZB), temperature sensors and relay outputs
  are found in Zigbee2MQTT and offered in the Discovery tab.
- Heating zones follow the Gladys rooms: one "Thermostat <room>" per room that
  contains a valve, with all its valves and sensors (averaged).
- Works with the Gladys thermostat ("Real thermostat" Climate zone): setpoint,
  `mode` (real Off), `operating-state`, room temperature and humidity.
- Three regulations per room, chosen from Gladys: valve on/off or valve PID on
  the room temperature, or forced setpoint (the integration regulates on the room temperature, like
  Better Thermostat's "target temperature", and drives the valve between its
  own minimum and maximum setpoints read from Zigbee2MQTT).
- One hysteresis per room, sent to the valve or applied by the integration.
- Off puts the valves in `off`, so their own frost protection applies.
- Boiler demand on one or several circuits (circulators), multi-channel relay
  modules included (`state_l1`, `state_l2`…); silent valves are ignored.
- Per-valve max opening, closing and child lock, from Gladys.
- Battery level of valves and sensors, with a log warning below 20 %.
- Zigbee reporting set automatically (option, on by default): valve `runningState`
  and sensor temperature at 0.1 °C (30 s to 15 min), at the device's next
  wake-up; settings already as reactive are left alone.
- Silent sensor threshold computed per sensor from its temperature reporting
  interval read in Zigbee2MQTT (twice the interval, never below the
  "silent after" setting), updated when the reporting changes; log lines when a
  sensor goes silent and when it comes back.
- Built-in MQTT 3.1.1 client: no extra dependency.
- End-to-end test with the SDK's fake Gladys and a real Zigbee2MQTT catalog.

### Changed

- Documentation: README and docs describe the Zigbee2MQTT reporting values and
  how to set them by hand when the automatic setting is off or refused.

[Unreleased]: https://github.com/makefunbetter/gladys-thermostat-sonde-externe/compare/v0.6.2...HEAD
[0.6.2]: https://github.com/makefunbetter/gladys-thermostat-sonde-externe/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/makefunbetter/gladys-thermostat-sonde-externe/releases/tag/v0.6.1
