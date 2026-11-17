// Description des appareils publiés dans Gladys (onglet « Découverte »).
// Les chaînes de catégorie/type sont celles du cœur de Gladys ; on utilise les
// constantes du SDK quand elles existent, sinon ces valeurs par défaut.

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
    catSwitch: pick(C, 'SWITCH', 'switch'),
    typeTarget: pick(
      T,
      'THERMOSTAT.TARGET_TEMPERATURE',
      pick(T, 'TARGET_TEMPERATURE', 'target-temperature'),
    ),
    typeDecimal: pick(T, 'SENSOR.DECIMAL', pick(T, 'DECIMAL', 'decimal')),
    typeBinary: pick(T, 'SWITCH.BINARY', pick(T, 'BINARY', 'binary')),
    typeDimmer: pick(T, 'SWITCH.DIMMER', pick(T, 'DIMMER', 'dimmer')),
    unitCelsius: pick(U, 'CELSIUS', 'celsius'),
    unitPercent: pick(U, 'PERCENT', 'percent'),
  };
}

/**
 * @param cfg configuration normalisée
 * @param ids (type, platformId) => { device, feature(key) }  (gladys.externalIds)
 * @param t   featureTypes()
 * @returns {{ devices: object[], index: Map<string, {kind,id,key}>, featureId: Function }}
 */
export function buildDevices(cfg, ids, t = featureTypes()) {
  const devices = [];
  const index = new Map();
  const lookup = new Map();

  const feature = (kind, id, idsObj, key, def) => {
    const external_id = idsObj.feature(key);
    index.set(external_id, { kind, id, key });
    lookup.set(`${kind}|${id}|${key}`, external_id);
    return { external_id, has_feedback: true, keep_history: false, ...def };
  };

  for (const zone of cfg.zones) {
    const z = ids('zone', zone.id);
    devices.push({
      name: `Thermostat ${zone.name}`,
      external_id: z.device,
      features: [
        feature('zone', zone.id, z, 'setpoint', {
          name: 'Consigne',
          category: t.catThermostat,
          type: t.typeTarget,
          unit: t.unitCelsius,
          min: 4,
          max: 35,
          read_only: false,
          keep_history: true,
        }),
        feature('zone', zone.id, z, 'temperature', {
          name: 'Température pièce',
          category: t.catTemperature,
          type: t.typeDecimal,
          unit: t.unitCelsius,
          min: -20,
          max: 60,
          read_only: true,
          keep_history: true,
        }),
        feature('zone', zone.id, z, 'heating', {
          name: 'En chauffe',
          category: t.catSwitch,
          type: t.typeBinary,
          min: 0,
          max: 1,
          read_only: true,
          keep_history: true,
        }),
      ],
    });

    for (const valve of zone.valves) {
      const v = ids('valve', valve);
      devices.push({
        name: `Vanne ${valve}`,
        external_id: v.device,
        features: [
          feature('valve', valve, v, 'heating', {
            name: 'En chauffe',
            category: t.catSwitch,
            type: t.typeBinary,
            min: 0,
            max: 1,
            read_only: true,
            keep_history: true,
          }),
          feature('valve', valve, v, 'external', {
            name: 'Sonde externe active',
            category: t.catSwitch,
            type: t.typeBinary,
            min: 0,
            max: 1,
            read_only: true,
          }),
          feature('valve', valve, v, 'pid', {
            name: 'Régulation PID',
            category: t.catSwitch,
            type: t.typeBinary,
            min: 0,
            max: 1,
            read_only: false,
          }),
          feature('valve', valve, v, 'accuracy', {
            name: 'Précision (dixièmes de °C)',
            category: t.catSwitch,
            type: t.typeDimmer,
            min: 2,
            max: 10,
            read_only: false,
          }),
          feature('valve', valve, v, 'opening', {
            name: 'Ouverture max',
            category: t.catSwitch,
            type: t.typeDimmer,
            unit: t.unitPercent,
            min: 0,
            max: 100,
            read_only: false,
          }),
          feature('valve', valve, v, 'closing', {
            name: 'Fermeture',
            category: t.catSwitch,
            type: t.typeDimmer,
            unit: t.unitPercent,
            min: 0,
            max: 100,
            read_only: false,
          }),
        ],
      });
    }
  }

  const b = ids('boiler', 'main');
  devices.push({
    name: 'Demande chaudière',
    external_id: b.device,
    features: [
      feature('boiler', 'main', b, 'demand', {
        name: 'Demande chaudière',
        category: t.catSwitch,
        type: t.typeBinary,
        min: 0,
        max: 1,
        read_only: true,
        keep_history: true,
      }),
    ],
  });

  return { devices, index, featureId: (kind, id, key) => lookup.get(`${kind}|${id}|${key}`) };
}
