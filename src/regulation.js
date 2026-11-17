// Fonctions de décision pures (sans entrée/sortie), testées unitairement.

/**
 * Régulation du mode « consigne forcée », même convention que la TRVZB :
 * la vanne se ferme quand la pièce atteint la consigne,
 * et se rouvre quand elle descend à (consigne − hystérésis).
 * Entre les deux, on garde l'état précédent.
 */
export function forcedDecision({ heating, temp, setpoint, hysteresis }) {
  if (typeof temp !== 'number' || typeof setpoint !== 'number') return false;
  if (temp >= setpoint) return false;
  if (temp <= setpoint - hysteresis + 1e-9) return true;
  return Boolean(heating);
}

/**
 * Demande chaudière : au moins une vanne vivante est en chauffe.
 * Une vanne muette depuis plus de staleMs est ignorée.
 */
export function boilerDemand(valves, now, staleMs) {
  return valves.some((v) => v.heating && v.lastSeen && now - v.lastSeen < staleMs);
}
