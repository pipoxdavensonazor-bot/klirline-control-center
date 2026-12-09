// Chaîne BWN opérationnelle : source lue à l'exécution, exécuteur HTTP,
// affirmation entière, dossier durable, route authentifiée, deux entreprises, redémarrage.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bureauReport } from "../src/hq/bureau.js";
import { verifyClaim } from "../src/hq/bwn-verify.js";
import { claimsFromContent, startExecutor } from "./bwn-executor.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const klirlineToken = "local-test-bwn-klirline";
const atelierToken = "local-test-bwn-atelier";
const klirlineText = "Released: 2026-12-04. The unemployment rate fell 0.3 percentage points to 6.4% in November according to the release dated 2026-12-04.";
const atelierText = "Note interne fictive. L'atelier compte 3 établis en service pour l'année 2026, sans chiffre public.";
const klirlineQuote = "The unemployment rate fell 0.3 percentage points to 6.4% in November according to the release dated 2026-12-04.";
const liveUrl = "https://www150.statcan.gc.ca/n1/daily-quotidien/261204/dq261204a-eng.htm";

function listen(server) {
  return new Promise((resolve) => {
    if (server.listening) return resolve(server.address().port);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function startCentre(env) {
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.logs = "";
  child.stdout.on("data", (chunk) => { child.logs += chunk; });
  child.stderr.on("data", (chunk) => { child.logs += chunk; });
  return child;
}

async function stopChild(child) {
  if (!child || child.exitCode != null) return;
  child.kill();
  await new Promise((resolve) => {
    child.once("exit", () => resolve());
    setTimeout(resolve, 800);
  });
}

async function request(base, method, pathname, body, token) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  });
  const payload = await response.json();
  return { status: response.status, payload };
}

async function waitForHealth(base, child) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode != null) throw new Error(child.logs || "Le serveur local s'est arrêté.");
    try {
      const health = await request(base, "GET", "/api/health");
      if (health.status === 200 && health.payload.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(child.logs || "Le serveur local ne répond pas.");
}

function centreEnv(port, extra) {
  return {
    ...process.env,
    PORT: String(port),
    HQ_COMMANDS_PATH: extra.hqFile,
    BWN_DOSSIER_PATH: extra.dossierFile,
    BWN_FIXTURE_HOSTS: JSON.stringify({ klirline: ["127.0.0.1"], "atelier-nord": ["127.0.0.1"] }),
    HQ_LOCAL_HUMANS: JSON.stringify([{ id: "ceo-bwn", token: klirlineToken, actorId: "ceo", orgId: "klirline" }]),
    HQ_MACHINE_IDENTITIES: JSON.stringify([{ id: "dir-bwn", token: atelierToken, actorId: "dirigeant", orgId: "atelier-nord", scopes: ["work"] }]),
    ...extra.env,
  };
}

test("R1", "Une affirmation complète est exigée ; un fragment ou une prévision est refusé", () => {
  const source = klirlineText;
  const good = verifyClaim(
    "Le passage relevé mentionne le taux de chômage et indique une baisse : 0.3, 6.4% à la date 2026-12-04.",
    [klirlineQuote],
    source,
  );
  assert(good === "", good);
  const fragment = verifyClaim(
    "Le taux a baissé (The unemployment rate fell 0.3 percentage points to 6.4% in November according to the release dated 2026-12-04).",
    [klirlineQuote],
    source,
  );
  assert(fragment === "Preuve limitée à un fragment cité.", fragment);
  const forecast = verifyClaim("Le passage relevé annonce que le taux tombera à 5 % demain matin.", [klirlineQuote], source);
  assert(forecast === "Prévision non sourcée." || forecast === "Un chiffre de l'affirmation n'est pas dans la citation.", forecast);
  const chain = fs.readFileSync(path.join(root, "src/hq/bwn-run.js"), "utf8");
  assert(!chain.includes("PACKETS") && !chain.includes("sourced-draft"), "la chaîne opérationnelle relit le jeu figé");
  assert(bureauReport().draft === undefined, "le jeu figé est présenté comme un dossier du bureau");
  const mixed = claimsFromContent("Employment was unchanged at 60.5% after note 1 and row 15 in the release.");
  assert(mixed.length === 1 && mixed[0].sentence.includes("60.5%") && !/\b1\b/.test(mixed[0].sentence) && !/\b15\b/.test(mixed[0].sentence), mixed[0]?.sentence || "chiffres parasites conservés");
  assert(claimsFromContent("A release footnote records 0.4 beside an unrelated remark about methods.").length === 0, "un chiffre isolé devient une affirmation");
});

test("R2", "La source est lue à l'exécution, servie après authentification, isolée, puis relue après redémarrage", async () => {
  const fixture = http.createServer((req, res) => {
    const body = req.url === "/atelier" ? atelierText : klirlineText;
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end(body);
  });
  const fixturePort = await listen(fixture);
  const executor = await startExecutor(0);
  const executorPort = executor.address().port;
  const dossierFile = path.join(os.tmpdir(), `bwn-dossiers-${process.pid}.json`);
  const hqFile = path.join(os.tmpdir(), `bwn-hq-${process.pid}.json`);
  const port = 4311;
  const base = `http://127.0.0.1:${port}`;
  const env = centreEnv(port, { hqFile, dossierFile, env: { BWN_EXECUTOR_URL: `http://127.0.0.1:${executorPort}/execute` } });
  let child = startCentre(env);
  try {
    await waitForHealth(base, child);
    const opened = await request(base, "POST", "/api/hq/bwn/runs", {
      url: `http://127.0.0.1:${fixturePort}/klirline`,
      topic: "Emploi au Canada, novembre 2026",
    }, klirlineToken);
    assert(opened.status === 201, `ouverture ${opened.status} ${opened.payload.error || ""}`);
    assert(opened.payload.published === false && opened.payload.status === "brouillon_revise", opened.payload.status);
    assert(opened.payload.draft.text.includes("6.4%") && opened.payload.draft.text.includes("baisse"), opened.payload.draft.text);
    assert(opened.payload.source.url.includes("/klirline"), opened.payload.source.url);
    assert(opened.payload.source.retrievedAt.includes("T"), opened.payload.source.retrievedAt);
    assert(opened.payload.source.content === klirlineText, "le contenu conservé n'est pas celui qui a été lu");
    assert(opened.payload.source.sha256 === sha256(opened.payload.source.content), "empreinte différente du contenu");
    assert(opened.payload.execution.provider === "bwn-executor-local" && opened.payload.execution.kind === "extracteur", opened.payload.execution.kind);
    assert(opened.payload.execution.requestSha256 && opened.payload.execution.responseSha256, "preuve HTTP absente");
    const actors = opened.payload.agents.map((agent) => agent.actorId);
    assert(actors.includes("ceo") && actors.includes("content") && actors.includes("chief-of-staff"), actors.join(","));
    assert(!actors.includes("analytics"), "un poste qui n'a pas exécuté est affiché comme intervenu");
    assert(opened.payload.agents.find((agent) => agent.role === "redaction").executedBy === "bwn-executor-local", "la rédaction n'est pas celle de l'exécuteur");
    assert(opened.payload.agents.find((agent) => agent.role === "revision").executedBy === "centre", "la révision est attribuée à un humain qui n'a pas cliqué");
    assert(opened.payload.mandates.reserved.actorId === "ceo", "la mise en ligne n'est plus réservée");
    assert(!JSON.stringify(opened.payload.draft).includes("blackwallnews.com"), "une destination publique est proposée");

    const anonymous = await request(base, "GET", opened.payload.url);
    assert(anonymous.status === 401, `sans identité ${anonymous.status}`);
    const hidden = await request(base, "GET", opened.payload.url, undefined, atelierToken);
    assert(hidden.status === 404 && !JSON.stringify(hidden.payload).includes("6.4%"), "Atelier Nord lit le dossier Klirline");

    const again = await request(base, "POST", "/api/hq/bwn/runs", {
      url: `http://127.0.0.1:${fixturePort}/klirline`,
      topic: "Emploi au Canada, novembre 2026",
    }, klirlineToken);
    assert(again.status === 200 && again.payload.duplicate === true && again.payload.id === opened.payload.id, "la même source crée un second dossier");

    const nord = await request(base, "POST", "/api/hq/bwn/runs", {
      url: `http://127.0.0.1:${fixturePort}/atelier`,
      topic: "Établis de l'atelier",
    }, atelierToken);
    assert(nord.status === 201 && nord.payload.published === false, `atelier ${nord.status} ${nord.payload.error || nord.payload.status}`);
    assert(nord.payload.draft.text.includes("établis") && !nord.payload.draft.text.includes("6.4%"), nord.payload.draft.text);
    const crossed = await request(base, "GET", nord.payload.url, undefined, klirlineToken);
    assert(crossed.status === 404 && !JSON.stringify(crossed.payload).includes("établis"), "Klirline lit la note d'Atelier Nord");
    const own = await request(base, "GET", opened.payload.url, undefined, klirlineToken);
    assert(own.status === 200 && own.payload.draft.text === opened.payload.draft.text, "la route authentifiée ne rend pas le brouillon");

    const refusedHost = await request(base, "POST", "/api/hq/bwn/runs", {
      url: "https://blackwallnews.com/article",
      topic: "Hôte refusé pour Klirline",
    }, klirlineToken);
    assert(refusedHost.status === 403 && refusedHost.payload.draft == null, `hôte ${refusedHost.status}`);

    await stopChild(child);
    child = startCentre(env);
    await waitForHealth(base, child);
    const restored = await request(base, "GET", opened.payload.url, undefined, klirlineToken);
    assert(restored.status === 200 && restored.payload.id === opened.payload.id, "le dossier disparaît au redémarrage");
    assert(restored.payload.draft.text === opened.payload.draft.text && restored.payload.source.sha256 === opened.payload.source.sha256, "le dossier relu n'est plus le même");
    const restoredNord = await request(base, "GET", nord.payload.url, undefined, atelierToken);
    assert(restoredNord.status === 200 && restoredNord.payload.draft.text === nord.payload.draft.text, "la note d'Atelier Nord disparaît au redémarrage");

    const live = await request(base, "POST", "/api/hq/bwn/runs", { url: liveUrl, topic: "Relevé public du marché du travail" }, klirlineToken);
    assert(live.status === 201, `source réelle ${live.status} ${live.payload.error || ""} ${JSON.stringify(live.payload.claims || []).slice(0, 400)}`);
    assert(live.payload.published === false && live.payload.status === "brouillon_revise", live.payload.status);
    assert(live.payload.source.url.includes("www150.statcan.gc.ca") && live.payload.source.content.includes("Unemployment"), "la page réelle n'a pas été conservée");
    assert(live.payload.source.sha256 === sha256(live.payload.source.content) && live.payload.source.bytes > 10000, "empreinte de la page réelle");
    assert(live.payload.draft.text.length > 40 && live.payload.agents.some((agent) => agent.executedBy === "bwn-executor-local"), "l'exécuteur n'a pas traité la page réelle");
    assert(live.payload.draft.sentences.every((sentence) => /%|\d,\d{3}|chômage|emploi|salaire|construction|Québec/.test(sentence)), live.payload.draft.text);
    assert(!live.payload.draft.sentences.some((sentence) => /: 0\.\d+\.$/.test(sentence)), "un chiffre orphelin est resté dans le brouillon");
  } finally {
    await stopChild(child);
    executor.close();
    fixture.close();
    fs.rmSync(dossierFile, { force: true });
    fs.rmSync(hqFile, { force: true });
  }
});

test("R3", "Un exécuteur qui invente un chiffre est refusé, et l'absence d'exécuteur ne fabrique pas de brouillon", async () => {
  const fixture = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end(klirlineText);
  });
  const fixturePort = await listen(fixture);
  const poison = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      provider: "test-poison",
      model: "poison",
      kind: "extracteur",
      actorId: "content",
      claims: [{ sentence: "Le passage relevé annonce que le taux tombera à 5 % demain.", quotes: [klirlineQuote] }],
    }));
  });
  const poisonPort = await listen(poison);
  const dossierFile = path.join(os.tmpdir(), `bwn-poison-${process.pid}.json`);
  const hqFile = path.join(os.tmpdir(), `bwn-poison-hq-${process.pid}.json`);
  const bareFile = path.join(os.tmpdir(), `bwn-bare-${process.pid}.json`);
  const bareHq = path.join(os.tmpdir(), `bwn-bare-hq-${process.pid}.json`);
  const poisonChild = startCentre(centreEnv(4312, { hqFile, dossierFile, env: { BWN_EXECUTOR_URL: `http://127.0.0.1:${poisonPort}/execute` } }));
  const bareChild = startCentre(centreEnv(4313, { hqFile: bareHq, dossierFile: bareFile, env: { BWN_EXECUTOR_URL: "" } }));
  try {
    await waitForHealth("http://127.0.0.1:4312", poisonChild);
    await waitForHealth("http://127.0.0.1:4313", bareChild);
    const refused = await request("http://127.0.0.1:4312", "POST", "/api/hq/bwn/runs", {
      url: `http://127.0.0.1:${fixturePort}/klirline`,
      topic: "Prévision non sourcée",
    }, klirlineToken);
    assert(refused.status === 409 && refused.payload.draft == null && refused.payload.status === "bloque", `poison ${refused.status} ${refused.payload.status}`);
    assert(refused.payload.claims.some((claim) => claim.accepted === false), "l'affirmation inventée est acceptée");
    assert(!JSON.stringify(refused.payload.draft).includes("5 %"), "le texte refusé est devenu le brouillon");
    const missing = await request("http://127.0.0.1:4313", "POST", "/api/hq/bwn/runs", {
      url: `http://127.0.0.1:${fixturePort}/klirline`,
      topic: "Exécuteur absent",
    }, klirlineToken);
    assert(missing.status === 503 && missing.payload.draft == null, `exécuteur absent ${missing.status}`);
    assert(missing.payload.events.some((event) => event.proof?.connected === false), "l'absence d'exécuteur n'est pas consignée");
    assert(!missing.payload.agents.some((agent) => agent.role === "redaction"), "une rédaction est affichée sans exécuteur");
  } finally {
    await stopChild(poisonChild);
    await stopChild(bareChild);
    poison.close();
    fixture.close();
    fs.rmSync(dossierFile, { force: true });
    fs.rmSync(hqFile, { force: true });
    fs.rmSync(bareFile, { force: true });
    fs.rmSync(bareHq, { force: true });
  }
});

let failed = 0;
for (const item of tests) {
  try {
    await item.fn();
    console.log(`PASS ${item.id} ${item.name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${item.id} ${item.name}`);
    console.error(error?.stack || error);
  }
}
if (failed) process.exit(1);
console.log(`OK — ${tests.length} épreuves de la chaîne opérationnelle`);
