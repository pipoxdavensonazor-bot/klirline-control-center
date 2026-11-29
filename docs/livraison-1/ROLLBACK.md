# Rollback de la livraison 1 vers 45c701a : cible, ordre exact, compatibilité des données

Aucune valeur sensible dans ce document. Un rollback change la production : il demande l'accord de Philippe le jour J **[AUTORISER]**.

## Cible
- **Version `b3183e14-4070-430f-850e-4dbb8026e9fc`** (déploiement `8d8478f0-dc3c-4f87-b9b3-4b92fb023a22`, 28 nov. 2026 14:38:37 UTC). C'est le code `45c701a` avec la fiche `HQ_MACHINE_IDENTITIES` (`poll-office`), avec laquelle le poll fonctionne (vérifié).
- Ne pas viser `de5b8078-…` (même code, sans la fiche) : le poll reviendrait au repli `service:hq-poll`, sans portée.
- Le rollback est possible : `wrangler.jsonc` est identique entre `45c701a` et la tête. Il n'y a aucun changement de cycle de vie du Durable Object (`CompanyState`, SQLite), et la version cible fait partie des 100 dernières.

## Déclencheurs
Voir `PREDEPLOIEMENT.md`, étape 7 : poll en 403 ou 5xx pendant plus de 5 min, santé différente de 200, route d'administration en 200, page sans Access, ou contrôle en échec non expliqué.

## Ordre exact
1. Lecture : `npx wrangler deployments list --name klirline-control-center`. Noter la version fautive.
2. **[AUTORISER]** `npx wrangler rollback b3183e14-4070-430f-850e-4dbb8026e9fc --name klirline-control-center -m "rollback livraison 1 : <motif>" -y`.
   Alternative : tableau de bord, Workers & Pages → klirline-control-center → Deployments → version b3183e14 → Rollback.
3. Lecture : `CF_ACCOUNT_ID=<ID de compte> scripts/verif-post-deploy.sh --apres-rollback urgence`. Attendu : GO (code 0), sonde `/api/hq/audit` en **EXPECTED-404** (ancien code), poll 200, version active = b3183e14 à 100 %.
4. **Rendre le retour durable** : Workers Builds redéploie à chaque commit sur le tronc. Ne rien fusionner d'autre. Pour retirer le code du tronc : PR de revert du commit de fusion **[AUTORISER]**.
5. Prévenir les agents : le pont HQ suit de nouveau le comportement `45c701a` (PATCH running sans tentative accepté).

## Compatibilité des données après restauration
**Le stockage du Durable Object ne revient pas en arrière.** L'ancien code lit les données écrites par le nouveau. Ce cas est testé réellement en local par `node scripts/hq-compat-rollback.mjs`, sur le même dossier de stockage SQLite : phase A nouveau code, phase B code `45c701a` extrait par `git archive`, phase C retour au nouveau code. Résultats (9 contrôles, tous PASS) :
- **C1** : `45c701a` lit sans erreur les commandes, les missions, le roster et une commande `done` écrites par le nouveau code. La table `hq_audit`, inconnue de l'ancien code, est ignorée.
- **C2/C3** : `45c701a` ne reconnaît pas les **approbations v2**. Une mission approuvée en v2 s'affiche sans approbation valide, et sa clôture est refusée : elle **reste bloquée** en revue. C'est un échec sûr ; aucune clôture sans approbation reconnue.
- **C4** : `45c701a` continue d'écrire (création, claim). Le journal `hq_audit` reste intact : ni modifié ni vidé (déclencheurs en ajout seul). En revanche, **aucune entrée n'est écrite pendant la période de rollback**, car l'ancien code n'a pas de journal. C'est un trou de journal connu et borné à cette période.
- **C5** : sortie du blocage sous `45c701a` : un humain réapprouve (ancien schéma), puis clôt.
- **C6** : au retour du nouveau code, les données écrites par `45c701a` sont lisibles et l'approbation de l'ancien schéma est marquée `legacy` (elle ne valide rien). Il faut réapprouver en v2.
- **CB/CC** : sondes de version (`/api/hq/audit` : 404 en phase B, 200 en phase C), preuve que chaque phase exécute bien la version annoncée.

Conséquences pratiques après un rollback :
1. Les missions approuvées en v2 et non closes doivent être réapprouvées par un humain sous `45c701a`.
2. Les commandes écrites par le nouveau code restent lisibles et l'ancien code continue de les traiter (C1, C4). Une commande sous bail au moment du rollback n'est pas couverte par un test dédié : la laisser expirer (30 min) ou la terminer avant le rollback si possible.
3. Le secret `HQ_MACHINE_IDENTITIES` reste en place : `45c701a` l'accepte.
4. Rien d'autre n'est à restaurer ; aucune restauration de données (sauvegarde ou PITR) ne fait partie du rollback.

## État de la production au 28 novembre 2026 (livraison 1 en production)
- Tronc `cursor/klirline-control-center` : `cd6b3d921c6141149bba9ab6a36bc3742d4161b0` (PR #16, correctif CI, après la PR #15 `35f4f7914fcb4abc64039ff1358d1b4648f11f18`).
- **Version active : `ef3cc483-e50d-439a-8ee3-949d1baa66b0`** (déploiement `1da0b2d5-3f82-4cce-887c-2bbf4b546a8d`, 100 %, 28 nov. 2026 21:00:38 UTC), construite depuis `cd6b3d9`.

| Rôle | Version | Code d'exécution | Quand l'utiliser |
|---|---|---|---|
| Production actuelle | `ef3cc483-e50d-439a-8ee3-949d1baa66b0` | tronc `cd6b3d9` | référence ; première version avec la livraison 1 complète (PR #16 incluse) |
| **Retour minimal** | `8c5b3800-4672-4f53-838d-40a95fe0c4bd` (déploiement `cbdcf8e8-9d01-498c-9559-27f153981813`, 28 nov. 2026 20:28:32 UTC) | livraison 1 (PR #15, `35f4f79`) | revenir à la livraison 1 sans repasser par l'ancien code : audit, machines et approbations v2 conservés |
| **Urgence** | `b3183e14-4070-430f-850e-4dbb8026e9fc` (déploiement `8d8478f0-dc3c-4f87-b9b3-4b92fb023a22`, 28 nov. 2026 14:38:37 UTC) | `45c701a` avec la fiche `HQ_MACHINE_IDENTITIES` | défaillance grave de la livraison 1 elle-même ; ordre exact ci-dessus |

Précisions utiles :
- Entre `35f4f79` (version `8c5b3800`) et `cd6b3d9` (version `ef3cc483`), la PR #16 ne touche **aucun fichier `src/`** : seulement `.github/workflows/ci.yml`, `.gitleaksignore`, ce document et des scripts. Le code exécuté est donc le même ; `8c5b3800` ne défait aucune régression d'exécution survenue après la PR #15. Il sert quand le défaut vient d'un changement de **tronc ultérieur** : après la fusion de la PR « missions libres » (tâche par défaut, lecture par le propriétaire), `8c5b3800` ou `ef3cc483` ramène l'exécution d'avant cette PR.
- Le rollback d'une version Cloudflare vers `8c5b3800` ou `ef3cc483` est possible tant que `wrangler.jsonc` reste identique (aucun changement de cycle de vie du Durable Object) et que la version fait partie des 100 dernières.
- Les données écrites par le code de la PR « missions libres » (une tâche `key: "mission"` dans une mission libre) sont lues sans erreur par `45c701a` (`hq-compat-rollback.mjs`, contrôle C1b : lecture et démarrage de cette tâche) ; sous `8c5b3800`/`ef3cc483` elles le sont aussi, ce sont des données ordinaires (la tâche par défaut est un objet de tâche existant, aucun changement de schéma).
- Un rollback laisse le tronc sur le code le plus récent : le prochain commit sur le tronc redéploierait cette version. Pour un retour durable : PR de revert **[AUTORISER]**.

## Vérification après rollback : `verif-post-deploy.sh` (INF-PR17-05)
La cible est obligatoire ; il n'y a plus de FAIL « attendu ». Statuts : `PASS`, `EXPECTED-403`, `EXPECTED-404` (conformes), `SKIP` (non vérifiable, non bloquant), `FAIL` (échec réel et bloquant). Code de sortie : 0 = GO, 1 = au moins un FAIL, 2 = usage incorrect.

| Situation | Commande | Sonde `/api/hq/audit` attendue | Version attendue |
|---|---|---|---|
| Retour vers la livraison 1 | `scripts/verif-post-deploy.sh --apres-rollback livraison1` | `EXPECTED-403` (404 = FAIL : l'ancien code répond) | `8c5b3800-…` ou `ef3cc483-…` à 100 % |
| Retour d'urgence vers l'ancien code | `scripts/verif-post-deploy.sh --apres-rollback urgence` | `EXPECTED-404` (403 = FAIL : le nouveau code répond) | `b3183e14-…` à 100 % |
| Avant une fusion (production livraison 1) | `scripts/verif-post-deploy.sh --avant` | `EXPECTED-403` | `ef3cc483-…` (ou `VERSION_ATTENDUE`) |
| Après une fusion | `scripts/verif-post-deploy.sh --apres <SHA>` | `EXPECTED-403` | une version nouvelle à 100 % |

`--apres-rollback` sans cible est refusé (code 2). Tests du script : `bash scripts/verif-post-deploy-test.sh` (faux serveur local, 14 cas).
