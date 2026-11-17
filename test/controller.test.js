import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Controller, RESEND_MS } from '../src/controller.js';
import { normalizeConfig } from '../src/config.js';
import { Store } from '../src/store.js';

const MIN = 60_000;
const silent = { info() {}, warn() {}, error() {}, debug() {} };

function setup({
  zones = 'Chambre : TU > TRV : injectee',
  relay = 'RELAIS',
  stored = {},
  extra = {},
} = {}) {
  let t = 10 * MIN;
  const sets = [];
  const gets = [];
  const states = [];
  const cfg = normalizeConfig({ mqtt_url: 'mqtt://x:1884', zones, boiler_relay: relay, ...extra });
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
  return {
    c,
    store,
    sets,
    gets,
    states,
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

// État complet d'une TRVZB qui a appliqué ce qu'on lui demande
const trvApplied = (extra = {}) => ({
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

test('démarrage : la vanne reçoit la config complète du mode injecté et la consigne mémorisée', () => {
  const h = setup({ stored: { zones: { chambre: { setpoint: 20 } } } });
  h.c.onMqttConnected();
  const [p] = h.to('TRV');
  assert.deepEqual(p, {
    temperature_sensor_select: 'remote_temperature',
    smart_temperature_control: false,
    temperature_accuracy: -0.4,
    valve_opening_degree: 100,
    valve_closing_degree: 100,
    system_mode: 'heat',
    occupied_heating_setpoint: 20,
  });
  assert.deepEqual(h.gets[0], {
    name: 'TRV',
    payload: { running_state: '', temperature_sensor_select: '' },
  });
  assert.deepEqual(h.to('RELAIS'), [{ state: 'OFF' }]);
  assert.equal(h.state('zone', 'chambre', 'setpoint'), 20);
});

test('sonde → vanne : injection, pas de doublon, renvoi périodique', () => {
  const h = setup();
  h.c.onSensor('TU', { temperature: 18.13 });
  assert.deepEqual(h.to('TRV'), [{ external_temperature_input: 18.1 }]);
  assert.equal(h.state('zone', 'chambre', 'temperature'), 18.1);
  h.clear();
  h.c.onSensor('TU', { temperature: 18.1 });
  assert.deepEqual(h.to('TRV'), []);
  h.advance(5 * MIN);
  h.c.tick();
  assert.ok(h.to('TRV').some((p) => p.external_temperature_input === 18.1));
});

test('sonde muette : on arrête d’injecter (la vanne repassera seule sur sa sonde)', () => {
  const h = setup();
  h.c.onSensor('TU', { temperature: 18 });
  h.clear();
  h.advance(25 * MIN);
  h.c.tick();
  assert.ok(!h.to('TRV').some((p) => 'external_temperature_input' in p));
});

test('Arrêt Gladys (consigne 4) → system_mode off ; reprise → heat + consigne', () => {
  const h = setup();
  h.c.onValve('TRV', trvApplied());
  h.c.setZoneSetpoint('chambre', 20); // déjà appliquée par la vanne
  h.clear();
  h.c.setZoneSetpoint('chambre', 4);
  assert.deepEqual(h.to('TRV'), [{ system_mode: 'off' }]);
  h.c.onValve('TRV', { system_mode: 'off' });
  h.clear();
  h.c.setZoneSetpoint('chambre', 19);
  assert.deepEqual(h.to('TRV'), [{ system_mode: 'heat', occupied_heating_setpoint: 19 }]);
});

test('chaudière : ON dès qu’une vanne chauffe, OFF immédiat', () => {
  const h = setup({ zones: 'A : TA > V1 ; B : TB > V2' });
  h.c.onValve('V1', { running_state: 'idle' });
  h.c.onValve('V2', { running_state: 'heat' });
  assert.equal(h.to('RELAIS').at(-1).state, 'ON');
  assert.equal(h.state('boiler', 'main', 'demand'), 1);
  h.c.onValve('V2', { running_state: 'idle' });
  assert.equal(h.to('RELAIS').at(-1).state, 'OFF');
  assert.equal(h.state('zone', 'b', 'heating'), 0);
});

test('chaudière : une vanne muette en chauffe est ignorée', () => {
  const h = setup();
  h.c.onValve('TRV', { running_state: 'heat' });
  assert.equal(h.to('RELAIS').at(-1).state, 'ON');
  h.advance(21 * MIN);
  h.c.tick();
  assert.equal(h.to('RELAIS').at(-1).state, 'OFF');
  assert.equal(h.state('valve', 'TRV', 'heating'), 0);
});

test('vanne silencieuse : on interroge running_state', () => {
  const h = setup();
  h.c.onValve('TRV', trvApplied());
  h.clear();
  h.advance(5 * MIN);
  h.c.tick();
  assert.deepEqual(h.gets, [{ name: 'TRV', payload: { running_state: '' } }]);
});

test('mode forcé : ouvre sous consigne − hystérésis avec la consigne haute, ferme à la consigne', () => {
  const h = setup({ zones: 'Bureau : TB > VB : forcee' });
  h.c.setZoneSetpoint('bureau', 20);
  h.c.onValve('VB', {
    temperature_sensor_select: 'local_temperature',
    smart_temperature_control: false,
    temperature_accuracy: -0.2,
    valve_opening_degree: 100,
    valve_closing_degree: 100,
    system_mode: 'off',
  });
  h.clear();
  h.c.onSensor('TB', { temperature: 19.5 });
  assert.deepEqual(h.to('VB').at(-1), { system_mode: 'heat', occupied_heating_setpoint: 25 });
  h.c.onValve('VB', { system_mode: 'heat', occupied_heating_setpoint: 25 });
  h.clear();
  h.c.onSensor('TB', { temperature: 19.9 }); // dans la bande : reste ouvert
  assert.deepEqual(h.to('VB'), []);
  h.c.onSensor('TB', { temperature: 20.0 });
  assert.deepEqual(h.to('VB').at(-1), { system_mode: 'off' });
});

test('mode forcé : sonde muette → repli sur la régulation interne de la vanne', () => {
  const h = setup({ zones: 'Bureau : TB > VB : forcee' });
  h.c.setZoneSetpoint('bureau', 20);
  h.c.onSensor('TB', { temperature: 19 });
  h.clear();
  h.advance(25 * MIN);
  h.c.tick();
  const last = h.to('VB').at(-1);
  assert.equal(last.system_mode, 'heat');
  assert.equal(last.occupied_heating_setpoint, 20);
});

test('réglages vanne : précision en dixièmes, PID n’envoie que ce que la vanne accepte', () => {
  const h = setup();
  h.c.onValve('TRV', trvApplied());
  h.c.setZoneSetpoint('chambre', 20);
  h.clear();
  h.c.setValveSetting('TRV', 'accuracy', 6);
  assert.deepEqual(h.to('TRV'), [{ temperature_accuracy: -0.6 }]);
  assert.equal(h.store.getValve('TRV').accuracy, 0.6);
  h.clear();
  h.c.setValveSetting('TRV', 'pid', 1);
  assert.deepEqual(h.to('TRV'), [{ smart_temperature_control: true }]);
  h.clear();
  h.c.setValveSetting('TRV', 'opening', 60);
  assert.deepEqual(h.to('TRV'), []); // ignoré tant que le PID est actif
});

test('reconcile : rien si appliqué, renvoi après RESEND_MS sinon, remote_source_offline accepté', () => {
  const h = setup();
  h.c.onValve('TRV', trvApplied({ temperature_sensor_select: 'remote_source_offline' }));
  h.c.setZoneSetpoint('chambre', 20);
  h.clear();
  h.c.tick();
  assert.deepEqual(
    h.to('TRV').filter((p) => !('external_temperature_input' in p)),
    [],
  );
  h.c.onValve('TRV', { valve_opening_degree: 80 }); // quelqu'un l'a changé dans Z2M
  assert.deepEqual(h.to('TRV').at(-1), { valve_opening_degree: 100 });
  h.clear();
  h.c.tick();
  assert.deepEqual(h.to('TRV'), []); // déjà envoyé, on attend
  h.advance(RESEND_MS);
  h.c.tick();
  assert.deepEqual(h.to('TRV').at(-1), { valve_opening_degree: 100 });
});

test('molette tournée sur la vanne : consigne reprise pour la zone et renvoyée à Gladys', () => {
  const h = setup({ zones: 'Salon : TS > V1, V2' });
  h.c.onValve('V1', trvApplied());
  h.c.onValve('V2', trvApplied());
  h.c.setZoneSetpoint('salon', 20);
  h.advance(5 * MIN);
  h.clear();
  h.c.onValve('V1', { occupied_heating_setpoint: 22 });
  assert.equal(h.state('zone', 'salon', 'setpoint'), 22);
  assert.deepEqual(h.to('V2').at(-1), { occupied_heating_setpoint: 22 });
  assert.deepEqual(h.to('V1'), []);
});

test('consigne envoyée par nous mais pas encore appliquée : pas de reprise à tort', () => {
  const h = setup();
  h.c.onValve('TRV', trvApplied({ occupied_heating_setpoint: 19 }));
  h.c.setZoneSetpoint('chambre', 21);
  h.c.onValve('TRV', { occupied_heating_setpoint: 21 });
  assert.equal(h.state('zone', 'chambre', 'setpoint'), 21);
});

test('commande inconnue refusée (Gladys marque la commande en échec)', () => {
  const h = setup();
  assert.throws(() => h.c.handleCommand({ kind: 'valve', id: 'TRV', key: 'nimportequoi' }, 1));
});

test('mode forcé : au démarrage, pas de repli tant que la sonde n’a pas eu le temps de parler', () => {
  const h = setup({
    zones: 'Bureau : TB > VB : forcee',
    stored: { zones: { bureau: { setpoint: 20 } } },
  });
  h.c.onMqttConnected();
  assert.ok(!h.to('VB').some((p) => 'system_mode' in p));
});

test('mode forcé : Arrêt Gladys → off même sans sonde', () => {
  const h = setup({ zones: 'Bureau : TB > VB : forcee' });
  h.c.setZoneSetpoint('bureau', 4);
  assert.equal(h.to('VB').at(-1).system_mode, 'off');
});

test('relais chaudière : resynchronisé toutes les 5 minutes', () => {
  const h = setup();
  h.c.onValve('TRV', { running_state: 'heat' });
  h.clear();
  h.advance(4 * MIN);
  h.c.onValve('TRV', { running_state: 'heat' });
  assert.deepEqual(h.to('RELAIS'), []);
  h.advance(1 * MIN);
  h.c.tick();
  assert.deepEqual(h.to('RELAIS'), [{ state: 'ON' }]);
});
