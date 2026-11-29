// CORE — Interface commune des fournisseurs d'exécution (KCO-2026-EXECUTION-001 §4).
// Un fournisseur fait passer une mission du Centre à un agent réel, puis rapporte le résultat au
// Centre. Le Centre reste la source de vérité : statut, bail, livrable, empreinte, validation.
// Aucun fournisseur ne valide ni ne clôt une mission : la validation reste humaine (A3).
//
// Contrat (toutes les méthodes sont asynchrones et ne journalisent jamais claimToken) :
//   Côté Centre (identité qui ordonne, p. ex. le CEO) :
//     dispatch(order)  -> { outcome: "created"|"duplicate", ref }   ordonner une exécution
//     status(ref)      -> { state, ... }                            état normalisé
//     collect(ref)     -> { state, deliverables, approvalRequest }  résultat à présenter à l'humain
//     cancel(ref)      -> { state }                                 annuler (avant clôture)
//   Côté agent (identité d'exécution, scope « work ») :
//     poll()           -> [ref]                                     missions prêtes pour cet agent
//     claim(ref)       -> lease | null                              prise atomique (null = déjà tenue)
//     heartbeat(lease) -> { leaseUntil }                            prolonger le bail
//     deliver(lease, output) -> { state }                           consigner le résultat
//
// Pour ajouter un fournisseur plus tard : implémenter ces méthodes et l'inscrire dans PROVIDERS.
// Aucun autre fournisseur n'est développé ici (mandat : interface seulement).

export const PROVIDER_METHODS = ["dispatch", "status", "collect", "cancel", "poll", "claim", "heartbeat", "deliver"];

// États normalisés, indépendants du fournisseur.
export const EXECUTION_STATES = ["queued", "running", "blocked", "awaiting_review", "rework", "done", "failed", "cancelled", "unknown"];

const MISSION_TO_STATE = {
  qualify: "queued",
  ready: "queued",
  running: "running",
  blocked: "blocked",
  in_review: "awaiting_review",
  rework: "rework",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
};

export function stateFromMission(status) {
  return MISSION_TO_STATE[status] || "unknown";
}

// Nature de l'exécution déclarée sur le livrable. Liste fermée : on ne fait pas passer un
// script pour un agent, ni une simulation pour une exécution réelle.
export const OUTPUT_KINDS = ["agent", "deterministic-script", "manual", "simulation"];

export class ExecutionError extends Error {
  constructor(message, status = 500, details = {}) {
    super(message);
    this.name = "ExecutionError";
    this.status = status;
    this.details = details;
  }
}

export function assertProvider(provider) {
  if (!provider || typeof provider !== "object") throw new ExecutionError("Fournisseur absent.", 500);
  if (typeof provider.id !== "string" || !/^[a-z0-9-]{3,40}$/.test(provider.id)) throw new ExecutionError("Identifiant de fournisseur invalide.", 500);
  const missing = PROVIDER_METHODS.filter((name) => typeof provider[name] !== "function");
  if (missing.length) throw new ExecutionError(`Méthodes manquantes : ${missing.join(", ")}.`, 500);
  return provider;
}

// Registre des fabriques. Clé = identifiant du fournisseur. Un seul fournisseur pour l'instant.
const FACTORIES = new Map();

export function registerProvider(id, factory) {
  if (FACTORIES.has(id)) throw new ExecutionError(`Fournisseur déjà inscrit : ${id}.`, 500);
  FACTORIES.set(id, factory);
}

export function createProvider(id, options) {
  const factory = FACTORIES.get(id);
  if (!factory) throw new ExecutionError(`Fournisseur inconnu : ${id}.`, 400);
  return assertProvider(factory(options));
}

export function providerIds() {
  return [...FACTORIES.keys()];
}

// Retire les champs secrets d'un objet avant journalisation ou affichage.
export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = /token|secret|password|assertion|authorization/i.test(key) ? "[masqué]" : redact(item);
  }
  return out;
}
