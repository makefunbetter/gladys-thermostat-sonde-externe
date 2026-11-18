import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDevices } from '../src/devices.js';

const ids = (type, id) => ({
  device: `tse:${type}:${id}`,
  feature: (k) => `tse:${type}:${id}:${k}`,
});
const catalog = {
  valves: [{ ieee: 'v1', name: 'TRV_NICO' }],
  sensors: [{ ieee: 's1', name: 'TU_NICO', humidity: true }],
  outputs: [{ id: 'o1-l1', name: 'CTRL', label: 'CTRL – voie 1', property: 'state_l1' }],
};
const topology = {
  zones: [{ id: 'r1', name: 'Chambre Nico', valves: [{ ieee: 'v1' }], sensors: [{ ieee: 's1' }] }],
  outputs: catalog.outputs,
};

test('appareils proposés : vanne, sonde, sortie, thermostat de zone', () => {
  const { devices } = buildDevices(catalog, topology, ids);
  assert.deepEqual(
    devices.map((d) => d.name),
    ['Vanne TRV_NICO', 'Sonde TU_NICO', 'Sortie CTRL – voie 1', 'Thermostat Chambre Nico'],
  );
  for (const d of devices) {
    for (const f of d.features) {
      for (const k of ['name', 'min', 'max', 'read_only', 'has_feedback']) {
        assert.notEqual(f[k], undefined, `${d.name} / ${f.name} : ${k} manquant`);
      }
    }
  }
});

test('thermostat de zone : consigne, mode 0/1, état de fonctionnement, listes de choix', () => {
  const { devices, index, featureId } = buildDevices(catalog, topology, ids);
  const zone = devices.find((d) => d.name === 'Thermostat Chambre Nico');
  const f = Object.fromEntries(zone.features.map((x) => [x.external_id.split(':').pop(), x]));
  assert.equal(f.setpoint.type, 'target-temperature');
  assert.deepEqual(
    [f.mode.category, f.mode.type, f.mode.min, f.mode.max],
    ['thermostat', 'mode', 0, 1],
  );
  assert.equal(f.operating.type, 'operating-state');
  assert.deepEqual(
    f.circuit.supported_options.map((o) => o.value),
    ['none', 'o1-l1'],
  );
  assert.equal(f.regulation.supported_options.length, 3);
  assert.equal(f.hysteresis.type, 'select');
  assert.deepEqual(
    f.hysteresis.supported_options.slice(0, 2).map((o) => [o.value, o.label]),
    [
      ['0.2', '0,2 °C'],
      ['0.4', '0,4 °C'],
    ],
  );
  assert.deepEqual(index.get('tse:zone:room-r1:mode'), { kind: 'zone', id: 'r1', key: 'mode' });
  assert.equal(featureId('valve', 'v1', 'opening'), 'tse:valve:v1:opening');
});

test('aucun réglage de vanne ne ressemble à un interrupteur de chauffage', () => {
  const { devices } = buildDevices(catalog, topology, ids);
  const valve = devices.find((d) => d.name === 'Vanne TRV_NICO');
  assert.ok(
    !valve.features.some((x) => x.category === 'switch' && x.type === 'binary' && !x.read_only),
  );
  const bat = valve.features.find((x) => x.external_id.endsWith(':battery'));
  assert.deepEqual(
    [bat.category, bat.type, bat.unit, bat.read_only],
    ['battery', 'integer', 'percent', true],
  );
  const lock = valve.features.find((x) => x.external_id.endsWith(':lock'));
  assert.deepEqual([lock.category, lock.type, lock.read_only], ['child-lock', 'binary', false]);
});
