import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseCatalog } from '../src/z2m.js';

const devices = JSON.parse(
  await readFile(new URL('./fixtures/bridge-devices.json', import.meta.url), 'utf8'),
);

test('catalogue Zigbee2MQTT réel : vanne, sonde, sorties multi-voies, lumière exclue', () => {
  const c = parseCatalog(devices);
  assert.deepEqual(
    c.valves.map((v) => [v.name, v.min, v.max]),
    [['TRV_NICO', 4, 35]],
  );
  assert.deepEqual(
    c.sensors.map((s) => [s.name, s.humidity]),
    [['TU_NICO', true]],
  );
  assert.deepEqual(
    c.sensors.map((s) => s.battery),
    [true],
  );
  assert.deepEqual(
    c.outputs.map((o) => [o.label, o.property]),
    [
      ['CTRL_CIRCULATEUR – voie 1', 'state_l1'],
      ['CTRL_CIRCULATEUR – voie 2', 'state_l2'],
      ['PRISE_BUREAU', 'state'],
    ],
  );
  assert.equal(c.outputs[0].id, '0x54ef441000b0bd02-l1');
  assert.equal(c.sensors[0].reporting.current.reportable_change, 100);
  assert.deepEqual(c.valves[0].reporting, { endpoint: 1, current: null });
});

test('le relais avec capteur de température interne n’est pas pris pour une sonde', () => {
  const c = parseCatalog(devices);
  assert.ok(!c.sensors.some((s) => s.name === 'CTRL_CIRCULATEUR'));
});
