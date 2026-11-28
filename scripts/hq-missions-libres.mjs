// E1 + E2 (PR « missions libres ») : tâche par défaut des missions sans modèle, création paresseuse
// pour les missions libres déjà créées sans tâche, lecture par le propriétaire, refus pour tout autre
// acteur / autre organisation, aucune approbation ni clôture par le propriétaire.
// Partie 1 : fonctions pures. Partie 2 : Worker complet (Miniflare, JWT Access signés localement,
// valeurs factices, aucun réseau externe, aucun secret). Usage : node scripts/hq-missions-libres.mjs [ID ...]
import { spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { canReadMission, createMission, decideMission, runMissionOperation } from "../src/hq/missions.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const only = new Set(process.argv.slice(2));
const NOW = new Date("2026-11-28T12:00:00.000Z");
const assert = (c, m) => { if (!c) throw new Error(m); };
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });

// ---------- Partie 1 : fonctions pures ----------
const free = (extra = {}) => createMission({ objective: "Inventaire fictif des outils", successCriterion: "Critère fictif", ownerSlug: "office-klirline", ...extra }, "machine-a", { now: NOW, orgId: "klirline" });

test("L1", "E1 : une mission libre reçoit une tâche par défaut (propriétaire = owner, titre dérivé de l'objectif)", async () => {
  const m = free();
  assert(m.template === null && m.tasks.length === 1, `tâches : ${m.tasks.length}`);
  const [t] = m.tasks;
  assert(t.ownerSlug === "office-klirline" && t.status === "todo" && t.dependsOn.length === 0 && t.attempts === 0, "forme de la tâche");
  assert(t.title === "Réaliser : Inventaire fictif des outils", `titre : ${t.title}`);
  const long = free({ objective: "x".repeat(400) });
  assert(long.tasks[0].title.length === 120, `titre borné : ${long.tasks[0].title.length}`);
  const other = free({ ownerSlug: "klirprospect" });
  assert(other.tasks[0].ownerSlug === "klirprospect", "propriétaire suivi");
});
test("L1b", "E1 : agent inconnu toujours refusé (400) ; missions à modèle inchangées", async () => {
  let status = 0;
  try { createMission({ objective: "Objectif fictif", successCriterion: "c", ownerSlug: "agent-inconnu" }, "a", { now: NOW }); } catch (e) { status = e.status; }
  assert(status === 400, `statut ${status}`);
  const synth = createMission({ template: "klirprospect-synthese" }, "ceo", { now: NOW, orgId: "klirline" });
  assert(synth.tasks.length === 1 && synth.tasks[0].key === "synthese", "synthèse inchangée");
  const camp = createMission({ template: "klirprospect-demos" }, "ceo", { now: NOW, orgId: "klirline" });
  assert(camp.tasks.length > 1 && camp.tasks.every((t) => t.key !== "mission"), `campagne : ${camp.tasks.map((t) => t.key)}`);
});

test("L2", "E1 : mission libre déjà créée sans tâche (cas msn-f0c0a976) : tâche ajoutée à la transition « ready », une seule fois", async () => {
  const legacy = { ...free(), tasks: [] }; // forme d'avant la correction
  const out = runMissionOperation(legacy, [], "transition", { status: "ready" }, { now: NOW, actorId: "machine-a", scopes: ["work"], human: false, orgId: "klirline" });
  assert(out.changed && out.mission.status === "ready", `statut ${out.mission?.status}`);
  assert(out.mission.tasks.length === 1 && out.mission.tasks[0].ownerSlug === "office-klirline", "tâche par défaut ajoutée");
  assert(out.mission.events.some((e) => e.type === "task" && /par défaut/.test(e.detail)), "événement tracé");
  assert(legacy.tasks.length === 0, "l'entrée n'est pas mutée");
  // Modèle sans tâche : toujours refusé.
  const tpl = { ...free(), template: "klirprospect-demos", tasks: [] };
  let status = 0;
  try { runMissionOperation(tpl, [], "transition", { status: "ready" }, { now: NOW, actorId: "machine-a", scopes: ["work"], human: false, orgId: "klirline" }); } catch (e) { status = e.status; }
  assert(status === 400, `mission à modèle sans tâche : ${status}`);
});

test("L3", "E2 : matrice de lecture (propriétaire même org oui ; autre org, autre acteur, org absente non)", async () => {
  const m = free();
  const ownerRead = (actor, scopes, org) => canReadMission(m, actor, scopes, org);
  assert(ownerRead("office-klirline", ["work"], "klirline") === true, "propriétaire même organisation");
  assert(ownerRead("office-klirline", ["work"], "org-b") === false, "propriétaire, autre organisation");
  assert(ownerRead("office-klirline", ["work"], undefined) === false, "propriétaire, organisation inconnue");
  assert(canReadMission({ ...m, orgId: null }, "office-klirline", ["work"], "klirline") === false, "mission sans organisation");
  assert(ownerRead("sandbox-klirline", ["work"], "klirline") === false, "autre agent");
  assert(ownerRead("machine-b", ["work"], "klirline") === false, "autre machine");
  assert(ownerRead("", ["work"], "klirline") === false, "acteur vide");
  assert(ownerRead("machine-a", ["work"], "klirline") === true, "créateur (inchangé)");
  assert(ownerRead("x", ["review"], "klirline") === true, "review (inchangé)");
  assert(canReadMission({ ...m, validatorId: "coo" }, "coo", ["work"], "klirline") === true, "validateur (inchangé)");
  assert(canReadMission(null, "office-klirline", ["work"], "klirline") === false, "mission absente");
  assert(canReadMission({ ...m, ownerSlug: "" }, "", ["work"], "klirline") === false, "propriétaire vide ne lit pas pour acteur vide");
});

test("L4", "Aucune approbation ni clôture par le propriétaire ou par une machine ; la clôture reste humaine (review + presentedHash)", async () => {
  const m = { ...free(), status: "in_review" };
  const dec = (actorId, human, input = { decision: "approve", presentedHash: "sha256-x" }) => { try { decideMission(m, input, { now: NOW, actorId, human, orgId: "klirline" }); return 0; } catch (e) { return e.status; } };
  assert(dec("office-klirline", true) === 403, "propriétaire humain (même nom que l'agent)");
  assert(dec("office-klirline", false) === 403, "propriétaire machine");
  assert(dec("machine-a", true) === 403, "créateur");
  assert(dec("machine-b", false) === 403, "autre machine");
  assert(dec("coo", true, { decision: "approve" }) === 400, "humain valide sans presentedHash : 400 (contrôle positif de la chaîne)");
});

// ---------- Partie 2 : Worker complet ----------
const persist = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-missions-libres-"));
const bundle = path.join(persist, "worker.mjs");
const built = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [path.join(root, "src/worker.js"), "--bundle", "--format=esm", "--platform=neutral", `--outfile=${bundle}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || built.stdout || "esbuild a échoué");
const team = "equipe.cloudflareaccess.com";
const aud = "aud-local-libres";
const cid = (h) => `${h.repeat(16)}.access`;
const IDS = { creator: cid("ab"), owner: cid("cd"), other: cid("ef"), orgB: cid("12"), ownerB: cid("34") };
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "local-libres", alg: "RS256", use: "sig" };
const sign = (claims) => {
  const h = Buffer.from(JSON.stringify({ alg: "RS256", kid: "local-libres" })).toString("base64url");
  const b = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${h}.${b}.${createSign("RSA-SHA256").update(`${h}.${b}`).sign(privateKey).toString("base64url")}`;
};
const token = (extra) => { const n = Math.floor(Date.now() / 1000); return sign({ aud, iss: `https://${team}`, exp: n + 600, nbf: n - 10, iat: n, ...extra }); };
const svc = (id) => token({ type: "app", sub: "", common_name: id });
const T = { creator: svc(IDS.creator), owner: svc(IDS.owner), other: svc(IDS.other), orgB: svc(IDS.orgB), ownerB: svc(IDS.ownerB),
  coo: token({ email: "revue@example.com", type: "app", sub: "22222222-2222-4222-8222-222222222222" }),
  ceo: token({ email: "ceo@example.com", type: "app", sub: "11111111-1111-4111-8111-111111111111" }) };

const converted = convertV4MiniflareOptions({
  name: "klirline-control-center", rootPath: persist, scriptPath: bundle, modules: true,
  compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"], resourcePersistencePath: persist,
  durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
  bindings: {
    ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud,
    ACCESS_ACCOUNTS: JSON.stringify([
      { email: "revue@example.com", role: "coo", orgId: "klirline" },
      { email: "ceo@example.com", role: "ceo", orgId: "klirline" },
    ]),
    ACCESS_SERVICE_CLIENT_IDS: Object.values(IDS).join(","),
    HQ_MACHINE_IDENTITIES: JSON.stringify([
      { id: "creator", accessClientId: IDS.creator, actorId: "office-poll", orgId: "klirline", scopes: ["work"] },
      // Identité dont l'actorId est le slug de l'agent propriétaire (seule forme que E2 reconnaît).
      { id: "owner-office", accessClientId: IDS.owner, actorId: "office-klirline", orgId: "klirline", scopes: ["work"] },
      { id: "other", accessClientId: IDS.other, actorId: "sandbox-klirline", orgId: "klirline", scopes: ["work"] },
      { id: "creator-b", accessClientId: IDS.orgB, actorId: "machine-org-b", orgId: "org-b", scopes: ["work"] },
      { id: "owner-office-b", accessClientId: IDS.ownerB, actorId: "office-klirline", orgId: "org-b", scopes: ["work"] },
    ]),
  },
  outboundService: (request) => {
    const url = new URL(request.url);
    if (url.hostname === team && url.pathname === "/cdn-cgi/access/certs") return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ error: "Hors du test local." }), { status: 404 });
  },
});
converted.unsafeInspectDurableObjects = true;

async function call(mf, method, pathname, body, assertion, ip = "198.51.100.7") {
  const response = await mf.dispatchFetch(`http://centre.klirline.com${pathname}`, {
    method, headers: { "content-type": "application/json", "cf-access-jwt-assertion": assertion, "cf-connecting-ip": ip },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text.slice(0, 300) }; }
  return { status: response.status, payload };
}
const FREE = { objective: "Inventaire fictif des outils", successCriterion: "Critère fictif", ownerSlug: "office-klirline" };

test("W1", "Worker : création libre = 201 avec la tâche par défaut, entrée d'audit présente, mission lisible", async (mf) => {
  const r = await call(mf, "POST", "/api/hq/missions", FREE, T.creator, "203.0.113.31");
  assert(r.status === 201, `création : ${r.status} ${r.payload.error || ""}`);
  assert(r.payload.mission.tasks.length === 1 && r.payload.mission.tasks[0].ownerSlug === "office-klirline", "tâche par défaut");
  const audit = await call(mf, "GET", "/api/hq/audit", undefined, T.coo, "203.0.113.31");
  assert(audit.status === 200 && audit.payload.audit.some((a) => a.action === "POST /api/hq/missions" && a.result?.status === 201), "entrée d'audit de la création");
  const again = await call(mf, "GET", `/api/hq/missions/${r.payload.mission.id}`, undefined, T.creator, "203.0.113.31");
  assert(again.status === 200 && again.payload.mission.tasks.length === 1, `relecture : ${again.status}`);
});

test("W2", "Worker : la mission libre peut passer « ready » puis démarrer sa tâche (avant : impasse sans tâche)", async (mf) => {
  const c = await call(mf, "POST", "/api/hq/missions", FREE, T.creator, "203.0.113.32");
  const id = c.payload.mission.id; const taskId = c.payload.mission.tasks[0].id;
  const ready = await call(mf, "POST", `/api/hq/missions/${id}/transition`, { status: "ready" }, T.creator, "203.0.113.32");
  assert(ready.status === 200 && ready.payload.mission.status === "ready", `ready : ${ready.status} ${ready.payload.error || ""}`);
  const start = await call(mf, "POST", `/api/hq/missions/${id}/tasks/${taskId}/start`, {}, T.creator, "203.0.113.32");
  assert(start.status === 200 || start.status === 201, `start : ${start.status} ${start.payload.error || ""}`);
  assert(start.payload.mission.status === "running" && start.payload.mission.tasks[0].status === "running", "mission en cours");
});

test("W3", "Worker : mission libre héritée (sans tâche, copie de test) : « ready » ajoute la tâche, une seule, auditée", async (mf) => {
  const c = await call(mf, "POST", "/api/hq/missions", FREE, T.creator, "203.0.113.33");
  const id = c.payload.mission.id;
  const storage = await mf.unsafeGetDurableObjectStorage("klirline-control-center", "CompanyState", { name: "klirline" });
  const [row] = await storage.exec("SELECT body FROM hq_mission WHERE id = ?", id);
  const legacy = { ...JSON.parse(row.body), tasks: [] };
  await storage.exec("UPDATE hq_mission SET body = ? WHERE id = ?", JSON.stringify(legacy), id); // copie locale de test, jamais la production
  const seen = await call(mf, "GET", `/api/hq/missions/${id}`, undefined, T.creator, "203.0.113.33");
  assert(seen.payload.mission.tasks.length === 0, "contrôle : copie héritée sans tâche");
  const ready = await call(mf, "POST", `/api/hq/missions/${id}/transition`, { status: "ready" }, T.creator, "203.0.113.33");
  assert(ready.status === 200 && ready.payload.mission.tasks.length === 1, `ready hérité : ${ready.status} ${ready.payload.error || ""}`);
  const audit = await call(mf, "GET", "/api/hq/audit", undefined, T.coo, "203.0.113.33");
  assert(audit.payload.audit.some((a) => a.action === "POST /api/hq/missions/:mission/transition" && a.result?.status === 200), "entrée d'audit de la transition");
  const start = await call(mf, "POST", `/api/hq/missions/${id}/tasks/${ready.payload.mission.tasks[0].id}/start`, {}, T.creator, "203.0.113.33");
  assert(start.status === 200 || start.status === 201, `start après déblocage : ${start.status} ${start.payload.error || ""}`);
});

test("W4", "Worker E2 : propriétaire (même org) lit la mission et la liste ; autre acteur, autre org : 404 ; aucune écriture élargie", async (mf) => {
  const c = await call(mf, "POST", "/api/hq/missions", FREE, T.creator, "203.0.113.34");
  const id = c.payload.mission.id;
  const own = await call(mf, "GET", `/api/hq/missions/${id}`, undefined, T.owner, "203.0.113.34");
  assert(own.status === 200 && own.payload.mission.id === id, `propriétaire : ${own.status}`);
  const list = await call(mf, "GET", "/api/hq/missions", undefined, T.owner, "203.0.113.34");
  assert(list.status === 200 && list.payload.missions.some((m) => m.id === id), "propriétaire : liste");
  const other = await call(mf, "GET", `/api/hq/missions/${id}`, undefined, T.other, "203.0.113.34");
  assert(other.status === 404, `autre acteur de la même org : ${other.status}`);
  const otherList = await call(mf, "GET", "/api/hq/missions", undefined, T.other, "203.0.113.34");
  assert(!otherList.payload.missions.some((m) => m.id === id), "autre acteur : liste");
  const orgB = await call(mf, "GET", `/api/hq/missions/${id}`, undefined, T.orgB, "203.0.113.35");
  const ownerB = await call(mf, "GET", `/api/hq/missions/${id}`, undefined, T.ownerB, "203.0.113.35");
  assert(orgB.status === 404 && ownerB.status === 404, `autre organisation : ${orgB.status} ${ownerB.status} (même actorId que le propriétaire inclus)`);
  // Lecture seulement : le propriétaire (droit « work ») n'approuve pas et ne clôt pas.
  const hash = own.payload.mission.approvalRequest.hash;
  const ap = await call(mf, "POST", `/api/hq/missions/${id}/approval`, { decision: "approve", presentedHash: hash }, T.owner, "203.0.113.34");
  const done = await call(mf, "POST", `/api/hq/missions/${id}/transition`, { status: "done" }, T.owner, "203.0.113.34");
  assert(ap.status === 403 && done.status === 403, `propriétaire approuve/clôt : ${ap.status} ${done.status}`);
});

test("W5", "Worker : le validateur humain (COO) lit la mission ; l'approbation avant revue est refusée (409) ; le propriétaire ne gagne aucun droit review", async (mf) => {
  const c = await call(mf, "POST", "/api/hq/missions", FREE, T.creator, "203.0.113.36");
  const id = c.payload.mission.id;
  const shown = await call(mf, "GET", `/api/hq/missions/${id}`, undefined, T.coo, "203.0.113.36");
  assert(shown.status === 200, `validateur lit : ${shown.status}`);
  const early = await call(mf, "POST", `/api/hq/missions/${id}/approval`, { decision: "approve", presentedHash: shown.payload.mission.approvalRequest.hash }, T.coo, "203.0.113.36");
  assert(early.status === 409, `approbation hors revue : ${early.status}`);
  const audit = await call(mf, "GET", "/api/hq/audit", undefined, T.owner, "203.0.113.36");
  assert(audit.status === 403, `le propriétaire lit le journal d'audit : ${audit.status} (réservé aux humains)`);
});

let failed = 0;
const mf = new Miniflare(converted);
try {
  await mf.ready;
  for (const item of tests) {
    if (only.size && !only.has(item.id)) continue;
    try { await item.fn(mf); console.log(`PASS ${item.id} — ${item.name}`); } catch (error) { failed += 1; console.log(`FAIL ${item.id} — ${item.name}\n     ${error.message}`); }
  }
} finally {
  await mf.dispose();
  fs.rmSync(persist, { recursive: true, force: true });
}
console.log(failed ? `ÉCHEC — ${failed} test(s) en échec` : "OK — missions libres (E1, E2)");
process.exit(failed ? 1 : 0);
