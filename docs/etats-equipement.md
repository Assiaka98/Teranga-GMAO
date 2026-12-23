# Documentation — Machine à États Équipement, Endpoints API, Payloads FCFA et Tests

Projet : **Teranga-GMAO** — Branche `feat/gmao-v1-socle`
Dernière mise à jour : après correctif de race condition sur `PATCH /api/gmao/ordres-travail/:id/prendre-en-charge`

---

## 1. Matrice d'États — 7 Transitions de la Machine à États Équipement

Les 4 statuts possibles d'un équipement sont : `operationnel`, `en_panne`, `en_maintenance`, `arret`.

Le guard `Equipement.peutPasserEn(statutActuel, nouveauStatut, contexte)` est la **single source of truth** (déclarée dans `models/Equipement.js`, réutilisée par toutes les routes). Trois contextes métier légitimes permettent des exceptions à la règle par défaut :

| Contexte | Transition autorisée par le contexte |
|----------|--------------------------------------|
| `ot_creation_curatif` | `operationnel → en_panne` |
| `ot_prise_en_charge` | `en_panne → en_maintenance` |
| `ot_cloture` | `en_maintenance → operationnel` (et `en_panne → operationnel` dans le mock de test) |

### Matrice complète des 7 transitions

| # | Transition | Endpoint déclencheur | HTTP succès | HTTP refus | Message d'erreur (français) | Contexte métier |
|---|------------|----------------------|-------------|------------|------------------------------|-----------------|
| 1 | `operationnel → en_panne` | `POST /api/gmao/ordres-travail` (type `curatif`) | `201` | `409` | `Transition de statut non autorisée : <motif>` | `ot_creation_curatif` |
| 2 | `en_panne → en_maintenance` | `PATCH /api/gmao/ordres-travail/:id/prendre-en-charge` | `200` | `409` / `400` | `Transition de statut non autorisée : <motif>` / `Cet ordre de travail est déjà en cours.` | `ot_prise_en_charge` |
| 3 | `en_maintenance → operationnel` | `POST /api/gmao/ordres-travail/:id/cloturer` | `200` | `409` / `400` / `404` | `Transition de statut non autorisée : <motif>` / `Cet ordre de travail est déjà clos.` / `Ordre de travail introuvable.` | `ot_cloture` |
| 4 | `operationnel → arret` | `PATCH /api/gmao/equipements/:id/statut` | `200` | `409` / `404` / `400` | `Transition de statut non autorisée : <motif>` / `Équipement introuvable.` / `Statut manquant ou invalide.` | Aucun (direct) |
| 5 | `arret → operationnel` | `PATCH /api/gmao/equipements/:id/statut` | `200` | `409` (OT bloquant) / `404` | `Impossible de remettre en service : un ordre de travail curatif est ouvert ou en cours sur cet équipement.` | Aucun (guard OT bloquant) |
| 6 | `en_panne → operationnel` (interdit) | `PATCH /api/gmao/equipements/:id/statut` | — | `409` | `Transition de statut non autorisée : Un équipement en panne ne peut pas repasser directement opérationnel. Clôturer l'ordre de travail en cours.` | Refusé — doit passer par `ot_prise_en_charge` puis `ot_cloture` |
| 7 | `en_maintenance → en_panne` (interdit) | `PATCH /api/gmao/equipements/:id/statut` | — | `409` | `Transition de statut non autorisée : Un équipement en maintenance ne peut pas repasser en panne. Clôturer l'ordre de travail en cours.` | Refusé — doit passer par `ot_cloture` |

### Règles complémentaires du guard

- **Idempotence de statut** : si `nouveauStatut === statutActuel`, la transition est autorisée sans modification (retour 200, broadcast `EQUIPEMENT_MISE_A_JOUR`).
- **Guard `arret → operationnel`** : en plus de `peutPasserEn`, la route vérifie qu'aucun OT `curatif` avec statut `ouvert` ou `en_cours` n'existe sur l'équipement (sinon 409).
- **`PATCH /telemetrie`** : applique le même guard `peutPasserEn` (sans contexte métier) pour empêcher le contournement via la télémétrie (ex: `operationnel → en_panne` refusé en 409).

---

## 2. Endpoints API Documentés

### 2.1 `PATCH /api/gmao/equipements/:id/statut`

**But** : Changement de statut d'équipement gardé par la machine à États.

**Body** : `{ "statut": "operationnel" \| "en_panne" \| "en_maintenance" \| "arret" }`

| Étape | Logique |
|-------|---------|
| 1 | Validation : `statut` requis et dans l'enum (sinon 400 `Statut manquant ou invalide.`) |
| 2 | `Equipement.findById(id)` (sinon 404 `Équipement introuvable.`) |
| 3 | Idempotence : si même statut → broadcast `EQUIPEMENT_MISE_A_JOUR` + retour 200 sans modification |
| 4 | `Equipement.peutPasserEn(actuel, cible)` → si refusé, 409 `Transition de statut non autorisée : <motif>` |
| 5 | Si `cible === operationnel` et `actuel === arret` : vérification OT curatif bloquant → 409 si trouvé |
| 6 | Sauvegarde + broadcast `EQUIPEMENT_MISE_A_JOUR` |
| 7 | Retour 200 avec l'équipement mis à jour |

**Broadcast** : `{ type: 'EQUIPEMENT_MISE_A_JOUR', equipement }`

---

### 2.2 `PATCH /api/gmao/equipements/:id/telemetrie`

**But** : Mise à jour des données télémétriques (`heuresFonctionnement`, éventuellement `statut`) avec auto-génération d'OT préventif.

**Body** : `{ "heuresFonctionnement": number, "statut?": string }`

| Étape | Logique |
|-------|---------|
| 1 | `Equipement.findById(id)` (sinon 404 `Équipement introuvable.`) |
| 2 | Si `statut` présent et différent : guard `peutPasserEn(actuel, cible)` (sans contexte) → 409 si refusé |
| 3 | Guard `arret → operationnel` avec vérification OT bloquant → 409 si OT curatif ouvert/en_cours |
| 4 | Idempotence : rien à mettre à jour → broadcast + retour 200 |
| 5 | `Object.assign` + `save()` |
| 6 | **Auto-OT préventif** : si `seuilMaintenanceHeures` défini et `(heuresFonctionnement - derniereMaintenanceHeures) >= seuilMaintenanceHeures`, et qu'aucun OT préventif ouvert n'existe → création OT `preventif` + broadcast `OT_PREVENTIF_GENERE` |
| 7 | Broadcast `EQUIPEMENT_MISE_A_JOUR` + retour 200 |

**Broadcasts** : `EQUIPEMENT_MISE_A_JOUR`, `OT_PREVENTIF_GENERE` (si applicable)

---

### 2.3 `POST /api/gmao/ordres-travail`

**But** : Création d'un ordre de travail (curatif, préventif ou conditionnel IoT).

**Body** : `{ equipement, type, symptome?, priorite?, piecesUtilisees?, clientRequestId? }`

**Headers** : `Idempotency-Key` (ou `clientRequestId` dans le corps)

| Étape | Logique |
|-------|---------|
| 1 | Clé d'idempotence = `Idempotency-Key` header ou `clientRequestId` body |
| 2 | Si clé présente : `OrdreTravail.findOne({ clientRequestId: cle })` → si existe, retour 200 `{ rejoue: true, message: 'Ordre de travail déjà existant (idempotence).' }` |
| 3 | `new OrdreTravail(...)` + `save()` (le `pre('save')` génère `numeroOT` au format `OT-YYYY-XXXX` et recalcule `coutTotalPiecesFCFA`) |
| 4 | Si `type === 'curatif'` : `Equipement.peutPasserEn(eq.statut, 'en_panne', 'ot_creation_curatif')` → si refusé, 409. Puis `eq.statut = 'en_panne'` + `save()` + broadcast `EQUIPEMENT_MISE_A_JOUR` |
| 5 | Re-fetch avec `populate` (équipement + pièces) |
| 6 | Broadcast `OT_CREE` + `EQUIPEMENT_MISE_A_JOUR` |
| 7 | Retour 201 avec l'OT complet |

**Broadcasts** : `OT_CREE`, `EQUIPEMENT_MISE_A_JOUR`

**Payload FCFA** : `coutUnitaireSnapshot` figé sur chaque entrée de `piecesUtilisees` ; `coutTotalPiecesFCFA` recalculé dans `pre('save')`.

---

### 2.4 `PATCH /api/gmao/ordres-travail/:id/prendre-en-charge`

**But** : Prise en charge d'un OT ouvert (passage en cours + équipement en maintenance).

**Correction race condition** : le guard `peutPasserEn` est validé **avant** toute mutation de l'OT et de l'équipement (cohérence d'état OT / équipement).

| Étape | Logique |
|-------|---------|
| 1 | `OrdreTravail.findById(id)` (sinon 404 `Ordre de travail introuvable.`) |
| 2 | Si `statut === 'clos'` → 400 `Cet ordre de travail est déjà clos.` |
| 3 | Si `statut === 'en_cours'` → 400 `Cet ordre de travail est déjà en cours.` |
| 4 | `Equipement.findById(ot.equipement)` (sinon 404 `Équipement introuvable.`) |
| 5 | **Guard** : `Equipement.peutPasserEn(equipement.statut, 'en_maintenance', 'ot_prise_en_charge')` → si refusé, 409 `Transition de statut non autorisée : <motif>` |
| 6 | `ot.statut = 'en_cours'` + `ot.save()` |
| 7 | `equipement.statut = 'en_maintenance'` + `equipement.save()` |
| 8 | Broadcast `EQUIPEMENT_MISE_A_JOUR` |
| 9 | Re-fetch OT avec `populate` |
| 10 | Broadcast `OT_PRISE_EN_CHARGE` |
| 11 | Retour 200 `{ message: 'Ordre de travail pris en charge.', ordreTravail }` |

**Broadcasts** : `EQUIPEMENT_MISE_A_JOUR`, `OT_PRISE_EN_CHARGE`

**Contexte métier** : `ot_prise_en_charge`

---

### 2.5 `POST /api/gmao/ordres-travail/:id/cloturer`

**But** : Clôture d'un OT avec consommation de pièces, transaction MongoDB, mise à jour stock et équipement.

**Body** : `{ actionsRealisees, technicien }`

**Headers** : `Idempotency-Key` (ou `clientRequestId` dans le corps)

| Étape | Logique |
|-------|---------|
| 1 | `mongoose.startSession()` + `startTransaction()` |
| 2 | `OrdreTravail.findById(id).session(session)` (sinon 404 + abort) |
| 3 | Clé d'idempotence cloture = `Idempotency-Key` header ou `clientRequestId` body |
| 4 | Si clé ET OT déjà clos avec même clé → rejetu silencieux 200 `{ rejoue: true }` + abort (pas de broadcast, pas de nouveau MouvementStock) |
| 5 | Si OT déjà clos (clé différente ou absente) → 400 `Cet ordre de travail est déjà clos.` + abort |
| 6 | Pour chaque `piece` dans `ot.piecesUtilisees` : `PieceStock.findById`.piece` (sinon 400) ; vérif `quantiteStock >= quantite` (sinon 400 `Stock insuffisant pour X (disponible: Y, demandé: Z).`) ; décrémenter `quantiteStock` + `save({ session })` ; créer `MouvementStock` (type `sortie_ot`, `coutUnitaireSnapshotFCFA` = snapshot de la pièce OT) + `save({ session })` |
| 7 | Recalcul `ot.coutTotalPiecesFCFA = sum(quantite * coutUnitaireSnapshot)` |
| 8 | `ot.statut = 'clos'`, `ot.dateCloture = new Date()`, `ot.actionsRealisees`, `ot.technicien`, `ot.idempotencyKeyCloture` + `ot.save({ session })` |
| 9 | `Equipement.findById(ot.equipement).session(session)` : guard `peutPasserEn(eq.statut, 'operationnel', 'ot_cloture')` → 409 + abort si refusé. Puis `eq.statut = 'operationnel'`. Si `ot.type === 'preventif'` : `eq.derniereMaintenanceHeures = eq.heuresFonctionnement`. `eq.save({ session })` + broadcast `EQUIPEMENT_MISE_A_JOUR` |
| 10 | `session.commitTransaction()` |
| 11 | Re-fetch OT avec `populate` |
| 12 | Broadcast `OT_CLOTURE` |
| 13 | Retour 200 `{ message: 'Ordre de travail clôturé avec succès.', ordreTravail }` |

**En cas d'erreur** : `session.abortTransaction()` + 500 `Erreur lors de la clôture de l'ordre de travail.`

**Broadcasts** : `EQUIPEMENT_MISE_A_JOUR`, `OT_CLOTURE`

**Contexte métier** : `ot_cloture`

**Transaction** : MongoDB (requiert un réplica set ou MongoDB local récent ; en production via MongoDB Atlas `mongodb+srv`).

---

## 3. Payloads FCFA (Devise : FCFA)

### 3.1 `coutUnitaireSnapshot` (OrdreTravail.piecesUtilisees[].coutUnitaireSnapshot)

- **Définition** : Prix unitaire figé au moment où la pièce est ajoutée à l'OT.
- **Propriété** : Peut différer du `PieceStock.coutUnitaireFCFA` actuel (prix du jour).
- **Usage** : Servi de base de calcul pour `coutTotalPiecesFCFA` et pour `MouvementStock.coutUnitaireSnapshotFCFA`.
- **Endpoint** : Figé lors de `POST /api/gmao/ordres-travail` (création OT avec pièces).

### 3.2 `coutTotalPiecesFCFA` (OrdreTravail.coutTotalPiecesFCFA)

- **Définition** : Coût total des pièces consommées sur l'OT, en FCFA.
- **Calcul** : `piecesUtilisees.reduce((total, p) => total + (p.quantite * p.coutUnitaireSnapshot), 0)`
- **Recalculé dans** :
  1. `OrdreTravail.schema.pre('save')` — à chaque sauvegarde si des pièces sont renseignées.
  2. `POST /api/gmao/ordres-travail/:id/cloturer` — explicitement avant `ot.save({ session })`.
- **Valeur par défaut** : `0`.

### 3.3 `MouvementStock.coutUnitaireSnapshotFCFA`

- **Définition** : Journal de sortie de stock. Capture le coût unitaire au moment du mouvement.
- **Valeur** : Copiée depuis `utilisation.coutUnitaireSnapshot` de l'OT clôturé.
- **Endpoint** : Créé lors de `POST /api/gmao/ordres-travail/:id/cloturer` (une entrée par pièce consommée, type `sortie_ot`).
- **Champ associé** : `idempotencyKey` (évite les doublons en cas de rejeu).

### 3.4 `derniereMaintenanceHeures` (Equipement.derniereMaintenanceHeures)

- **Définition** : Dernier relevé d'heures de fonctionnement au moment de la dernière maintenance préventive.
- **Mise à jour** : **Uniquement** si l'OT clôturé est de type `preventif` (dans `POST /api/gmao/ordres-travail/:id/cloturer`).
- **Valeur** : `equipement.heuresFonctionnement` au moment de la clôture.
- **Usage** : Alimente le virtuel `necessiteMaintenance` (`heuresFonctionnement - derniereMaintenanceHeures >= seuilMaintenanceHeures`).

---

## 4. Commandes de Test

### 4.1 Exécution de la suite de tests

```bash
# Tous les tests (48 attendus, 0 échec)
npm test

# Vérification syntaxique de tous les fichiers JS de production
for f in index.js routes/gmao.routes.js models/Equipement.js models/OrdreTravail.js models/MouvementStock.js models/PieceStock.js models/Utilisateur.js config/db.js middleware/auth.js; do node --check "$f" && echo "OK: $f"; done
```

Résultat attendu :
```
Tests: 48 passed, 48 total
Test Suites: 6 passed, 6 total
```

### 4.2 Exemples `curl` par transition

Serveur attendu sur `http://localhost:4000` (`npm run dev` ou `npm start`).

#### Transition 1 — `operationnel → en_panne` (création OT curatif)

```bash
curl -X POST http://localhost:4000/api/gmao/ordres-travail \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: cle-cur-001" \
  -d '{
    "equipement": "<ID_EQUIPEMENT>",
    "type": "curatif",
    "symptome": "Moteur en panne",
    "clientRequestId": "cle-cur-001"
  }'
```
- Succès : `201` + broadcast `OT_CREE` + `EQUIPEMENT_MISE_A_JOUR`, équipement passé en `en_panne`.
- Refus : `409` si l'équipement n'est pas `operationnel` (guard `ot_creation_curatif`).

#### Transition 2 — `en_panne → en_maintenance` (prise en charge)

```bash
curl -X PATCH http://localhost:4000/api/gmao/ordres-travail/<ID_OT>/prendre-en-charge \
  -H "Content-Type: application/json"
```
- Succès : `200` + broadcast `OT_PRISE_EN_CHARGE` + `EQUIPEMENT_MISE_A_JOUR`, OT passé en `en_cours`, équipement en `en_maintenance`.
- Refus 400 : `Cet ordre de travail est déjà en cours.` ou `Cet ordre de travail est déjà clos.`
- Refus 409 : `Transition de statut non autorisée : ...` si l'équipement n'est pas en `en_panne`.

#### Transition 3 — `en_maintenance → operationnel` (clôture OT)

```bash
curl -X POST http://localhost:4000/api/gmao/ordres-travail/<ID_OT>/cloturer \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: cle-cloture-001" \
  -d '{
    "actionsRealisees": "Remplacement roulement défectueux et graissage",
    "technicien": "Jean Dupont"
  }'
```
- Succès : `200` + broadcast `OT_CLOTURE` + `EQUIPEMENT_MISE_A_JOUR`, OT clos, équipement en `operationnel`, stock décrémenté, `MouvementStock` créé.
- Refus 400 : `Cet ordre de travail est déjà clos.` / `Stock insuffisant pour X (disponible: Y, demandé: Z).` / `Pièce introuvable : <id>`
- Refus 404 : `Ordre de travail introuvable.`
- Refus 409 : `Transition de statut non autorisée : ...` si l'équipement n'est pas en `en_maintenance`.

#### Transition 4 — `operationnel → arret` (changement de statut)

```bash
curl -X PATCH http://localhost:4000/api/gmao/equipements/<ID_EQUIPEMENT>/statut \
  -H "Content-Type: application/json" \
  -d '{"statut": "arret"}'
```
- Succès : `200` + broadcast `EQUIPEMENT_MISE_A_JOUR`.
- Refus 400 : `Statut manquant ou invalide.`
- Refus 404 : `Équipement introuvable.`

#### Transition 5 — `arret → operationnel` (remise en service, avec guard OT bloquant)

```bash
curl -X PATCH http://localhost:4000/api/gmao/equipements/<ID_EQUIPEMENT>/statut \
  -H "Content-Type: application/json" \
  -d '{"statut": "operationnel"}'
```
- Succès : `200` si aucun OT curatif ouvert/en_cours sur l'équipement.
- Refus 409 : `Impossible de remettre en service : un ordre de travail curatif est ouvert ou en cours sur cet équipement.`

#### Refus 409 — tentative interdite `en_panne → operationnel` direct

```bash
curl -X PATCH http://localhost:4000/api/gmao/equipements/<ID_EQUIPEMENT>/statut \
  -H "Content-Type: application/json" \
  -d '{"statut": "operationnel"}'
```
- Refus 409 : `Transition de statut non autorisée : Un équipement en panne ne peut pas repasser directement opérationnel. Clôturer l'ordre de travail en cours.`

#### Refus 409 — tentative interdite via télémétrie `operationnel → en_panne`

```bash
curl -X PATCH http://localhost:4000/api/gmao/equipements/<ID_EQUIPEMENT>/telemetrie \
  -H "Content-Type: application/json" \
  -d '{"statut": "en_panne", "heuresFonctionnement": 1200}'
```
- Refus 409 : `Transition de statut non autorisée : ...` (gardes actifs sur `/telemetrie` également).

---

## 5. Événements WebSocket (ws)

| Type d'événement | Émis par | Payload principal | Consommateur |
|------------------|----------|-------------------|--------------|
| `EQUIPEMENT_CREE` | `POST /equipements` | `{ equipement } | Frontend (recharge liste équipements) |
| `EQUIPEMENT_MISE_A_JOUR` | `PATCH /equipements/:id/statut`, `/telemetrie`, `POST /ordres-travail` (curatif), `PATCH /prendre-en-charge`, `POST /cloturer` | `{ equipement } | Frontend (recharge liste équipements) |
| `OT_CREE` | `POST /ordres-travail` | `{ ordreTravail } | Frontend (recharge liste OT) |
| `OT_PRISE_EN_CHARGE` | `PATCH /ordres-travail/:id/prendre-en-charge` | `{ ordreTravail } | Frontend (recharge liste OT) |
| `OT_CLOTURE` | `POST /ordres-travail/:id/cloturer` | `{ ordreTravail } | Frontend (recharge OT, équipements, pièces) |
| `OT_PREVENTIF_GENERE` | `PATCH /equipements/:id/telemetrie` | `{ ordreTravail } | Frontend (recharge liste OT) |
| `PIECE_CREE` | `POST /pieces` | `{ piece } | Frontend (recharge liste pièces) |

Le serveur WebSocket est sur le même port HTTP (`4000` par défaut). Tous les clients connectés reçoivent les broadcasts.

---

## 6. Variables d'Environnement

| Variable | Description | Défaut / Exemple |
|----------|-------------|------------------|
| `PORT` | Port HTTP/WebSocket du serveur | `4000` |
| `MONGODB_URI` | URI de connexion MongoDB (réplica set ou Atlas `mongodb+srv` requis pour les transactions) | — |

---

## 7. Fichiers de Production Concernés

| Fichier | Rôle |
|---------|------|
| `models/Equipement.js | Schéma équipement, guard `peutPasserEn`, `CONTEXTES_LEGITIMES`, `REGLES_TRANSITION`, statique `calculerHistorique` |
| `models/OrdreTravail.js | Schéma OT, `coutUnitaireSnapshot`, `coutTotalPiecesFCFA`, `clientRequestId` (unique+sparse), `idempotencyKeyCloture`, `pre('save')` (numeroOT + recalcul coût) |
| `models/MouvementStock.js | Schéma mouvement stock, `coutUnitaireSnapshotFCFA`, `idempotencyKey` |
| `models/PieceStock.js | Schéma pièce de stock, `quantiteStock`, `coutUnitaireFCFA` |
| `routes/gmao.routes.js | Tous les endpoints `/api/gmao` documentés ci-dessus |
| `index.js | Serveur Express + WebSocketServer, fonction `broadcast`, santé `/api/health` |

---

## 8. Critères d'Acceptation — Verdict

| Critère | Statut |
|---------|--------|
| 48 tests passés, 0 échec (`npm test`) | ✅ Vérifié |
| `node --check` sans erreur sur tous les fichiers JS | ✅ Vérifié |
| Matrice d'états avec les 7 transitions | ✅ Documentée |
| Endpoints API avec guards, codes HTTP, broadcasts | ✅ Documentés |
| Payloads FCFA (`coutUnitaireSnapshot`, `coutTotalPiecesFCFA`, `MouvementStock.coutUnitaireSnapshotFCFA`, `derniereMaintenanceHeures`) | ✅ Documentés |
| Messages d'erreur en français | ✅ Documentés |
| Correction race condition `prendre-en-charge` (guard avant mutation) | ✅ Documentée |

**Verdict : DOC À JOUR** — La documentation est fidèle à l'implémentation actuelle sur la branche `feat/gmao-v1-socle`.
