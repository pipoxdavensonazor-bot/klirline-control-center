// KCO-2026-EXECUTION-001 — Centre Office LOCAL et ISOLÉ pour la démonstration du moteur.
// Sert le Worker réel (src/worker.js + Durable Object SQLite) sur 127.0.0.1, avec un état
// persistant sur disque local. Aucune ressource Cloudflare, aucun secret de production :
// Cloudflare Access est remplacé par une clé RSA de TEST générée ici (fichier 0600) et des
// comptes de TEST. Rien ne sort de la machine (outboundService refuse tout le reste).
// Usage : node scripts/execution/centre-local.mjs <dossier-etat> [port]
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const stateDir = path.resolve(process.argv[2] || "");
const PORT = Number(process.argv[3] || 8810);
if (!process.argv[2]) throw new Error("Dossier d'état requis.");
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const persist = path.join(stateDir, "durable");
fs.mkdirSync(persist, { recursive: true });

// Identités de TEST (aucune n'existe en production).
export const LOCAL = {
  team: "centre-local-test.cloudflareaccess.com", // intercepté par outboundService : aucune requête réseau,
  aud: "aud-centre-local-execution-001",
  agentClientId: `${"e1".repeat(16)}.access`,
};
const keyFile = path.join(stateDir, "cle-test-locale.json");
if (!fs.existsSync(keyFile)) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  fs.writeFileSync(keyFile, JSON.stringify({
    note: "Clé RSA de TEST locale (KCO-2026-EXECUTION-001). Sans valeur hors de ce Centre local.",
    private: privateKey.export({ format: "pem", type: "pkcs8" }),
    public: { ...publicKey.export({ format: "jwk" }), kid: "centre-local", alg: "RS256", use: "sig" },
    ...LOCAL,
  }), { mode: 0o600 });
}
const key = JSON.parse(fs.readFileSync(keyFile, "utf8"));

const bundle = path.join(persist, "worker.mjs");
const built = spawnSync(path.join(root, "node_modules/esbuild/bin/esbuild"), [path.join(root, "src/worker.js"), "--bundle", "--format=esm", "--platform=neutral", `--outfile=${bundle}`, "--external:cloudflare:workers", "--external:node:*"], { encoding: "utf8" });
if (built.status !== 0) throw new Error(built.stderr || "esbuild a échoué");

const mf = new Miniflare({
  ...convertV4MiniflareOptions({
    name: "klirline-control-center", rootPath: persist, scriptPath: bundle, modules: true,
    compatibilityDate: "2026-10-06", compatibilityFlags: ["nodejs_compat"], resourcePersistencePath: persist,
    durableObjects: { COMPANY: { className: "CompanyState", useSQLite: true } },
    bindings: {
      ACCESS_TEAM_DOMAIN: key.team,
      ACCESS_AUD: key.aud,
      ACCESS_ACCOUNTS: JSON.stringify([
        { email: "ceo@centre-local.test", role: "ceo", orgId: "klirline" },
        { email: "coo@centre-local.test", role: "coo", orgId: "klirline" },
      ]),
      ACCESS_SERVICE_CLIENT_IDS: key.agentClientId,
      // Fiche de l'agent d'exécution : actorId = slug du propriétaire des missions (office-klirline).
      HQ_MACHINE_IDENTITIES: JSON.stringify([
        { id: "grok-bot-office-local", accessClientId: key.agentClientId, actorId: "office-klirline", orgId: "klirline", scopes: ["work"] },
      ]),
    },
    outboundService: (request) => {
      const url = new URL(request.url);
      if (url.hostname === key.team && url.pathname === "/cdn-cgi/access/certs") return Response.json({ keys: [key.public] });
      return new Response("Centre local : aucune sortie réseau.", { status: 404 });
    },
  }),
  host: "127.0.0.1",
  port: PORT,
});
const url = await mf.ready;
fs.writeFileSync(path.join(stateDir, "centre.url"), `http://127.0.0.1:${PORT}`);
console.log(`Centre local prêt : ${url} (état : ${persist}) pid ${process.pid}`);
const stop = async () => { await mf.dispose(); process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
