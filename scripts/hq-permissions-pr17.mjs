// SEC-PR17-01/02 : matrice des permissions des routes de mission (identité × organisation × portée ×
// opération) et tests complémentaires. Même script lancé sur 756af7d (avant) et sur le correctif (après).
// Partie 1 : pilote local du lot 2 (Durable Object SQLite + dispatch réels, identités par en-têtes de test,
// panne du journal injectable). Partie 2 : Worker complet (JWT Access signés localement) pour l'identité
// sans organisation. Valeurs factices, aucun réseau externe, aucun secret ; claimToken jamais affiché.
// Usage : node scripts/hq-permissions-pr17.mjs [--matrix <fichier.json>]
import { spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const matrixOut = process.argv.includes("--matrix") ? process.argv[process.argv.indexOf("--matrix") + 1] : null;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-perm-pr17-"));
const esbuild = (entry, out) => {
  const b = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [entry, "--bundle", "--format=esm", "--platform=neutral", `--outfile=${out}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
  if (b.status !== 0) throw new Error(b.stderr || b.stdout);
  return out;
};
const results = [];
const record = (id, name, ok, detail) => { results.push({ id, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${id} — ${name}${ok ? "" : `\n     ${detail}`}`); };
const MARK = "OBJ-CONFIDENTIEL-PR17";
const OBJECTIVE = `${MARK} : objectif fictif de la mission`;

// ---------- Partie 1 : pilote DO ----------
const persist = path.join(work, "do");
const mf = new Miniflare(convertV4MiniflareOptions({
  name: "klirline-perm-pr17", rootPath: work, scriptPath: esbuild(path.join(root, "scripts/hq-do-lot2-driver.mjs"), path.join(work, "driver.mjs")), modules: true,
  compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"], resourcePersistencePath: persist,
  durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
}));
await mf.ready;
async function call(method, p, body, who) {
  const headers = { "content-type": "application/json", "x-actor": who.actor, "x-scopes": (who.scopes || []).join(","), "x-org": who.org || "klirline" };
  if (who.human) headers["x-human"] = "1";
  const r = await mf.dispatchFetch(`http://local${p}`, { method, headers, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body || {}) });
  const text = await r.text();
  let json = {}; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 200) }; }
  return { status: r.status, body: json, text };
}
const sql = async (text, org = "klirline") => (await call("POST", "/__sql", text, { actor: "x", org })).body;
const fault = (point, org = "klirline") => call("GET", `/__fault?point=${point || ""}`, null, { actor: "x", org });
const count = async (table, where = "1=1", org = "klirline") => Number((await sql(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, org)).rows[0].n);

const ID = {
  creator: { label: "machine créatrice (office-poll)", kind: "machine", actor: "office-poll", scopes: ["work"], org: "klirline" },
  owner: { label: "machine propriétaire (office-klirline)", kind: "propriétaire", actor: "office-klirline", scopes: ["work"], org: "klirline" },
  coo: { label: "humain validateur (coo)", kind: "validateur", actor: "coo", scopes: ["work", "review"], human: true, org: "klirline" },
  ceo: { label: "humain CEO", kind: "humain", actor: "ceo", scopes: ["work", "review"], human: true, org: "klirline" },
  review: { label: "machine review (ops-review)", kind: "machine", actor: "ops-review", scopes: ["review"], org: "klirline" },
  otherM: { label: "autre machine même org", kind: "autre", actor: "machine-x", scopes: ["work"], org: "klirline" },
  otherH: { label: "autre humain même org (work)", kind: "autre", actor: "klirbuild", scopes: ["work"], human: true, org: "klirline" },
  ownerB: { label: "propriétaire, autre org", kind: "propriétaire", actor: "office-klirline", scopes: ["work"], org: "org-b" },
  creatorB: { label: "créateur, autre org", kind: "créateur", actor: "office-poll", scopes: ["work"], org: "org-b" },
  ceoB: { label: "humain CEO, autre org", kind: "humain", actor: "ceo", scopes: ["work", "review"], human: true, org: "org-b" },
};
const READERS = new Set(["creator", "owner", "coo", "ceo", "review"]);
const C = ID.creator; const COO = ID.coo;

// Montages (tous écrits par la machine créatrice et le COO, organisation klirline).
const fx = {
  async qualify() { const m = await call("POST", "/api/hq/missions", { objective: OBJECTIVE, successCriterion: "Critère fictif", ownerSlug: "office-klirline" }, C); if (m.status !== 201) throw new Error(`montage : ${m.status} ${m.body.error}`); return { mid: m.body.mission.id, tid: m.body.mission.tasks[0]?.id }; },
  async ready() { const f = await fx.qualify(); await call("POST", `/api/hq/missions/${f.mid}/transition`, { status: "ready" }, C); return f; },
  async running() { const f = await fx.ready(); const s = await call("POST", `/api/hq/missions/${f.mid}/tasks/${f.tid}/start`, {}, C); return { ...f, cred: { attemptId: s.body.attemptId, claimToken: s.body.claimToken } }; },
  async inReview() {
    const f = await fx.running();
    await call("POST", `/api/hq/missions/${f.mid}/deliverables`, { taskId: f.tid, ...f.cred, body: "Livrable fictif de montage." }, C);
    await call("POST", `/api/hq/missions/${f.mid}/transition`, { status: "in_review" }, C);
    const shown = await call("GET", `/api/hq/missions/${f.mid}`, null, COO);
    return { ...f, hash: shown.body.mission.approvalRequest.hash };
  },
  async approved() { const f = await fx.inReview(); await call("POST", `/api/hq/missions/${f.mid}/approval`, { decision: "approve", presentedHash: f.hash }, COO); return f; },
};
const OPS = {
  lecture: { setup: fx.qualify, run: (f, who) => call("GET", `/api/hq/missions/${f.mid}`, null, who) },
  transition: { setup: fx.qualify, run: (f, who) => call("POST", `/api/hq/missions/${f.mid}/transition`, { status: "ready" }, who) },
  demarrage: { setup: fx.ready, run: (f, who) => call("POST", `/api/hq/missions/${f.mid}/tasks/${f.tid}/start`, {}, who) },
  livrable: { setup: fx.running, run: (f, who, key) => call("POST", `/api/hq/missions/${f.mid}/deliverables`, { taskId: f.tid, ...(key === "creator" ? f.cred : { attemptId: "att-fictif", claimToken: "jeton-fictif" }), body: "Livrable fictif déposé par le test." }, who) },
  approbation: { setup: fx.inReview, run: (f, who) => call("POST", `/api/hq/missions/${f.mid}/approval`, { decision: "approve", presentedHash: f.hash }, who) },
  cloture: { setup: fx.approved, run: (f, who) => call("POST", `/api/hq/missions/${f.mid}/transition`, { status: "done", result: "Résultat fictif." }, who) },
  action_externe: { setup: fx.ready, run: (f, who) => call("POST", `/api/hq/missions/${f.mid}/actions`, { type: "email", recipient: "test@example.invalid", body: "Brouillon fictif", idempotencyKey: `act-${randomUUID().slice(0, 12)}` }, who) },
};
// Attendu. Non-lecteur : 404 uniforme, corps identique à celui d'une mission inexistante, aucune donnée.
function expected(key, op) {
  const who = ID[key];
  if (!READERS.has(key)) return { status: 404, note: "404 uniforme (non-lecteur)" };
  const work = who.scopes.includes("work"); const review = who.scopes.includes("review");
  if (op === "lecture") return { status: 200 };
  if (op === "transition" || op === "demarrage") return work ? { status: 200 } : { status: 403, note: "portée work manquante" };
  if (op === "livrable") return !work ? { status: 403, note: "portée work manquante" } : key === "creator" ? { status: 200 } : { refused: true, note: "refus de la tentative (jeton inconnu), pas 200" };
  if (op === "approbation" || op === "cloture") return review && who.human ? { status: 200 } : { status: 403, note: who.human ? "portée review manquante" : "machine : décision humaine requise" };
  if (op === "action_externe") return work ? { status: 403, note: "brouillon bloqué : approbation manquante (refus métier)" } : { status: 403, note: "portée work manquante" };
  return {};
}
const ghost = (f) => ({ mid: `msn-${randomUUID()}`, tid: `tsk-${randomUUID()}`, hash: f.hash, cred: { attemptId: "att-fictif", claimToken: "jeton-fictif" } });
const leaks = (r, f) => r.text.includes(MARK) || r.text.includes(f.mid) || /"tasks"|"events"|"objective"/.test(r.text);
const matrix = [];
for (const op of Object.keys(OPS)) {
  for (const key of Object.keys(ID)) {
    const f = await OPS[op].setup();
    const r = await OPS[op].run(f, ID[key], key);
    const g = await OPS[op].run(ghost(f), ID[key], key);
    const exp = expected(key, op);
    const leak = !READERS.has(key) && leaks(r, f);
    const oracle = !READERS.has(key) && (r.status !== g.status || JSON.stringify(r.body) !== JSON.stringify(g.body));
    const statusOk = exp.refused ? (r.status >= 400 && r.status !== 404) : r.status === exp.status;
    const ok = statusOk && !leak && !oracle;
    matrix.push({ op, identity: key, label: ID[key].label, kind: ID[key].kind, org: ID[key].org === "klirline" ? "même" : "autre", scopes: ID[key].scopes.join("+") + (ID[key].human ? " (humain)" : " (machine)"),
      expected: exp.refused ? "4xx ≠ 404" : String(exp.status), note: exp.note || "", observed: r.status, ghost: g.status, leak, oracle, ok,
      error: String(r.body.error || "").slice(0, 80) });
  }
}
const cellFail = matrix.filter((c) => !c.ok);
console.log("\nMatrice (op · identité · attendu · observé · inexistante · fuite · oracle)");
for (const c of matrix) console.log(`${c.ok ? "ok  " : "KO  "} ${c.op.padEnd(14)} ${c.identity.padEnd(8)} att=${c.expected.padEnd(9)} obs=${c.observed} inex=${c.ghost} fuite=${c.leak ? "OUI" : "non"} oracle=${c.oracle ? "OUI" : "non"}${c.error ? ` « ${c.error} »` : ""}`);
record("M", `Matrice : ${matrix.length} cases, ${matrix.length - cellFail.length} conformes`, cellFail.length === 0, `${cellFail.length} case(s) non conforme(s)`);
const rows = (pred) => matrix.filter(pred);
const allOk = (list) => list.length > 0 && list.every((c) => c.ok);
record("P1", "Non-propriétaire de la même organisation (machine et humain work) : 404 uniforme sur toutes les écritures, aucune donnée", allOk(rows((c) => ["otherM", "otherH"].includes(c.identity))), rows((c) => ["otherM", "otherH"].includes(c.identity) && !c.ok).map((c) => `${c.identity}/${c.op}=${c.observed}${c.leak ? "+fuite" : ""}${c.oracle ? "+oracle" : ""}`).join(", "));
record("P2", "Propriétaire (et créateur, CEO) d'une autre organisation : 404 uniforme", allOk(rows((c) => ["ownerB", "creatorB", "ceoB"].includes(c.identity))), rows((c) => ["ownerB", "creatorB", "ceoB"].includes(c.identity) && !c.ok).map((c) => `${c.identity}/${c.op}=${c.observed}`).join(", "));
record("P4", "Machine tentant une approbation ou une clôture humaine : 403 (créatrice, propriétaire, review)", allOk(rows((c) => ["approbation", "cloture"].includes(c.op) && ["creator", "owner", "review"].includes(c.identity))), rows((c) => ["approbation", "cloture"].includes(c.op) && ["creator", "owner", "review"].includes(c.identity) && !c.ok).map((c) => `${c.identity}/${c.op}=${c.observed}`).join(", "));
record("P5", "Acteur non autorisé qui démarre une tâche : 404, aucun claimToken renvoyé", allOk(rows((c) => c.op === "demarrage" && !READERS.has(c.identity))), rows((c) => c.op === "demarrage" && !READERS.has(c.identity) && !c.ok).map((c) => `${c.identity}=${c.observed}`).join(", "));

// P6 : dépôt par un non-lecteur, y compris avec les identifiants RÉELS de la tentative (jeton volé).
{
  const f = await fx.running();
  const bogus = await call("POST", `/api/hq/missions/${f.mid}/deliverables`, { taskId: f.tid, attemptId: "att-fictif", claimToken: "jeton-fictif", body: "Livrable fictif non autorisé." }, ID.otherM);
  const stolen = await call("POST", `/api/hq/missions/${f.mid}/deliverables`, { taskId: f.tid, ...f.cred, body: "Livrable fictif avec un jeton volé." }, ID.otherM);
  const row = JSON.parse((await sql(`SELECT body FROM hq_mission WHERE id = '${f.mid}'`)).rows[0].body);
  record("P6", "Acteur non autorisé qui dépose un livrable (jeton inconnu ou jeton réel volé) : 404, rien d'écrit",
    bogus.status === 404 && stolen.status === 404 && (row.deliverables || []).length === 0 && !leaks(stolen, f),
    `jeton inconnu ${bogus.status}, jeton volé ${stolen.status}, livrables écrits ${(row.deliverables || []).length}`);
}
// P7 : transitions concurrentes d'une mission libre sans tâche (forme d'avant la PR #17).
{
  const f = await fx.qualify();
  const row = JSON.parse((await sql(`SELECT body FROM hq_mission WHERE id = '${f.mid}'`)).rows[0].body);
  await sql(`UPDATE hq_mission SET body = '${JSON.stringify({ ...row, tasks: [] }).replace(/'/g, "''")}' WHERE id = '${f.mid}'`);
  const rs = await Promise.all([1, 2, 3, 4].map(() => call("POST", `/api/hq/missions/${f.mid}/transition`, { status: "ready" }, C)));
  const after = JSON.parse((await sql(`SELECT body FROM hq_mission WHERE id = '${f.mid}'`)).rows[0].body);
  const okN = rs.filter((r) => r.status === 200).length;
  record("P7", "4 transitions « ready » concurrentes d'une mission libre sans tâche : une seule réussit, une seule tâche à l'arrivée",
    okN === 1 && after.tasks.length === 1 && after.status === "ready" && after.events.filter((e) => e.type === "task").length === 1,
    `réussites ${okN}, statuts ${rs.map((r) => r.status)}, tâches ${after.tasks.length}`);
}
// P8 : panne du journal pendant la création d'une mission libre : rien n'est écrit.
{
  const m0 = await count("hq_mission"); const a0 = await count("hq_audit"); const c0 = await count("hq_command");
  await fault("audit");
  let r; try { r = await call("POST", "/api/hq/missions", { objective: OBJECTIVE, successCriterion: "Critère fictif", ownerSlug: "office-klirline" }, C); } finally { await fault(""); }
  const m1 = await count("hq_mission"); const a1 = await count("hq_audit"); const c1 = await count("hq_command");
  const retry = await call("POST", "/api/hq/missions", { objective: OBJECTIVE, successCriterion: "Critère fictif", ownerSlug: "office-klirline" }, C);
  record("P8", "Panne du journal pendant la création d'une mission libre : erreur, ni mission ni tâche ni commande ni audit ; reprise = 1 mission, 1 tâche, 1 entrée",
    r.status >= 500 && m1 === m0 && a1 === a0 && c1 === c0 && retry.status === 201 && retry.body.mission.tasks.length === 1 && await count("hq_mission") === m0 + 1 && await count("hq_audit") === a0 + 1,
    `panne ${r.status}, missions ${m0}→${m1}, audit ${a0}→${a1}, commandes ${c0}→${c1}, reprise ${retry.status}`);
}
// P9 : tentatives de double création de tâche.
{
  const f = await fx.qualify();
  const r1 = await call("POST", `/api/hq/missions/${f.mid}/transition`, { status: "ready" }, C);
  const r2 = await call("POST", `/api/hq/missions/${f.mid}/transition`, { status: "ready" }, C);
  const s1 = await call("POST", `/api/hq/missions/${f.mid}/tasks/${f.tid}/start`, {}, C);
  const s2 = await call("POST", `/api/hq/missions/${f.mid}/tasks/${f.tid}/start`, {}, C);
  const after = JSON.parse((await sql(`SELECT body FROM hq_mission WHERE id = '${f.mid}'`)).rows[0].body);
  const cmds = await count("hq_command", `json_extract(body, '$.missionId') = '${f.mid}'`);
  record("P9", "Double création : « ready » rejoué (409) n'ajoute aucune tâche ; démarrage rejoué ne crée pas de 2e commande",
    r1.status === 200 && r2.status === 409 && after.tasks.length === 1 && s1.status === 200 && s2.status === 200 && cmds === 1,
    `ready ${r1.status}/${r2.status}, tâches ${after.tasks.length}, start ${s1.status}/${s2.status}, commandes ${cmds}`);
}
// P10 : aucune donnée exposée par les réponses d'écriture ni par la liste des commandes.
{
  const nonReaderCells = rows((c) => !READERS.has(c.identity) && c.op !== "lecture");
  const f = await fx.running();
  const list = await call("GET", "/api/hq/commands", null, ID.otherM);
  const roster = await call("GET", "/api/hq/roster", null, ID.otherM);
  const inCommands = list.text.includes(MARK) || roster.text.includes(MARK);
  record("P10", "Aucune donnée exposée : réponses d'écriture des non-lecteurs identiques à « mission inexistante », objectif absent de /api/hq/commands et /api/hq/roster",
    nonReaderCells.every((c) => !c.leak && !c.oracle) && !inCommands,
    `fuites ${nonReaderCells.filter((c) => c.leak).length}, oracles ${nonReaderCells.filter((c) => c.oracle).length}, objectif dans les commandes : ${inCommands ? "OUI" : "non"} (mission ${f.mid.slice(0, 12)}…)`);
}
// P11 : couche métier seule (défense en profondeur, dans la transaction) : runMissionOperation refuse un non-lecteur.
{
  const { createMission, runMissionOperation } = await import("../src/hq/missions.js");
  const m = createMission({ objective: OBJECTIVE, successCriterion: "Critère fictif", ownerSlug: "office-klirline" }, "office-poll", { orgId: "klirline" });
  const tryOp = (actorId, scopes, orgId, op = "transition", input = { status: "ready" }) => { try { runMissionOperation(m, [], op, input, { actorId, scopes, orgId, human: false }); return 200; } catch (e) { return e.status; } };
  const denied = ["transition", "start", "deliver", "decide", "act"].map((op) => tryOp("machine-x", ["work"], "klirline", op, op === "start" ? { taskId: m.tasks[0].id } : op === "act" ? { type: "email", body: "x", idempotencyKey: "act-unit-0001" } : { status: "ready" }));
  record("P11", "Couche métier (runMissionOperation, exécutée dans la transaction du DO) : non-lecteur refusé 404 sur les 5 opérations ; propriétaire autre org 404 ; créateur accepté",
    denied.every((s) => s === 404) && tryOp("office-klirline", ["work"], "org-b") === 404 && tryOp("office-poll", ["work"], "klirline") === 200, `non-lecteur ${denied}, propriétaire org-b ${tryOp("office-klirline", ["work"], "org-b")}, créateur ${tryOp("office-poll", ["work"], "klirline")}`);
}
await mf.dispose();

// ---------- Partie 2 : Worker complet, identité sans organisation ----------
{
  const team = "equipe.cloudflareaccess.com"; const aud = "aud-local-perm";
  const cid = (h) => `${h.repeat(16)}.access`;
  const IDS = { creator: cid("ab"), noOrg: cid("cd") };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "perm", alg: "RS256", use: "sig" };
  const sign = (claims) => { const h = Buffer.from(JSON.stringify({ alg: "RS256", kid: "perm" })).toString("base64url"); const b = Buffer.from(JSON.stringify(claims)).toString("base64url"); return `${h}.${b}.${createSign("RSA-SHA256").update(`${h}.${b}`).sign(privateKey).toString("base64url")}`; };
  const tok = (common_name) => { const n = Math.floor(Date.now() / 1000); return sign({ aud, iss: `https://${team}`, exp: n + 600, nbf: n - 10, iat: n, type: "app", sub: "", common_name }); };
  const wpersist = path.join(work, "worker");
  const opts = convertV4MiniflareOptions({
    name: "klirline-control-center", rootPath: work, scriptPath: esbuild(path.join(root, "src/worker.js"), path.join(work, "worker.mjs")), modules: true,
    compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"], resourcePersistencePath: wpersist,
    durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
    bindings: { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud, ACCESS_ACCOUNTS: JSON.stringify([{ email: "revue@example.com", role: "coo", orgId: "klirline" }]),
      ACCESS_SERVICE_CLIENT_IDS: Object.values(IDS).join(","),
      HQ_MACHINE_IDENTITIES: JSON.stringify([
        { id: "creator", accessClientId: IDS.creator, actorId: "office-poll", orgId: "klirline", scopes: ["work"] },
        { id: "sans-org", accessClientId: IDS.noOrg, actorId: "office-klirline", scopes: ["work", "review"] },
      ]) },
    outboundService: (request) => { const u = new URL(request.url); return u.hostname === team ? new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } }) : new Response("{}", { status: 404 }); },
  });
  const w = new Miniflare(opts); await w.ready;
  const wcall = async (method, p, body, t) => { const r = await w.dispatchFetch(`http://centre.klirline.com${p}`, { method, headers: { "content-type": "application/json", "cf-access-jwt-assertion": t, "cf-connecting-ip": "198.51.100.9" }, body: method === "GET" ? undefined : JSON.stringify(body || {}) }); const text = await r.text(); return { status: r.status, text }; };
  const m = await wcall("POST", "/api/hq/missions", { objective: OBJECTIVE, successCriterion: "Critère fictif", ownerSlug: "office-klirline" }, tok(IDS.creator));
  const mid = JSON.parse(m.text).mission.id; const tid = JSON.parse(m.text).mission.tasks[0].id; const gid = `msn-${randomUUID()}`;
  const paths = (id) => [["GET", `/api/hq/missions/${id}`], ["POST", `/api/hq/missions/${id}/transition`], ["POST", `/api/hq/missions/${id}/tasks/${tid}/start`], ["POST", `/api/hq/missions/${id}/deliverables`], ["POST", `/api/hq/missions/${id}/approval`], ["POST", `/api/hq/missions/${id}/actions`], ["GET", "/api/hq/missions"]];
  const real = []; const fake = [];
  for (const [meth, p] of paths(mid)) real.push(await wcall(meth, p, { status: "ready" }, tok(IDS.noOrg)));
  for (const [meth, p] of paths(gid)) fake.push(await wcall(meth, p, { status: "ready" }, tok(IDS.noOrg)));
  await w.dispose();
  const same = real.every((r, i) => r.status === fake[i].status && r.text === fake[i].text);
  record("P3", "Identité sans organisation (fiche sans orgId) : refusée à l'authentification (403) sur toutes les routes de mission, réponse identique mission réelle / inexistante, aucune donnée",
    real.every((r) => r.status === 403) && same && real.every((r) => !r.text.includes(MARK)), `statuts ${real.map((r) => r.status)} / ${fake.map((r) => r.status)}`);
}

if (matrixOut) fs.writeFileSync(matrixOut, JSON.stringify(matrix, null, 1));
fs.rmSync(work, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `ÉCHEC — ${failed} contrôle(s) en échec sur ${results.length}` : `OK — permissions des missions (${results.length} contrôles, ${matrix.length} cases)`);
process.exit(failed ? 1 : 0);
