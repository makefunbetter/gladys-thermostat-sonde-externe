import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Controller, RESEND_MS, MODE } from '../src/controller.js';
import { normalizeConfig } from '../src/config.js';
import { Store } from '../src/store.js';

const MIN = 60_000;
const silent = { info() {}, warn() {}, error() {}, debug() {} };

const RELAY = {
  id: 'o1-l1',
  name: 'CTRL',
  label: 'CTRL – voie 1',
  property: 'state_l1',
  valueOn: 'ON',
  valueOff: 'OFF',
};
const RELAY2 = {
  id: 'o1-l2',
  name: 'CTRL',
  label: 'CTRL – voie 2',
  property: 'state_l2',
  valueOn: 'ON',
  valueOff: 'OFF',
};
const zone = (id, valves, sensors = []) => ({
  id,
  name: id,
  valves: valves.map((n) => ({ ieee: n, name: n })),
  sensors: sensors.map((n) => ({ ieee: n, name: n })),
});

function setup({
  zones = [zone('ch', ['TRV'], ['TU'])],
  outputs = [RELAY],
  stored = {},
  extra = {},
} = {}) {
  let t = 10 * MIN;
  const sets = [];
  const gets = [];
  const states = [];
  const cfg = normalizeConfig({ mqtt_url: 'mqtt://x:1884', ...extra });
  const store = new Store(null, stored);
  const c = new Controller({
    config: cfg,
    store,
    now: () => t,
    log: silent,
    out: {
      mqtt: (name, payload) => sets.push({ name, payload }),
      mqttGet: (name, payload) => gets.push({ name, payload }),
      state: (kind, id, key, value) => states.push({ kind, id, key, value }),
    },
  });
  c.setTopology({ zones, outputs });
  return {
    c,
    store,
    sets,
    gets,
    advance: (ms) => (t += ms),
    clear: () => {
      sets.length = 0;
      gets.length = 0;
      states.length = 0;
    },
    to: (name) => sets.filter((s) => s.name === name).map((s) => s.payload),
    state: (kind, id, key) =>
      states
        .filter((s) => s.kind === kind && s.id === id && s.key === key)
        .map((s) => s.value)
        .at(-1),
  };
}

// Une TRVZB qui a appliqué ce qu'on lui demande (régulation tout-ou-rien, hystérésis 0,4)
const applied = (extra = {}) => ({
  temperature_sensor_select: 'remote_temperature',
  smart_temperature_control: false,
  temperature_accuracy: -0.4,
  valve_opening_degree: 100,
  valve_closing_degree: 100,
  system_mode: 'heat',
  occupied_heating_setpoint: 20,
  running_state: 'idle',
  ...extra,
});

test('nouvelle vanne : réglages de la régulation par défaut, sans toucher au chauffage', () => {
  const h = setup();
  assert.deepEqual(h.to('TRV')[0], {
    temperature_sensor_select: 'remote_temperature',
    smart_temperature_control: false,
    temperature_accuracy: -0.4,
    valve_opening_degree: 100,
    valve_closing_degree: 100,
  });
  assert.deepEqual(h.to('CTRL'), [{ state_l1: 'OFF' }]);
});

test('Arrêt par le Mode (comme Gladys) : off, puis reprise heat + consigne', () => {
  const h = setup();
  h.c.onValve('TRV', applied());
  h.c.setZoneValue('ch', 'setpoint', 20);
  h.clear();
  h.c.setZoneValue('ch', 'mode', MODE.OFF);
  h.c.setZoneValue('ch', 'setpoint', 7); // Gladys écrit ensuite la consigne hors-gel
  assert.deepEqual(h.to('TRV'), [{ system_mode: 'off' }]);
  assert.equal(h.state('zone', 'ch', 'mode'), 0);
  h.c.onValve('TRV', { system_mode: 'off', occupied_heating_setpoint: 20 });
  h.clear();
  h.c.setZoneValue('ch', 'mode', MODE.HEATING);
  h.c.setZoneValue('ch', 'setpoint', 21);
  assert.deepEqual(h.to('TRV').at(-1), { system_mode: 'heat', occupied_heating_setpoint: 21 });
});

test('sans Mode configuré, la consigne 4 °C vaut toujours Arrêt', () => {
  const h = setup();
  h.c.onValve('TRV', applied());
  h.clear();
  h.c.setZoneValue('ch', 'setpoint', 4);
  assert.deepEqual(h.to('TRV'), [{ system_mode: 'off' }]);
});

test('sonde → vanne : injection, moyenne de plusieurs sondes, renvoi périodique', () => {
  const h = setup({ zones: [zone('salon', ['V1', 'V2'], ['S1', 'S2'])] });
  h.c.onSensor('S1', { temperature: 18.0, humidity: 60 });
  h.c.onSensor('S2', { temperature: 19.0, humidity: 70 });
  assert.deepEqual(h.to('V1').at(-1), { external_temperature_input: 18.5 });
  assert.deepEqual(h.to('V2').at(-1), { external_temperature_input: 18.5 });
  assert.equal(h.state('zone', 'salon', 'temperature'), 18.5);
  assert.equal(h.state('zone', 'salon', 'humidity'), 65);
  h.clear();
  h.advance(5 * MIN);
  h.c.tick();
  assert.ok(h.to('V1').some((p) => p.external_temperature_input === 18.5));
});

test('régulation PID : seul ce que la vanne accepte est envoyé', () => {
  const h = setup();
  h.c.onValve('TRV', applied());
  h.c.setZoneValue('ch', 'setpoint', 20);
  h.clear();
  h.c.setZoneValue('ch', 'regulation', 'trv-pid');
  assert.deepEqual(h.to('TRV'), [{ smart_temperature_control: true }]);
  h.clear();
  h.c.setValveSetting('TRV', 'opening', 60);
  assert.deepEqual(h.to('TRV'), []);
});

test('hystérésis de zone (en dixièmes) → temperature_accuracy de la vanne', () => {
  const h = setup();
  h.c.onValve('TRV', applied());
  h.c.setZoneValue('ch', 'setpoint', 20);
  h.clear();
  h.c.setZoneValue('ch', 'hysteresis', 6);
  assert.deepEqual(h.to('TRV'), [{ temperature_accuracy: -0.6 }]);
  assert.equal(h.store.getZone('ch').hysteresis, 0.6);
});

test('consigne forcée : ouvre à consigne − hystérésis, ferme à la consigne', () => {
  const h = setup({ zones: [zone('bu', ['VB'], ['TB'])] });
  h.c.setZoneValue('bu', 'regulation', 'forced');
  h.c.setZoneValue('bu', 'setpoint', 20);
  h.c.onValve('VB', {
    temperature_sensor_select: 'local_temperature',
    smart_temperature_control: false,
    temperature_accuracy: -0.2,
    valve_opening_degree: 100,
    valve_closing_degree: 100,
    system_mode: 'off',
  });
  h.clear();
  h.c.onSensor('TB', { temperature: 19.6 });
  assert.deepEqual(h.to('VB').at(-1), { system_mode: 'heat', occupied_heating_setpoint: 25 });
  h.c.onValve('VB', { system_mode: 'heat', occupied_heating_setpoint: 25 });
  h.clear();
  h.c.onSensor('TB', { temperature: 19.8 });
  assert.deepEqual(h.to('VB'), []);
  h.c.onSensor('TB', { temperature: 20.0 });
  assert.deepEqual(h.to('VB').at(-1), { system_mode: 'off' });
});

test('consigne forcée : sonde muette → repli sur la régulation interne', () => {
  const h = setup({ zones: [zone('bu', ['VB'], ['TB'])] });
  h.c.setZoneValue('bu', 'regulation', 'forced');
  h.c.setZoneValue('bu', 'setpoint', 20);
  h.c.onSensor('TB', { temperature: 19 });
  h.clear();
  h.advance(25 * MIN);
  h.c.tick();
  const last = h.to('VB').at(-1);
  assert.equal(last.system_mode, 'heat');
  assert.equal(last.occupied_heating_setpoint, 20);
});

test('zone sans sonde : la vanne garde son capteur intégré', () => {
  const h = setup({ zones: [zone('sdb', ['VS'], [])] });
  assert.equal(h.to('VS')[0].temperature_sensor_select, 'local_temperature');
});

test('circuit unique : une vanne qui chauffe allume la bonne voie, OFF immédiat', () => {
  const h = setup();
  h.c.onValve('TRV', { running_state: 'heat' });
  assert.deepEqual(h.to('CTRL').at(-1), { state_l1: 'ON' });
  assert.equal(h.state('output', 'o1-l1', 'demand'), 1);
  assert.equal(h.state('zone', 'ch', 'operating'), 1);
  h.c.onValve('TRV', { running_state: 'idle' });
  assert.deepEqual(h.to('CTRL').at(-1), { state_l1: 'OFF' });
});

test('plusieurs circuits : chaque zone allume son circulateur', () => {
  const h = setup({
    zones: [zone('ch', ['TRV'], ['TU']), zone('sdb', ['VS'], ['TS'])],
    outputs: [RELAY, RELAY2],
  });
  h.c.setZoneValue('ch', 'circuit', 'o1-l1');
  h.c.setZoneValue('sdb', 'circuit', 'o1-l2');
  h.clear();
  h.c.onValve('VS', { running_state: 'heat' });
  assert.deepEqual(h.to('CTRL'), [{ state_l2: 'ON' }]);
  h.c.onValve('TRV', { running_state: 'heat' });
  assert.deepEqual(h.to('CTRL').at(-1), { state_l1: 'ON' });
  assert.throws(() => h.c.setZoneValue('ch', 'circuit', 'inconnu'));
});

test('plusieurs sorties sans choix : pas de circuit attribué au hasard', () => {
  const h = setup({ outputs: [RELAY, RELAY2] });
  h.c.onValve('TRV', { running_state: 'heat' });
  assert.ok(!h.to('CTRL').some((p) => p.state_l1 === 'ON' || p.state_l2 === 'ON'));
  assert.equal(h.state('zone', 'ch', 'circuit'), 'none');
});

test('chaudière : une vanne muette en chauffe est ignorée, resynchronisation toutes les 5 min', () => {
  const h = setup();
  h.c.onValve('TRV', { running_state: 'heat' });
  h.clear();
  h.advance(5 * MIN);
  h.c.tick();
  assert.deepEqual(h.to('CTRL'), [{ state_l1: 'ON' }]);
  h.advance(16 * MIN);
  h.c.tick();
  assert.deepEqual(h.to('CTRL').at(-1), { state_l1: 'OFF' });
});

test('reconcile : rien si appliqué, renvoi après RESEND_MS, remote_source_offline accepté', () => {
  const h = setup();
  h.c.onValve('TRV', applied({ temperature_sensor_select: 'remote_source_offline' }));
  h.c.setZoneValue('ch', 'setpoint', 20);
  h.clear();
  h.advance(1 * MIN);
  h.c.onValve('TRV', { valve_opening_degree: 80 }); // modifié dans Zigbee2MQTT
  assert.deepEqual(h.to('TRV').at(-1), { valve_opening_degree: 100 });
  h.clear();
  h.c.tick();
  assert.deepEqual(
    h.to('TRV').filter((p) => !('external_temperature_input' in p)),
    [],
  );
  h.advance(RESEND_MS);
  h.c.tick();
  assert.deepEqual(h.to('TRV').at(-1), { valve_opening_degree: 100 });
});

test('molette tournée sur une vanne : consigne reprise pour toute la zone', () => {
  const h = setup({ zones: [zone('salon', ['V1', 'V2'], ['S'])] });
  h.c.onValve('V1', applied());
  h.c.onValve('V2', applied());
  h.c.setZoneValue('salon', 'setpoint', 20);
  h.advance(5 * MIN);
  h.clear();
  h.c.onValve('V1', { occupied_heating_setpoint: 22 });
  assert.equal(h.state('zone', 'salon', 'setpoint'), 22);
  assert.deepEqual(h.to('V2').at(-1), { occupied_heating_setpoint: 22 });
});

test('changement de topologie : l’état des zones existantes est conservé', () => {
  const h = setup();
  h.c.setZoneValue('ch', 'setpoint', 19);
  h.c.setTopology({
    zones: [zone('ch', ['TRV'], ['TU']), zone('sdb', ['VS'], [])],
    outputs: [RELAY],
  });
  assert.equal(h.c.zones.get('ch').setpoint, 19);
  assert.ok(h.c.isKnownDevice('VS'));
});

test('commande inconnue refusée (Gladys marque la commande en échec)', () => {
  const h = setup();
  assert.throws(() => h.c.handleCommand({ kind: 'valve', id: 'TRV', key: 'pid' }, 1));
  assert.throws(() => h.c.handleCommand({ kind: 'zone', id: 'ch', key: 'regulation' }, 'turbo'));
});
