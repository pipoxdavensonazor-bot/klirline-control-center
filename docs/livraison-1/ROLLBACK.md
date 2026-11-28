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
3. Lecture : `CF_ACCOUNT_ID=<ID de compte> scripts/verif-post-deploy.sh --apres-rollback`. Attendu : GO, sonde `/api/hq/audit` en **404** (ancien code), poll 200, version active = b3183e14 à 100 %.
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

## État après la fusion du 28 novembre 2026 (livraison 1 en production)
- Tronc `cursor/klirline-control-center` : `35f4f7914fcb4abc64039ff1358d1b4648f11f18`.
- Version active : **`8c5b3800-4672-4f53-838d-40a95fe0c4bd`** (déploiement `cbdcf8e8-9d01-498c-9559-27f153981813`, 100 %, 28 nov. 2026 20:28:32 UTC).
- **Le point de retour arrière reste `b3183e14-4070-430f-850e-4dbb8026e9fc`** (code `45c701a` + fiche `HQ_MACHINE_IDENTITIES`). La commande de l'ordre exact ci-dessus est inchangée.
- Un rollback laisse le tronc sur le nouveau code : le prochain commit sur le tronc redéploierait la livraison 1. Pour un retour durable : PR de revert **[AUTORISER]**.
