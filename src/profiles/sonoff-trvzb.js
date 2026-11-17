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
};

export const V = {
  modeHeat: 'heat',
  modeOff: 'off',
  running: 'heat',
  sensorRemote: 'remote_temperature',
  sensorLocal: 'local_temperature',
  sensorOffline: 'remote_source_offline',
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

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const roundStep = (v, step) => Math.round(v / step) * step;
const round1 = (v) => Math.round(v * 10) / 10;

export function normalizeSetpoint(v) {
  return clamp(roundStep(v, LIMITS.setpointStep), LIMITS.setpointMin, LIMITS.setpointMax);
}

export function normalizeExternal(v) {
  return clamp(round1(v), LIMITS.externalMin, LIMITS.externalMax);
}

// Précision (hystérésis) exprimée en valeur positive (0,2 à 1 °C), par pas de 0,2.
export function normalizeAccuracy(v) {
  return round1(clamp(roundStep(v, 0.2), LIMITS.accuracyMin, LIMITS.accuracyMax));
}

/**
 * Réglages mécaniques/de régulation voulus sur la vanne.
 * @param {'injectee'|'forcee'} mode
 * @param {{pid:boolean, accuracy:number, opening:number, closing:number}} s
 */
export function desiredSettings(mode, s) {
  if (mode === 'injectee') {
    if (s.pid) {
      // En PID, ouverture/fermeture/précision ne sont pas acceptées par la vanne.
      return { [P.sensorSelect]: V.sensorRemote, [P.pid]: true };
    }
    return {
      [P.sensorSelect]: V.sensorRemote,
      [P.pid]: false,
      [P.accuracy]: -normalizeAccuracy(s.accuracy),
      [P.opening]: Math.round(clamp(s.opening, 0, 100)),
      [P.closing]: Math.round(clamp(s.closing, 0, 100)),
    };
  }
  // Mode forcé : la vanne n'est qu'un actionneur, elle garde sa sonde interne.
  return {
    [P.sensorSelect]: V.sensorLocal,
    [P.pid]: false,
    [P.accuracy]: -LIMITS.accuracyMin,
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

export function isExternalActive(reported) {
  return reported?.[P.sensorSelect] === V.sensorRemote;
}
