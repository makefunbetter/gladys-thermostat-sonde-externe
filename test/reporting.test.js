import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ReportingManager,
  findReporting,
  isGoodEnough,
  RETRY_MS,
  MAX_ATTEMPTS,
  staleAfterMs,
} from '../src/reporting.js';

const MIN = 60_000;
const catalog = JSON.parse(
  await readFile(new URL('./fixtures/bridge-devices.json', import.meta.url), 'utf8'),
);
const byName = (n) => catalog.find((d) => d.friendly_name === n);

function setup({ enabled = true, targets } = {}) {
  let t = 100 * MIN;
  const sent = [];
  const logs = { info: [], warn: [] };
  const m = new ReportingManager({
    enabled,
    now: () => t,
    send: (p) => sent.push(p),
    log: { info: (x) => logs.info.push(x), warn: (x) => logs.warn.push(x), debug() {} },
  });
  m.setTargets(
    targets ?? [
      {
        ieee: '0xs',
        name: 'TU',
        kind: 'sensor',
        reporting: findReporting(byName('TU_NICO'), 'sensor'),
      },
      {
        ieee: '0xv',
        name: 'TRV',
        kind: 'valve',
        reporting: findReporting(byName('TRV_NICO'), 'valve'),
      },
    ],
  );
  return { m, sent, logs, advance: (ms) => (t += ms) };
}

test('catalogue réel : sonde à 1 °C et vanne sans rapport de chauffe → à régler', () => {
  const s = findReporting(byName('TU_NICO'), 'sensor');
  assert.equal(s.endpoint, 1);
  assert.equal(s.current.reportable_change, 100);
  assert.equal(isGoodEnough(s.current, 'sensor'), false);
  const v = findReporting(byName('TRV_NICO'), 'valve');
  assert.deepEqual(v, { endpoint: 1, current: null });
  assert.equal(findReporting(byName('PRISE_BUREAU'), 'sensor'), null);
});

test('réglage déjà aussi réactif (ou plus) : on n’y touche pas', () => {
  const ok = { maximum_report_interval: 600, minimum_report_interval: 10, reportable_change: 5 };
  assert.equal(isGoodEnough(ok, 'sensor'), true);
  assert.equal(isGoodEnough({ ...ok, maximum_report_interval: 3600 }, 'sensor'), false);
  assert.equal(isGoodEnough({ ...ok, maximum_report_interval: 65535 }, 'sensor'), false);
  const v = { maximum_report_interval: 3600, minimum_report_interval: 0, reportable_change: null };
  assert.equal(isGoodEnough(v, 'valve'), true);
  const h = setup({
    targets: [{ ieee: '0xs', name: 'TU', kind: 'sensor', reporting: { endpoint: 1, current: ok } }],
  });
  h.m.onDeviceMessage('TU');
  assert.deepEqual(h.sent, []);
});

test('demande envoyée au réveil de l’appareil, avec les bonnes valeurs', () => {
  const h = setup();
  assert.deepEqual(h.sent, []); // rien tant que l'appareil ne s'est pas manifesté
  h.m.onDeviceMessage('TU');
  h.m.onDeviceMessage('TRV');
  assert.deepEqual(
    h.sent.map((p) => {
      const copy = { ...p };
      delete copy.transaction;
      return copy;
    }),
    [
      {
        id: '0xs',
        endpoint: 1,
        cluster: 'msTemperatureMeasurement',
        attribute: 'measuredValue',
        minimum_report_interval: 30,
        maximum_report_interval: 900,
        reportable_change: 10,
      },
      {
        id: '0xv',
        endpoint: 1,
        cluster: 'hvacThermostat',
        attribute: 'runningState',
        minimum_report_interval: 0,
        maximum_report_interval: 3600,
        reportable_change: 0,
      },
    ],
  );
  h.m.onResponse({ status: 'ok', data: {}, transaction: h.sent[0].transaction });
  assert.match(h.logs.info[0], /TU.*0,1 °C/);
  h.advance(RETRY_MS);
  h.m.onDeviceMessage('TU');
  assert.equal(h.sent.length, 2); // réglé : plus de demande
});

test('appareil endormi : nouvel essai au plus tôt 10 min plus tard, abandon après 12 échecs', () => {
  const h = setup();
  const fail = () =>
    h.m.onResponse({
      status: 'error',
      error: 'Timeout',
      transaction: h.sent.at(-1).transaction,
    });
  h.m.onDeviceMessage('TU');
  fail();
  h.m.onDeviceMessage('TU'); // trop tôt
  assert.equal(h.sent.length, 1);
  h.advance(RETRY_MS);
  h.m.onDeviceMessage('TU');
  assert.equal(h.sent.length, 2);
  fail();
  for (let i = 2; i < MAX_ATTEMPTS; i++) {
    h.advance(RETRY_MS);
    h.m.onDeviceMessage('TU');
    fail();
  }
  assert.equal(h.sent.length, MAX_ATTEMPTS);
  assert.match(h.logs.warn[0], /onglet Rapports/);
  h.advance(RETRY_MS);
  h.m.onDeviceMessage('TU');
  assert.equal(h.sent.length, MAX_ATTEMPTS);
});

test('attribut non configurable : abandon immédiat avec la marche à suivre', () => {
  const h = setup();
  h.m.onDeviceMessage('TRV');
  h.m.onResponse({
    status: 'error',
    error: "ConfigureReporting 0xv/1 hvacThermostat failed (Status 'UNREPORTABLE_ATTRIBUTE')",
    transaction: h.sent[0].transaction,
  });
  assert.match(h.logs.info[0], /TRV.*runningState/);
  h.advance(RETRY_MS);
  h.m.onDeviceMessage('TRV');
  assert.equal(h.sent.length, 1);
});

test('option désactivée ou réponse étrangère : rien ne se passe', () => {
  const h = setup({ enabled: false });
  h.m.onDeviceMessage('TU');
  assert.deepEqual(h.sent, []);
  const g = setup();
  g.m.onResponse({ status: 'ok', transaction: 'autre' });
  assert.deepEqual(g.logs.info, []);
});

test('seuil « sonde muette » : deux intervalles max, jamais sous le réglage', () => {
  const base = 20 * MIN;
  assert.equal(staleAfterMs(900, base), 30 * MIN); // réglé par l'intégration
  assert.equal(staleAfterMs(3600, base), 120 * MIN); // réglage d'usine de la SNZB-02D
  assert.equal(staleAfterMs(300, base), base);
  assert.equal(staleAfterMs(null, base), base);
  assert.equal(staleAfterMs(65535, base), base); // pas de rapport périodique
});

test('rapport appliqué : la cible est signalée (pour recalculer le seuil)', () => {
  const applied = [];
  const m = new ReportingManager({
    enabled: true,
    now: () => 0,
    send: () => {},
    log: { info() {}, warn() {}, debug() {} },
    onApplied: (t, w) => applied.push([t.name, w.max]),
  });
  m.setTargets([
    {
      ieee: '0xs',
      name: 'TU',
      kind: 'sensor',
      reporting: findReporting(byName('TU_NICO'), 'sensor'),
    },
  ]);
  const sent = [];
  m.send = (p) => sent.push(p);
  m.onDeviceMessage('TU');
  m.onResponse({ status: 'ok', transaction: sent[0].transaction });
  assert.deepEqual(applied, [['TU', 900]]);
});
