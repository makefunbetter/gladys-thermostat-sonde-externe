// Lecture et validation de la configuration saisie dans Gladys.

export const DEFAULTS = {
  mqtt_url: '',
  mqtt_username: '',
  mqtt_password: '',
  mqtt_base_topic: 'zigbee2mqtt',
  zones: '',
  boiler_relay: '',
  default_pid: false,
  default_accuracy: 0.4,
  default_opening: 100,
  default_closing: 100,
  forced_hysteresis: 0.3,
  forced_high_setpoint: 25,
  external_refresh_minutes: 5,
  stale_minutes: 20,
};

export const MODES = ['injectee', 'forcee'];

const MODE_ALIASES = {
  injectee: 'injectee',
  injectée: 'injectee',
  injecte: 'injectee',
  injected: 'injectee',
  forcee: 'forcee',
  forcée: 'forcee',
  force: 'forcee',
  forced: 'forcee',
};

export function slugify(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function toNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

function toBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return ['true', '1', 'on', 'oui', 'yes'].includes(String(value).toLowerCase());
}

/**
 * Format : une zone par ligne (ou séparées par « ; ») :
 *   Nom de la zone : SONDE > VANNE1, VANNE2 : injectee|forcee
 * Le mode est facultatif (injectee par défaut).
 */
export function parseZones(text) {
  const zones = [];
  const errors = [];
  const seenValves = new Map();
  const seenIds = new Set();

  const lines = String(text || '')
    .split(/[;\n]/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  for (const line of lines) {
    const parts = line.split(':').map((p) => p.trim());
    if (parts.length < 2 || parts.length > 3) {
      errors.push(`Zone ignorée, format attendu « Nom : SONDE > VANNE1, VANNE2 : mode » : ${line}`);
      continue;
    }
    const [name, link, rawMode] = parts;
    const arrow = link.split('>').map((p) => p.trim());
    if (!name || arrow.length !== 2 || !arrow[0] || !arrow[1]) {
      errors.push(`Zone ignorée, il manque le nom, la sonde ou les vannes : ${line}`);
      continue;
    }
    const mode = rawMode ? MODE_ALIASES[rawMode.toLowerCase()] : 'injectee';
    if (!mode) {
      errors.push(`Zone « ${name} » ignorée, mode inconnu « ${rawMode} » (injectee ou forcee)`);
      continue;
    }
    const valves = arrow[1]
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    const dup = valves.find((v) => seenValves.has(v));
    if (dup) {
      errors.push(
        `Zone « ${name} » ignorée, la vanne ${dup} est déjà dans la zone « ${seenValves.get(dup)} »`,
      );
      continue;
    }
    let id = slugify(name) || `zone-${zones.length + 1}`;
    while (seenIds.has(id)) id = `${id}-2`;
    seenIds.add(id);
    valves.forEach((v) => seenValves.set(v, name));
    zones.push({ id, name, sensor: arrow[0], valves, mode });
  }
  return { zones, errors };
}

export function normalizeConfig(raw = {}) {
  const c = {
    ...DEFAULTS,
    ...Object.fromEntries(
      Object.entries(raw || {}).filter(([, v]) => v !== undefined && v !== null),
    ),
  };
  const { zones, errors } = parseZones(c.zones);
  const base = String(c.mqtt_base_topic || 'zigbee2mqtt').replace(/\/+$/, '');

  const cfg = {
    mqtt: {
      url: String(c.mqtt_url || '').trim(),
      username: String(c.mqtt_username || '').trim() || undefined,
      password: c.mqtt_password ? String(c.mqtt_password) : undefined,
      baseTopic: base,
    },
    zones,
    boilerRelay: String(c.boiler_relay || '').trim() || null,
    defaults: {
      pid: toBool(c.default_pid, DEFAULTS.default_pid),
      accuracy: toNumber(c.default_accuracy, DEFAULTS.default_accuracy),
      opening: toNumber(c.default_opening, DEFAULTS.default_opening),
      closing: toNumber(c.default_closing, DEFAULTS.default_closing),
    },
    forced: {
      hysteresis: Math.max(0.1, toNumber(c.forced_hysteresis, DEFAULTS.forced_hysteresis)),
      highSetpoint: toNumber(c.forced_high_setpoint, DEFAULTS.forced_high_setpoint),
    },
    timing: {
      refreshMs:
        Math.max(1, toNumber(c.external_refresh_minutes, DEFAULTS.external_refresh_minutes)) *
        60_000,
      staleMs: Math.max(5, toNumber(c.stale_minutes, DEFAULTS.stale_minutes)) * 60_000,
    },
    errors,
  };

  if (!cfg.mqtt.url) errors.push('Adresse du broker MQTT manquante.');
  if (
    cfg.boilerRelay &&
    zones.some((z) => z.valves.includes(cfg.boilerRelay) || z.sensor === cfg.boilerRelay)
  ) {
    errors.push('Le relais chaudière ne peut pas être aussi une sonde ou une vanne.');
    cfg.boilerRelay = null;
  }
  return cfg;
}
