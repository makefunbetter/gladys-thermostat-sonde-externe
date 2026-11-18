// Lecture et validation de la configuration saisie dans Gladys.
// Les zones ne sont plus saisies : elles viennent des pièces Gladys (voir topology.js).
import { REGULATION, REGULATIONS } from './profiles/sonoff-trvzb.js';

// Doit rester identique aux `default` du manifeste (vérifié par test/manifest.test.js).
export const DEFAULTS = {
  mqtt_url: '',
  mqtt_username: '',
  mqtt_password: '',
  mqtt_base_topic: 'zigbee2mqtt',
  default_regulation: REGULATION.TRV_ONOFF,
  default_hysteresis: '0.4',
  forced_high_setpoint: 'max',
  external_refresh_minutes: 5,
  stale_minutes: 20,
  auto_reporting: true,
};

function toNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
}

export function normalizeConfig(raw = {}) {
  const c = {
    ...DEFAULTS,
    ...Object.fromEntries(
      Object.entries(raw || {}).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    ),
  };
  const errors = [];
  const regulation = REGULATIONS.includes(c.default_regulation)
    ? c.default_regulation
    : DEFAULTS.default_regulation;

  const cfg = {
    mqtt: {
      url: String(c.mqtt_url || '').trim(),
      username: String(c.mqtt_username || '').trim() || undefined,
      password: c.mqtt_password ? String(c.mqtt_password) : undefined,
      baseTopic: String(c.mqtt_base_topic || 'zigbee2mqtt').replace(/\/+$/, ''),
    },
    defaults: {
      regulation,
      hysteresis: Math.min(
        2,
        Math.max(0.1, toNumber(c.default_hysteresis, DEFAULTS.default_hysteresis)),
      ),
      opening: 100,
      closing: 100,
    },
    forced: {
      highSetpoint:
        c.forced_high_setpoint === 'max' ? null : toNumber(c.forced_high_setpoint, null), // null = maximum de la vanne
    },
    timing: {
      refreshMs:
        Math.max(1, toNumber(c.external_refresh_minutes, DEFAULTS.external_refresh_minutes)) *
        60_000,
      staleMs: Math.max(5, toNumber(c.stale_minutes, DEFAULTS.stale_minutes)) * 60_000,
    },
    autoReporting: c.auto_reporting !== false && c.auto_reporting !== 'false',
    errors,
  };
  if (!cfg.mqtt.url) errors.push('Adresse du broker MQTT manquante.');
  return cfg;
}
