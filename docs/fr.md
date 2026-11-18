# Thermostat Sonde Externe

**Compatible avec le thermostat de Gladys** (widget Climat, plannings, modes et dérogations).

Régulez vos vannes thermostatiques **Sonoff TRVZB** sur la **vraie température de la pièce**, et non sur le capteur de la tête, faussé par la chaleur du radiateur. Rien à saisir : les vannes, sondes et relais sont trouvés dans Zigbee2MQTT, et les zones de chauffage suivent vos pièces Gladys.

- **Un thermostat par pièce**, avec une ou plusieurs vannes et une ou plusieurs sondes (moyenne).
- **Trois régulations au choix** pour chaque pièce : la vanne régule en tout-ou-rien ou en PID avec la température de la pièce, ou Gladys régule et ouvre/ferme la vanne (« consigne forcée », comme Better Thermostat).
- **Vrai Arrêt** : la vanne passe en `off` et sa protection hors-gel s'applique.
- **Demande chaudière** : un relais (circulateur, contact de chaudière) passe à ON dès qu'une vanne de son circuit chauffe. **Plusieurs circuits** possibles (par exemple salle de bain et chambres), modules multi-voies compris.

Vannes supportées : **Sonoff TRVZB** (firmware 1.3.0 ou plus pour l'hystérésis, 1.4 ou plus pour le PID).

## 1. Préparer Zigbee2MQTT

**Automatique** : avec l'option « Régler les rapports Zigbee automatiquement » (activée par défaut), l'intégration règle elle-même les rapports Zigbee des vannes et sondes que vous ajoutez dans Gladys. Les appareils sur pile sont réglés à leur prochain réveil (quelques minutes à une heure) ; le résultat apparaît dans l'onglet **Journaux**.

- **Vanne** : `hvacThermostat` / `runningState`, min `0`, max `3600`, changement `0`, pour qu'elle signale d'elle-même quand elle chauffe (l'intégration l'interroge aussi toutes les 5 min).
- **Sonde** (ex. SNZB-02D) : `msTemperatureMeasurement` / `measuredValue`, min `30`, max `900`, changement `10` (0,1 °C). Par défaut, beaucoup de sondes ne signalent qu'un changement de 1 °C, trop grossier pour réguler. L'humidité n'est pas modifiée.

Un réglage déjà aussi réactif n'est pas touché. Si l'option est désactivée, ou si un appareil refuse (les journaux le disent), faites le même réglage à la main dans l'interface Zigbee2MQTT, onglet **Rapports** (« Reporting » en anglais) de l'appareil — pas dans « Paramètres (spécifiques) » —, après l'avoir réveillé par un appui sur son bouton.

Dans **Réglages** de chaque vanne, mettez `frost_protection_temperature` à 7 °C : c'est la température maintenue quand la pièce est à l'Arrêt.

## 2. Configurer l'intégration

Recopiez l'URL, l'utilisateur et le mot de passe du broker depuis l'intégration Zigbee2MQTT de Gladys (bloc « Connexion d'outils externes »), en remplaçant `localhost` par l'IP de la machine Gladys, par exemple `mqtt://192.168.1.10:1884`. Choisissez la régulation et l'hystérésis par défaut des nouvelles pièces.

Au démarrage, l'onglet **Journaux** liste les vannes, sondes et sorties trouvées dans Zigbee2MQTT.

## 3. Ajouter les appareils dans leur pièce

Onglet **Découverte** de l'intégration :

1. **Vannes** (« Vanne … ») et **sondes** (« Sonde … ») : ajoutez-les en choisissant **leur pièce**. Deux vannes et une sonde dans le salon forment une seule zone.
2. **Sortie** du relais qui commande la chaudière ou le circulateur (par exemple « Sortie CTRL_CIRCULATEUR – voie 1 ») : ajoutez-la, dans la pièce de votre choix.
3. Chaque pièce qui contient une vanne fait apparaître un **« Thermostat <pièce> »** : ajoutez-le.

## 4. Créer la zone Climat

Dans Gladys, zone Climat de type **« Thermostat réel (l'appareil régule lui-même) »** :

- **Consigne** : _Thermostat <pièce> - Consigne_
- **État de fonctionnement** : _Thermostat <pièce> - En chauffe_
- **Mode de fonctionnement** : _Thermostat <pièce> - Mode_ (indispensable pour le vrai Arrêt)
- **Capteur de température** : _Thermostat <pièce> - Température pièce_
- **Alimentation** : laissez vide.

Planning, dérogation jusqu'au prochain créneau et Arrêt fonctionnent ensuite comme d'habitude.

## Réglages dans Gladys

Sur **Thermostat <pièce>** :

- **Régulation** : _Vanne – tout-ou-rien_, _Vanne – PID_ ou _Gladys – consigne forcée_.
- **Hystérésis** (liste en °C : 0,2 à 1 °C, plus 1,5 et 2 °C) : la vanne se ferme à la consigne et se rouvre à consigne moins l'hystérésis. Ignorée en PID ; arrondie au pas de 0,2 °C quand c'est la vanne qui régule.
- **Circuit chaudière** : la sortie à allumer quand cette pièce chauffe. Avec une seule sortie, elle est choisie d'office.

Les **vannes** et les **sondes** remontent leur **niveau de batterie** (alerte dans les journaux sous 20 %).

Sur **Vanne …** : **Sécurité enfant** (bloque la molette de la vanne ; tant que vous ne l'avez pas réglée dans Gladys, l'intégration n'y touche pas), **Ouverture max** (pour équilibrer un radiateur trop puissant) et **Fermeture** (laissez 100 % : en dessous, la vanne laisse passer de l'eau même fermée). Ignorées en PID.

## Fonctionnement

|                     | Vanne (tout-ou-rien ou PID)                                                                            | Gladys – consigne forcée                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Qui régule          | La vanne, sur la température de la pièce                                                               | L'intégration                                                                                                                            |
| Envoyé à la vanne   | Consigne + température de la pièce toutes les 5 min                                                    | Température de la pièce + consigne maximale de la vanne pour l'ouvrir, consigne minimale pour la rendre inactive (elle reste en chauffe) |
| Si Gladys s'arrête  | La vanne repasse seule sur son capteur interne (au bout de 2 h)                                        | La vanne garde sa dernière consigne, puis repasse sur son capteur interne au bout de 2 h                                                 |
| Si la sonde se tait | L'intégration cesse d'injecter (sonde muette) ; la vanne repasse sur son capteur interne 2 h plus tard | Repli immédiat dès que la sonde est muette : la vanne régule seule à la consigne                                                         |

- **Molette de la vanne** : si quelqu'un change la consigne sur une vanne, elle est reprise pour toute la pièce et renvoyée à Gladys.
- **Demande chaudière** : une vanne muette depuis plus de 20 min est ignorée ; une vanne qui s'ouvre pour le hors-gel déclenche bien la chaudière. La sortie est resynchronisée toutes les 5 min.
- **Sonde muette** : une sonde est considérée muette quand elle n'a rien envoyé pendant **deux fois son intervalle de rapport** lu dans Zigbee2MQTT (30 min pour une sonde réglée à 15 min, 2 h au réglage d'usine d'une heure), jamais moins que le réglage « Ignorer une vanne ou sonde muette après ». Le seuil suit automatiquement les changements de rapport. Les journaux signalent la sonde muette, puis son retour.
- **Pièce sans sonde** : les vannes utilisent leur capteur intégré.

## Dépannage

Onglet **Journaux** : appareils trouvés dans Zigbee2MQTT, appareils sans pièce ou disparus, pièces sans sonde, vannes muettes, chaque changement de demande chaudière et chaque consigne reçue.
