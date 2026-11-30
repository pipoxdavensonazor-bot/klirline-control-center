// CORE — Postes autonomes du bureau (KCO-2026-EXECUTION-001, vision CEO t143u).
// Logique générique : validation du catalogue, routage d'une commande vers le poste et son agent
// propriétaire, évaluation du risque. Les données de Klirline sont dans src/internal/klirline/postes.js.
//
// Règles :
// - Le risque est calculé par le serveur à partir du texte ; aucun champ client ne le fixe ni ne le baisse
//   (rejectImpersonation refuse « risk » et « poste » dans un corps de requête).
// - Une commande « approbation-ceo » ne se clôt pas « done » par une machine : elle passe en
//   awaiting_validation et seul le CEO la clôt (voir decideCompletionCore ; human: true ne suffit plus).
// - Revue PR #21 : elle ne se prend pas non plus en exécution sans approbation CEO (decideClaim), et
//   chaque action sensible est autorisée au moment de l'action (authorize.js, core/execution/action-gate.js).
// - Le catalogue ne s'applique qu'à son organisation (cloisonnement SaaS).
import { fold, rosterAgent } from "./roster.js";
import { SENSITIVE_ACTIONS, actionsFromLegacy, parseDeclaredActions } from "./authorize.js";
import { CLAIM_DELEGATES, POSTES, POSTES_ORG, POSTES_VERSION } from "../internal/klirline/postes.js";

export const RISK_AUTO = "auto";
export const RISK_CEO = "approbation-ceo";
export const RISK_CATEGORIES = Object.freeze(["argent", "production", "secrets", "envoi-externe", "publication"]);
export const TASK_ACTIONS = Object.freeze(["preparer", "planifier", "controler", "relancer"]);

// Mots repliés (minuscules, sans accents). Une catégorie suffit pour exiger l'approbation du CEO.
const RISK_PATTERNS = {
  argent: /\b(?:paiement|payer|paye[rz]?|virement|depense[rs]?|depenser|achat|acheter|abonner|facturer|rembourse(?:r|ment)?|transfert de fonds|carte de credit|commander un|ordre de marche|acheter des actions|ouvrir une position)\b/,
  production: /\b(?:deploie[rz]?|deployer|deploiement|deploy|merge[rz]?|fusionne[rz]?|fusion de|push(?:er)?|mise en production|en production|rollback|restaurer|supprimer la base|migration de production|changer la visibilite)\b/,
  secrets: /\b(?:secret|secrets|jeton|jetons|token|tokens|cle api|cles api|mot de passe|mots de passe|rotation|revoquer|identifiants)\b/,
  "envoi-externe": /\b(?:envoie[rz]?|envoyer|envoi|courriel a|courriels a|e-mail a|email a|ecrire a|repondre a|relance[rz]? (?:le|la|les|un|une) (?:client|prospect|partenaire)|appeler|telephoner|deposer (?:la|une) candidature|soumettre)\b/,
  publication: /\b(?:publie[rz]?|publier|publication|poster|tweete[rz]?|mettre en ligne|annoncer publiquement)\b/,
};

// Une négation explicite (« aucun envoi », « sans déployer », « ne pas publier ») neutralise le segment.
// Revue PR #21 (point 3) : la portée d'une négation s'arrête à la ponctuation (virgule comprise) et aux
// liaisons qui ouvrent une autre demande (mais, puis, ensuite, et, cependant, toutefois, sauf, plutôt) :
// « ne pas attendre, publier l'article » ou « sans délai puis payer » restent à risque. Le texte n'est
// qu'un filet : il ne retire jamais une catégorie déclarée ou cataloguée (voir commandRisk).
const NEGATION = /\b(?:aucun|aucune|sans|ne pas|n'en|pas de|pas d'|jamais|interdit|interdits|ni)\b(?:(?!\b(?:mais|puis|ensuite|et|cependant|toutefois|sauf|plutot)\b)[^.;:,!?\n]){0,40}/g;

export function assessRisk(text) {
  const folded = fold(text).replace(/[’`]/g, "'").replace(NEGATION, " ");
  const categories = RISK_CATEGORIES.filter((category) => RISK_PATTERNS[category].test(folded));
  return { level: categories.length ? RISK_CEO : RISK_AUTO, categories };
}

function fail(message) {
  const error = new Error(`Catalogue des postes invalide : ${message}`);
  error.status = 500;
  throw error;
}

const CRON_FIELD = /^(?:\*|\d{1,2}(?:-\d{1,2})?(?:,\d{1,2}(?:-\d{1,2})?)*)(?:\/\d{1,2})?$/;

export function isCron(value) {
  const parts = String(value || "").trim().split(/\s+/);
  return parts.length === 5 && parts.every((part) => CRON_FIELD.test(part));
}

// Valide la cohérence du catalogue : agents connus, cadences lisibles, et toute tâche qui touche une
// catégorie à risque exige l'approbation du CEO (un poste ne peut pas s'auto-déclarer « auto »).
export function validatePostes(postes) {
  const ids = new Set();
  const taskIds = new Set();
  for (const poste of postes) {
    if (!/^[a-z0-9-]+$/.test(poste.id || "")) fail(`identifiant illisible (${poste.id})`);
    if (ids.has(poste.id)) fail(`poste en double (${poste.id})`);
    ids.add(poste.id);
    if (!rosterAgent(poste.ownerSlug)) fail(`${poste.id} : agent propriétaire inconnu (${poste.ownerSlug})`);
    if (!Array.isArray(poste.agents) || !poste.agents.includes(poste.ownerSlug)) fail(`${poste.id} : le propriétaire doit figurer dans agents`);
    for (const slug of poste.agents) if (!rosterAgent(slug)) fail(`${poste.id} : agent inconnu (${slug})`);
    if (!Array.isArray(poste.tasks) || !poste.tasks.length) fail(`${poste.id} : aucune tâche récurrente`);
    for (const task of [...poste.tasks, ...(poste.openItems || [])]) {
      if (taskIds.has(task.id)) fail(`tâche en double (${task.id})`);
      taskIds.add(task.id);
      if (![RISK_AUTO, RISK_CEO].includes(task.risk)) fail(`${task.id} : niveau de risque inconnu`);
      const categories = task.categories || [];
      for (const category of categories) if (!RISK_CATEGORIES.includes(category)) fail(`${task.id} : catégorie inconnue (${category})`);
      if (categories.length && task.risk !== RISK_CEO) fail(`${task.id} : catégorie à risque sans approbation CEO`);
      if (task.risk === RISK_CEO && !categories.length) fail(`${task.id} : approbation CEO sans catégorie`);
    }
    for (const task of poste.tasks) {
      if (!TASK_ACTIONS.includes(task.action)) fail(`${task.id} : action inconnue (${task.action})`);
      if (!isCron(task.cron)) fail(`${task.id} : cadence illisible (${task.cron})`);
      if (task.tz !== "America/Toronto") fail(`${task.id} : fuseau attendu America/Toronto`);
      if (!String(task.success || "").trim()) fail(`${task.id} : critère de succès absent`);
    }
  }
  return true;
}

validatePostes(POSTES);

function keywordHit(poste, folded) {
  return (poste.keywords || []).some((word) => {
    const escaped = fold(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9])${escaped}`).test(folded);
  });
}

export function catalogApplies(orgId) {
  return String(orgId || "") === POSTES_ORG;
}

export function posteById(id) {
  return POSTES.find((poste) => poste.id === id) || null;
}

// Routage par poste : utilisé quand le routage par mot-clé produit n'a rien trouvé (triage).
export function routeByPoste(text) {
  const folded = fold(text).replace(/[’`]/g, "'");
  const poste = POSTES.find((item) => keywordHit(item, folded));
  if (!poste) return null;
  return { poste, agent: rosterAgent(poste.ownerSlug) };
}

// Poste d'une commande déjà attribuée à un agent : celui dont les mots-clés correspondent, sinon le
// premier poste où l'agent figure. null si l'agent n'a aucun poste.
export function posteForAgent(agentSlug, text) {
  const folded = fold(text).replace(/[’`]/g, "'");
  const candidates = POSTES.filter((poste) => poste.agents.includes(agentSlug));
  return candidates.find((poste) => keywordHit(poste, folded)) || candidates[0] || null;
}

// Référence explicite à une tâche du catalogue : texte qui commence par « [id-de-tache] ». Le risque
// retenu est l'union du risque déclaré au catalogue et du risque lu dans le texte : une référence ne
// peut que relever le niveau, jamais l'abaisser.
export function taskByRef(text) {
  const match = String(text || "").trim().match(/^\[([a-z0-9-]{3,64})\]/);
  if (!match) return null;
  for (const poste of POSTES) {
    const task = [...poste.tasks, ...(poste.openItems || [])].find((item) => item.id === match[1]);
    if (task) return { poste, task };
  }
  return null;
}

// Test d'autonomie t146u (constat A0) : référence de routine sans ownerSlug. Sources lues :
//   - « [id] » en tête du texte ;
//   - idempotencyKey « routine:<id>:<date> » (forme des consignes des routines).
// Une référence désigne une tâche si elle vaut son id, ou en est un préfixe aux tirets
// (« tech-sante » → « tech-sante-sites »). Résultat : { match: {poste, task} } si une seule tâche est
// désignée, { ambiguous: [tâches] } si plusieurs (triage comme avant), {} sinon.
const ALL_TASKS = () => POSTES.flatMap((poste) => [...poste.tasks, ...(poste.openItems || [])].map((task) => ({ poste, task })));

function refsOf(text, idempotencyKey) {
  const refs = [];
  const head = String(text || "").trim().match(/^\[([a-z0-9-]{3,64})\]/);
  if (head) refs.push(head[1]);
  const key = String(idempotencyKey || "").match(/^routine:([a-z0-9-]{3,64}):/);
  if (key) refs.push(key[1]);
  return refs;
}

function tasksForRef(ref) {
  const exact = ALL_TASKS().filter((item) => item.task.id === ref);
  if (exact.length) return exact;
  if (ref.length < 4) return [];
  return ALL_TASKS().filter((item) => item.task.id.startsWith(`${ref}-`));
}

export function resolveTaskRef(text, idempotencyKey) {
  const found = new Map();
  for (const ref of refsOf(text, idempotencyKey)) for (const item of tasksForRef(ref)) found.set(item.task.id, item);
  const items = [...found.values()];
  if (items.length === 1) return { match: items[0], candidates: items };
  if (items.length > 1) return { ambiguous: items, candidates: items };
  return { candidates: [] };
}

// Constat A3b : une machine ne prend qu'une commande de son poste, dont elle est propriétaire, ou
// pour laquelle elle est déléguée (catalogue CLAIM_DELEGATES ou command.delegates posé par un humain).
export function claimAllowed(command, actorId) {
  const actor = String(actorId || "");
  if (!actor) return false;
  if (command.ownerSlug === actor) return true;
  if ((command.delegates || []).includes(actor)) return true;
  const poste = command.poste?.id ? posteById(command.poste.id) : null;
  if (poste && poste.agents.includes(actor)) return true;
  if (poste && CLAIM_DELEGATES.some((item) => item.actorId === actor && item.postes.includes(poste.id))) return true;
  return false;
}

// Revue PR #21 (point 3) : risque = union (jamais intersection) de trois sources :
//   1. actions structurées déclarées par l'auteur (champ « actions », liste fermée ACTION_CATEGORIES) ;
//   2. catégories de la tâche du catalogue citée en [référence] ;
//   3. mots-clés lus dans le texte (filet supplémentaire : ne peut que monter le risque).
// risk.actions (catégories structurées) est ce que vérifient le claim, l'approbation et l'autorisation
// au moment de l'action. Catégorie inconnue déclarée = 400 (parseDeclaredActions).
export function commandRisk(text, declaredActions = [], extraTasks = []) {
  const read = assessRisk(text);
  const ref = taskByRef(text);
  // t146u : toute tâche désignée par une référence (même ambiguë) ne peut que relever le risque.
  const tasks = [...(ref ? [ref.task] : []), ...extraTasks];
  const declared = tasks.flatMap((task) => task.categories || []);
  const categories = RISK_CATEGORIES.filter((category) => read.categories.includes(category) || declared.includes(category));
  const structured = parseDeclaredActions(declaredActions);
  const actions = [...structured];
  for (const action of actionsFromLegacy(categories)) if (!actions.includes(action)) actions.push(action);
  const sensitive = actions.some((action) => SENSITIVE_ACTIONS.includes(action));
  const level = sensitive || categories.length || tasks.some((task) => task.risk === RISK_CEO) ? RISK_CEO : RISK_AUTO;
  return { level, categories, actions, declaredActions: structured, ...(ref ? { taskId: ref.task.id } : {}) };
}

const OPEN = new Set(["pending", "queued", "dispatched", "running", "awaiting_validation", "blocked"]);

export function postesView(commands = []) {
  return {
    version: POSTES_VERSION,
    org: POSTES_ORG,
    riskCategories: RISK_CATEGORIES,
    postes: POSTES.map((poste) => {
      const owned = commands.filter((command) => command.poste?.id === poste.id);
      return {
        id: poste.id,
        name: poste.name,
        division: poste.division,
        ownerSlug: poste.ownerSlug,
        ownerName: rosterAgent(poste.ownerSlug)?.name || poste.ownerSlug,
        agents: poste.agents,
        mission: poste.mission,
        skills: poste.skills,
        tasks: poste.tasks,
        openItems: poste.openItems || [],
        gaps: poste.gaps || [],
        openCommands: owned.filter((command) => OPEN.has(command.status)).length,
        awaitingCeo: owned.filter((command) => command.status === "awaiting_validation" && command.risk?.level === RISK_CEO).length,
      };
    }),
  };
}
