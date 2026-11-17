import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forcedDecision, boilerDemand } from '../src/regulation.js';

test('mode forcé : ferme à la consigne, rouvre à consigne − hystérésis', () => {
  const h = 0.3;
  assert.equal(forcedDecision({ heating: false, temp: 19.8, setpoint: 20, hysteresis: h }), false); // dans la bande, reste fermé
  assert.equal(forcedDecision({ heating: false, temp: 19.7, setpoint: 20, hysteresis: h }), true); // 20 − 0,3
  assert.equal(forcedDecision({ heating: true, temp: 19.9, setpoint: 20, hysteresis: h }), true); // dans la bande, reste ouvert
  assert.equal(forcedDecision({ heating: true, temp: 20, setpoint: 20, hysteresis: h }), false);
  assert.equal(forcedDecision({ heating: true, temp: null, setpoint: 20, hysteresis: h }), false);
});

test('chaudière : une vanne vivante en chauffe suffit, les vannes muettes sont ignorées', () => {
  const now = 1_000_000;
  const stale = 20 * 60_000;
  assert.equal(
    boilerDemand(
      [
        { heating: false, lastSeen: now },
        { heating: true, lastSeen: now - 1000 },
      ],
      now,
      stale,
    ),
    true,
  );
  assert.equal(boilerDemand([{ heating: true, lastSeen: now - stale - 1 }], now, stale), false);
  assert.equal(boilerDemand([], now, stale), false);
});
