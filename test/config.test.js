import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../src/config.js';

test('valeurs par défaut et nombres avec virgule', () => {
  const cfg = normalizeConfig({ mqtt_url: 'mqtt://1.2.3.4:1884', default_hysteresis: '0,6' });
  assert.equal(cfg.defaults.hysteresis, 0.6);
  assert.equal(cfg.defaults.regulation, 'trv-onoff');
  assert.equal(cfg.mqtt.baseTopic, 'zigbee2mqtt');
  assert.equal(cfg.timing.refreshMs, 5 * 60_000);
  assert.deepEqual(cfg.errors, []);
  assert.equal(cfg.autoReporting, true);
  assert.equal(normalizeConfig({ auto_reporting: false }).autoReporting, false);
});

test('régulation inconnue → valeur par défaut ; broker manquant signalé', () => {
  const cfg = normalizeConfig({ default_regulation: 'turbo' });
  assert.equal(cfg.defaults.regulation, 'trv-onoff');
  assert.equal(cfg.errors.length, 1);
});
