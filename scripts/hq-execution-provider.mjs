// KCO-2026-EXECUTION-001 — Tests du moteur d'exécution (interface commune + fournisseur
// grok-bot-poll). 100 % local : dispatchHq + dépôt en mémoire, horloge contrôlée, valeurs
// factices, aucun réseau, aucun secret. Usage : node scripts/hq-execution-provider.mjs [ID ...]
import { dispatchHq } from "../src/hq/dispatch.js";
import { memoryHqStore } from "../src/hq/memory-store.js";
import { assertProvider, createProvider, providerIds, redact, inProcessTransport, grokBotPollProvider, DELIVERABLE_MAX } from "../src/core/execution/index.js";
import { FIN_001 } from "../src/internal/klirline/fin-001.js";

const only = new Set(process.argv.slice(2));
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const assert = (c, m) => { if (!c) throw new Error(m); };
const T0 = Date.parse("2026-11-29T03:00:00.000Z");

const CEO = { actorId: "ceo", scopes: ["work", "review"], human: true, orgId: "klirline" };
const COO = { actorId: "coo", scopes: ["work", "review"], human: true, orgId: "klirline" };
const AGENT = { actorId: "office-klirline", scopes: ["work"], human: false, orgId: "klirline" };
const OTHER = { actorId: "sandbox-klirline", scopes: ["work"], human: false, orgId: "klirline" };
const AGENT_B = { actorId: "office-klirline", scopes: ["work"], human: false, orgId: "org-b" };

function world() {
  const store = memoryHqStore();
  const time = { now: T0 };
  const clock = () => new Date(time.now);
  const as = (who) => grokBotPollProvider({ transport: inProcessTransport(dispatchHq, store, who, clock) });
  const raw = (who) => inProcessTransport(dispatchHq, store, who, clock);
  return { store, time, as, raw };
}
const BODY = "# FIN-001 (test)\nLivrable factice de test : programme A (https://example.gc.ca). Aucune candidature.";

test("X1", "Interface : grok-bot-poll respecte le contrat ; fournisseur incomplet ou inconnu refusé ; un seul fournisseur inscrit", async () => {
  const w = world();
  assertProvider(w.as(AGENT));
  assert(JSON.stringify(providerIds()) === JSON.stringify(["grok-bot-poll"]), `registre : ${providerIds()}`);
  let error = null;
  try { assertProvider({ id: "incomplet", dispatch() {} }); } catch (e) { error = e; }
  assert(error && /Méthodes manquantes/.test(error.message), "incomplet accepté");
  error = null;
  try { createProvider("openai-direct", {}); } catch (e) { error = e; }
  assert(error?.status === 400, "fournisseur inconnu accepté");
  const viaRegistry = createProvider("grok-bot-poll", { transport: w.raw(AGENT) });
  assert(viaRegistry.id === "grok-bot-poll", "fabrique du registre");
});

test("X2", "dispatch (CEO) : mission créée et mise en file pour office-klirline ; second dispatch = duplicate, même mission", async () => {
  const w = world();
  const first = await w.as(CEO).dispatch(FIN_001);
  assert(first.outcome === "created" && first.state === "queued" && first.ref.reference === "FIN-001", JSON.stringify(first));
  const second = await w.as(CEO).dispatch(FIN_001);
  assert(second.outcome === "duplicate" && second.ref.missionId === first.ref.missionId, JSON.stringify(second));
  const status = await w.as(CEO).status(first.ref);
  assert(status.ownerSlug === "office-klirline" && status.validatorId === "coo" && status.tasks.length === 1, JSON.stringify(status));
});

test("X3", "poll : l'agent propriétaire voit la mission ; autre agent et même slug d'une autre organisation ne la voient pas", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const mine = await w.as(AGENT).poll();
  assert(mine.length === 1 && mine[0].missionId === ref.missionId, `agent : ${mine.length}`);
  assert((await w.as(OTHER).poll()).length === 0, "autre agent voit la mission");
  assert((await w.as(AGENT_B).poll()).length === 0, "autre organisation voit la mission");
  let error = null;
  try { await w.as(OTHER).claim(ref); } catch (e) { error = e; }
  assert(error?.status === 404, `autre agent : prise ${error?.status}`);
});

test("X4", "claim : bail avec attemptId et instructions ; jeton non sérialisé ; seconde prise concurrente = null (pas de double exécution)", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const [a, b] = await Promise.all([w.as(AGENT).claim(ref), w.as(AGENT).claim(ref)]);
  const leases = [a, b].filter(Boolean);
  assert(leases.length === 1, `prises accordées : ${leases.length}`);
  const lease = leases[0];
  assert(lease.attemptId && lease.commandId && typeof lease.claimToken === "string" && lease.claimToken.length > 10, "bail incomplet");
  assert(!JSON.stringify(lease).includes(lease.claimToken) && !("claimToken" in JSON.parse(JSON.stringify(lease))), "jeton sérialisé");
  assert(lease.instructions.reference === "FIN-001" && lease.instructions.objective.includes("non remboursables"), "instructions transmises");
  assert((await w.as(CEO).status(ref)).state === "running", "état running");
});

test("X5", "deliver : faux jeton refusé (409) ; vrai jeton = livrable « agent:grok-bot-poll », empreinte SHA-256 conforme, mission en attente de validation", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const lease = await w.as(AGENT).claim(ref);
  const forged = { ...lease };
  Object.defineProperty(forged, "claimToken", { value: "0".repeat(43), enumerable: false });
  let error = null;
  try { await w.as(AGENT).deliver(forged, { body: BODY, kind: "agent" }); } catch (e) { error = e; }
  assert(error?.status === 409, `faux jeton : ${error?.status} ${error?.message}`);
  const out = await w.as(AGENT).deliver(lease, { body: BODY, kind: "agent" });
  assert(out.state === "awaiting_review" && /^sha256-[0-9a-f]{64}$/.test(out.approvalHash), JSON.stringify(out));
  const got = await w.as(CEO).collect(ref);
  const [d] = got.deliverables;
  assert(d.executionKind === "agent:grok-bot-poll" && d.contentHashMatches === true && d.createdBy === "office-klirline", JSON.stringify(d).slice(0, 300));
  assert(got.approvalRequest.hash === out.approvalHash && got.approvals.length === 0, "validation en attente");
});

test("X6", "validation humaine : l'agent ne valide pas et ne clôt pas (403) ; le CEO auteur non plus ; le COO humain valide avec l'empreinte présentée", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const lease = await w.as(AGENT).claim(ref);
  const out = await w.as(AGENT).deliver(lease, { body: BODY, kind: "agent" });
  const agentApprove = await w.raw(AGENT)("POST", `/api/hq/missions/${ref.missionId}/approval`, { decision: "approve", presentedHash: out.approvalHash });
  const agentClose = await w.raw(AGENT)("POST", `/api/hq/missions/${ref.missionId}/transition`, { status: "done", result: "Clôture par l'agent" });
  assert(agentApprove.status === 403 && agentClose.status === 403, `agent : ${agentApprove.status} ${agentClose.status}`);
  const ceoApprove = await w.raw(CEO)("POST", `/api/hq/missions/${ref.missionId}/approval`, { decision: "approve", presentedHash: out.approvalHash });
  assert(ceoApprove.status === 403, `CEO auteur : ${ceoApprove.status}`);
  const stale = await w.raw(COO)("POST", `/api/hq/missions/${ref.missionId}/approval`, { decision: "approve", presentedHash: `sha256-${"0".repeat(64)}` });
  assert(stale.status === 409, `empreinte périmée : ${stale.status}`);
  const ok = await w.raw(COO)("POST", `/api/hq/missions/${ref.missionId}/approval`, { decision: "approve", presentedHash: out.approvalHash });
  assert(ok.status === 200, `COO : ${ok.status} ${ok.body.error || ""}`);
});

test("X7", "reprise après interruption : sans heartbeat, le bail expire (30 min) ; nouvelle prise « reclaimed » ; l'ancienne tentative ne livre plus", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const first = await w.as(AGENT).claim(ref);
  w.time.now += 10 * 60 * 1000;
  assert(await w.as(AGENT).claim(ref) === null, "bail vivant repris");
  w.time.now += 21 * 60 * 1000;
  const second = await w.as(AGENT).claim(ref);
  assert(second && second.attemptId !== first.attemptId && second.reason === "reclaimed", `reprise : ${second?.reason}`);
  let error = null;
  try { await w.as(AGENT).deliver(first, { body: BODY, kind: "agent" }); } catch (e) { error = e; }
  assert(error?.status === 409, `ancienne tentative : ${error?.status}`);
  const out = await w.as(AGENT).deliver(second, { body: BODY, kind: "agent" });
  assert(out.state === "awaiting_review", out.state);
  const st = await w.as(CEO).status(ref);
  assert(st.tasks[0].attempts === 2, `tentatives : ${st.tasks[0].attempts}`);
});

test("X8", "heartbeat : prolonge le bail de la tentative ; refusé avec un autre jeton", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const lease = await w.as(AGENT).claim(ref);
  w.time.now += 25 * 60 * 1000;
  const hb = await w.as(AGENT).heartbeat(lease);
  assert(hb.outcome === "extended" && Date.parse(hb.leaseUntil) === w.time.now + 30 * 60 * 1000, JSON.stringify(hb));
  w.time.now += 20 * 60 * 1000; // 45 min après la prise : vivant grâce au heartbeat
  assert(await w.as(AGENT).claim(ref) === null, "bail prolongé ignoré");
  const forged = { ...lease };
  Object.defineProperty(forged, "claimToken", { value: "x".repeat(43), enumerable: false });
  let error = null;
  try { await w.as(AGENT).heartbeat(forged); } catch (e) { error = e; }
  assert(error?.status === 409, `heartbeat forgé : ${error?.status}`);
});

test("X9", "deliver : livrable trop long, vide ou nature inconnue refusés avant tout appel", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const lease = await w.as(AGENT).claim(ref);
  for (const [output, label] of [[{ body: "x".repeat(DELIVERABLE_MAX + 1), kind: "agent" }, "long"], [{ body: "  ", kind: "agent" }, "vide"], [{ body: BODY, kind: "model-inconnu" }, "nature"]]) {
    let error = null;
    try { await w.as(AGENT).deliver(lease, output); } catch (e) { error = e; }
    assert(error?.status === 400, `${label} : ${error?.status}`);
  }
  assert((await w.as(CEO).status(ref)).state === "running", "rien n'a été livré");
});

test("X10", "cancel : mission annulée, plus rien à prendre ; un nouveau dispatch crée une nouvelle mission", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  assert((await w.as(CEO).cancel(ref)).state === "cancelled", "annulation");
  assert((await w.as(AGENT).poll()).length === 0, "poll après annulation");
  const again = await w.as(CEO).dispatch(FIN_001);
  assert(again.outcome === "created" && again.ref.missionId !== ref.missionId, "nouvelle mission");
});

test("X11", "secrets : status/collect ne contiennent aucun jeton ; redact masque les champs sensibles ; chaque écriture est au journal d'audit", async () => {
  const w = world();
  const { ref } = await w.as(CEO).dispatch(FIN_001);
  const lease = await w.as(AGENT).claim(ref);
  await w.as(AGENT).deliver(lease, { body: BODY, kind: "agent" });
  const dump = JSON.stringify([await w.as(CEO).status(ref), await w.as(CEO).collect(ref)]);
  assert(!dump.includes(lease.claimToken), "jeton dans status/collect");
  const masked = redact({ claimToken: "abc", nested: { Authorization: "Bearer x", ok: 1 } });
  assert(masked.claimToken === "[masqué]" && masked.nested.Authorization === "[masqué]" && masked.nested.ok === 1, JSON.stringify(masked));
  const audit = await w.raw(CEO)("GET", "/api/hq/audit?limit=500");
  const actions = audit.body.audit.map((a) => `${a.actorId} ${a.action} ${a.result?.status}`);
  for (const expected of ["ceo POST /api/hq/missions 201", "office-klirline POST /api/hq/missions/:mission/tasks/:tache/start 200", "office-klirline POST /api/hq/missions/:mission/deliverables 200"]) {
    assert(actions.includes(expected), `audit sans « ${expected} » : ${actions.join(" | ")}`);
  }
  assert(!JSON.stringify(audit.body).includes(lease.claimToken), "jeton dans le journal d'audit");
});

let failed = 0;
for (const item of tests) {
  if (only.size && !only.has(item.id)) continue;
  try { await item.fn(); console.log(`PASS ${item.id} — ${item.name}`); } catch (error) { failed += 1; console.log(`FAIL ${item.id} — ${item.name}\n     ${error.message}`); }
}
console.log(failed ? `ÉCHEC — ${failed} test(s) en échec` : `OK — moteur d'exécution (${tests.length} tests)`);
process.exit(failed ? 1 : 0);
