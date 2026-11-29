// B1 (revue PR #15) : la fiche RÉELLE de HQ_MACHINE_IDENTITIES posée en production (forme seule,
// docs/livraison-1/hq-machine-identities.forme-reelle.json ; le Client ID est remplacé par une
// valeur fictive) est compatible avec le distributeur Office (skill pont-hq-centre-agents et
// distributeur de référence) une fois le nouveau code déployé.
// Worker complet (src/worker.js, authenticate lignes 74-89) servi en HTTP sur 127.0.0.1:8899
// (workerd via Miniflare, équivalent local de wrangler dev), JWT Access signés localement.
// Aucun réseau externe, aucun secret. Usage : node scripts/hq-poll-fiche-reelle.mjs [ID ...]
import { spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { resolveServiceMachine } from "../src/hq/machine-auth.js";
import { checkIdentityConfig } from "../src/hq/identity-check.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const only = new Set(process.argv.slice(2));
const PORT = Number(process.env.HQ_POLL_PORT || 8899);
const persist = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-poll-reel-"));
const bundle = path.join(persist, "worker.mjs");
const built = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [path.join(root, "src/worker.js"), "--bundle", "--format=esm", "--platform=neutral", `--outfile=${bundle}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || built.stdout);

// Forme réelle de la fiche, Client ID fictif (même format : 32 hex + .access).
const POLL_ID = `${"9e6fc590"}${"0".repeat(24)}.access`;
const shape = JSON.parse(fs.readFileSync(path.join(root, "docs/livraison-1/hq-machine-identities.forme-reelle.json"), "utf8"));
const fiches = shape.map((f) => ({ ...f, accessClientId: f.accessClientId === "<CLIENT_ID_DU_POLL>" ? POLL_ID : f.accessClientId }));
const ORPHAN_ID = `${"ab".repeat(16)}.access`; // autorisé par Access mais sans fiche
const OUTSIDER_ID = `${"cd".repeat(16)}.access`; // ni autorisé ni déclaré
const ENV = {
  ACCESS_TEAM_DOMAIN: "equipe.cloudflareaccess.com",
  ACCESS_AUD: "aud-local-poll",
  // Humains de production : organisation klirline (même objet que le poll, constaté en lecture seule).
  ACCESS_ACCOUNTS: JSON.stringify([
    { email: "ceo@example.test", role: "ceo", orgId: "klirline" },
    { email: "coo@example.test", role: "coo", orgId: "klirline" },
  ]),
  ACCESS_SERVICE_CLIENT_IDS: `${POLL_ID},${ORPHAN_ID}`,
  HQ_MACHINE_IDENTITIES: JSON.stringify(fiches),
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "poll-reel", alg: "RS256", use: "sig" };
function sign(claims) {
  const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: "poll-reel" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${head}.${body}.${createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKey).toString("base64url")}`;
}
const jwt = (extra) => { const now = Math.floor(Date.now() / 1000); return sign({ aud: ENV.ACCESS_AUD, iss: `https://${ENV.ACCESS_TEAM_DOMAIN}`, exp: now + 600, nbf: now - 10, iat: now, ...extra }); };
const POLL = jwt({ type: "app", sub: "", common_name: POLL_ID });
const ORPHAN = jwt({ type: "app", sub: "", common_name: ORPHAN_ID });
const OUTSIDER = jwt({ type: "app", sub: "", common_name: OUTSIDER_ID });
const COO = jwt({ email: "coo@example.test", type: "app", sub: "22222222-2222-4222-8222-222222222222" });

const mf = new Miniflare({
  ...convertV4MiniflareOptions({
    name: "klirline-control-center", rootPath: persist, scriptPath: bundle, modules: true,
    compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"], resourcePersistencePath: persist,
    durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
    bindings: ENV,
    outboundService: (request) => {
      const url = new URL(request.url);
      if (url.hostname === ENV.ACCESS_TEAM_DOMAIN && url.pathname === "/cdn-cgi/access/certs") return Response.json({ keys: [jwk] });
      return new Response("hors test", { status: 404 });
    },
  }),
  host: "127.0.0.1",
  port: PORT,
});
const ready = await mf.ready;
const BASE = `http://127.0.0.1:${PORT}`;
if (!String(ready).includes(`:${PORT}`)) throw new Error(`Port ${PORT} non obtenu (${ready})`);

let ip = 10;
async function call(method, p, body, assertion = POLL) {
  ip += 1; // IP distinctes : le quota par IP (600/min) ne masque rien ; le quota par identité reste actif.
  const headers = { "content-type": "application/json", "cf-connecting-ip": `198.51.100.${ip % 250}` };
  if (assertion) headers["cf-access-jwt-assertion"] = assertion;
  const r = await fetch(`${BASE}${p}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await r.text();
  let payload = {}; try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text.slice(0, 200) }; }
  return { status: r.status, body: payload };
}
function assert(c, m) { if (!c) throw new Error(m); }
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const newCommand = async (text) => {
  const r = await call("POST", "/api/hq/command", { text, ownerSlug: "office-klirline" }, COO);
  assert(r.status === 201, `création humaine : ${r.status} ${r.body.error || ""}`);
  return r.body.command.id;
};

test("P0", "Forme réelle : fiche valide en mode strict, identité office-poll / klirline / [work] (aucune portée review)", async () => {
  const check = checkIdentityConfig({ HQ_MACHINE_IDENTITIES: ENV.HQ_MACHINE_IDENTITIES, ACCESS_SERVICE_CLIENT_IDS: POLL_ID, ACCESS_ACCOUNTS: ENV.ACCESS_ACCOUNTS }, { strict: true });
  assert(check.ok && check.fiches === 1, `contrôle strict : ${JSON.stringify(check.errors)}`);
  const m = resolveServiceMachine(POLL_ID, ENV);
  assert(m && m.actorId === "office-poll" && m.orgId === "klirline" && JSON.stringify(m.scopes) === '["work"]' && m.human === false, `identité : ${JSON.stringify(m)}`);
  assert(shape.length === 1 && Object.keys(shape[0]).sort().join() === "accessClientId,actorId,id,orgId,scopes", "forme de fiche inattendue");
});

test("P1", "Lectures du poll et du pont HQ : santé, commandes pending, commande, roster, missions, skills, connexions, clients → 200", async () => {
  const id = await newCommand("Commande fictive pour les lectures du poll.");
  const routes = ["/api/health", "/api/hq/commands?status=pending", "/api/hq/commands", `/api/hq/commands/${id}`, "/api/hq/roster", "/api/hq/missions", "/api/hq/skills", "/api/hq/connections", "/api/hq/clients"];
  for (const p of routes) { const r = await call("GET", p); assert(r.status === 200, `GET ${p} : ${r.status} ${r.body.error || ""}`); }
  const pending = await call("GET", "/api/hq/commands?status=pending");
  assert(pending.body.commands.some((c) => c.id === id), "le poll ne voit pas la commande créée par un humain (organisation différente ?)");
});

test("P2", "Routine complète (contrat du distributeur) : claim → PATCH running → heartbeat → PATCH done (preuve) → rejeu = duplicate ; l'humain voit done", async () => {
  const id = await newCommand("Commande fictive à exécuter par Office.");
  const cl = await call("POST", `/api/hq/commands/${id}/claim`, {});
  assert(cl.status === 200 && ["issued", "reclaimed"].includes(cl.body.outcome) && cl.body.claimToken, `claim : ${cl.status} ${cl.body.outcome} ${cl.body.error || ""}`);
  const cred = { attemptId: cl.body.command.claim.attemptId, claimToken: cl.body.claimToken };
  const run = await call("PATCH", `/api/hq/commands/${id}`, { status: "running", ...cred });
  assert(run.status === 200 && run.body.command.status === "running", `running : ${run.status} ${run.body.error || ""}`);
  const hb = await call("POST", `/api/hq/commands/${id}/heartbeat`, cred);
  assert(hb.status === 200, `heartbeat : ${hb.status} ${hb.body.error || ""}`);
  const done = await call("PATCH", `/api/hq/commands/${id}`, { status: "done", proof: "Preuve fictive.", ...cred });
  assert(done.status === 200 && done.body.outcome === "completed", `done : ${done.status} ${done.body.error || ""}`);
  const again = await call("PATCH", `/api/hq/commands/${id}`, { status: "done", proof: "Preuve fictive.", ...cred });
  assert(again.status === 200 && again.body.outcome === "duplicate", `rejeu : ${again.status} ${again.body.outcome}`);
  const human = await call("GET", `/api/hq/commands/${id}`, undefined, COO);
  assert(human.status === 200 && human.body.command.status === "done", `vue humaine : ${human.body.command?.status}`);
});

test("P3", "Write-back blocked et cancelled avec la tentative en cours ; interrupt ; création de commande par le poll (portée work)", async () => {
  const a = await newCommand("Commande fictive à bloquer.");
  const ca = await call("POST", `/api/hq/commands/${a}/claim`, {});
  const credA = { attemptId: ca.body.command.claim.attemptId, claimToken: ca.body.claimToken };
  const blocked = await call("PATCH", `/api/hq/commands/${a}`, { status: "blocked", agentNote: "Sans preuve : bloqué.", ...credA });
  assert(blocked.status === 200 && blocked.body.command.status === "blocked", `blocked : ${blocked.status} ${blocked.body.error || ""}`);
  const b = await newCommand("Commande fictive à annuler.");
  const cb = await call("POST", `/api/hq/commands/${b}/claim`, {});
  const cancelled = await call("PATCH", `/api/hq/commands/${b}`, { status: "cancelled", agentNote: "Annulée par l'exécutant.", attemptId: cb.body.command.claim.attemptId, claimToken: cb.body.claimToken });
  assert(cancelled.status === 200 && cancelled.body.command.status === "cancelled", `cancelled : ${cancelled.status} ${cancelled.body.error || ""}`);
  const c = await newCommand("Commande fictive à interrompre.");
  await call("POST", `/api/hq/commands/${c}/claim`, {});
  const intr = await call("POST", `/api/hq/commands/${c}/interrupt`, { note: "Interruption fictive." });
  assert(intr.status < 500 && intr.status !== 403, `interrupt : ${intr.status} ${intr.body.error || ""}`);
  const own = await call("POST", "/api/hq/command", { text: "Commande créée par le poll.", ownerSlug: "office-klirline" });
  assert(own.status === 201, `création par le poll : ${own.status} ${own.body.error || ""}`);
  const seen = await call("GET", `/api/hq/commands/${own.body.command.id}`, undefined, COO);
  assert(seen.status === 200, `l'humain ne voit pas la commande du poll : ${seen.status}`);
});

test("P4", "Skill tel qu'écrit (PATCH running/done SANS attemptId/claimToken) : refusé 409 — le pont doit transmettre la tentative (déjà requis pour done en 45c701a)", async () => {
  const id = await newCommand("Commande fictive, PATCH sans jeton.");
  await call("POST", `/api/hq/commands/${id}/claim`, {});
  const run = await call("PATCH", `/api/hq/commands/${id}`, { status: "running" });
  const done = await call("PATCH", `/api/hq/commands/${id}`, { status: "done", proof: "Preuve sans jeton." });
  assert(run.status === 409 && done.status === 409, `sans jeton : running=${run.status} done=${done.status}`);
});

test("P5", "Le reste reçoit 403 : routes hors /api/hq, journal d'audit, approbation, clôture de mission (review), Client ID autorisé sans fiche", async () => {
  const m = await call("POST", "/api/hq/missions", { template: "klirprospect-synthese" }, COO);
  assert(m.status === 201, `mission humaine : ${m.status}`);
  const mid = m.body.mission.id;
  // SEC-PR17-01 : écrire exige de lire. Sur sa propre mission (lisible), le poll reçoit 403 (portée
  // review manquante) ; sur la mission du COO, qu'il ne lit pas, 404 uniforme (cas ajouté ci-dessous).
  const own = await call("POST", "/api/hq/missions", { objective: "Mission fictive du poll", successCriterion: "Critère fictif" });
  assert(own.status === 201, `mission du poll : ${own.status}`);
  const pid = own.body.mission.id;
  const cases = {
    bootstrap: await call("GET", "/api/bootstrap"),
    decision: await call("POST", "/api/decision", { taskId: "x", decision: "approve" }),
    command: await call("POST", "/api/command", { text: "x" }),
    audit: await call("GET", "/api/hq/audit"),
    approval: await call("POST", `/api/hq/missions/${pid}/approval`, { decision: "approve", presentedHash: "sha256-0" }),
    cloture: await call("POST", `/api/hq/missions/${pid}/transition`, { status: "done" }),
    orphelin: await call("GET", "/api/hq/commands?status=pending", undefined, ORPHAN),
  };
  const bad = Object.entries(cases).filter(([, r]) => r.status !== 403).map(([k, r]) => `${k}=${r.status}`);
  assert(!bad.length, `attendu 403 : ${bad.join(", ")}`);
  const hidden = [await call("POST", `/api/hq/missions/${mid}/approval`, { decision: "approve", presentedHash: "sha256-0" }), await call("POST", `/api/hq/missions/${mid}/transition`, { status: "done" })];
  assert(hidden.every((r) => r.status === 404), `mission non lisible (COO) : ${hidden.map((r) => r.status)} (attendu 404 uniforme)`);
  const outsider = await call("GET", "/api/hq/commands", undefined, OUTSIDER);
  assert(outsider.status === 401 || outsider.status === 403, `Client ID non autorisé : ${outsider.status}`);
  const anonymous = await call("GET", "/api/hq/commands", undefined, null);
  assert(anonymous.status === 401, `sans jeton : ${anonymous.status}`);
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
console.log(failed ? `ÉCHEC — ${failed} test(s) en échec` : `OK — fiche réelle compatible avec le poll (HTTP 127.0.0.1:${PORT})`);
process.exit(failed ? 1 : 0);
