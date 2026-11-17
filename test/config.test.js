import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseZones, normalizeConfig, slugify } from '../src/config.js';

test('parse une zone simple, mode injectée par défaut', () => {
  const { zones, errors } = parseZones('Chambre Nico : TU_NICO > TRV_NICO');
  assert.deepEqual(errors, []);
  assert.deepEqual(zones, [
    {
      id: 'chambre-nico',
      name: 'Chambre Nico',
      sensor: 'TU_NICO',
      valves: ['TRV_NICO'],
      mode: 'injectee',
    },
  ]);
});

test('plusieurs zones, plusieurs vannes, séparateurs ; et retour ligne, accents', () => {
  const { zones, errors } = parseZones(
    'Salon : TU_SALON > TRV_S1, TRV_S2 : injectée ; Bureau : TU_B > TRV_B : forcée\n# commentaire',
  );
  assert.deepEqual(errors, []);
  assert.equal(zones.length, 2);
  assert.deepEqual(zones[0].valves, ['TRV_S1', 'TRV_S2']);
  assert.equal(zones[1].mode, 'forcee');
});

test('refuse une vanne dans deux zones et un mode inconnu', () => {
  const { zones, errors } = parseZones('A : S1 > V1 ; B : S2 > V1 ; C : S3 > V3 : turbo');
  assert.equal(zones.length, 1);
  assert.equal(errors.length, 2);
});

test('normalizeConfig : nombres avec virgule, valeurs par défaut', () => {
  const cfg = normalizeConfig({
    mqtt_url: 'mqtt://1.2.3.4:1884',
    forced_hysteresis: '0,5',
    zones: 'Z : S > V',
  });
  assert.equal(cfg.forced.hysteresis, 0.5);
  assert.equal(cfg.defaults.accuracy, 0.4);
  assert.equal(cfg.mqtt.baseTopic, 'zigbee2mqtt');
  assert.deepEqual(cfg.errors, []);
});

test('slugify', () => {
  assert.equal(slugify('Chambre d’Éléonore'), 'chambre-d-eleonore');
});
