// Postes autonomes (vision CEO t143u, KCO-2026-EXECUTION-001) — tests du catalogue de postes, du routage
// des commandes HQ vers le poste et son agent, du risque calculé par le serveur et de l'approbation CEO
// imposée côté serveur. 100 % local : dispatchHq + dépôt en mémoire, horloge fixe, aucun réseau, aucun secret.
// Usage : node scripts/hq-postes-autonomes.mjs [ID ...]
import { dispatchHq } from "../src/hq/dispatch.js";
import { memoryHqStore } from "../src/hq/memory-store.js";
import { rosterAgent } from "../src/hq/roster.js";
import { RISK_CATEGORIES, assessRisk, commandRisk, isCron, routeByPoste, validatePostes } from "../src/hq/postes.js";
import { POSTES } from "../src/internal/klirline/postes.js";

const only = new Set(process.argv.slice(2));
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const assert = (c, m) => { if (!c) throw new Error(m); };
const NOW = new Date("2026-11-29T23:00:00.000Z");

const CEO = { actorId: "ceo", scopes: ["work", "review"], human: true, orgId: "klirline" };
const AGENT = { actorId: "office-poll", scopes: ["work"], human: false, orgId: "klirline" }; // t146u A3b : poll délégué (CLAIM_DELEGATES)
const NOSCOPE = { actorId: "lecteur", scopes: [], human: false, orgId: "klirline" };
const ORG_B = { actorId: "ceo", scopes: ["work", "review"], human: true, orgId: "org-b" };

function call(store, who, method, pathname, body = null) {
  const [path, query = ""] = pathname.split("?");
  return dispatchHq(store, { method, pathname: path, searchParams: new URLSearchParams(query), body, now: NOW, ...who });
}
async function create(store, who, text, extra = {}) {
  return call(store, who, "POST", "/api/hq/command", { text, ...extra });
}
async function claimRunning(store, id, body = {}) {
  const claim = await call(store, AGENT, "POST", `/api/hq/commands/${id}/claim`, body);
  assert(claim.body.outcome === "issued", `claim : ${JSON.stringify(claim.body)}`);
  const credential = { attemptId: claim.body.command.claim.attemptId, claimToken: claim.body.claimToken };
  const running = await call(store, AGENT, "PATCH", `/api/hq/commands/${id}`, { status: "running", ...credential });
  assert(running.status === 200, `running : ${running.status} ${JSON.stringify(running.body)}`);
  return credential;
}
const clone = (value) => JSON.parse(JSON.stringify(value));

test("S1", "Catalogue : 8 postes, propriétaires du roster, cadences cron lisibles en America/Toronto, critère de succès", () => {
  assert(POSTES.length === 8, `postes : ${POSTES.length}`);
  for (const poste of POSTES) {
    assert(rosterAgent(poste.ownerSlug), `${poste.id} : propriétaire inconnu`);
    for (const task of poste.tasks) {
      assert(isCron(task.cron) && task.tz === "America/Toronto", `${task.id} : cadence`);
      assert(task.success.length > 10, `${task.id} : critère`);
    }
  }
  assert(validatePostes(POSTES) === true, "catalogue refusé");
  const ids = POSTES.map((poste) => poste.id).sort().join(",");
  assert(ids === "admin-conformite,direction,finance,marketing-social,redaction-publication,tech-infra,trading,ventes", ids);
});

test("S2", "Catalogue : une tâche à risque déclarée « auto », un agent inconnu ou une cadence illisible sont refusés", () => {
  const cases = [
    (c) => { c[0].tasks[0].categories = ["argent"]; c[0].tasks[0].risk = "auto"; },
    (c) => { c[0].ownerSlug = "agent-fantome"; },
    (c) => { c[0].tasks[0].cron = "tous les lundis"; },
    (c) => { c[0].tasks[0].risk = "approbation-ceo"; c[0].tasks[0].categories = []; },
    (c) => { c[1].id = c[0].id; },
  ];
  for (const [index, mutate] of cases.entries()) {
    const copy = clone(POSTES);
    mutate(copy);
    let error = null;
    try { validatePostes(copy); } catch (e) { error = e; }
    assert(error && /Catalogue des postes invalide/.test(error.message), `cas ${index} accepté`);
  }
});

test("S3", "Risque : argent, production, secrets, envoi externe et publication détectés ; une négation explicite ne déclenche rien", () => {
  const expect = [
    ["Payer la facture Cloudflare", ["argent"]],
    ["Déployer le Worker en production", ["production"]],
    ["Faire la rotation du jeton NORIA", ["secrets"]],
    ["Envoyer les 4 courriels KlirProspect", ["envoi-externe"]],
    ["Publier l'article sur blackwallnews.com", ["publication"]],
    ["Préparer le tableau FIN-003. Aucun envoi, aucune dépense, ne pas publier.", []],
    ["Lister les commandes en retard", []],
  ];
  for (const [text, categories] of expect) {
    const risk = assessRisk(text);
    assert(JSON.stringify(risk.categories) === JSON.stringify(categories), `${text} → ${JSON.stringify(risk)}`);
    assert(risk.level === (categories.length ? "approbation-ceo" : "auto"), `${text} : niveau ${risk.level}`);
  }
  for (const poste of POSTES) for (const task of poste.tasks) for (const c of task.categories) assert(RISK_CATEGORIES.includes(c), c);
});

test("S4", "Attribution : une commande sans mot-clé produit va au poste (finance, admin, tech, direction) ; les routes produit existantes sont inchangées", async () => {
  const store = memoryHqStore();
  const cases = [
    ["Mettre à jour le suivi du financement PARI-CNRC", "office-klirline", "poste", "finance"],
    ["Contrôle LCAP des brouillons de la semaine", "office-klirline", "poste", "admin-conformite"],
    ["Vérifier la CI verte et gitleaks des pull requests ouvertes", "ops-klirline", "poste", "tech-infra"],
    ["Préparer le plan de la semaine", "office-klirline", "poste", "direction"],
    ["KlirProspect : qualifier les nouvelles fiches", "klirprospect", "keyword", "ventes"],
    ["Rédiger un article pour BWN", "bwn-redaction", "keyword", "redaction-publication"],
    ["NORIA : vérifier les inscriptions", "noria", "keyword", "tech-infra"],
    ["Question générale sans sujet précis", "all-question", "triage", "direction"],
  ];
  for (const [text, owner, routedBy, poste] of cases) {
    const response = await create(store, CEO, text);
    assert(response.status === 201, `${text} : ${response.status}`);
    const command = response.body.command;
    assert(command.ownerSlug === owner && command.routedBy === routedBy && command.poste?.id === poste,
      `${text} → ${command.ownerSlug}/${command.routedBy}/${command.poste?.id}`);
  }
  assert(routeByPoste("rien de reconnaissable ici") === null, "routage par poste trop large");
});

test("S5", "Cloisonnement : hors de l'organisation du catalogue, ni poste ni risque, routage inchangé (triage)", async () => {
  const store = memoryHqStore();
  const response = await create(store, ORG_B, "Mettre à jour le suivi du financement PARI-CNRC");
  assert(response.status === 201, `statut ${response.status}`);
  const command = response.body.command;
  assert(command.ownerSlug === "all-question" && command.routedBy === "triage", `${command.ownerSlug}/${command.routedBy}`);
  assert(!("poste" in command) && !("risk" in command), "champs du catalogue présents pour org-b");
});

test("S6", "API GET /api/hq/postes : humain et machine work → 200 ; sans portée → 403 ; autre organisation → 404 ; écriture → 405 ; poste inconnu → 404", async () => {
  const store = memoryHqStore();
  await create(store, CEO, "Mettre à jour le suivi du financement PARI-CNRC");
  const human = await call(store, CEO, "GET", "/api/hq/postes");
  assert(human.status === 200 && human.body.postes.length === 8, `humain : ${human.status}`);
  const finance = human.body.postes.find((p) => p.id === "finance");
  assert(finance.openCommands === 1 && finance.ownerName === "Office Klirline", `finance : ${JSON.stringify(finance).slice(0, 200)}`);
  const machine = await call(store, AGENT, "GET", "/api/hq/postes/tech-infra");
  assert(machine.status === 200 && machine.body.poste.ownerSlug === "ops-klirline", `machine : ${machine.status}`);
  assert((await call(store, NOSCOPE, "GET", "/api/hq/postes")).status === 403, "sans portée accepté");
  const other = await call(store, ORG_B, "GET", "/api/hq/postes");
  assert(other.status === 404 && !other.body.postes, `org-b : ${other.status}`);
  assert((await call(store, CEO, "POST", "/api/hq/postes", { id: "x" })).status === 405, "écriture acceptée");
  assert((await call(store, CEO, "GET", "/api/hq/postes/inconnu")).status === 404, "poste inconnu");
});

test("S7", "Approbation CEO imposée : une machine ne clôt pas « done » une commande de production ; awaiting_validation puis clôture humaine (approvedBy)", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Déployer le Worker du Centre en production après revue");
  const command = created.body.command;
  assert(command.risk.level === "approbation-ceo" && command.risk.categories.includes("production"), JSON.stringify(command.risk));
  // Revue PR #21 : une commande à risque non approuvée ne se prend qu'en préparation (purpose « prepare »).
  const credential = await claimRunning(store, command.id, { purpose: "prepare" });
  const done = await call(store, AGENT, "PATCH", `/api/hq/commands/${command.id}`, { status: "done", result: "Déployé", ...credential });
  assert(done.status === 409 && done.body.outcome === "approval_required", `machine done : ${done.status} ${done.body.outcome}`);
  assert((await store.get(command.id)).status === "running", "état modifié par un refus");
  const waiting = await call(store, AGENT, "PATCH", `/api/hq/commands/${command.id}`, { status: "awaiting_validation", result: "Commandes exactes prêtes, rien exécuté.", ...credential });
  assert(waiting.status === 200 && waiting.body.command.status === "awaiting_validation", `attente : ${waiting.status}`);
  const approved = await call(store, CEO, "PATCH", `/api/hq/commands/${command.id}`, { status: "done", proof: "Approuvé par le CEO." });
  assert(approved.status === 200 && approved.body.command.status === "done", `CEO : ${approved.status} ${JSON.stringify(approved.body).slice(0, 200)}`);
  assert(approved.body.command.approvedBy === "ceo" && approved.body.command.approvedAt, "approbation non tracée");
});

test("S8", "Tâche sans risque : la machine prépare et clôt seule avec preuve (autonomie)", async () => {
  const store = memoryHqStore();
  const created = await create(store, CEO, "Préparer le plan de la semaine");
  assert(created.body.command.risk.level === "auto", JSON.stringify(created.body.command.risk));
  const credential = await claimRunning(store, created.body.command.id);
  const done = await call(store, AGENT, "PATCH", `/api/hq/commands/${created.body.command.id}`, { status: "done", result: "Plan prêt", proof: "commande HQ", ...credential });
  assert(done.status === 200 && done.body.command.status === "done" && !done.body.command.approvedBy, `done : ${done.status}`);
});

test("S9", "Un client ne fixe ni ne baisse le risque ou le poste (POST et PATCH refusés)", async () => {
  const store = memoryHqStore();
  const forged = await create(store, CEO, "Payer la facture", { risk: { level: "auto", categories: [] } });
  assert(forged.status === 400, `POST risk : ${forged.status}`);
  const ok = await create(store, CEO, "Payer la facture du domaine");
  const patch = await call(store, CEO, "PATCH", `/api/hq/commands/${ok.body.command.id}`, { status: "blocked", poste: { id: "direction" } });
  assert(patch.status === 400, `PATCH poste : ${patch.status}`);
  assert((await store.get(ok.body.command.id)).risk.level === "approbation-ceo", "risque modifié");
});

test("S10", "Objectifs antérieurs repris comme premières tâches des postes (PR #20, FIN-003, relances, rotation NORIA, jeton GitHub)", () => {
  const items = Object.fromEntries(POSTES.flatMap((poste) => (poste.openItems || []).map((item) => [item.id, { ...item, poste: poste.id }])));
  const expected = { "tech-pr20": "tech-infra", "fin-003-suivi": "finance", "ven-envois-30-nov": "ventes", "fin-pme-mtl-est": "finance", "tech-rotation-noria": "tech-infra", "tech-jeton-github": "tech-infra", "fin-pari-appel": "finance" };
  for (const [id, poste] of Object.entries(expected)) assert(items[id]?.poste === poste, `${id} absent ou mal placé`);
  assert(items["tech-rotation-noria"].due <= "2026-12-09" && items["tech-jeton-github"].due === "2026-12-05", "échéances");
  for (const id of ["tech-pr20", "ven-envois-30-nov", "fin-pme-mtl-est", "tech-rotation-noria"]) assert(items[id].risk === "approbation-ceo", `${id} sans approbation`);
});

test("S11", "Référence [tâche] : le risque déclaré au catalogue s'ajoute au texte (jamais abaissé) ; chaque tâche « auto » reste autonome", async () => {
  const pr20 = commandRisk("[tech-pr20] PR #20 sauvegardes chiffrées : revue indépendante puis décision CEO");
  assert(pr20.level === "approbation-ceo" && pr20.categories.includes("production") && pr20.taskId === "tech-pr20", JSON.stringify(pr20));
  const raised = commandRisk("[dir-plan-semaine] Plan de la semaine, puis payer la facture");
  assert(raised.level === "approbation-ceo" && raised.categories.includes("argent"), JSON.stringify(raised));
  for (const poste of POSTES) {
    for (const task of [...poste.tasks, ...(poste.openItems || [])]) {
      const risk = commandRisk(`[${task.id}] ${task.title}`);
      assert(risk.level === task.risk, `${task.id} : déclaré ${task.risk}, calculé ${risk.level} (${risk.categories})`);
    }
  }
  const store = memoryHqStore();
  const created = await create(store, CEO, "[fin-pari-appel] PARI-CNRC : fiche prête", { ownerSlug: "office-klirline" });
  assert(created.body.command.poste.id === "finance" && created.body.command.risk.level === "approbation-ceo", JSON.stringify(created.body.command.risk));
});

let failed = 0;
for (const t of tests) {
  if (only.size && !only.has(t.id)) continue;
  try {
    await t.fn();
    console.log(`PASS ${t.id} — ${t.name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${t.id} — ${t.name}\n     ${error.message}`);
  }
}
if (failed) { console.error(`ÉCHEC — ${failed} test(s)`); process.exit(1); }
console.log("OK — postes autonomes");
