# Export de sauvegarde HQ (option 4B)

Route HTTP : `POST /api/admin/backup`. Elle appelle `hqBackupExport` sur l'objet durable de l'organisation de l'appelant et renvoie le paquet chiffré `klirline.hq.backup/v1` en pièce jointe.

## Contrôles (côté serveur)

- Humain seulement (`identity.human === true`, `identity.service !== true`). Un jeton de service est déjà refusé par `assertServiceRoute` (la route n'est pas sous `/api/hq/`).
- Rôle `ceo` uniquement. Les autres rôles reçoivent `403`.
- Isolation : l'objet ouvert est `identity.orgId`. On ne peut pas demander une autre organisation.
- Méthode `POST`. Les autres méthodes répondent `405`.
- Protection CSRF / origine : en-tête `Origin` obligatoire et identique à l'origine de la requête ; si `Sec-Fetch-Site` est présent, il doit valoir `same-origin`.
- Quota dédié : 3 exports par heure, par courriel et par organisation, en plus des limites générales.
- Clés lues dans les secrets Worker `HQ_BACKUP_ENCRYPTION_KEY` et `HQ_BACKUP_AUTH_KEY` (32 octets, hex, 64 caractères, deux valeurs distinctes). Absentes ou invalides : `503`, sans exposer de valeur.
- Justification obligatoire dans le corps JSON (`reason`, au moins 10 caractères), comme pour `authorizeBackup`.

## Ce qui n'est pas inclus

- Aucune route HTTP de restauration (`/api/admin/restore` ou autre) en production.
- Aucun binding R2 dans cette livraison. Le seau `klirline-centre-sauvegardes` est créé à part ; l'upload vers R2 n'est pas branché ici.
- Cette livraison ne pose pas les secrets, ne déploie pas et ne fusionne pas.

## Journal d'audit

Une exportation réussie écrit `backup.export` avec l'empreinte `sha256-` du contenu en clair (pas le chiffré). Les refus authentifiés (origine, rôle, quota, clés, justification) sont aussi journalisés par statut, sans clés, sans paquet, sans en-têtes.

## Après autorisation ultérieure

1. Revue indépendante de la PR, puis fusion et déploiement (opérations distinctes).
2. Poser les deux secrets sur le Worker, hors dépôt, puis redéployer si les secrets sont ajoutés après le déploiement.
3. Premier export : le CEO, depuis l'origine du centre, en `POST`, avec une justification.
