// Client MQTT 3.1.1 minimal, sans dépendance (node:net / node:tls).
// Juste ce dont l'intégration a besoin : connexion avec identifiants,
// abonnement QoS 0, publication QoS 0, keepalive et reconnexion automatique.
import { EventEmitter } from 'node:events';
import net from 'node:net';
import tls from 'node:tls';

const TYPE = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  PUBACK: 4,
  SUBSCRIBE: 8,
  SUBACK: 9,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
};

const CONNACK_ERRORS = {
  1: 'version de protocole refusée',
  2: 'identifiant client refusé',
  3: 'broker indisponible',
  4: 'utilisateur ou mot de passe incorrect',
  5: 'non autorisé (Not authorized)',
};

export function encodeLength(length) {
  const bytes = [];
  do {
    let byte = length % 128;
    length = Math.floor(length / 128);
    if (length > 0) byte |= 0x80;
    bytes.push(byte);
  } while (length > 0);
  return Buffer.from(bytes);
}

function str(value) {
  const b = Buffer.from(String(value), 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length);
  return Buffer.concat([len, b]);
}

function packet(firstByte, body) {
  return Buffer.concat([Buffer.from([firstByte]), encodeLength(body.length), body]);
}

export function connectPacket({ clientId, username, password, keepalive }) {
  let flags = 0x02; // clean session
  if (username !== undefined) flags |= 0x80;
  if (password !== undefined) flags |= 0x40;
  const ka = Buffer.alloc(2);
  ka.writeUInt16BE(keepalive);
  const parts = [str('MQTT'), Buffer.from([4, flags]), ka, str(clientId)];
  if (username !== undefined) parts.push(str(username));
  if (password !== undefined) parts.push(str(password));
  return packet(TYPE.CONNECT << 4, Buffer.concat(parts));
}

export function publishPacket(topic, payload) {
  return packet(TYPE.PUBLISH << 4, Buffer.concat([str(topic), Buffer.from(payload)]));
}

export function subscribePacket(id, filter) {
  const pid = Buffer.alloc(2);
  pid.writeUInt16BE(id);
  return packet((TYPE.SUBSCRIBE << 4) | 0x02, Buffer.concat([pid, str(filter), Buffer.from([0])]));
}

/**
 * Découpe un flux d'octets en paquets MQTT complets.
 * @returns {{ packets: {type:number, flags:number, body:Buffer}[], rest: Buffer }}
 */
export function parsePackets(buffer) {
  const packets = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    let multiplier = 1;
    let length = 0;
    let i = offset + 1;
    let byte;
    do {
      if (i >= buffer.length) return { packets, rest: buffer.subarray(offset) };
      byte = buffer[i++];
      length += (byte & 0x7f) * multiplier;
      multiplier *= 128;
    } while (byte & 0x80);
    if (buffer.length < i + length) break;
    packets.push({
      type: buffer[offset] >> 4,
      flags: buffer[offset] & 0x0f,
      body: buffer.subarray(i, i + length),
    });
    offset = i + length;
  }
  return { packets, rest: buffer.subarray(offset) };
}

export class MqttClient extends EventEmitter {
  /**
   * @param {string} url mqtt://hôte:port ou mqtts://hôte:port
   * @param {{username?:string, password?:string, clientId?:string, keepalive?:number, reconnectPeriod?:number}} options
   */
  constructor(url, options = {}) {
    super();
    const u = new URL(url);
    this.secure = u.protocol === 'mqtts:';
    if (!['mqtt:', 'mqtts:', 'tcp:'].includes(u.protocol)) {
      throw new Error(`Protocole non supporté : ${u.protocol} (utilisez mqtt:// ou mqtts://)`);
    }
    this.host = u.hostname;
    this.port = Number(u.port) || (this.secure ? 8883 : 1883);
    this.options = {
      clientId: `gladys-${Math.random().toString(16).slice(2, 10)}`,
      keepalive: 60,
      reconnectPeriod: 5000,
      ...options,
    };
    this.connected = false;
    this.closing = false;
    this.subscriptions = new Set();
    this.packetId = 0;
    this.buffer = Buffer.alloc(0);
    this.open();
  }

  open() {
    const { host, port } = this;
    this.socket = this.secure
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    this.socket.on(this.secure ? 'secureConnect' : 'connect', () => {
      this.socket.write(connectPacket(this.options));
    });
    this.socket.on('data', (chunk) => this.onData(chunk));
    this.socket.on('error', (err) => this.emit('error', err));
    this.socket.on('close', () => this.onClose());
  }

  onData(chunk) {
    const { packets, rest } = parsePackets(Buffer.concat([this.buffer, chunk]));
    this.buffer = Buffer.from(rest);
    for (const p of packets) this.onPacket(p);
  }

  onPacket({ type, flags, body }) {
    switch (type) {
      case TYPE.CONNACK: {
        const code = body[1];
        if (code !== 0) {
          this.emit('error', new Error(`Connexion refusée : ${CONNACK_ERRORS[code] || code}`));
          this.socket.destroy();
          return;
        }
        this.connected = true;
        this.startPing();
        for (const filter of this.subscriptions) this.sendSubscribe(filter);
        this.emit('connect');
        break;
      }
      case TYPE.PUBLISH: {
        const qos = (flags >> 1) & 0x03;
        const topicLength = body.readUInt16BE(0);
        const topic = body.subarray(2, 2 + topicLength).toString('utf8');
        let offset = 2 + topicLength;
        if (qos > 0) {
          const id = body.readUInt16BE(offset);
          offset += 2;
          if (qos === 1) this.socket.write(Buffer.from([TYPE.PUBACK << 4, 2, id >> 8, id & 0xff]));
        }
        this.emit('message', topic, body.subarray(offset));
        break;
      }
      default:
        break; // SUBACK, PINGRESP… : rien à faire
    }
  }

  startPing() {
    clearInterval(this.pingTimer);
    const ms = (this.options.keepalive * 1000) / 2;
    this.pingTimer = setInterval(() => {
      if (this.connected) this.socket.write(Buffer.from([TYPE.PINGREQ << 4, 0]));
    }, ms);
    this.pingTimer.unref?.();
  }

  onClose() {
    const wasConnected = this.connected;
    this.connected = false;
    clearInterval(this.pingTimer);
    this.buffer = Buffer.alloc(0);
    if (wasConnected) this.emit('close');
    if (!this.closing) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.open(), this.options.reconnectPeriod);
    }
  }

  nextId() {
    this.packetId = (this.packetId % 0xffff) + 1;
    return this.packetId;
  }

  sendSubscribe(filter) {
    this.socket.write(subscribePacket(this.nextId(), filter));
  }

  subscribe(filter) {
    this.subscriptions.add(filter);
    if (this.connected) this.sendSubscribe(filter);
  }

  publish(topic, payload) {
    if (!this.connected) return false;
    this.socket.write(publishPacket(topic, payload));
    return true;
  }

  end(callback) {
    this.closing = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    if (this.connected) this.socket.write(Buffer.from([TYPE.DISCONNECT << 4, 0]));
    this.connected = false;
    this.socket.destroy();
    callback?.();
  }
}
