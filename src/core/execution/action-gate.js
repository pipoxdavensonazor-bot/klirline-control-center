// CORE — Garde des outils sensibles (revue indépendante PR #21, point 1).
//
// Toute fonction capable d'envoyer, publier, payer, passer un ordre, fusionner, pousser, déployer,
// toucher un secret, restaurer, changer des droits ou créer un compte passe par ce garde. Le garde
// demande au Centre l'autorisation de CETTE action (POST /api/hq/commands/:id/authorize) AVANT
// d'appeler l'outil. Sans réponse 200 { authorized: true } explicite, l'outil n'est PAS appelé :
// refus, erreur réseau, réponse illisible, catégorie inconnue ou méthode non cartographiée = refus
// (fail closed). Le garde ne réessaie jamais seul une action dont le résultat est incertain.
//
// Sécurité : le claimToken vient du bail (propriété non énumérable) et n'est jamais journalisé.
import { createHash } from "node:crypto";
import { ExecutionError } from "./provider.js";
import { ACTION_CATEGORIES, SAFE_ACTIONS, isKnownAction, isSensitive } from "../../hq/authorize.js";

export class ActionDenied extends ExecutionError {
  constructor(message, details = {}) {
    super(message, 403, details);
    this.name = "ActionDenied";
  }
}

export function payloadSha256(payload) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  return createHash("sha256").update(text).digest("hex");
}

// t148u : demande d'approbation (préparation). Décrit l'action exacte pour le bouton du Bureau ;
// ne donne aucun droit. Renvoie { id, fingerprint, status } ou lève ActionDenied.
export async function requestApproval(transport, lease, category, action) {
  if (!isKnownAction(category)) throw new ActionDenied(`Catégorie d'action inconnue (${String(category).slice(0, 40)}) : refus par défaut.`, { category });
  if (typeof transport !== "function" || !lease?.commandId || !lease.attemptId || !lease.claimToken) {
    throw new ActionDenied("Bail ou transport absent : refus par défaut.", { category });
  }
  const response = await transport("POST", `/api/hq/commands/${encodeURIComponent(lease.commandId)}/request-approval`, {
    attemptId: lease.attemptId,
    claimToken: lease.claimToken,
    category,
    action: action || {},
  });
  if (![200, 201].includes(response?.status) || !response?.body?.request) {
    throw new ActionDenied(response?.body?.error || `Demande d'approbation refusée (HTTP ${response?.status}).`, { category, status: response?.status });
  }
  return response.body.request;
}

// Demande l'autorisation au Centre. Renvoie la réponse si autorisée, lève ActionDenied sinon.
export async function authorizeAction(transport, lease, category, action) {
  if (!isKnownAction(category)) throw new ActionDenied(`Catégorie d'action inconnue (${String(category).slice(0, 40)}) : refus par défaut.`, { category });
  if (typeof transport !== "function" || !lease?.commandId || !lease.attemptId || !lease.claimToken) {
    throw new ActionDenied("Bail ou transport absent : refus par défaut.", { category });
  }
  let response;
  try {
    response = await transport("POST", `/api/hq/commands/${encodeURIComponent(lease.commandId)}/authorize`, {
      attemptId: lease.attemptId,
      claimToken: lease.claimToken,
      category,
      action: action || {},
    });
  } catch (error) {
    throw new ActionDenied(`Autorisation injoignable : refus par défaut (${String(error?.message || error).slice(0, 120)}).`, { category });
  }
  if (response?.status !== 200 || response?.body?.authorized !== true) {
    throw new ActionDenied(response?.body?.error || `Autorisation refusée (HTTP ${response?.status}).`, { category, status: response?.status });
  }
  return response.body;
}

// Exécute un outil sensible seulement après autorisation. execute(action) n'est appelé qu'une fois,
// et jamais si l'autorisation échoue.
export async function runGuardedAction({ transport, lease, category, action, execute }) {
  if (typeof execute !== "function") throw new ActionDenied("Outil absent.", { category });
  const grant = await authorizeAction(transport, lease, category, action);
  const value = await execute(action);
  return { grant: { category, approvalId: grant.approvalId || null, required: grant.required === true }, value };
}

// Enveloppe un connecteur : chaque méthode doit être cartographiée vers une catégorie de la liste
// fermée. Méthode non cartographiée = refus (aucun appel). describe(method, args) construit la
// description canonique { target, summary, payloadSha256 } que le CEO a approuvée.
export function guardConnector(connector, categories, { transport, lease, describe } = {}) {
  const map = Object.freeze({ ...(categories || {}) });
  for (const [method, category] of Object.entries(map)) {
    if (!ACTION_CATEGORIES.includes(category)) throw new ActionDenied(`Méthode ${method} : catégorie inconnue (${category}).`);
  }
  return new Proxy({}, {
    get(_target, method) {
      if (typeof method !== "string") return undefined;
      return async (...args) => {
        const category = map[method];
        if (!category) throw new ActionDenied(`Méthode non cartographiée (${method}) : refus par défaut.`, { method });
        if (typeof connector?.[method] !== "function") throw new ActionDenied(`Méthode absente (${method}).`, { method });
        const action = typeof describe === "function" ? describe(method, args) : {};
        if (SAFE_ACTIONS.includes(category)) {
          await authorizeAction(transport, lease, category, action);
          return connector[method](...args);
        }
        if (!isSensitive(category)) throw new ActionDenied(`Catégorie non classée (${category}) : refus par défaut.`, { method });
        const { value } = await runGuardedAction({ transport, lease, category, action, execute: () => connector[method](...args) });
        return value;
      };
    },
  });
}
