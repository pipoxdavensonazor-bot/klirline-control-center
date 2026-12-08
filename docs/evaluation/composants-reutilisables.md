# Composants réutilisables — 8 décembre 2026

Décision : **conserver le moteur du Centre et y intégrer des idées choisies**. Ne pas adopter Paperclip comme remplacement. Ne pas importer les catalogues d'agents.

Aucun script externe n'a été exécuté. Pas de `npx paperclipai`, pas de `pnpm install` dans Paperclip, pas de `companies.sh`, pas de `scripts/install.sh`, pas de `pip install`.

## Commits figés

| Dépôt | Commit | Licence lue |
| --- | --- | --- |
| [paperclipai/paperclip](https://github.com/paperclipai/paperclip) | `4eeeb2fb78db15db9ab1d222020fef5fc44cde53` | MIT, copyright 2025 Paperclip AI. Fichier `LICENSE`. |
| [paperclipai/companies](https://github.com/paperclipai/companies) | `514503bf4f0ca88ebf16d5dc648e085d587f268f` | Le README annonce MIT. Aucun fichier `LICENSE` à la racine de ce commit. Le dossier `aeon-intelligence` a son propre MIT, copyright 2026 Aeon Intelligence Contributors. |
| [msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents) | `dca2ec4dfad654e7e0b355786aa79566ecdeb7d1` | MIT, copyright 2025 AgentLand Contributors. |
| [crewAIInc/skills](https://github.com/crewAIInc/skills) | `bebb6e8fc10bb8d07961969fb7bfd7d6091b421a` | MIT, copyright 2026 crewAI, Inc. |
| [VRSEN/agency-swarm](https://github.com/VRSEN/agency-swarm) | `abd133702b0b38bc458c32fdf832795ab7bf73ed` | MIT, copyright 2023–2025 Nick Bobrowski, Arsenii Shatokhin, Artemii Shatokhin. |

Ces licences permettent une copie avec avis. Cette livraison n'en copie aucun texte de prompt. Elle ne retient que des noms de rôles et des idées de contrôle.

## Comparaison avec le Centre

Le Centre (`cursor/klirline-control-center`, puis `bureau/chaine-bwn`) a déjà : 34 fiches, commandes HQ, bail atomique, approbation CEO liée à une empreinte, séparation par `orgId`, gel, et une chaîne Black Wall News qui s'arrête à une prévisualisation locale. Les 34 fiches ne sont pas des exécuteurs. Le Worker n'appelle pas les agents.

| Sujet | Centre aujourd'hui | Paperclip au commit figé |
| --- | --- | --- |
| Tâches | Commandes HQ et tâches de démonstration. Une tâche « faite » du jeu n'est pas une preuve externe. | Tâches liées à un objectif, verrou de prise, fils de discussion, pièces jointes. |
| Exécuteurs | Aucun outil des 34 postes n'est appelé. Les adaptateurs Paperclip (Claude, Codex, Cursor, Grok, HTTP) ne sont pas branchés. | Un agent est embauché s'il peut recevoir un heartbeat. Le serveur l'invoque. |
| Déclencheurs | Les cron des 8 postes HQ sont du texte. Rien ne les arme. | Routines cron, webhook ou API. Chaque exécution crée une tâche et réveille l'agent. |
| Décisions | Suggestion ≠ décision. Publication, argent et production : CEO, via `decideApprove` / `decideAuthorize`. | Portes de revue, approbation des embauches, pause et réaffectation. |
| Permissions | Cloudflare Access, rôle serveur, `orgId`, délégation écrite, CSRF sur l'approbation. | Modes local fiable ou authentifié, clés d'agent, JWT de run, appartenances. |
| Budgets | Quota d'autonomie et arrêt global, sans prix de jeton. | Dépense par entreprise, agent, projet et modèle. Seuil, puis pause. L'arrêt peut tarder si l'usage en cours n'est pas encore enregistré. |
| Persistance | Démonstration : `data/state.json`. En ligne : objet durable par `orgId`. | Postgres embarqué en local, Postgres externe en production. Sessions d'adaptateur reprises. |
| Communications | Dossier, demande, transmission et refus des boucles, dans le module de bureau. Rien ne part. | Fils de tâche. Clavardage et connecteurs courriel encore expérimentaux. |
| Entreprises | Deux `orgId` n'ouvrent pas le même objet. Cette livraison ajoute une seconde configuration, Atelier Nord, avec lecteurs et sources distincts. | Une instance, plusieurs organisations, contrôles d'accès par entreprise. |

Paperclip demande Node.js 24.11 ou plus récent. Le développement local ouvre l'interface sur le port 3100 et crée un Postgres embarqué. Ce n'est pas le Worker Cloudflare du Centre.

## Pourquoi ne pas remplacer le moteur

Adopter Paperclip remplacerait l'objet durable, Access, le bail et l'autorisation par un second plan de contrôle. Les heartbeats appellent un modèle dès qu'une clé est posée. Le Centre refuse encore toute publication, tout envoi et tout paiement sans l'accord existant. Reprendre cette garantie dans Paperclip est un projet d'un trimestre, pas un import.

Le catalogue `companies` est un paquet Markdown. Ses 167 agents Agency Agents et ses 4 agents Aeon ne deviennent pas des exécuteurs parce qu'on les importe. Le README de Paperclip le dit : Paperclip ne construit pas les agents, il les fait travailler. Ici, personne n'est encore branché.

CrewAI Skills décrit un runtime Python (crews, flows, AMP). Agency Swarm décrit un runtime Python sur le SDK Agents d'OpenAI, avec des flux `A > B`. Les deux ajoutent un deuxième langage et une deuxième file. Le Centre est en JavaScript, déjà déployable sur un Worker.

## Ce qui est retenu

De Paperclip : l'idée de budget qui arrête, de routine qui laisse une trace, et de paquet d'entreprise sans secret. Le quota et l'arrêt du bureau existent déjà. Ils ne donnent pas le droit de publier.

D'Agency Swarm : les flux de communication sont directionnels. Le bureau refuse déjà une boucle de délégation.

De CrewAI : limiter les tours (`max_iter`, `max_rpm`) et exiger une relecture humaine avant une sortie. Le brouillon ci-dessous a une révision obligatoire, sans appeler CrewAI.

D'Aeon Intelligence, quatre agents (direction, recherche, ingénierie, crypto) et 32 skills. On garde le parcours recherche → article → relecture. On ne garde pas la veille crypto, les portefeuilles, les alertes de jeton, ni l'exécution planifiée sur GitHub Actions.

D'Agency Agents, seulement des rôles qui correspondent à un poste déjà défini :

| Idée retenue | Poste Klirline |
| --- | --- |
| Chef de cabinet | `chief-of-staff` |
| Recherche de tendance, avec sources | `analytics` |
| Création de contenu, calendrier, texte sourcé | `content` |
| SEO | `seo` |
| Service client | `support` |
| Succès client | `account-manager`, `retention` |
| Tenue de livres | `accounting` |
| Analyse financière | `financial-analyst` |
| Prévision et budget | `cashflow`, `finance-director` |
| Opérations | `coo` |
| Protection des renseignements | `compliance` |
| Contrôle par preuve avant de dire « prêt » | étape de révision, pas un 35e poste |

On ne retient pas les divisions jeu, monde académique, places de marché chinoises, ni les agents qui publient ou envoient d'eux-mêmes. Une fiche de plus ne crée pas un exécuteur.

## Architecture recommandée

```text
Entreprise (klirline | atelier-nord)
  lecteurs, rédacteurs, réviseurs, hôtes de source
        |
        v
Recherche déposée (extrait + URL + date de lecture)
        |
        v
Affirmations dont le fragment est dans l'extrait
        |
        v
Brouillon local  -->  révision  -->  consultation
        |
        x
   pas de mise en ligne
```

Le moteur qui décide reste `decideApprove` / `decideAuthorize`. Un futur heartbeat ne part qu'après ces portes, et après l'arrêt ou le quota. Paperclip peut être réévalué le jour où un adaptateur unique doit piloter plusieurs harness déjà payés. Ce jour n'est pas celui-ci.

## Prototype

`node scripts/hq-brouillon-source.mjs`

- Klirline : extraits lus le 2026-12-08 dans [The Daily — Labour Force Survey, November 2026](https://www150.statcan.gc.ca/n1/daily-quotidien/261204/dq261204a-eng.htm). Brouillon : `knowledge/brouillons/bwn-epa-novembre-2026.md`. Statut `brouillon_consulte`. `published` reste faux. URL `http://127.0.0.1/brouillon/klirline/…`.
- Une phrase dont le fragment n'est pas dans la source est refusée. Aucun brouillon n'est créé.
- Atelier Nord : configuration, note fictive et lecteurs distincts. Son dirigeant ne lit pas le brouillon Klirline. Le CEO Klirline ne lit pas la note d'Atelier Nord.
- Une source `blackwallnews.com` est refusée pour Klirline.

L'onglet Réalité ne présente plus ce fichier comme un dossier en cours. Le jeu figé reste la preuve `node scripts/hq-brouillon-source.mjs`.

## Mandats, pas un personnel réveillé

Deux pages publiques fixent le complément, sans nouveau poste :

- [NIST AI RMF, GOVERN](https://airc.nist.gov/airmf-resources/playbook/govern/) : le dirigeant reste responsable des risques (GOVERN 2.3) et chaque niveau ne reçoit que le pouvoir de son rôle (GOVERN 3.2). [MAP 3.5](https://airc.nist.gov/airmf-resources/playbook/map/) demande que la supervision humaine soit définie avant qu'un système décide seul.
- [IFCN, engagements](https://www.ifcncodeofprinciples.poynter.org/the-commitments) : une vérification nomme ses sources assez précisément pour être refaite, et une erreur se corrige. Un fragment cité ne tient pas lieu d'affirmation.

Traduction dans le Centre, sans copier de prompt extérieur :

| Décision | Poste déjà là | Complément |
| --- | --- | --- |
| Retenir une source autorisée | `analytics` | URL, date, contenu et empreinte lus à l'exécution |
| Proposer le brouillon | `content` | Exécuteur HTTP séparé, qui ne publie pas |
| Accepter ou bloquer | `chief-of-staff` | Chaque chiffre, date et sens de variation doit être dans la citation |
| Mise en ligne, envoi, paiement, déploiement | `ceo` | Réservé. Aucune politique d'autonomie ne les accorde |

Les autres métiers du dépôt restent les complémentaires de l'entreprise : ventes, clients, finance, sécurité. Ils ne sont pas branchés sur cette chaîne. Les catalogues Paperclip, Agency Agents, Aeon, CrewAI et Agency Swarm ne sont pas importés. `parallel-cli` n'était pas installé : ce n'est pas un rapport Parallel. Les deux pages ci-dessus ont été lues le 2026-12-08.

La chaîne qui applique ces mandats est `node scripts/hq-chaine-bwn-reelle.mjs`. Sans `BWN_EXECUTOR_URL`, elle s'arrête et le dit. Aucune clé de modèle n'est dans le dépôt. L'exécuteur local est un extracteur de chiffres, pas un appel de modèle.

## Coûts

Le prototype n'appelle aucun modèle. Son coût d'exploitation ajouté est nul.

Paperclip, au commit lu, ne facture pas de licence. Le coût est l'hôte (Node et Postgres) plus les modèles réveillés par les heartbeats. Le README de Paperclip indique que des boucles non bornées peuvent dépenser des centaines de dollars de jetons avant qu'on s'en aperçoive. Un prix au jeton n'est pas recopié ici : il dépend du fournisseur choisi et n'a pas été mesuré sur ce dépôt.

Tant que les 34 postes restent sans exécuteur, le Centre ne dépense pas de jeton pour eux. Brancher un modèle sans quota ni arrêt changerait ce coût. Le quota existant et l'arrêt du CEO sont le préalable.
