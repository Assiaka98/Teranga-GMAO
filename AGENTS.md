# Directives du projet — Teranga-GMAO & IoT

## Stack & Conventions
- Backend : Node.js + Express + Mongoose (MongoDB).
- Temps réel : WebSockets pour pousser les états machines, alertes et nouveaux ordres de travail (OT).
- Frontend / Mobile-first : HTML5, Tailwind CSS, Chart.js, interfaces légères utilisables sur smartphone.
- Embarqué / Terrain : ESP32, capteurs (SHT31, DS18B20, sondes sol), écran Nextion 2.4" (NX3224T024), Modbus/MQTT.
- Devise locale pour les coûts de maintenance et pièces détachées : FCFA.

## Règles de code
- Toujours valider les entrées et gérer proprement les erreurs HTTP (`400`, `404`, `500`) avec des messages clairs en français.
- Garder les schémas Mongoose modulaires (`models/`) et les routes Express découplées (`routes/`).
- Éviter les dépendances lourdes inutiles : privilégier des solutions simples, maintenables et compatibles avec un déploiement léger (Docker / Raspberry Pi / cloud).
- Lors de la clôture d'un ordre de travail (OT) avec pièces consommées, vérifier la disponibilité du stock avant décrémentation.