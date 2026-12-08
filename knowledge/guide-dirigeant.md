# Guide du dirigeant

Ce guide dit comment donner une mission, la suivre, décider, suspendre et lire le résultat. Il ne publie rien et ne change aucun secret.

## Ce que vous voyez

L'onglet Réalité liste les 34 postes de l'organigramme. Chaque ligne dit si le poste est défini, connecté, testé, actif ou bloqué. Aujourd'hui les 34 sont définis et bloqués : la fiche existe, aucun outil n'est appelé.

L'onglet Bureau est une autre file. Elle enregistre des commandes. Le Worker n'appelle pas les agents Grok nommés dans le roster.

Une tâche du moteur de démonstration marquée faite est une simulation. Ce n'est pas une preuve qu'un courriel, un paiement ou un article est parti.

## Donner une mission

1. Ouvrez l'onglet Bureau.
2. Écrivez l'ordre en une phrase, choisissez le propriétaire et la priorité, puis enregistrez.
3. La commande apparaît dans En cours. Elle n'a pas encore de résultat.

Pour Black Wall News, la mission de cette livraison est un article de test. La destination est une prévisualisation sur cet ordinateur (`http://127.0.0.1/preview/bwn/`), pas blackwallnews.com.

## Suivre

Une étape n'est vraie que si la précédente a une preuve. L'ordre est : veille, sélection, vérification, rédaction, révision, publication autorisée, vérification de l'URL, bilan.

Tant que l'URL locale et l'empreinte du texte n'ont pas été comparées, le bilan ne se ferme pas. La page Réalité n'invente pas ces preuves : elles sont produites par `node scripts/hq-bureau-operatoire.mjs`.

## Décider

Une suggestion d'agent n'est pas une décision. Pour une publication, vous êtes le seul à pouvoir l'adopter.

L'approbation existante reste obligatoire. Elle est liée à l'adresse de prévisualisation et à l'empreinte exacte du texte. Elle sert une fois. Une politique d'autonomie ne peut pas accorder la publication, l'envoi, le paiement ni le déploiement.

## Suspendre

Vous pouvez arrêter le bureau, ou révoquer une politique. L'arrêt empêche la suite. Il ne rejoue pas une action déjà consommée quand vous reprenez.

## Lire le résultat

« Prévisualisation vérifiée » signifie que l'URL locale est celle qui a été autorisée et que l'empreinte correspond au texte approuvé.

Cela ne veut pas dire que l'article est publié. Le champ publié reste faux tant qu'aucun connecteur de publication n'existe, et cette livraison n'en ajoute pas.
