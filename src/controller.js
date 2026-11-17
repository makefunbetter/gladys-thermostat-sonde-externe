// Cœur de l'intégration : aucune entrée/sortie directe.
// Il reçoit des événements (messages Zigbee2MQTT, commandes Gladys, tic d'horloge)
// et produit des sorties via `out` :
//   out.mqtt(nomAppareil, payload)     -> zigbee2mqtt/<nom>/set
//   out.mqttGet(nomAppareil, payload)  -> zigbee2mqtt/<nom>/get
//   out.state(kind, id, key, value)    -> état d'une fonctionnalité Gladys
import {
  P,
  V,
  LIMITS,
  SUPPORTED_MODELS,
  desiredSettings,
  isApplied,
  isHeating,
  isExternalActive,
  normalizeSetpoint,
  normalizeExternal,
  normalizeAccuracy,
} from './profiles/sonoff-trvzb.js';
import { forcedDecision, boilerDemand } from './regulation.js';

export const RESEND_MS = 10 * 60_000; // renvoi d'un réglage non pris en compte
export const RELAY_RESEND_MS = 5 * 60_000; // resynchronisation du relais chaudière
export const ADOPT_GRACE_MS = 2 * 60_000; // délai avant d'attribuer un changement de consigne à la molette
const OFF_THRESHOLD = LIMITS.setpointMin + 0.01; // « Arrêt » de Gladys = consigne minimale

const round1 = (v) => Math.round(v * 10) / 10;
const same = (a, b) =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.05 : a === b;

export class Controller {
  constructor({ config, store, now = Date.now, out, log = console }) {
    this.cfg = config;
    this.store = store;
    this.now = now;
    this.out = out;
    this.log = log;
    this.zones = new Map();
    this.valves = new Map();
    this.sensors = new Map(); // nom de sonde -> [id de zone]
    this.cache = new Map(); // derniers états publiés vers Gladys
    this.boiler = { on: false, sent: null, sentAt: 0 };
    this.startedAt = now();

    for (const z of config.zones) {
      const saved = store.getZone(z.id);
      this.zones.set(z.id, {
        ...z,
        setpoint: typeof saved?.setpoint === 'number' ? saved.setpoint : null,
        temp: null,
        tempAt: 0,
        injected: null,
        injectedAt: 0,
        forcedOn: false,
        fallback: false,
      });
      if (!this.sensors.has(z.sensor)) this.sensors.set(z.sensor, []);
      this.sensors.get(z.sensor).push(z.id);
      for (const name of z.valves) {
        this.valves.set(name, {
          name,
          zoneId: z.id,
          settings: { ...config.defaults, ...(store.getValve(name) || {}) },
          reported: {},
          heating: false,
          lastSeen: 0,
          polledAt: 0,
          staleLogged: false,
          sent: {},
        });
      }
    }
  }

  // ---------------------------------------------------------------- utilitaires

  isKnownDevice(name) {
    return this.sensors.has(name) || this.valves.has(name) || name === this.cfg.boilerRelay;
  }

  zoneOf(valve) {
    return this.zones.get(valve.zoneId);
  }

  zoneValves(zone) {
    return zone.valves.map((n) => this.valves.get(n));
  }

  isZoneOff(zone) {
    return zone.setpoint !== null && zone.setpoint <= OFF_THRESHOLD;
  }

  isFresh(ts) {
    return ts > 0 && this.now() - ts < this.cfg.timing.staleMs;
  }

  emit(kind, id, key, value) {
    const v = typeof value === 'boolean' ? (value ? 1 : 0) : value;
    const k = `${kind}|${id}|${key}`;
    if (this.cache.get(k) === v) return;
    this.cache.set(k, v);
    this.out.state(kind, id, key, v);
  }

  // ---------------------------------------------------------------- démarrage

  onMqttConnected() {
    // (Re)connexion : ce qui a été « envoyé » pendant une coupure a pu être perdu,
    // on repart d'une ardoise propre pour tout renvoyer.
    this.boiler.sent = null;
    for (const zone of this.zones.values()) zone.injectedAt = 0;
    for (const v of this.valves.values()) v.sent = {};
    for (const zone of this.zones.values()) {
      if (zone.setpoint !== null) this.emit('zone', zone.id, 'setpoint', zone.setpoint);
    }
    for (const v of this.valves.values()) {
      this.emitValveSettings(v);
      this.out.mqttGet(v.name, { [P.runningState]: '', [P.sensorSelect]: '' });
      v.polledAt = this.now();
      this.reconcile(v);
    }
    this.updateBoiler();
  }

  /** Vérifie, à partir de zigbee2mqtt/bridge/devices, que les appareils existent et sont supportés. */
  handleBridgeDevices(list) {
    if (!Array.isArray(list)) return;
    const byName = new Map(list.map((d) => [d.friendly_name, d]));
    for (const v of this.valves.values()) {
      const d = byName.get(v.name);
      if (!d)
        this.log.warn(
          `Vanne « ${v.name} » introuvable dans Zigbee2MQTT (vérifiez le friendly name).`,
        );
      else if (!SUPPORTED_MODELS.includes(d.definition?.model)) {
        this.log.warn(
          `Vanne « ${v.name} » : modèle ${d.definition?.model ?? 'inconnu'} non supporté (supportés : ${SUPPORTED_MODELS.join(', ')}).`,
        );
      }
    }
    for (const s of this.sensors.keys()) {
      if (!byName.has(s))
        this.log.warn(`Sonde « ${s} » introuvable dans Zigbee2MQTT (vérifiez le friendly name).`);
    }
    if (this.cfg.boilerRelay && !byName.has(this.cfg.boilerRelay)) {
      this.log.warn(`Relais chaudière « ${this.cfg.boilerRelay} » introuvable dans Zigbee2MQTT.`);
    }
  }

  // ---------------------------------------------------------------- messages Zigbee2MQTT

  handleDeviceMessage(name, payload) {
    if (!payload || typeof payload !== 'object') return;
    if (this.sensors.has(name)) this.onSensor(name, payload);
    if (this.valves.has(name)) this.onValve(name, payload);
  }

  onSensor(name, payload) {
    if (typeof payload.temperature !== 'number') return;
    for (const zoneId of this.sensors.get(name)) {
      const zone = this.zones.get(zoneId);
      zone.temp = round1(payload.temperature);
      zone.tempAt = this.now();
      this.emit('zone', zone.id, 'temperature', zone.temp);
      if (zone.mode === 'injectee') this.inject(zone, false);
      else this.evaluateForced(zone);
    }
  }

  onValve(name, payload) {
    const v = this.valves.get(name);
    const zone = this.zoneOf(v);
    const prevSetpoint = v.reported[P.setpoint];
    Object.assign(v.reported, payload);
    v.lastSeen = this.now();
    v.heating = isHeating(v.reported);
    if (v.staleLogged) {
      this.log.info(`Vanne « ${v.name} » de nouveau joignable.`);
      v.staleLogged = false;
    }

    if (zone.mode === 'injectee' && typeof payload[P.setpoint] === 'number') {
      this.maybeAdoptSetpoint(zone, v, prevSetpoint, payload[P.setpoint]);
    }

    this.emit('valve', v.name, 'heating', v.heating);
    this.emit('valve', v.name, 'external', isExternalActive(v.reported));
    this.reconcile(v);
    this.updateZoneHeating(zone);
    this.updateBoiler();
  }

  /**
   * En mode injecté, si quelqu'un tourne la molette de la vanne, on reprend
   * cette consigne pour toute la zone (et on la renvoie à Gladys) au lieu de
   * se battre avec l'utilisateur.
   */
  maybeAdoptSetpoint(zone, v, prev, reportedSp) {
    if (v.reported[P.systemMode] === V.modeOff || this.isZoneOff(zone)) return;
    let adopt = false;
    if (zone.setpoint === null) adopt = true;
    else if (prev !== undefined && !same(prev, reportedSp) && !same(reportedSp, zone.setpoint)) {
      const sent = v.sent[P.setpoint];
      const ours = sent && same(sent.value, reportedSp);
      adopt = !ours && (!sent || this.now() - sent.ts > ADOPT_GRACE_MS);
    }
    if (!adopt) return;
    this.log.info(
      `Zone « ${zone.name} » : consigne ${reportedSp} °C reprise depuis la vanne ${v.name}.`,
    );
    zone.setpoint = reportedSp;
    this.store.setZone(zone.id, { setpoint: reportedSp });
    this.emit('zone', zone.id, 'setpoint', reportedSp);
    v.sent[P.setpoint] = { value: reportedSp, ts: this.now() };
    for (const other of this.zoneValves(zone)) if (other !== v) this.reconcile(other);
  }

  // ---------------------------------------------------------------- commandes Gladys

  handleCommand(ref, value) {
    if (ref.kind === 'zone' && ref.key === 'setpoint') return this.setZoneSetpoint(ref.id, value);
    if (ref.kind === 'valve') return this.setValveSetting(ref.id, ref.key, value);
    throw new Error(`Fonctionnalité non pilotable : ${ref.kind}/${ref.key}`);
  }

  setZoneSetpoint(zoneId, value) {
    const zone = this.zones.get(zoneId);
    const sp = Number(value);
    if (!zone || !Number.isFinite(sp))
      throw new Error(`Consigne invalide pour ${zoneId} : ${value}`);
    zone.setpoint = sp;
    this.store.setZone(zone.id, { setpoint: sp });
    this.cache.delete(`zone|${zone.id}|setpoint`);
    this.emit('zone', zone.id, 'setpoint', sp);
    this.log.info(
      `Zone « ${zone.name} » : consigne ${this.isZoneOff(zone) ? 'ARRÊT' : `${sp} °C`}.`,
    );
    if (zone.mode === 'forcee') this.evaluateForced(zone);
    else for (const v of this.zoneValves(zone)) this.reconcile(v);
  }

  setValveSetting(name, key, value) {
    const v = this.valves.get(name);
    if (!v) throw new Error(`Vanne inconnue : ${name}`);
    const n = Number(value);
    let patch;
    switch (key) {
      case 'pid':
        patch = { pid: n === 1 || value === true };
        break;
      case 'accuracy': // reçu en dixièmes de degré (2 à 10)
        if (!Number.isFinite(n)) throw new Error('Précision invalide');
        patch = { accuracy: normalizeAccuracy(n / 10) };
        break;
      case 'opening':
      case 'closing':
        if (!Number.isFinite(n)) throw new Error('Pourcentage invalide');
        patch = { [key]: Math.round(Math.min(100, Math.max(0, n))) };
        break;
      default:
        throw new Error(`Réglage inconnu : ${key}`);
    }
    Object.assign(v.settings, patch);
    this.store.setValve(name, patch);
    for (const k of Object.keys(patch)) this.cache.delete(`valve|${name}|${k}`);
    this.emitValveSettings(v);

    const zone = this.zoneOf(v);
    const pids = new Set(this.zoneValves(zone).map((x) => x.settings.pid));
    if (zone.mode === 'injectee' && pids.size > 1) {
      this.log.warn(
        `Zone « ${zone.name} » : vannes en PID et en tout-ou-rien mélangées, elles risquent de se contrarier.`,
      );
    }
    if (v.settings.pid && (key === 'opening' || key === 'closing' || key === 'accuracy')) {
      this.log.info(
        `Vanne « ${name} » en PID : ce réglage sera appliqué quand le PID sera désactivé.`,
      );
    }
    this.reconcile(v);
  }

  emitValveSettings(v) {
    this.emit('valve', v.name, 'pid', Boolean(v.settings.pid));
    this.emit('valve', v.name, 'accuracy', Math.round(normalizeAccuracy(v.settings.accuracy) * 10));
    this.emit('valve', v.name, 'opening', v.settings.opening);
    this.emit('valve', v.name, 'closing', v.settings.closing);
  }

  // ---------------------------------------------------------------- régulation

  inject(zone, periodic) {
    if (zone.temp === null || !this.isFresh(zone.tempAt)) return; // sonde muette : la vanne basculera seule sur sa sonde interne
    const value = normalizeExternal(zone.temp);
    const elapsed = this.now() - zone.injectedAt;
    if (periodic && elapsed < this.cfg.timing.refreshMs) return;
    if (
      !periodic &&
      zone.injected !== null &&
      same(value, zone.injected) &&
      elapsed < this.cfg.timing.refreshMs
    )
      return;
    for (const v of this.zoneValves(zone)) this.out.mqtt(v.name, { [P.externalInput]: value });
    zone.injected = value;
    zone.injectedAt = this.now();
  }

  evaluateForced(zone) {
    if (zone.mode !== 'forcee' || zone.setpoint === null) return;
    // Au démarrage, les sondes n'ont pas encore parlé : on laisse les vannes en l'état
    // pendant un délai de grâce au lieu de basculer tout de suite en repli.
    const inGrace = this.now() - this.startedAt < this.cfg.timing.staleMs;
    if (zone.temp === null && inGrace && !this.isZoneOff(zone)) return;
    const stale = zone.temp === null || !this.isFresh(zone.tempAt);
    if (stale && !this.isZoneOff(zone)) {
      if (!zone.fallback) {
        this.log.warn(
          `Zone « ${zone.name} » : sonde ${zone.sensor} muette, repli sur la régulation interne des vannes.`,
        );
        zone.fallback = true;
      }
    } else {
      if (zone.fallback)
        this.log.info(
          `Zone « ${zone.name} » : sonde de nouveau disponible, régulation forcée reprise.`,
        );
      zone.fallback = false;
      zone.forcedOn = this.isZoneOff(zone)
        ? false
        : forcedDecision({
            heating: zone.forcedOn,
            temp: zone.temp,
            setpoint: zone.setpoint,
            hysteresis: this.cfg.forced.hysteresis,
          });
    }
    for (const v of this.zoneValves(zone)) this.reconcile(v);
  }

  /** Ce que chaque attribut de la vanne devrait valoir, compte tenu du mode et de la consigne. */
  computeDesired(v) {
    const zone = this.zoneOf(v);
    const d = desiredSettings(zone.mode, v.settings);
    if (zone.setpoint === null) return d; // consigne pas encore connue : on ne touche ni au mode ni à la consigne
    if (this.isZoneOff(zone)) {
      d[P.systemMode] = V.modeOff; // hors-gel assuré par la vanne (frost_protection_temperature)
      return d;
    }
    if (zone.mode === 'forcee' && zone.temp === null && !zone.fallback) return d; // démarrage : pas encore de mesure
    if (zone.mode === 'injectee' || zone.fallback) {
      if (zone.fallback) d[P.sensorSelect] = V.sensorLocal;
      d[P.systemMode] = V.modeHeat;
      d[P.setpoint] = normalizeSetpoint(zone.setpoint);
      return d;
    }
    if (zone.forcedOn) {
      d[P.systemMode] = V.modeHeat;
      d[P.setpoint] = normalizeSetpoint(this.cfg.forced.highSetpoint);
    } else {
      d[P.systemMode] = V.modeOff;
    }
    return d;
  }

  /**
   * Envoie à la vanne ce qui diffère de son état rapporté.
   * Dès qu'une valeur voulue a changé (ou qu'un renvoi est dû), on renvoie
   * l'ensemble des écarts en un seul message, pour garder la vanne cohérente.
   */
  reconcile(v) {
    const desired = this.computeDesired(v);
    const mismatched = {};
    let due = false;
    for (const [prop, value] of Object.entries(desired)) {
      if (isApplied(prop, value, v.reported[prop])) continue;
      mismatched[prop] = value;
      const s = v.sent[prop];
      if (!s || !same(s.value, value) || this.now() - s.ts >= RESEND_MS) due = true;
    }
    if (!due) return;
    const payload = mismatched;
    const keys = Object.keys(payload);
    if (!keys.length) return;
    this.out.mqtt(v.name, payload);
    for (const k of keys) v.sent[k] = { value: payload[k], ts: this.now() };
  }

  // ---------------------------------------------------------------- chaudière

  updateZoneHeating(zone) {
    const on = this.zoneValves(zone).some((v) => v.heating && this.isFresh(v.lastSeen));
    this.emit('zone', zone.id, 'heating', on);
  }

  updateBoiler() {
    const on = boilerDemand([...this.valves.values()], this.now(), this.cfg.timing.staleMs);
    if (on !== this.boiler.on) this.log.info(`Demande chaudière : ${on ? 'ON' : 'OFF'}.`);
    this.boiler.on = on;
    this.emit('boiler', 'main', 'demand', on);
    const relay = this.cfg.boilerRelay;
    if (!relay) return;
    if (this.boiler.sent !== on || this.now() - this.boiler.sentAt >= RELAY_RESEND_MS) {
      this.out.mqtt(relay, { state: on ? 'ON' : 'OFF' });
      this.boiler.sent = on;
      this.boiler.sentAt = this.now();
    }
  }

  // ---------------------------------------------------------------- tic (toutes les minutes)

  tick() {
    const now = this.now();
    for (const zone of this.zones.values()) {
      if (zone.mode === 'injectee') this.inject(zone, true);
      else this.evaluateForced(zone);
    }
    for (const v of this.valves.values()) {
      if (
        now - v.lastSeen >= this.cfg.timing.refreshMs &&
        now - v.polledAt >= this.cfg.timing.refreshMs
      ) {
        // La TRVZB ne remonte pas toujours running_state d'elle-même : on l'interroge.
        this.out.mqttGet(v.name, { [P.runningState]: '' });
        v.polledAt = now;
      }
      if (v.lastSeen && !this.isFresh(v.lastSeen) && !v.staleLogged) {
        this.log.warn(
          `Vanne « ${v.name} » muette depuis plus de ${this.cfg.timing.staleMs / 60_000} min : ignorée pour la chaudière.`,
        );
        v.staleLogged = true;
      }
      this.emit('valve', v.name, 'heating', v.heating && this.isFresh(v.lastSeen));
      this.reconcile(v);
    }
    for (const zone of this.zones.values()) this.updateZoneHeating(zone);
    this.updateBoiler();
  }
}
