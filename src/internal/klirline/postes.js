// INTERNAL (Klirline Inc.) — Catalogue des postes du bureau (vision CEO t143u, KCO-2026-EXECUTION-001).
// Chaque poste a un agent propriétaire, des compétences, des tâches récurrentes (cadence cron, fuseau
// America/Toronto), un critère de succès et un niveau de risque. Données propres à Klirline : la logique
// générique (validation, routage, risque) est dans src/hq/postes.js (CORE).
//
// Niveau de risque : « auto » = le poste prépare, planifie, contrôle et relance seul (lecture, brouillon,
// statut dans le Centre). « approbation-ceo » = le poste prépare, mais l'exécution exige le clic du CEO
// (argent, production, secrets, envoi externe, publication). Le moteur l'impose côté serveur.
//
// Les compétences citées existent sur la box (skills, plugins, connecteurs MCP) ; « manques » liste ce qui
// n'existe pas encore. Rien ici n'active un connecteur ni n'accorde un droit.

export const POSTES_ORG = "klirline";
export const POSTES_VERSION = "2026-11-29";

const TZ = "America/Toronto";

export const POSTES = [
  {
    id: "direction",
    name: "Direction / COO",
    division: "Ops",
    ownerSlug: "office-klirline",
    agents: ["office-klirline", "all-question"],
    mission: "Fixe le plan de la semaine, répartit les commandes, contrôle les échéances et rend compte au CEO.",
    keywords: ["objectif", "okr", "priorite", "plan de la semaine", "planning", "ordre du jour", "point hebdo", "coordination"],
    skills: [
      { id: "ex-cuter-un-objectif-klirline", kind: "skill" },
      { id: "handoff-agent-klirline", kind: "skill" },
      { id: "pont-hq-centre-agents", kind: "skill" },
      { id: "klir-coordination", kind: "registre-centre" },
      { id: "scheduling", kind: "skill" },
      { id: "routines", kind: "skill" },
      { id: "Gmail", kind: "connecteur", mode: "lecture" },
      { id: "Slack", kind: "connecteur", mode: "lecture" },
    ],
    tasks: [
      { id: "dir-plan-semaine", title: "Plan de la semaine : commandes ouvertes, échéances, 3 priorités par poste", action: "planifier", cron: "0 7 * * 1", tz: TZ, success: "Une commande HQ « plan de la semaine » close avec la liste datée des priorités.", risk: "auto", categories: [] },
      { id: "dir-controle-quotidien", title: "Contrôle quotidien : commandes pending/bloquées/en retard, relance des propriétaires", action: "controler", cron: "30 8 * * 1-5", tz: TZ, success: "Chaque commande en retard a une note de relance ou est bloquée avec raison.", risk: "auto", categories: [] },
      { id: "dir-bilan-vendredi", title: "Bilan du vendredi : faits livrés (commits, commandes closes), décisions CEO en attente", action: "controler", cron: "0 16 * * 5", tz: TZ, success: "Bilan court posté comme résultat d'une commande HQ, chaque fait avec sa preuve.", risk: "auto", categories: [] },
    ],
    openItems: [
      { id: "dir-decisions-ceo", title: "Tenir la liste des décisions CEO en attente (PR #20, PARI, relances, rotations) et la présenter chaque lundi", due: "2026-11-30", risk: "auto", categories: [] },
    ],
    gaps: ["Rôle COO dans le Centre et jeton de service du compte office-klirline : à créer par le CEO."],
  },
  {
    id: "finance",
    name: "Finance & financement",
    division: "Ops",
    ownerSlug: "office-klirline",
    agents: ["office-klirline"],
    mission: "Tient le suivi des financements (FIN-003), prépare les dossiers PARI-CNRC et RS&DE, surveille les échéances et le budget.",
    keywords: ["financement", "subvention", "pari", "cnrc", "rs&de", "rsde", "credit d'impot", "fin-00", "budget", "tresorerie", "comptab", "facture", "pme mtl"],
    skills: [
      { id: "Finance-xai", kind: "connecteur", mode: "lecture" },
      { id: "Stripe", kind: "connecteur", mode: "lecture" },
      { id: "Gmail", kind: "connecteur", mode: "lecture" },
      { id: "subscription-management", kind: "skill" },
      { id: "parallel-deep-research", kind: "plugin" },
    ],
    tasks: [
      { id: "fin-veille-hebdo", title: "Veille financements : pages officielles des programmes suivis, mise à jour du tableau FIN-003", action: "controler", cron: "0 9 * * 2", tz: TZ, success: "Tableau FIN-003 daté du jour, chaque changement avec URL officielle.", risk: "auto", categories: [] },
      { id: "fin-echeances", title: "Échéances financement et fiscalité à 14 jours : rappel au CEO via commande HQ", action: "relancer", cron: "0 8 * * 1", tz: TZ, success: "Une commande HQ liste les échéances à 14 jours, ou « aucune ».", risk: "auto", categories: [] },
      { id: "fin-registre-rsde", title: "Registre technique RS&DE : ajouter les travaux de la semaine (commits, PR) sans inventer d'heures", action: "preparer", cron: "0 17 * * 5", tz: TZ, success: "Registre complété avec liens de commits ; aucune heure ni dépense inventée.", risk: "auto", categories: [] },
      { id: "fin-depenses", title: "Contrôle des abonnements et dépenses (lecture seule) ; toute dépense ou annulation reste au CEO", action: "controler", cron: "0 10 1 * *", tz: TZ, success: "Liste des abonnements et anomalies, sans paiement ni annulation.", risk: "approbation-ceo", categories: ["argent"] },
    ],
    openItems: [
      { id: "fin-pari-appel", title: "PARI-CNRC : fiche d'entretien prête ; l'appel au 1-877-994-4727 est fait par le CEO", due: "2026-12-04", risk: "approbation-ceo", categories: ["envoi-externe"] },
      { id: "fin-pme-mtl-est", title: "Relance PME MTL Est le 7 déc. si aucune réponse (texte prêt ; envoi par le CEO)", due: "2026-12-07", risk: "approbation-ceo", categories: ["envoi-externe"] },
      { id: "fin-003-suivi", title: "FIN-003 : compléter les pièces manquantes (plan d'affaires, états financiers, NEQ) en brouillon", due: "2026-12-11", risk: "auto", categories: [] },
    ],
    gaps: ["Pas d'agent finance dédié ni de connecteur comptable ; clôture d'exercice et SPCC non confirmées par le CEO."],
  },
  {
    id: "admin-conformite",
    name: "Administration & conformité",
    division: "Ops",
    ownerSlug: "office-klirline",
    agents: ["office-klirline"],
    mission: "Tient le registre administratif, la conformité (LCAP, Loi 25), le vault et la revue des accès.",
    keywords: ["lcap", "loi 25", "conformite", "vault", "registre administratif", "juridique", "contrat", "acces admin", "revue des acces", "neq"],
    skills: [
      { id: "vault", kind: "skill" },
      { id: "v-rifier-admin-produit-klirline", kind: "skill" },
      { id: "data-broker-opt-out", kind: "skill" },
      { id: "Cloudflare-bindings", kind: "connecteur", mode: "lecture" },
    ],
    tasks: [
      { id: "adm-revue-acces", title: "Revue des accès : comptes admin et dates d'expiration des accès (noms et dates, jamais de valeurs)", action: "controler", cron: "0 9 * * 1", tz: TZ, success: "Liste des accès expirant sous 21 jours, chacun avec une commande HQ pour le poste Tech.", risk: "auto", categories: [] },
      { id: "adm-lcap", title: "Contrôle LCAP : chaque courriel commercial préparé a consentement, identification et désabonnement", action: "controler", cron: "0 11 * * 3", tz: TZ, success: "Brouillons conformes ou réserves notées ; aucun envoi.", risk: "auto", categories: [] },
      { id: "adm-registre", title: "Registre administratif : échéances légales (déclarations, renouvellements) à 30 jours", action: "planifier", cron: "0 9 1 * *", tz: TZ, success: "Registre daté, échéances à 30 jours remontées au CEO.", risk: "auto", categories: [] },
    ],
    openItems: [],
    gaps: ["Pas de skill LCAP/Loi 25 dédié : voir skills/admin-conformite."],
  },
  {
    id: "tech-infra",
    name: "Technologie & infrastructure",
    division: "Produits",
    ownerSlug: "ops-klirline",
    agents: ["ops-klirline", "klirbuild", "klirmarket", "klirline-ai", "noria", "sandbox-klirline"],
    mission: "Tient le Centre, les Workers et les produits (NORIA, KlirBuild, Klir AI, KlirMarket) : CI, sauvegardes, sécurité, rotations.",
    keywords: ["worker", "deploi", "deploy", "github", "infra", "sauvegarde", "backup", "rotation", "jeton", "token", "pull request", "ci verte", "gitleaks", "wrangler"],
    skills: [
      { id: "code-changes", kind: "skill" },
      { id: "source-control", kind: "skill" },
      { id: "cloudflare", kind: "plugin" },
      { id: "scan", kind: "plugin" },
      { id: "GitHub", kind: "connecteur", mode: "lecture" },
      { id: "Cloudflare-builds", kind: "connecteur", mode: "lecture" },
      { id: "Cloudflare-observability", kind: "connecteur", mode: "lecture" },
      { id: "Aikido", kind: "connecteur", mode: "lecture" },
    ],
    tasks: [
      { id: "tech-sante-sites", title: "Santé des sites et du Centre (/api/health, /api/sites), journaux d'erreurs Workers", action: "controler", cron: "0 7 * * *", tz: TZ, success: "Statut de chaque site noté ; toute panne ouvre une commande HQ bloquante.", risk: "auto", categories: [] },
      { id: "tech-ci-pr", title: "PR ouvertes : CI, gitleaks, revue indépendante en attente ; relance des auteurs", action: "relancer", cron: "0 10 * * 1-5", tz: TZ, success: "Chaque PR ouverte a un état (CI, revue, décision CEO) dans une commande HQ.", risk: "auto", categories: [] },
      { id: "tech-expirations", title: "Expirations des accès GitHub, Cloudflare et des certificats à 21 jours (dates seulement)", action: "controler", cron: "0 9 * * 1", tz: TZ, success: "Plan de rotation prêt pour chaque expiration ; aucune rotation sans CEO.", risk: "auto", categories: [] },
      { id: "tech-merge-deploy", title: "Merge, déploiement ou rotation : préparer les commandes exactes et attendre l'accord CEO", action: "preparer", cron: "0 14 * * 1-5", tz: TZ, success: "Commandes exactes listées ; rien exécuté sans autorisation distincte.", risk: "approbation-ceo", categories: ["production", "secrets"] },
    ],
    openItems: [
      { id: "tech-pr20", title: "PR #20 sauvegardes chiffrées : revue indépendante puis décision CEO", due: "2026-12-04", risk: "approbation-ceo", categories: ["production"] },
      { id: "tech-rotation-noria", title: "Rotation GITHUB_NORIA_TOKEN avant le 9 déc. (expire le 11 déc.) : plan prêt, exécution par le CEO", due: "2026-12-09", risk: "approbation-ceo", categories: ["secrets"] },
      { id: "tech-jeton-github", title: "Jeton GitHub qui expire le 5 déc. : vérifier les usages et préparer le remplacement", due: "2026-12-05", risk: "approbation-ceo", categories: ["secrets"] },
    ],
    gaps: ["Aucun fournisseur d'exécution autre que grok-bot-poll ; agents produits sans moteur branché."],
  },
  {
    id: "ventes",
    name: "Ventes (KlirProspect)",
    division: "Produits",
    ownerSlug: "klirprospect",
    agents: ["klirprospect"],
    mission: "Qualifie les fiches, tient le pipeline, prépare les relances et les démonstrations.",
    keywords: ["prospect", "vente", "pipeline", "relance client", "demo", "demonstration", "lead", "offre commerciale"],
    skills: [
      { id: "klir-prospect-qualification", kind: "registre-centre" },
      { id: "prospecting", kind: "plugin" },
      { id: "cold-email", kind: "plugin" },
      { id: "sales-enablement", kind: "plugin" },
      { id: "Supabase", kind: "connecteur", mode: "lecture" },
      { id: "Gmail", kind: "connecteur", mode: "lecture" },
    ],
    tasks: [
      { id: "ven-pipeline", title: "Pipeline : prochaine action datée pour chaque fiche active", action: "planifier", cron: "0 8 * * 1-5", tz: TZ, success: "Aucune fiche active sans prochaine action datée.", risk: "auto", categories: [] },
      { id: "ven-reponses", title: "Réponses reçues (lecture Gmail) : qualifier et préparer la suite", action: "controler", cron: "0 12 * * 1-5", tz: TZ, success: "Chaque réponse a une fiche à jour et un brouillon de suite.", risk: "auto", categories: [] },
      { id: "ven-relances", title: "Relances : brouillons prêts ; l'envoi est fait par le CEO", action: "relancer", cron: "0 9 * * 2,4", tz: TZ, success: "Brouillons conformes LCAP listés ; aucun envoi par l'agent.", risk: "approbation-ceo", categories: ["envoi-externe"] },
    ],
    openItems: [
      { id: "ven-envois-30-nov", title: "4 courriels KlirProspect du 30 nov. : envoi par le CEO, puis suivi des réponses", due: "2026-11-30", risk: "approbation-ceo", categories: ["envoi-externe"] },
    ],
    gaps: ["Aucun connecteur CRM d'envoi autorisé ; skill de poste Ventes absent : voir skills/ventes-klirprospect."],
  },
  {
    id: "marketing-social",
    name: "Marketing & social",
    division: "Média",
    ownerSlug: "klirline-social",
    agents: ["klirline-social", "youtube-channel"],
    mission: "Calendrier éditorial, brouillons de posts et vidéos, mesure d'audience.",
    keywords: ["marketing", "campagne", "calendrier editorial", "post social", "video"],
    skills: [
      { id: "social", kind: "plugin" },
      { id: "content-strategy", kind: "plugin" },
      { id: "video", kind: "plugin" },
      { id: "X", kind: "connecteur", mode: "lecture" },
      { id: "Zernio", kind: "connecteur", mode: "lecture" },
      { id: "Canva", kind: "connecteur", mode: "brouillon" },
    ],
    tasks: [
      { id: "mkt-calendrier", title: "Calendrier éditorial de la semaine : 3 brouillons de posts et 1 idée vidéo", action: "planifier", cron: "0 9 * * 1", tz: TZ, success: "Brouillons datés dans une commande HQ ; aucune publication.", risk: "auto", categories: [] },
      { id: "mkt-mesure", title: "Mesure d'audience de la semaine (lecture seule)", action: "controler", cron: "0 15 * * 5", tz: TZ, success: "Chiffres lus à la source, avec date ; aucun chiffre inventé.", risk: "auto", categories: [] },
      { id: "mkt-publication", title: "Publication des posts approuvés : seulement après clic du CEO", action: "preparer", cron: "0 11 * * 2,4", tz: TZ, success: "Rien n'est publié sans approbation CEO enregistrée.", risk: "approbation-ceo", categories: ["publication"] },
    ],
    openItems: [],
    gaps: ["Skill de poste absent : voir skills/marketing-social."],
  },
  {
    id: "redaction-publication",
    name: "Rédaction & publication (Black Wall News)",
    division: "Média",
    ownerSlug: "bwn-redaction",
    agents: ["bwn-redaction", "black-wall-news"],
    mission: "Prépare, sourçe et relit les articles de blackwallnews.com.",
    keywords: ["redaction", "article", "edito", "publication bwn"],
    skills: [
      { id: "black-wall-news-article", kind: "skill" },
      { id: "klir-draft-message", kind: "registre-centre" },
      { id: "klir-quality-claims", kind: "registre-centre" },
      { id: "copy-editing", kind: "plugin" },
    ],
    tasks: [
      { id: "bwn-veille", title: "Veille de sujets et sources pour la semaine", action: "preparer", cron: "0 8 * * 1", tz: TZ, success: "Liste de sujets avec sources vérifiables.", risk: "auto", categories: [] },
      { id: "bwn-brouillon", title: "Brouillon d'article sourcé et relu (quality-claims)", action: "preparer", cron: "0 9 * * 2,4", tz: TZ, success: "Brouillon prêt avec sources ; aucune publication.", risk: "auto", categories: [] },
      { id: "bwn-publier", title: "Publication de l'article approuvé", action: "preparer", cron: "0 10 * * 3,5", tz: TZ, success: "Publication seulement après approbation CEO.", risk: "approbation-ceo", categories: ["publication"] },
    ],
    openItems: [],
    gaps: [],
  },
  {
    id: "trading",
    name: "Trading (IC Markets, CMC Markets)",
    division: "Trading",
    ownerSlug: "ic-market",
    agents: ["ic-market", "cmcmarkets"],
    mission: "Suivi des comptes en lecture seule et journal de risque. Aucune position ouverte par un agent.",
    keywords: ["trading", "position", "mt5", "cfd"],
    skills: [
      { id: "demarrage-assistant-trading-cfd", kind: "skill" },
    ],
    tasks: [
      { id: "trd-journal", title: "Journal de risque quotidien (lecture des comptes, sans ordre)", action: "controler", cron: "0 17 * * 1-5", tz: TZ, success: "Journal daté ; aucune position ouverte ou fermée par l'agent.", risk: "auto", categories: [] },
      { id: "trd-ordre", title: "Tout ordre de marché : proposition seulement, exécution par le CEO", action: "preparer", cron: "0 9 * * 1-5", tz: TZ, success: "Aucun ordre exécuté sans le CEO.", risk: "approbation-ceo", categories: ["argent"] },
    ],
    openItems: [],
    gaps: ["Aucun connecteur courtier en lecture : suivi manuel. Skill de poste absent : voir skills/trading-suivi."],
  },
];

// Cloisonnement entre postes (test d'autonomie t146u, constat A3b) : une identité machine ne prend
// (claim) qu'une commande dont elle est propriétaire, de son poste (agents), ou d'un poste pour lequel
// elle est EXPLICITEMENT déléguée ci-dessous (ou déléguée sur la commande par un humain, route assign).
// office-poll : identité réelle du poll HQ (fiche HQ_MACHINE_IDENTITIES, portée work). C'est
// aujourd'hui l'unique identité d'exécution du bot Office : elle est déléguée sur les 8 postes.
// À réduire poste par poste quand chaque poste aura sa propre fiche machine (décision CEO).
export const CLAIM_DELEGATES = Object.freeze([
  Object.freeze({ actorId: "office-poll", postes: Object.freeze(["direction", "finance", "admin-conformite", "tech-infra", "ventes", "marketing-social", "redaction-publication", "trading"]), ref: "t146u-A3b" }),
]);
