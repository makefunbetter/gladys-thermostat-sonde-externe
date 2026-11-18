// Lecture du catalogue Zigbee2MQTT (topic <base>/bridge/devices) :
// on y trouve les vannes supportées, les sondes de température et les sorties
// marche/arrêt (relais, prises, modules multi-voies) proposées dans « Découverte ».
import { SUPPORTED_MODELS } from './profiles/sonoff-trvzb.js';
import { findReporting } from './reporting.js';

function walk(exposes, visit) {
  for (const e of exposes || []) {
    visit(e);
    if (Array.isArray(e.features)) walk(e.features, visit);
  }
}

/**
 * @param {object[]} devices contenu de bridge/devices
 * @returns {{ valves: object[], sensors: object[], outputs: object[] }}
 */
export function parseCatalog(devices) {
  const valves = [];
  const sensors = [];
  const outputs = [];
  for (const d of Array.isArray(devices) ? devices : []) {
    if (d.type === 'Coordinator' || d.disabled || !d.definition || !d.friendly_name) continue;
    const base = {
      ieee: d.ieee_address,
      name: d.friendly_name,
      model: d.definition.model,
      vendor: d.definition.vendor,
    };
    const exposes = d.definition.exposes || [];

    if (SUPPORTED_MODELS.includes(d.definition.model)) {
      let setpoint = null;
      walk(exposes, (f) => {
        if (f.property === 'occupied_heating_setpoint' && f.type === 'numeric') setpoint = f;
      });
      valves.push({
        ...base,
        min: typeof setpoint?.value_min === 'number' ? setpoint.value_min : null,
        max: typeof setpoint?.value_max === 'number' ? setpoint.value_max : null,
        reporting: findReporting(d, 'valve'),
      });
      continue;
    }
    if (exposes.some((e) => e.type === 'climate')) continue; // autre vanne ou thermostat : non géré

    // Sonde : une température mesurée au premier niveau (pas celle de la puce d'un relais)
    const top = new Map(exposes.filter((e) => e.property).map((e) => [e.property, e]));
    if (top.get('temperature')?.type === 'numeric') {
      sensors.push({
        ...base,
        humidity: top.get('humidity')?.type === 'numeric',
        battery: top.get('battery')?.type === 'numeric',
        reporting: findReporting(d, 'sensor'),
      });
    }

    // Sorties : chaque « switch » pilotable (pas les lumières) avec son attribut d'état
    for (const e of exposes) {
      if (e.type !== 'switch') continue;
      walk(e.features, (f) => {
        if (f.type !== 'binary' || f.name !== 'state' || !(f.access & 2)) return;
        const endpoint = f.endpoint || e.endpoint || null;
        outputs.push({
          ...base,
          id: `${d.ieee_address}-${endpoint || 'main'}`,
          endpoint,
          property: f.property,
          valueOn: f.value_on ?? 'ON',
          valueOff: f.value_off ?? 'OFF',
          label: endpoint
            ? `${d.friendly_name} – ${endpoint.replace(/^l(\d+)$/, 'voie $1')}`
            : d.friendly_name,
        });
      });
    }
  }
  return { valves, sensors, outputs };
}
