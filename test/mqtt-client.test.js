import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { MqttClient, encodeLength, parsePackets, publishPacket } from '../src/mqtt-client.js';

test('longueur restante MQTT : encodage et découpage des paquets', () => {
  assert.deepEqual([...encodeLength(0)], [0]);
  assert.deepEqual([...encodeLength(127)], [127]);
  assert.deepEqual([...encodeLength(128)], [0x80, 0x01]);
  assert.deepEqual([...encodeLength(321)], [0xc1, 0x02]);
  const big = publishPacket('zigbee2mqtt/bridge/devices', 'x'.repeat(200_000));
  const two = Buffer.concat([big, publishPacket('a/b', '{}')]);
  const partial = parsePackets(two.subarray(0, 1000));
  assert.equal(partial.packets.length, 0);
  const all = parsePackets(two);
  assert.equal(all.packets.length, 2);
  assert.equal(all.rest.length, 0);
});

// Mini-broker de test : vérifie CONNECT, répond CONNACK, note le SUBSCRIBE,
// envoie un PUBLISH et capture les publications du client.
function fakeBroker({ refuse = false } = {}) {
  const seen = { connect: null, subscribe: null, published: [] };
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      const { packets, rest } = parsePackets(Buffer.concat([buffer, chunk]));
      buffer = Buffer.from(rest);
      for (const p of packets) {
        if (p.type === 1) {
          seen.connect = p.body;
          socket.write(Buffer.from([0x20, 2, 0, refuse ? 5 : 0]));
        } else if (p.type === 8) {
          seen.subscribe = p.body;
          socket.write(Buffer.from([0x90, 3, p.body[0], p.body[1], 0]));
          socket.write(publishPacket('zigbee2mqtt/TU_NICO', '{"temperature":18.1}'));
        } else if (p.type === 3) {
          const len = p.body.readUInt16BE(0);
          seen.published.push({
            topic: p.body.subarray(2, 2 + len).toString(),
            payload: p.body.subarray(2 + len).toString(),
          });
        }
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen })));
}

test('client MQTT : connexion avec identifiants, abonnement, réception, publication', async () => {
  const { server, seen } = await fakeBroker();
  const { port } = server.address();
  const client = new MqttClient(`mqtt://127.0.0.1:${port}`, { username: 'gladys', password: 'pw' });
  client.subscribe('zigbee2mqtt/#');
  const message = await new Promise((resolve, reject) => {
    client.on('error', reject);
    client.on('message', (topic, payload) => resolve({ topic, payload: payload.toString() }));
  });
  assert.deepEqual(message, { topic: 'zigbee2mqtt/TU_NICO', payload: '{"temperature":18.1}' });
  assert.ok(seen.connect.includes(Buffer.from('gladys')));
  assert.ok(seen.connect.includes(Buffer.from('pw')));
  assert.ok(seen.subscribe.includes(Buffer.from('zigbee2mqtt/#')));

  client.publish('zigbee2mqtt/TRV_NICO/set', '{"external_temperature_input":18.1}');
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(seen.published, [
    { topic: 'zigbee2mqtt/TRV_NICO/set', payload: '{"external_temperature_input":18.1}' },
  ]);
  client.end();
  server.close();
});

test('client MQTT : identifiants refusés signalés clairement', async () => {
  const { server } = await fakeBroker({ refuse: true });
  const { port } = server.address();
  const client = new MqttClient(`mqtt://127.0.0.1:${port}`, { username: 'x', password: 'y' });
  const err = await new Promise((resolve) => client.on('error', resolve));
  assert.match(err.message, /Not authorized/);
  client.end();
  server.close();
});
