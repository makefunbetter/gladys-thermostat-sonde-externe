# Thermostat Sonde Externe

Régulez vos vannes thermostatiques **Sonoff TRVZB** sur la **vraie température de la pièce**, et non sur le capteur de la tête, faussé par la chaleur du radiateur. L'intégration garde l'interface, le planning et les modes du widget Climat de Gladys. Elle ajoute :

- **Sonde de pièce transmise à la vanne** (mode `injectee`) : la vanne régule elle-même, en tout-ou-rien ou en PID, avec la température de votre sonde.
- **Mode consigne forcée** (mode `forcee`) : l'intégration régule avec votre sonde et sa propre hystérésis, et ouvre ou ferme la vanne, comme le mode « target temperature » de Better Thermostat.
- **Arrêt hors-gel** : l'Arrêt du widget Climat met la vanne en `off`, et c'est sa protection hors-gel (`frost_protection_temperature`) qui s'applique.
- **Demande chaudière** : un relais (circulateur, contact de chaudière) passe à ON dès qu'une vanne chauffe, et à OFF dès que plus aucune ne chauffe.
- **Réglages par vanne depuis Gladys** : PID, précision, ouverture et fermeture, sans passer par Zigbee2MQTT.

Vannes supportées : **Sonoff TRVZB** (firmware 1.3.0 ou plus pour la précision, 1.4 ou plus pour le PID).

## 1. Préparer Zigbee2MQTT

Dans l'interface Zigbee2MQTT, onglet **Reporting** de chaque appareil (réveillez l'appareil par un appui sur son bouton avant d'appliquer) :

- **Vanne** : ajoutez `hvacThermostat` / `runningState`, min `0`, max `3600`, changement `0`. Sans ce reporting, la vanne ne signale pas d'elle-même quand elle chauffe (l'intégration l'interroge quand même toutes les 5 min).
- **Sonde** (ex. SNZB-02D) : réglez `msTemperatureMeasurement` / `measuredValue` à min `30`, max `900`, changement `10` (soit 0,1 °C). Par défaut, beaucoup de sondes ne signalent qu'un changement de 1 °C, trop grossier pour réguler.

Dans **Réglages** de la vanne, mettez `frost_protection_temperature` à 7 °C : c'est la température maintenue quand la pièce est à l'Arrêt.

## 2. Configurer l'intégration

**Broker** : recopiez l'URL, l'utilisateur et le mot de passe depuis l'intégration Zigbee2MQTT de Gladys (bloc « Connexion d'outils externes »), en remplaçant `localhost` par l'IP de la machine Gladys, par exemple `mqtt://192.168.1.10:1884`.

**Zones** : une par ligne, ou séparées par `;`, avec les friendly names Zigbee2MQTT :

```
Chambre : TU_CHAMBRE > TRV_CHAMBRE : injectee
Salon   : TU_SALON > TRV_SALON_1, TRV_SALON_2 : injectee
Bureau  : TU_BUREAU > TRV_BUREAU : forcee
```

**Relais chaudière** (facultatif) : friendly name d'un relais Zigbee2MQTT qui accepte `{"state":"ON"}` et `{"state":"OFF"}`.

## 3. Créer les appareils et les zones Climat

Dans l'onglet **Découverte** de l'intégration, créez :

- **Thermostat <zone>** : consigne, température de la pièce, en chauffe ;
- **Vanne <nom>** : en chauffe, sonde externe active, régulation PID, précision (en dixièmes de °C : 4 = 0,4 °C), ouverture max, fermeture ;
- **Demande chaudière**.

Puis, dans Gladys, créez une zone Climat par pièce, de type **« Thermostat réel (l'appareil régule lui-même) »**, sur l'appareil **Thermostat <zone>** (et non sur la vanne). Le planning, la dérogation jusqu'au prochain créneau et l'Arrêt fonctionnent comme d'habitude.

## Fonctionnement

|                              | Mode `injectee`                                                 | Mode `forcee`                                          |
| ---------------------------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| Qui régule                   | La vanne, sur la température de la pièce                        | L'intégration (hystérésis réglable)                    |
| Ce qui est envoyé à la vanne | Consigne + température de la pièce toutes les 5 min             | `heat` + consigne haute pour ouvrir, `off` pour fermer |
| Si Gladys s'arrête           | La vanne repasse seule sur son capteur interne (au bout de 2 h) | La vanne garde son dernier état                        |
| Si la sonde se tait          | Idem, repli de la vanne                                         | Repli : la vanne régule seule à la consigne            |

- **Arrêt** : Gladys envoie la consigne minimale (4 °C). L'intégration met alors les vannes de la zone en `off`.
- **Molette de la vanne** (mode `injectee`) : si quelqu'un change la consigne sur la vanne, elle est reprise pour toute la zone et renvoyée à Gladys.
- **Plusieurs vannes par zone** : elles reçoivent la même température et la même consigne. Chacune garde ses propres réglages. Évitez de mélanger PID et tout-ou-rien dans une même zone.
- **En PID**, la vanne n'accepte ni l'ouverture, ni la fermeture, ni la précision : ces réglages sont conservés et appliqués quand le PID est désactivé.
- **Fermeture** : laissez 100 %. En dessous, la vanne laisse passer de l'eau même fermée, et la pièce chauffe dès que le circulateur tourne pour une autre pièce.
- **Demande chaudière** : une vanne muette depuis plus de 20 min est ignorée. Une vanne en hors-gel qui s'ouvre déclenche bien la chaudière.

## Dépannage

Onglet Configuration → **Logs** : l'intégration signale les vannes ou sondes introuvables dans Zigbee2MQTT, les modèles non supportés, les vannes muettes et chaque changement de la demande chaudière.
