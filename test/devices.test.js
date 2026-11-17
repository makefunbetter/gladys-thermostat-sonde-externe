import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDevices } from '../src/devices.js';
import { normalizeConfig } from '../src/config.js';

test('appareils : un thermostat par zone, un appareil par vanne, la chaudière ; index des fonctionnalités', () => {
  const cfg = normalizeConfig({ mqtt_url: 'mqtt://x', zones: 'Salon : TS > V1, V2' });
  const ids = (type, id) => ({
    device: `tse:${type}:${id}`,
    feature: (k) => `tse:${type}:${id}:${k}`,
  });
  const { devices, index, featureId } = buildDevices(cfg, ids);
  assert.deepEqual(
    devices.map((d) => d.name),
    ['Thermostat Salon', 'Vanne V1', 'Vanne V2', 'Demande chaudière'],
  );
  assert.deepEqual(index.get('tse:valve:V2:opening'), { kind: 'valve', id: 'V2', key: 'opening' });
  assert.equal(featureId('zone', 'salon', 'setpoint'), 'tse:zone:salon:setpoint');
  const sp = devices[0].features.find((f) => f.external_id.endsWith(':setpoint'));
  assert.equal(sp.category, 'thermostat');
  assert.equal(sp.type, 'target-temperature');
  assert.equal(sp.read_only, false);
});
