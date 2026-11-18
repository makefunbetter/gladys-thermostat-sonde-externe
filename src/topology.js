// Zones de chauffage déduites des pièces Gladys :
// une zone = une pièce qui contient au moins une vanne créée par l'utilisateur,
// avec les sondes créées dans la même pièce. Les sorties créées sont les circuits.

export const PARAM_KIND = 'tse_kind';
export const PARAM_ID = 'tse_id';

export function paramsOf(device) {
  return Object.fromEntries((device?.params || []).map((p) => [p.name, p.value]));
}

/**
 * @param {{valves:object[], sensors:object[], outputs:object[]}} catalog parseCatalog()
 * @param {object[]} created appareils créés dans Gladys (gladys.devices)
 * @returns {{ zones: object[], outputs: object[], warnings: string[] }}
 */
export function buildTopology(catalog, created) {
  const valves = new Map(catalog.valves.map((v) => [v.ieee, v]));
  const sensors = new Map(catalog.sensors.map((s) => [s.ieee, s]));
  const outputsById = new Map(catalog.outputs.map((o) => [o.id, o]));
  const rooms = new Map();
  const warnings = [];
  const outputs = [];

  const room = (device) => {
    const id = device.room_id ?? device.room?.id ?? null;
    if (!id) return null;
    if (!rooms.has(id)) {
      rooms.set(id, { id, name: device.room?.name || 'Pièce', valves: [], sensors: [] });
    } else if (device.room?.name) {
      rooms.get(id).name = device.room.name;
    }
    return rooms.get(id);
  };

  for (const device of created || []) {
    const p = paramsOf(device);
    const kind = p[PARAM_KIND];
    const id = p[PARAM_ID];
    if (!kind || !id) continue;
    if (kind === 'valve' || kind === 'sensor') {
      const found = (kind === 'valve' ? valves : sensors).get(id);
      if (!found) {
        warnings.push(`« ${device.name} » n'existe plus dans Zigbee2MQTT : ignoré.`);
        continue;
      }
      const r = room(device);
      if (!r) {
        warnings.push(`« ${device.name} » n'a pas de pièce : attribuez-lui une pièce dans Gladys.`);
        continue;
      }
      r[kind === 'valve' ? 'valves' : 'sensors'].push({
        ieee: found.ieee,
        name: found.name,
        ...(kind === 'valve'
          ? { min: found.min ?? null, max: found.max ?? null }
          : { reportMax: found.reporting?.current?.maximum_report_interval ?? null }),
      });
    } else if (kind === 'output') {
      const found = outputsById.get(id);
      if (!found) warnings.push(`« ${device.name} » n'existe plus dans Zigbee2MQTT : ignorée.`);
      else outputs.push(found);
    }
  }

  const zones = [...rooms.values()].filter((r) => r.valves.length > 0);
  for (const r of rooms.values()) {
    if (!r.valves.length && r.sensors.length) {
      warnings.push(`Pièce « ${r.name} » : une sonde mais aucune vanne, pas de zone créée.`);
    }
  }
  for (const z of zones) {
    if (!z.sensors.length) {
      warnings.push(
        `Zone « ${z.name} » : aucune sonde dans la pièce, les vannes utiliseront leur capteur intégré.`,
      );
    }
  }
  return { zones, outputs, warnings };
}
