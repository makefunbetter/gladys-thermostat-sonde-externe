// Appareils proposés dans l'onglet « Découverte » de Gladys :
//   - une « Vanne » par TRVZB, une « Sonde » par capteur de température,
//     une « Sortie » par voie de relais / prise (à ajouter dans une pièce) ;
//   - un « Thermostat <pièce> » par pièce qui contient une vanne créée.
import { PARAM_ID, PARAM_KIND } from './topology.js';
import { REGULATION } from './profiles/sonoff-trvzb.js';
import { NO_CIRCUIT } from './controller.js';

function pick(obj, path, fallback) {
  const v = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  return typeof v === 'string' ? v : fallback;
}

export function featureTypes(sdk = {}) {
  const C = sdk.DEVICE_FEATURE_CATEGORIES || {};
  const T = sdk.DEVICE_FEATURE_TYPES || {};
  const U = sdk.DEVICE_FEATURE_UNITS || {};
  return {
    catThermostat: pick(C, 'THERMOSTAT', 'thermostat'),
    catTemperature: pick(C, 'TEMPERATURE_SENSOR', 'temperature-sensor'),
    catHumidity: pick(C, 'HUMIDITY_SENSOR', 'humidity-sensor'),
    catSwitch: pick(C, 'SWITCH', 'switch'),
    catText: pick(C, 'TEXT', 'text'),
    catChildLock: pick(C, 'CHILD_LOCK', 'child-lock'),
    catBattery: pick(C, 'BATTERY', 'battery'),
    typeTarget: pick(T, 'THERMOSTAT.TARGET_TEMPERATURE', 'target-temperature'),
    typeMode: pick(T, 'THERMOSTAT.MODE', 'mode'),
    typeOperating: pick(T, 'THERMOSTAT.OPERATING_STATE', 'operating-state'),
    typeDecimal: pick(T, 'SENSOR.DECIMAL', 'decimal'),
    typeBinary: pick(T, 'SWITCH.BINARY', 'binary'),
    typeDimmer: pick(T, 'SWITCH.DIMMER', 'dimmer'),
    typeSelect: pick(T, 'TEXT.SELECT', 'select'),
    typeChildLock: pick(T, 'CHILD_LOCK.BINARY', 'binary'),
    typeBattery: pick(T, 'BATTERY.INTEGER', 'integer'),
    unitCelsius: pick(U, 'CELSIUS', 'celsius'),
    unitPercent: pick(U, 'PERCENT', 'percent'),
  };
}

// Pas de 0,2 °C acceptés par la TRVZB ; 1,5 et 2 °C servent au mode consigne forcée.
export const HYSTERESIS_VALUES = [0.2, 0.4, 0.6, 0.8, 1, 1.5, 2];
export const HYSTERESIS_OPTIONS = HYSTERESIS_VALUES.map((v, i) => ({
  value: v.toFixed(1),
  label: `${v.toFixed(1).replace('.', ',')} °C`,
  sort_order: i,
}));

export const REGULATION_OPTIONS = [
  { value: REGULATION.TRV_ONOFF, label: 'Vanne – tout-ou-rien', sort_order: 0 },
  { value: REGULATION.TRV_PID, label: 'Vanne – PID', sort_order: 1 },
  { value: REGULATION.FORCED, label: 'Gladys – consigne forcée', sort_order: 2 },
];

/**
 * @param catalog parseCatalog()
 * @param topology buildTopology()
 * @param ids (type, platformId) => { device, feature(key) }  (gladys.externalIds)
 * @param t featureTypes()
 */
export function buildDevices(catalog, topology, ids, t = featureTypes()) {
  const devices = [];
  const index = new Map();
  const lookup = new Map();

  const make = (kind, id, platformId, name, features, extraParams = []) => {
    const x = ids(kind, platformId);
    devices.push({
      name,
      external_id: x.device,
      params: [{ name: PARAM_KIND, value: kind }, { name: PARAM_ID, value: id }, ...extraParams],
      features: features.map(({ key, ...def }) => {
        const external_id = x.feature(key);
        index.set(external_id, { kind, id, key });
        lookup.set(`${kind}|${id}|${key}`, external_id);
        return { external_id, has_feedback: true, keep_history: false, ...def };
      }),
    });
  };

  const operating = (name) => ({
    name,
    category: t.catThermostat,
    type: t.typeOperating,
    min: 0,
    max: 1,
    read_only: true,
    keep_history: true,
  });
  const temperature = {
    category: t.catTemperature,
    type: t.typeDecimal,
    unit: t.unitCelsius,
    min: -20,
    max: 60,
    read_only: true,
    keep_history: true,
  };
  const humidity = {
    category: t.catHumidity,
    type: t.typeDecimal,
    unit: t.unitPercent,
    min: 0,
    max: 100,
    read_only: true,
    keep_history: true,
  };
  const battery = {
    name: 'Batterie',
    category: t.catBattery,
    type: t.typeBattery,
    unit: t.unitPercent,
    min: 0,
    max: 100,
    read_only: true,
    keep_history: true,
  };
  const percent = (name) => ({
    name,
    category: t.catSwitch,
    type: t.typeDimmer,
    unit: t.unitPercent,
    min: 0,
    max: 100,
    read_only: false,
  });

  for (const v of catalog.valves) {
    make('valve', v.ieee, v.ieee, `Vanne ${v.name}`, [
      { key: 'operating', ...operating('En chauffe') },
      { key: 'opening', ...percent('Ouverture max') },
      { key: 'closing', ...percent('Fermeture') },
      {
        // Sécurité enfant : bloque la molette de la vanne
        key: 'lock',
        name: 'Sécurité enfant',
        category: t.catChildLock,
        type: t.typeChildLock,
        min: 0,
        max: 1,
        read_only: false,
      },
      { key: 'battery', ...battery },
    ]);
  }

  for (const s of catalog.sensors) {
    make('sensor', s.ieee, s.ieee, `Sonde ${s.name}`, [
      { key: 'temperature', name: 'Température', ...temperature },
      ...(s.humidity ? [{ key: 'humidity', name: 'Humidité', ...humidity }] : []),
      ...(s.battery ? [{ key: 'battery', ...battery }] : []),
    ]);
  }

  for (const o of catalog.outputs) {
    make('output', o.id, o.id, `Sortie ${o.label}`, [
      {
        key: 'demand',
        name: 'Demande chaudière',
        category: t.catSwitch,
        type: t.typeBinary,
        min: 0,
        max: 1,
        read_only: true,
        keep_history: true,
      },
    ]);
  }

  const circuitOptions = [
    { value: NO_CIRCUIT, label: 'Aucun circuit', sort_order: 0 },
    ...topology.outputs.map((o, i) => ({ value: o.id, label: o.label, sort_order: i + 1 })),
  ];
  for (const z of topology.zones) {
    make('zone', z.id, `room-${z.id}`, `Thermostat ${z.name}`, [
      {
        key: 'setpoint',
        name: 'Consigne',
        category: t.catThermostat,
        type: t.typeTarget,
        unit: t.unitCelsius,
        min: 4,
        max: 35,
        read_only: false,
        keep_history: true,
      },
      {
        // 0 = arrêt, 1 = chauffage (THERMOSTAT_MODE) : c'est par là que Gladys arrête le thermostat
        key: 'mode',
        name: 'Mode',
        category: t.catThermostat,
        type: t.typeMode,
        min: 0,
        max: 1,
        read_only: false,
      },
      { key: 'operating', ...operating('En chauffe') },
      { key: 'temperature', name: 'Température pièce', ...temperature },
      { key: 'humidity', name: 'Humidité pièce', ...humidity },
      {
        key: 'regulation',
        name: 'Régulation',
        category: t.catText,
        type: t.typeSelect,
        min: 0,
        max: 0,
        read_only: false,
        supported_options: REGULATION_OPTIONS,
      },
      {
        key: 'hysteresis',
        name: 'Hystérésis',
        category: t.catText,
        type: t.typeSelect,
        min: 0,
        max: 0,
        read_only: false,
        supported_options: HYSTERESIS_OPTIONS,
      },
      {
        key: 'circuit',
        name: 'Circuit chaudière',
        category: t.catText,
        type: t.typeSelect,
        min: 0,
        max: 0,
        read_only: false,
        supported_options: circuitOptions,
      },
    ]);
  }

  return { devices, index, featureId: (kind, id, key) => lookup.get(`${kind}|${id}|${key}`) };
}
