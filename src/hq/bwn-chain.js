// Parcours Black Wall News, article de test, destination de prévisualisation seulement.
// Ordre : veille → sélection → vérification → rédaction → révision
// → publication autorisée → vérification de l'URL → bilan.
// « Publié » n'est jamais posé. L'URL de prévisualisation n'est émise qu'après
// l'autorisation réelle du Centre (decideAuthorize), et une seule fois.
import { payloadSha256 } from "../core/execution/action-gate.js";
import { decideAuthorize } from "./authorize.js";
import { consume } from "./autonomy.js";

export const BWN_STEPS = Object.freeze(["veille", "selection", "verification", "redaction", "revision", "publication", "verification_url", "bilan"]);
export const PREVIEW_PREFIX = "http://127.0.0.1/preview/bwn/";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function editionId(title) {
  return `bwn-${payloadSha256(String(title || "").trim().toLowerCase()).slice(0, 12)}`;
}

export function previewUrl(id) {
  return `${PREVIEW_PREFIX}${id}`;
}

export function createChain() {
  return { editions: [] };
}

export function openEdition(chain, { title, body, sources }, now = new Date()) {
  const name = String(title || "").trim();
  const text = String(body || "").trim();
  if (name.length < 8) fail(400, "Titre d'article trop court.");
  if (text.length < 40) fail(400, "Corps d'article trop court pour une preuve.");
  if (!Array.isArray(sources) || sources.length < 1) fail(400, "La veille exige au moins une source.");
  const id = editionId(name);
  const existing = chain.editions.find((item) => item.id === id);
  if (existing) return { edition: existing, duplicate: true };
  const edition = {
    id,
    title: name,
    body: text,
    contentHash: payloadSha256(text),
    sources: sources.map((item) => String(item).slice(0, 300)),
    test: true,
    destination: "preview",
    published: false,
    status: "ouvert",
    blocked: null,
    reevaluate: false,
    steps: {},
    openedAt: now.toISOString(),
  };
  chain.editions.push(edition);
  return { edition, duplicate: false };
}

function previousReady(edition, step) {
  const index = BWN_STEPS.indexOf(step);
  if (index < 0) fail(400, "Étape inconnue.");
  for (const prior of BWN_STEPS.slice(0, index)) {
    if (edition.steps[prior]?.outcome !== "prouve") fail(409, `Étape précédente non prouvée (${prior}).`);
  }
}

export function prove(edition, step, proof, actorId, now = new Date()) {
  if (!BWN_STEPS.includes(step) || step === "publication" || step === "verification_url") fail(400, "Cette étape ne se prouve pas par ce chemin.");
  if (edition.published) fail(409, "État incohérent : un article de test ne peut pas être publié.");
  const key = String(proof?.idempotencyKey || `${step}:${actorId}`);
  const current = edition.steps[step];
  if (current?.outcome === "prouve") {
    if (current.idempotencyKey === key) return { edition, duplicate: true };
    fail(409, "Cette étape est déjà prouvée.");
  }
  previousReady(edition, step);
  if (proof?.outcome === "echec") {
    edition.steps[step] = { outcome: "echec", actorId, at: now.toISOString(), note: String(proof.note || "").slice(0, 300), idempotencyKey: key };
    edition.blocked = step;
    edition.status = "bloque";
    return { edition, duplicate: false };
  }
  if (step === "veille" && !edition.sources.length) fail(400, "Veille sans source.");
  if (step === "verification" && proof?.sourced !== true) fail(400, "La vérification exige sourced: true, ou un échec explicite.");
  if (step === "bilan" && edition.steps.verification_url?.outcome !== "prouve") fail(409, "Le bilan attend une URL de prévisualisation vérifiée.");
  edition.steps[step] = { outcome: "prouve", actorId, at: now.toISOString(), note: String(proof?.note || "").slice(0, 300), idempotencyKey: key };
  edition.blocked = null;
  if (edition.status === "bloque") edition.status = "ouvert";
  if (step === "bilan") edition.status = "bilan";
  return { edition, duplicate: false };
}

export function publicationAction(edition) {
  return {
    target: previewUrl(edition.id),
    summary: `Prévisualisation de test : ${edition.title}`.slice(0, 500),
    payloadSha256: edition.contentHash,
  };
}

export function publishPreview(edition, command, { actorId, now = new Date(), registry = null, policyId = null, credentialOk = true } = {}) {
  if (edition.published) fail(409, "État incohérent.");
  const existing = edition.steps.publication;
  if (existing?.outcome === "prouve") return { edition, duplicate: true, previewUrl: existing.previewUrl, authorized: true };
  previousReady(edition, "publication");
  if (registry?.halted) {
    edition.steps.publication = { outcome: "refuse", at: now.toISOString(), error: "Bureau arrêté." };
    edition.blocked = "publication";
    edition.status = "bloque";
    return { edition, duplicate: false, previewUrl: null, authorized: false };
  }
  if (policyId) {
    try {
      consume(registry, { policyId, actionKey: `bwn-preview:${edition.id}` });
    } catch (error) {
      edition.steps.publication = { outcome: "refuse", at: now.toISOString(), error: error.message };
      edition.blocked = "publication";
      edition.status = "bloque";
      return { edition, duplicate: false, previewUrl: null, authorized: false, error: error.message };
    }
  }
  const action = publicationAction(edition);
  const decision = decideAuthorize(command, { attemptId: "preview", category: "publish", action }, { now, actorId }, credentialOk);
  if (decision.body?.authorized !== true) {
    edition.steps.publication = { outcome: "refuse", at: now.toISOString(), error: decision.body?.error || "Autorisation refusée." };
    edition.blocked = "publication";
    edition.status = "bloque";
    return { edition, duplicate: false, previewUrl: null, authorized: false, decision };
  }
  const url = previewUrl(edition.id);
  edition.steps.publication = {
    outcome: "prouve",
    actorId,
    at: now.toISOString(),
    previewUrl: url,
    fingerprint: decision.body.fingerprint,
    approvalId: decision.body.approvalId,
    idempotencyKey: `publication:${edition.id}`,
  };
  edition.published = false;
  edition.blocked = null;
  edition.status = "previsualisation_autorisee";
  return { edition, duplicate: false, previewUrl: url, authorized: true, decision };
}

export function verifyPreview(edition, { url, contentHash, actorId }, now = new Date()) {
  const published = edition.steps.publication;
  if (published?.outcome !== "prouve") fail(409, "Pas de prévisualisation autorisée à vérifier.");
  if (edition.steps.verification_url?.outcome === "prouve") return { edition, duplicate: true, verified: true };
  const expected = previewUrl(edition.id);
  if (url !== expected || url.includes("blackwallnews.com")) {
    edition.steps.verification_url = { outcome: "echec", at: now.toISOString(), actorId, note: "URL différente de la prévisualisation locale." };
    edition.blocked = "verification_url";
    edition.status = "bloque";
    edition.published = false;
    return { edition, duplicate: false, verified: false };
  }
  if (contentHash !== edition.contentHash) {
    edition.steps.verification_url = { outcome: "echec", at: now.toISOString(), actorId, note: "L'empreinte ne correspond plus au texte approuvé." };
    edition.blocked = "verification_url";
    edition.status = "bloque";
    edition.published = false;
    return { edition, duplicate: false, verified: false };
  }
  edition.steps.verification_url = { outcome: "prouve", at: now.toISOString(), actorId, url, contentHash };
  edition.published = false;
  edition.blocked = null;
  edition.status = "previsualisation_verifiee";
  return { edition, duplicate: false, verified: true };
}

export function displayStatus(edition) {
  if (edition.published) return "incoherent";
  if (edition.blocked) return "bloque";
  if (edition.steps.verification_url?.outcome === "prouve") return "previsualisation_verifiee";
  if (edition.steps.publication?.outcome === "prouve") return "previsualisation_autorisee";
  return edition.status;
}
