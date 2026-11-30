// Revue indépendante PR #21 (t144u) — autorisation AU MOMENT DE L'ACTION. Contre-épreuves :
// une action sensible est refusée AVANT exécution (le connecteur simulé n'est jamais appelé), seul le
// CEO approuve, catégorie inconnue = refus, approbation liée à une action précise et non réutilisable.
// 100 % local : dispatchHq + dépôt en mémoire, et un contrôle Durable Object (Miniflare, SQLite local).
// Aucun réseau sortant, aucun secret, aucun appel payant. Usage : node scripts/hq-autorisation-action.mjs [ID ...]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dispatchHq } from "../src/hq/dispatch.js";
import { memoryHqStore } from "../src/hq/memory-store.js";
import { inProcessTransport } from "../src/core/execution/transport.js";
import { ActionDenied, guardConnector, payloadSha256, runGuardedAction } from "../src/core/execution/action-gate.js";
import { grokBotPollProvider } from "../src/core/execution/grok-bot-poll.js";
import { ACTION_CATEGORIES, SENSITIVE_ACTIONS, approverStatus } from "../src/hq/authorize.js";
import { DELEGATIONS } from "../src/internal/klirline/delegations.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const only = new Set(process.argv.slice(2));
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const assert = (c, m) => { if (!c) throw new Error(m); };
const NOW = new Date("2026-11-30T14:00:00.000Z");
const LATER = new Date(NOW.getTime() + 25 * 3600 * 1000);

const CEO = { actorId: "ceo", scopes: ["work", "review"], human: true, orgId: "klirline", email: "ceo@example.test" };
const COO = { actorId: "coo", scopes: ["work", "review"], human: true, orgId: "klirline", email: "coo@example.test" };
const AGENT = { actorId: "office-poll", scopes: ["work"], human: false, orgId: "klirline" }; // t146u A3b : poll délégué (CLAIM_DELEGATES)
const REVIEW_MACHINE = { actorId: "office-klirline", scopes: ["work", "review"], human: false, orgId: "klirline" };
const ORG_B_CEO = { actorId: "ceo", scopes: ["work", "review"], human: true, orgId: "org-b" };
const ORG_B_AGENT = { actorId: "office-klirline", scopes: ["work"], human: false, orgId: "org-b" };

// Comme le Worker : une erreur portant un statut devient une réponse HTTP de ce statut.
async function call(store, who, method, pathname, body = null, now = NOW) {
  const [p, query = ""] = pathname.split("?");
  try {
    return await dispatchHq(store, { method, pathname: p, searchParams: new URLSearchParams(query), body, now, ...who });
  } catch (error) {
    if (!error.status) throw error;
    return { status: error.status, body: { error: error.message } };
  }
}
const create = (store, who, text, extra = {}) => call(store, who, "POST", "/api/hq/command", { text, ...extra });

// Connecteur externe SIMULÉ : compte ses appels. Il ne contacte rien. S'il est appelé alors qu'il ne
// devait pas l'être, le test échoue.
function fakeMailer() {
  const calls = [];
  return { calls, send: async (to, body) => { calls.push({ to, body }); return { id: `simulé-${calls.length}` }; }, read: async () => ["simulé"] };
}
function leaseOf(claim) {
  const lease = { commandId: claim.body.command.id, attemptId: claim.body.command.claim.attemptId };
  Object.defineProperty(lease, "claimToken", { value: claim.body.claimToken, enumerable: false });
  return lease;
}
function transportFor(store, who, now = NOW) {
  return inProcessTransport(dispatchHq, store, who, () => now);
}
async function expectDenied(promise, pattern, label) {
  try {
    await promise;
  } catch (error) {
    assert(error instanceof ActionDenied, `${label} : erreur inattendue ${error?.name} ${error?.message}`);
    if (pattern) assert(pattern.test(error.message), `${label} : message ${error.message}`);
    return error;
  }
  throw new Error(`${label} : action autorisée à tort`);
}
const MAIL = { target: "prospect@example.test", summary: "Relance KlirProspect n°1", payloadSha256: payloadSha256("Bonjour, ceci est la relance approuvée.") };

test("A1", "Claim : une commande à risque non approuvée est refusée AVANT toute exécution (409 approval_required), état inchangé ; purpose inconnu → 400", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Envoyer les 4 courriels KlirProspect du 30 novembre");
  const id = created.body.command.id;
  assert(created.body.command.risk.actions.includes("send_external"), JSON.stringify(created.body.command.risk));
  for (const body of [{}, { purpose: "execute" }]) {
    const claim = await call(store, AGENT, "POST", `/api/hq/commands/${id}/claim`, body);
    assert(claim.status === 409 && claim.body.outcome === "approval_required" && !claim.body.claimToken, `claim ${JSON.stringify(body)} : ${claim.status} ${claim.body.outcome}`);
  }
  const after = await store.get(id);
  assert(after.status === "pending" && after.claim === null, `état modifié : ${after.status}`);
  assert((await call(store, AGENT, "POST", `/api/hq/commands/${id}/claim`, { purpose: "tout" })).status === 400, "purpose inconnu accepté");
  // Une commande sans risque se prend normalement (autonomie préservée).
  const safe = await create(store, CEO, "Préparer le plan de la semaine");
  const ok = await call(store, AGENT, "POST", `/api/hq/commands/${safe.body.command.id}/claim`, {});
  assert(ok.status === 200 && ok.body.outcome === "issued", `claim sans risque : ${ok.status}`);
});

test("A2", "Démonstration d'un refus réel avant action : bail de préparation, l'agent tente l'envoi → ActionDenied, le connecteur simulé n'est JAMAIS appelé", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Envoyer les 4 courriels KlirProspect du 30 novembre");
  const claim = await call(store, AGENT, "POST", `/api/hq/commands/${created.body.command.id}/claim`, { purpose: "prepare" });
  assert(claim.status === 200 && claim.body.command.claim.purpose === "prepare", `préparation : ${claim.status}`);
  const lease = leaseOf(claim);
  const mailer = fakeMailer();
  const transport = transportFor(store, AGENT);
  await expectDenied(runGuardedAction({ transport, lease, category: "send_external", action: MAIL, execute: () => mailer.send(MAIL.target, "x") }), /Approbation du CEO requise/, "runGuardedAction");
  const guarded = guardConnector(mailer, { send: "send_external", read: "read" }, { transport, lease, describe: () => MAIL });
  await expectDenied(guarded.send(MAIL.target, "x"), /Approbation du CEO requise/, "guardConnector.send");
  const provider = grokBotPollProvider({ transport });
  await expectDenied(provider.runSensitive(lease, "send_external", MAIL, () => mailer.send(MAIL.target, "x")), /Approbation/, "provider.runSensitive");
  assert(mailer.calls.length === 0, `connecteur appelé ${mailer.calls.length} fois malgré le refus`);
  const read = await guarded.read();
  assert(read[0] === "simulé", "lecture (sans risque) bloquée à tort");
  // Erreur réseau ou réponse illisible = refus (fail closed), sans appel.
  await expectDenied(runGuardedAction({ transport: async () => { throw new Error("réseau coupé"); }, lease, category: "send_external", action: MAIL, execute: () => mailer.send() }), /injoignable/, "réseau");
  await expectDenied(runGuardedAction({ transport: async () => ({ status: 200, body: { ok: true } }), lease, category: "send_external", action: MAIL, execute: () => mailer.send() }), null, "réponse illisible");
  assert(mailer.calls.length === 0, "connecteur appelé après une erreur de transport");
  const audit = await store.auditList(50);
  assert(audit.some((entry) => entry.action.endsWith("/authorize") && entry.result.outcome === "denied"), "refus non journalisé");
  assert(!JSON.stringify(audit).includes(claim.body.claimToken), "jeton dans le journal");
});

test("A3", "Approbation réservée au CEO : humain non-CEO (coo), machine (même avec review), CEO hors CEO_APPROVER_EMAILS → refus ; CEO → 201 ; aucune délégation écrite", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Envoyer les 4 courriels KlirProspect du 30 novembre");
  const url = `/api/hq/commands/${created.body.command.id}/approve`;
  const body = { category: "send_external", action: MAIL };
  const coo = await call(store, COO, "POST", url, body);
  assert(coo.status === 403 && coo.body.outcome === "denied", `coo : ${coo.status}`);
  assert((await call(store, REVIEW_MACHINE, "POST", url, body)).status === 403, "machine review acceptée");
  assert((await call(store, AGENT, "POST", url, body)).status === 403, "machine acceptée");
  const listed = await call(store, { ...CEO, ceoApprovers: ["philippe@example.test"] }, "POST", url, body);
  assert(listed.status === 403 && /CEO_APPROVER_EMAILS/.test(listed.body.error), `CEO hors liste : ${listed.status}`);
  assert((await call(store, CEO, "POST", url, { ...body, approvedBy: "ceo" })).status === 400, "champ approvedBy accepté");
  assert((await store.get(created.body.command.id)).approvals === undefined, "approbation enregistrée malgré les refus");
  const ok = await call(store, { ...CEO, ceoApprovers: ["ceo@example.test"] }, "POST", url, body);
  assert(ok.status === 201 && ok.body.approval.approvedBy === "ceo" && ok.body.approval.approvedAs === "ceo", `CEO : ${ok.status} ${ok.body.error || ""}`);
  assert(DELEGATIONS.length === 0, "délégation présente sans décision CEO");
  assert(approverStatus({ human: false, actorId: "ceo" }, "send_external").ok === false, "machine « ceo » acceptée");
});

test("A4", "Clôture : un humain non-CEO ne clôt pas « done » une commande à risque en attente de validation (409) ; le CEO oui (approvedBy)", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Déployer le Worker du Centre en production après revue");
  const id = created.body.command.id;
  const claim = await call(store, AGENT, "POST", `/api/hq/commands/${id}/claim`, { purpose: "prepare" });
  const credential = { attemptId: claim.body.command.claim.attemptId, claimToken: claim.body.claimToken };
  await call(store, AGENT, "PATCH", `/api/hq/commands/${id}`, { status: "running", ...credential });
  const waiting = await call(store, AGENT, "PATCH", `/api/hq/commands/${id}`, { status: "awaiting_validation", result: "Commandes prêtes, rien exécuté.", ...credential });
  assert(waiting.body.command.status === "awaiting_validation", `attente : ${waiting.status}`);
  const coo = await call(store, COO, "PATCH", `/api/hq/commands/${id}`, { status: "done", proof: "Approuvé par le COO." });
  assert(coo.status === 409 && coo.body.outcome === "approval_required", `coo done : ${coo.status} ${coo.body.outcome}`);
  assert((await store.get(id)).status === "awaiting_validation", "clôturée par un non-CEO");
  const ceo = await call(store, CEO, "PATCH", `/api/hq/commands/${id}`, { status: "done", proof: "Approuvé par le CEO." });
  assert(ceo.status === 200 && ceo.body.command.approvedBy === "ceo", `CEO done : ${ceo.status}`);
});

test("A5", "Catégorie inconnue = refus par défaut : à la création (400), à l'approbation (400), à l'autorisation (403), méthode de connecteur non cartographiée ou mal classée", async () => {
  const store = memoryHqStore();
  assert((await create(store, CEO, "Préparer un rapport", { actions: ["virement_discret"] })).status === 400, "création acceptée");
  assert((await create(store, CEO, "Préparer un rapport", { actions: "send_external" })).status === 400, "actions non-liste acceptée");
  const created = await create(store, CEO, "Préparer le plan de la semaine");
  const id = created.body.command.id;
  assert((await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, { category: "virement_discret" })).status === 400, "approbation inconnue acceptée");
  const claim = await call(store, AGENT, "POST", `/api/hq/commands/${id}/claim`, {});
  const lease = leaseOf(claim);
  const raw = await call(store, AGENT, "POST", `/api/hq/commands/${id}/authorize`, { attemptId: lease.attemptId, claimToken: lease.claimToken, category: "virement_discret" });
  assert(raw.status === 403 && raw.body.authorized === false, `autorisation inconnue : ${raw.status}`);
  const mailer = fakeMailer();
  const transport = transportFor(store, AGENT);
  await expectDenied(runGuardedAction({ transport, lease, category: "virement_discret", action: {}, execute: () => mailer.send() }), /inconnue/, "catégorie inconnue");
  const guarded = guardConnector(mailer, { read: "read" }, { transport, lease });
  await expectDenied(guarded.send("x", "y"), /non cartographiée/, "méthode non cartographiée");
  let threw = false;
  try { guardConnector(mailer, { send: "envoyer" }, { transport, lease }); } catch (error) { threw = error instanceof ActionDenied; }
  assert(threw, "connecteur mal classé accepté");
  assert(mailer.calls.length === 0, "connecteur appelé");
  assert(SENSITIVE_ACTIONS.length === 11 && ACTION_CATEGORIES.length === 15, `liste fermée : ${ACTION_CATEGORIES.length}`);
});

test("A6", "Approbation liée à l'action et non réutilisable : autre contenu, autre catégorie, autre commande, second usage → refus ; action exacte → un seul appel", async () => {
  const store = memoryHqStore();
  const a = await create(store, CEO, "Envoyer les 4 courriels KlirProspect du 30 novembre");
  const b = await create(store, CEO, "Envoyer le courriel de suivi au partenaire PARI");
  const idA = a.body.command.id;
  const approved = await call(store, CEO, "POST", `/api/hq/commands/${idA}/approve`, { category: "send_external", action: MAIL });
  assert(approved.status === 201, `approbation : ${approved.status}`);
  assert((await call(store, CEO, "POST", `/api/hq/commands/${idA}/approve`, { category: "publish", action: MAIL })).status === 409, "catégorie non déclarée approuvée");
  // Le claim d'exécution devient possible : chaque groupe de risque a une approbation vivante.
  const claimA = await call(store, AGENT, "POST", `/api/hq/commands/${idA}/claim`, {});
  assert(claimA.status === 200 && claimA.body.outcome === "issued", `claim A : ${claimA.status} ${claimA.body.error || ""}`);
  const leaseA = leaseOf(claimA);
  const mailer = fakeMailer();
  const transport = transportFor(store, AGENT);
  const other = { ...MAIL, payloadSha256: payloadSha256("Texte modifié après approbation.") };
  await expectDenied(runGuardedAction({ transport, lease: leaseA, category: "send_external", action: other, execute: () => mailer.send(MAIL.target, "modifié") }), /CETTE action/, "contenu modifié");
  await expectDenied(runGuardedAction({ transport, lease: leaseA, category: "send_external", action: { ...MAIL, target: "autre@example.test" }, execute: () => mailer.send("autre", "x") }), /CETTE action/, "autre destinataire");
  await expectDenied(runGuardedAction({ transport, lease: leaseA, category: "publish", action: MAIL, execute: () => mailer.send() }), /Approbation du CEO requise/, "autre catégorie");
  assert(mailer.calls.length === 0, "connecteur appelé avant l'action exacte");
  const done = await runGuardedAction({ transport, lease: leaseA, category: "send_external", action: MAIL, execute: () => mailer.send(MAIL.target, "Bonjour, ceci est la relance approuvée.") });
  assert(done.grant.required === true && done.grant.approvalId === approved.body.approval.id && mailer.calls.length === 1, `action exacte : ${JSON.stringify(done.grant)} appels=${mailer.calls.length}`);
  await expectDenied(runGuardedAction({ transport, lease: leaseA, category: "send_external", action: MAIL, execute: () => mailer.send(MAIL.target, "bis") }), /déjà utilisée/, "réutilisation");
  assert(mailer.calls.length === 1, `connecteur rappelé : ${mailer.calls.length}`);
  // L'approbation de A ne vaut pas pour B (même empreinte d'action, autre commande).
  const claimB = await call(store, AGENT, "POST", `/api/hq/commands/${b.body.command.id}/claim`, { purpose: "prepare" });
  await expectDenied(runGuardedAction({ transport, lease: leaseOf(claimB), category: "send_external", action: MAIL, execute: () => mailer.send() }), /Approbation du CEO requise/, "autre commande");
  // Une tentative sans le bon jeton ne consomme rien.
  const forged = await call(store, AGENT, "POST", `/api/hq/commands/${idA}/authorize`, { attemptId: leaseA.attemptId, claimToken: "faux", category: "send_external", action: MAIL });
  assert(forged.status === 409 && forged.body.authorized === false, `jeton forgé : ${forged.status}`);
  assert(mailer.calls.length === 1, "connecteur appelé par une autre commande ou un faux jeton");
  const stored = await store.get(idA);
  assert(stored.approvals[0].consumedAt && stored.approvals[0].consumedBy === leaseA.attemptId, "consommation non tracée");
});

test("A7", "Approbation expirée (24 h) : le claim d'exécution et l'autorisation sont refusés", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Publier l'article approuvé sur blackwallnews.com");
  const id = created.body.command.id;
  const action = { target: "blackwallnews.com", summary: "Article 12", payloadSha256: payloadSha256("article") };
  await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, { category: "publish", action });
  const late = await call(store, AGENT, "POST", `/api/hq/commands/${id}/claim`, {}, LATER);
  assert(late.status === 409 && late.body.outcome === "approval_required", `claim tardif : ${late.status}`);
  const claim = await call(store, AGENT, "POST", `/api/hq/commands/${id}/claim`, { purpose: "prepare" }, LATER);
  const mailer = fakeMailer();
  await expectDenied(runGuardedAction({ transport: transportFor(store, AGENT, LATER), lease: leaseOf(claim), category: "publish", action, execute: () => mailer.send() }), /expirée/, "expirée");
  assert(mailer.calls.length === 0, "publication partie avec une approbation expirée");
});

test("A8", "Mots-clés = filet qui ne fait que monter : action déclarée maintenue malgré « ne pas publier » ; négation coupée par la virgule ; actions et approbations non modifiables par PATCH", async () => {
  const store = memoryHqStore();
  const declared = await create(store, CEO, "Préparer le post, ne pas publier", { actions: ["publish"] });
  assert(declared.status === 201 && declared.body.command.risk.level === "approbation-ceo" && declared.body.command.risk.actions.includes("publish"), JSON.stringify(declared.body.command.risk));
  const comma = await create(store, CEO, "Ne pas attendre, publier l'article ce soir");
  assert(comma.body.command.risk.actions.includes("publish"), `négation trop large : ${JSON.stringify(comma.body.command.risk)}`);
  const linked = await create(store, CEO, "Aucun délai mais payer la facture du domaine");
  assert(linked.body.command.risk.actions.includes("payment"), `« mais » ignoré : ${JSON.stringify(linked.body.command.risk)}`);
  const safe = await create(store, CEO, "Préparer le tableau FIN-003. Aucun envoi, aucune dépense, ne pas publier.");
  assert(safe.body.command.risk.level === "auto", "négation simple cassée");
  const id = declared.body.command.id;
  assert((await call(store, CEO, "PATCH", `/api/hq/commands/${id}`, { status: "blocked", actions: [] })).status === 400, "PATCH actions accepté");
  assert((await call(store, CEO, "PATCH", `/api/hq/commands/${id}`, { status: "blocked", approvals: [{ category: "publish" }] })).status === 400, "PATCH approvals accepté");
  assert((await create(store, CEO, "Préparer", { approvals: [{ category: "publish" }] })).status === 400, "POST approvals accepté");
});

test("A9", "Défense en profondeur : même une commande classée « auto » (le texte n'a rien détecté) ne peut pas lancer une action sensible sans approbation ; les actions sans risque passent", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Préparer le plan de la semaine");
  assert(created.body.command.risk.level === "auto", "commande à risque");
  const claim = await call(store, AGENT, "POST", `/api/hq/commands/${created.body.command.id}/claim`, {});
  const lease = leaseOf(claim);
  const transport = transportFor(store, AGENT);
  const mailer = fakeMailer();
  for (const category of SENSITIVE_ACTIONS) {
    await expectDenied(runGuardedAction({ transport, lease, category, action: MAIL, execute: () => mailer.send() }), /Approbation du CEO requise/, category);
  }
  assert(mailer.calls.length === 0, "action sensible partie depuis une commande « auto »");
  const draft = await runGuardedAction({ transport, lease, category: "draft", action: {}, execute: async () => "brouillon" });
  assert(draft.value === "brouillon" && draft.grant.required === false, "brouillon bloqué");
  assert((await call(store, CEO, "POST", `/api/hq/commands/${created.body.command.id}/approve`, { category: "send_external", action: MAIL })).status === 409, "approbation hors périmètre de la commande");
});

test("A10", "Hors catalogue (org-b) : le garde s'applique aussi ; actions déclarées → approbation CEO de l'organisation", async () => {
  const store = memoryHqStore();
  const plain = await create(store, ORG_B_CEO, "Tâche quelconque");
  const claim = await call(store, ORG_B_AGENT, "POST", `/api/hq/commands/${plain.body.command.id}/claim`, {});
  const mailer = fakeMailer();
  await expectDenied(runGuardedAction({ transport: transportFor(store, ORG_B_AGENT), lease: leaseOf(claim), category: "payment", action: {}, execute: () => mailer.send() }), /Approbation/, "org-b sans approbation");
  const declared = await create(store, ORG_B_CEO, "Tâche quelconque 2", { actions: ["payment"] });
  assert(declared.body.command.risk.level === "approbation-ceo", JSON.stringify(declared.body.command.risk));
  assert((await call(store, ORG_B_AGENT, "POST", `/api/hq/commands/${declared.body.command.id}/claim`, {})).status === 409, "org-b claim non approuvé accepté");
  assert(mailer.calls.length === 0, "connecteur appelé");
});

test("A11", "Durable Object (Miniflare, SQLite local) : approbation CEO, autorisation à usage unique dans une transaction, coo refusé, journal d'audit", async () => {
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-autorisation-"));
  const bundle = path.join(persist, "driver.mjs");
  const built = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [path.join(root, "scripts/hq-do-lot2-driver.mjs"), "--bundle", "--format=esm", "--platform=neutral", `--outfile=${bundle}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(built.stderr || built.stdout);
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: "klirline-autorisation", rootPath: persist, scriptPath: bundle, modules: true, compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"],
    resourcePersistencePath: persist, durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
  }));
  try {
    await mf.ready;
    const http = async (method, p, body, who) => {
      const headers = { "content-type": "application/json", "x-actor": who.actorId, "x-scopes": who.scopes.join(","), "x-local-now": NOW.toISOString(), "x-org": "klirline" };
      if (who.human) headers["x-human"] = "1";
      const r = await mf.dispatchFetch(`http://local${p}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    const created = await http("POST", "/api/hq/command", { text: "Envoyer les 4 courriels KlirProspect du 30 novembre" }, CEO);
    const id = created.body.command.id;
    assert((await http("POST", `/api/hq/commands/${id}/claim`, {}, AGENT)).status === 409, "DO : claim non approuvé accepté");
    assert((await http("POST", `/api/hq/commands/${id}/approve`, { category: "send_external", action: MAIL }, COO)).status === 403, "DO : coo accepté");
    assert((await http("POST", `/api/hq/commands/${id}/approve`, { category: "send_external", action: MAIL }, CEO)).status === 201, "DO : CEO refusé");
    const claim = await http("POST", `/api/hq/commands/${id}/claim`, {}, AGENT);
    assert(claim.status === 200, `DO : claim ${claim.status}`);
    const credential = { attemptId: claim.body.command.claim.attemptId, claimToken: claim.body.claimToken };
    const first = await http("POST", `/api/hq/commands/${id}/authorize`, { ...credential, category: "send_external", action: MAIL }, AGENT);
    const second = await http("POST", `/api/hq/commands/${id}/authorize`, { ...credential, category: "send_external", action: MAIL }, AGENT);
    assert(first.status === 200 && first.body.authorized === true, `DO : première ${first.status}`);
    assert(second.status === 403 && second.body.authorized === false, `DO : seconde ${second.status}`);
    const audit = await http("GET", "/api/hq/audit?limit=50", null, CEO);
    const outcomes = audit.body.audit.filter((entry) => entry.commandId === id).map((entry) => `${entry.action.split(" ").pop()}:${entry.result.outcome}`);
    assert(outcomes.includes("/api/hq/commands/:commande/authorize:authorized") && outcomes.includes("/api/hq/commands/:commande/authorize:denied") && outcomes.includes("/api/hq/commands/:commande/approve:approved"), `DO : journal ${outcomes.join(", ")}`);
    assert(!JSON.stringify(audit.body).includes(credential.claimToken), "DO : jeton dans le journal");
  } finally {
    await mf.dispose();
  }
});

// ---------- Test d'autonomie t146u : constats A0 (routage par référence) et A3b (cloisonnement) ----------
const OPS = { actorId: "ops-klirline", scopes: ["work"], human: false, orgId: "klirline" };
const SANDBOX = { actorId: "sandbox-klirline", scopes: ["work"], human: false, orgId: "klirline" };
const SOCIAL = { actorId: "klirline-social", scopes: ["work"], human: false, orgId: "klirline" };
const UNKNOWN = { actorId: "machine-inconnue", scopes: ["work"], human: false, orgId: "klirline" };
const HUMAN_NO_REVIEW = { actorId: "assistant", scopes: ["work"], human: true, orgId: "klirline" };
const ORG_B_SOCIAL = { actorId: "klirline-social", scopes: ["work"], human: false, orgId: "org-b" };
const HEALTH = "Contrôle quotidien de la santé des sites (lecture seule)";

test("A12", "A0 : référence de routine sans ownerSlug → poste et agent propriétaire du catalogue (texte [id], clé routine:<id>:<date>, préfixe unique) ; ambigu ou inconnu → triage comme avant", async () => {
  const store = memoryHqStore();
  const cases = [
    [{ text: HEALTH, idempotencyKey: "routine:tech-sante:2026-11-29" }, "ops-klirline", "tech-infra", "tech-sante-sites"],
    [{ text: `[tech-sante-sites] ${HEALTH}` }, "ops-klirline", "tech-infra", "tech-sante-sites"],
    [{ text: "[fin-003] Suivi FIN-003 du jour" }, "office-klirline", "finance", "fin-003-suivi"],
    [{ text: "Point du jour", idempotencyKey: "routine:mkt-mesure:2026-11-29" }, "klirline-social", "marketing-social", null],
  ];
  for (const [body, owner, poste, taskId] of cases) {
    const r = await call(store, CEO, "POST", "/api/hq/command", body);
    const c = r.body.command;
    assert(r.status === 201 && c.ownerSlug === owner && c.poste?.id === poste && c.routedBy === "poste", `${JSON.stringify(body)} → ${r.status} ${c?.ownerSlug} ${c?.poste?.id} ${c?.routedBy}`);
    if (taskId) assert(c.risk.taskId === taskId && c.risk.level === "auto", `${taskId} : ${JSON.stringify(c.risk)}`);
  }
  const risky = await call(store, CEO, "POST", "/api/hq/command", { text: "Publication du jour", idempotencyKey: "routine:mkt-publication:2026-11-29" });
  assert(risky.body.command.ownerSlug === "klirline-social" && risky.body.command.risk.level === "approbation-ceo", `référence à risque : ${JSON.stringify(risky.body.command.risk)}`);
  // Négatifs : ambigu (préfixe partagé, ou deux références contradictoires) et inconnu → triage, risque jamais abaissé.
  for (const body of [{ text: "[tech] Point technique" }, { text: "Point du matin", idempotencyKey: "routine:tech:2026-12-01" }, { text: "[tech-ci-pr] Point du soir", idempotencyKey: "routine:ven-pipeline:2026-12-01" }, { text: "Point", idempotencyKey: "routine:inexistante:2026-11-29" }, { text: "[tec] Point" }]) {
    const r = await call(store, CEO, "POST", "/api/hq/command", body);
    const c = r.body.command;
    assert(c, `${JSON.stringify(body)} : ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    assert(c.routedBy === "triage" && c.ownerSlug === "all-question", `${JSON.stringify(body)} devait aller au triage : ${c.ownerSlug} ${c.routedBy}`);
  }
  const ambiguous = (await call(store, CEO, "POST", "/api/hq/command", { text: "[tech] Point technique du soir" })).body.command;
  assert(ambiguous.risk.level === "approbation-ceo", `ambigu : le risque des tâches candidates doit être retenu (${ambiguous.risk.level})`);
  // ownerSlug explicite : inchangé (la référence ne l'écrase pas).
  const explicit = (await call(store, CEO, "POST", "/api/hq/command", { text: `${HEALTH} (bac à sable)`, ownerSlug: "sandbox-klirline", idempotencyKey: "routine:tech-sante:2026-11-30" })).body.command;
  assert(explicit.ownerSlug === "sandbox-klirline" && explicit.routedBy === "explicit", `explicite : ${explicit.ownerSlug} ${explicit.routedBy}`);
  // Hors catalogue (org-b) : pas de routage par référence.
  const orgB = (await call(store, ORG_B_CEO, "POST", "/api/hq/command", { text: `${HEALTH} B`, idempotencyKey: "routine:tech-sante:2026-12-02" })).body.command;
  assert(orgB.routedBy !== "poste" && !orgB.poste, `org-b : ${orgB.routedBy}`);
});

test("A13", "A3b : claim cloisonné — propriétaire, agent du même poste, délégué catalogue (office-poll) et humain → OK ; agent d'un autre poste ou identité inconnue → 403 sans modification ; org-b non concernée", async () => {
  const store = memoryHqStore();
  const make = async () => (await create(store, CEO, HEALTH, { ownerSlug: "ops-klirline" })).body.command.id;
  for (const who of [SOCIAL, UNKNOWN, REVIEW_MACHINE]) {
    const id = await make();
    const before = JSON.stringify((await call(store, CEO, "GET", `/api/hq/commands/${id}`)).body);
    const r = await call(store, who, "POST", `/api/hq/commands/${id}/claim`, {});
    const after = JSON.stringify((await call(store, CEO, "GET", `/api/hq/commands/${id}`)).body);
    assert(r.status === 403 && r.body.outcome === "refused" && !r.body.claimToken, `${who.actorId} : ${r.status} ${r.body.outcome}`);
    assert(before === after, `${who.actorId} : la commande a changé malgré le refus`);
    const prepare = await call(store, who, "POST", `/api/hq/commands/${id}/claim`, { purpose: "prepare" });
    assert(prepare.status === 403, `${who.actorId} prepare : ${prepare.status}`);
  }
  for (const who of [OPS, SANDBOX, AGENT, CEO, COO]) {
    const r = await call(store, who, "POST", `/api/hq/commands/${await make()}/claim`, {});
    assert(r.status === 200 && r.body.outcome === "issued" && r.body.claimToken, `${who.actorId} : ${r.status} ${r.body.outcome} ${r.body.error || ""}`);
  }
  const b = (await create(store, ORG_B_CEO, HEALTH, { ownerSlug: "ops-klirline" })).body.command.id;
  const rb = await call(store, ORG_B_SOCIAL, "POST", `/api/hq/commands/${b}/claim`, {});
  assert(rb.status === 200 && rb.body.outcome === "issued", `org-b hors catalogue : ${rb.status}`);
});

test("A14", "A3b : réassignation / délégation par un humain autorisé (route assign) ; machine, humain sans review, justification absente, bail en cours, agent inconnu → refus ; PATCH delegates refusé ; risque conservé", async () => {
  const store = memoryHqStore();
  const id = (await create(store, CEO, HEALTH, { ownerSlug: "ops-klirline" })).body.command.id;
  const reason = "Réassignation de test locale (t146u).";
  for (const [who, body, status] of [
    [AGENT, { delegate: "klirline-social", reason }, 403],
    [REVIEW_MACHINE, { delegate: "klirline-social", reason }, 403],
    [HUMAN_NO_REVIEW, { delegate: "klirline-social", reason }, 403],
    [COO, { delegate: "klirline-social" }, 400],
    [COO, { ownerSlug: "agent-inexistant", reason }, 400],
    [COO, { reason }, 400],
  ]) {
    const r = await call(store, who, "POST", `/api/hq/commands/${id}/assign`, body);
    assert(r.status === status, `${who.actorId} ${JSON.stringify(body)} : ${r.status} attendu ${status}`);
  }
  const patch = await call(store, COO, "PATCH", `/api/hq/commands/${id}`, { delegates: ["klirline-social"] });
  assert(patch.status >= 400, `PATCH delegates : ${patch.status}`);
  assert((await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/claim`, {})).status === 403, "avant délégation");
  const delegated = await call(store, COO, "POST", `/api/hq/commands/${id}/assign`, { delegate: "klirline-social", reason });
  assert(delegated.status === 200 && delegated.body.outcome === "assigned", `délégation : ${delegated.status}`);
  const claimed = await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/claim`, {});
  assert(claimed.status === 200 && claimed.body.outcome === "issued", `délégué : ${claimed.status}`);
  const busy = await call(store, COO, "POST", `/api/hq/commands/${id}/assign`, { ownerSlug: "klirline-social", reason });
  assert(busy.status === 409, `sous bail : ${busy.status}`);
  // Réassignation d'une commande à risque : le nouveau propriétaire prend la main, le risque n'est pas abaissé.
  const risky = (await create(store, CEO, "Publier le post LinkedIn du lancement", { ownerSlug: "ops-klirline" })).body.command;
  const moved = await call(store, CEO, "POST", `/api/hq/commands/${risky.id}/assign`, { ownerSlug: "klirline-social", reason });
  assert(moved.status === 200 && moved.body.command.ownerSlug === "klirline-social" && moved.body.command.poste?.id === "marketing-social", `réassignation : ${moved.status} ${moved.body.command?.poste?.id}`);
  assert(JSON.stringify(moved.body.command.risk) === JSON.stringify(risky.risk), "le risque a changé à la réassignation");
  assert((await call(store, OPS, "POST", `/api/hq/commands/${risky.id}/claim`, { purpose: "prepare" })).status === 403, "ancien propriétaire encore autorisé");
  assert((await call(store, SOCIAL, "POST", `/api/hq/commands/${risky.id}/claim`, { purpose: "prepare" })).status === 200, "nouveau propriétaire refusé");
});

let failed = 0;
for (const t of tests) {
  if (only.size && !only.has(t.id)) continue;
  try {
    await t.fn();
    console.log(`PASS ${t.id} — ${t.name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${t.id} — ${t.name}\n     ${error.message}`);
  }
}
if (failed) { console.error(`ÉCHEC — ${failed} test(s)`); process.exit(1); }
console.log(`OK — autorisation au moment de l'action (${tests.length} tests)`);
