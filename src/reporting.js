// Réglage automatique des rapports Zigbee (attribute reporting) des appareils gérés,
// par la requête Zigbee2MQTT <base>/bridge/request/device/reporting/configure.
//
// - Vanne : hvacThermostat / runningState, pour qu'elle signale d'elle-même qu'elle chauffe.
// - Sonde : msTemperatureMeasurement / measuredValue à 0,1 °C (beaucoup de sondes sont à 1 °C).
// Ce sont des clusters Zigbee standard : toute sonde qui les expose est réglée de la même
// façon ; une sonde qui ne les expose pas (Tuya propriétaire…) est simplement ignorée.
//
// Les appareils sur pile dorment : la requête n'est tentée que juste après un message de
// l'appareil (il vient de se réveiller), au plus une fois par RETRY_MS, et jamais si le
// réglage actuel est déjà aussi réactif. Aucune entrée/sortie ici : tout passe par `send`.

export const RETRY_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 12;
export const RESPONSE_TIMEOUT_MS = 2 * 60_000;

export const WANTED = {
  valve: {
    cluster: 'hvacThermostat',
    attribute: 'runningState',
    min: 0,
    max: 3600,
    change: 0,
    label: 'état de chauffe',
  },
  sensor: {
    cluster: 'msTemperatureMeasurement',
    attribute: 'measuredValue',
    min: 30,
    max: 900,
    change: 10, // centièmes de degré : 0,1 °C
    label: 'température',
  },
};

/**
 * Délai après lequel une sonde est considérée muette, d'après l'intervalle maximal de son
 * rapport de température (une sonde saine parle au moins à cet intervalle) : on tolère un
 * rapport perdu, soit deux intervalles, sans descendre sous le réglage de l'utilisateur.
 * Intervalle inconnu ou sans rapport périodique (0, 65535) : réglage de l'utilisateur.
 * @param {number|null|undefined} maxSeconds maximum_report_interval lu dans Zigbee2MQTT
 * @param {number} baseMs réglage « Ignorer une vanne ou sonde muette après »
 */
export function staleAfterMs(maxSeconds, baseMs) {
  if (typeof maxSeconds !== 'number' || maxSeconds <= 0 || maxSeconds >= 65535) return baseMs;
  return Math.max(baseMs, 2 * maxSeconds * 1000);
}

// Réponses Zigbee qui ne changeront pas en réessayant
const PERMANENT = /UNSUPPORTED_ATTRIBUTE|UNREPORTABLE_ATTRIBUTE|UNSUPPORTED_CLUSTER|UNSUP_/i;

/**
 * Cherche, dans une entrée de bridge/devices, l'endpoint qui porte le cluster voulu
 * et le rapport déjà configuré pour l'attribut.
 * @returns {{ endpoint: number, current: object|null } | null} null si le cluster est absent
 */
export function findReporting(device, kind) {
  const want = WANTED[kind];
  for (const [ep, e] of Object.entries(device?.endpoints || {})) {
    if (!e?.clusters?.input?.includes(want.cluster)) continue;
    const current =
      (e.configured_reportings || []).find(
        (r) => r.cluster === want.cluster && r.attribute === want.attribute,
      ) || null;
    return { endpoint: Number(ep), current };
  }
  return null;
}

/** Le rapport actuel est-il au moins aussi réactif que celui qu'on veut ? */
export function isGoodEnough(current, kind) {
  if (!current) return false;
  const want = WANTED[kind];
  const max = current.maximum_report_interval;
  const change = current.reportable_change ?? 0;
  return (
    typeof max === 'number' &&
    max > 0 &&
    max <= want.max &&
    typeof change === 'number' &&
    change <= want.change
  );
}

export class ReportingManager {
  /**
   * @param {object} o
   * @param {boolean} o.enabled
   * @param {(payload: object) => void} o.send publie la requête (ajoute le topic)
   * @param {object} o.log
   * @param {() => number} [o.now]
   * @param {(target: object, applied: object) => void} [o.onApplied]
   */
  constructor({ enabled, send, log, now = Date.now, onApplied = () => {} }) {
    this.enabled = enabled;
    this.onApplied = onApplied; // (cible, réglage appliqué) : met à jour le seuil « muette »
    this.send = send;
    this.log = log;
    this.now = now;
    this.targets = new Map(); // nom Z2M -> cible
    this.state = new Map(); // `${ieee}:${kind}` -> { done, gaveUp, attempts, lastTry, tx }
    this.seq = 0;
  }

  /**
   * @param {{ ieee: string, name: string, kind: 'valve'|'sensor', reporting: object|null }[]} list
   *   appareils gérés (créés dans Gladys), avec le résultat de findReporting
   */
  setTargets(list) {
    this.targets.clear();
    if (!this.enabled) return;
    for (const t of list) {
      if (!t.reporting) continue; // cluster standard absent : rien à régler
      const st = this.stateOf(t);
      if (isGoodEnough(t.reporting.current, t.kind)) {
        st.done = true;
        continue;
      }
      if (st.done || st.gaveUp) continue;
      this.targets.set(t.name, t);
    }
  }

  stateOf(t) {
    const key = `${t.ieee}:${t.kind}`;
    if (!this.state.has(key)) {
      this.state.set(key, { done: false, gaveUp: false, attempts: 0, lastTry: 0, tx: null });
    }
    return this.state.get(key);
  }

  /** Un message de l'appareil vient d'arriver : il est réveillé, c'est le moment d'essayer. */
  onDeviceMessage(name) {
    const t = this.targets.get(name);
    if (!t) return;
    const st = this.stateOf(t);
    const now = this.now();
    if (st.done || st.gaveUp) return;
    if (st.tx && now - st.lastTry < RESPONSE_TIMEOUT_MS) return; // réponse attendue
    if (st.lastTry && now - st.lastTry < RETRY_MS) return;
    const want = WANTED[t.kind];
    st.tx = `tse-${++this.seq}`;
    st.lastTry = now;
    st.attempts += 1;
    this.log.debug?.(`Rapports Zigbee : demande pour « ${t.name} » (essai ${st.attempts})`);
    this.send({
      id: t.ieee,
      endpoint: t.reporting.endpoint,
      cluster: want.cluster,
      attribute: want.attribute,
      minimum_report_interval: want.min,
      maximum_report_interval: want.max,
      reportable_change: want.change,
      transaction: st.tx,
    });
  }

  /** Réponse de Zigbee2MQTT sur bridge/response/device/reporting/configure */
  onResponse(payload) {
    const tx = payload?.transaction;
    const entry = [...this.targets.values()]
      .map((t) => ({ t, st: this.stateOf(t) }))
      .find(({ st }) => tx && st.tx === tx);
    if (!entry) return; // requête qui n'est pas la nôtre
    const { t, st } = entry;
    st.tx = null;
    const want = WANTED[t.kind];
    if (payload.status === 'ok') {
      st.done = true;
      this.targets.delete(t.name);
      this.onApplied(t, want);
      const change = t.kind === 'sensor' ? ', 0,1 °C' : '';
      this.log.info(
        `Rapports Zigbee réglés sur « ${t.name} » (${want.label} : ${want.min} s à ${want.max / 60} min${change}).`,
      );
      return;
    }
    const error = String(payload.error || 'erreur inconnue');
    const manual = `réglez-le à la main dans Zigbee2MQTT, onglet Rapports : ${want.cluster} / ${want.attribute}, min ${want.min}, max ${want.max}, changement ${want.change}`;
    if (PERMANENT.test(error)) {
      st.gaveUp = true;
      this.targets.delete(t.name);
      this.log.info(
        `« ${t.name} » refuse le réglage automatique des rapports (${error}) ; ${manual}.`,
      );
    } else if (st.attempts >= MAX_ATTEMPTS) {
      st.gaveUp = true;
      this.targets.delete(t.name);
      this.log.warn(
        `Rapports Zigbee de « ${t.name} » non réglés après ${st.attempts} essais (${error}) ; ${manual}.`,
      );
    } else {
      this.log.debug?.(
        `Rapports Zigbee de « ${t.name} » : ${error} ; nouvel essai au prochain réveil.`,
      );
    }
  }
}
