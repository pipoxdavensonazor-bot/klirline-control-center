// Registre des décisions. Une suggestion d'agent n'est pas une décision.
// Seule l'autorité prévue (CEO pour une publication) peut l'adopter. Une révision
// incrémente la version et marque les tâches liées à réévaluer.

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function createRegister() {
  return { suggestions: [], decisions: [], links: [] };
}

export function suggest(register, { agentId, scope, statement }, now = new Date()) {
  if (!agentId || !scope || !String(statement || "").trim()) fail(400, "Suggestion incomplète.");
  const item = {
    id: `sug-${register.suggestions.length + 1}`,
    agentId,
    scope,
    statement: String(statement).trim().slice(0, 500),
    at: now.toISOString(),
    official: false,
  };
  register.suggestions.push(item);
  return item;
}

function mayDecide(authorId, authority, scope) {
  if (scope === "publication" || scope === "argent" || scope === "production") return authorId === "ceo" && authority === "ceo";
  return authority === "ceo" || authority === "superieur";
}

export function adopt(register, { suggestionId, authorId, authority, scope }, now = new Date()) {
  const suggestion = register.suggestions.find((item) => item.id === suggestionId);
  if (!suggestion) fail(404, "Suggestion introuvable.");
  if (suggestion.official) fail(409, "Déjà une décision.");
  if (!mayDecide(authorId, authority, scope || suggestion.scope)) fail(403, "Cette autorité ne peut pas décider ce périmètre.");
  const decision = {
    id: `dec-${register.decisions.length + 1}`,
    authorId,
    authority,
    scope: scope || suggestion.scope,
    statement: suggestion.statement,
    version: 1,
    at: now.toISOString(),
    suggestionId: suggestion.id,
    history: [],
  };
  register.decisions.push(decision);
  return decision;
}

export function linkTask(register, { decisionId, taskId }) {
  if (!register.decisions.some((item) => item.id === decisionId)) fail(404, "Décision introuvable.");
  register.links.push({ decisionId, taskId, reevaluate: false });
}

export function revise(register, { decisionId, authorId, authority, statement }, now = new Date()) {
  const decision = register.decisions.find((item) => item.id === decisionId);
  if (!decision) fail(404, "Décision introuvable.");
  if (!mayDecide(authorId, authority, decision.scope)) fail(403, "Révision refusée.");
  decision.history.push({ version: decision.version, statement: decision.statement, at: decision.at, authorId: decision.authorId });
  decision.version += 1;
  decision.statement = String(statement).trim().slice(0, 500);
  decision.authorId = authorId;
  decision.at = now.toISOString();
  for (const link of register.links.filter((item) => item.decisionId === decisionId)) link.reevaluate = true;
  return decision;
}
