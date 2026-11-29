# SAAS — couche réservée (KCO-2026-EXECUTION-001 §8)

Futures fonctionnalités commerciales (portail, facturation, quotas par entreprise, export et
suppression des données). Rien n'est développé ici pour l'instant, sur décision du CEO.

Couches :

- `src/core/` : moteur commun (exécution, missions, sécurité). Ne contient aucune donnée propre à
  Klirline. Le code historique de `src/hq/` reste à sa place (pas de refonte) et sera rattaché au
  CORE progressivement.
- `src/internal/klirline/` : configuration et ordres de mission propres à Klirline Inc.
- `src/saas/` : ce dossier.
