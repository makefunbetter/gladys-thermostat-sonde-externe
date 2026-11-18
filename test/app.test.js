// Test de bout en bout : le vrai SDK branché sur le faux Gladys du SDK
// (il valide catégories, types et formats comme le cœur de Gladys),
// et un faux broker MQTT qui rejoue le catalogue Zigbee2MQTT réel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import * as sdk from '@gladysassistant/integration-sdk';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { createApp } from '../src/app.js';

const catalog = JSON.parse(
  await readFile(new URL('./fixtures/bridge-devices.json', import.meta.url), 'utf8'),
);
const settle = () => new Promise((r) => setTimeout(r, 20));

class FakeMqtt extends EventEmitter {
  constructor() {
    super();
    this.published = [];
    setImmediate(() => this.emit('connect'));
  }
  subscribe() {}
  publish(topic, payload) {
    this.published.push({ topic, payload: JSON.parse(payload) });
    return true;
  }
  end() {}
  deliver(topic, payload) {
    this.emit('message', topic, Buffer.from(JSON.stringify(payload)));
  }
  sentTo(name) {
    return this.published
      .filter((p) => p.topic === `zigbee2mqtt/${name}/set`)
      .map((p) => p.payload);
  }
}

const inRoom = (device, id, name) => ({ ...device, room_id: id, room: { id, name } });
const feature = (device, key) => device.features.find((f) => f.external_id.endsWith(`:${key}`));

test('de bout en bout : découverte, pièce, thermostat, Arrêt, sonde, chaudière', async () => {
  const gladys = createFakeGladys({ config: { mqtt_url: 'mqtt://192.168.0.250:1884' } });
  let mqtt;
  const app = createApp(gladys, {
    sdk,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    mqttFactory: () => (mqtt = new FakeMqtt()),
    stateFile: null,
    tickMs: 3_600_000,
  });
  try {
    await gladys.connect();
    await settle();
    mqtt.deliver('zigbee2mqtt/bridge/devices', catalog);
    await settle();

    // 1. Découverte : vanne, sonde, 3 sorties (la lumière est exclue), pas encore de thermostat
    const names = () => gladys.fake.discoveredDevices.map((d) => d.name);
    assert.deepEqual(names(), [
      'Vanne TRV_NICO',
      'Sonde TU_NICO',
      'Sortie CTRL_CIRCULATEUR – voie 1',
      'Sortie CTRL_CIRCULATEUR – voie 2',
      'Sortie PRISE_BUREAU',
    ]);
    const find = (name) => gladys.fake.discoveredDevices.find((d) => d.name === name);

    // 2. L'utilisateur ajoute vanne et sonde dans sa chambre, et la voie 1 du relais
    await gladys.fake.deviceCreated(inRoom(find('Vanne TRV_NICO'), 'r1', 'Chambre Nico'));
    await gladys.fake.deviceCreated(inRoom(find('Sonde TU_NICO'), 'r1', 'Chambre Nico'));
    await gladys.fake.deviceCreated(
      inRoom(find('Sortie CTRL_CIRCULATEUR – voie 1'), 'r9', 'Chaufferie'),
    );
    await settle();
    assert.ok(names().includes('Thermostat Chambre Nico'));
    const zone = inRoom(find('Thermostat Chambre Nico'), 'r1', 'Chambre Nico');
    await gladys.fake.deviceCreated(zone);
    await settle();

    // La vanne a reçu sa configuration (sonde de pièce, tout-ou-rien 0,4 °C)
    assert.ok(
      mqtt
        .sentTo('TRV_NICO')
        .some(
          (p) =>
            p.temperature_sensor_select === 'remote_temperature' && p.temperature_accuracy === -0.4,
        ),
    );

    // 3. Gladys : chauffage à 21 °C, puis Arrêt par le Mode
    await gladys.fake.setValue(zone, feature(zone, 'mode'), 1);
    await gladys.fake.setValue(zone, feature(zone, 'setpoint'), 21);
    // La vanne n'a encore rien rapporté : tous les écarts partent ensemble
    assert.equal(mqtt.sentTo('TRV_NICO').at(-1).system_mode, 'heat');
    assert.equal(mqtt.sentTo('TRV_NICO').at(-1).occupied_heating_setpoint, 21);
    await gladys.fake.setValue(zone, feature(zone, 'mode'), 0);
    assert.equal(mqtt.sentTo('TRV_NICO').at(-1).system_mode, 'off');
    assert.equal(gladys.fake.lastState(feature(zone, 'mode').external_id), 0);
    await gladys.fake.setValue(zone, feature(zone, 'mode'), 1);

    // 4. La sonde parle : température injectée dans la vanne, publiée dans Gladys
    mqtt.deliver('zigbee2mqtt/TU_NICO', { temperature: 18.13, humidity: 55 });
    await settle();
    assert.deepEqual(mqtt.sentTo('TRV_NICO').at(-1), { external_temperature_input: 18.1 });
    assert.equal(gladys.fake.lastState(feature(zone, 'temperature').external_id), 18.1);
    assert.equal(gladys.fake.lastState(feature(zone, 'humidity').external_id), 55);

    // 5. La vanne chauffe : voie 1 du relais à ON, états publiés
    mqtt.deliver('zigbee2mqtt/TRV_NICO', { running_state: 'heat' });
    await settle();
    assert.deepEqual(mqtt.sentTo('CTRL_CIRCULATEUR').at(-1), { state_l1: 'ON' });
    assert.equal(gladys.fake.lastState(feature(zone, 'operating').external_id), 1);
    assert.equal(
      gladys.fake.lastState(feature(zone, 'circuit').external_id),
      '0x54ef441000b0bd02-l1',
    );

    // 6. Régulation choisie dans Gladys (liste de choix, valeur texte)
    await gladys.fake.setValue(zone, feature(zone, 'regulation'), 'trv-pid');
    const pid = mqtt.sentTo('TRV_NICO').findLast((p) => 'smart_temperature_control' in p);
    assert.equal(pid.smart_temperature_control, true);
    assert.ok(!('temperature_accuracy' in pid));
    assert.equal(gladys.fake.lastState(feature(zone, 'regulation').external_id), 'trv-pid');

    // 7. Hystérésis choisie dans une liste en °C
    await gladys.fake.setValue(zone, feature(zone, 'regulation'), 'trv-onoff');
    await gladys.fake.setValue(zone, feature(zone, 'hysteresis'), '0.6');
    assert.equal(
      mqtt.sentTo('TRV_NICO').findLast((p) => 'temperature_accuracy' in p).temperature_accuracy,
      -0.6,
    );
    assert.equal(gladys.fake.lastState(feature(zone, 'hysteresis').external_id), '0.6');

    // 8. Sécurité enfant sur la vanne
    const valve = inRoom(find('Vanne TRV_NICO'), 'r1', 'Chambre Nico');
    await gladys.fake.setValue(valve, feature(valve, 'lock'), 1);
    assert.equal(mqtt.sentTo('TRV_NICO').at(-1).child_lock, 'LOCK');
    assert.equal(gladys.fake.lastState(feature(valve, 'lock').external_id), 1);

    // 9. Batterie de la vanne et de la sonde
    mqtt.deliver('zigbee2mqtt/TRV_NICO', { battery: 72 });
    mqtt.deliver('zigbee2mqtt/TU_NICO', { battery: 95 });
    await settle();
    assert.equal(gladys.fake.lastState(feature(valve, 'battery').external_id), 72);
    const sensor = find('Sonde TU_NICO');
    assert.equal(gladys.fake.lastState(feature(sensor, 'battery').external_id), 95);

    // 10. Rapports Zigbee : la sonde à 1 °C est réglée à 0,1 °C quand elle se réveille
    assert.equal(app.controller().sensors.get('0x0ceff6fffedfbd7e').staleMs, 120 * 60_000);
    const requests = () =>
      mqtt.published.filter(
        (p) => p.topic === 'zigbee2mqtt/bridge/request/device/reporting/configure',
      );
    const tu = requests().find((p) => p.payload.id === '0x0ceff6fffedfbd7e');
    assert.equal(tu.payload.reportable_change, 10);
    assert.equal(tu.payload.maximum_report_interval, 900);
    const trv = requests().find((p) => p.payload.id === '0x0ceff6fffedcb689');
    assert.equal(trv.payload.attribute, 'runningState');
    mqtt.deliver('zigbee2mqtt/bridge/response/device/reporting/configure', {
      status: 'ok',
      data: {},
      transaction: tu.payload.transaction,
    });
    await settle();
    // Seuil « sonde muette » : 2 h avec le réglage d'usine (1 h), 30 min une fois réglée
    assert.equal(app.controller().sensors.get('0x0ceff6fffedfbd7e').staleMs, 30 * 60_000);
    const count = requests().length;
    mqtt.deliver('zigbee2mqtt/TU_NICO', { temperature: 18.3 });
    await settle();
    assert.equal(requests().length, count);
  } finally {
    await app.stop();
  }
});
