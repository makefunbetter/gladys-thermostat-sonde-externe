// -----------------------------------------------------------------------------
// Point d'entrée de l'intégration « Thermostat Sonde Externe ».
//
// Relie trois choses, sans logique métier (elle est dans src/controller.js) :
//   1. le SDK Gladys (appareils publiés, commandes reçues, configuration) ;
//   2. le broker MQTT de Zigbee2MQTT (sondes, vannes, relais chaudière) ;
//   3. le contrôleur, appelé à chaque message et toutes les minutes.
// -----------------------------------------------------------------------------

import * as sdk from '@gladysassistant/integration-sdk';
import { normalizeConfig } from './src/config.js';
import { Controller } from './src/controller.js';
import { buildDevices, featureTypes } from './src/devices.js';
import { MqttClient } from './src/mqtt-client.js';
import { Store } from './src/store.js';

const { GladysIntegration, logger } = sdk;
const STATE_FILE = process.env.STATE_FILE || '/data/state.json';
const TICK_MS = 60_000;

const gladys = new GladysIntegration();
let rt = null; // { rawKey, cfg, client, controller, devices, index, store, timer }

async function stop() {
  if (!rt) return;
  clearInterval(rt.timer);
  rt.client?.end();
  await rt.store?.flush().catch(() => {});
  rt = null;
}

async function start(rawConfig = {}) {
  const rawKey = JSON.stringify(rawConfig);
  if (rt && rt.rawKey === rawKey) {
    // Simple reconnexion à Gladys : on republie les appareils, rien d'autre.
    await gladys.publishDiscoveredDevices(rt.devices);
    return;
  }
  await stop();

  const cfg = normalizeConfig(rawConfig);
  cfg.errors.forEach((e) => logger.warn(e));
  const { devices, index, featureId } = buildDevices(
    cfg,
    (type, id) => gladys.externalIds(type, id),
    featureTypes(sdk),
  );
  await gladys.publishDiscoveredDevices(devices);
  rt = { rawKey, cfg, devices, index, client: null, controller: null, store: null, timer: null };

  if (!cfg.mqtt.url) {
    logger.warn("Renseignez le broker MQTT dans l'onglet Configuration pour démarrer.");
    return;
  }
  if (!cfg.zones.length) logger.warn('Aucune zone configurée.');

  const store = await Store.load(STATE_FILE, logger);
  const base = cfg.mqtt.baseTopic;
  const client = new MqttClient(cfg.mqtt.url, {
    username: cfg.mqtt.username,
    password: cfg.mqtt.password,
  });

  const out = {
    mqtt: (name, payload) => {
      logger.debug(`-> ${base}/${name}/set ${JSON.stringify(payload)}`);
      client.publish(`${base}/${name}/set`, JSON.stringify(payload));
    },
    mqttGet: (name, payload) => client.publish(`${base}/${name}/get`, JSON.stringify(payload)),
    state: (kind, id, key, value) => {
      const fid = featureId(kind, id, key);
      if (!fid) return;
      Promise.resolve(gladys.publishState(fid, value)).catch((err) =>
        logger.warn(`publishState ${fid} : ${err.message}`),
      );
    },
  };

  const controller = new Controller({ config: cfg, store, out, log: logger });
  Object.assign(rt, { client, controller, store });

  client.on('connect', () => {
    logger.info(`Connecté au broker ${cfg.mqtt.url}`);
    controller.onMqttConnected();
  });
  client.on('close', () => logger.warn('Connexion au broker MQTT perdue, reconnexion…'));
  client.on('error', (err) => logger.warn(`MQTT : ${err.message}`));
  client.on('message', (topic, buf) => {
    if (!topic.startsWith(`${base}/`)) return;
    const name = topic.slice(base.length + 1);
    const isBridgeDevices = name === 'bridge/devices';
    if (!isBridgeDevices && !controller.isKnownDevice(name)) return;
    let payload;
    try {
      payload = JSON.parse(buf.toString('utf8'));
    } catch {
      return;
    }
    try {
      if (isBridgeDevices) controller.handleBridgeDevices(payload);
      else controller.handleDeviceMessage(name, payload);
    } catch (err) {
      logger.error(`Erreur sur ${topic}`, err);
    }
  });
  client.subscribe(`${base}/#`);

  rt.timer = setInterval(() => {
    try {
      controller.tick();
    } catch (err) {
      logger.error('Erreur dans la boucle de régulation', err);
    }
  }, TICK_MS);
}

// --- Découverte : Gladys demande la liste des appareils ----------------------
gladys.onScanRequest(async () => {
  if (rt) await gladys.publishDiscoveredDevices(rt.devices);
});

// --- Commande : consigne d'une zone ou réglage d'une vanne -------------------
gladys.onSetValue(async (_device, feature, value) => {
  const ref = rt?.index.get(feature.external_id);
  if (!ref || !rt.controller) throw new Error(`Fonctionnalité inconnue : ${feature.external_id}`);
  // Lève une exception si la commande est refusée : Gladys la marque en échec.
  rt.controller.handleCommand(ref, value);
});

// --- Configuration modifiée par l'utilisateur --------------------------------
gladys.onConfigUpdated(async (newConfig) => {
  logger.info('Configuration modifiée');
  await start(newConfig);
});

// --- Connexion (et reconnexion) à Gladys -------------------------------------
gladys.on('connected', async () => {
  try {
    await start(await gladys.getConfig());
  } catch (err) {
    logger.error('Initialisation impossible', err);
  }
});

// --- Arrêt propre (SIGTERM/SIGINT, géré par le SDK) --------------------------
gladys.handleShutdown((signal) => {
  logger.info(`Signal ${signal} : arrêt`);
  stop();
});

logger.info('Démarrage de Thermostat Sonde Externe…');
gladys.connect().catch((err) => {
  logger.error('Connexion initiale impossible', err);
  process.exit(1);
});
