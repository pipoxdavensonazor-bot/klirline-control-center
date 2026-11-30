// CORE — Fournisseur « grok-bot-poll » : pont HQ du Centre <-> agent Grok Bot (Office Klirline).
//
// Mécanisme réel (vérifié, KCO-2026-EXECUTION-001) : Grok Bot n'expose pas d'API entrante
// programmable qui renverrait un résultat. Il s'exécute quand une routine le réveille (cron, au
// plus toutes les 5 min, ou webhook) ou quand on lui parle. Le Centre ne « pousse » donc pas le
// travail : il le met à disposition (mission « ready »), et l'agent le PREND (poll + claim
// atomique), l'exécute, puis le RAPPORTE (livrable + passage en revue) par l'API HQ, avec la
// preuve de sa tentative (attemptId + claimToken). La validation reste humaine.
//
// Sécurité : le claimToken ne sort jamais de l'objet lease ; il n'est ni journalisé ni renvoyé
// par status/collect. Toutes les règles (lecture avant écriture, isolation d'organisation, bail,
// double exécution, validation humaine) restent appliquées côté serveur par le Worker.
import { ExecutionError, OUTPUT_KINDS, registerProvider, stateFromMission } from "./provider.js";
import { authorizeAction, requestApproval, runGuardedAction } from "./action-gate.js";

export const PROVIDER_ID = "grok-bot-poll";
export const DELIVERABLE_MAX = 4000; // limite serveur actuelle (missions.js) ; non modifiée.
const REF_PATTERN = /^\[([A-Z][A-Z0-9]{1,9}-[0-9]{3})\]/;

function check(response, expected, what) {
  if (!expected.includes(response.status)) {
    throw new ExecutionError(`${what} : HTTP ${response.status} ${response.body?.error || ""}`.trim(), response.status, { reason: response.body?.reason });
  }
  return response.body;
}

function refOf(mission) {
  return { provider: PROVIDER_ID, missionId: mission.id, reference: mission.objective?.match(REF_PATTERN)?.[1] || null };
}

// Vue sans secret d'une mission, commune à status et collect.
function summarize(mission) {
  return {
    provider: PROVIDER_ID,
    missionId: mission.id,
    reference: refOf(mission).reference,
    state: stateFromMission(mission.status),
    missionStatus: mission.status,
    ownerSlug: mission.ownerSlug,
    validatorId: mission.validatorId,
    tasks: (mission.tasks || []).map((task) => ({ id: task.id, status: task.status, attempts: task.attempts, maxAttempts: task.maxAttempts, attemptId: task.attemptId || null, commandId: task.commandId || null })),
    updatedAt: mission.updatedAt,
  };
}

// transport : (method, path, body) => { status, body } (voir transport.js).
// agentSlug : agent du roster servi par ce fournisseur (identité d'exécution = même slug).
export function grokBotPollProvider({ transport, agentSlug = "office-klirline" } = {}) {
  if (typeof transport !== "function") throw new ExecutionError("Transport manquant.", 500);

  async function getMission(missionId) {
    return check(await transport("GET", `/api/hq/missions/${encodeURIComponent(missionId)}`), [200], "Lecture de la mission").mission;
  }

  return {
    id: PROVIDER_ID,
    agentSlug,

    // ---------- Côté Centre ----------
    // order : { reference: "FIN-001", objective, successCriterion }
    // Idempotence : une mission non terminale portant déjà « [référence] » est renvoyée telle
    // quelle (outcome « duplicate »). La garantie forte contre la double EXÉCUTION reste le bail
    // atomique de la tâche (Durable Object), pas cette recherche.
    async dispatch(order) {
      const reference = String(order?.reference || "");
      if (!/^[A-Z][A-Z0-9]{1,9}-[0-9]{3}$/.test(reference)) throw new ExecutionError("Référence de mission invalide (ex. FIN-001).", 400);
      const objective = `[${reference}] ${String(order?.objective || "").trim()}`;
      const listed = check(await transport("GET", "/api/hq/missions"), [200], "Liste des missions").missions || [];
      const open = listed.find((mission) => refOf(mission).reference === reference && !["done", "failed", "cancelled"].includes(mission.status));
      if (open) return { outcome: "duplicate", ref: refOf(open), state: stateFromMission(open.status) };
      const created = check(await transport("POST", "/api/hq/missions", { objective, successCriterion: String(order?.successCriterion || "").trim(), ownerSlug: agentSlug }), [201], "Création de la mission").mission;
      const ready = check(await transport("POST", `/api/hq/missions/${created.id}/transition`, { status: "ready" }), [200], "Mise en file").mission;
      return { outcome: "created", ref: refOf(ready), state: stateFromMission(ready.status) };
    },

    async status(ref) {
      return summarize(await getMission(ref.missionId));
    },

    async collect(ref) {
      const mission = await getMission(ref.missionId);
      return {
        ...summarize(mission),
        deliverables: (mission.deliverables || []).map((item) => ({ id: item.id, taskId: item.taskId, version: item.version, state: item.state, executionKind: item.executionKind, contentHash: item.contentHash, contentHashMatches: item.contentHashMatches, createdBy: item.createdBy, createdAt: item.createdAt, body: item.body })),
        approvalRequest: mission.approvalRequest || null,
        approvals: mission.approvals || [],
        events: mission.events || [],
      };
    },

    async cancel(ref) {
      const mission = check(await transport("POST", `/api/hq/missions/${ref.missionId}/transition`, { status: "cancelled" }), [200], "Annulation").mission;
      return { state: stateFromMission(mission.status) };
    },

    // ---------- Côté agent ----------
    // Missions de cet agent avec une tâche à faire (file d'attente, reprise, retravail).
    async poll() {
      const listed = check(await transport("GET", "/api/hq/missions"), [200], "Poll").missions || [];
      return listed
        .filter((mission) => mission.ownerSlug === agentSlug && ["ready", "running", "rework", "blocked"].includes(mission.status))
        .filter((mission) => (mission.tasks || []).some((task) => task.ownerSlug === agentSlug && task.status !== "done"))
        .map(refOf);
    },

    // Prise atomique. Renvoie null si la tâche est déjà tenue par une tentative vivante (pas de
    // double exécution). Après expiration du bail (30 min sans heartbeat), une nouvelle prise
    // renvoie reason « reclaimed » : c'est la reprise après interruption.
    async claim(ref) {
      const mission = await getMission(ref.missionId);
      const task = (mission.tasks || []).find((item) => item.ownerSlug === agentSlug && item.status !== "done");
      if (!task) return null;
      const response = await transport("POST", `/api/hq/missions/${mission.id}/tasks/${task.id}/start`, {});
      const body = check(response, [200, 201], "Prise de la tâche");
      if (!body.started) return null;
      const started = body.mission.tasks.find((item) => item.id === task.id);
      const claimToken = body.claimToken;
      const lease = {
        provider: PROVIDER_ID,
        missionId: mission.id,
        taskId: task.id,
        commandId: started.commandId,
        attemptId: body.attemptId,
        reason: body.reason,
        instructions: { reference: refOf(mission).reference, title: mission.title, objective: mission.objective, successCriterion: mission.successCriterion, request: mission.request },
      };
      // Le jeton est non énumérable : JSON.stringify(lease) et console.log ne l'affichent pas.
      Object.defineProperty(lease, "claimToken", { value: claimToken, enumerable: false });
      return lease;
    },

    async heartbeat(lease) {
      const body = check(await transport("POST", `/api/hq/commands/${lease.commandId}/heartbeat`, { attemptId: lease.attemptId, claimToken: lease.claimToken }), [200], "Heartbeat");
      return { leaseUntil: body.command?.claim?.leaseUntil || body.leaseUntil || null, outcome: body.outcome || null };
    },

    // Revue PR #21 (point 1) : autorisation au moment de l'action. À appeler JUSTE AVANT tout outil
    // sensible (envoi, publication, paiement, ordre, fusion, push, déploiement, secret, restauration,
    // droits, création de compte). Sans autorisation, l'outil n'est pas appelé (ActionDenied).
    async authorize(lease, category, action) {
      return authorizeAction(transport, lease, category, action);
    },

    // t148u : décrire l'action exacte à faire approuver par le CEO (bouton du Bureau).
    async requestApproval(lease, category, action) {
      return requestApproval(transport, lease, category, action);
    },

    async runSensitive(lease, category, action, execute) {
      return runGuardedAction({ transport, lease, category, action, execute });
    },

    // output : { body, kind: "agent"|..., costCents? }
    async deliver(lease, output) {
      const text = String(output?.body || "").trim();
      if (text.length < 8) throw new ExecutionError("Livrable vide.", 400);
      if (text.length > DELIVERABLE_MAX) throw new ExecutionError(`Livrable de ${text.length} caractères : limite ${DELIVERABLE_MAX}.`, 400);
      const kind = String(output?.kind || "");
      if (!OUTPUT_KINDS.includes(kind)) throw new ExecutionError("Nature d'exécution inconnue.", 400);
      const delivered = check(await transport("POST", `/api/hq/missions/${lease.missionId}/deliverables`, {
        taskId: lease.taskId,
        body: text,
        result: output?.result ? String(output.result).slice(0, 300) : null,
        executionKind: `${kind}:${PROVIDER_ID}`,
        attemptId: lease.attemptId,
        claimToken: lease.claimToken,
      }), [200], "Livrable").mission;
      const open = (delivered.tasks || []).some((task) => task.status !== "done");
      if (open) return { state: stateFromMission(delivered.status) };
      const review = check(await transport("POST", `/api/hq/missions/${lease.missionId}/transition`, { status: "in_review" }), [200], "Passage en revue").mission;
      return { state: stateFromMission(review.status), approvalHash: review.approvalRequest?.hash || null };
    },
  };
}

registerProvider(PROVIDER_ID, (options) => grokBotPollProvider(options));
