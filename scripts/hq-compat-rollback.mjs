// B3 (revue PR #15) : compatibilité des données après un rollback vers 45c701a.
// Le stockage du Durable Object ne revient PAS en arrière : l'ancien code lit les données écrites
// par le nouveau. Ce test l'exécute réellement, en local (Miniflare, SQLite), avec LE MÊME dossier de
// stockage : phase A nouveau code (tête), phase B code 45c701a (extrait par git archive), phase C
// retour au nouveau code. Aucun réseau, aucun secret. Prérequis : historique git contenant 45c701a.
// Usage : node scripts/hq-compat-rollback.mjs
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OLD = process.env.HQ_ROLLBACK_REF || "45c701abd8aebcae18a44e8980bfec35c15fd3a3";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-compat-"));
const persist = path.join(work, "persist");
const oldRoot = path.join(work, "ancien");
fs.mkdirSync(oldRoot, { recursive: true });
execFileSync("bash", ["-c", `git -C "${root}" archive "${OLD}" src | tar -x -C "${oldRoot}"`]);

// Pilote local identique pour les deux versions : identités par en-têtes (x-actor…), /__sql en lecture.
function driver(versionRoot, name) {
  const file = path.join(work, `${name}-driver.mjs`);
  fs.writeFileSync(file, `
import { CompanyState as Base, hqDurableStore } from ${JSON.stringify(path.join(versionRoot, "src/worker.js"))};
import { dispatchHq } from ${JSON.stringify(path.join(versionRoot, "src/hq/dispatch.js"))};
export class CompanyState extends Base {
  probe(sql) { try { return { ok: true, rows: this.ctx.storage.sql.exec(sql).toArray() }; } catch (e) { return { ok: false, error: e.message }; } }
}
export default { async fetch(request, env) {
  const url = new URL(request.url);
  const company = env.COMPANY.get(env.COMPANY.idFromName("klirline"));
  if (url.pathname === "/__sql") return Response.json(await company.probe(await request.text()));
  const body = request.method === "GET" ? {} : await request.json().catch(() => ({}));
  try {
    const r = await dispatchHq(hqDurableStore(company), { method: request.method, pathname: url.pathname, searchParams: url.searchParams, body,
      actorId: request.headers.get("x-actor") || "", scopes: (request.headers.get("x-scopes") || "").split(",").filter(Boolean),
      human: request.headers.get("x-human") === "1", orgId: "klirline", now: new Date(request.headers.get("x-now") || Date.now()) });
    return Response.json(r.body, { status: r.status });
  } catch (e) { return Response.json({ error: e.message || "Erreur" }, { status: e.status || 500 }); }
} };`);
  const out = path.join(work, `${name}.bundle.mjs`);
  const b = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [file, "--bundle", "--format=esm", "--platform=neutral", `--outfile=${out}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
  if (b.status !== 0) throw new Error(b.stderr || b.stdout);
  return out;
}
const bundles = { nouveau: driver(root, "nouveau"), ancien: driver(oldRoot, "ancien") };
async function boot(version) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: "klirline-control-center", rootPath: work, scriptPath: bundles[version], modules: true,
    compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"], resourcePersistencePath: persist,
    durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
  }));
  await mf.ready;
  return mf;
}
const T0 = "2026-11-28T15:00:00.000Z";
const A = { actor: "sandbox-klirline", scopes: ["work"] }; // t146u A3b : agent du poste tech-infra (cloisonnement des claims)
const COO = { actor: "coo", scopes: ["work", "review"], human: true };
let mf;
async function call(method, p, body, who = A, now = T0) {
  const headers = { "content-type": "application/json", "x-actor": who.actor, "x-scopes": who.scopes.join(","), "x-now": now };
  if (who.human) headers["x-human"] = "1";
  const r = await mf.dispatchFetch(`http://local${p}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const sql = async (text) => (await mf.dispatchFetch("http://local/__sql", { method: "POST", body: text })).json();
const count = async (table) => Number((await sql(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);
const missionBody = async (id) => JSON.parse((await sql(`SELECT body FROM hq_mission WHERE id = '${id}'`)).rows[0].body);
const results = [];
function check(id, name, ok, detail) { results.push({ id, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${id} — ${name}${ok ? "" : `\n     ${detail}`}`); }
async function inReview() {
  const m = await call("POST", "/api/hq/missions", { template: "klirprospect-synthese" });
  const mid = m.body.mission.id; const tid = m.body.mission.tasks[0].id;
  await call("POST", `/api/hq/missions/${mid}/transition`, { status: "ready" });
  const st = await call("POST", `/api/hq/missions/${mid}/tasks/${tid}/start`, {});
  await call("POST", `/api/hq/missions/${mid}/deliverables`, { taskId: tid, attemptId: st.body.attemptId, claimToken: st.body.claimToken, body: "Livrable fictif (compatibilité)." });
  await call("POST", `/api/hq/missions/${mid}/transition`, { status: "in_review" });
  const shown = await call("GET", `/api/hq/missions/${mid}`, null, COO);
  return { mid, hash: shown.body.mission.approvalRequest?.hash };
}

const ids = {};
try {
  // ---------- Phase A : nouveau code ----------
  mf = await boot("nouveau");
  const m1 = await inReview();
  const ap1 = await call("POST", `/api/hq/missions/${m1.mid}/approval`, { decision: "approve", presentedHash: m1.hash }, COO);
  const m2 = await inReview();
  await call("POST", `/api/hq/missions/${m2.mid}/approval`, { decision: "approve", presentedHash: m2.hash }, COO);
  const close2 = await call("POST", `/api/hq/missions/${m2.mid}/transition`, { status: "done", result: "Synthèse interne prête." }, COO);
  const c1 = await call("POST", "/api/hq/command", { text: "Commande en attente", ownerSlug: "sandbox-klirline" });
  const c2 = await call("POST", "/api/hq/command", { text: "Commande terminée", ownerSlug: "sandbox-klirline" });
  const cl2 = await call("POST", `/api/hq/commands/${c2.body.command.id}/claim`, {});
  await call("PATCH", `/api/hq/commands/${c2.body.command.id}`, { status: "done", proof: "Preuve fictive.", attemptId: cl2.body.command.claim.attemptId, claimToken: cl2.body.claimToken });
  // Mission libre (sans modèle) créée par le nouveau code : tâche par défaut (PR missions libres).
  const m3 = await call("POST", "/api/hq/missions", { objective: "Mission libre fictive (compatibilité)", successCriterion: "Critère fictif", ownerSlug: "office-klirline" });
  const m3ready = await call("POST", `/api/hq/missions/${m3.body.mission.id}/transition`, { status: "ready" });
  Object.assign(ids, { m3: m3.body.mission.id, t3: m3.body.mission.tasks?.[0]?.id, m1: m1.mid, m2: m2.mid, c1: c1.body.command.id, c2: c2.body.command.id });
  const auditA = await count("hq_audit");
  const commandsA = await count("hq_command"); // 2 commandes directes + 2 commandes de tâches de mission
  const approvalA = (await missionBody(m1.mid)).approvals.at(-1);
  check("C0", "Phase A (nouveau code) : mission v2 approuvée non close, mission v2 close, commandes pending et done, journal rempli",
    ap1.status === 200 && ap1.body.mission.approvalValid === true && close2.status === 200 && approvalA.schema === "klirline.hq.approval/v2" && auditA > 10,
    `approbation ${ap1.status}, clôture ${close2.status}, schéma ${approvalA?.schema}, audit ${auditA}`);
  await mf.dispose();

  // ---------- Phase B : rollback, code 45c701a sur les MÊMES données ----------
  mf = await boot("ancien");
  const reads = {};
  for (const [k, p, who] of [["commandes", "/api/hq/commands", A], ["missions", "/api/hq/missions", COO], ["mission1", `/api/hq/missions/${ids.m1}`, COO], ["mission2", `/api/hq/missions/${ids.m2}`, COO], ["roster", "/api/hq/roster", A], ["commande2", `/api/hq/commands/${ids.c2}`, A]]) reads[k] = await call("GET", p, null, who);
  const probeOld = await call("GET", "/api/hq/audit", null, COO); // 45c701a n'a pas cette route : preuve que l'ancien code tourne
  check("CB", "Phase B exécute bien 45c701a (sonde /api/hq/audit : 404 sur l'ancien code)", probeOld.status === 404, `sonde ${probeOld.status}`);
  const badReads = Object.entries(reads).filter(([, r]) => r.status !== 200).map(([k, r]) => `${k}=${r.status}`);
  check("C1", "45c701a lit sans erreur les données du nouveau code (commandes, missions, roster, commande done) — aucun plantage, schéma accepté (hq_audit inconnu ignoré)",
    !badReads.length && reads.commandes.body.commands.length === commandsA && reads.missions.body.missions.length === 3 && reads.commande2.body.command.status === "done" && reads.mission2.body.mission.status === "done",
    `lectures : ${badReads.join(", ") || "ok"} ; commandes=${reads.commandes.body.commands?.length}/${commandsA} missions=${reads.missions.body.missions?.length}`);
  const m3old = await call("GET", `/api/hq/missions/${ids.m3}`, null, COO);
  const m3start = await call("POST", `/api/hq/missions/${ids.m3}/tasks/${ids.t3}/start`, {}, A);
  check("C1b", "45c701a lit sans erreur la mission libre écrite par le nouveau code (tâche par défaut, statut ready) et démarre cette tâche",
    m3ready.status === 200 && m3old.status === 200 && m3old.body.mission.tasks.length === 1 && m3old.body.mission.tasks[0].key === "mission" && (m3start.status === 200 || m3start.status === 201),
    `ready ${m3ready.status}, lecture ${m3old.status}, tâches ${m3old.body.mission?.tasks?.length}, start ${m3start.status} ${m3start.body.error || ""}`);
  check("C2", "45c701a ne reconnaît pas l'approbation v2 : mission v2 approuvée affichée sans approbation valide",
    reads.mission1.body.mission?.approvalValid === false, `approvalValid=${reads.mission1.body.mission?.approvalValid}`);
  const blocked = await call("POST", `/api/hq/missions/${ids.m1}/transition`, { status: "done", result: "Clôture sous l'ancien code." }, COO);
  check("C3", "Mission v2 bloquée sous 45c701a : la clôture est refusée, la mission reste en revue",
    blocked.status >= 400 && blocked.status < 500 && (await missionBody(ids.m1)).status === "in_review", `clôture ${blocked.status} ${blocked.body.error || ""}`);
  const auditB0 = await count("hq_audit");
  const newCmd = await call("POST", "/api/hq/command", { text: "Commande après rollback", ownerSlug: "sandbox-klirline" });
  const claim1 = await call("POST", `/api/hq/commands/${ids.c1}/claim`, {});
  check("C4", "45c701a continue d'écrire (création, claim) ; le journal d'audit reste intact (ni modifié ni vidé)",
    newCmd.status === 201 && claim1.status === 200 && claim1.body.outcome === "issued" && await count("hq_audit") === auditB0 && auditB0 === auditA,
    `création ${newCmd.status}, claim ${claim1.status} ${claim1.body.outcome}, audit ${auditA}→${auditB0}→${await count("hq_audit")}`);
  const reapprove = await call("POST", `/api/hq/missions/${ids.m1}/approval`, { decision: "approve" }, COO);
  const closeOld = await call("POST", `/api/hq/missions/${ids.m1}/transition`, { status: "done", result: "Clôture après réapprobation." }, COO);
  check("C5", "Sortie du blocage sous 45c701a : réapprobation humaine (ancien schéma) puis clôture",
    reapprove.status === 200 && closeOld.status === 200, `réapprobation ${reapprove.status} ${reapprove.body.error || ""}, clôture ${closeOld.status} ${closeOld.body.error || ""}`);
  ids.newCmd = newCmd.body.command?.id;
  await mf.dispose();

  // ---------- Phase C : retour au nouveau code (nouvelle fusion) ----------
  mf = await boot("nouveau");
  const probeNew = await call("GET", "/api/hq/audit", null, COO);
  check("CC", "Phase C exécute bien le nouveau code (sonde /api/hq/audit : 200 pour un humain)", probeNew.status === 200, `sonde ${probeNew.status}`);
  const m1c = await call("GET", `/api/hq/missions/${ids.m1}`, null, COO);
  const listC = await call("GET", "/api/hq/commands", null, A);
  const legacy = (m1c.body.mission?.approvals || []).filter((a) => a.legacy === true);
  check("C6", "Retour au nouveau code : données écrites par 45c701a lisibles ; l'approbation de l'ancien schéma est marquée legacy (ne valide rien) ; journal conservé",
    m1c.status === 200 && listC.status === 200 && listC.body.commands.length === commandsA + 2 && legacy.length >= 1 && await count("hq_audit") >= auditA,
    `mission ${m1c.status}, commandes ${listC.body.commands?.length}, legacy ${legacy.length}, audit ${await count("hq_audit")}`);
} finally {
  if (mf) await mf.dispose().catch(() => {});
  fs.rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `ÉCHEC — ${failed} contrôle(s) en échec` : `OK — compatibilité des données après rollback vers ${OLD.slice(0, 7)}`);
process.exit(failed ? 1 : 0);
