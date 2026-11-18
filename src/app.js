// -----------------------------------------------------------------------------
// Application : relie le SDK Gladys, le broker MQTT de Zigbee2MQTT et le contrôleur.
// Séparée de index.js pour pouvoir être testée avec le faux Gladys du SDK.
// -----------------------------------------------------------------------------

import { normalizeConfig } from './config.js';
import { Controller } from './controller.js';
import { buildDevices, featureTypes } from './devices.js';
import { MqttClient } from './mqtt-client.js';
import { Store } from './store.js';
import { buildTopology } from './topology.js';
import { parseCatalog } from './z2m.js';
import { ReportingManager } from './reporting.js';

/**
 * @param {object} gladys instance GladysIntegration (réelle ou faux Gladys des tests)
 * @param {object} [deps]
 * @param {object} [deps.sdk] module du SDK (constantes)
 * @param {object} [deps.logger]
 * @param {Function} [deps.mqttFactory] (url, options) => client MQTT
 * @param {string|null} [deps.stateFile]
 * @param {number} [deps.tickMs]
 * @returns {{ stop: Function, controller: Function }}
 */
export function createApp(gladys, deps = {}) {
  const logger = deps.logger ?? deps.sdk?.logger ?? console;
  const mqttFactory = deps.mqttFactory ?? ((url, options) => new MqttClient(url, options));
  const STATE_FILE = deps.stateFile === undefined ? '/data/state.json' : deps.stateFile;
  const TICK_MS = deps.tickMs ?? 60_000;
  const types = featureTypes(deps.sdk);
  const ids = (type, platformId) => gladys.externalIds(type, platformId);

  let rt = null; // { rawKey, cfg, client, controller, reporting, store, timer }
  let catalog = { valves: [], sensors: [], outputs: [] };
  let discovered = buildDevices(catalog, { zones: [], outputs: [] }, ids, types);
  let lastPublished = '';
  let lastWarnings = '';
  let createdFeatures = new Set();

  /** Recalcule zones et appareils proposés à partir du catalogue Z2M et des appareils créés. */
  async function refresh() {
    const created = gladys.devices || [];
    createdFeatures = new Set(created.flatMap((d) => (d.features || []).map((f) => f.external_id)));
    const topology = buildTopology(catalog, created);
    const warnings = topology.warnings.join('\n');
    if (warnings !== lastWarnings) topology.warnings.forEach((w) => logger.warn(w));
    lastWarnings = warnings;

    discovered = buildDevices(catalog, topology, ids, types);
    const json = JSON.stringify(discovered.devices);
    if (json !== lastPublished) {
      await gladys.publishDiscoveredDevices(discovered.devices);
      lastPublished = json;
    }
    rt?.controller?.setTopology(topology);
    rt?.reporting?.setTargets(reportingTargets(topology));
  }

  /** Vannes et sondes gérées (créées et rangées dans une pièce), avec leur rapport Zigbee actuel. */
  function reportingTargets(topology) {
    const byIeee = new Map(
      [
        ...catalog.valves.map((v) => ({ ...v, kind: 'valve' })),
        ...catalog.sensors.map((x) => ({ ...x, kind: 'sensor' })),
      ].map((x) => [x.ieee, x]),
    );
    return topology.zones
      .flatMap((z) => [...z.valves, ...z.sensors])
      .map((d) => byIeee.get(d.ieee))
      .filter(Boolean)
      .map(({ ieee, name, kind, reporting }) => ({ ieee, name, kind, reporting }));
  }

  function refreshSoon() {
    refresh().catch((err) => logger.error('Mise à jour des zones impossible', err));
  }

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
      // Simple reconnexion à Gladys : on resynchronise, rien d'autre.
      lastPublished = '';
      await refresh();
      rt.controller?.republishAll();
      return;
    }
    await stop();

    const cfg = normalizeConfig(rawConfig);
    cfg.errors.forEach((e) => logger.warn(e));
    rt = {
      rawKey,
      cfg,
      client: null,
      controller: null,
      reporting: null,
      store: null,
      timer: null,
    };
    if (!cfg.mqtt.url) {
      logger.warn("Renseignez le broker MQTT dans l'onglet Configuration pour démarrer.");
      return;
    }

    const store = await (STATE_FILE ? Store.load(STATE_FILE, logger) : new Store(null));
    const base = cfg.mqtt.baseTopic;
    const client = mqttFactory(cfg.mqtt.url, {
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
        const fid = discovered.featureId(kind, id, key);
        if (!fid || !createdFeatures.has(fid)) return; // appareil pas (encore) créé dans Gladys
        const state = typeof value === 'string' ? { text: value } : value;
        Promise.resolve(gladys.publishState(fid, state)).catch((err) =>
          logger.warn(`publishState ${fid} : ${err.message}`),
        );
      },
    };

    const controller = new Controller({ config: cfg, store, out, log: logger });
    const reporting = new ReportingManager({
      enabled: cfg.autoReporting,
      log: logger,
      onApplied: (target, applied) => {
        if (target.kind !== 'sensor') return;
        // Zigbee2MQTT republie son catalogue ensuite ; d'ici là, on retient le nouveau réglage
        // pour qu'un recalcul des zones ne remette pas l'ancien intervalle.
        const entry = catalog.sensors.find((x) => x.ieee === target.ieee);
        if (entry?.reporting) {
          entry.reporting.current = {
            cluster: 'msTemperatureMeasurement',
            attribute: 'measuredValue',
            minimum_report_interval: applied.min,
            maximum_report_interval: applied.max,
            reportable_change: applied.change,
          };
        }
        controller.setSensorReportMax(target.ieee, applied.max);
      },
      send: (payload) =>
        client.publish(
          `${base}/bridge/request/device/reporting/configure`,
          JSON.stringify(payload),
        ),
    });
    Object.assign(rt, { client, controller, reporting, store });
    await refresh();

    client.on('connect', () => {
      logger.info(`Connecté au broker ${cfg.mqtt.url}`);
      controller.onMqttConnected();
    });
    client.on('close', () => logger.warn('Connexion au broker MQTT perdue, reconnexion…'));
    client.on('error', (err) => logger.warn(`MQTT : ${err.message}`));
    client.on('message', (topic, buf) => {
      if (!topic.startsWith(`${base}/`)) return;
      const name = topic.slice(base.length + 1);
      const isCatalog = name === 'bridge/devices';
      const isReportingResponse = name === 'bridge/response/device/reporting/configure';
      if (!isCatalog && !isReportingResponse && !controller.isKnownDevice(name)) return;
      let payload;
      try {
        payload = JSON.parse(buf.toString('utf8'));
      } catch {
        return;
      }
      try {
        if (isCatalog) {
          catalog = parseCatalog(payload);
          const names = (list) => list.map((x) => x.label || x.name).join(', ') || 'aucune';
          logger.info(
            `Zigbee2MQTT : vannes ${names(catalog.valves)} · sondes ${names(catalog.sensors)} · sorties ${names(catalog.outputs)}`,
          );
          refreshSoon();
        } else if (isReportingResponse) {
          reporting.onResponse(payload);
        } else {
          controller.handleDeviceMessage(name, payload);
          reporting.onDeviceMessage(name);
        }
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
    lastPublished = '';
    await refresh();
  });

  // --- Appareils créés, modifiés (pièce !) ou supprimés par l'utilisateur ------
  const onDevicesChanged = async () => {
    await gladys.getDevices(); // recharge aussi la pièce de chaque appareil
    await refresh();
    rt?.controller?.republishAll(); // Gladys a oublié les états publiés avant la création
  };
  gladys.onDeviceCreated(onDevicesChanged);
  gladys.onDeviceUpdated(onDevicesChanged);
  gladys.onDeviceDeleted(onDevicesChanged);

  // --- Commande : consigne, mode, régulation, circuit, réglage de vanne --------
  gladys.onSetValue(async (_device, feature, value) => {
    const ref = discovered.index.get(feature.external_id);
    if (!ref || !rt?.controller)
      throw new Error(`Fonctionnalité inconnue : ${feature.external_id}`);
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

  return {
    stop,
    controller: () => rt?.controller ?? null,
  };
}
