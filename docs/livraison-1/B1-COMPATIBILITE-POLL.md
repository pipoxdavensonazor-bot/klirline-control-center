# B1 — Compatibilité de HQ_MACHINE_IDENTITIES (production) avec le distributeur Office

Revue indépendante PR #15, bloquant B1 (`src/worker.js:74-89`, `src/hq/machine-auth.js`).
Aucune valeur sensible ici : le Client ID réel n'apparaît pas (préfixe `9e6fc590…` seulement).

## Valeur posée en production (28 nov. 2026, 09 h 38 HNE, version b3183e14)
Forme exacte : `docs/livraison-1/hq-machine-identities.forme-reelle.json` (une fiche) :
`id=poll-office`, `actorId=office-poll`, `orgId=klirline`, `scopes=["work"]`, `accessClientId=<Client ID du poll>` (`9e6fc590…`, 32 hex + `.access`, présent dans `ACCESS_SERVICE_CLIENT_IDS`).

**Conclusion : compatible. Aucune nouvelle valeur n'est proposée.**

## Preuves
1. **Test automatisé** `scripts/hq-poll-fiche-reelle.mjs` (exécuté par la CI) : Worker complet (`src/worker.js`, y compris `authenticate`), servi en HTTP sur `127.0.0.1:8899` (workerd via Miniflare, équivalent de `wrangler dev --local`), JWT Access signés localement, fiche chargée depuis le fichier de forme réelle (Client ID fictif de même format).
   - P0 : fiche valide en `--strict` ; identité résolue `office-poll` / `klirline` / `["work"]`.
   - P1 : lectures du poll → 200 (santé, `commands?status=pending`, `commands`, `commands/:id`, `roster`, `missions`, `skills`, `connections`, `clients`) ; une commande créée par un humain de `klirline` est visible par le poll (même objet Durable Object).
   - P2 : routine complète claim → PATCH running → heartbeat → PATCH done (preuve) → rejeu `duplicate` ; l'humain voit `done`.
   - P3 : write-back `blocked` et `cancelled` avec la tentative ; interrupt ; création de commande par le poll.
   - P4 : PATCH running/done **sans** `attemptId`/`claimToken` → 409 (voir « Écart du skill »).
   - P5 : 403 pour `/api/bootstrap`, `/api/decision`, `/api/command`, `/api/hq/audit`, approbation de mission, clôture de mission (`done`, portée review) et pour un Client ID autorisé par Access mais sans fiche ; 401 sans jeton.
   - Contrôle par mutation : fiche avec `orgId` différent → 5 échecs ; portée `review` au lieu de `work` → 4 échecs (le test détecte une mauvaise fiche).
2. **Même objet que les humains en production** (lecture seule, 28 nov. 12 h 20 HNE, jeton du poll) : avec la fiche posée, le poll voit les 3 mêmes commandes historiques qu'avant la pose (`hq-33ebcef6` awaiting_validation, `hq-f94a855e` done, `hq-67124b24` done). L'organisation de la fiche (`klirline`) est donc celle de l'ancien repli (organisation unique d'`ACCESS_ACCOUNTS`).
3. **Code** : `resolveServiceMachine` (machine-auth.js:40-72) accepte la fiche (Client ID unique, portée connue, acteur non humain, organisation valide) ; `authenticate` (worker.js:74-89) prend alors l'identité de la fiche ; sans fiche → 403 (I1).

## Routes utilisées par le poll et le pont HQ, et portée requise
Sources : skill `pont-hq-centre-agents` (étapes dispatch et write-back), distributeur de référence `scripts/hq-distributor-sim.mjs`, trafic de production observé (journaux du 19 nov.), `verif-post-deploy.sh`.

| Route | Utilisée par | Portée exigée (nouveau code) | Couvert par `work` | Testé |
|---|---|---|---|---|
| GET /api/health | vérification | publique | oui | P1 |
| GET /api/hq/commands?status=pending | poll (étape 1) | identité valide | oui | P1 |
| GET /api/hq/commands, /api/hq/commands/:id | pont (commande nommée) | identité valide | oui | P1 |
| GET /api/hq/roster | pont (routage) | identité valide | oui | P1 |
| GET /api/hq/missions | vérification | identité valide (missions créées par l'acteur ou review) | oui | P1 |
| POST /api/hq/commands/:id/claim | dispatch (étape 3) | work | oui | P2 |
| PATCH /api/hq/commands/:id {running} | dispatch (étape 3) | work + **attemptId/claimToken** | oui | P2, P4 |
| POST /api/hq/commands/:id/heartbeat | tâche longue (> 30 min) | work + attemptId/claimToken | oui | P2 |
| PATCH /api/hq/commands/:id {done + preuve, blocked, cancelled} | write-back | work + attemptId/claimToken | oui | P2, P3 |
| POST /api/hq/commands/:id/interrupt | interruption | work ou review | oui | P3 |
| POST /api/hq/command | création (journaux du 19 nov.) | work ou review | oui | P3 |
| POST /api/hq/missions/:id/actions | distributeur de référence (action externe) | work | oui | hq-distributor-check |
| POST /api/hq/missions/:id/approval, transition done | **humain** | review (humain) | non, voulu | P5 (403) |
| GET /api/hq/audit | **humain** | humain | non, voulu | P5 (403) |

## Écart du skill (pas de la fiche ni du code)
Le skill réel dit « Marquer dispatched puis running via claim/PATCH » sans transmettre la tentative. Sur `45c701a`, PATCH running sans jeton répond 200 ; sur le nouveau code (T1) il répond **409** (sondé sur `45c701a` : claim 200, running sans jeton 200, done sans jeton 409, done avec jeton 200). PATCH done exigeait déjà la tentative en production.
Correction nécessaire **avant la fusion**, côté skill (je n'ai pas le droit de le modifier ; brouillon fourni hors dépôt) :
- garder `attemptId` (`command.claim.attemptId` de la réponse du claim) et `claimToken` ; les envoyer dans **chaque** PATCH (running, done, blocked, cancelled) et dans le heartbeat ;
- transmettre l'id, l'`attemptId` et le `claimToken` à l'agent qui fera le write-back (ou faire le write-back par la routine) ;
- tâche de plus de 30 min : `POST /api/hq/commands/:id/heartbeat` au moins toutes les 25 min, sinon le balayage (T13) passe la commande `running` expirée en `blocked` (échec sûr, jamais deux exécutants) ;
- 409 = bail perdu : ne pas relancer, signaler à un humain.
