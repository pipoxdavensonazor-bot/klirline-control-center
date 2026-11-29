# Pré-déploiement de la livraison 1 (PR #15) : ordre exact des opérations

Aucune valeur sensible dans ce document. Une ligne **[AUTORISER]** change l'extérieur et demande l'accord explicite de Philippe. Toutes les autres opérations sont en lecture seule.
Fusionner la PR #15 sur `cursor/klirline-control-center` **déclenche le déploiement automatique** (Workers Builds). La fusion **est** le déploiement.

## État de départ (relevé le 28 nov. 2026, 12 h 32 HNE, lecture seule)
- Production : code `45c701a`.
  - Déploiement `8d8478f0-dc3c-4f87-b9b3-4b92fb023a22`, version **`b3183e14-4070-430f-850e-4dbb8026e9fc`**, 100 %, créée par la pose du secret `HQ_MACHINE_IDENTITIES` (fiche `poll-office`).
  - Version précédente, sans fiche : `de5b8078-a59c-41c8-b874-a3d5cf02744e`, build Workers Builds de `45c701a` du 23 nov.
- `scripts/verif-post-deploy.sh --avant` : 10 PASS, 0 FAIL. Le poll répond 200 et la sonde `/api/hq/audit` répond 404 (ancien code).
- Données ouvertes : 0 mission ; 3 commandes, dont `hq-33ebcef6` en `awaiting_validation` (validation humaine, aucun bail). Aucune commande réclamée par `service:hq-poll`.
- `wrangler.jsonc` est identique entre `45c701a` et la tête. Aucune migration de Durable Object, donc le rollback reste possible (voir ROLLBACK.md).

## Ordre exact
1. **Skill du pont HQ** [AUTORISER] : appliquer la correction décrite dans `docs/livraison-1/B1-COMPATIBILITE-POLL.md` (« Écart du skill »). PATCH running/done/blocked doivent porter `attemptId` + `claimToken`, et un heartbeat doit partir au moins toutes les 25 min pour une tâche longue. Sinon le PATCH running reçoit 409 sur le nouveau code.
2. **CI de la tête de PR** (lecture) : `ci / tests`, `ci / secret-scan` et `Workers Builds: klirline-control-center` doivent être à `success` sur le SHA de tête de la PR #15.
3. **Production avant fusion** (lecture) : les deux variables du poll se chargent depuis le fichier d'identifiants, sans écho (`set +x`, aucun journal).
   ```
   CF_ACCOUNT_ID=<ID de compte> VERIF_OUT=<dossier> scripts/verif-post-deploy.sh --avant   # attendu : GO, sonde EXPECTED-403, version active = VERSION_ATTENDUE (défaut ef3cc483…) ; historique : avant la livraison 1, b3183e14 et 404
   npx wrangler deployments list --name klirline-control-center                               # lecture : version active et pourcentage
   npx wrangler versions list --name klirline-control-center                                  # lecture : b3183e14 présente parmi les 100 dernières
   ```
   Noter la version active. C'est la **cible de rollback** (b3183e14 si rien n'a changé depuis).
4. **Commandes en cours** (lecture) : `GET /api/hq/commands`. Aucune commande `dispatched` ou `running` ne doit être en cours d'exécution. Sinon, la laisser finir avant la fusion.
5. **Fusion de la PR #15** [AUTORISER, décision de Philippe] : fusion sans force. Workers Builds construit puis déploie le SHA de fusion.
6. **Build** (lecture) : la liste Workers Builds du Worker (tableau de bord ou MCP `workers_builds_list_builds`) montre le SHA de fusion en `success`. Le contrôle GitHub `Workers Builds: klirline-control-center` du commit de fusion est `success`.
7. **Vérification après déploiement** (lecture), dans les 15 min :
   ```
   CF_ACCOUNT_ID=<ID de compte> scripts/verif-post-deploy.sh --apres <SHA de fusion>
   ```
   **GO** si le script rend 0 :
   - page, santé et routes HQ derrière Access ;
   - poll 200 ;
   - sonde `/api/hq/audit` en **403** (nouveau code) ;
   - aucune route `backup`/`admin`/`restore`/`pitr` ;
   - nouvelle version active à 100 %, différente de b3183e14 ;
   - Workers Builds `success` pour le SHA ;
   - tête du tronc = SHA.

   **ROLLBACK immédiat** (ROLLBACK.md) si l'un de ces cas se produit :
   - poll en 403 ou 5xx pendant plus de 5 min ;
   - santé différente de 200 ;
   - une route d'administration répond 200 ;
   - page accessible sans Access ;
   - un contrôle en échec non expliqué au bout de 15 min.
8. **Réapprobations** : chaque mission ouverte dont l'approbation est ancienne (FNV ou SHA-256 v1, marquée `legacy`) doit être réapprouvée par un humain avec l'empreinte v2 affichée (`approvalRequest.hash`). Au 28 nov., il n'y a aucune mission ouverte.
9. **Première mission réelle** : une mission interne sans effet externe (inventaire des commandes et missions HQ, propriétaire `office-klirline`), close par un humain avec une approbation v2.

## Tests à rejouer avant la fusion (local, aucun secret)
`node scripts/hq-poll-fiche-reelle.mjs` (B1), `node scripts/hq-do-lot2.mjs` (B2 : AT1 à AT10), `node scripts/hq-compat-rollback.mjs` (B3), puis l'ensemble de `.github/workflows/ci.yml`.
