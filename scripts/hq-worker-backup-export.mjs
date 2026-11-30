// Tests unitaires et d'intégration de la route CEO POST /api/admin/backup (option 4B).
// Miniflare local, JWT Access signés localement, clés et données factices générées à l'exécution.
// Usage : node scripts/hq-worker-backup-export.mjs [ID ...]
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { BACKUP_SCHEMA, openBackup } from "../src/hq/backup.js";
import {
  BACKUP_EXPORT_LIMITS,
  BACKUP_EXPORT_PATH,
  assertBackupActor,
  assertBackupCsrf,
  backupAuditEntry,
  backupExportFilename,
  backupExportRateKey,
  isBackupExportPath,
  readBackupSecrets,
} from "../src/hq/backup-http.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const persist = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-worker-backup-export-"));
const only = new Set(process.argv.slice(2));
const bundle = path.join(persist, "worker.mjs");
const bundled = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [
  path.join(root, "src/worker.js"),
  "--bundle",
  "--format=esm",
  "--platform=neutral",
  `--outfile=${bundle}`,
  "--external:cloudflare:workers",
  "--external:node:*",
], { encoding: "utf8" });
if (bundled.status !== 0) {
  throw new Error(bundled.stderr || bundled.stdout || "esbuild a échoué");
}

const team = "equipe.cloudflareaccess.com";
const aud = "aud-local-backup-export";
const serviceName = `${"ab".repeat(16)}.access`;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "local-backup-export";
jwk.alg = "RS256";
jwk.use = "sig";

const encryptionKey = randomBytes(32).toString("hex");
const authKey = randomBytes(32).toString("hex");
const KEYS = { encryptionKey, authKey };

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sign(claims) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "local-backup-export" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const data = `${header}.${payload}`;
  const signature = createSign("RSA-SHA256").update(data).sign(privateKey).toString("base64url");
  return `${data}.${signature}`;
}

function token(extra) {
  const now = Math.floor(Date.now() / 1000);
  return sign({ aud, iss: `https://${team}`, exp: now + 600, nbf: now - 10, iat: now, ...extra });
}

const executor = token({ type: "app", sub: "", common_name: serviceName });
const approver = token({ email: "revue@example.com", type: "app", sub: "22222222-2222-4222-8222-222222222222" });
const ceoA = token({ email: "ceo@example.com", type: "app", sub: "11111111-1111-4111-8111-111111111111" });
const ceoB = token({ email: "ceo@org-b.example", type: "app", sub: "33333333-3333-4333-8333-333333333333" });
const ceoQuota = token({ email: "ceo-quota@example.com", type: "app", sub: "44444444-4444-4444-8444-444444444444" });
const executorB = token({ type: "app", sub: "", common_name: `${"ef".repeat(16)}.access` });

const ORIGIN = "http://centre.klirline.com";

function options({ keys = true, invalidKeys = false, persistDir = persist } = {}) {
  const bindings = {
    ACCESS_TEAM_DOMAIN: team,
    ACCESS_AUD: aud,
    ACCESS_ACCOUNTS: JSON.stringify([
      { email: "ceo@example.com", role: "ceo", orgId: "klirline" },
      { email: "ceo-quota@example.com", role: "ceo", orgId: "klirline" },
      { email: "revue@example.com", role: "coo", orgId: "klirline" },
      { email: "ceo@org-b.example", role: "ceo", orgId: "org-b" },
    ]),
    ACCESS_SERVICE_CLIENT_IDS: `${serviceName},${"ef".repeat(16)}.access`,
    HQ_MACHINE_IDENTITIES: JSON.stringify([
      { id: "executor-klirprospect", accessClientId: serviceName, actorId: "machine-klirprospect", orgId: "klirline", scopes: ["work"] },
      { id: "executor-org-b", accessClientId: `${"ef".repeat(16)}.access`, actorId: "machine-org-b", orgId: "org-b", scopes: ["work"] },
    ]),
  };
  if (invalidKeys) {
    bindings.HQ_BACKUP_ENCRYPTION_KEY = "trop-courte";
    bindings.HQ_BACKUP_AUTH_KEY = "trop-courte";
  } else if (keys) {
    bindings.HQ_BACKUP_ENCRYPTION_KEY = encryptionKey;
    bindings.HQ_BACKUP_AUTH_KEY = authKey;
  }
  const converted = convertV4MiniflareOptions({
    name: "klirline-control-center",
    rootPath: persist,
    scriptPath: bundle,
    modules: true,
    compatibilityDate: "2026-10-06",
    compatibilityFlags: ["nodejs_compat"],
    resourcePersistencePath: persistDir,
    durableObjects: {
      COMPANY: { className: "CompanyState", useSQLite: true },
    },
    bindings,
    outboundService: (request) => {
      const url = new URL(request.url);
      if (url.hostname === team && url.pathname === "/cdn-cgi/access/certs") {
        return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "Hors du test local." }), { status: 404 });
    },
  });
  converted.unsafeInspectDurableObjects = true;
  return converted;
}

async function boot(opts = {}) {
  const persistDir = opts.persistDir || fs.mkdtempSync(path.join(persist, "run-"));
  const mf = new Miniflare(options({ ...opts, persistDir }));
  await mf.ready;
  return mf;
}

async function call(mf, method, pathname, body, assertion, { ip = "198.51.100.40", origin = ORIGIN, site = "same-origin", extraHeaders = {} } = {}) {
  const headers = {
    "content-type": "application/json",
    "cf-access-jwt-assertion": assertion,
    "cf-connecting-ip": ip,
    ...extraHeaders,
  };
  if (origin !== null) headers.origin = origin;
  if (site !== null) headers["sec-fetch-site"] = site;
  const response = await mf.dispatchFetch(`${ORIGIN}${pathname}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  let payload = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text.slice(0, 300) };
  }
  return { status: response.status, payload, headers: response.headers, text };
}

async function auditBodies(mf, orgId) {
  const storage = await mf.unsafeGetDurableObjectStorage("klirline-control-center", "CompanyState", { name: orgId });
  const rows = await storage.exec("SELECT body FROM hq_audit");
  return rows.map((row) => String(row.body));
}

function secretLeak(texts, secrets) {
  const blob = Array.isArray(texts) ? texts.join("\n") : String(texts);
  return secrets.filter((secret) => secret && blob.includes(secret));
}

const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });

function caught(fn) {
  try {
    fn();
    return null;
  } catch (error) {
    return error;
  }
}

async function caughtAsync(fn) {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}

// --- Unitaires (sans Miniflare) ------------------------------------------------

test("U1", "isBackupExportPath n'accepte que POST /api/admin/backup exact", () => {
  assert(isBackupExportPath("/api/admin/backup") === true, "chemin canonique");
  assert(isBackupExportPath("/api/admin/backup/") === false, "slash final");
  assert(isBackupExportPath("/api/admin/restore") === false, "restauration");
  assert(isBackupExportPath("/api/hq/backup") === false, "sous /api/hq");
  assert(BACKUP_EXPORT_PATH === "/api/admin/backup", "constante");
  assert(BACKUP_EXPORT_LIMITS.maxRequests === 3 && BACKUP_EXPORT_LIMITS.windowMs === 60 * 60 * 1000, "quota 3/h");
});

test("U2", "CSRF : POST same-origin accepté ; GET, origine absente, croisée ou Sec-Fetch-Site étranger refusés", () => {
  const url = new URL("http://centre.klirline.com/api/admin/backup");
  const ok = new Request(url, { method: "POST", headers: { Origin: "http://centre.klirline.com", "Sec-Fetch-Site": "same-origin" } });
  assert(caught(() => assertBackupCsrf(ok, url)) === null, "cas nominal");
  const get = new Request(url, { method: "GET", headers: { Origin: "http://centre.klirline.com" } });
  const g = caught(() => assertBackupCsrf(get, url));
  assert(g?.status === 405, `GET : ${g?.status} ${g?.message}`);
  const missing = new Request(url, { method: "POST" });
  const m = caught(() => assertBackupCsrf(missing, url));
  assert(m?.status === 403 && /Origine manquante/.test(m.message), `origine absente : ${m?.status} ${m?.message}`);
  const cross = new Request(url, { method: "POST", headers: { Origin: "https://evil.example" } });
  const c = caught(() => assertBackupCsrf(cross, url));
  assert(c?.status === 403 && /Origine refusée/.test(c.message), `origine croisée : ${c?.status} ${c?.message}`);
  const site = new Request(url, { method: "POST", headers: { Origin: "http://centre.klirline.com", "Sec-Fetch-Site": "cross-site" } });
  const s = caught(() => assertBackupCsrf(site, url));
  assert(s?.status === 403 && /Origine refusée/.test(s.message), `Sec-Fetch-Site : ${s?.status} ${s?.message}`);
  const bogus = new Request(url, { method: "POST", headers: { Origin: "not a url" } });
  const b = caught(() => assertBackupCsrf(bogus, url));
  assert(b?.status === 403, `origine illisible : ${b?.status}`);
});

test("U3", "readBackupSecrets : absence ou forme invalide → 503, sans renvoyer la valeur ; forme valide acceptée", () => {
  const a = caught(() => readBackupSecrets({}));
  assert(a?.status === 503 && /pas configurées/.test(a.message), `vides : ${a?.status} ${a?.message}`);
  const b = caught(() => readBackupSecrets({ HQ_BACKUP_ENCRYPTION_KEY: encryptionKey }));
  assert(b?.status === 503 && /pas configurées/.test(b.message), `auth manquante : ${b?.status}`);
  const c = caught(() => readBackupSecrets({ HQ_BACKUP_ENCRYPTION_KEY: "aa", HQ_BACKUP_AUTH_KEY: "bb" }));
  assert(c?.status === 503 && /invalides/.test(c.message), `courtes : ${c?.status} ${c?.message}`);
  assert(!JSON.stringify({ m: c?.message }).includes("aa"), "la valeur invalide ne doit pas figurer dans l'erreur");
  const got = readBackupSecrets({ HQ_BACKUP_ENCRYPTION_KEY: encryptionKey.toUpperCase(), HQ_BACKUP_AUTH_KEY: authKey });
  assert(got.encryptionKey === encryptionKey && got.authKey === authKey, "normalisation hex minuscule");
});

test("U4", "assertBackupActor refuse machine et autre rôle ; accepte le CEO humain", () => {
  const machine = caught(() => assertBackupActor({ human: false, service: true, actorId: "ceo", orgId: "klirline" }));
  assert(machine?.status === 403 && /humain/.test(machine.message), `machine : ${machine?.message}`);
  const coo = caught(() => assertBackupActor({ human: true, service: false, actorId: "coo", orgId: "klirline" }));
  assert(coo?.status === 403 && /Rôle/.test(coo.message), `coo : ${coo?.message}`);
  assert(caught(() => assertBackupActor({ human: true, service: false, actorId: "ceo", orgId: "klirline" })) === null, "ceo humain");
});

test("U5", "Nom de fichier assaini ; clé de quota isolée par org ; audit sans secret", () => {
  const name = backupExportFilename("klirline", "2026-11-29T21:15:19.189Z");
  assert(name === "klirline-hq-backup-klirline-2026-11-29T211519189Z.json", `nom : ${name}`);
  const dirty = backupExportFilename("../x", "ok;rm");
  assert(!dirty.includes("..") && !dirty.includes(";") && dirty.endsWith(".json"), `assaini : ${dirty}`);
  assert(backupExportRateKey({ orgId: "klirline", email: "CEO@Example.com" }) === "backup-export:klirline:ceo@example.com", "clé de quota");
  const entry = backupAuditEntry({ identity: { actorId: "ceo", orgId: "klirline", human: true, service: false }, status: 200, contentHash: "sha256-abc" });
  const dumped = JSON.stringify(entry);
  assert(entry.action === "backup.export" && entry.result.status === 200, "champs d'audit");
  assert(!dumped.includes(encryptionKey) && !dumped.includes(authKey) && !dumped.includes("ciphertext"), `fuite audit : ${dumped}`);
});

test("U6", "Aucune route de restauration n'est déclarée dans le Worker", () => {
  const worker = fs.readFileSync(path.join(root, "src/worker.js"), "utf8");
  const http = fs.readFileSync(path.join(root, "src/hq/backup-http.js"), "utf8");
  const src = `${worker}\n${http}`;
  assert(!/pathname\s*===\s*["']\/api\/admin\/restore["']/.test(src), "route /api/admin/restore");
  assert(!/pathname\s*===\s*["']\/api\/hq\/backup\/restore["']/.test(src), "route /api/hq/backup/restore");
  assert(isBackupExportPath("/api/admin/backup"), "export présent");
});

// --- Intégration Worker --------------------------------------------------------

test("I1", "Le CEO humain, même origine, reçoit le paquet klirline.hq.backup/v1 téléchargeable et ouvrable", async (mf) => {
  const seeded = await call(mf, "POST", "/api/hq/command", { text: "Commande factice de sauvegarde organisation A", ownerSlug: "sandbox-klirline" }, executor, { ip: "198.51.100.41", origin: null, site: null });
  assert(seeded.status === 201, `graine A : ${seeded.status} ${seeded.payload.error || ""}`);
  const commandId = seeded.payload.command?.id;
  const exp = await call(mf, "POST", "/api/admin/backup", { reason: "Export de démonstration organisation A" }, ceoA, { ip: "198.51.100.42" });
  assert(exp.status === 200, `export A : ${exp.status} ${exp.payload.error || ""}`);
  assert(exp.payload.manifest?.schema === BACKUP_SCHEMA, `schéma : ${exp.payload.manifest?.schema}`);
  assert(exp.payload.manifest?.orgId === "klirline", `org : ${exp.payload.manifest?.orgId}`);
  assert(typeof exp.payload.ciphertext === "string" && typeof exp.payload.signature === "string", "paquet incomplet");
  const disp = exp.headers.get("content-disposition") || "";
  assert(/attachment/i.test(disp) && /klirline-hq-backup-klirline-/.test(disp), `Content-Disposition : ${disp}`);
  const opened = await openBackup(exp.payload, { ...KEYS, expectedOrgId: "klirline" });
  const commands = opened.rows.hq_command || [];
  assert(commands.some((row) => String(row.body || "").includes(commandId)), "la commande semée n'est pas dans l'export déchiffré");
  const audits = await auditBodies(mf, "klirline");
  const leaked = secretLeak(audits.concat([exp.text, JSON.stringify(exp.payload.manifest)]), [encryptionKey, authKey]);
  assert(leaked.length === 0, "une clé figure dans la réponse ou le journal");
  assert(audits.some((body) => body.includes("backup.export") && body.includes("\"status\":200")), "succès non journalisé");
});

test("I2", "Une machine, un COO et une origine croisée sont refusés ; GET répond 405 ; restauration introuvable", async (mf) => {
  const machine = await call(mf, "POST", "/api/admin/backup", { reason: "Tentative machine de sauvegarde" }, executor, { ip: "198.51.100.43" });
  assert(machine.status === 403, `machine : ${machine.status} ${machine.payload.error || ""}`);
  const coo = await call(mf, "POST", "/api/admin/backup", { reason: "Tentative COO de sauvegarde" }, approver, { ip: "198.51.100.44" });
  assert(coo.status === 403 && /Rôle/.test(coo.payload.error || ""), `coo : ${coo.status} ${coo.payload.error}`);
  const cross = await call(mf, "POST", "/api/admin/backup", { reason: "Tentative origine croisée de sauvegarde" }, ceoA, { ip: "198.51.100.45", origin: "https://evil.example" });
  assert(cross.status === 403 && /Origine/.test(cross.payload.error || ""), `croisée : ${cross.status} ${cross.payload.error}`);
  const missing = await call(mf, "POST", "/api/admin/backup", { reason: "Tentative sans origine de sauvegarde" }, ceoA, { ip: "198.51.100.45", origin: null, site: null });
  assert(missing.status === 403 && /Origine/.test(missing.payload.error || ""), `sans origine : ${missing.status} ${missing.payload.error}`);
  const get = await call(mf, "GET", "/api/admin/backup", undefined, ceoA, { ip: "198.51.100.45" });
  assert(get.status === 405, `GET : ${get.status}`);
  for (const p of ["/api/admin/restore", "/api/hq/backup", "/api/hq/backup/export", "/api/hq/restore", "/api/hq/backup/restore"]) {
    const r = await call(mf, "POST", p, { reason: "Tentative de restauration HTTP" }, ceoA, { ip: "198.51.100.46" });
    assert(r.status === 404, `${p} : ${r.status} ${r.payload.error || ""}`);
  }
});

test("I3", "Isolation : le CEO de l'organisation B n'obtient que les données de B", async (mf) => {
  const seedB = await call(mf, "POST", "/api/hq/command", { text: "Commande factice exclusive organisation B" }, executorB, { ip: "203.0.113.40", origin: null, site: null });
  assert(seedB.status === 201, `graine B : ${seedB.status} ${seedB.payload.error || ""}`);
  const idB = seedB.payload.command?.id;
  const expB = await call(mf, "POST", "/api/admin/backup", { reason: "Export de démonstration organisation B" }, ceoB, { ip: "203.0.113.41" });
  assert(expB.status === 200 && expB.payload.manifest?.orgId === "org-b", `export B : ${expB.status} ${expB.payload.manifest?.orgId} ${expB.payload.error || ""}`);
  const openedB = await openBackup(expB.payload, { ...KEYS, expectedOrgId: "org-b" });
  const bodiesB = (openedB.rows.hq_command || []).map((row) => String(row.body || ""));
  assert(bodiesB.some((body) => body.includes(idB)), "commande B absente de l'export B");
  assert(!bodiesB.some((body) => body.includes("organisation A")), "fuite de l'organisation A vers B");
  const expA = await call(mf, "POST", "/api/admin/backup", { reason: "Second export de démonstration organisation A" }, ceoA, { ip: "198.51.100.47" });
  assert(expA.status === 200, `second export A : ${expA.status}`);
  const openedA = await openBackup(expA.payload, { ...KEYS, expectedOrgId: "klirline" });
  const bodiesA = (openedA.rows.hq_command || []).map((row) => String(row.body || ""));
  assert(!bodiesA.some((body) => body.includes(idB) || body.includes("exclusive organisation B")), "fuite de B vers A");
});

test("I4", "Justification trop courte : 400 ; clés absentes : 503 ; clés invalides : 503", async () => {
  const withKeys = await boot({ keys: true });
  try {
    const short = await call(withKeys, "POST", "/api/admin/backup", { reason: "court" }, ceoA, { ip: "198.51.100.50" });
    assert(short.status === 400 && /Justification/.test(short.payload.error || ""), `justification : ${short.status} ${short.payload.error}`);
  } finally {
    await withKeys.dispose();
  }
  const noKeys = await boot({ keys: false });
  try {
    const missing = await call(noKeys, "POST", "/api/admin/backup", { reason: "Export sans clés configurées" }, ceoA, { ip: "198.51.100.51" });
    assert(missing.status === 503 && /pas configurées/.test(missing.payload.error || ""), `sans clés : ${missing.status} ${missing.payload.error}`);
    const leaked = secretLeak([missing.text], [encryptionKey, authKey]);
    assert(leaked.length === 0, "clé exposée dans un 503");
  } finally {
    await noKeys.dispose();
  }
  const badKeys = await boot({ invalidKeys: true });
  try {
    const invalid = await call(badKeys, "POST", "/api/admin/backup", { reason: "Export avec clés invalides" }, ceoA, { ip: "198.51.100.52" });
    assert(invalid.status === 503 && /invalides/.test(invalid.payload.error || ""), `clés invalides : ${invalid.status} ${invalid.payload.error}`);
    assert(!String(invalid.payload.error || "").includes("trop-courte"), "valeur de clé invalide exposée");
  } finally {
    await badKeys.dispose();
  }
});

test("I5", "Le quatrième export de la même identité dans la fenêtre est limité (429)", async (mf) => {
  const ip = "198.51.100.60";
  const results = [];
  for (let i = 1; i <= 4; i += 1) {
    results.push(await call(mf, "POST", "/api/admin/backup", { reason: `Export de quota numéro ${String(i).padStart(2, "0")}` }, ceoQuota, { ip }));
  }
  assert(results[0].status === 200 && results[1].status === 200 && results[2].status === 200, `trois premiers : ${results.slice(0, 3).map((r) => r.status)}`);
  assert(results[3].status === 429, `quatrième : ${results[3].status} ${results[3].payload.error || ""}`);
  const retry = results[3].headers.get("retry-after");
  assert(retry && Number(retry) > 0, `Retry-After : ${retry}`);
  const other = await call(mf, "POST", "/api/admin/backup", { reason: "Export d'un autre CEO pendant le quota" }, ceoA, { ip: "198.51.100.61" });
  assert(other.status === 200, `autre CEO non bloqué : ${other.status} ${other.payload.error || ""}`);
});

const unit = tests.filter((t) => t.id.startsWith("U"));
const integration = tests.filter((t) => t.id.startsWith("I"));
let failed = 0;

for (const item of unit) {
  if (only.size && !only.has(item.id)) continue;
  try {
    await item.fn();
    console.log(`PASS ${item.id} — ${item.name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${item.id} — ${item.name}\n     ${error.message}`);
  }
}

const needsShared = integration.filter((t) => t.id !== "I4");
const isolated = integration.filter((t) => t.id === "I4");
const mf = await boot({ keys: true });
try {
  for (const item of needsShared) {
    if (only.size && !only.has(item.id)) continue;
    try {
      await item.fn(mf);
      console.log(`PASS ${item.id} — ${item.name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${item.id} — ${item.name}\n     ${error.message}`);
    }
  }
} finally {
  await mf.dispose();
}

for (const item of isolated) {
  if (only.size && !only.has(item.id)) continue;
  try {
    await item.fn();
    console.log(`PASS ${item.id} — ${item.name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${item.id} — ${item.name}\n     ${error.message}`);
  }
}

if (failed) {
  console.error(`ÉCHEC — ${failed} test(s) de la route d'export CEO.`);
  process.exit(1);
}
console.log("OK — Route CEO POST /api/admin/backup (unitaires et Worker local).");
