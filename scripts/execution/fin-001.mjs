// KCO-2026-EXECUTION-001 — Pilote de la mission FIN-001 sur le Centre LOCAL, par le moteur
// d'exécution (fournisseur grok-bot-poll). Chaque étape est journalisée (JSONL, sans secret).
//   dispatch   CEO (compte de test)  : ordonne FIN-001 au Centre        -> mission « ready »
//   claim      agent office-klirline : poll + prise atomique            -> bail + instructions
//   heartbeat  agent                 : prolonge le bail
//   deliver    agent                 : lit le livrable produit et le consigne au Centre (write-back)
//   status     COO (compte de test)  : vue du validateur humain ; N'APPROUVE PAS
// Usage : node scripts/execution/fin-001.mjs <dossier-etat> <journal.jsonl> <étape> [fichier]
import { createPrivateKey, createSign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createProvider, httpTransport, redact } from "../../src/core/execution/index.js";
import { FIN_001 } from "../../src/internal/klirline/fin-001.js";

const [stateDir, journal, step, file] = process.argv.slice(2);
if (!stateDir || !journal || !step) throw new Error("Usage : fin-001.mjs <dossier-etat> <journal> <étape> [fichier]");
const key = JSON.parse(fs.readFileSync(path.join(stateDir, "cle-test-locale.json"), "utf8"));
const base = fs.readFileSync(path.join(stateDir, "centre.url"), "utf8").trim();
const leaseFile = path.join(stateDir, "bail-en-cours.json"); // 0600, local, jamais dans le rapport

function jwt(extra) {
  const now = Math.floor(Date.now() / 1000);
  const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: "centre-local" })).toString("base64url");
  const body = Buffer.from(JSON.stringify({ aud: key.aud, iss: `https://${key.team}`, exp: now + 300, nbf: now - 10, iat: now, ...extra })).toString("base64url");
  const signature = createSign("RSA-SHA256").update(`${head}.${body}`).sign(createPrivateKey(key.private)).toString("base64url");
  return `${head}.${body}.${signature}`;
}
const WHO = {
  ceo: () => jwt({ email: "ceo@centre-local.test", type: "app", sub: "11111111-1111-4111-8111-111111111111" }),
  coo: () => jwt({ email: "coo@centre-local.test", type: "app", sub: "22222222-2222-4222-8222-222222222222" }),
  agent: () => jwt({ type: "app", sub: "", common_name: key.agentClientId }),
};
const provider = (who) => createProvider("grok-bot-poll", { transport: httpTransport(base, async () => ({ "cf-access-jwt-assertion": WHO[who]() })) });

function log(actor, data) {
  const line = { at: new Date().toISOString(), step, actor, centre: base, ...redact(data) };
  fs.appendFileSync(journal, `${JSON.stringify(line)}\n`);
  console.log(JSON.stringify(line, null, 2));
}

function saveLease(lease) {
  fs.writeFileSync(leaseFile, JSON.stringify({ ...lease, claimToken: lease.claimToken }), { mode: 0o600 });
}
function loadLease() {
  const raw = JSON.parse(fs.readFileSync(leaseFile, "utf8"));
  const { claimToken, ...lease } = raw;
  Object.defineProperty(lease, "claimToken", { value: claimToken, enumerable: false });
  return lease;
}

if (step === "dispatch") {
  log("ceo (compte de test local)", await provider("ceo").dispatch(FIN_001));
} else if (step === "claim") {
  const agent = provider("agent");
  const queue = await agent.poll();
  const ref = queue.find((item) => item.reference === "FIN-001");
  if (!ref) { log("office-klirline", { queue, outcome: "rien à prendre" }); process.exit(2); }
  const lease = await agent.claim(ref);
  if (!lease) { log("office-klirline", { queue, outcome: "déjà tenue (pas de double exécution)" }); process.exit(3); }
  saveLease(lease);
  log("office-klirline", { queue, outcome: lease.reason, lease });
} else if (step === "heartbeat") {
  log("office-klirline", await provider("agent").heartbeat(loadLease()));
} else if (step === "deliver") {
  const body = fs.readFileSync(file, "utf8");
  const lease = loadLease();
  const out = await provider("agent").deliver(lease, { body, kind: "agent", result: "Recherche FIN-001 livrée pour validation humaine. Aucune candidature, aucun envoi." });
  fs.rmSync(leaseFile);
  log("office-klirline", { source: path.basename(file), bytes: Buffer.byteLength(body), chars: body.trim().length, ...out });
} else if (step === "status") {
  const coo = provider("coo");
  const dispatched = fs.readFileSync(journal, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((line) => line.step === "dispatch").at(-1);
  const missionId = file || dispatched?.ref?.missionId;
  const view = await coo.collect({ missionId });
  const { deliverables, events, ...rest } = view;
  log("coo (compte de test local, lecture seule)", {
    ...rest,
    deliverables: deliverables.map(({ body, ...d }) => ({ ...d, chars: body.length })),
    events,
    validation: view.approvals.length ? "décision enregistrée" : "EN ATTENTE — aucune approbation enregistrée (décision humaine requise)",
  });
  if (deliverables.at(-1)) fs.writeFileSync(path.join(path.dirname(journal), "centre-livrable-tel-que-stocke.md"), deliverables.at(-1).body);
} else {
  throw new Error(`Étape inconnue : ${step}`);
}
