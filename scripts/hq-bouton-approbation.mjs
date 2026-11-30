// t148u — Bouton « Approuver cette action » du Bureau. Contre-épreuves :
//   - l'agent décrit l'action exacte (request-approval) sous son bail, sans aucun droit ;
//   - seul le CEO (identité serveur) approuve ou refuse ; un non-CEO reçoit 403 même s'il force le
//     bouton (requête POST forgée) ; l'empreinte affichée doit être celle de la demande ;
//   - Worker réel (Miniflare, JWT Access signé localement) : POST cross-origin, sans Origin ou
//     Sec-Fetch-Site ≠ same-origin → 403 journalisé, demande inchangée ;
//   - l'état affiché (public/approval-view.js) passe de « en attente » à « approuvée, valide jusqu'à
//     expiration », puis « utilisée » ou « expirée » ; un refus est définitif.
// 100 % local, identités FICTIVES de test, aucun secret, aucun réseau sortant.
// Usage : node scripts/hq-bouton-approbation.mjs [ID ...]
import { spawnSync } from "node:child_process";
import { createSign, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { dispatchHq } from "../src/hq/dispatch.js";
import { memoryHqStore } from "../src/hq/memory-store.js";
import { actionFingerprint } from "../src/hq/authorize.js";
import { payloadSha256 } from "../src/core/execution/action-gate.js";
import { approvalRequestView } from "../public/approval-view.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const only = new Set(process.argv.slice(2));
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const assert = (c, m) => { if (!c) throw new Error(m); };
const NOW = new Date("2026-11-30T14:00:00.000Z");
const at = (ms) => new Date(NOW.getTime() + ms);

const CEO = { actorId: "ceo", scopes: ["work", "review"], human: true, orgId: "klirline", email: "ceo@example.test", ceoApprovers: ["ceo@example.test"] };
const CEO_OUTSIDE = { ...CEO, email: "autre@example.test" };
const COO = { actorId: "coo", scopes: ["work", "review"], human: true, orgId: "klirline", email: "coo@example.test", ceoApprovers: ["ceo@example.test"] };
const SOCIAL = { actorId: "klirline-social", scopes: ["work"], human: false, orgId: "klirline" };
const REVIEW_MACHINE = { actorId: "office-klirline", scopes: ["work", "review"], human: false, orgId: "klirline" };
const NOSCOPE = { actorId: "klirline-social", scopes: [], human: false, orgId: "klirline" };

async function call(store, who, method, pathname, body = null, now = NOW) {
  const [p, query = ""] = pathname.split("?");
  try {
    return await dispatchHq(store, { method, pathname: p, searchParams: new URLSearchParams(query), body, now, ...who });
  } catch (error) {
    if (!error.status) throw error;
    return { status: error.status, body: { error: error.message } };
  }
}
const POST_TEXT = "Post LinkedIn du lancement (brouillon de TEST, jamais publié).";
const ACTION = { target: "linkedin:page-klirline (TEST)", summary: "Publier le post du lancement", payloadSha256: payloadSha256(POST_TEXT) };

// Commande à risque (publish) prise en préparation par l'agent du poste.
async function prepared(store) {
  const created = await call(store, CEO, "POST", "/api/hq/command", { text: `Publier le post LinkedIn du lancement ${Math.random().toString(36).slice(2, 8)}`, actions: ["publish"] });
  const id = created.body.command.id;
  const claim = await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/claim`, { purpose: "prepare" });
  assert(claim.status === 200, `claim prepare : ${claim.status} ${claim.body.error || ""}`);
  const cred = { attemptId: claim.body.command.claim.attemptId, claimToken: claim.body.claimToken };
  await call(store, SOCIAL, "PATCH", `/api/hq/commands/${id}`, { status: "running", ...cred });
  return { id, cred };
}
const request = (store, id, cred, extra = {}, who = SOCIAL) => call(store, who, "POST", `/api/hq/commands/${id}/request-approval`, { ...cred, category: "publish", action: ACTION, ...extra });
const getCommand = async (store, id) => (await call(store, CEO, "GET", `/api/hq/commands/${id}`)).body.command;

test("B1", "Demande d'approbation : posée par la tentative en cours (bail de préparation) ; rejouée = même demande ; sans bail, catégorie inconnue, non déclarée, non sensible, sans portée → refus ; PATCH approvalRequests refusé", async () => {
  const store = memoryHqStore();
  const { id, cred } = await prepared(store);
  const r = await request(store, id, cred);
  assert(r.status === 201 && r.body.request.status === "pending", `demande : ${r.status} ${r.body.error || ""}`);
  assert(r.body.request.fingerprint === actionFingerprint(id, "publish", ACTION), "empreinte calculée par le serveur");
  const again = await request(store, id, cred);
  assert(again.status === 200 && again.body.outcome === "duplicate" && again.body.request.id === r.body.request.id, `rejeu : ${again.status}`);
  for (const [extra, status, label] of [
    [{ claimToken: "faux" }, 409, "jeton faux"],
    [{ category: "virement_discret" }, 400, "catégorie inconnue"],
    [{ category: "deploy" }, 409, "non déclarée"],
    [{ category: "read" }, 400, "non sensible"],
  ]) {
    const x = await request(store, id, cred, extra);
    assert(x.status === status, `${label} : ${x.status} attendu ${status}`);
  }
  assert((await request(store, id, cred, {}, NOSCOPE)).status === 403, "sans portée");
  const patch = await call(store, CEO, "PATCH", `/api/hq/commands/${id}`, { approvalRequests: [] });
  assert(patch.status === 400, `PATCH approvalRequests : ${patch.status}`);
  assert((await getCommand(store, id)).approvalRequests.length === 1, "une seule demande");
});

test("B2", "Approbation par le bouton : coo, machine (même review), CEO hors CEO_APPROVER_EMAILS → 403 même avec la bonne demande ; identité vérifiée avant l'existence ; empreinte affichée ≠ demande → 409 ; CEO → 201 ; seconde approbation → 409", async () => {
  const store = memoryHqStore();
  const { id, cred } = await prepared(store);
  const req = (await request(store, id, cred)).body.request;
  const body = { requestId: req.id, fingerprint: req.fingerprint };
  for (const who of [COO, REVIEW_MACHINE, SOCIAL, CEO_OUTSIDE]) {
    const r = await call(store, who, "POST", `/api/hq/commands/${id}/approve`, body);
    assert(r.status === 403, `${who.actorId}/${who.email || "machine"} : ${r.status}`);
  }
  const ghost = await call(store, COO, "POST", `/api/hq/commands/${id}/approve`, { requestId: "areq-00000000-0000-4000-8000-000000000000", fingerprint: "x" });
  assert(ghost.status === 403, `coo + demande inexistante : ${ghost.status} (doit être 403, pas 404)`);
  const wrong = await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, { requestId: req.id, fingerprint: "0".repeat(64) });
  assert(wrong.status === 409, `empreinte différente : ${wrong.status}`);
  assert((await getCommand(store, id)).approvalRequests[0].status === "pending", "rien n'a changé après les refus");
  const ok = await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, body);
  assert(ok.status === 201 && ok.body.approval.requestId === req.id && ok.body.approval.fingerprint === req.fingerprint, `CEO : ${ok.status} ${ok.body.error || ""}`);
  const second = await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, body);
  assert(second.status === 409, `seconde approbation : ${second.status}`);
  const c = await getCommand(store, id);
  assert(c.approvalRequests[0].status === "approved" && c.approvalRequests[0].approvalId === ok.body.approval.id && c.approvals.length === 1, "demande liée à l'approbation");
});

test("B3", "Affichage puis consommation : « approuvée — valide jusqu'à expiration » ; l'agent obtient l'autorisation une fois (action exacte) ; ensuite « utilisée » et nouvelle autorisation refusée", async () => {
  const store = memoryHqStore();
  const { id, cred } = await prepared(store);
  const req = (await request(store, id, cred)).body.request;
  assert(approvalRequestView(await getCommand(store, id), req, NOW).state === "pending", "en attente");
  await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, { requestId: req.id, fingerprint: req.fingerprint });
  let c = await getCommand(store, id);
  const live = approvalRequestView(c, c.approvalRequests[0], NOW);
  assert(live.state === "approved" && live.until === c.approvals[0].expiresAt && !live.decidable, `affichage : ${JSON.stringify(live)}`);
  const other = await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/authorize`, { ...cred, category: "publish", action: { ...ACTION, summary: "Autre texte" } });
  assert(other.status === 403, `autre action : ${other.status}`);
  const auth = await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/authorize`, { ...cred, category: "publish", action: ACTION });
  assert(auth.status === 200 && auth.body.authorized === true, `autorisation : ${auth.status} ${auth.body.error || ""}`);
  c = await getCommand(store, id);
  assert(approvalRequestView(c, c.approvalRequests[0], NOW).state === "consumed", "utilisée");
  const reuse = await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/authorize`, { ...cred, category: "publish", action: ACTION });
  assert(reuse.status === 403, `réutilisation : ${reuse.status}`);
});

test("B4", "Expiration : une approbation non utilisée s'affiche « expirée » après 24 h et l'autorisation est refusée", async () => {
  const store = memoryHqStore();
  const { id, cred } = await prepared(store);
  const req = (await request(store, id, cred)).body.request;
  await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, { requestId: req.id, fingerprint: req.fingerprint });
  const c = await getCommand(store, id);
  assert(approvalRequestView(c, c.approvalRequests[0], at(23 * 3600e3)).state === "approved", "valide à 23 h");
  assert(approvalRequestView(c, c.approvalRequests[0], at(25 * 3600e3)).state === "expired", "expirée à 25 h");
  const late = await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/authorize`, { ...cred, category: "publish", action: ACTION }, at(25 * 3600e3));
  assert(late.status === 403 || late.status === 409, `autorisation tardive : ${late.status}`);
});

test("B5", "Refus : coo et machine → 403 ; CEO → 200 refusée (motif borné) ; approbation après refus → 409 ; l'agent n'obtient aucune autorisation", async () => {
  const store = memoryHqStore();
  const { id, cred } = await prepared(store);
  const req = (await request(store, id, cred)).body.request;
  const body = { requestId: req.id, fingerprint: req.fingerprint, reason: "Pas maintenant (TEST)." };
  assert((await call(store, COO, "POST", `/api/hq/commands/${id}/reject`, body)).status === 403, "coo");
  assert((await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/reject`, body)).status === 403, "machine");
  const r = await call(store, CEO, "POST", `/api/hq/commands/${id}/reject`, body);
  assert(r.status === 200 && r.body.request.status === "rejected" && r.body.request.reason === "Pas maintenant (TEST).", `refus : ${r.status}`);
  assert((await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, { requestId: req.id, fingerprint: req.fingerprint })).status === 409, "approbation après refus");
  const c = await getCommand(store, id);
  assert(approvalRequestView(c, c.approvalRequests[0], NOW).state === "rejected" && (c.approvals || []).length === 0, "refusée, aucune approbation créée");
  const auth = await call(store, SOCIAL, "POST", `/api/hq/commands/${id}/authorize`, { ...cred, category: "publish", action: ACTION });
  assert(auth.status === 403, `autorisation après refus : ${auth.status}`);
});

test("B6", "GET /api/hq/me : canApprove calculé par le serveur (CEO oui ; coo, machine, CEO hors liste non) ; lecture seule", async () => {
  const store = memoryHqStore();
  for (const [who, expected] of [[CEO, true], [COO, false], [SOCIAL, false], [REVIEW_MACHINE, false], [CEO_OUTSIDE, false]]) {
    const r = await call(store, who, "GET", "/api/hq/me");
    assert(r.status === 200 && r.body.canApprove === expected, `${who.actorId}/${who.email || "machine"} : ${r.status} ${r.body.canApprove}`);
  }
  assert((await call(store, CEO, "POST", "/api/hq/me", {})).status === 405, "POST /me");
});

test("B7", "L'ancienne forme API de /approve reste valide (catégorie + action), sans demande ; l'interface ne sert qu'à afficher", async () => {
  const store = memoryHqStore();
  const { id } = await prepared(store);
  const r = await call(store, CEO, "POST", `/api/hq/commands/${id}/approve`, { category: "publish", action: ACTION });
  assert(r.status === 201 && !r.body.approval.requestId, `forme API : ${r.status}`);
});

// ---------- Worker réel : Miniflare + JWT Access signés localement ----------
const team = "equipe.cloudflareaccess.com";
const aud = "aud-local-bouton";
const socialClient = `${"ef".repeat(16)}.access`;
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "local-bouton", alg: "RS256", use: "sig" };
function sign(claims) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "local-bouton" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const data = `${header}.${payload}`;
  return `${data}.${createSign("RSA-SHA256").update(data).sign(privateKey).toString("base64url")}`;
}
function token(extra) {
  const now = Math.floor(Date.now() / 1000);
  return sign({ aud, iss: `https://${team}`, exp: now + 600, nbf: now - 10, iat: now, ...extra });
}
const JWT = {
  ceo: token({ email: "ceo@example.test", type: "app", sub: "11111111-1111-4111-8111-111111111111" }),
  ceoOutside: token({ email: "autre-ceo@example.test", type: "app", sub: "33333333-3333-4333-8333-333333333333" }),
  coo: token({ email: "coo@example.test", type: "app", sub: "22222222-2222-4222-8222-222222222222" }),
  social: token({ type: "app", sub: "", common_name: socialClient }),
};
const ORIGIN = "http://centre.klirline.com";

async function bootWorker() {
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "klirline-bouton-"));
  const bundle = path.join(persist, "worker.mjs");
  const built = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [path.join(root, "src/worker.js"), "--bundle", "--format=esm", "--platform=neutral", `--outfile=${bundle}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(built.stderr || built.stdout);
  const options = convertV4MiniflareOptions({
    name: "klirline-control-center", rootPath: persist, scriptPath: bundle, modules: true,
    compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"], resourcePersistencePath: persist,
    durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
    bindings: {
      ACCESS_TEAM_DOMAIN: team,
      ACCESS_AUD: aud,
      ACCESS_ACCOUNTS: JSON.stringify([
        { email: "ceo@example.test", role: "ceo", orgId: "klirline" },
        { email: "autre-ceo@example.test", role: "ceo", orgId: "klirline" },
        { email: "coo@example.test", role: "coo", orgId: "klirline" },
      ]),
      ACCESS_SERVICE_CLIENT_IDS: socialClient,
      HQ_MACHINE_IDENTITIES: JSON.stringify([{ id: "social-test", accessClientId: socialClient, actorId: "klirline-social", orgId: "klirline", scopes: ["work"] }]),
      CEO_APPROVER_EMAILS: "ceo@example.test", // valeur FICTIVE de test
    },
    outboundService: (req) => {
      const url = new URL(req.url);
      if (url.hostname === team && url.pathname === "/cdn-cgi/access/certs") return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ error: "Hors du test local." }), { status: 404 });
    },
  });
  const mf = new Miniflare(options);
  await mf.ready;
  return mf;
}
async function wcall(mf, method, pathname, body, jwt, headers = {}) {
  const response = await mf.dispatchFetch(`${ORIGIN}${pathname}`, {
    method,
    headers: { "content-type": "application/json", "cf-access-jwt-assertion": jwt, ...headers },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  let payload = {};
  try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text.slice(0, 200) }; }
  return { status: response.status, body: payload };
}

test("W1", "Worker réel : CSRF (cross-origin, sans Origin, Sec-Fetch-Site cross-site → 403 journalisé, demande inchangée) ; coo same-origin → 403 ; CEO hors CEO_APPROVER_EMAILS → 403 ; CEO same-origin → 201 ; refus same-origin → 200 ; /api/hq/me", async () => {
  const mf = await bootWorker();
  try {
    const created = await wcall(mf, "POST", "/api/hq/command", { text: "Publier le post LinkedIn du lancement (TEST Worker)", actions: ["publish"] }, JWT.ceo);
    assert(created.status === 201, `création : ${created.status} ${created.body.error || ""}`);
    const id = created.body.command.id;
    const claim = await wcall(mf, "POST", `/api/hq/commands/${id}/claim`, { purpose: "prepare" }, JWT.social);
    assert(claim.status === 200, `claim : ${claim.status} ${claim.body.error || ""}`);
    const cred = { attemptId: claim.body.command.claim.attemptId, claimToken: claim.body.claimToken };
    const rq = await wcall(mf, "POST", `/api/hq/commands/${id}/request-approval`, { ...cred, category: "publish", action: ACTION }, JWT.social);
    assert(rq.status === 201, `demande : ${rq.status} ${rq.body.error || ""}`);
    const rq2 = await wcall(mf, "POST", `/api/hq/commands/${id}/request-approval`, { ...cred, category: "publish", action: { ...ACTION, summary: "Deuxième post (TEST)" } }, JWT.social);
    const body = { requestId: rq.body.request.id, fingerprint: rq.body.request.fingerprint };
    for (const [headers, label] of [
      [{ Origin: "https://evil.example" }, "cross-origin"],
      [{}, "sans Origin"],
      [{ Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" }, "Sec-Fetch-Site cross-site"],
      [{ Origin: "null" }, "Origin null"],
    ]) {
      const r = await wcall(mf, "POST", `/api/hq/commands/${id}/approve`, body, JWT.ceo, headers);
      assert(r.status === 403, `${label} : ${r.status}`);
    }
    const rejCross = await wcall(mf, "POST", `/api/hq/commands/${id}/reject`, { requestId: rq2.body.request.id, fingerprint: rq2.body.request.fingerprint }, JWT.ceo, { Origin: "https://evil.example" });
    assert(rejCross.status === 403, `refus cross-origin : ${rejCross.status}`);
    let cmd = (await wcall(mf, "GET", `/api/hq/commands/${id}`, null, JWT.ceo)).body.command;
    assert(cmd.approvalRequests.every((item) => item.status === "pending") && !(cmd.approvals || []).length, "rien n'a changé après les refus CSRF");
    const same = { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" };
    assert((await wcall(mf, "POST", `/api/hq/commands/${id}/approve`, body, JWT.coo, same)).status === 403, "coo same-origin (bouton forcé)");
    assert((await wcall(mf, "POST", `/api/hq/commands/${id}/approve`, body, JWT.ceoOutside, same)).status === 403, "CEO hors liste");
    assert((await wcall(mf, "POST", `/api/hq/commands/${id}/approve`, body, JWT.social, same)).status === 403, "machine");
    const ok = await wcall(mf, "POST", `/api/hq/commands/${id}/approve`, body, JWT.ceo, same);
    assert(ok.status === 201 && ok.body.approval.requestId === body.requestId, `CEO same-origin : ${ok.status} ${ok.body.error || ""}`);
    const rej = await wcall(mf, "POST", `/api/hq/commands/${id}/reject`, { requestId: rq2.body.request.id, fingerprint: rq2.body.request.fingerprint }, JWT.ceo, { Origin: ORIGIN });
    assert(rej.status === 200 && rej.body.request.status === "rejected", `refus same-origin : ${rej.status}`);
    cmd = (await wcall(mf, "GET", `/api/hq/commands/${id}`, null, JWT.ceo)).body.command;
    const views = cmd.approvalRequests.map((item) => approvalRequestView(cmd, item).state).sort().join(",");
    assert(views === "approved,rejected", `états affichés : ${views}`);
    const auth = await wcall(mf, "POST", `/api/hq/commands/${id}/authorize`, { ...cred, category: "publish", action: ACTION }, JWT.social);
    assert(auth.status === 200 && auth.body.authorized === true, `autorisation : ${auth.status}`);
    cmd = (await wcall(mf, "GET", `/api/hq/commands/${id}`, null, JWT.ceo)).body.command;
    assert(approvalRequestView(cmd, cmd.approvalRequests.find((item) => item.id === body.requestId)).state === "consumed", "utilisée");
    for (const [jwt, expected, label] of [[JWT.ceo, true, "ceo"], [JWT.coo, false, "coo"], [JWT.ceoOutside, false, "ceo hors liste"], [JWT.social, false, "machine"]]) {
      const me = await wcall(mf, "GET", "/api/hq/me", null, jwt);
      assert(me.status === 200 && me.body.canApprove === expected, `me ${label} : ${me.status} ${me.body.canApprove}`);
    }
    const audit = (await wcall(mf, "GET", "/api/hq/audit?limit=200", null, JWT.ceo)).body.audit || [];
    const csrf = audit.filter((entry) => entry.result?.status === 403 && /\/(approve|reject)$/.test(entry.action || ""));
    assert(csrf.length >= 5, `refus journalisés : ${csrf.length}`);
    assert(!JSON.stringify(audit).includes(cred.claimToken), "jeton absent du journal");
  } finally {
    await mf.dispose();
  }
});

let failed = 0;
for (const item of tests) {
  if (only.size && !only.has(item.id)) continue;
  try { await item.fn(); console.log(`PASS ${item.id} — ${item.name}`); } catch (error) { failed += 1; console.log(`FAIL ${item.id} — ${item.name}\n     ${error.message}`); }
}
console.log(failed ? `ÉCHEC — ${failed} test(s)` : `OK — bouton d'approbation (${tests.length} tests)`);
process.exit(failed ? 1 : 0);
