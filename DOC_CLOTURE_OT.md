# Documentation — Clôture d'un Ordre de Travail (OT) avec consommation de pièces

## Vue d'ensemble

La clôture d'un OT permet de :
1. Vérifier la disponibilité du stock pour chaque pièce consommée
2. Décrémenter `quantiteStock` sur `PieceStock`
3. Calculer `coutTotalPiecesFCFA` à partir de `coutUnitaireSnapshot` (prix figé à l'intervention)
4. Remettre l'équipement en statut `operationnel`
5. Persister `actionsRealisees` et `technicien`
6. Diffuser un événement WebSocket `OT_CLOTURE` à tous les clients connectés

Toutes ces opérations sont atomiques (transaction Mongoose) : en cas d'échec (stock insuffisant, pièce introuvable, erreur base), tout est rollbacké.

---

## Route API

### `POST /api/gmao/ordres-travail/:id/cloturer`

**Headers** : `Content-Type: application/json`

**Body** :
```json
{
  "actionsRealisees": "Remplacement roulement défectueux et graissage",
  "technicien": "Jean Dupont"
}
```

**Réponse succès (200)** :
```json
{
  "message": "Ordre de travail clôturé avec succès.",
  "ordreTravail": {
    "_id": "...",
    "numeroOT": "OT-2026-0004",
    "statut": "clos",
    "dateCloture": "2026-12-17T17:36:46.827Z",
    "coutTotalPiecesFCFA": 15000,
    "actionsRealisees": "Remplacement roulement défectueux et graissage",
    "technicien": "Jean Dupont",
    "equipement": { "statut": "operationnel", ... },
    "piecesUtilisees": [
      { "piece": { "reference": "ROULEMENT-01", ... }, "quantite": 3, "coutUnitaireSnapshot": 5000 }
    ]
  }
}
```

**Codes d'erreur** :

| Code | Situation | Message |
|------|-----------|---------|
| 404 | OT introuvable | `Ordre de travail introuvable.` |
| 400 | OT déjà clos | `Cet ordre de travail est déjà clos.` |
| 400 | Stock insuffisant | `Stock insuffisant pour <ref> (disponible: X, demandé: Y).` |
| 400 | Pièce de l'OT introuvable | `Pièce introuvable : <id>` |
| 500 | Erreur serveur | `Erreur lors de la clôture de l'ordre de travail.` |

---

## Logique métier détaillée

### 1. Vérification et décrémentation de stock

Pour chaque pièce dans `ot.piecesUtilisees` :
- La pièce est recherchée par `_id`
- Si `piece.quantiteStock < utilisation.quantite` → erreur 400, `abortTransaction`, aucun stock n'est modifié
- Sinon : `piece.quantiteStock -= utilisation.quantite`, puis `piece.save({ session })`

### 2. Calcul du coût total

```js
ot.coutTotalPiecesFCFA = ot.piecesUtilisees.reduce(
  (total, p) => total + (p.quantite * p.coutUnitaireSnapshot),
  0
);
```

Le `coutUnitaireSnapshot` est le prix figé au moment où la pièce a été ajoutée à l'OT (diffère potentiellement de `PieceStock.coutUnitaireFCFA` actuel).

### 3. Clôture de l'OT

- `ot.statut = 'clos'`
- `ot.dateCloture = new Date()`
- `ot.actionsRealisees = req.body.actionsRealisees`
- `ot.technicien = req.body.technicien`
- `ot.save({ session })`

### 4. Remise de l'équipement en opérationnel

- `equipement.statut = 'operationnel'`
- Si le OT est de type `preventif` : `equipement.derniereMaintenanceHeures = equipement.heuresFonctionnement`
- `equipement.save({ session })`

### 5. Commit et broadcast

- `session.commitTransaction()`
- Refetch de l'OT avec `populate` (équipement + pièces)
- `broadcast({ type: 'OT_CLOTURE', ordreTravail: otCloture })` — diffusé à tous les clients WebSocket connectés

---

## Interface mobile (`public/index.html` + `public/app.js`)

### Flux utilisateur

1. Onglet « Ordres de Travail » → cliquer sur le bouton « Clôturer » d'un OT non clos
2. La modal « Clôturer l'OT » s'ouvre avec :
   - Numéro OT, équipement, type
   - Liste des pièces consommées (référence, quantité, coût unitaire snapshot)
   - Coût total en FCFA
   - Champ « Actions réalisées » (textarea)
   - Champ « Technicien » (input)
3. L'utilisateur saisit les deux champs obligatoires, puis clique « Clôturer l'OT »
4. L'appel `POST /api/gmao/ordres-travail/:id/cloturer` est effectué
5. En cas de succès : la modal se ferme, un toast « OT clôturé — stock mis à jour » s'affiche, et les 3 listes (OT, équipements, pièces) se rechargent
6. En cas d'échec : une alerte affiche le message d'erreur

### WebSocket

À la réception d'un message `OT_CLOTURE`, le frontend (`handleWS` dans `app.js`) recharge :
- `loadOTs()` — liste des OT
- `loadEquipements()` — liste des équipements (statut mis à jour)
- `loadPieces()` — liste des pièces (stock mis à jour)

Un toast confirme l'événement.

---

## Prérequis d'exécution

- MongoDB supportant les transactions (réplica set ou MongoDB local récent) — utilisé en production via MongoDB Atlas (`mongodb+srv`)
- Variables d'environnement : `MONGODB_URI`, `PORT`
- Aucune dépendance lourde supplémentaire (Express + Mongoose + ws uniquement)

---

## Fichiers modifiés

| Fichier | Modification |
|---------|--------------|
| `routes/gmao.routes.js` | Persistance de `actionsRealisees` et `technicien` avant `ot.save()` |
| `public/app.js` | `openCloture` récupère les pièces depuis `ots` en mémoire (plus d'injection HTML fragile) ; affichage `dateCloture` + `technicien` sur les OT clôturés |
| `tests/gmao.cloturer.test.js` | 7 tests unitaires couvrant le flux complet |
| `jest.config.js` | Configuration Jest (timeout 60s, forceExit) |
| `package.json` | Dépendances dev (`jest`, `supertest`, `mongodb-memory-server`) + script `test` |
| `DOC_CLOTURE_OT.md` | Cette documentation |

---

## Sécurité

Le fichier `.env` contient des secrets (URI MongoDB avec identifiants, clé API NVIDIA). **Ne pas committer ce fichier** dans le dépôt git.