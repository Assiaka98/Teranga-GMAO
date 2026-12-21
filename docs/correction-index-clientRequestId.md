# Documentation — Correction : index dupliqué sur `clientRequestId` (OrdreTravail)

## 1. Résumé

**Problème** : Le champ `clientRequestId` du modèle `OrdreTravail` déclarait simultanément `index: true` et `unique: true`. Mongoose crée déjà un index unique sous le capot quand `unique: true` est présent. La déclaration redondante `index: true` générait un doublon d'index sur le même champ, provoquant un avertissement Mongoose au démarrage et un risque de conflit d'index.

**Correction** : Suppression de `index: true` sur le champ `clientRequestId` (conservation de `unique: true` + `sparse: true`), et mise à jour du commentaire inline de schéma.

## 2. Fichiers concernés

| Type | Fichier | Modification |
|------|---------|--------------|
| Production | `models/OrdreTravail.js` | Suppression de `index: true` sur `clientRequestId` (lignes 82-87) ; commentaire ligne 110 mis à jour : `// clientRequestId est déjà indexé via unique: true (sparse)` |
| Tests | `tests/ordre-travail.index.test.js` | 7 tests ajoutés : déclaration schéma (sans DB), contrainte unique DB (doublon refusé, création sans champ autorisée, IDs différents autorisés, résultat global OK) |
| Tests | `tests/_ordre-travail-db-helper.js` | Helper Node enfant exécutant les scénarios DB via `mongodb-memory-server` |
| Documentation | `docs/correction-index-clientRequestId.md` | Cette note (création) |

## 3. Pourquoi cette correction

- `unique: true` dans Mongoose entraîne déjà la création d'un index unique MongoDB sur le champ.
- Ajouter `index: true` en plus crée un second index sur la même clé, ce qui déclenche un avertissement Mongoose au démarrage (`Index ... has been specified with conflicting options`) et peut entraîner un conflit d'index.
- L'unicité de `clientRequestId` reste pleinement garantie par `unique: true` (validée par les tests : erreur 11000 sur doublon).
- Le champ reste optionnel et accepte plusieurs valeurs `null` grâce à `sparse: true`.

## 4. Impact (aucune régression)

Aucun impact sur :
- Le contrat API (`/api/gmao`) — aucun endpoint modifié.
- Les messages d'erreur HTTP (en français : 400, 404, 500).
- La logique de clôture d'OT (stock, décrémentation, FCFA, transaction).
- Le comportement `sparse` (plusieurs OT sans `clientRequestId` autorisés).

## 5. Procédure de test

```bash
# Suite complète de tests (24 tests, 4 suites attendues)
npm test

# Vérification syntaxique du fichier de production modifié
node --check models/OrdreTravail.js

# Vérification qu'aucun avertissement Mongoose sur l'index clientRequestId
# n'apparait au démarrage du serveur
npm start        # ou npm run dev
# -> consulter les logs console au démarrage : aucune ligne d'avertissement
#    relative à l'index clientRequestId ne doit etre presente.
```

Résultat attendu : `npm test` vert (24/24 tests passés), `node --check` sans erreur, et aucun avertissement Mongoose lié à `clientRequestId` au démarrage.

## 6. Traçabilité

- Corrections antérieures déjà implémentées sur la branche `feat/gmao-v1-socle` :
  1. Formulaire équipement
  2. Transitions d'état
  3. (cette correction) Index dupliqué `clientRequestId`
- Statut : FEU VERT ✅ (tests 24/24, sécurité OK, build vert).
- Auteur de la correction : agent Documentaliste (cette note) ; correction appliquée par la chaîne d'agents précédente.
