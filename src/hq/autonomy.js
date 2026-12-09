// Politiques d'autonomie révocables. Elles ne remplacent pas l'approbation CEO
// d'une publication, d'un envoi, d'un paiement ou d'un déploiement.
// Arrêt global, quota, et reprise sans rejouer une action déjà consommée.
import { SAFE_ACTIONS } from "./authorize.js";

const FORBIDDEN = new Set(["publish", "send_external", "payment", "trading_order", "deploy", "merge", "push", "secret_change", "data_restore"]);

export const OFFICE_QUOTA = 24;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function createAutonomy() {
  return { policies: [], halted: false, haltReason: null, consumed: [] };
}

export function grant(registry, { id, agentId, actions, quota }, now = new Date()) {
  if (!id || !agentId || !Array.isArray(actions) || !Number.isInteger(quota) || quota < 1) fail(400, "Politique illisible.");
  if (actions.some((action) => FORBIDDEN.has(action))) fail(403, "Une politique d'autonomie ne peut pas autoriser une action sensible.");
  if (registry.policies.some((item) => item.id === id)) fail(409, "Politique déjà enregistrée.");
  const policy = { id, agentId, actions, quota, used: 0, revokedAt: null, grantedAt: now.toISOString() };
  registry.policies.push(policy);
  return policy;
}

export function revoke(registry, { id, authorId }, now = new Date()) {
  if (authorId !== "ceo") fail(403, "Seul le CEO révoque une politique.");
  const policy = registry.policies.find((item) => item.id === id);
  if (!policy) fail(404, "Politique introuvable.");
  policy.revokedAt = now.toISOString();
  return policy;
}

export function halt(registry, { authorId, reason }, now = new Date()) {
  if (authorId !== "ceo") fail(403, "Seul le CEO arrête le bureau.");
  registry.halted = true;
  registry.haltReason = { authorId, reason: String(reason || "").slice(0, 300), at: now.toISOString() };
  return registry.haltReason;
}

export function resume(registry, { authorId }, now = new Date()) {
  if (authorId !== "ceo") fail(403, "Seul le CEO reprend le bureau.");
  registry.halted = false;
  registry.resumedAt = now.toISOString();
  return { resumed: true, consumedKept: registry.consumed.length };
}

export function grantOffice(registry, people, now = new Date()) {
  for (const person of people) {
    if (person.human === true) continue;
    const id = `office-${person.id}`;
    if (registry.policies.some((item) => item.id === id)) continue;
    grant(registry, { id, agentId: person.id, actions: [...SAFE_ACTIONS], quota: OFFICE_QUOTA }, now);
  }
  return registry;
}

export function officeMay(registry, agentId, action) {
  if (!registry || registry.halted) return false;
  const policy = registry.policies.find((item) => item.agentId === agentId && !item.revokedAt);
  return Boolean(policy && policy.actions.includes(action));
}

export function consume(registry, { policyId, actionKey }) {
  if (registry.halted) fail(423, "Bureau arrêté. Aucune action ne part.");
  const policy = registry.policies.find((item) => item.id === policyId);
  if (!policy || policy.revokedAt) fail(403, "Politique absente ou révoquée.");
  const prior = registry.consumed.find((item) => item.actionKey === actionKey);
  if (prior) return { duplicate: true, policy };
  if (policy.used >= policy.quota) fail(429, "Quota d'autonomie atteint.");
  policy.used += 1;
  registry.consumed.push({ policyId, actionKey });
  return { duplicate: false, policy };
}
