// CORE — Autorisation AU MOMENT DE L'ACTION (revue indépendante PR #21, t144u, points 1 à 5).
//
// Principe : refuser la clôture « done » ne suffit pas. Toute opération sensible (envoyer, publier,
// payer, passer un ordre, fusionner, pousser, déployer, toucher un secret, restaurer, changer des
// droits, créer un compte) est refusée AVANT son exécution, à la frontière de l'outil, sauf
// approbation valide du CEO liée à CETTE action précise :
//   commandId + catégorie + empreinte de l'action (SHA-256 d'une description canonique),
//   usage unique (consommée à la première autorisation), durée limitée.
//
// Règles :
// - Catégories structurées (liste fermée ACTION_CATEGORIES). Catégorie inconnue = refus par défaut.
// - Les mots-clés ne sont qu'un filet supplémentaire : ils peuvent ajouter une catégorie, jamais en
//   retirer une déclarée (client) ou cataloguée (poste).
// - Approbateur : humain authentifié (Cloudflare Access) dont le rôle serveur est « ceo »
//   (ACCESS_ACCOUNTS, attribué par courriel côté serveur), et, si la liste non secrète
//   CEO_APPROVER_EMAILS est configurée, dont le courriel y figure. Une délégation n'existe que si
//   elle est écrite dans src/internal/klirline/delegations.js (liste vide : aucune délégation).
//   human: true seul ne suffit plus.
// - Rien ici n'appelle l'extérieur : ce module décide, le dépôt persiste, le garde (core/execution/
//   action-gate.js) empêche l'appel de partir.
import { createHash, randomUUID } from "node:crypto";
import { DELEGATIONS } from "../internal/klirline/delegations.js";

export const SENSITIVE_ACTIONS = Object.freeze([
  "send_external", // courriel, message, DM, candidature, formulaire envoyé à un tiers
  "publish", // post, article, mise en ligne publique
  "payment", // paiement, virement, achat, abonnement, remboursement
  "trading_order", // ordre de marché, ouverture/fermeture de position
  "merge", // fusion d'une pull request
  "push", // push vers un dépôt distant
  "deploy", // déploiement, mise en production, changement de configuration de production
  "secret_change", // création, rotation, révocation, lecture en clair d'un secret ou jeton
  "data_restore", // restauration, rollback, suppression ou écrasement de données
  "permission_change", // droits, accès, visibilité du dépôt, licence
  "account_creation", // création de compte chez un tiers
]);

// Opérations sans risque : l'agent les fait seul (autonomie des postes).
export const SAFE_ACTIONS = Object.freeze([
  "read", // lecture d'une source (API, boîte de réception, page)
  "draft", // brouillon non envoyé
  "internal_write", // commande, note ou livrable dans le Centre
  "analyze", // calcul, synthèse, contrôle
]);

export const ACTION_CATEGORIES = Object.freeze([...SENSITIVE_ACTIONS, ...SAFE_ACTIONS]);

// Pont avec les catégories lues dans le texte ou déclarées au catalogue (PR #21) : une catégorie
// héritée se traduit par TOUTES les actions qu'elle peut recouvrir (on monte, on ne devine pas).
export const LEGACY_TO_ACTIONS = Object.freeze({
  argent: ["payment", "trading_order"],
  production: ["deploy", "merge", "push", "data_restore", "permission_change"],
  secrets: ["secret_change"],
  "envoi-externe": ["send_external", "account_creation"],
  publication: ["publish"],
});

export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
export const APPROVALS_KEPT = 20;
// Bouton d'approbation (t148u) : demandes d'approbation posées par l'agent (bail de préparation).
export const APPROVAL_REQUESTS_KEPT = 20;
const REQUEST_ID = /^areq-[0-9a-f-]{36}$/;

export function isSensitive(category) {
  return SENSITIVE_ACTIONS.includes(category);
}

export function isKnownAction(category) {
  return ACTION_CATEGORIES.includes(category);
}

function denied(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

// Catégories déclarées par l'auteur à la création (champ « actions »). Inconnue = 400 (refus).
export function parseDeclaredActions(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 12) denied(400, "Actions déclarées illisibles (liste de catégories attendue).");
  const out = [];
  for (const item of value) {
    const category = String(item || "").trim();
    if (!isKnownAction(category)) denied(400, `Catégorie d'action inconnue (${category.slice(0, 40)}) : refus par défaut.`);
    if (!out.includes(category)) out.push(category);
  }
  return out;
}

export function actionsFromLegacy(categories = []) {
  const out = [];
  for (const category of categories) for (const action of LEGACY_TO_ACTIONS[category] || []) if (!out.includes(action)) out.push(action);
  return out;
}

// Description canonique d'une action : ce que le CEO approuve et ce que l'outil va réellement faire.
// target (destinataire, dépôt, compte…), summary (texte court), payloadSha256 (empreinte du contenu exact).
export function canonicalAction(action) {
  const source = action && typeof action === "object" ? action : {};
  const pick = (key, max) => (source[key] == null ? "" : String(source[key]).trim().slice(0, max));
  const payload = pick("payloadSha256", 64).toLowerCase();
  if (payload && !/^[0-9a-f]{64}$/.test(payload)) denied(400, "payloadSha256 illisible (64 caractères hexadécimaux).");
  return { target: pick("target", 300), summary: pick("summary", 500), payloadSha256: payload };
}

export function actionFingerprint(commandId, category, action) {
  const canonical = canonicalAction(action);
  return createHash("sha256").update(JSON.stringify([String(commandId), String(category), canonical.target, canonical.summary, canonical.payloadSha256])).digest("hex");
}

export function parseApproverEmails(raw) {
  return String(raw ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item));
}

function delegationFor(identity, category, now) {
  const email = String(identity.email || "").toLowerCase();
  return (DELEGATIONS || []).find((item) => item
    && item.grantedBy === "ceo"
    && (item.actorId ? item.actorId === identity.actorId : true)
    && (item.email ? String(item.email).toLowerCase() === email : true)
    && (item.actorId || item.email)
    && Array.isArray(item.categories) && item.categories.includes(category)
    && (!item.until || Date.parse(item.until) > now.getTime())) || null;
}

// Identité autorisée à approuver une catégorie sensible. options : { human, actorId, email, ceoApprovers }.
export function approverStatus(options = {}, category = null, now = new Date()) {
  if (options.human !== true) return { ok: false, reason: "Seul un humain authentifié approuve une action sensible." };
  const allow = Array.isArray(options.ceoApprovers) ? options.ceoApprovers : [];
  if (options.actorId === "ceo") {
    if (allow.length && !allow.includes(String(options.email || "").toLowerCase())) {
      return { ok: false, reason: "Ce compte « ceo » n'est pas dans CEO_APPROVER_EMAILS." };
    }
    return { ok: true, as: "ceo" };
  }
  if (category && delegationFor(options, category, now)) return { ok: true, as: "delegation" };
  return { ok: false, reason: "Approbation réservée au CEO (ou à une délégation écrite avec périmètre)." };
}

export function isCeoApprover(options = {}) {
  return approverStatus(options).ok === true;
}

function liveApproval(approval, nowMs) {
  return approval && !approval.consumedAt && Date.parse(approval.expiresAt || "") > nowMs;
}

// Groupes d'approbation requis pour PRENDRE une commande à risque en exécution (claim) :
// - chaque action sensible déclarée explicitement = un groupe à elle seule ;
// - chaque catégorie héritée (texte ou catalogue) = un groupe dont les membres sont ses actions
//   (« production » est satisfaite par une approbation deploy, merge, push… ).
// Le claim exige une approbation vivante dans chaque groupe. L'exécution de CHAQUE action reste
// ensuite soumise à /authorize, qui exige l'approbation exacte (catégorie + empreinte, usage unique).
export function approvalGroups(command) {
  const risk = command?.risk || {};
  const groups = [];
  for (const action of risk.declaredActions || []) if (isSensitive(action)) groups.push({ label: action, members: [action] });
  for (const category of risk.categories || []) {
    const members = (LEGACY_TO_ACTIONS[category] || []).filter(isSensitive);
    if (members.length) groups.push({ label: `${category} (${members.join("|")})`, members });
  }
  if (!groups.length && risk.level === "approbation-ceo") groups.push({ label: "action sensible", members: [...SENSITIVE_ACTIONS] });
  return groups;
}

export function missingApprovals(command, now = new Date()) {
  const nowMs = now.getTime();
  const live = (command?.approvals || []).filter((item) => liveApproval(item, nowMs));
  return approvalGroups(command).filter((group) => !live.some((item) => group.members.includes(item.category))).map((group) => group.label);
}

// POST /api/hq/commands/:id/approve
//   forme API   : { category, action:{target, summary, payloadSha256} }
//   forme bouton: { requestId, fingerprint } — la catégorie et l'action viennent de la demande
//   enregistrée par l'agent ; « fingerprint » est l'empreinte AFFICHÉE au CEO : si l'action a changé
//   entre l'affichage et le clic, refus (409). Contrôles d'identité identiques dans les deux formes.
export function decideApprove(command, input, options = {}) {
  if (!command) return { http: 404, persist: false, body: { error: "Commande introuvable" } };
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const refuse = (http, outcome, error) => ({ http, persist: false, body: { mode: "hq", outcome, error } });
  let request = null;
  if (input && Object.hasOwn(input, "requestId")) {
    const found = findRequest(command, input);
    if (found.error) {
      // L'identité est vérifiée avant de dire si la demande existe ou a changé.
      if (found.http !== 400 && !approverStatus(options, null, now).ok) return refuse(403, "denied", approverStatus(options, null, now).reason);
      return refuse(found.http, "refused", found.error);
    }
    request = found.request;
    input = { category: request.category, action: request.action };
  }
  const category = String(input?.category || "").trim();
  if (!isKnownAction(category)) return refuse(400, "denied", "Catégorie d'action inconnue : refus par défaut.");
  if (!isSensitive(category)) return refuse(400, "not_required", "Cette catégorie ne demande pas d'approbation.");
  const approver = approverStatus(options, category, now);
  if (!approver.ok) return refuse(403, "denied", approver.reason);
  if (["done", "failed", "cancelled"].includes(command.status)) return refuse(409, "refused", "Commande terminée : rien à approuver.");
  const declared = command.risk?.actions;
  if (Array.isArray(declared) && !declared.includes(category)) {
    return refuse(409, "refused", "Catégorie non déclarée pour cette commande : créer une commande qui la déclare.");
  }
  let fingerprint;
  try {
    fingerprint = actionFingerprint(command.id, category, input?.action);
  } catch (error) {
    return refuse(error.status || 400, "denied", error.message);
  }
  const at = now.toISOString();
  const approval = {
    id: `apr-${randomUUID()}`,
    category,
    fingerprint,
    action: canonicalAction(input?.action),
    approvedBy: String(options.actorId || ""),
    approvedAs: approver.as,
    approvedAt: at,
    expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
    consumedAt: null,
    consumedBy: null,
  };
  const next = { ...command, updatedAt: at, approvals: [...(command.approvals || []), approval].slice(-APPROVALS_KEPT) };
  if (request) {
    approval.requestId = request.id;
    next.approvalRequests = command.approvalRequests.map((item) => (item.id === request.id ? { ...item, status: "approved", decidedAt: at, decidedBy: approval.approvedBy, approvalId: approval.id } : item));
  }
  return { http: 201, persist: true, command: next, body: { mode: "hq", outcome: "approved", approval, missing: missingApprovals(next, now) } };
}

// POST /api/hq/commands/:id/authorize { attemptId, claimToken, category, action }
// Appelée par le garde de l'outil JUSTE AVANT l'appel externe. Consomme l'approbation (usage unique).
export function decideAuthorize(command, input, options = {}, credentialOk) {
  if (!command) return { http: 404, persist: false, body: { error: "Commande introuvable" } };
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const deny = (http, error) => ({ http, persist: false, body: { mode: "hq", outcome: "denied", authorized: false, error } });
  const category = String(input?.category || "").trim();
  if (!isKnownAction(category)) return deny(403, "Catégorie d'action inconnue : refus par défaut.");
  if (!["dispatched", "running"].includes(command.status) || !credentialOk) return deny(409, "Seule la tentative en cours (bail actif) demande une autorisation.");
  if (!isSensitive(category)) {
    return { http: 200, persist: false, body: { mode: "hq", outcome: "authorized", authorized: true, required: false, category } };
  }
  let fingerprint;
  try {
    fingerprint = actionFingerprint(command.id, category, input?.action);
  } catch (error) {
    return deny(error.status || 400, error.message);
  }
  const nowMs = now.getTime();
  const sameAction = (command.approvals || []).filter((item) => item.category === category && item.fingerprint === fingerprint);
  const live = sameAction.find((item) => liveApproval(item, nowMs));
  if (!live) {
    if (sameAction.some((item) => item.consumedAt)) return deny(403, "Approbation déjà utilisée : une nouvelle approbation du CEO est requise.");
    if (sameAction.length) return deny(403, "Approbation expirée : une nouvelle approbation du CEO est requise.");
    if ((command.approvals || []).some((item) => item.category === category)) return deny(403, "Aucune approbation pour CETTE action (empreinte différente).");
    return deny(403, `Approbation du CEO requise avant l'action (${category}).`);
  }
  const at = now.toISOString();
  const approvals = command.approvals.map((item) => (item.id === live.id ? { ...item, consumedAt: at, consumedBy: String(input?.attemptId || "") } : item));
  const next = { ...command, updatedAt: at, approvals };
  return { http: 200, persist: true, command: next, body: { mode: "hq", outcome: "authorized", authorized: true, required: true, category, approvalId: live.id, fingerprint } };
}

// ---------- Bouton d'approbation (t148u) ----------
// Demande en attente désignée par son id ET par l'empreinte présentée au CEO.
function findRequest(command, input) {
  const requestId = String(input?.requestId || "");
  if (!REQUEST_ID.test(requestId)) return { http: 400, error: "Demande d'approbation illisible." };
  const request = (command.approvalRequests || []).find((item) => item.id === requestId);
  if (!request) return { http: 404, error: "Demande d'approbation introuvable." };
  if (request.status !== "pending") return { http: 409, error: `Demande déjà traitée (${request.status}).` };
  if (String(input?.fingerprint || "") !== request.fingerprint) return { http: 409, error: "L'action affichée ne correspond plus à la demande : rechargez avant de décider." };
  // Intégrité : l'empreinte enregistrée doit correspondre à l'action enregistrée.
  let check;
  try {
    check = actionFingerprint(command.id, request.category, request.action);
  } catch {
    check = null;
  }
  if (check !== request.fingerprint) return { http: 409, error: "Demande incohérente : refus par défaut." };
  return { request };
}

// POST /api/hq/commands/:id/request-approval { attemptId, claimToken, category, action }
// Posée par l'agent qui détient le bail (y compris en préparation). Ne donne AUCUN droit : elle
// décrit l'action exacte pour que le CEO l'approuve ou la refuse depuis le Bureau.
export function decideRequestApproval(command, input, options = {}, credentialOk) {
  if (!command) return { http: 404, persist: false, body: { error: "Commande introuvable" } };
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const refuse = (http, error) => ({ http, persist: false, body: { mode: "hq", outcome: "refused", error } });
  const category = String(input?.category || "").trim();
  if (!isKnownAction(category)) return refuse(400, "Catégorie d'action inconnue : refus par défaut.");
  if (!isSensitive(category)) return refuse(400, "Cette catégorie ne demande pas d'approbation.");
  if (!["dispatched", "running"].includes(command.status) || !credentialOk) return refuse(409, "Seule la tentative en cours (bail actif) demande une approbation.");
  const declared = command.risk?.actions;
  if (Array.isArray(declared) && !declared.includes(category)) return refuse(409, "Catégorie non déclarée pour cette commande.");
  let fingerprint;
  try {
    fingerprint = actionFingerprint(command.id, category, input?.action);
  } catch (error) {
    return refuse(error.status || 400, error.message);
  }
  const open = (command.approvalRequests || []).find((item) => item.fingerprint === fingerprint && item.status === "pending");
  if (open) return { http: 200, persist: false, body: { mode: "hq", outcome: "duplicate", request: open } };
  const at = now.toISOString();
  const request = {
    id: `areq-${randomUUID()}`,
    category,
    action: canonicalAction(input?.action),
    fingerprint,
    requestedBy: String(options.actorId || ""),
    attemptId: String(input?.attemptId || ""),
    requestedAt: at,
    status: "pending",
    decidedAt: null,
    decidedBy: null,
    approvalId: null,
    reason: null,
  };
  const next = { ...command, updatedAt: at, approvalRequests: [...(command.approvalRequests || []), request].slice(-APPROVAL_REQUESTS_KEPT) };
  return { http: 201, persist: true, command: next, body: { mode: "hq", outcome: "requested", request } };
}

// POST /api/hq/commands/:id/reject { requestId, fingerprint, reason? } — mêmes droits que l'approbation.
export function decideReject(command, input, options = {}) {
  if (!command) return { http: 404, persist: false, body: { error: "Commande introuvable" } };
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const refuse = (http, outcome, error) => ({ http, persist: false, body: { mode: "hq", outcome, error } });
  const found = findRequest(command, input);
  if (found.error && found.http !== 409 && found.http !== 404) return refuse(found.http, "refused", found.error);
  const approver = approverStatus(options, found.request?.category || null, now);
  if (!approver.ok) return refuse(403, "denied", approver.reason);
  if (found.error) return refuse(found.http, "refused", found.error);
  if (["done", "failed", "cancelled"].includes(command.status)) return refuse(409, "refused", "Commande terminée : rien à refuser.");
  const reason = input?.reason == null ? null : String(input.reason).trim().slice(0, 500) || null;
  const at = now.toISOString();
  const next = {
    ...command,
    updatedAt: at,
    approvalRequests: command.approvalRequests.map((item) => (item.id === found.request.id ? { ...item, status: "rejected", decidedAt: at, decidedBy: String(options.actorId || ""), reason } : item)),
  };
  return { http: 200, persist: true, command: next, body: { mode: "hq", outcome: "rejected", request: next.approvalRequests.find((item) => item.id === found.request.id) } };
}
