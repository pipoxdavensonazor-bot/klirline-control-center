// Chaîne opérationnelle : la source est lue au moment de l'exécution.
// Le Centre ne rédige pas et ne relit pas le jeu figé. Il appelle un exécuteur HTTP,
// puis accepte le brouillon seulement si chaque affirmation tient dans le contenu récupéré.
import { randomBytes } from "node:crypto";
import { payloadSha256 } from "../core/execution/action-gate.js";
import { companyById } from "./companies.js";
import { mandatesFor } from "./bwn-mandates.js";
import { findRevised, presentDossier, saveDossier } from "./bwn-store.js";
import { verifyAll } from "./bwn-verify.js";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function fixtureMap(env) {
  if (!env.BWN_FIXTURE_HOSTS) return {};
  try {
    const parsed = JSON.parse(String(env.BWN_FIXTURE_HOSTS));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function hostsFor(company, env) {
  const extra = Array.isArray(fixtureMap(env)[company.id]) ? fixtureMap(env)[company.id].map(String) : [];
  return { allowed: [...company.sourceHosts, ...extra], http: new Set(extra) };
}

export async function fetchSource(url, company, env, fetchImpl) {
  let parsed;
  try {
    parsed = new URL(String(url || ""));
  } catch {
    fail(400, "URL illisible.");
  }
  if (parsed.username || parsed.password) fail(400, "URL avec identifiant refusée.");
  const hosts = hostsFor(company, env);
  if (!hosts.allowed.includes(parsed.hostname)) fail(403, "Hôte de source refusé pour cette entreprise.");
  const fixture = hosts.http.has(parsed.hostname);
  if (parsed.protocol === "http:" && !fixture) fail(403, "Source non chiffrée refusée.");
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && fixture)) fail(403, "Protocole de source refusé.");
  let response;
  try {
    response = await fetchImpl(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { accept: "text/html, text/plain", "user-agent": "klirline-control-center/bwn" },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    fail(502, "Source inaccessible.");
  }
  if (response.status >= 300 && response.status < 400) fail(502, "Redirection de source refusée.");
  if (response.status !== 200) fail(502, "Source inaccessible.");
  const type = String(response.headers.get("content-type") || "");
  if (!/text\/html|text\/plain/i.test(type)) fail(502, "Type de source refusé.");
  const content = await response.text();
  if (content.length < 40 || content.length > 1_000_000) fail(502, "Contenu de source hors limite.");
  return {
    url: parsed.toString(),
    retrievedAt: new Date().toISOString(),
    content,
    sha256: payloadSha256(content),
    bytes: Buffer.byteLength(content),
  };
}

function baseDossier(company, topic, mandates) {
  const now = new Date().toISOString();
  return {
    id: `dos_${randomBytes(8).toString("hex")}`,
    companyId: company.id,
    topic,
    status: "bloque",
    published: false,
    mandates,
    source: null,
    execution: null,
    claims: [],
    draft: null,
    agents: [],
    events: [],
    createdAt: now,
    updatedAt: now,
  };
}

function remember(dossier, event) {
  dossier.events.push(event);
  dossier.updatedAt = event.at;
}

export async function runChain({ session, url, topic, env = process.env, fetchImpl = globalThis.fetch }) {
  const company = companyById(session?.orgId);
  if (!company) fail(404, "Dossier introuvable.");
  if (!company.readers.includes(session.actorId)) fail(403, "Lecture refusée pour cet acteur.");
  const title = String(topic || "").trim();
  if (title.length < 8 || title.length > 140) fail(400, "Sujet de recherche trop court.");
  const mandates = mandatesFor(company.id);
  const dossier = baseDossier(company, title, mandates);
  dossier.agents = [{ actorId: session.actorId, role: "demande", executedBy: session.actorId }];
  remember(dossier, { at: dossier.createdAt, type: "demande", actorId: session.actorId, proof: { topic: title } });

  const endpoint = String(env.BWN_EXECUTOR_URL || "").trim();
  if (!endpoint) {
    remember(dossier, { at: new Date().toISOString(), type: "execution", actorId: "centre", proof: { connected: false, error: "Exécuteur non connecté." } });
    saveDossier(dossier, env);
    return { status: 503, dossier };
  }

  let source;
  try {
    source = await fetchSource(url, company, env, fetchImpl);
  } catch (error) {
    remember(dossier, { at: new Date().toISOString(), type: "source", actorId: "centre", proof: { url: String(url || ""), error: error.message, mandate: mandates.source.actorId } });
    saveDossier(dossier, env);
    const wrapped = new Error(error.message);
    wrapped.status = error.status || 502;
    wrapped.dossier = dossier;
    throw wrapped;
  }

  const prior = findRevised(company.id, source.sha256, env);
  if (prior) return { status: 200, dossier: prior, duplicate: true };

  dossier.source = source;
  remember(dossier, {
    at: source.retrievedAt,
    type: "source",
    actorId: "centre",
    proof: { url: source.url, retrievedAt: source.retrievedAt, sha256: source.sha256, bytes: source.bytes, mandate: mandates.source.actorId },
  });

  const requestBody = JSON.stringify({
    companyId: company.id,
    source: { url: source.url, retrievedAt: source.retrievedAt, sha256: source.sha256, content: source.content },
  });
  const startedAt = new Date().toISOString();
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: requestBody,
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    response = null;
  }
  if (!response || response.status !== 200) {
    remember(dossier, { at: new Date().toISOString(), type: "execution", actorId: "centre", proof: { connected: false, endpointHost: safeHost(endpoint), error: "Exécuteur injoignable." } });
    saveDossier(dossier, env);
    return { status: 503, dossier };
  }
  const raw = await response.text();
  const finishedAt = new Date().toISOString();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const execution = {
    provider: String(parsed?.provider || ""),
    model: String(parsed?.model || ""),
    kind: String(parsed?.kind || "non déclaré"),
    actorId: String(parsed?.actorId || ""),
    requestSha256: payloadSha256(requestBody),
    responseSha256: payloadSha256(raw),
    startedAt,
    finishedAt,
  };
  dossier.execution = execution;
  if (!parsed || execution.actorId !== mandates.draft.actorId || !execution.provider) {
    remember(dossier, { at: finishedAt, type: "execution", actorId: execution.actorId || "centre", proof: { ...execution, error: "Exécuteur hors du poste de rédaction." } });
    saveDossier(dossier, env);
    return { status: 409, dossier };
  }
  dossier.agents.push({ actorId: execution.actorId, role: "redaction", executedBy: execution.provider, model: execution.model, kind: execution.kind });
  remember(dossier, { at: finishedAt, type: "execution", actorId: execution.actorId, proof: execution });

  const verdict = verifyAll(parsed.claims, source.content);
  dossier.claims = verdict.results;
  const reviewedAt = new Date().toISOString();
  dossier.agents.push({
    actorId: mandates.review.actorId,
    role: "revision",
    executedBy: "centre",
    rule: "Chaque chiffre, chaque date et le sens de la variation doivent être dans la citation.",
  });
  remember(dossier, {
    at: reviewedAt,
    type: "verification",
    actorId: mandates.review.actorId,
    proof: { executedBy: "centre", accepted: verdict.ok, error: verdict.error || null, checked: dossier.claims.length },
  });
  if (!verdict.ok) {
    saveDossier(dossier, env);
    return { status: 409, dossier };
  }
  const sentences = verdict.results.map((claim) => claim.sentence);
  dossier.draft = { title, sentences, text: sentences.join("\n\n") };
  dossier.status = "brouillon_revise";
  remember(dossier, { at: new Date().toISOString(), type: "revision", actorId: mandates.review.actorId, proof: { executedBy: "centre", status: dossier.status, published: false } });
  saveDossier(dossier, env);
  return { status: 201, dossier };
}

function safeHost(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return "";
  }
}

export function dossierResponse(result) {
  return { ...presentDossier(result.dossier), duplicate: Boolean(result.duplicate) };
}
