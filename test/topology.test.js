import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTopology } from '../src/topology.js';

const catalog = {
  valves: [
    { ieee: 'v1', name: 'TRV_NICO' },
    { ieee: 'v2', name: 'TRV_SDB' },
    { ieee: 'v3', name: 'TRV_SALON_1' },
  ],
  sensors: [
    {
      ieee: 's1',
      name: 'TU_NICO',
      reporting: { endpoint: 1, current: { maximum_report_interval: 900 } },
    },
    { ieee: 's2', name: 'TU_SALON' },
  ],
  outputs: [{ id: 'o1-l1', name: 'CTRL', label: 'CTRL – voie 1', property: 'state_l1' }],
};
const dev = (kind, id, roomId, roomName) => ({
  name: `${kind} ${id}`,
  room_id: roomId,
  room: roomId ? { id: roomId, name: roomName } : null,
  params: [
    { name: 'tse_kind', value: kind },
    { name: 'tse_id', value: id },
  ],
});

test('zones formées par pièce : vannes + sondes de la même pièce', () => {
  const t = buildTopology(catalog, [
    dev('valve', 'v1', 'r1', 'Chambre Nico'),
    dev('sensor', 's1', 'r1', 'Chambre Nico'),
    dev('valve', 'v2', 'r2', 'Salle de bain'),
    dev('sensor', 's2', 'r3', 'Salon'),
    dev('output', 'o1-l1', 'r9', 'Chaufferie'),
  ]);
  assert.deepEqual(
    t.zones.map((z) => [z.name, z.valves.map((v) => v.name), z.sensors.map((s) => s.name)]),
    [
      ['Chambre Nico', ['TRV_NICO'], ['TU_NICO']],
      ['Salle de bain', ['TRV_SDB'], []],
    ],
  );
  assert.deepEqual(
    t.outputs.map((o) => o.id),
    ['o1-l1'],
  );
  assert.equal(t.zones[0].sensors[0].reportMax, 900);
  assert.ok(t.warnings.some((w) => w.includes('Salon')));
  assert.ok(t.warnings.some((w) => w.includes('Salle de bain')));
});

test('appareil sans pièce ou disparu de Zigbee2MQTT : ignoré avec un avertissement', () => {
  const t = buildTopology(catalog, [dev('valve', 'v3', null), dev('valve', 'gone', 'r1', 'X')]);
  assert.equal(t.zones.length, 0);
  assert.equal(t.warnings.length, 2);
});
