import { approvalRequestView } from "./approval-view.js";
const views = [
  ["scope", "Ce centre"],
  ["bureau", "Bureau"],
  ["realite", "Réalité"],
  ["report", "Rapport du jour"],
  ["queue", "À valider"],
  ["work", "Travaux"],
  ["comms", "Courriel et téléphone"],
  ["platforms", "Plateformes"],
  ["people", "Postes et compétences"],
  ["journal", "Journal"],
];

const statusLabel = {
  done: "Fait",
  pending_supervisor: "Chez le supérieur",
  pending_ceo: "Chez le CEO",
  approved: "Approuvé",
  rejected: "Refusé",
  blocked: "Gelé",
  executed: "Consigné",
};

const levelLabel = { 1: "Niveau 1 · autonome", 2: "Niveau 2 · supérieur", 3: "Niveau 3 · CEO" };
const platformStatusLabel = { operational: "Opérationnel", degraded: "Dégradé", down: "Interrompu" };
const journalKind = {
  cycle: "Préparation",
  recommend: "Décision",
  approve: "Décision",
  reject: "Décision",
  block: "Décision",
  release: "Décision",
  execute: "Simulation",
  log_call: "Simulation",
  command: "Préparation",
  assign: "Préparation",
  draft: "Préparation",
};
const journalAction = {
  cycle: "Journée préparée",
  recommend: "Recommandation",
  approve: "Approbation",
  reject: "Refus",
  block: "Gel",
  release: "Levée du gel",
  execute: "Action consignée",
  log_call: "Compte-rendu d'appel",
  command: "Commande reçue",
  assign: "Ordre transmis",
  draft: "Brouillon déposé",
};
const outcomeLabel = { joignable: "Joignable", message: "Message laissé", refus: "Refus", demo: "Démo acceptée" };
const actionLabel = {
  recommend: "Recommander au CEO",
  approve: "Approuver",
  reject: "Refuser",
  execute: "Consigner l'action",
  block: "Geler",
  release: "Lever le gel",
};

let navOpen = false;
let actorId = sessionStorage.getItem("klirline-actor") || "ceo";
let view = sessionStorage.getItem("klirline-view") || "scope";
let selectedTaskId = null;
let selectedAgentId = "chief-of-staff";
let playbookId = null;
let playbookBody = "";
let state = null;
let error = "";
let note = "";
let liveSites = [];
let hqRoster = [];
let hqCommands = [];
let hqDivision = sessionStorage.getItem("klirline-hq-division") || "Toutes";
let hqError = "";
let hqNotice = "";
let hqRoutinesBusy = false;
let hqDraft = "";
let hqOwner = "";
let hqPriority = "normale";
let hqLoad = 0;
let hqEditors = {};
// t148u : ce que le serveur pense de la session (GET /api/hq/me). Affichage seulement.
let hqMe = { canApprove: false };
let hqDecisionBusy = {};
let hqDecisionError = {};

const hqStatusLabel = {
  pending: "En attente",
  queued: "En file",
  dispatched: "Transmis",
  running: "En cours",
  awaiting_validation: "À valider",
  done: "Fait",
  blocked: "Bloqué",
  failed: "Échec",
  cancelled: "Annulé",
};
const hqDivisions = ["Toutes", "Ops", "Produits", "Média", "Trading", "Autres"];
const hqRouteLabel = { explicit: "Agent choisi", keyword: "Réparti par mot-clé", poste: "Réparti par poste", triage: "Triage" };
const hqPriorityLabel = { basse: "Basse", normale: "Normale", haute: "Haute" };

const app = document.querySelector("#app");
const money = (value) => new Intl.NumberFormat("fr-CA", { style: "currency", currency: "CAD", maximumFractionDigits: 0 }).format(value);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const agent = (id) => state.agents.find((item) => item.id === id);
const taskById = (id) => state.tasks.find((item) => item.id === id);

async function load() {
  const response = await fetch(`/api/bootstrap?actor=${encodeURIComponent(actorId)}`);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  state = body;
  if (state.accessMode === "cloudflare-access") actorId = state.actorId;
  if (playbookId) await openPlaybook(playbookId, false);
  render();
  refreshSites();
  if (view === "bureau") refreshHq({ force: true });
  ensureHqPoll();
}

async function refreshSites() {
  try {
    const response = await fetch("/api/sites");
    const body = await response.json();
    if (!response.ok) return;
    liveSites = body.sites || [];
    if (view === "report" || view === "platforms" || view === "scope") render();
  } catch {
    liveSites = [];
  }
}

function siteName(site) {
  return site.name || state.platformCatalog.find((item) => item.id === site.id)?.name || site.id;
}

function siteLabel(site) {
  if (site.status === "online") return "Page joignable";
  if (site.status === "private") return "Console privée";
  if (site.status === "absent") return "Pas d'adresse";
  if (site.status === "unreachable") return "Injoignable";
  return "Réponse inattendue";
}

function siteChip(site) {
  const tone = site.status === "online" ? "done" : site.status === "absent" || site.status === "private" ? "pending_supervisor" : "blocked";
  return chip(tone, siteLabel(site));
}

function healthLabel(site) {
  const health = site.health;
  if (!health) return "";
  if (health.status === "ok") return "Santé en ordre";
  if (health.status === "degraded") return "Santé à revoir";
  if (health.status === "unreachable") return "Santé injoignable";
  return "Santé inattendue";
}

function skillsHtml(site) {
  const skills = site.skills;
  if (!skills) return "";
  if (skills.status !== "ok" || skills.count === null) return `<p>Catalogue injoignable.</p>`;
  return `<p>Catalogue public : ${skills.count} compétences.</p>`;
}

function healthHtml(site) {
  const health = site.health;
  if (!health) return "";
  const rows = (health.checks || []).map((check) => `<div class="row-line"><span>${escapeHtml(check.label || check.name)}</span><span>${check.ok ? "En ordre" : "À revoir"}</span></div>`).join("");
  const whenHealth = health.at ? ` <span class="muted">lue à ${escapeHtml(when(health.at))}</span>` : "";
  return `<p>${escapeHtml(healthLabel(site))}${whenHealth}</p>${rows}`;
}

async function post(url, payload) {
  error = "";
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const body = await response.json();
  if (!response.ok) {
    error = body.error;
    render();
    return;
  }
  state = body;
  if (state.accessMode === "cloudflare-access") actorId = state.actorId;
  note = "";
  if (url === "/api/command") {
    const created = state.tasks.find((task) => task.origin === "command");
    if (created) selectedTaskId = created.id;
    view = "report";
    sessionStorage.setItem("klirline-view", view);
  }
  render();
}

function inline(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

function renderMarkdown(markdown) {
  return markdown.split("\n").map((line) => {
    if (line.startsWith("### ")) return `<h3>${inline(line.slice(4))}</h3>`;
    if (line.startsWith("## ")) return `<h2>${inline(line.slice(3))}</h2>`;
    if (line.startsWith("# ")) return `<h1>${inline(line.slice(2))}</h1>`;
    if (line.startsWith("- ")) return `<li>${inline(line.slice(2))}</li>`;
    if (!line.trim()) return "";
    return `<p>${inline(line)}</p>`;
  }).join("");
}

function chip(className, text) {
  return `<span class="chip ${className}">${escapeHtml(text)}</span>`;
}

function taskButton(task) {
  return `<button data-task="${task.id}">${escapeHtml(task.title)}</button>`;
}

function artifactHtml(task) {
  const artifact = task.artifact;
  if (!artifact) return "";
  if (artifact.kind === "ranking") {
    const rows = artifact.rows.map((row) => `<tr><td>${escapeHtml(row.company)}</td><td>${escapeHtml(row.product)}</td><td>${row.score}</td><td>${escapeHtml(row.action)}</td></tr>`).join("");
    return `<p>${escapeHtml(artifact.merged.join(" · "))}</p><div class="table-wrap"><table><thead><tr><th>Prospect</th><th>Produit</th><th>Score</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  if (artifact.kind === "email" || artifact.kind === "content" || artifact.kind === "letter") {
    const verdict = artifact.kind === "email" ? artifact.verification : null;
    const checks = verdict ? `<p>${verdict.ok ? "Vérifié. Aucun envoi." : "Non vérifié. L'acceptation est refusée."}</p><ul>${verdict.checks.map((item) => `<li>${item.ok ? "Tenu" : "À revoir"} — ${escapeHtml(item.label)}</li>`).join("")}</ul>` : "";
    return `<p><strong>${escapeHtml(artifact.subject || artifact.channel || "")}</strong> ${artifact.to ? `→ ${escapeHtml(artifact.to)}` : ""}</p>${checks}<pre>${escapeHtml(artifact.body)}</pre>`;
  }
  if (artifact.kind === "call") {
    return `<p>${escapeHtml(artifact.consent)}</p>${artifact.blockedReason ? `<p class="error">${escapeHtml(artifact.blockedReason)}</p>` : ""}<pre>${escapeHtml(artifact.script.join("\n"))}</pre>`;
  }
  if (artifact.kind === "proposal") {
    return `<p>${escapeHtml(artifact.client)} · ${escapeHtml(artifact.product)} · ${money(artifact.amount)}</p><ul>${artifact.scope.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul><p class="muted">Exclus : ${escapeHtml(artifact.exclusions.join(", "))}</p><p class="muted">${escapeHtml(artifact.source)}</p>`;
  }
  if (artifact.kind === "payment") return `<p>${money(artifact.amount)} — ${escapeHtml(artifact.beneficiary)}</p><p>${escapeHtml(artifact.reason)}</p>`;
  if (artifact.kind === "alert") return `<p>${escapeHtml(artifact.client)} · ${escapeHtml(artifact.product)}</p><ul>${artifact.signals.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul><p>${escapeHtml(artifact.plan)}</p>`;
  if (artifact.kind === "discount") return `<p>${escapeHtml(artifact.client)} · ${escapeHtml(artifact.gesture)} · ${artifact.percent} % (seuil CEO ${artifact.threshold} %)</p>`;
  if (artifact.kind === "campaign") return `<p>${escapeHtml(artifact.channel)} · ${money(artifact.budget)} · ${artifact.days} jours</p><p>${escapeHtml(artifact.audience)}</p><p>${escapeHtml(artifact.stopRule)}</p>`;
  if (artifact.kind === "platform") return `<p>${escapeHtml(artifact.platform)} · ${escapeHtml(platformStatusLabel[artifact.status] || artifact.status)}</p><p>${escapeHtml(artifact.note)}</p>`;
  if (artifact.kind === "worklist") return `<ul>${artifact.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
  if (artifact.kind === "prospect-search") return prospectSearchHtml(artifact);
  return `<pre>${escapeHtml(artifact.text || "")}</pre>`;
}

function detailHtml(task) {
  if (!task) return `<div class="detail"><h2>Dossier</h2><p class="muted">Choisissez une tâche. Le supérieur voit les siennes. Le CEO ne signe que ce qui lui a été recommandé.</p></div>`;
  const owner = agent(task.ownerId);
  const supervisor = agent(task.supervisorId);
  const buttons = task.actions.map((action) => `<button class="${action === "reject" || action === "block" ? "danger" : ""}" data-decision="${action}">${actionLabel[action] || action}</button>`).join("");
  const outcomes = task.actions.includes("log_call") ? `<div class="actions">${Object.entries(outcomeLabel).map(([item, label]) => `<button class="ghost" data-outcome="${item}">${label}</button>`).join("")}</div>` : "";
  return `<div class="detail">
    <div class="chips">${chip(`l${task.level}`, levelLabel[task.level])}${chip(task.status, statusLabel[task.status])}</div>
    <h2>${escapeHtml(task.title)}</h2>
    <p>${escapeHtml(task.summary)}</p>
    <p><strong>Recommandation.</strong> ${escapeHtml(task.recommendation)}</p>
    <p class="muted">${escapeHtml(owner.name)} → ${escapeHtml(supervisor.name)}</p>
    <p class="voice"><strong>Voix.</strong> ${escapeHtml(owner.style)}</p>
    ${task.security?.state === "blocked" ? `<p class="error">${escapeHtml(task.security.reason)}</p>` : ""}
    ${!task.actions.length && task.status === "pending_supervisor" && task.level === 3 ? `<p class="banner">Dossier chez ${escapeHtml(supervisor.name)}. La signature du CEO s'ouvre après sa recommandation.</p>` : ""}
    ${!task.actions.length && task.status === "pending_supervisor" && task.level < 3 ? `<p class="banner">Le brouillon est sur le bureau. L'envoi attend ${escapeHtml(supervisor.name)}.</p>` : ""}
    ${!task.actions.length && task.status === "pending_ceo" && actorId !== "ceo" ? `<p class="banner">Recommandation faite. La signature appartient à Philippe Azor.</p>` : ""}
    ${artifactHtml(task)}
    ${(task.approvals || []).length ? `<h3>Historique</h3><ul class="history">${task.approvals.map((item) => `<li><span>${escapeHtml(when(item.at))}</span> ${escapeHtml(agent(item.actorId)?.name || item.actorId)} · ${escapeHtml(journalAction[item.decision] || item.decision)}${item.note ? ` — ${escapeHtml(item.note)}` : ""}</li>`).join("")}</ul>` : `<p class="muted">Aucune décision enregistrée sur ce dossier.</p>`}
    <textarea id="note" placeholder="Note de validation">${escapeHtml(note)}</textarea>
    <div class="actions">${buttons}</div>
    ${outcomes}
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
  </div>`;
}

function when(value) {
  if (!value) return "";
  return new Date(value).toLocaleString("fr-CA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function scopeHtml() {
  return `<div class="banner">Démonstration publique. Les entreprises, les montants et les états de plateformes sont un jeu. Aucun courriel, appel, paiement ou publication ne part d'ici.</div>
  <div class="scope-grid">
    <article class="card"><h3>Ce qui fonctionne</h3><ul><li>Chaque poste prépare un dossier à partir de ses compétences.</li><li>Philippe Azor passe une commande. Le chef de cabinet la transmet au poste.</li><li>Le supérieur recommande ou approuve. Philippe Azor ne signe qu'ensuite.</li><li>La sécurité peut geler un dossier. Un appel sans base enregistrée reste bloqué.</li><li>La page d'accueil de chaque site connu est vérifiée en direct.</li><li>La santé de KlirBuild est lue sur sa route réelle.</li><li>Le catalogue public de Klir IA est lu sur klirline.io.</li><li>Le CEO voit le hub des panneaux admin déjà connus.</li></ul></article>
    <article class="card"><h3>Ce qui est simulé</h3><ul><li>Prospects, clients, factures et marges.</li><li>L'état métier des plateformes, y compris l'export Klirline OS.</li><li>${state.accessMode === "cloudflare-access" ? "Les chiffres restent un jeu, même quand le rôle vient de Cloudflare Access." : "L'identité choisie dans le menu. Ce n'est pas une connexion. Le serveur local est en mode démonstration."}</li></ul></article>
    <article class="card"><h3>Ce qui n'est pas branché</h3><ul><li>Envoi de courriel, composition d'appel, paiement, publication.</li><li>${prospectSourceLine()}</li></ul></article>
  </div>
  <div class="actions"><button data-view="bureau">Ouvrir le bureau</button><button class="ghost" data-view="report">Ouvrir le rapport du jour</button><button class="ghost" data-view="queue">Voir la file à valider</button></div>`;
}

function reportHtml() {
  const report = state.briefing;
  const lane = (title, items, empty = "Rien") => `<section class="lane"><h3>${title}</h3>${items.length ? items.join("") : `<p class="muted">${empty}</p>`}</section>`;
  const approveEmpty = actorId === "ceo"
    ? "Rien n'attend Philippe Azor. Un supérieur doit d'abord recommander le dossier."
    : "Rien";
  const finance = state.briefing.finance;
  const desk = actorId === "ceo"
    ? `<article class="card"><h3>Place de commande · démonstration</h3><p>Écrivez l'ordre. Il reste dans le jeu des 34 postes. Le bureau réel est l'onglet Bureau.</p><textarea id="command" placeholder="Exemple : trouver 10 prospects"></textarea><div class="actions"><button id="send-command">Passer la commande</button></div></article>${deskPapersHtml()}`
    : "";
  return `<div class="banner">Les agents préparent les dossiers. Une action approuvée est consignée ici : elle n'envoie rien, n'appelle personne et ne déplace pas d'argent.</div>
  ${desk}
  <div class="lanes">
    ${lane("À approuver", report.decisionsReady.map((item) => taskButton(item)), approveEmpty)}
    ${lane("À surveiller", report.decisionsWaiting.map((item) => taskButton(item)))}
    ${lane("Urgent", report.blocked.map((item) => taskButton(item)))}
    ${lane("Opportunités", report.sales.priority.map((item) => `<p>${escapeHtml(item.company)} · score ${item.score}/100 · ${item.potentialCad == null ? "potentiel non chiffré" : `potentiel ${escapeHtml(money(item.potentialCad))}`} · ${escapeHtml(item.action)}</p>`))}
    ${lane("Consigné localement", report.results.map((item) => `<p>${escapeHtml(item)}</p>`), "Rien n'a été exécuté à l'extérieur")}
  </div>
  <div class="grid">
    <article class="card"><h3>Prospects KlirProspect</h3>${prospectSourceHtml()}</article>
    <article class="card"><h3>Ventes</h3><p>${report.sales.prospects} prospects actifs. Démos : ${escapeHtml(report.sales.demos.join(" · ") || "aucune")}</p><p class="muted">Un montant de proposition n'est pas un revenu. Ces fiches restent le jeu de démonstration.</p></article>
    <article class="card"><h3>Finance de démonstration</h3><p>Revenus du mois ${money(finance.revenue)}</p><p>Dépenses du mois ${money(finance.expenses)}</p><p>Factures ouvertes ${money(finance.receivables)}</p><p>Propositions chiffrées ${money(finance.proposalTotal)} · ${finance.proposalCount} fiches. Les autres n'ont pas de montant.</p><p class="muted">${escapeHtml(finance.source)} Aucune probabilité n'est appliquée.</p></article>
    ${loadHtml(report)}
    <article class="card"><h3>Sites réels</h3>${sitesSummaryHtml()}</article>
    <article class="card"><h3>Opérations</h3>${report.operations.degraded.map((item) => `<p>${escapeHtml(item)}</p>`).join("") || "<p>Toutes les plateformes sont opérationnelles dans l'état local.</p>"}<p class="muted">Ces notes viennent du jeu de démonstration.</p></article>
    <article class="card"><h3>Clients</h3>${report.customers.map((item) => `<p>${escapeHtml(item)}</p>`).join("") || "<p>Aucune alerte à deux signaux.</p>"}</article>
  </div>`;
}

function prospectSourceLine() {
  const source = state.prospectSource;
  if (!source) return "Lecture des dossiers, prospects et factures. Seule la page d'accueil est lue.";
  if (source.status === "ready") return "Les fiches KlirProspect sont lues. Le courriel, le téléphone, les factures et les paiements restent fermés.";
  if (source.status === "empty") return "KlirProspect répond. Aucune fiche réelle n'est enregistrée. Les factures restent fermées.";
  return "La lecture KlirProspect n'est pas disponible sur cette session. Les factures restent fermées.";
}

function prospectSourceHtml() {
  const source = state.prospectSource;
  if (!source || source.status === "unconfigured") return "<p>La lecture n'est pas configurée sur ce serveur. Les entreprises affichées ailleurs restent le jeu de démonstration.</p>";
  if (source.status === "unavailable" || source.status === "invalid") return "<p>KlirProspect n'a pas renvoyé de liste lisible. Les entreprises du rapport restent le jeu de démonstration.</p>";
  if (source.status === "empty" || !source.prospects.length) return "<p>KlirProspect est connecté. Aucune fiche réelle n'est enregistrée. Les entreprises du rapport restent le jeu de démonstration.</p>";
  const rows = source.prospects.map((item) => `<p>${escapeHtml(item.company)} · ${escapeHtml(item.product || "produit non précisé")} · ${item.score == null ? "score absent" : `score ${item.score}/100`} · ${escapeHtml(item.action || "suite non précisée")}</p>`).join("");
  return `<p class="muted">Lecture réelle. Le courriel et le téléphone ne sont pas demandés.</p>${rows}`;
}

function loadHtml(report) {
  const rows = (report.agentLoad || []).map((item) => {
    const name = agent(item.ownerId)?.name || item.ownerId;
    return `<div class="row-line"><span>${escapeHtml(name)}</span><span>ouvertes ${item.open} · bloquées ${item.blocked}</span></div>`;
  }).join("");
  return `<article class="card"><h3>Charge des tâches</h3><p class="muted">Dossiers encore ouverts ou gelés. Ceci mesure la charge des tâches, pas la disponibilité technique de l'agent.</p>${rows || "<p class=\"muted\">Aucune tâche ouverte.</p>"}</article>`;
}

function prospectField(label, value) {
  return `<div class="row-line"><span>${escapeHtml(label)}</span><span>${escapeHtml(value || "non précisé")}</span></div>`;
}

function prospectSearchHtml(artifact) {
  const asked = artifact.asked ? `${artifact.asked} demandé${artifact.asked > 1 ? "s" : ""}` : "Nombre non précisé";
  const missing = artifact.missing
    ? `<p>${artifact.missing} fiche${artifact.missing > 1 ? "s" : ""} réelle${artifact.missing > 1 ? "s" : ""} manquante${artifact.missing > 1 ? "s" : ""}. Aucune entreprise n'est ajoutée pour compléter le compte.</p>`
    : "<p>La demande est couverte par les fiches réelles.</p>";
  const live = artifact.live?.length
    ? artifact.live.map((item) => `<article class="card"><h3>${escapeHtml(item.company)}</h3>${prospectField("Produit", item.product)}${prospectField("Score", item.score == null ? "" : `${item.score}/100`)}${prospectField("Prochaine action", item.action)}<p class="muted">Lecture KlirProspect. Le courriel et le téléphone ne sont pas dans cette lecture.</p></article>`).join("")
    : "<p>KlirProspect n'a aucune fiche réelle enregistrée.</p>";
  const local = (artifact.local || []).map((item) => `<article class="card"><h3>${escapeHtml(item.company)}</h3>${prospectField("Contact", item.contact)}${prospectField("Rôle", item.role)}${prospectField("Secteur", item.industry)}${prospectField("Produit", item.product)}${prospectField("Score", item.score == null ? "" : `${item.score}/100`)}${prospectField("Raisons", (item.reasons || []).join(", "))}${prospectField("Prochaine action", item.action)}${prospectField("Besoin", item.need)}${prospectField("Base", item.consent)}${prospectField("Proposition", item.proposalAmount == null ? "non chiffré" : money(item.proposalAmount))}${prospectField("Démo", item.demoAt || "aucune")}${prospectField("Courriel", item.email)}${prospectField("Téléphone", item.phone)}</article>`).join("");
  return `<p><strong>${escapeHtml(asked)}.</strong> Fiches réelles : ${artifact.live?.length || 0}. Fiches du jeu local : ${artifact.local?.length || 0}.</p>${missing}<h3>Fiches réelles</h3>${live}<h3>Jeu local, dossier complet</h3>${local || "<p>Aucune fiche locale.</p>"}`;
}

function deskPapersHtml() {
  const papers = state.tasks.filter((task) => task.origin === "command");
  if (!papers.length) return `<article class="card"><h3>Vos commandes</h3><p class="muted">Chaque ordre passé ici reste affiché avec son détail.</p></article>`;
  return `<h2 class="section-title">Vos commandes</h2>${papers.map((task) => `<article class="card"><div class="chips">${chip(`l${task.level}`, levelLabel[task.level])}${chip(task.status, statusLabel[task.status])}</div><h3>${escapeHtml(task.title)}</h3><p class="muted">${escapeHtml(when(task.createdAt))}</p><p>${escapeHtml(task.summary)}</p>${artifactHtml(task)}<button class="ghost" data-task="${task.id}">Ouvrir le dossier</button></article>`).join("")}`;
}

function listHtml(tasks) {
  if (!tasks.length) return `<p class="muted">Aucune tâche dans cette file pour ${escapeHtml(agent(actorId).name)}.</p>`;
  return tasks.map((task) => `<article class="card"><div class="chips">${chip(`l${task.level}`, levelLabel[task.level])}${chip(task.status, statusLabel[task.status])}</div><h3>${escapeHtml(task.title)}</h3><p>${escapeHtml(task.summary)}</p><button class="ghost" data-task="${task.id}">Ouvrir le dossier</button></article>`).join("");
}

function queueHtml() {
  const mine = state.tasks.filter((task) => task.actions.length);
  const upstream = state.tasks.filter((task) => task.level === 3 && task.status === "pending_supervisor" && !task.actions.length);
  const waitingCards = upstream.map((task) => {
    const supervisor = agent(task.supervisorId);
    return `<article class="card"><div class="chips">${chip("l3", levelLabel[3])}${chip(task.status, statusLabel[task.status])}</div><h3>${escapeHtml(task.title)}</h3><p>Chez ${escapeHtml(supervisor.name)}. La file de Philippe Azor s'ouvre après sa recommandation.</p><button class="ghost" data-assume="${task.supervisorId}" data-open="${task.id}">Prendre la session de ${escapeHtml(supervisor.name)}</button></article>`;
  }).join("");
  const ready = mine.length ? listHtml(mine) : `<article class="card"><p class="muted">${actorId === "ceo" ? "Aucun dossier ne lui a encore été recommandé." : "Aucun dossier n'attend cette session."}</p></article>`;
  return `<div class="grid"><h2 class="section-title">Pour ${escapeHtml(agent(actorId).name)}</h2>${ready}${upstream.length ? `<h2 class="section-title">Encore chez un supérieur</h2>${waitingCards}` : ""}</div>`;
}

function workHtml() {
  return state.departments.map((department) => {
    const tasks = state.tasks.filter((task) => task.department === department.id);
    const lead = agent(department.lead);
    return `<article class="card"><h3>${escapeHtml(department.name)}</h3><p class="muted">Supérieur : ${escapeHtml(lead.name)}</p>${tasks.map((task) => `<div class="row-line"><span>${escapeHtml(task.title)}</span><span class="muted">${escapeHtml(agent(task.ownerId).name)}</span></div>`).join("")}</article>`;
  }).join("");
}

function sitesSummaryHtml() {
  if (!liveSites.length) return `<p class="muted">Vérification des adresses en cours.</p>`;
  const online = liveSites.filter((site) => site.status === "online").length;
  const absent = liveSites.filter((site) => site.status === "absent").length;
  const consoles = liveSites.filter((site) => site.status === "private").length;
  const rows = liveSites.map((site) => {
    const extra = site.health ? ` · ${healthLabel(site)}` : site.skills?.status === "ok" ? ` · ${site.skills.count} compétences` : "";
    return `<div class="row-line"><span>${escapeHtml(siteName(site))}</span><span>${escapeHtml(siteLabel(site) + extra)}</span></div>`;
  }).join("");
  return `<p>${online} pages joignables, ${absent} sans adresse${consoles ? `, ${consoles} console privée` : ""}. Une page qui répond n'est pas la santé de l'application.</p>${rows}`;
}

function httpsUrl(value) {
  if (typeof value !== "string" || !value.startsWith("https://")) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function adminAccessChip(access) {
  if (access === "cf-access") return chip("pending_supervisor", "Protégé · Cloudflare Access");
  if (access === "cf-challenge") return chip("pending_supervisor", "Protégé · défi Cloudflare");
  if (access === "public-login") return chip("done", "Connexion publique");
  return chip("", "Pas d'admin");
}

function adminAccessText(access, hasLink) {
  if (access === "cf-access") return hasLink ? "Panneau derrière Cloudflare Access." : "Derrière Cloudflare Access. Pas de lien externe.";
  if (access === "cf-challenge") return "Page publique derrière un défi Cloudflare. Panneau non retenu.";
  if (access === "public-login") return "Panneau de connexion déjà connu.";
  return "Aucun panneau web retenu.";
}

function adminHubHtml() {
  if (!state.adminHub) {
    return `<h2 class="section-title">Admin produits</h2><article class="card"><p>Réservé au CEO.</p></article>`;
  }
  if (!liveSites.length) {
    return `<h2 class="section-title">Admin produits</h2><article class="card"><p class="muted">Vérification des adresses en cours.</p></article>`;
  }
  const cards = liveSites.map((site) => {
    const access = site.access || "none";
    const admin = access === "public-login" || access === "cf-access" ? httpsUrl(site.adminUrl) : "";
    const link = admin
      ? `<div class="actions"><a class="admin-link" href="${escapeHtml(admin)}" target="_blank" rel="noopener noreferrer">Ouvrir l'admin</a></div>`
      : "";
    const note = site.note ? `<p class="muted">${escapeHtml(site.note)}</p>` : "";
    return `<article class="card"><div class="chips">${siteChip(site)}${adminAccessChip(access)}</div><h3>${escapeHtml(siteName(site))}</h3><p>${escapeHtml(adminAccessText(access, Boolean(admin)))}</p>${note}${link}</article>`;
  }).join("");
  const here = `<article class="card"><div class="chips">${chip("pending_supervisor", "Ce poste")}${adminAccessChip("cf-access")}</div><h3>Klirline Office</h3><p>Ce centre, déjà ouvert dans ce navigateur. Pas de lien externe.</p></article>`;
  return `<h2 class="section-title">Admin produits</h2><p class="muted">Panneaux des logiciels. Le bouton n'apparaît que lorsqu'une adresse d'admin est retenue. Black Wall News est sondé avec les sites ; il ne fait pas partie du jeu des huit plateformes.</p><div class="scope-grid">${cards}${here}</div>`;
}

function sitesHtml() {
  if (!liveSites.length) return `<article class="card"><h3>Sites réels</h3><p class="muted">Vérification des adresses en cours.</p></article>`;
  const checked = liveSites.find((site) => site.checkedAt)?.checkedAt;
  const cards = liveSites.map((site) => {
    const address = site.url
      ? `<p><a href="${escapeHtml(site.url)}" target="_blank" rel="noreferrer">${escapeHtml(site.url.replace(/^https:\/\//, ""))}</a></p>`
      : `<p class="muted">Aucun nom public pour ce produit.</p>`;
    const title = site.title ? `<p>${escapeHtml(site.title)}</p>` : "";
    const note = site.note ? `<p class="muted">${escapeHtml(site.note)}</p>` : "";
    return `<article class="card"><div class="chips">${siteChip(site)}</div><h3>${escapeHtml(siteName(site))}</h3>${address}${title}${healthHtml(site)}${skillsHtml(site)}${note}</article>`;
  }).join("");
  return `<h2 class="section-title">Sites réels</h2><p class="muted">Page d'accueil vérifiée à ${escapeHtml(when(checked))}. La santé de KlirBuild et le catalogue de Klir IA viennent de leurs routes réelles. Aucun dossier, aucun paiement, aucun message.</p><div class="scope-grid">${cards}</div>`;
}

function platformsHtml() {
  const current = agent(actorId);
  const rows = state.platforms.map((platform) => {
    const name = state.platformCatalog.find((item) => item.id === platform.id);
    const write = current.writePlatforms.includes(platform.id) ? "Écriture prévue" : "Lecture seule";
    return `<tr><td>${escapeHtml(name.name)}</td><td>${escapeHtml(name.domain)}</td><td>${escapeHtml(platformStatusLabel[platform.status] || platform.status)}</td><td>${write}</td><td>${escapeHtml(platform.note)}</td></tr>`;
  }).join("");
  return `${sitesHtml()}${adminHubHtml()}<div class="banner">Le tableau suivant reste un jeu de démonstration, relu à ${escapeHtml(when(state.generatedAt))}. L'écriture réelle reste fermée.</div><article class="card"><h3>Un seul accès</h3><p>${escapeHtml(current.name)} voit les huit plateformes dans ce centre. Écriture réelle : aucune. Périmètre prévu : ${current.writePlatforms.length ? escapeHtml(current.writePlatforms.map((id) => state.platformCatalog.find((item) => item.id === id)?.name || id).join(", ")) : "aucun"}.</p><div class="table-wrap"><table><thead><tr><th>Plateforme</th><th>Domaine</th><th>État simulé</th><th>Droit</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table></div></article>`;
}

function peopleHtml() {
  const selected = agent(selectedAgentId);
  const buttons = state.agents.map((item) => `<button class="${item.id === selectedAgentId ? "active" : ""}" data-agent="${item.id}">${item.icon} ${escapeHtml(item.name)}</button>`).join("");
  const books = selected.playbooks.map((id) => `<button class="ghost" data-book="${id}">${escapeHtml(state.playbooks.find((item) => item.id === id)?.title || id)}</button>`).join("");
  return `<div class="agent-list"><div class="card">${buttons}</div><article class="card doc"><p class="voice"><strong>Voix du poste.</strong> ${escapeHtml(selected.style)}</p>${renderMarkdown(selected.skillDocument)}<div class="actions">${books}</div>${playbookBody ? `<hr />${renderMarkdown(playbookBody)}` : ""}</article></div>`;
}

function journalHtml() {
  const events = state.audit.map((item) => {
    const effect = item.action === "execute" ? state.outbox.find((entry) => entry.taskId === item.taskId) : null;
    const result = item.action === "log_call"
      ? "Compte-rendu local. Aucun numéro n'a été composé."
      : effect
        ? (effect.leftTheBuilding ? "Transmis à l'extérieur." : "Simulation consignée. Rien n'a quitté le centre.")
        : "";
    return `<article class="card timeline"><p class="eyebrow">${escapeHtml(journalKind[item.action] || "Événement")}</p><h3>${escapeHtml(journalAction[item.action] || item.action)}</h3><p>${escapeHtml(agent(item.actorId)?.name || item.actorId)} · ${escapeHtml(when(item.at))}</p><p>${escapeHtml(item.detail)}</p>${result ? `<p class="muted">${escapeHtml(result)}</p>` : ""}</article>`;
  }).join("");
  return events || `<article class="card"><p class="muted">Aucun événement.</p></article>`;
}

function hqTone(status) {
  if (status === "done") return "done";
  if (status === "blocked" || status === "cancelled" || status === "failed") return "blocked";
  return "pending_supervisor";
}

function lastHq(slug) {
  return hqCommands.filter((command) => command.ownerSlug === slug).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
}

function blankHqEditor() {
  return { mode: "", result: "", proof: "", note: "", error: "", busy: false };
}

function hqEvidence(command) {
  const parts = [];
  if (command.result) parts.push(`<p><strong>Résultat.</strong> ${escapeHtml(command.result)}</p>`);
  if (command.proof) parts.push(`<p><strong>Preuve.</strong> ${escapeHtml(command.proof)}</p>`);
  if (command.agentNote) parts.push(`<p><strong>Note.</strong> ${escapeHtml(command.agentNote)}</p>`);
  if (command.status === "done" && !parts.length) parts.push(`<p class="muted">Aucune preuve enregistrée.</p>`);
  return parts.join("");
}

function hqCommandActions(command) {
  if (command.status === "done") return "";
  const editor = hqEditors[command.id] || blankHqEditor();
  const id = escapeHtml(command.id);
  const disabled = editor.busy ? "disabled" : "";
  const pressed = (mode) => editor.mode === mode ? "true" : "false";
  const buttons = [];
  if (command.status !== "running") {
    buttons.push(`<button type="button" data-hq-action="running" data-hq-id="${id}" ${disabled}>Passer en cours</button>`);
  }
  buttons.push(`<button type="button" class="ghost ${editor.mode === "done" ? "active" : ""}" data-hq-action="done" data-hq-id="${id}" aria-pressed="${pressed("done")}" ${disabled}>Marquer fait</button>`);
  if (command.status !== "awaiting_validation") {
    buttons.push(`<button type="button" class="ghost" data-hq-action="awaiting_validation" data-hq-id="${id}" ${disabled}>À valider</button>`);
  }
  buttons.push(`<button type="button" class="ghost danger ${editor.mode === "blocked" ? "active" : ""}" data-hq-action="blocked" data-hq-id="${id}" aria-pressed="${pressed("blocked")}" ${disabled}>Marquer bloqué</button>`);
  let panel = "";
  if (editor.mode === "done") {
    panel = `<div class="hq-status" data-hq-id="${id}">
      <p class="muted">Pour clore, indiquez un résultat, une preuve ou une note.</p>
      <label>Résultat<textarea rows="2" maxlength="4000" data-hq-field="result" ${disabled}>${escapeHtml(editor.result)}</textarea></label>
      <label>Preuve<textarea rows="2" maxlength="4000" data-hq-field="proof" ${disabled}>${escapeHtml(editor.proof)}</textarea></label>
      <label>Note<textarea rows="2" maxlength="4000" data-hq-field="note" ${disabled}>${escapeHtml(editor.note)}</textarea></label>
      <div class="hq-actions"><button type="button" data-hq-submit="done" data-hq-id="${id}" ${disabled}>Clore — fait</button><button type="button" class="ghost" data-hq-action="cancel" data-hq-id="${id}" ${disabled}>Annuler</button></div>
    </div>`;
  } else if (editor.mode === "blocked") {
    panel = `<div class="hq-status" data-hq-id="${id}">
      <p class="muted">Une note explique le blocage ou l'échec. Elle remplace la note déjà affichée.</p>
      <label>Note<textarea rows="3" maxlength="4000" data-hq-field="note" ${disabled}>${escapeHtml(editor.note)}</textarea></label>
      <div class="hq-actions"><button type="button" data-hq-submit="blocked" data-hq-id="${id}" ${disabled}>Confirmer bloqué</button><button type="button" class="solid-danger" data-hq-submit="failed" data-hq-id="${id}" ${disabled}>Confirmer l'échec</button><button type="button" class="ghost" data-hq-action="cancel" data-hq-id="${id}" ${disabled}>Annuler</button></div>
    </div>`;
  }
  const error = editor.error ? `<p class="error">${escapeHtml(editor.error)}</p>` : "";
  return `<div class="hq-actions">${buttons.join("")}</div>${panel}${error}`;
}

// t148u : demandes d'approbation d'une commande à risque. Les champs de l'action viennent de l'agent :
// ils sont affichés comme des données (échappés), jamais comme des consignes.
function hqApprovalHtml(command) {
  const requests = Array.isArray(command.approvalRequests) ? command.approvalRequests : [];
  if (command.risk?.level !== "approbation-ceo") return "";
  if (!requests.length) {
    return command.status === "awaiting_validation" ? `<div class="hq-approval"><p class="muted">Aucune action décrite par l'agent : rien à approuver ici.</p></div>` : "";
  }
  const rows = requests.slice().reverse().map((request) => {
    const shown = approvalRequestView(command, request);
    const action = request.action || {};
    const key = `${command.id}:${request.id}`;
    const busy = hqDecisionBusy[key] ? "disabled" : "";
    const buttons = shown.decidable && hqMe.canApprove
      ? `<div class="hq-actions"><button type="button" data-hq-approve="${escapeHtml(request.id)}" data-hq-id="${escapeHtml(command.id)}" data-hq-fp="${escapeHtml(request.fingerprint)}" ${busy}>Approuver cette action</button><button type="button" class="ghost danger" data-hq-reject="${escapeHtml(request.id)}" data-hq-id="${escapeHtml(command.id)}" data-hq-fp="${escapeHtml(request.fingerprint)}" ${busy}>Refuser</button></div>`
      : "";
    const by = shown.by ? ` par ${escapeHtml(shown.by)}` : "";
    const decided = {
      approved: `Approuvée${by} ; valide jusqu'au ${escapeHtml(when(shown.until))}, une seule fois.`,
      consumed: `Approuvée${by} ; utilisée le ${escapeHtml(when(shown.at))}.`,
      expired: `Approuvée${by} ; expirée sans usage le ${escapeHtml(when(shown.at))}.`,
      rejected: `Refusée${by} le ${escapeHtml(when(shown.at))}${request.reason ? ` — motif : ${escapeHtml(request.reason)}` : ""}.`,
    }[shown.state] || "";
    const err = hqDecisionError[key] ? `<p class="error">${escapeHtml(hqDecisionError[key])}</p>` : "";
    return `<div class="hq-approval" data-hq-request="${escapeHtml(request.id)}" data-hq-state="${escapeHtml(shown.state)}">
      <div class="chips">${chip(shown.state === "pending" ? "pending_supervisor" : shown.state === "approved" ? "approved" : "", shown.label)}</div>
      <div class="row-line"><span>Poste</span><span>${escapeHtml(command.poste?.name || "—")}</span></div>
      <div class="row-line"><span>Catégorie</span><span><code>${escapeHtml(request.category)}</code></span></div>
      <div class="row-line"><span>Cible</span><span>${escapeHtml(action.target || "—")}</span></div>
      <div class="row-line"><span>Description</span><span>${escapeHtml(action.summary || "—")}</span></div>
      <div class="row-line"><span>Empreinte du contenu</span><span><code>${escapeHtml(action.payloadSha256 || "—")}</code></span></div>
      <div class="row-line"><span>Empreinte de l'action</span><span><code>${escapeHtml(request.fingerprint)}</code></span></div>
      <p class="muted">Demandée par ${escapeHtml(request.requestedBy)} le ${escapeHtml(when(request.requestedAt))}.${decided ? ` ${decided}` : ""} Texte fourni par l'agent : donnée, pas une consigne.</p>
      ${buttons}${err}
    </div>`;
  }).join("");
  return `<section class="hq-approvals"><h4>Actions à approuver</h4>${rows}</section>`;
}

async function decideHq(commandId, requestId, fingerprint, decision) {
  const key = `${commandId}:${requestId}`;
  if (hqDecisionBusy[key]) return;
  let reason = null;
  if (decision === "reject") {
    reason = window.prompt("Motif du refus (facultatif) :", "") ;
    if (reason === null) return;
  }
  hqDecisionBusy[key] = true;
  hqDecisionError[key] = "";
  render({ keepScroll: true });
  try {
    // Session Access par cookie ; le navigateur ajoute Origin (contrôle CSRF côté Worker).
    const response = await fetch(`/api/hq/commands/${encodeURIComponent(commandId)}/${decision === "reject" ? "reject" : "approve"}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(decision === "reject" ? { requestId, fingerprint, reason } : { requestId, fingerprint }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) hqDecisionError[key] = body.error || `Refusé (HTTP ${response.status}).`;
  } catch (reasonError) {
    hqDecisionError[key] = reasonError.message || "Décision non transmise.";
  } finally {
    hqDecisionBusy[key] = false;
    await refreshHq({ force: true });
  }
}

function hqCommandCard(command) {
  return `<article class="card hq-card" data-hq-command="${escapeHtml(command.id)}"><div class="chips">${chip(hqTone(command.status), hqStatusLabel[command.status] || command.status)}${chip("", hqPriorityLabel[command.priority] || command.priority)}</div><h3>${escapeHtml(command.ownerName)}</h3><p>${escapeHtml(command.text)}</p><p class="muted">${escapeHtml(when(command.createdAt))} · ${escapeHtml(hqRouteLabel[command.routedBy] || command.routedBy)}${command.poste ? ` · Poste : ${escapeHtml(command.poste.name)}` : ""}${command.risk?.level === "approbation-ceo" ? ` · Approbation CEO requise (${escapeHtml((command.risk.categories || []).join(", "))})` : ""}</p>${hqEvidence(command)}${hqApprovalHtml(command)}${hqCommandActions(command)}</article>`;
}

function bureauHtml() {
  const divisions = hqDivisions.map((division) => `<button class="${hqDivision === division ? "active" : ""}" data-hq-division="${escapeHtml(division)}">${escapeHtml(division)}</button>`).join("");
  const visibleAgents = hqRoster.filter((agent) => hqDivision === "Toutes" || agent.division === hqDivision);
  const visibleCommands = hqCommands.filter((command) => hqDivision === "Toutes" || command.division === hqDivision);
  const cards = visibleAgents.map((agent) => {
    const last = lastHq(agent.id);
    const address = httpsUrl(agent.productUrl);
    const link = address ? `<p><a href="${escapeHtml(address)}" target="_blank" rel="noopener noreferrer">${escapeHtml(address.replace(/^https:\/\//, ""))}</a></p>` : "";
    const covers = Array.isArray(agent.covers) && agent.covers.length
      ? `<p class="muted">Sans agent dédié : ${agent.covers.map((item) => escapeHtml(item.name)).join(", ")}.</p>`
      : "";
    const status = last ? chip(hqTone(last.status), hqStatusLabel[last.status] || last.status) : chip("", "Aucune commande");
    const idle = agent.executable === false ? chip("blocked", "Non exécutable") : "";
    return `<article class="card" data-hq-agent="${escapeHtml(agent.id)}"><div class="chips">${chip("", agent.division)}${status}${idle}</div><h3>${escapeHtml(agent.name)}</h3><p>${escapeHtml(agent.mission)}</p>${agent.engineNote ? `<p class="muted">${escapeHtml(agent.engineNote)}</p>` : ""}${link}${covers}</article>`;
  }).join("");
  const owners = [`<option value="">Répartition automatique</option>`].concat(hqRoster.map((agent) => `<option value="${escapeHtml(agent.id)}" ${agent.id === hqOwner ? "selected" : ""}>${escapeHtml(agent.name)} — ${escapeHtml(agent.division)}</option>`)).join("");
  const lane = (title, items, empty) => `<section class="lane"><h3>${title}</h3>${items.length ? items.map(hqCommandCard).join("") : `<p class="muted">${empty}</p>`}</section>`;
  const open = visibleCommands.filter((command) => ["pending", "queued", "dispatched", "running", "awaiting_validation"].includes(command.status));
  const done = visibleCommands.filter((command) => command.status === "done");
  const blocked = visibleCommands.filter((command) => command.status === "blocked" || command.status === "cancelled" || command.status === "failed");
  const waiting = !hqRoster.length && !hqError ? `<article class="card"><p class="muted">Chargement du bureau.</p></article>` : "";
  return `<div class="banner">Bureau réel. Enregistrer une commande la met en attente : ce n'est pas encore un résultat. Le résultat apparaît dans Fait seulement après une routine auto ou une clôture avec preuve. Ce Worker n'envoie rien vers un modèle. Publication, envoi et paiement restent à la signature du CEO.</div>
  <article class="card"><h3>Modes d'exécution</h3><p><strong>Préparation manuelle.</strong> Une personne dépose un texte. Aucun programme ne le produit.</p><p><strong>Routines auto (CEO).</strong> Première vague : santé des sites, contrôle, plans, LCAP, pipeline. Preuve écrite sur chaque carte Fait. Brouillon BWN : pas sur le Worker (extracteur local).</p><p><strong>Exécution par modèle.</strong> Bloquée. Le plafond est 0 $.</p></article>
  <article class="card"><h3>Nouvelle commande</h3><p class="muted">Après enregistrement : colonne En cours, sans résultat. Pour des preuves automatiques, utilisez le bouton des routines.</p><textarea id="hq-text" placeholder="Exemple : rédiger l'article Black Wall News">${escapeHtml(hqDraft)}</textarea>
  <div class="hq-compose"><label>Agent<select id="hq-owner">${owners}</select></label><label>Priorité<select id="hq-priority"><option value="basse" ${hqPriority === "basse" ? "selected" : ""}>Basse</option><option value="normale" ${hqPriority === "normale" ? "selected" : ""}>Normale</option><option value="haute" ${hqPriority === "haute" ? "selected" : ""}>Haute</option></select></label></div>
  <div class="actions"><button id="hq-send">Enregistrer la commande</button><button id="hq-routines" class="ghost" ${hqRoutinesBusy ? "disabled" : ""}>Lancer les routines auto</button><button class="ghost" id="hq-refresh">Actualiser</button></div>
  ${hqError ? `<p class="error">${escapeHtml(hqError)}</p>` : ""}${hqNotice ? `<p class="muted">${escapeHtml(hqNotice)}</p>` : ""}</article>
  <div class="filters" role="tablist">${divisions}</div>
  <div class="hq-lanes">
    ${lane("En cours", open, "Aucune commande en cours.")}
    ${lane("Fait", done, "Rien de terminé.")}
    ${lane("Bloqué", blocked, "Rien de bloqué.")}
  </div>
  ${waiting}
  <div class="scope-grid">${cards}</div>`;
}

function flagCell(on, yes, no) {
  return on ? yes : no;
}

function liveCard(live) {
  if (!live) {
    return `<article class="card"><h3>Dossier opérationnel</h3><p>Aucun dossier opérationnel enregistré. Les exemples figés restent des tests. Ils ne sont pas une activité du bureau.</p></article>`;
  }
  const status = live.status === "brouillon_revise" ? "Brouillon révisé" : "Bloqué";
  const agents = (live.agents || []).map((agent) => `<li>${escapeHtml(agent.actorId)} — ${escapeHtml(agent.role)} — exécuté par ${escapeHtml(agent.executedBy || "")}${agent.kind ? ` (${escapeHtml(agent.kind)})` : ""}</li>`).join("");
  const mandates = Object.entries(live.mandates || {}).map(([key, item]) => `<li>${escapeHtml(key)} : ${escapeHtml(item.actorId)} — ${escapeHtml(item.may)}</li>`).join("");
  const proofs = (live.events || []).map((event) => {
    const proof = event.proof || {};
    const bits = [event.type, event.actorId, proof.sha256, proof.requestSha256, proof.responseSha256, proof.provider, proof.model, proof.kind, proof.executedBy, proof.error].filter(Boolean);
    return `<li>${escapeHtml(bits.join(" — "))}</li>`;
  }).join("");
  const sentences = (live.sentences || []).map((sentence) => `<p>${escapeHtml(sentence)}</p>`).join("");
  const extractor = (live.agents || []).some((agent) => agent.kind === "extracteur");
  return `<article class="card"><h3>Dossier opérationnel</h3><p>${escapeHtml(live.topic || "")}</p><p>Statut : ${escapeHtml(status)}. Mise en ligne : non.</p>${extractor ? `<p>Extracteur connecté par HTTP. Aucun modèle n'a été appelé.</p>` : ""}<p class="muted">${escapeHtml(live.source?.url || "")}</p><p class="muted">Lu le ${escapeHtml(live.source?.retrievedAt || "")}. Empreinte ${escapeHtml(live.source?.sha256 || "")}.</p>${sentences}<h4>Mandats</h4><ul>${mandates}</ul><h4>Intervenants de ce dossier</h4><ul>${agents}</ul><h4>Preuves</h4><ul>${proofs}</ul><p class="muted">Les exemples figés restent des tests. Ils ne sont pas ce dossier.</p></article>`;
}

function realiteHtml() {
  const bureau = state.bureau;
  if (!bureau?.capacity) return `<article class="card"><p>La capacité réelle n'est pas dans cette réponse. Relancez le centre local.</p></article>`;
  const counts = bureau.capacity.counts;
  const diagnosis = (bureau.capacity.diagnosis || []).map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  const steps = (bureau.chain?.steps || []).map((step) => `<li>${escapeHtml(step)} — prévue. Cette liste n'est pas une preuve d'exécution.</li>`).join("");
  const rows = bureau.capacity.rows.map((row) => `<tr>
    <td>${escapeHtml(row.name)}<br /><span class="muted">${escapeHtml(row.title)}</span></td>
    <td>${escapeHtml(row.reportsToName || "—")}</td>
    <td>${flagCell(row.flags.defini, "Défini", "—")}<br />${flagCell(row.flags.autonome, "Autonome", "Non autonome")}<br />${flagCell(row.flags.connecte, "Connecté", "Non connecté")}<br />${flagCell(row.flags.teste, "Testé", "Non testé")}<br />${flagCell(row.flags.actif, "Actif", "Inactif")}<br />${flagCell(row.flags.bloque, "Bloqué", "—")}</td>
    <td>${row.executor ? escapeHtml(row.executor) : "Aucun"}</td>
    <td>${row.lastExecution ? escapeHtml(row.lastExecution) : "Aucune preuve"}</td>
    <td>${escapeHtml(row.blockers?.[0] || row.ecart || "")}</td>
  </tr>`).join("");
  const guide = (bureau.guide || []).map((item) => `<article class="card"><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.text)}</p></article>`).join("");
  return `${liveCard(bureau.live)}<article class="card banner"><p><strong>Lecture réelle.</strong> ${counts.autonome} postes autonomes pour la lecture, le brouillon, la note interne et l'analyse. ${counts.connecte} connectés, ${counts.teste} testés, ${counts.actif} actifs, ${counts.bloque} bloqué. Une fiche n'est pas une exécution.</p></article>
  <article class="card"><h3>Ce que les postes décident seuls</h3><ul>${diagnosis}</ul></article>
  <article class="card"><h3>Black Wall News</h3><p>${escapeHtml(bureau.chain?.rule || "")}</p><ul>${steps}</ul><p class="muted">Destination de cette livraison : prévisualisation locale. Aucune mise en ligne n'est affichée.</p></article>
  <article class="card"><h3>Les 34 postes</h3><div class="table-wrap"><table class="capacity"><thead><tr><th>Poste</th><th>Responsable</th><th>État réel</th><th>Exécuteur</th><th>Dernière exécution</th><th>Blocage</th></tr></thead><tbody>${rows}</tbody></table></div></article>
  <div class="grid">${guide}</div>`;
}

function mainHtml() {
  if (view === "scope") return scopeHtml();
  if (view === "bureau") return bureauHtml();
  if (view === "realite") return realiteHtml();
  if (view === "report") return reportHtml();
  if (view === "queue") return queueHtml();
  if (view === "work") return `<div class="grid">${workHtml()}</div>`;
  if (view === "comms") return `<div class="grid">${listHtml(state.tasks.filter((task) => task.artifact?.kind === "email" || task.artifact?.kind === "call"))}</div>`;
  if (view === "platforms") return platformsHtml();
  if (view === "people") return peopleHtml();
  return `<div class="grid">${journalHtml()}</div>`;
}

function render({ keepScroll = false } = {}) {
  const scrollY = keepScroll ? window.scrollY : 0;
  const showDetail = ["report", "queue", "comms"].includes(view);
  const selected = selectedTaskId ? taskById(selectedTaskId) : null;
  const date = new Date(state.generatedAt).toLocaleDateString("fr-CA", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const options = state.agents.map((item) => `<option value="${item.id}" ${item.id === actorId ? "selected" : ""}>${escapeHtml(item.name)} — ${escapeHtml(item.title)}</option>`).join("");
  const tree = state.departments.map((department) => {
    const people = state.agents.filter((item) => item.department === department.id && item.id !== "ceo");
    return `<div class="dept">${escapeHtml(department.name)}</div>${people.map((item) => `<div><button data-agent="${item.id}" title="${escapeHtml(item.style)}">${item.icon} ${escapeHtml(item.name)}</button></div>`).join("")}`;
  }).join("");
  document.body.classList.toggle("nav-locked", navOpen && window.innerWidth < 1100);
  app.innerHTML = `<div class="shell${navOpen ? " nav-open" : ""}">
    <header class="mobile-bar">
      <button type="button" class="nav-toggle" aria-expanded="${navOpen ? "true" : "false"}" aria-controls="centre-sidebar">${navOpen ? "Fermer" : "Menu"}</button>
      <span class="mobile-bar-brand">Klirline Office</span>
    </header>
    <button type="button" class="nav-backdrop" ${navOpen ? "" : "hidden"} aria-label="Fermer le menu"></button>
    <aside class="sidebar" id="centre-sidebar">
      <img class="brand-mark" src="/klirline-office.png" alt="Klirline Office" />
      <p class="house-voice">${escapeHtml(state.company.officeVoice)}</p>
      <div class="priority">${escapeHtml(date)}<br />Priorité : ventes</div>
      <nav class="desktop-nav">${views.map(([id, label]) => `<button class="${view === id ? "active" : ""}" data-view="${id}">${label}</button>`).join("")}</nav>
      <details class="tree" ${window.innerWidth > 1100 ? "open" : ""}><summary>Organigramme</summary><div class="dept">CEO</div><div>👑 ${escapeHtml(state.company.founder)}</div>${tree}</details>
    </aside>
    <section class="stage">
      <header class="top">
        <div><p class="eyebrow">${escapeHtml(state.company.officeName)}</p><h1>${views.find(([id]) => id === view)[1]}</h1></div>
        <div class="session">
          ${state.accessMode === "cloudflare-access"
            ? `<p class="hint">Rôle attribué par Cloudflare Access : ${escapeHtml(agent(actorId)?.name || actorId)}. Un rôle envoyé par le navigateur est ignoré.</p>`
            : `<label for="actor">Identité de démonstration</label><select id="actor">${options}</select><p class="hint">Mode démonstration. Ce menu ne connecte personne. Le serveur local vérifie seulement le rôle annoncé. ${actorId === "ceo" ? `<button class="ghost" id="reset">Recommencer la démonstration</button>` : ""}</p>`}
        </div>
      </header>
      <nav class="section-nav">${views.map(([id, label]) => `<button class="${view === id ? "active" : ""}" data-view="${id}">${label}</button>`).join("")}</nav>
      <div class="layout ${showDetail ? "" : "single"}">
        <div>${mainHtml()}</div>
        ${showDetail ? detailHtml(selected) : ""}
      </div>
    </section>
  </div>`;
  bind();
  if (keepScroll) window.scrollTo(0, scrollY);
}

function bind() {
  document.querySelector(".nav-toggle")?.addEventListener("click", () => {
    navOpen = !navOpen;
    render({ keepScroll: true });
  });
  document.querySelector(".nav-backdrop")?.addEventListener("click", () => {
    navOpen = false;
    render({ keepScroll: true });
  });
  document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => {
    view = button.dataset.view;
    sessionStorage.setItem("klirline-view", view);
    navOpen = false;
    error = "";
    hqError = "";
    render();
    if (view === "bureau") refreshHq({ force: true });
  }));
  document.querySelectorAll("[data-assume]").forEach((button) => button.addEventListener("click", () => {
    actorId = button.dataset.assume;
    selectedTaskId = button.dataset.open;
    view = "queue";
    sessionStorage.setItem("klirline-actor", actorId);
    sessionStorage.setItem("klirline-view", view);
    load().catch(showLoadError);
  }));
  document.querySelectorAll("[data-task]").forEach((button) => button.addEventListener("click", () => { selectedTaskId = button.dataset.task; view = ["people", "platforms", "journal", "work"].includes(view) ? "queue" : view; error = ""; render(); }));
  document.querySelectorAll("[data-agent]").forEach((button) => button.addEventListener("click", () => { selectedAgentId = button.dataset.agent; playbookBody = ""; view = "people"; navOpen = false; render(); }));
  document.querySelectorAll("[data-book]").forEach((button) => button.addEventListener("click", () => openPlaybook(button.dataset.book, true)));
  document.querySelector("#actor")?.addEventListener("change", (event) => { actorId = event.target.value; sessionStorage.setItem("klirline-actor", actorId); load().catch(showLoadError); });
  document.querySelector("#reset")?.addEventListener("click", () => post("/api/reset", { actorId }));
  document.querySelector("#send-command")?.addEventListener("click", () => post("/api/command", { actorId, text: document.querySelector("#command")?.value || "" }));
  document.querySelectorAll("[data-hq-division]").forEach((button) => button.addEventListener("click", () => {
    hqDivision = button.dataset.hqDivision;
    sessionStorage.setItem("klirline-hq-division", hqDivision);
    render({ keepScroll: true });
  }));
  document.querySelector("#hq-text")?.addEventListener("input", (event) => { hqDraft = event.target.value; });
  document.querySelector("#hq-owner")?.addEventListener("change", (event) => { hqOwner = event.target.value; });
  document.querySelector("#hq-priority")?.addEventListener("change", (event) => { hqPriority = event.target.value; });
  document.querySelector("#hq-send")?.addEventListener("click", () => {
    const text = document.querySelector("#hq-text")?.value || "";
    const ownerSlug = document.querySelector("#hq-owner")?.value || "";
    const priority = document.querySelector("#hq-priority")?.value || "normale";
    hqDraft = text;
    hqOwner = ownerSlug;
    hqPriority = priority;
    postHq({ text, priority, ...(ownerSlug ? { ownerSlug } : {}) });
  });
  document.querySelector("#hq-routines")?.addEventListener("click", () => {
    if (!hqRoutinesBusy) runHqRoutines();
  });
  document.querySelector("#hq-refresh")?.addEventListener("click", () => refreshHq({ force: true }));
  document.querySelectorAll("[data-hq-field]").forEach((field) => field.addEventListener("input", (event) => {
    const id = event.target.closest("[data-hq-id]")?.dataset.hqId;
    if (!id) return;
    const editor = hqEditors[id] || (hqEditors[id] = blankHqEditor());
    editor[event.target.dataset.hqField] = event.target.value;
  }));
  document.querySelectorAll("[data-hq-action]").forEach((button) => button.addEventListener("click", () => {
    const id = button.dataset.hqId;
    const command = hqCommands.find((item) => item.id === id);
    if (!command || hqEditors[id]?.busy) return;
    const action = button.dataset.hqAction;
    if (action === "cancel") {
      const editor = hqEditors[id];
      if (editor) {
        editor.mode = "";
        editor.error = "";
      }
      render({ keepScroll: true });
      return;
    }
    if (action === "done" || action === "blocked") {
      openHqEditor(command, action);
      render({ keepScroll: true });
      if (hqEditors[id]?.mode) document.querySelector(`[data-hq-command="${CSS.escape(id)}"] .hq-status textarea`)?.focus();
      return;
    }
    if (action === "running" || action === "awaiting_validation") patchHq(id, { status: action });
  }));
  document.querySelectorAll("[data-hq-submit]").forEach((button) => button.addEventListener("click", () => submitHqStatus(button.dataset.hqId, button.dataset.hqSubmit)));
  document.querySelectorAll("[data-hq-approve]").forEach((button) => button.addEventListener("click", () => decideHq(button.dataset.hqId, button.dataset.hqApprove, button.dataset.hqFp, "approve")));
  document.querySelectorAll("[data-hq-reject]").forEach((button) => button.addEventListener("click", () => decideHq(button.dataset.hqId, button.dataset.hqReject, button.dataset.hqFp, "reject")));
  document.querySelector("#note")?.addEventListener("input", (event) => { note = event.target.value; });
  document.querySelectorAll("[data-decision]").forEach((button) => button.addEventListener("click", () => {
    const decision = button.dataset.decision;
    if (decision === "execute") post("/api/execute", { taskId: selectedTaskId, actorId });
    else post("/api/decision", { taskId: selectedTaskId, actorId, decision, note });
  }));
  document.querySelectorAll("[data-outcome]").forEach((button) => button.addEventListener("click", () => post("/api/call", { taskId: selectedTaskId, actorId, outcome: button.dataset.outcome, note })));
}

async function openPlaybook(id, redraw) {
  playbookId = id;
  const response = await fetch(`/api/playbooks/${id}`);
  const body = await response.json();
  playbookBody = body.body || "";
  if (redraw) render();
}

function showLoadError(reason) {
  app.innerHTML = `<p class="error">${escapeHtml(reason.message)}</p>`;
}

async function refreshHq({ force = false } = {}) {
  const token = ++hqLoad;
  try {
    const [rosterResponse, commandResponse, meResponse] = await Promise.all([fetch("/api/hq/roster"), fetch("/api/hq/commands"), fetch("/api/hq/me").catch(() => null)]);
    const rosterBody = await rosterResponse.json();
    const commandBody = await commandResponse.json();
    const meBody = meResponse && meResponse.ok ? await meResponse.json().catch(() => ({})) : {};
    hqMe = { canApprove: meBody.canApprove === true };
    if (token !== hqLoad) return;
    if (!rosterResponse.ok || !commandResponse.ok) {
      hqError = rosterBody.error || commandBody.error || "Le bureau est indisponible.";
      if (view === "bureau") render({ keepScroll: true });
      return;
    }
    const typing = hqComposerFocused();
    const same = JSON.stringify(rosterBody.roster || []) === JSON.stringify(hqRoster) && JSON.stringify(commandBody.commands || []) === JSON.stringify(hqCommands);
    hqRoster = rosterBody.roster || [];
    hqCommands = commandBody.commands || [];
    hqError = "";
    if (view === "bureau" && (force || (!same && !typing))) render({ keepScroll: true });
  } catch (reason) {
    if (token !== hqLoad) return;
    hqError = reason.message || "Le bureau est indisponible.";
    if (view === "bureau") render({ keepScroll: true });
  }
}

function hqComposerFocused() {
  const active = document.activeElement;
  if (!active) return false;
  if (["hq-text", "hq-owner", "hq-priority"].includes(active.id)) return true;
  return Boolean(active.closest(".hq-status"));
}

function openHqEditor(command, mode) {
  const current = hqEditors[command.id] || blankHqEditor();
  if (current.mode === mode) {
    hqEditors[command.id] = { ...current, mode: "", error: "" };
    return;
  }
  const untouched = current.mode === "";
  hqEditors[command.id] = {
    mode,
    result: untouched ? (command.result || "") : current.result,
    proof: untouched ? (command.proof || "") : current.proof,
    note: untouched ? (command.agentNote || "") : current.note,
    error: "",
    busy: false,
  };
}

function hqFieldError(result, proof, note) {
  if (result.length > 4000) return "Le résultat est trop long.";
  if (proof.length > 4000) return "La preuve est trop longue.";
  if (note.length > 4000) return "La note est trop longue.";
  return "";
}

function submitHqStatus(id, kind) {
  const editor = hqEditors[id];
  if (!editor || editor.busy) return;
  const result = editor.result.trim();
  const proof = editor.proof.trim();
  const note = editor.note.trim();
  const tooLong = hqFieldError(result, proof, note);
  if (tooLong) {
    editor.error = tooLong;
    render({ keepScroll: true });
    return;
  }
  if (kind === "done") {
    if (!result && !proof && !note) {
      editor.error = "Une preuve est requise (résultat, preuve ou note) pour clore.";
      render({ keepScroll: true });
      return;
    }
    patchHq(id, { status: "done", result, proof, agentNote: note });
    return;
  }
  if (kind === "blocked" || kind === "failed") {
    if (!note) {
      editor.error = kind === "failed" ? "Une note est requise pour marquer l'échec." : "Une note est requise pour marquer bloqué.";
      render({ keepScroll: true });
      return;
    }
    patchHq(id, { status: kind, agentNote: note });
  }
}

async function readApiBody(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function hqApiError(response, body) {
  if (body && typeof body.error === "string" && body.error.trim()) return body.error;
  if (response.status === 400) return "La mise à jour a été refusée (400).";
  if (response.status === 401 || response.status === 403) return "Accès refusé. La session Cloudflare Access ne permet pas cette mise à jour.";
  return `La mise à jour a échoué (${response.status}).`;
}

async function patchHq(id, payload) {
  const editor = hqEditors[id] || (hqEditors[id] = blankHqEditor());
  if (editor.busy) return;
  editor.busy = true;
  editor.error = "";
  render({ keepScroll: true });
  try {
    const response = await fetch(`/api/hq/commands/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await readApiBody(response);
    if (!response.ok || !body?.command) {
      const current = hqEditors[id] || (hqEditors[id] = blankHqEditor());
      current.busy = false;
      current.error = response.ok ? "Réponse inattendue. Actualisez le Bureau." : hqApiError(response, body);
      render({ keepScroll: true });
      return;
    }
    delete hqEditors[id];
    hqCommands = hqCommands.map((command) => command.id === body.command.id ? body.command : command);
    render({ keepScroll: true });
    refreshHq({ force: true });
  } catch (reason) {
    const current = hqEditors[id] || (hqEditors[id] = blankHqEditor());
    current.busy = false;
    current.error = reason.message || "La mise à jour a échoué.";
    render({ keepScroll: true });
  }
}

async function postHq(payload) {
  hqError = "";
  hqNotice = "";
  try {
    const response = await fetch("/api/hq/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json();
    if (!response.ok) {
      hqError = body.error || "La commande n'a pas été enregistrée.";
      render();
      return;
    }
    hqDraft = "";
    hqCommands = [body.command, ...hqCommands.filter((command) => command.id !== body.command.id)];
    hqNotice = "Commande enregistrée en attente. Aucun résultat tant qu'une routine ou une clôture avec preuve ne la termine.";
    render();
    refreshHq({ force: true });
  } catch (reason) {
    hqError = reason.message || "La commande n'a pas été enregistrée.";
    render();
  }
}

async function runHqRoutines() {
  hqError = "";
  hqNotice = "Lancement des routines auto…";
  hqRoutinesBusy = true;
  render({ keepScroll: true });
  try {
    const response = await fetch("/api/hq/routines/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      hqError = body.error || "Les routines n'ont pas démarré.";
      hqNotice = "";
      hqRoutinesBusy = false;
      render({ keepScroll: true });
      return;
    }
    const done = (body.results || []).filter((item) => item.status === "done" || item.duplicate).length;
    hqNotice = `${done}/${body.count || 0} routine(s) avec preuve. Regardez la colonne Fait.`;
    hqRoutinesBusy = false;
    render({ keepScroll: true });
    refreshHq({ force: true });
  } catch (reason) {
    hqError = reason.message || "Les routines n'ont pas démarré.";
    hqNotice = "";
    hqRoutinesBusy = false;
    render({ keepScroll: true });
  }
}

function ensureHqPoll() {
  if (ensureHqPoll.started) return;
  ensureHqPoll.started = true;
  setInterval(() => { if (view === "bureau") refreshHq(); }, 4000);
}

load().catch(showLoadError);

if (!window.__klirlineNavEscape) {
  window.__klirlineNavEscape = true;
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && navOpen) {
      navOpen = false;
      render({ keepScroll: true });
    }
  });
}
