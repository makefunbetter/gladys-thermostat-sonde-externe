// Cœur de l'intégration : aucune entrée/sortie directe.
// Il reçoit des événements (messages Zigbee2MQTT, commandes Gladys, tic d'horloge,
// changement de topologie) et produit des sorties via `out` :
//   out.mqtt(nomAppareil, payload)     -> zigbee2mqtt/<nom>/set
//   out.mqttGet(nomAppareil, payload)  -> zigbee2mqtt/<nom>/get
//   out.state(kind, id, key, value)    -> état d'une fonctionnalité Gladys (string = texte)
import {
  P,
  V,
  LIMITS,
  REGULATION,
  REGULATIONS,
  desiredSettings,
  isApplied,
  isHeating,
  normalizeSetpoint,
  normalizeExternal,
} from './profiles/sonoff-trvzb.js';
import { forcedDecision } from './regulation.js';
import { staleAfterMs } from './reporting.js';

export const RESEND_MS = 10 * 60_000; // renvoi d'un réglage non pris en compte
export const RELAY_RESEND_MS = 5 * 60_000; // resynchronisation des sorties chaudière
export const ADOPT_GRACE_MS = 2 * 60_000; // délai avant d'attribuer un changement de consigne à la molette
export const MODE = { OFF: 0, HEATING: 1 }; // THERMOSTAT_MODE de Gladys
export const NO_CIRCUIT = 'none';
const LOW_BATTERY = 20; // %
const OFF_THRESHOLD = LIMITS.setpointMin + 0.01; // consigne minimale = arrêt (thermostat sans mode)

const round1 = (v) => Math.round(v * 10) / 10;
const same = (a, b) =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.05 : a === b;
const average = (values) =>
  values.length ? round1(values.reduce((a, b) => a + b, 0) / values.length) : null;

export class Controller {
  constructor({ config, store, now = Date.now, out, log = console }) {
    this.cfg = config;
    this.store = store;
    this.now = now;
    this.out = out;
    this.log = log;
    this.zones = new Map(); // id de pièce -> zone
    this.valves = new Map(); // ieee -> vanne
    this.sensors = new Map(); // ieee -> sonde
    this.outputs = new Map(); // id -> sortie (circuit)
    this.byName = new Map(); // friendly name -> { kind, id }
    this.cache = new Map(); // derniers états publiés vers Gladys
    this.startedAt = now();
  }

  // ---------------------------------------------------------------- topologie

  /** Met à jour zones, vannes, sondes et sorties en gardant l'état de ce qui existait déjà. */
  setTopology({ zones = [], outputs = [] }) {
    const old = {
      zones: this.zones,
      valves: this.valves,
      sensors: this.sensors,
      outputs: this.outputs,
    };
    this.zones = new Map();
    this.valves = new Map();
    this.sensors = new Map();
    this.outputs = new Map();
    this.byName = new Map();
    const d = this.cfg.defaults;

    for (const z of zones) {
      const saved = this.store.getZone(z.id) || {};
      const prev = old.zones.get(z.id);
      const zone = prev || {
        id: z.id,
        setpoint: typeof saved.setpoint === 'number' ? saved.setpoint : null,
        mode: typeof saved.mode === 'number' ? saved.mode : null,
        regulation: REGULATIONS.includes(saved.regulation) ? saved.regulation : d.regulation,
        hysteresis: typeof saved.hysteresis === 'number' ? saved.hysteresis : d.hysteresis,
        circuit: typeof saved.circuit === 'string' ? saved.circuit : null,
        injected: null,
        injectedAt: 0,
        forcedOn: false,
        fallback: false,
      };
      zone.name = z.name;
      zone.valveIds = z.valves.map((v) => v.ieee);
      zone.sensorIds = z.sensors.map((s) => s.ieee);
      this.zones.set(z.id, zone);

      for (const s of z.sensors) {
        const sensor = old.sensors.get(s.ieee) || {
          id: s.ieee,
          temp: null,
          humidity: null,
          battery: null,
          tempAt: 0,
          staleLogged: false,
        };
        sensor.name = s.name;
        this.setSensorReportMax(sensor, s.reportMax ?? null);
        sensor.zoneIds = [...(this.sensors.get(s.ieee)?.zoneIds || []), z.id];
        this.sensors.set(s.ieee, sensor);
        this.byName.set(s.name, { kind: 'sensor', id: s.ieee });
      }
      for (const v of z.valves) {
        const valve = old.valves.get(v.ieee) || {
          id: v.ieee,
          settings: {
            opening: d.opening,
            closing: d.closing,
            ...(this.store.getValve(v.ieee) || {}),
          },
          reported: {},
          heating: false,
          lastSeen: 0,
          polledAt: 0,
          staleLogged: false,
          sent: {},
        };
        valve.name = v.name;
        valve.zoneId = z.id;
        valve.min = typeof v.min === 'number' ? v.min : LIMITS.setpointMin;
        valve.max = typeof v.max === 'number' ? v.max : LIMITS.setpointMax;
        this.valves.set(v.ieee, valve);
        this.byName.set(v.name, { kind: 'valve', id: v.ieee });
      }
    }
    for (const o of outputs) {
      const output = old.outputs.get(o.id) || { sent: null, sentAt: 0, on: false };
      Object.assign(output, {
        id: o.id,
        name: o.name,
        label: o.label,
        property: o.property,
        valueOn: o.valueOn,
        valueOff: o.valueOff,
      });
      this.outputs.set(o.id, output);
    }

    // Nouvelles vannes : on lit leur état ; toutes : réglages à jour (sonde ajoutée, etc.)
    for (const v of this.valves.values()) {
      if (!old.valves.has(v.id)) {
        this.out.mqttGet(v.name, { [P.runningState]: '', [P.sensorSelect]: '' });
        v.polledAt = this.now();
      }
      this.reconcile(v);
    }
    this.republishAll();
    this.updateOutputs();
  }

  // ---------------------------------------------------------------- utilitaires

  isKnownDevice(name) {
    return this.byName.has(name);
  }

  zoneValves(zone) {
    return zone.valveIds.map((id) => this.valves.get(id)).filter(Boolean);
  }

  isZoneOff(zone) {
    return zone.mode === MODE.OFF || (zone.setpoint !== null && zone.setpoint <= OFF_THRESHOLD);
  }

  isFresh(ts, staleMs = this.cfg.timing.staleMs) {
    return ts > 0 && this.now() - ts < staleMs;
  }

  /** Seuil « sonde muette » propre à chaque sonde, recalculé quand son rapport change. */
  setSensorReportMax(sensorOrId, maxSeconds) {
    const s = typeof sensorOrId === 'string' ? this.sensors.get(sensorOrId) : sensorOrId;
    if (!s) return;
    const staleMs = staleAfterMs(maxSeconds, this.cfg.timing.staleMs);
    const base = this.cfg.timing.staleMs;
    if (s.staleMs !== staleMs && !(s.staleMs === undefined && staleMs === base)) {
      this.log.info(
        `Sonde « ${s.name} » : considérée muette après ${Math.round(staleMs / 60_000)} min sans message.`,
      );
    }
    s.reportMax = maxSeconds;
    s.staleMs = staleMs;
  }

  sensorFresh(s) {
    return this.isFresh(s.tempAt, s.staleMs);
  }

  zoneTemp(zone) {
    return average(
      zone.sensorIds
        .map((id) => this.sensors.get(id))
        .filter((s) => s && s.temp !== null && this.sensorFresh(s))
        .map((s) => s.temp),
    );
  }

  zoneHumidity(zone) {
    return average(
      zone.sensorIds
        .map((id) => this.sensors.get(id))
        .filter((s) => s && s.humidity !== null && this.sensorFresh(s))
        .map((s) => s.humidity),
    );
  }

  /** Circuit effectif d'une zone : son choix, sinon la seule sortie existante. */
  zoneCircuit(zone) {
    if (zone.circuit === NO_CIRCUIT) return null;
    if (zone.circuit && this.outputs.has(zone.circuit)) return zone.circuit;
    return this.outputs.size === 1 ? [...this.outputs.keys()][0] : null;
  }

  emit(kind, id, key, value) {
    if (value === null || value === undefined) return;
    const v = typeof value === 'boolean' ? (value ? 1 : 0) : value;
    const k = `${kind}|${id}|${key}`;
    if (this.cache.get(k) === v) return;
    this.cache.set(k, v);
    this.out.state(kind, id, key, v);
  }

  /** Republie tous les états (après création d'un appareil, Gladys a oublié les précédents). */
  republishAll() {
    this.cache.clear();
    for (const zone of this.zones.values()) this.emitZone(zone);
    for (const v of this.valves.values()) this.emitValve(v);
    for (const s of this.sensors.values()) {
      this.emit('sensor', s.id, 'temperature', s.temp);
      this.emit('sensor', s.id, 'humidity', s.humidity);
      this.emit('sensor', s.id, 'battery', s.battery);
    }
    for (const o of this.outputs.values()) this.emit('output', o.id, 'demand', o.on);
  }

  emitZone(zone) {
    this.emit('zone', zone.id, 'setpoint', zone.setpoint);
    this.emit('zone', zone.id, 'mode', this.isZoneOff(zone) ? MODE.OFF : MODE.HEATING);
    this.emit('zone', zone.id, 'temperature', this.zoneTemp(zone));
    this.emit('zone', zone.id, 'humidity', this.zoneHumidity(zone));
    this.emit('zone', zone.id, 'regulation', zone.regulation);
    this.emit('zone', zone.id, 'hysteresis', zone.hysteresis.toFixed(1));
    this.emit('zone', zone.id, 'circuit', this.zoneCircuit(zone) ?? NO_CIRCUIT);
    this.emit(
      'zone',
      zone.id,
      'operating',
      this.zoneValves(zone).some((v) => v.heating && this.isFresh(v.lastSeen)),
    );
  }

  emitValve(v) {
    this.emit('valve', v.id, 'operating', v.heating && this.isFresh(v.lastSeen));
    this.emit('valve', v.id, 'opening', v.settings.opening);
    this.emit('valve', v.id, 'closing', v.settings.closing);
    const lock =
      typeof v.settings.childLock === 'boolean'
        ? v.settings.childLock
        : v.reported[P.childLock] === undefined
          ? null
          : v.reported[P.childLock] === V.lock;
    this.emit('valve', v.id, 'lock', lock);
    if (typeof v.reported.battery === 'number') {
      this.emit('valve', v.id, 'battery', Math.round(v.reported.battery));
    }
  }

  /** Prévient une fois quand une pile passe sous 20 %. */
  checkBattery(label, previous, next) {
    const wasOk = previous === null || previous === undefined || previous >= LOW_BATTERY;
    if (next < LOW_BATTERY && wasOk)
      this.log.warn(`${label} : pile faible (${Math.round(next)} %).`);
  }

  // ---------------------------------------------------------------- connexion

  onMqttConnected() {
    // (Re)connexion : ce qui a été « envoyé » pendant une coupure a pu être perdu.
    for (const o of this.outputs.values()) o.sent = null;
    for (const zone of this.zones.values()) zone.injectedAt = 0;
    for (const v of this.valves.values()) {
      v.sent = {};
      this.out.mqttGet(v.name, { [P.runningState]: '', [P.sensorSelect]: '' });
      v.polledAt = this.now();
      this.reconcile(v);
    }
    this.republishAll();
    this.updateOutputs();
  }

  // ---------------------------------------------------------------- messages Zigbee2MQTT

  handleDeviceMessage(name, payload) {
    if (!payload || typeof payload !== 'object') return;
    const ref = this.byName.get(name);
    if (ref?.kind === 'sensor') this.onSensor(ref.id, payload);
    if (ref?.kind === 'valve') this.onValve(ref.id, payload);
  }

  onSensor(id, payload) {
    const s = this.sensors.get(id);
    if (!s) return;
    if (typeof payload.battery === 'number') {
      this.checkBattery(`Sonde « ${s.name} »`, s.battery, payload.battery);
      s.battery = Math.round(payload.battery);
      this.emit('sensor', s.id, 'battery', s.battery);
    }
    if (typeof payload.temperature !== 'number') return;
    s.temp = round1(payload.temperature);
    s.tempAt = this.now();
    if (s.staleLogged) {
      this.log.info(`Sonde « ${s.name} » : de nouveau disponible.`);
      s.staleLogged = false;
    }
    if (typeof payload.humidity === 'number') s.humidity = round1(payload.humidity);
    this.emit('sensor', s.id, 'temperature', s.temp);
    this.emit('sensor', s.id, 'humidity', s.humidity);
    for (const zoneId of s.zoneIds) {
      const zone = this.zones.get(zoneId);
      if (!zone) continue;
      this.emit('zone', zone.id, 'temperature', this.zoneTemp(zone));
      this.emit('zone', zone.id, 'humidity', this.zoneHumidity(zone));
      this.inject(zone, false);
      if (zone.regulation === REGULATION.FORCED) this.evaluateForced(zone);
    }
  }

  onValve(id, payload) {
    const v = this.valves.get(id);
    const zone = this.zones.get(v.zoneId);
    const prevSetpoint = v.reported[P.setpoint];
    if (typeof payload.battery === 'number') {
      this.checkBattery(`Vanne « ${v.name} »`, v.reported.battery, payload.battery);
    }
    // Une valeur rapportée bien après notre envoi et différente de celui-ci :
    // l'ordre n'a pas été appliqué ou a été modifié ailleurs, on le renverra tout de suite.
    for (const [prop, value] of Object.entries(payload)) {
      const s = v.sent[prop];
      if (s && this.now() - s.ts > 30_000 && !same(value, s.value)) delete v.sent[prop];
    }
    Object.assign(v.reported, payload);
    v.lastSeen = this.now();
    v.heating = isHeating(v.reported);
    if (v.staleLogged) {
      this.log.info(`Vanne « ${v.name} » de nouveau joignable.`);
      v.staleLogged = false;
    }
    if (zone.regulation !== REGULATION.FORCED && typeof payload[P.setpoint] === 'number') {
      this.maybeAdoptSetpoint(zone, v, prevSetpoint, payload[P.setpoint]);
    }
    this.emitValve(v);
    this.reconcile(v);
    this.emit(
      'zone',
      zone.id,
      'operating',
      this.zoneValves(zone).some((x) => x.heating && this.isFresh(x.lastSeen)),
    );
    this.updateOutputs();
  }

  /**
   * Si quelqu'un tourne la molette de la vanne, on reprend cette consigne pour
   * toute la zone (et on la renvoie à Gladys) au lieu de se battre avec lui.
   */
  maybeAdoptSetpoint(zone, v, prev, reportedSp) {
    if (v.reported[P.systemMode] === V.modeOff || this.isZoneOff(zone)) return;
    let adopt = false;
    if (zone.setpoint === null) adopt = true;
    else if (
      prev !== undefined &&
      !same(prev, reportedSp) &&
      !same(reportedSp, normalizeSetpoint(zone.setpoint, v.min, v.max))
    ) {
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
    if (ref.kind === 'zone') return this.setZoneValue(ref.id, ref.key, value);
    if (ref.kind === 'valve') return this.setValveSetting(ref.id, ref.key, value);
    throw new Error(`Fonctionnalité non pilotable : ${ref.kind}/${ref.key}`);
  }

  setZoneValue(zoneId, key, value) {
    const zone = this.zones.get(zoneId);
    if (!zone) throw new Error(`Zone inconnue : ${zoneId}`);
    const n = Number(value);
    let patch;
    switch (key) {
      case 'setpoint':
        if (!Number.isFinite(n)) throw new Error(`Consigne invalide : ${value}`);
        patch = { setpoint: n };
        break;
      case 'mode':
        if (n !== MODE.OFF && n !== MODE.HEATING) throw new Error(`Mode invalide : ${value}`);
        patch = { mode: n };
        break;
      case 'regulation':
        if (!REGULATIONS.includes(String(value))) throw new Error(`Régulation inconnue : ${value}`);
        patch = { regulation: String(value) };
        break;
      case 'hysteresis': {
        // valeur de la liste de choix, en °C ("0.4") ; virgule acceptée
        const h = Number(String(value).replace(',', '.'));
        if (!Number.isFinite(h) || h < 0.1 || h > 2)
          throw new Error(`Hystérésis invalide : ${value}`);
        patch = { hysteresis: h };
        break;
      }
      case 'circuit': {
        const c = String(value);
        if (c !== NO_CIRCUIT && !this.outputs.has(c)) throw new Error(`Circuit inconnu : ${value}`);
        patch = { circuit: c };
        break;
      }
      default:
        throw new Error(`Réglage inconnu : ${key}`);
    }
    Object.assign(zone, patch);
    if (patch.regulation) {
      zone.forcedOn = false;
      zone.fallback = false;
      zone.injectedAt = 0;
    }
    this.store.setZone(zone.id, patch);
    for (const k of ['setpoint', 'mode', 'regulation', 'hysteresis', 'circuit']) {
      this.cache.delete(`zone|${zone.id}|${k}`);
    }
    this.emitZone(zone);
    if (key === 'setpoint' || key === 'mode') {
      this.log.info(
        `Zone « ${zone.name} » : ${this.isZoneOff(zone) ? 'ARRÊT' : `consigne ${zone.setpoint ?? '?'} °C`}.`,
      );
    } else {
      this.log.info(`Zone « ${zone.name} » : ${key} = ${value}.`);
    }
    if (zone.regulation === REGULATION.FORCED) this.evaluateForced(zone);
    else for (const v of this.zoneValves(zone)) this.reconcile(v);
    this.inject(zone, false);
    this.updateOutputs();
  }

  setValveSetting(id, key, value) {
    const v = this.valves.get(id);
    if (!v) throw new Error(`Vanne inconnue : ${id}`);
    const n = Number(value);
    let patch;
    if (key === 'lock') {
      patch = { childLock: n === 1 || value === true };
    } else if (key === 'opening' || key === 'closing') {
      if (!Number.isFinite(n)) throw new Error('Pourcentage invalide');
      patch = { [key]: Math.round(Math.min(100, Math.max(0, n))) };
    } else {
      throw new Error(`Réglage inconnu : ${key}`);
    }
    Object.assign(v.settings, patch);
    this.store.setValve(id, patch);
    this.cache.delete(`valve|${id}|${key}`);
    this.emitValve(v);
    if (key !== 'lock' && this.zones.get(v.zoneId)?.regulation === REGULATION.TRV_PID) {
      this.log.info(`Vanne « ${v.name} » en PID : ${key} sera appliqué hors PID.`);
    }
    this.reconcile(v);
  }

  // ---------------------------------------------------------------- régulation

  inject(zone, periodic) {
    const temp = this.zoneTemp(zone);
    if (temp === null) return; // sonde muette : la vanne basculera seule sur sa sonde interne
    const value = normalizeExternal(temp);
    const elapsed = this.now() - zone.injectedAt;
    if (periodic && elapsed < this.cfg.timing.refreshMs) return;
    if (
      !periodic &&
      zone.injected !== null &&
      same(value, zone.injected) &&
      elapsed < this.cfg.timing.refreshMs
    ) {
      return;
    }
    for (const v of this.zoneValves(zone)) this.out.mqtt(v.name, { [P.externalInput]: value });
    zone.injected = value;
    zone.injectedAt = this.now();
  }

  evaluateForced(zone) {
    if (zone.regulation !== REGULATION.FORCED) return;
    const temp = this.zoneTemp(zone);
    const grace = Math.max(
      this.cfg.timing.staleMs,
      ...zone.sensorIds.map((id) => this.sensors.get(id)?.staleMs ?? 0),
    );
    const inGrace = this.now() - this.startedAt < grace;
    if (temp === null && inGrace && zone.sensorIds.length && !this.isZoneOff(zone)) return;
    if (temp === null && !this.isZoneOff(zone)) {
      if (!zone.fallback) {
        this.log.warn(
          `Zone « ${zone.name} » : pas de sonde disponible, repli sur la régulation interne des vannes.`,
        );
        zone.fallback = true;
      }
    } else {
      if (zone.fallback)
        this.log.info(`Zone « ${zone.name} » : sonde disponible, régulation forcée reprise.`);
      zone.fallback = false;
      zone.forcedOn =
        this.isZoneOff(zone) || zone.setpoint === null
          ? false
          : forcedDecision({
              heating: zone.forcedOn,
              temp,
              setpoint: zone.setpoint,
              hysteresis: zone.hysteresis,
            });
    }
    for (const v of this.zoneValves(zone)) this.reconcile(v);
  }

  /** Ce que chaque attribut de la vanne devrait valoir, compte tenu de sa zone. */
  computeDesired(v) {
    const zone = this.zones.get(v.zoneId);
    const hasSensor = zone.sensorIds.length > 0;
    const d = desiredSettings(
      zone.regulation,
      zone.hysteresis,
      v.settings,
      hasSensor && !zone.fallback,
    );
    if (zone.setpoint === null && zone.mode === null) return d; // rien reçu de Gladys : on ne touche pas au chauffage
    if (this.isZoneOff(zone)) {
      d[P.systemMode] = V.modeOff; // hors-gel assuré par la vanne (frost_protection_temperature)
      return d;
    }
    const forced = zone.regulation === REGULATION.FORCED;
    if (forced && !zone.fallback && hasSensor && this.zoneTemp(zone) === null) return d; // démarrage
    if (!forced || zone.fallback || !hasSensor) {
      d[P.systemMode] = V.modeHeat;
      if (zone.setpoint !== null) d[P.setpoint] = normalizeSetpoint(zone.setpoint, v.min, v.max);
      return d;
    }
    // Consigne forcée : la vanne reste en chauffe ; consigne haute pour ouvrir,
    // consigne minimale de la vanne pour la rendre inactive.
    d[P.systemMode] = V.modeHeat;
    d[P.setpoint] = zone.forcedOn
      ? normalizeSetpoint(this.cfg.forced.highSetpoint ?? v.max, v.min, v.max)
      : normalizeSetpoint(v.min, v.min, v.max);
    return d;
  }

  /**
   * Envoie à la vanne ce qui diffère de son état rapporté. Dès qu'une valeur
   * voulue a changé (ou qu'un renvoi est dû), tous les écarts partent ensemble.
   */
  reconcile(v) {
    const desired = this.computeDesired(v);
    const payload = {};
    let due = false;
    for (const [prop, value] of Object.entries(desired)) {
      if (isApplied(prop, value, v.reported[prop])) continue;
      payload[prop] = value;
      const s = v.sent[prop];
      if (!s || !same(s.value, value) || this.now() - s.ts >= RESEND_MS) due = true;
    }
    if (!due) return;
    this.out.mqtt(v.name, payload);
    for (const k of Object.keys(payload)) v.sent[k] = { value: payload[k], ts: this.now() };
  }

  // ---------------------------------------------------------------- chaudière (circuits)

  updateOutputs() {
    for (const o of this.outputs.values()) {
      const on = [...this.zones.values()]
        .filter((z) => this.zoneCircuit(z) === o.id)
        .some((z) => this.zoneValves(z).some((v) => v.heating && this.isFresh(v.lastSeen)));
      if (on !== o.on) this.log.info(`Circuit « ${o.label} » : demande ${on ? 'ON' : 'OFF'}.`);
      o.on = on;
      this.emit('output', o.id, 'demand', on);
      if (o.sent !== on || this.now() - o.sentAt >= RELAY_RESEND_MS) {
        this.out.mqtt(o.name, { [o.property]: on ? o.valueOn : o.valueOff });
        o.sent = on;
        o.sentAt = this.now();
      }
    }
  }

  // ---------------------------------------------------------------- tic (toutes les minutes)

  tick() {
    const now = this.now();
    for (const s of this.sensors.values()) {
      if (s.tempAt && !this.sensorFresh(s) && !s.staleLogged) {
        this.log.warn(
          `Sonde « ${s.name} » muette depuis plus de ${Math.round(s.staleMs / 60_000)} min : température de la pièce plus utilisée.`,
        );
        s.staleLogged = true;
      }
    }
    for (const zone of this.zones.values()) {
      this.inject(zone, true);
      if (zone.regulation === REGULATION.FORCED) this.evaluateForced(zone);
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
      this.reconcile(v);
    }
    for (const zone of this.zones.values()) this.emitZone(zone);
    for (const v of this.valves.values()) this.emitValve(v);
    this.updateOutputs();
  }
}
