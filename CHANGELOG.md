# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- One thermostat per zone (room sensor + one or more Sonoff TRVZB valves), to
  use as a "Real thermostat" Climate zone in Gladys: schedule, override and Off
  keep working as usual.
- `injectee` mode: the room temperature is sent to the valves
  (`external_temperature_input`), which regulate on/off or with their PID.
- `forcee` mode: the integration regulates with its own hysteresis and opens or
  closes the valves, like Better Thermostat's "target temperature" mode.
- Gladys Off puts the valves in `off`, so their own frost protection applies.
- Boiler demand: a relay turns ON as soon as one valve heats, OFF as soon as
  none does; silent valves are ignored.
- Per-valve settings from Gladys: PID, accuracy, max opening, closing.
- Built-in MQTT 3.1.1 client: no extra dependency.
