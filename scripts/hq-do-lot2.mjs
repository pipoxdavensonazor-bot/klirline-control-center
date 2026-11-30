// Tests Durable Object du lot 2 (Miniflare local, SQLite) : atomicité mission + commande,
// reprise après interruption, et (B2) atomicité écriture + entrée d'audit (AT1-AT10). Aucun réseau, aucun secret.
// Usage : node scripts/hq-do-lot2.mjs [ID ...]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const only = new Set(process.argv.slice(2));
const persist = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-do-lot2-"));
const bundle = path.join(persist, "driver.mjs");
const built = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [path.join(root, "scripts/hq-do-lot2-driver.mjs"), "--bundle", "--format=esm", "--platform=neutral", `--outfile=${bundle}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || built.stdout);

const mf = new Miniflare(convertV4MiniflareOptions({
  name: "klirline-do-lot2", rootPath: persist, scriptPath: bundle, modules: true, compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"],
  resourcePersistencePath: persist, durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
}));
await mf.ready;

const T0 = "2026-11-28T15:00:00.000Z";
const A = { actor: "sandbox-klirline", scopes: ["work"] }; // t146u A3b : agent du poste tech-infra (cloisonnement des claims)
const COO = { actor: "coo", scopes: ["work", "review"], human: true };
async function call(method, p, body, who = A, now = T0, org = "klirline") {
  const headers = { "content-type": "application/json", "x-actor": who.actor, "x-scopes": (who.scopes || []).join(","), "x-local-now": now, "x-org": org };
  if (who.human) headers["x-human"] = "1";
  const r = await mf.dispatchFetch(`http://local${p}`, { method, headers, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const fault = (point, org) => call("GET", `/__fault?point=${point || ""}`, null, A, T0, org);
const sql = (text, org = "klirline") => call("POST", "/__sql", text, A, T0, org).then((r) => r.body);
function assert(condition, message) { if (!condition) throw new Error(message); }
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });

async function readyMission() {
  const m = await call("POST", "/api/hq/missions", { template: "klirprospect-synthese" });
  assert(m.status === 201, `mission ${m.status}`);
  const mid = m.body.mission.id; const tid = m.body.mission.tasks[0].id;
  await call("POST", `/api/hq/missions/${mid}/transition`, { status: "ready" });
  return { mid, tid };
}
async function missionCommands(mid) {
  const rows = await sql(`SELECT body FROM hq_command WHERE json_extract(body, '$.missionId') = '${mid}'`);
  return rows.rows.map((row) => JSON.parse(row.body));
}

test("E2", "Interruption entre l'écriture de la commande et celle de la mission : rien n'est écrit (transaction), la reprise crée une seule commande", async () => {
  const { mid, tid } = await readyMission();
  await fault("mission-replace");
  const broken = await call("POST", `/api/hq/missions/${mid}/tasks/${tid}/start`, {});
  await fault("");
  assert(broken.status >= 500, `démarrage pendant la panne : ${broken.status}`);
  const orphans = await missionCommands(mid);
  assert(orphans.length === 0, `commande orpheline après la panne : ${orphans.length}`);
  const mission = await call("GET", `/api/hq/missions/${mid}`);
  assert(!mission.body.mission.tasks[0].commandId && mission.body.mission.tasks[0].status !== "running", `mission modifiée malgré la panne : ${JSON.stringify(mission.body.mission.tasks[0])}`);
  const resumed = await call("POST", `/api/hq/missions/${mid}/tasks/${tid}/start`, {});
  assert(resumed.status === 200 && resumed.body.started === true, `reprise : ${resumed.status} ${resumed.body.error || ""}`);
  assert((await missionCommands(mid)).length === 1, "la reprise crée plusieurs commandes");
});

test("E3", "Interruption pendant le dépôt d'un livrable : la commande reste dans son état précédent, la reprise avec le même jeton aboutit", async () => {
  const { mid, tid } = await readyMission();
  const st = await call("POST", `/api/hq/missions/${mid}/tasks/${tid}/start`, {});
  const before = (await missionCommands(mid))[0];
  await fault("mission-replace");
  const broken = await call("POST", `/api/hq/missions/${mid}/deliverables`, { taskId: tid, attemptId: st.body.attemptId, claimToken: st.body.claimToken, body: "Livrable interrompu." });
  await fault("");
  assert(broken.status >= 500, `dépôt pendant la panne : ${broken.status}`);
  const after = (await missionCommands(mid))[0];
  assert(after.status === before.status && after.status !== "done", `commande modifiée malgré la panne : ${before.status} → ${after.status}`);
  const resumed = await call("POST", `/api/hq/missions/${mid}/deliverables`, { taskId: tid, attemptId: st.body.attemptId, claimToken: st.body.claimToken, body: "Livrable interrompu." });
  assert(resumed.status === 200 && resumed.body.mission.deliverables.length === 1, `reprise : ${resumed.status} ${resumed.body.error || ""}`);
});

test("J2", "Journal d'audit dans le Durable Object : écrit à chaque écriture, UPDATE et DELETE refusés par la base elle-même, cloisonné par organisation", async () => {
  await readyMission();
  const before = await sql("SELECT COUNT(*) AS n FROM hq_audit");
  assert(before.ok && before.rows[0].n >= 2, `journal absent ou vide : ${JSON.stringify(before)}`);
  const upd = await sql("UPDATE hq_audit SET body = '{}' WHERE seq = 1");
  const del = await sql("DELETE FROM hq_audit");
  const drop = await sql("DELETE FROM hq_audit WHERE seq = (SELECT MAX(seq) FROM hq_audit)");
  assert(!upd.ok && !del.ok && !drop.ok && /ajout seul/.test(upd.error + del.error), `modification acceptée : ${JSON.stringify([upd, del, drop])}`);
  const after = await sql("SELECT COUNT(*) AS n FROM hq_audit");
  assert(after.rows[0].n === before.rows[0].n, "le nombre d'entrées a changé");
  const human = await call("GET", "/api/hq/audit?limit=5", null, COO);
  const expected = Math.min(5, Number(after.rows[0].n));
  assert(human.status === 200 && human.body.audit.length === expected && human.body.audit.every((e) => e.orgId === "klirline"), `lecture humaine : ${human.status} ${human.body.audit?.length}/${expected}`);
  const other = await call("GET", "/api/hq/audit", null, COO, T0, "org-b");
  assert(other.status === 200 && other.body.audit.length === 0, `journal de B : ${other.body.audit?.length}`);
});

import { randomBytes } from "node:crypto";
const KEYS = { encryptionKey: randomBytes(32).toString("hex"), authKey: randomBytes(32).toString("hex") };
const CEO = { actorId: "ceo", orgId: "klirline", human: true };
const op = (pathname, input, org = "klirline") => mf.dispatchFetch(`http://local${pathname}`, { method: "POST", headers: { "content-type": "application/json", "x-org": org }, body: JSON.stringify(input) }).then(async (r) => ({ status: r.status, body: await r.json() }));
const dump = async (org) => {
  const out = {};
  for (const t of ["hq_command", "hq_mission"]) out[t] = (await sql(`SELECT * FROM ${t} ORDER BY id`, org)).rows;
  out.hq_audit = (await sql("SELECT seq, at, body FROM hq_audit ORDER BY seq", org)).rows;
  return out;
};

test("K1", "B2 : export chiffré (AES-256-GCM) avec manifeste authentifié (HMAC), restauration vérifiée dans un objet vide : données identiques, restauration journalisée", async () => {
  const { mid, tid } = await readyMission();
  await call("POST", `/api/hq/missions/${mid}/tasks/${tid}/start`, {});
  const source = await dump("klirline");
  const exp = await op("/__backup/export", { identity: CEO, reason: "Essai de sauvegarde locale du lot 2", keys: KEYS });
  assert(exp.status === 200 && exp.body.manifest.cipher === "AES-256-GCM" && exp.body.signature.length === 64, `export : ${exp.status} ${exp.body.error || ""}`);
  assert(!exp.body.ciphertext.includes("hq_command") && !JSON.stringify(exp.body).includes(mid), "le paquet exporté contient des données en clair");
  const res = await op("/__backup/restore", { identity: CEO, reason: "Essai de restauration locale du lot 2", bundle: exp.body, keys: KEYS }, "klirline-restauration");
  assert(res.status === 200 && res.body.restored.hq_command === source.hq_command.length, `restauration : ${res.status} ${res.body.error || ""}`);
  const target = await dump("klirline-restauration");
  assert(JSON.stringify(target.hq_command) === JSON.stringify(source.hq_command) && JSON.stringify(target.hq_mission) === JSON.stringify(source.hq_mission), "données restaurées différentes");
  assert(JSON.stringify(target.hq_audit.slice(0, source.hq_audit.length)) === JSON.stringify(source.hq_audit), "journal d'audit restauré différent");
  assert(JSON.parse(target.hq_audit.at(-1).body).action === "backup.restore", "restauration non journalisée");
  const read = await call("GET", `/api/hq/missions/${mid}`, null, A, T0, "klirline-restauration");
  assert(read.status === 200 && read.body.mission.id === mid, `lecture après restauration : ${read.status}`);
});

test("K2", "B2 : refus — machine, rôle non ceo, sans justification, mauvaise clé, manifeste ou chiffré altéré, autre organisation, objet cible non vide", async () => {
  await readyMission();
  const exp = await op("/__backup/export", { identity: CEO, reason: "Sauvegarde pour les tests de refus", keys: KEYS });
  const reason = "Restauration de test (refus attendu)";
  const cases = {
    machine: await op("/__backup/export", { identity: { actorId: "ceo", orgId: "klirline", human: false }, reason, keys: KEYS }),
    coo: await op("/__backup/export", { identity: { actorId: "coo", orgId: "klirline", human: true }, reason, keys: KEYS }),
    sansMotif: await op("/__backup/export", { identity: CEO, reason: "", keys: KEYS }),
    mauvaiseCle: await op("/__backup/restore", { identity: CEO, reason, bundle: exp.body, keys: { ...KEYS, encryptionKey: randomBytes(32).toString("hex") } }, "vide-1"),
    mauvaiseAuth: await op("/__backup/restore", { identity: CEO, reason, bundle: exp.body, keys: { ...KEYS, authKey: randomBytes(32).toString("hex") } }, "vide-2"),
    manifeste: await op("/__backup/restore", { identity: CEO, reason, bundle: { ...exp.body, manifest: { ...exp.body.manifest, exportedAt: "2020-01-01T00:00:00.000Z" } }, keys: KEYS }, "vide-3"),
    chiffre: await op("/__backup/restore", { identity: CEO, reason, bundle: { ...exp.body, ciphertext: `${exp.body.ciphertext[0] === "A" ? "B" : "A"}${exp.body.ciphertext.slice(1)}` }, keys: KEYS }, "vide-4"),
    autreOrg: await op("/__backup/restore", { identity: { ...CEO, orgId: "org-b" }, reason, bundle: exp.body, keys: KEYS }, "vide-5"),
    nonVide: await op("/__backup/restore", { identity: CEO, reason, bundle: exp.body, keys: KEYS }, "klirline"),
  };
  const bad = Object.entries(cases).filter(([, r]) => r.status < 400).map(([k, r]) => `${k}=${r.status}`);
  assert(!bad.length, `acceptés à tort : ${bad.join(", ")}`);
  const expected = { machine: /humain/, coo: /Rôle/, sansMotif: /Justification/, mauvaiseCle: /déchiffrement/, mauvaiseAuth: /non authentifié/, manifeste: /non authentifié/, chiffre: /altéré/, autreOrg: /autre organisation/, nonVide: /pas vide/ };
  const wrong = Object.entries(expected).filter(([k, re]) => !re.test(cases[k].body.error || "")).map(([k]) => `${k} « ${cases[k].body.error} »`);
  assert(!wrong.length, `motifs inattendus : ${wrong.join(" ; ")}`);
  for (const org of ["vide-1", "vide-2", "vide-3", "vide-4", "vide-5"]) {
    const n = (await sql("SELECT (SELECT COUNT(*) FROM hq_command) + (SELECT COUNT(*) FROM hq_mission) AS n", org)).rows?.[0]?.n ?? 0;
    assert(n === 0, `données écrites malgré le refus dans ${org}`);
  }
});

test("K3", "B1 : PITR réservé à un humain ceo avec justification ; disponibilité locale constatée", async () => {
  const machine = await op("/__pitr/bookmark", { identity: { actorId: "ops", orgId: "klirline", human: false }, reason: "Signet de test PITR", time: T0 });
  const restoreMachine = await op("/__pitr/restore", { identity: { actorId: "ceo", orgId: "klirline", human: false }, reason: "Restauration PITR de test", bookmark: "x" });
  assert(machine.status >= 400 && restoreMachine.status >= 400 && /humain/.test(machine.body.error) && /humain/.test(restoreMachine.body.error), `PITR machine : ${machine.status} ${restoreMachine.status}`);
  const human = await op("/__pitr/bookmark", { identity: CEO, reason: "Signet de test PITR", time: new Date().toISOString() });
  console.log(`     (constat) PITR local : ${human.status} ${human.body.bookmark ? "signet obtenu" : human.body.error}`);
  assert(human.status === 200 || /indisponible|not supported|not implement|does not implement point-in-time/i.test(human.body.error || ""), `PITR humain : ${human.status} ${human.body.error}`);
});

test("K4", "Aucune route d'administration : /api/hq/backup, /api/hq/restore, /api/hq/pitr introuvables pour tous", async () => {
  for (const p of ["/api/hq/backup", "/api/hq/restore", "/api/hq/pitr", "/api/hq/export"]) {
    for (const who of [A, COO]) {
      const r = await call("POST", p, {}, who);
      assert(r.status === 404, `${p} (${who.actor}) : ${r.status}`);
    }
  }
});


// ---------- B2 (revue PR #15) : écriture sensible et entrée d'audit atomiques ----------
// La panne « audit » fait échouer l'ajout au journal À L'INTÉRIEUR de la transaction de l'écriture.
const auditCount = async (org = "klirline") => Number((await sql("SELECT COUNT(*) AS n FROM hq_audit", org)).rows[0].n);
const commandRow = async (id, org = "klirline") => { const r = await sql(`SELECT body FROM hq_command WHERE id = '${id}'`, org); return r.rows[0] ? JSON.parse(r.rows[0].body) : null; };
const missionRow = async (id, org = "klirline") => { const r = await sql(`SELECT body FROM hq_mission WHERE id = '${id}'`, org); return r.rows[0] ? JSON.parse(r.rows[0].body) : null; };
async function underAuditFault(fn, org = "klirline") {
  const before = await auditCount(org);
  await fault("audit", org);
  let response;
  try { response = await fn(); } finally { await fault("", org); }
  assert(response.status >= 500, `réponse pendant la panne du journal : ${response.status} (attendu une erreur)`);
  assert(await auditCount(org) === before, "une entrée d'audit a été écrite pendant la panne");
  return response;
}
async function inReviewDo() {
  const { mid, tid } = await readyMission();
  const st = await call("POST", `/api/hq/missions/${mid}/tasks/${tid}/start`, {});
  const dl = await call("POST", `/api/hq/missions/${mid}/deliverables`, { taskId: tid, attemptId: st.body.attemptId, claimToken: st.body.claimToken, body: "Livrable fictif B2." });
  assert(dl.status === 200, `livrable ${dl.status} ${dl.body.error || ""}`);
  const rv = await call("POST", `/api/hq/missions/${mid}/transition`, { status: "in_review" });
  assert(rv.status === 200, `revue ${rv.status} ${rv.body.error || ""}`);
  const shown = await call("GET", `/api/hq/missions/${mid}`, null, COO);
  return { mid, hash: shown.body.mission.approvalRequest.hash };
}

test("AT1", "Création de commande (Idempotency-Key) : panne du journal → erreur, aucune commande ; reprise = created (une seule) ; nouvelle reprise = duplicate", async () => {
  const body = { text: "Commande fictive B2", ownerSlug: "sandbox-klirline", idempotencyKey: "b2-creation-0001" };
  await underAuditFault(() => call("POST", "/api/hq/command", body));
  const none = await sql("SELECT COUNT(*) AS n FROM hq_command WHERE json_extract(body, '$.idempotencyKey') = 'b2-creation-0001'");
  assert(none.rows[0].n === 0, "commande écrite malgré la panne du journal");
  const n0 = await auditCount();
  const ok = await call("POST", "/api/hq/command", body);
  assert(ok.status === 201 && ok.body.outcome === "created", `reprise : ${ok.status} ${ok.body.outcome}`);
  assert(await auditCount() === n0 + 1, "reprise : il faut exactement une entrée d'audit");
  const dup = await call("POST", "/api/hq/command", body);
  assert(dup.status === 200 && dup.body.outcome === "duplicate" && dup.body.command.id === ok.body.command.id, `rejeu : ${dup.status} ${dup.body.outcome}`);
  const rows = await sql("SELECT COUNT(*) AS n FROM hq_command WHERE json_extract(body, '$.idempotencyKey') = 'b2-creation-0001'");
  assert(rows.rows[0].n === 1 && await auditCount() === n0 + 2, "doublon créé ou rejeu non journalisé");
});

test("AT2", "Création de mission : panne du journal → erreur, aucune mission", async () => {
  const before = (await sql("SELECT COUNT(*) AS n FROM hq_mission")).rows[0].n;
  await underAuditFault(() => call("POST", "/api/hq/missions", { template: "klirprospect-synthese" }));
  assert((await sql("SELECT COUNT(*) AS n FROM hq_mission")).rows[0].n === before, "mission écrite malgré la panne du journal");
});

test("AT3", "Prise (claim) et changement de statut (PATCH done) : panne du journal → commande inchangée ; reprise avec la même tentative aboutit", async () => {
  const c = await call("POST", "/api/hq/command", { text: "Commande fictive B2 statut", ownerSlug: "sandbox-klirline" });
  const id = c.body.command.id;
  await underAuditFault(() => call("POST", `/api/hq/commands/${id}/claim`, {}));
  const still = await commandRow(id);
  assert(still.status === "pending" && !still.claim, `claim écrit malgré la panne : ${still.status}`);
  const cl = await call("POST", `/api/hq/commands/${id}/claim`, {});
  assert(cl.status === 200 && cl.body.claimToken, `reprise du claim : ${cl.status}`);
  const cred = { attemptId: cl.body.command.claim.attemptId, claimToken: cl.body.claimToken };
  await underAuditFault(() => call("PATCH", `/api/hq/commands/${id}`, { status: "done", proof: "Preuve fictive B2.", ...cred }));
  assert((await commandRow(id)).status === "dispatched", "statut changé malgré la panne du journal");
  const done = await call("PATCH", `/api/hq/commands/${id}`, { status: "done", proof: "Preuve fictive B2.", ...cred });
  assert(done.status === 200 && done.body.outcome === "completed", `reprise : ${done.status} ${done.body.outcome}`);
});

test("AT4", "Démarrage de tâche, approbation humaine et clôture de mission : panne du journal → mission et commande inchangées ; reprises abouties", async () => {
  const { mid, tid } = await readyMission();
  await underAuditFault(() => call("POST", `/api/hq/missions/${mid}/tasks/${tid}/start`, {}));
  assert((await missionCommands(mid)).length === 0 && !(await missionRow(mid)).tasks[0].commandId, "tâche démarrée malgré la panne");
  const m = await inReviewDo();
  const approvalsBefore = JSON.stringify((await missionRow(m.mid)).approvals || []);
  await underAuditFault(() => call("POST", `/api/hq/missions/${m.mid}/approval`, { decision: "approve", presentedHash: m.hash }, COO));
  assert(JSON.stringify((await missionRow(m.mid)).approvals || []) === approvalsBefore, "approbation écrite malgré la panne");
  const ap = await call("POST", `/api/hq/missions/${m.mid}/approval`, { decision: "approve", presentedHash: m.hash }, COO);
  assert(ap.status === 200 && ap.body.mission.approvalValid === true, `reprise de l'approbation : ${ap.status} ${ap.body.error || ""}`);
  await underAuditFault(() => call("POST", `/api/hq/missions/${m.mid}/transition`, { status: "done", result: "Synthèse interne prête." }, COO));
  assert((await missionRow(m.mid)).status === "in_review", "mission close malgré la panne");
  const close = await call("POST", `/api/hq/missions/${m.mid}/transition`, { status: "done", result: "Synthèse interne prête." }, COO);
  assert(close.status === 200 && close.body.mission.status === "done", `reprise de la clôture : ${close.status} ${close.body.error || ""}`);
  const entries = (await call("GET", "/api/hq/audit?limit=20", null, COO)).body.audit.filter((e) => e.missionId === m.mid);
  assert(entries.some((e) => e.action.endsWith("/approval") && e.result.status === 200) && entries.some((e) => e.action.endsWith("/transition") && e.result.status === 200), "approbation ou clôture réussie non journalisée");
});

test("AT5", "Dérogation humaine (overrideReason) sur une commande sous bail : panne du journal → aucune dérogation écrite ; reprise tracée", async () => {
  const c = await call("POST", "/api/hq/command", { text: "Commande fictive B2 dérogation", ownerSlug: "sandbox-klirline" });
  const id = c.body.command.id;
  await call("POST", `/api/hq/commands/${id}/claim`, {});
  const body = { status: "blocked", agentNote: "Agent injoignable.", overrideReason: "Agent injoignable, reprise par un humain (test B2)." };
  await underAuditFault(() => call("PATCH", `/api/hq/commands/${id}`, body, COO));
  const still = await commandRow(id);
  assert(still.status === "dispatched" && !(still.overrides || []).length, "dérogation écrite malgré la panne");
  const ok = await call("PATCH", `/api/hq/commands/${id}`, body, COO);
  assert(ok.status === 200 && ok.body.command.status === "blocked", `reprise : ${ok.status} ${ok.body.error || ""}`);
  const entry = (await call("GET", "/api/hq/audit?limit=5", null, COO)).body.audit.find((e) => e.commandId === id && e.authorization.override);
  assert(entry && entry.result.status === 200, "dérogation non journalisée");
});

test("AT6", "Restauration chiffrée : panne du journal → objet cible toujours vide (tout annulé) ; reprise restaurée et journalisée", async () => {
  await readyMission();
  const exp = await op("/__backup/export", { identity: CEO, reason: "Sauvegarde pour le test B2", keys: KEYS });
  assert(exp.status === 200, `export : ${exp.status}`);
  const target = "klirline-restauration-b2";
  await fault("audit", target);
  const broken = await op("/__backup/restore", { identity: CEO, reason: "Restauration pendant une panne du journal", bundle: exp.body, keys: KEYS }, target);
  await fault("", target);
  assert(broken.status >= 500, `restauration pendant la panne : ${broken.status}`);
  const n = (await sql("SELECT (SELECT COUNT(*) FROM hq_command) + (SELECT COUNT(*) FROM hq_mission) + (SELECT COUNT(*) FROM hq_audit) AS n", target)).rows[0].n;
  assert(n === 0, `objet cible modifié malgré la panne : ${n} ligne(s)`);
  const ok = await op("/__backup/restore", { identity: CEO, reason: "Restauration après la panne du journal", bundle: exp.body, keys: KEYS }, target);
  assert(ok.status === 200, `reprise : ${ok.status} ${ok.body.error || ""}`);
  const last = (await sql("SELECT body FROM hq_audit ORDER BY seq DESC LIMIT 1", target)).rows[0];
  assert(JSON.parse(last.body).action === "backup.restore", "restauration non journalisée");
});

test("AT7", "Balayage des baux (changement de statut sur lecture) : panne du journal → erreur, bail inchangé ; ensuite expiration journalisée", async () => {
  const c = await call("POST", "/api/hq/command", { text: "Commande fictive B2 bail", ownerSlug: "sandbox-klirline" });
  const id = c.body.command.id;
  await call("POST", `/api/hq/commands/${id}/claim`, {});
  const later = "2026-11-28T15:31:00.000Z";
  await underAuditFault(() => call("GET", "/api/hq/commands", null, A, later));
  assert((await commandRow(id)).status === "dispatched", "bail expiré sans entrée d'audit");
  const r = await call("GET", "/api/hq/commands", null, A, later);
  assert(r.status === 200 && (await commandRow(id)).status === "pending", `balayage : ${r.status} ${(await commandRow(id)).status}`);
  const entry = (await call("GET", "/api/hq/audit?limit=10", null, COO)).body.audit.find((e) => e.commandId === id && /^lease-expired/.test(e.result.outcome || ""));
  assert(entry && entry.actorId === "system:sweep" && entry.action === "SYSTEM lease.expired", `expiration non journalisée : ${JSON.stringify(entry)}`);
});

test("AT8", "Refus avant toute écriture (403) pendant une panne du journal : 503, rien n'est écrit ; sans panne : 403 journalisé", async () => {
  const before = (await sql("SELECT COUNT(*) AS n FROM hq_command")).rows[0].n;
  const r = await underAuditFault(() => call("POST", "/api/hq/command", { text: "Sans portée" }, { actor: "agent-x", scopes: [] }));
  assert(r.status === 503 && /rien n'a été écrit/.test(r.body.error || ""), `réponse : ${r.status} ${r.body.error}`);
  assert((await sql("SELECT COUNT(*) AS n FROM hq_command")).rows[0].n === before, "commande écrite");
  const n0 = await auditCount();
  const refused = await call("POST", "/api/hq/command", { text: "Sans portée" }, { actor: "agent-x", scopes: [] });
  assert(refused.status === 403 && await auditCount() === n0 + 1, `refus : ${refused.status}, journal +${(await auditCount()) - n0}`);
});

test("AT9", "Une écriture réussie = exactement une entrée d'audit (plus de double écriture), dans le même objet", async () => {
  const n0 = await auditCount();
  const c = await call("POST", "/api/hq/command", { text: "Commande fictive B2 comptage", ownerSlug: "sandbox-klirline" });
  const cl = await call("POST", `/api/hq/commands/${c.body.command.id}/claim`, {});
  await call("POST", `/api/hq/commands/${c.body.command.id}/heartbeat`, { attemptId: cl.body.command.claim.attemptId, claimToken: cl.body.claimToken });
  assert(await auditCount() === n0 + 3, `3 écritures, ${(await auditCount()) - n0} entrées`);
});

test("AT10", "PITR : réconciliation après restauration (hqPitrRecord) réservée à un humain ceo ; entrée « pitr.restored » écrite", async () => {
  const machine = await op("/__pitr/record", { identity: { actorId: "ceo", orgId: "klirline", human: false }, reason: "Réconciliation PITR de test", bookmark: "signet-fictif", undo: "annulation-fictive" });
  assert(machine.status >= 400, `machine : ${machine.status}`);
  const missing = await op("/__pitr/record", { identity: CEO, reason: "Réconciliation PITR de test", bookmark: "signet-fictif" });
  assert(missing.status === 400, `sans signet d'annulation : ${missing.status}`);
  const ok = await op("/__pitr/record", { identity: CEO, reason: "Réconciliation PITR de test", bookmark: "signet-fictif", undo: "annulation-fictive" });
  assert(ok.status === 200 && ok.body.recorded === true, `réconciliation : ${ok.status} ${ok.body.error || ""}`);
  const last = JSON.parse((await sql("SELECT body FROM hq_audit ORDER BY seq DESC LIMIT 1")).rows[0].body);
  assert(last.action === "pitr.restored" && last.undoBookmark === "annulation-fictive", "entrée de réconciliation absente");
});

let failed = 0;
try {
  for (const item of tests) {
    if (only.size && !only.has(item.id)) continue;
    try { await item.fn(); console.log(`PASS ${item.id} — ${item.name}`); } catch (error) { failed += 1; console.log(`FAIL ${item.id} — ${item.name}\n     ${error.message}`); }
  }
} finally {
  await mf.dispose();
  fs.rmSync(persist, { recursive: true, force: true });
}
console.log(failed ? `ÉCHEC — ${failed} test(s) en échec` : "OK — Durable Object lot 2");
process.exit(failed ? 1 : 0);
