// Profil Sonoff TRVZB (Zigbee2MQTT).
// Tout ce qui est propre à ce modèle est regroupé ici : noms des attributs,
// valeurs, bornes. Pour ajouter une autre vanne, créer un profil sur ce modèle.

export const SUPPORTED_MODELS = ['TRVZB'];

// Noms des attributs Zigbee2MQTT
export const P = {
  setpoint: 'occupied_heating_setpoint',
  localTemp: 'local_temperature',
  systemMode: 'system_mode',
  runningState: 'running_state',
  sensorSelect: 'temperature_sensor_select',
  externalInput: 'external_temperature_input',
  pid: 'smart_temperature_control',
  accuracy: 'temperature_accuracy',
  opening: 'valve_opening_degree',
  closing: 'valve_closing_degree',
  childLock: 'child_lock',
};

export const V = {
  modeHeat: 'heat',
  modeOff: 'off',
  running: 'heat',
  sensorRemote: 'remote_temperature',
  sensorLocal: 'local_temperature',
  sensorOffline: 'remote_source_offline',
  lock: 'LOCK',
  unlock: 'UNLOCK',
};

export const LIMITS = {
  setpointMin: 4,
  setpointMax: 35,
  setpointStep: 0.5,
  externalMin: 0,
  externalMax: 99.9,
  accuracyMin: 0.2,
  accuracyMax: 1,
};

// Les trois façons de réguler une zone
export const REGULATION = {
  TRV_ONOFF: 'trv-onoff', // la vanne régule en tout-ou-rien sur la sonde de la pièce
  TRV_PID: 'trv-pid', // la vanne régule en PID sur la sonde de la pièce
  FORCED: 'forced', // l'intégration régule et ouvre/ferme la vanne
};
export const REGULATIONS = Object.values(REGULATION);

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const roundStep = (v, step) => Math.round(v / step) * step;
const round1 = (v) => Math.round(v * 10) / 10;

export function normalizeSetpoint(v, min = LIMITS.setpointMin, max = LIMITS.setpointMax) {
  return clamp(roundStep(v, LIMITS.setpointStep), min, max);
}

export function normalizeExternal(v) {
  return clamp(round1(v), LIMITS.externalMin, LIMITS.externalMax);
}

// Hystérésis de la vanne (0,2 à 1 °C par pas de 0,2), exprimée en valeur positive.
export function normalizeAccuracy(v) {
  return round1(clamp(roundStep(v, 0.2), LIMITS.accuracyMin, LIMITS.accuracyMax));
}

/**
 * Réglages voulus sur la vanne selon la régulation de sa zone.
 * @param {string} regulation REGULATION.*
 * @param {number} hysteresis hystérésis de la zone (°C)
 * @param {{opening:number, closing:number, childLock?:boolean|null}} s réglages propres à la vanne
 * @param {boolean} useRoomSensor la zone a une sonde : la vanne doit l'utiliser
 */
export function desiredSettings(regulation, hysteresis, s, useRoomSensor = true) {
  // La vanne compare toujours sa consigne à la température de la pièce quand il y a une sonde,
  // y compris en consigne forcée (sinon la tête, chauffée par le radiateur, refermerait la vanne).
  const sensor = useRoomSensor ? V.sensorRemote : V.sensorLocal;
  // Verrouillage de la molette : seulement si l'utilisateur l'a choisi dans Gladys
  const lock =
    typeof s.childLock === 'boolean' ? { [P.childLock]: s.childLock ? V.lock : V.unlock } : {};
  if (regulation === REGULATION.TRV_PID) {
    // En PID, ouverture/fermeture/précision ne sont pas acceptées par la vanne.
    return { [P.sensorSelect]: sensor, [P.pid]: true, ...lock };
  }
  return {
    ...lock,
    [P.sensorSelect]: sensor,
    [P.pid]: false,
    [P.accuracy]:
      regulation === REGULATION.FORCED ? -LIMITS.accuracyMin : -normalizeAccuracy(hysteresis),
    [P.opening]: Math.round(clamp(s.opening, 0, 100)),
    [P.closing]: Math.round(clamp(s.closing, 0, 100)),
  };
}

/** La valeur rapportée par la vanne correspond-elle à la valeur voulue ? */
export function isApplied(prop, desired, reported) {
  if (reported === undefined || reported === null) return false;
  if (prop === P.sensorSelect && desired === V.sensorRemote) {
    // "remote_source_offline" = la vanne est bien en mode sonde externe,
    // elle a juste perdu la sonde : on ne se bat pas avec elle.
    return reported === V.sensorRemote || reported === V.sensorOffline;
  }
  if (typeof desired === 'number') {
    return typeof reported === 'number' && Math.abs(reported - desired) < 0.05;
  }
  if (typeof desired === 'boolean') {
    return reported === desired || reported === (desired ? 'ON' : 'OFF');
  }
  return reported === desired;
}

export function isHeating(reported) {
  return reported?.[P.runningState] === V.running;
}
