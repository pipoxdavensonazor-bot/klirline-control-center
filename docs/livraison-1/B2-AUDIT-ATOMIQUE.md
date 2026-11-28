# B2 — Écritures sensibles et journal d'audit atomiques

Revue indépendante PR #15, bloquant B2 (`src/hq/dispatch.js:54-57`, avant correctif).

## Avant
`dispatchHq` appelait l'écriture (méthode du Durable Object) puis, dans un second appel, `auditAppend`. Si le journal échouait, l'écriture restait faite et la requête répondait une erreur (risque de nouvelle tentative). Une écriture pouvait exister sans trace.

## Après
- `src/hq/audit.js` : `auditBase(requête)` (avant l'écriture) + `auditFinish(base, résultat)`. `auditEntry` est inchangé pour les appelants.
- `src/hq/dispatch.js` : `dispatchHq` transmet `auditBase` en dernier argument de chaque méthode d'écriture du dépôt (`insert`, `insertIdempotent`, `claim`, `heartbeat`, `interrupt`, `complete`, `missionInsert`, `missionOperate`) et au balayage `sweep`. Il n'écrit plus le journal lui-même après une écriture.
  - Si une requête est refusée avant toute écriture (403, 404, 400…), son entrée de journal est écrite seule. Si cette entrée échoue : 503 « Journal d'audit indisponible : rien n'a été écrit ».
- `src/worker.js` (Durable Object, SQLite) : `hqAudited` exécute l'écriture et `hqAuditAppend` dans **un seul `ctx.storage.transactionSync`**. Si le journal échoue, l'écriture est annulée et l'erreur remonte, donc aucune réponse de succès.
  - `hqDecide` met la lecture, la décision, l'écriture de la commande et l'audit dans la même transaction.
  - `hqMissionOperate` ajoute l'audit à la transaction mission + commande existante.
  - `hqSweep` journalise chaque expiration de bail dans sa transaction (acteur `system:sweep`, action `SYSTEM lease.expired`).
- `src/hq/memory-store.js` : même contrat (restauration de l'état si le journal échoue) ; `failAudit()` pour les tests.
- Schéma : aucun changement.

## Chemins couverts
| Chemin | Route | Atomique | Test |
|---|---|---|---|
| Création de commande (avec ou sans Idempotency-Key) | POST /api/hq/command | oui | AT1 |
| Création de mission | POST /api/hq/missions | oui | AT2 |
| Prise, heartbeat, interruption | POST /api/hq/commands/:id/{claim,heartbeat,interrupt} | oui | AT3, AT9 |
| Changement de statut, résultat | PATCH /api/hq/commands/:id | oui | AT3 |
| Dérogation humaine (overrideReason) | PATCH /api/hq/commands/:id | oui | AT5 |
| Démarrage de tâche, livrable, action | POST /api/hq/missions/:id/{tasks/:t/start,deliverables,actions} | oui | AT4 (start) ; E2, E3 |
| Approbation | POST /api/hq/missions/:id/approval | oui | AT4 |
| Clôture, transitions de mission | POST /api/hq/missions/:id/transition | oui | AT4 |
| Expiration des baux (sur lecture) | GET /api/hq/commands, /api/hq/roster | oui | AT7 |
| Restauration chiffrée (non routée) | hqBackupRestore | oui (déjà dans la transaction) | AT6 |
| Refus avant écriture | toutes | entrée seule ; échec = 503 sans effet | AT8 |

## Exceptions documentées
1. **Restauration PITR (non routée, non activée)** : PITR ramène toute la base au signet, y compris le journal. L'entrée écrite avant la restauration disparaît donc avec elle ; aucune transaction ne peut survivre à ce retour arrière.
   - Réconciliation durable : après le redémarrage de l'objet, l'humain ceo appelle `hqPitrRecord(identité, motif, signet, signetAnnulation)`. Cela écrit l'entrée `pitr.restored` dans la base restaurée (test AT10). PITR reste désactivé pour la mise en service.
2. **Export chiffré (non routé)** : lecture seule. L'entrée est écrite avant de rendre le paquet. Si le journal échoue, aucun paquet n'est rendu.
3. **Réponse perdue après validation** (réseau entre Worker et Durable Object) : l'écriture et son entrée sont faites ensemble. Le client relance avec la même `Idempotency-Key` (création), la même tentative (`attemptId`/`claimToken` : `duplicate`) ou relit l'état. Ce n'est pas un problème d'audit.
4. Hors périmètre HQ : le serveur Node local (`src/server.js`, `file-store.js`, jamais publié) n'a pas de journal. Les routes de démonstration `/api/decision|execute|call|command|reset` (moteur de démo) ne sont pas des écritures HQ.

## Preuves
- `node scripts/hq-do-lot2.mjs` : AT1 à AT10 sur Durable Object SQLite local (Miniflare). La panne `audit` du pilote fait échouer `hqAuditAppend` à l'intérieur de la transaction.
  - Avant le correctif (code de `68b88fa`, mêmes tests) : 7 échecs sur 9 (AT1 à AT5, AT7, AT8) : écriture faite malgré la panne. AT6 (restauration) était déjà atomique, et AT9 sert de contrôle.
  - Après le correctif : 10 sur 10.
- `node scripts/hq-regression-lot2.mjs J3` : même contrat sur le dépôt mémoire.
- Non-régression : toutes les suites de la CI (voir `docs/livraison-1/PREDEPLOIEMENT.md`).
