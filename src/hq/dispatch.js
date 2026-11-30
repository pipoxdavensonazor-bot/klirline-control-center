import { buildHqCommand, commandFilter, isHqId, normalizeIdempotencyKey, publicCommand, rejectImpersonation, sameIdempotentCommand } from "./commands.js";
import { CONNECTIONS } from "./connections.js";
import { visibleClient, visibleClients } from "./clients.js";
import { canReadMission, createMission, isMissionId, presentMission } from "./missions.js";
import { rosterView } from "./roster.js";
import { auditBase, auditFinish } from "./audit.js";
import { SKILL_REGISTRY } from "./skills.js";
import { catalogApplies, posteById, postesView } from "./postes.js";
import { approverStatus } from "./authorize.js";

function present(command) {
  return publicCommand(command);
}

function commandId(pathname, suffix) {
  const match = pathname.match(new RegExp(`^/api/hq/commands/([^/]+)${suffix}$`));
  if (!match) return null;
  let id;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    return { error: { status: 404, body: { error: "Commande introuvable" } } };
  }
  if (!isHqId(id)) return { error: { status: 404, body: { error: "Commande introuvable" } } };
  return { id };
}

function allows(scopes, needed) {
  return Array.isArray(scopes) && scopes.includes(needed);
}

// T4 (banc phase 5) : toute écriture sur une commande exige une portée explicite. Des portées
// absentes (undefined, ancien repli service:hq-poll) ou vides ne donnent aucun droit.
function writes(scopes) {
  return allows(scopes, "work") || allows(scopes, "review");
}

const NO_SCOPE = { status: 403, body: { error: "Cette identité n'a pas ce droit." } };

// Lot 2 + B2 (revue PR #15) : chaque requête d'écriture (acceptée ou refusée) laisse une entrée au
// journal d'audit du dépôt. Écriture et entrée sont ATOMIQUES : le dépôt reçoit auditBase et ajoute
// l'entrée dans la même transaction que l'écriture (Durable Object : ctx.storage.transactionSync).
// Si le journal échoue, l'écriture est annulée et la requête répond une erreur, sans effet. Une
// requête refusée avant toute écriture (403, 404, 400…) est journalisée seule ; si ce journal échoue,
// la réponse est 503 et rien n'a été écrit. Le balayage des baux (T13, sur lecture) journalise
// chaque expiration dans sa propre transaction. Lecture du journal : humains seulement.
// Méthode d'écriture du dépôt → nombre d'arguments métier ; auditBase est toujours passé en dernier.
const WRITE_METHODS = { insert: 1, insertIdempotent: 1, claim: 2, heartbeat: 3, interrupt: 2, complete: 3, approve: 3, authorize: 3, assign: 3, requestApproval: 3, reject: 3, missionInsert: 1, missionOperate: 5 };

function auditingStore(store, base, sweepBase, state) {
  const tracked = { ...store };
  for (const [name, arity] of Object.entries(WRITE_METHODS)) {
    if (typeof store[name] !== "function") continue;
    tracked[name] = async (...args) => {
      const padded = Array.from({ length: arity }, (_, index) => args[index]);
      const value = await store[name](...padded, base);
      if (base) state.audited = true;
      return value;
    };
  }
  if (typeof store.sweep === "function") tracked.sweep = (now) => store.sweep(now, sweepBase);
  return tracked;
}

function auditUnavailable() {
  const error = new Error("Journal d'audit indisponible : rien n'a été écrit.");
  error.status = 503;
  return error;
}

export async function dispatchHq(store, request) {
  const clock = request.now instanceof Date ? request.now : new Date();
  if (request.pathname === "/api/hq/audit" || request.pathname.startsWith("/api/hq/audit/")) {
    if (request.method !== "GET" || request.pathname !== "/api/hq/audit") return { status: 405, body: { error: "Journal d'audit en ajout seul." } };
    if (request.human !== true) return { status: 403, body: { error: "Journal d'audit réservé aux humains." } };
    const limit = Math.min(500, Math.max(1, Number.parseInt(request.searchParams?.get?.("limit") || "100", 10) || 100));
    return { status: 200, body: { mode: "hq", audit: store.auditList ? await store.auditList(limit) : [] } };
  }
  const journaled = typeof store.auditAppend === "function";
  const base = journaled && request.method !== "GET" ? auditBase({ ...request, clock }) : null;
  const sweepBase = journaled ? auditBase({ clock, orgId: request.orgId, actorId: "system:sweep", scopes: null, human: false, body: null, action: "SYSTEM lease.expired" }) : null;
  const state = { audited: false };
  let result;
  try {
    result = await dispatchCore(auditingStore(store, base, sweepBase, state), request);
  } catch (error) {
    // Écriture annulée (ou jamais faite) : on tente de tracer l'échec, sans masquer l'erreur d'origine.
    if (base && !state.audited) {
      try { await store.auditAppend(auditFinish(base, { status: error.status || 500, body: { error: error.message } })); } catch { /* journal indisponible : rien n'a été écrit */ }
    }
    throw error;
  }
  if (base && !state.audited) {
    try {
      await store.auditAppend(auditFinish(base, result));
    } catch {
      throw auditUnavailable();
    }
  }
  return result;
}

async function dispatchCore(store, { method, pathname, searchParams, body, actorId, now, scopes, human, orgId, email, ceoApprovers }) {
  const clock = now instanceof Date ? now : new Date();
  // t148u : GET /api/hq/me — ce que le SERVEUR pense de la session (l'UI n'affiche le bouton
  // d'approbation que si canApprove ; le contrôle réel reste sur /approve et /reject).
  if (pathname === "/api/hq/me") {
    if (method !== "GET") return { status: 405, body: { error: "Lecture seule." } };
    const status = approverStatus({ human, actorId, email, ceoApprovers: Array.isArray(ceoApprovers) ? ceoApprovers : [] }, null, clock);
    return { status: 200, body: { mode: "hq", actorId: String(actorId || ""), human: human === true, orgId: orgId || null, canApprove: status.ok === true } };
  }
  if (method !== "GET" && body && typeof body === "object") {
    try {
      rejectImpersonation(body);
    } catch (error) {
      return { status: error.status || 400, body: { error: error.message } };
    }
  }
  if (method === "GET" && pathname === "/api/hq/skills") return { status: 200, body: { mode: "hq", skills: SKILL_REGISTRY } };
  if (method === "POST" && pathname.startsWith("/api/hq/skills")) return { status: 403, body: { error: "Une compétence ne s'active pas elle-même." } };
  // Postes autonomes : lecture du catalogue. Contrôle serveur : humain ou portée work/review, et
  // organisation du catalogue seulement (une autre organisation reçoit 404, sans contenu).
  if (pathname === "/api/hq/postes" || pathname.startsWith("/api/hq/postes/")) {
    if (method !== "GET") return { status: 405, body: { error: "Catalogue des postes en lecture seule." } };
    if (human !== true && !writes(scopes)) return NO_SCOPE;
    if (!catalogApplies(orgId)) return { status: 404, body: { error: "Catalogue introuvable" } };
    if (store.sweep) await store.sweep(clock);
    const view = postesView(await store.list({}));
    if (pathname === "/api/hq/postes") return { status: 200, body: { mode: "hq", ...view } };
    const id = pathname.slice("/api/hq/postes/".length);
    const poste = posteById(id) ? view.postes.find((item) => item.id === id) : null;
    if (!poste) return { status: 404, body: { error: "Poste introuvable" } };
    return { status: 200, body: { mode: "hq", version: view.version, poste } };
  }
  if (method === "GET" && pathname === "/api/hq/connections") return { status: 200, body: { mode: "hq", connections: CONNECTIONS } };
  if (method === "GET" && pathname === "/api/hq/clients") return { status: 200, body: { mode: "hq", clients: visibleClients(actorId, orgId) } };
  const clientMatch = pathname.match(/^\/api\/hq\/clients\/([^/]+)$/);
  if (clientMatch && method === "GET") {
    const client = visibleClient(actorId, clientMatch[1], orgId);
    if (!client) return { status: 404, body: { error: "Dossier inaccessible" } };
    return { status: 200, body: { mode: "hq", client } };
  }
  if (method === "GET" && pathname === "/api/hq/missions") {
    const missions = await store.missionList();
    const visible = missions.filter((mission) => canReadMission(mission, actorId, scopes, orgId));
    return { status: 200, body: { mode: "hq", missions: visible.map((mission) => presentMission(mission, actorId, clock, orgId)) } };
  }
  if (method === "POST" && pathname === "/api/hq/missions") {
    if (!allows(scopes, "work")) return { status: 403, body: { error: "Cette identité ne peut pas ouvrir une mission." } };
    const mission = createMission(body, actorId, { now: clock, orgId });
    await store.missionInsert(mission);
    return { status: 201, body: { mode: "hq", mission: presentMission(mission, actorId, clock, orgId) } };
  }
  const missionStart = pathname.match(/^\/api\/hq\/missions\/([^/]+)\/tasks\/([^/]+)\/start$/);
  const missionAction = pathname.match(/^\/api\/hq\/missions\/([^/]+)\/(transition|deliverables|approval|actions)$/);
  const missionOne = pathname.match(/^\/api\/hq\/missions\/([^/]+)$/);
  if (missionStart || missionAction || missionOne) {
    let rawId;
    try {
      rawId = decodeURIComponent((missionStart || missionAction || missionOne)[1]);
    } catch {
      return { status: 404, body: { error: "Mission introuvable" } };
    }
    if (!isMissionId(rawId)) return { status: 404, body: { error: "Mission introuvable" } };
    if (missionOne && method === "GET") {
      const mission = await store.missionGet(rawId);
      if (!mission || !canReadMission(mission, actorId, scopes, orgId)) return { status: 404, body: { error: "Mission introuvable" } };
      return { status: 200, body: { mode: "hq", mission: presentMission(mission, actorId, clock, orgId) } };
    }
    if (method !== "POST" || missionOne) return { status: 404, body: { error: "Introuvable" } };
    // SEC-PR17-01 : toute écriture exige d'abord la lecture. Qui ne peut pas lire la mission reçoit la
    // même réponse que pour une mission inexistante (404 uniforme, aucun contenu, aucun message métier),
    // AVANT le contrôle de portée (sinon 403/404 révélerait l'existence). Le contrôle est refait dans la
    // transaction du Durable Object (runMissionOperation), sur la version lue au moment de l'écriture.
    const current = await store.missionGet(rawId);
    if (!current || !canReadMission(current, actorId, scopes, orgId)) return { status: 404, body: { error: "Mission introuvable" } };
    const operation = missionStart ? "start" : { transition: "transition", deliverables: "deliver", approval: "decide", actions: "act" }[missionAction[2]];
    const needed = operation === "decide" || (operation === "transition" && body?.status === "done") ? "review" : "work";
    if (!allows(scopes, needed)) return { status: 403, body: { error: "Cette identité n'a pas ce droit." } };
    let taskId = "";
    if (missionStart) {
      try {
        taskId = decodeURIComponent(missionStart[2]);
      } catch {
        return { status: 404, body: { error: "Tâche introuvable" } };
      }
    }
    const result = await store.missionOperate(rawId, operation, missionStart ? { ...(body || {}), taskId } : (body || {}), actorId, { now: clock, scopes, human, orgId });
    return {
      status: result.httpStatus || 200,
      body: {
        mode: "hq",
        mission: presentMission(result.mission, actorId, clock, orgId),
        started: result.started,
        reason: result.reason,
        ...(result.claimToken ? { claimToken: result.claimToken, attemptId: result.attemptId } : {}),
        ...(result.draftId ? { draftId: result.draftId } : {}),
        ...(result.error ? { error: result.error } : {}),
      },
    };
  }
  // T13 (lot 2) : toute lecture de commandes balaie d'abord les baux expirés (horloge de la requête).
  if (method === "GET" && pathname.startsWith("/api/hq/") && (pathname === "/api/hq/roster" || pathname.startsWith("/api/hq/commands")) && store.sweep) {
    await store.sweep(clock);
  }
  if (method === "GET" && pathname === "/api/hq/roster") {
    const commands = await store.list({});
    return { status: 200, body: { mode: "hq", roster: rosterView(commands) } };
  }
  if (method === "GET" && pathname === "/api/hq/commands") {
    const commands = await store.list(commandFilter(searchParams));
    return { status: 200, body: { mode: "hq", commands: commands.map(present) } };
  }
  if (method === "POST" && pathname === "/api/hq/command") {
    if (!writes(scopes)) return NO_SCOPE;
    const idempotencyKey = normalizeIdempotencyKey(body?.idempotencyKey);
    const command = buildHqCommand(body, actorId, { now: clock, orgId });
    if (!idempotencyKey) {
      await store.insert(command);
      return { status: 201, body: { mode: "hq", command: present(command) } };
    }
    // T5 : vérification et insertion atomiques dans le dépôt (Durable Object : un seul appel synchrone).
    command.idempotencyKey = idempotencyKey;
    const stored = await store.insertIdempotent(command);
    if (stored.created) return { status: 201, body: { mode: "hq", outcome: "created", command: present(stored.command) } };
    if (!sameIdempotentCommand(stored.command, command)) {
      return { status: 409, body: { mode: "hq", outcome: "conflict", error: "Cette clé d'idempotence a déjà servi pour une autre commande." } };
    }
    return { status: 200, body: { mode: "hq", outcome: "duplicate", command: present(stored.command) } };
  }

  const claimRoute = commandId(pathname, "/claim");
  if (claimRoute) {
    if (claimRoute.error) return claimRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (!allows(scopes, "work")) {
      return { status: 403, body: { error: "Cette identité ne peut pas prendre une commande." } };
    }
    try {
      rejectImpersonation(body);
    } catch (error) {
      return { status: error.status || 400, body: { error: error.message } };
    }
    // Revue PR #21 : purpose « prepare » (bail de préparation d'une commande à risque) ou absent.
    const purpose = body?.purpose == null ? null : String(body.purpose);
    if (purpose != null && purpose !== "prepare" && purpose !== "execute") return { status: 400, body: { error: "purpose inconnu (prepare ou execute)." } };
    return store.claim(claimRoute.id, {
      actorId,
      now: clock,
      note: body?.note ?? body?.agentNote,
      purpose,
      human,
      posteGuard: true,
    });
  }

  // t146u (A3b) : POST /api/hq/commands/:id/assign { ownerSlug?, delegate?, reason } — humain + review.
  const assignRoute = commandId(pathname, "/assign");
  if (assignRoute) {
    if (assignRoute.error) return assignRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (human !== true || !allows(scopes, "review")) return { status: 403, body: { mode: "hq", outcome: "refused", error: "Seul un humain autorisé (portée review) réassigne ou délègue une commande." } };
    if (!store.assign) return { status: 501, body: { error: "Réassignation indisponible sur ce dépôt." } };
    return store.assign(assignRoute.id, body || {}, { actorId, now: clock, human, scopes });
  }

  // Revue PR #21 (points 2 et 4) : POST /api/hq/commands/:id/approve { category, action }.
  // Réservé au CEO (identité serveur), lié à commandId + catégorie + empreinte de l'action.
  const approveRoute = commandId(pathname, "/approve");
  if (approveRoute) {
    if (approveRoute.error) return approveRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (human !== true) return { status: 403, body: { mode: "hq", outcome: "denied", error: "Seul un humain authentifié approuve une action sensible." } };
    if (!store.approve) return { status: 501, body: { error: "Approbation indisponible sur ce dépôt." } };
    return store.approve(approveRoute.id, body || {}, { actorId, now: clock, human, email, ceoApprovers: Array.isArray(ceoApprovers) ? ceoApprovers : [] });
  }

  // t148u : POST /api/hq/commands/:id/request-approval { attemptId, claimToken, category, action }.
  // L'agent qui tient le bail (préparation comprise) décrit l'action exacte à faire approuver.
  const requestRoute = commandId(pathname, "/request-approval");
  if (requestRoute) {
    if (requestRoute.error) return requestRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (!allows(scopes, "work")) return NO_SCOPE;
    if (!store.requestApproval) return { status: 501, body: { error: "Demande d'approbation indisponible sur ce dépôt." } };
    return store.requestApproval(requestRoute.id, body || {}, { actorId, now: clock });
  }

  // t148u : POST /api/hq/commands/:id/reject { requestId, fingerprint, reason? } — mêmes droits que l'approbation.
  const rejectRoute = commandId(pathname, "/reject");
  if (rejectRoute) {
    if (rejectRoute.error) return rejectRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (human !== true) return { status: 403, body: { mode: "hq", outcome: "denied", error: "Seul un humain authentifié refuse une action sensible." } };
    if (!store.reject) return { status: 501, body: { error: "Refus indisponible sur ce dépôt." } };
    return store.reject(rejectRoute.id, body || {}, { actorId, now: clock, human, email, ceoApprovers: Array.isArray(ceoApprovers) ? ceoApprovers : [] });
  }

  // Revue PR #21 (point 1) : POST /api/hq/commands/:id/authorize { attemptId, claimToken, category, action }.
  // Appelé par le garde de l'outil JUSTE AVANT l'appel externe ; consomme l'approbation (usage unique).
  const authorizeRoute = commandId(pathname, "/authorize");
  if (authorizeRoute) {
    if (authorizeRoute.error) return authorizeRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (!allows(scopes, "work")) return NO_SCOPE;
    if (!store.authorize) return { status: 403, body: { mode: "hq", outcome: "denied", authorized: false, error: "Autorisation indisponible : refus par défaut." } };
    return store.authorize(authorizeRoute.id, body || {}, { actorId, now: clock });
  }

  // T6/T7 (lot 2) : POST /api/hq/commands/:id/heartbeat { attemptId, claimToken }.
  const heartbeatRoute = commandId(pathname, "/heartbeat");
  if (heartbeatRoute) {
    if (heartbeatRoute.error) return heartbeatRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (!allows(scopes, "work")) return NO_SCOPE;
    return store.heartbeat(heartbeatRoute.id, body || {}, { actorId, now: clock });
  }

  const interruptRoute = commandId(pathname, "/interrupt");
  if (interruptRoute) {
    if (interruptRoute.error) return interruptRoute.error;
    if (method !== "POST") return { status: 404, body: { error: "Introuvable" } };
    if (!writes(scopes)) return NO_SCOPE;
    return store.interrupt(interruptRoute.id, {
      actorId,
      now: clock,
      scopes,
      human,
      note: body?.note ?? body?.agentNote,
    });
  }

  const match = commandId(pathname, "");
  if (!match) return { status: 404, body: { error: "Introuvable" } };
  if (match.error) return match.error;
  const current = await store.get(match.id);
  if (!current) return { status: 404, body: { error: "Commande introuvable" } };
  if (method === "GET") return { status: 200, body: { mode: "hq", command: present(current) } };
  if (method === "PATCH") {
    if (!writes(scopes)) return NO_SCOPE;
    try {
      rejectImpersonation(body);
    } catch (error) {
      return { status: error.status || 400, body: { error: error.message } };
    }
    return store.complete(match.id, body, { actorId, now: clock, scopes, human, email, ceoApprovers: Array.isArray(ceoApprovers) ? ceoApprovers : [] });
  }
  return { status: 404, body: { error: "Introuvable" } };
}
