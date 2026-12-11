// Capacité réelle des 34 postes et parcours Black Wall News en prévisualisation locale.
// Panne, doublon, refus d'autorisation, arrêt et reprise. Aucun réseau, aucun secret, aucune publication.
import { decideApprove, decideAuthorize } from "../src/hq/authorize.js";
import { capacityReport } from "../src/hq/capacity.js";
import { bureauReport } from "../src/hq/bureau.js";
import { createDesk, openMission, addFile, requestAgent, handoff, depend } from "../src/hq/desk.js";
import { createRegister, suggest, adopt, linkTask, revise } from "../src/hq/decisions.js";
import { createAutonomy, grant, grantOffice, officeMay, revoke, halt, resume } from "../src/hq/autonomy.js";
import { createChain, openEdition, prove, publishPreview, verifyPreview, displayStatus, previewUrl, PREVIEW_PREFIX } from "../src/hq/bwn-chain.js";
import { present } from "../src/present.js";
import { seedWorld } from "../src/seed.js";

const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const NOW = new Date("2026-12-08T15:00:00.000Z");
const CEO = { now: NOW, actorId: "ceo", human: true, email: "ceo@example.test" };
const TITLE = "Essai de prévisualisation BWN";
const BODY = "Texte de test, assez long pour une empreinte, qui ne quitte pas cette machine.";
const SOURCES = ["note interne du 8 décembre 2026"];

function command(id = "cmd-bwn-test") {
  return { id, status: "dispatched", approvals: [], risk: { actions: ["publish"], categories: ["publication"] } };
}

function article(chain = createChain()) {
  const opened = openEdition(chain, { title: TITLE, body: BODY, sources: SOURCES }, NOW);
  return { chain, edition: opened.edition, duplicate: opened.duplicate };
}

function ready(edition) {
  prove(edition, "veille", { note: "une source interne" }, "bwn-redaction", NOW);
  prove(edition, "selection", { note: "sujet retenu" }, "bwn-redaction", NOW);
  prove(edition, "verification", { sourced: true, note: "source tenue" }, "bwn-redaction", NOW);
  prove(edition, "redaction", { note: "brouillon" }, "bwn-redaction", NOW);
  prove(edition, "revision", { note: "relu" }, "bwn-redaction", NOW);
}

test("C1", "33 postes sont autonomes sur les actes sûrs ; aucun n'est connecté, testé ou actif", () => {
  const report = capacityReport();
  assert(report.count === 34 && report.matchesExpected, `compte ${report.count}`);
  assert(report.counts.defini === 34 && report.counts.autonome === 33 && report.counts.connecte === 0 && report.counts.teste === 0 && report.counts.actif === 0 && report.counts.bloque === 1, JSON.stringify(report.counts));
  assert(report.rows.every((row) => row.flags.defini), "une fiche n'est plus définie");
  assert(report.rows.filter((row) => row.id !== "ceo").every((row) => row.flags.autonome && row.executor === "tour-de-poste" && row.lastExecution && row.autonomy.actions.includes("read") && row.autonomy.actions.includes("analyze") && !row.autonomy.actions.includes("publish")), "un poste sûr peut publier");
  const ceo = report.rows.find((row) => row.id === "ceo");
  assert(ceo.flags.autonome === false && ceo.executor === null && ceo.reportsTo === null && ceo.blockers.some((item) => item.includes("Humain")), "le CEO n'est pas décrit comme un exécuteur");
  assert(report.hqRoster.length === 15 && report.hqRoster.every((item) => item.flags.autonome && item.flags.connecte === false), "le roster HQ est pris pour des connexions");
  const registry = grantOffice(createAutonomy(), report.rows);
  assert(officeMay(registry, "content", "draft") && officeMay(registry, "security-director", "analyze") && !officeMay(registry, "ceo", "read") && !officeMay(registry, "content", "publish"), "l'autonomie dépasse les actes sûrs");
  halt(registry, { authorId: "ceo", reason: "pause" }, NOW);
  assert(officeMay(registry, "content", "draft") === false, "l'arrêt laisse décider");
  const bwn = report.postes.find((poste) => poste.id === "redaction-publication");
  assert(bwn.tasks.filter((task) => task.risk === "approbation-ceo").every((task) => task.active === false), "une tâche CEO est armée sans signature");
  assert(report.diagnosis.length >= 5, "diagnostic vide");
});

test("C2", "Le bootstrap n'affiche pas un article publié", () => {
  const view = present({ ...seedWorld(), tasks: [], audit: [], outbox: [], calls: [] }, "ceo", []);
  assert(view.bureau.capacity.count === 34, "capacité absente du bootstrap");
  assert(view.bureau.chain.published === false && view.bureau.chain.destination === "preview", "la chaîne est marquée publiée");
  assert(view.bureau.guide.some((item) => item.id === "decider"), "guide absent");
  assert(!JSON.stringify(view.bureau.chain).includes("publié"), "le mot publié est dans l'état de la chaîne");
});

test("C3", "Parcours complet jusqu'à la prévisualisation vérifiée, sans publication", () => {
  const { edition } = article();
  ready(edition);
  let current = command();
  const action = { target: previewUrl(edition.id), summary: `Prévisualisation de test : ${edition.title}`, payloadSha256: edition.contentHash };
  const approved = decideApprove(current, { category: "publish", action }, CEO);
  assert(approved.http === 201, approved.body?.error || "approbation refusée");
  current = approved.command;
  const published = publishPreview(edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  assert(published.authorized === true && published.previewUrl.startsWith(PREVIEW_PREFIX), published.previewUrl || "pas d'URL");
  assert(edition.published === false && !published.previewUrl.includes("blackwallnews.com"), "publication réelle");
  current = published.decision.command;
  assert(current.approvals[0].consumedAt, "l'approbation n'est pas consommée");
  const checked = verifyPreview(edition, { url: published.previewUrl, contentHash: edition.contentHash, actorId: "bwn-redaction" }, NOW);
  assert(checked.verified === true && edition.published === false, "URL non vérifiée");
  prove(edition, "bilan", { note: "prévisualisation tenue" }, "office-klirline", NOW);
  assert(displayStatus(edition) === "previsualisation_verifiee", displayStatus(edition));
  assert(edition.status === "bilan" && edition.published === false, "bilan présenté comme publication");
});

test("C4", "Panne puis reprise : l'étape en échec bloque la suite, la reprise ne duplique pas les preuves", () => {
  const { edition } = article();
  prove(edition, "veille", { note: "source" }, "bwn-redaction", NOW);
  prove(edition, "selection", { outcome: "echec", note: "sujet trop faible" }, "bwn-redaction", NOW);
  let blocked = false;
  try { prove(edition, "verification", { sourced: true }, "bwn-redaction", NOW); } catch (error) { blocked = error.status === 409; }
  assert(blocked && edition.blocked === "selection", "la panne n'arrête pas la chaîne");
  prove(edition, "selection", { note: "sujet repris" }, "bwn-redaction", NOW);
  assert(edition.steps.veille.outcome === "prouve" && edition.steps.selection.outcome === "prouve", "la reprise a refait ou perdu la veille");
  const again = prove(edition, "veille", { note: "source" }, "bwn-redaction", NOW);
  assert(again.duplicate === true, "la veille déjà prouvée est rejouée");
});

test("C5", "Doublon d'article et seconde prévisualisation : une seule URL", () => {
  const chain = createChain();
  const first = openEdition(chain, { title: TITLE, body: BODY, sources: SOURCES }, NOW);
  const second = openEdition(chain, { title: TITLE, body: BODY, sources: SOURCES }, NOW);
  assert(second.duplicate === true && second.edition === first.edition && chain.editions.length === 1, "deux éditions pour le même titre");
  ready(first.edition);
  let current = command("cmd-bwn-dup");
  current = decideApprove(current, { category: "publish", action: { target: previewUrl(first.edition.id), summary: `Prévisualisation de test : ${TITLE}`, payloadSha256: first.edition.contentHash } }, CEO).command;
  const once = publishPreview(first.edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  const twice = publishPreview(first.edition, once.decision.command, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  assert(twice.duplicate === true && twice.previewUrl === once.previewUrl && first.edition.published === false, "une seconde URL est émise");
});

test("C6", "Refus d'autorisation : pas d'URL, approbation non consommée, puis accord exact", () => {
  const { edition } = article();
  ready(edition);
  let current = command("cmd-bwn-refus");
  const refused = publishPreview(edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  assert(refused.authorized === false && refused.previewUrl === null && edition.published === false, "une URL part sans accord");
  const wrong = decideApprove(current, { category: "publish", action: { target: previewUrl(edition.id), summary: "autre texte", payloadSha256: edition.contentHash } }, CEO);
  const mismatch = publishPreview(edition, wrong.command, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  assert(mismatch.authorized === false && wrong.command.approvals[0].consumedAt == null, "un mauvais accord est consommé ou accepté");
  current = decideApprove(command("cmd-bwn-accord"), { category: "publish", action: { target: previewUrl(edition.id), summary: `Prévisualisation de test : ${TITLE}`, payloadSha256: edition.contentHash } }, CEO).command;
  const accepted = publishPreview(edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  assert(accepted.authorized === true && accepted.previewUrl === previewUrl(edition.id) && edition.published === false, "l'accord exact ne donne pas la prévisualisation");
});

test("C7", "Reprise après consommation : la même approbation ne produit pas une seconde URL", () => {
  const { edition } = article();
  ready(edition);
  let current = command("cmd-bwn-reprise");
  current = decideApprove(current, { category: "publish", action: { target: previewUrl(edition.id), summary: `Prévisualisation de test : ${TITLE}`, payloadSha256: edition.contentHash } }, CEO).command;
  const once = publishPreview(edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  const replay = { ...edition, steps: { ...edition.steps }, published: false };
  delete replay.steps.publication;
  const again = publishPreview(replay, once.decision.command, { actorId: "bwn-redaction", now: NOW, credentialOk: true });
  assert(again.authorized === false && again.previewUrl === null && replay.published === false, "l'approbation consommée est rejouée");
  const direct = decideAuthorize(once.decision.command, { attemptId: "replay", category: "publish", action: { target: previewUrl(edition.id), summary: `Prévisualisation de test : ${TITLE}`, payloadSha256: edition.contentHash } }, { now: NOW, actorId: "bwn-redaction" }, true);
  assert(direct.body.authorized === false, "decideAuthorize accepte un second usage");
});

test("C8", "Arrêt global avant l'autorisation, reprise sans doublon", () => {
  const { edition } = article();
  ready(edition);
  const registry = createAutonomy();
  halt(registry, { authorId: "ceo", reason: "pause de revue" }, NOW);
  let current = command("cmd-bwn-arret");
  current = decideApprove(current, { category: "publish", action: { target: previewUrl(edition.id), summary: `Prévisualisation de test : ${TITLE}`, payloadSha256: edition.contentHash } }, CEO).command;
  const stopped = publishPreview(edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true, registry });
  assert(stopped.authorized === false && current.approvals[0].consumedAt == null && edition.published === false, "l'arrêt laisse partir l'autorisation");
  resume(registry, { authorId: "ceo" }, NOW);
  const continued = publishPreview(edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true, registry });
  assert(continued.authorized === true && continued.previewUrl === previewUrl(edition.id), "la reprise ne retrouve pas l'accord encore vivant");
  const host = verifyPreview(edition, { url: "https://blackwallnews.com/essai", contentHash: edition.contentHash, actorId: "bwn-redaction" }, NOW);
  assert(host.verified === false && edition.published === false && displayStatus(edition) === "bloque", "un hôte réel est accepté");
});

test("C9", "Une politique d'autonomie ne peut pas publier ; le quota et la révocation tiennent", () => {
  const registry = createAutonomy();
  let refused = false;
  try { grant(registry, { id: "pub", agentId: "bwn-redaction", actions: ["publish"], quota: 1 }, NOW); } catch (error) { refused = error.status === 403; }
  assert(refused, "une politique accorde la publication");
  grant(registry, { id: "prep", agentId: "bwn-redaction", actions: ["draft"], quota: 1 }, NOW);
  const { edition } = article();
  ready(edition);
  let current = command("cmd-bwn-quota");
  current = decideApprove(current, { category: "publish", action: { target: previewUrl(edition.id), summary: `Prévisualisation de test : ${TITLE}`, payloadSha256: edition.contentHash } }, CEO).command;
  const first = publishPreview(edition, current, { actorId: "bwn-redaction", now: NOW, credentialOk: true, registry, policyId: "prep" });
  assert(first.authorized === true && registry.policies[0].used === 1, "le quota n'est pas compté");
  const other = openEdition(createChain(), { title: "Second essai de prévisualisation", body: BODY, sources: SOURCES }, NOW).edition;
  ready(other);
  const secondCommand = decideApprove(command("cmd-bwn-quota-2"), { category: "publish", action: { target: previewUrl(other.id), summary: `Prévisualisation de test : ${other.title}`, payloadSha256: other.contentHash } }, CEO).command;
  const limited = publishPreview(other, secondCommand, { actorId: "bwn-redaction", now: NOW, credentialOk: true, registry, policyId: "prep" });
  assert(limited.authorized === false && secondCommand.approvals[0].consumedAt == null && other.published === false, "le quota dépassé autorise quand même");
  revoke(registry, { id: "prep", authorId: "ceo" }, NOW);
  assert(registry.policies[0].revokedAt, "la révocation n'est pas enregistrée");
});

test("C10", "Suggestion, décision CEO, révision, dossier et boucle de délégation", () => {
  const register = createRegister();
  const suggestion = suggest(register, { agentId: "bwn-redaction", scope: "publication", statement: "Prévisualiser l'essai, ne pas publier." }, NOW);
  assert(suggestion.official === false && register.decisions.length === 0, "une suggestion devient une décision");
  let denied = false;
  try { adopt(register, { suggestionId: suggestion.id, authorId: "bwn-redaction", authority: "agent", scope: "publication" }, NOW); } catch (error) { denied = error.status === 403; }
  assert(denied, "un agent adopte une publication");
  const decision = adopt(register, { suggestionId: suggestion.id, authorId: "ceo", authority: "ceo", scope: "publication" }, NOW);
  linkTask(register, { decisionId: decision.id, taskId: "bwn-brouillon" });
  revise(register, { decisionId: decision.id, authorId: "ceo", authority: "ceo", statement: "Garder la prévisualisation locale seulement." }, NOW);
  assert(decision.version === 2 && register.links[0].reevaluate === true, "la révision ne rouvre pas la tâche");
  const desk = createDesk();
  const mission = openMission(desk, { id: "m-bwn", title: TITLE, ownerId: "bwn-redaction" }, NOW);
  const file = addFile(desk, { missionId: mission.mission.id, name: "brouillon.md", authorId: "bwn-redaction", contentHash: article().edition.contentHash }, NOW);
  requestAgent(desk, { fromId: "bwn-redaction", toId: "black-wall-news", missionId: "m-bwn", ask: "Relire le brouillon." }, NOW);
  handoff(desk, { fromId: "bwn-redaction", toId: "black-wall-news", missionId: "m-bwn", contentHash: file.contentHash }, NOW);
  assert(desk.notifications.length === 2, "les agents concernés ne sont pas prévenus");
  depend(desk, { fromId: "bwn-redaction", toId: "black-wall-news", missionId: "m-bwn" });
  let loop = false;
  try { depend(desk, { fromId: "black-wall-news", toId: "bwn-redaction", missionId: "m-bwn" }); } catch (error) { loop = error.status === 409; }
  assert(loop, "une boucle de délégation passe");
  assert(bureauReport().chain.published === false, "le rapport de bureau publie");
});

const only = new Set(process.argv.slice(2));
let failed = 0;
for (const item of tests) {
  if (only.size && !only.has(item.id)) continue;
  try {
    item.fn();
    console.log(`PASS ${item.id} ${item.name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${item.id} ${item.name}`);
    console.error(error.stack || error.message);
  }
}
if (failed) process.exit(1);
console.log(`OK — ${only.size ? only.size : tests.length} contrôles du bureau`);
