// -----------------------------------------------------------------------------
// Point d'entrée de l'intégration « Thermostat Sonde Externe ».
// Toute la mécanique est dans src/app.js (testée avec le faux Gladys du SDK),
// la logique de régulation dans src/controller.js.
// -----------------------------------------------------------------------------

import * as sdk from '@gladysassistant/integration-sdk';
import { createApp } from './src/app.js';

const { GladysIntegration, logger } = sdk;
const gladys = new GladysIntegration();
const app = createApp(gladys, {
  sdk,
  logger,
  stateFile: process.env.STATE_FILE || '/data/state.json',
});

// --- Arrêt propre (SIGTERM/SIGINT, géré par le SDK) --------------------------
gladys.handleShutdown((signal) => {
  logger.info(`Signal ${signal} : arrêt`);
  return app.stop();
});

logger.info('Démarrage de Thermostat Sonde Externe…');
gladys.connect().catch((err) => {
  logger.error('Connexion initiale impossible', err);
  process.exit(1);
});
