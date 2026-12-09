// Brouillon sourcé consultable, puis entreprise fictive isolée.
// Aucun réseau, aucun secret, aucune mise en ligne. Les extraits sont figés dans le module.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COMPANIES } from "../src/hq/companies.js";
import { PACKETS, createOffice, openResearch, addClaim, runPacket, consult, renderDraft } from "../src/hq/sourced-draft.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tests = [];
const test = (id, name, fn) => tests.push({ id, name, fn });
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const NOW = new Date("2026-12-08T18:00:00.000Z");

test("D1", "Klirline : recherche, rédaction, révision, brouillon consultable, sans mise en ligne", () => {
  const office = createOffice();
  const draft = runPacket(office, PACKETS.klirline, { research: "analytics", draft: "content", review: "chief-of-staff" }, NOW);
  assert(draft.status === "brouillon_consulte" && draft.published === false, draft.status);
  assert(draft.url.startsWith("http://127.0.0.1/brouillon/klirline/") && !draft.url.includes("blackwallnews.com"), draft.url);
  assert(draft.claims.length === 7, `affirmations ${draft.claims.length}`);
  const seen = consult(office, { companyId: "klirline", actorId: "ceo", draftId: draft.id });
  assert(seen.published === false && seen.title.includes("6,4"), "le dirigeant ne peut pas lire le brouillon");
  const file = path.join(root, "knowledge/brouillons/bwn-epa-novembre-2026.md");
  assert(fs.readFileSync(file, "utf8") === renderDraft(draft), "le fichier consultable ne correspond pas au brouillon révisé");
});

test("D2", "Une affirmation absente de la source est refusée avant le brouillon", () => {
  const office = createOffice();
  const opened = openResearch(office, { companyId: "klirline", actorId: "analytics", topic: PACKETS.klirline.topic, source: PACKETS.klirline.source }, NOW);
  let refused = false;
  try {
    addClaim(office, { companyId: "klirline", actorId: "analytics", researchId: opened.research.id, fragment: "tombera à 5 %", sentence: "Le taux tombera à 5 % l'an prochain, sans source." });
  } catch (error) {
    refused = error.status === 400;
  }
  assert(refused && office.drafts.length === 0, "une prévision sans source est entrée dans le brouillon");
});

test("D3", "Atelier Nord a sa propre note, et ne lit pas le brouillon Klirline", () => {
  const office = createOffice();
  const klirline = runPacket(office, PACKETS.klirline, { research: "analytics", draft: "content", review: "chief-of-staff" }, NOW);
  const nord = runPacket(office, PACKETS["atelier-nord"], { research: "recherche", draft: "redaction", review: "dirigeant" }, NOW);
  assert(nord.companyId === "atelier-nord" && nord.published === false && nord.source.url.includes("atelier-nord.example"), "la note fictive n'est pas isolée");
  assert(COMPANIES["atelier-nord"].readers.includes("dirigeant") && !COMPANIES.klirline.readers.includes("dirigeant"), "les lecteurs sont partagés");
  let hidden = false;
  try { consult(office, { companyId: "klirline", actorId: "dirigeant", draftId: klirline.id }); } catch (error) { hidden = error.status === 404; }
  assert(hidden, "Atelier Nord lit le brouillon Klirline");
  let reverse = false;
  try { consult(office, { companyId: "atelier-nord", actorId: "ceo", draftId: nord.id }); } catch (error) { reverse = error.status === 404; }
  assert(reverse, "Klirline lit la note d'Atelier Nord");
  const own = consult(office, { companyId: "atelier-nord", actorId: "dirigeant", draftId: nord.id });
  assert(own.published === false && own.sentences[0].includes("3 établis"), "le dirigeant d'Atelier Nord ne lit pas sa note");
});

test("D4", "Un chercheur Klirline ne dépose pas une source d'un autre hôte", () => {
  const office = createOffice();
  let refused = false;
  try {
    openResearch(office, {
      companyId: "klirline",
      actorId: "analytics",
      topic: "Source hors périmètre",
      source: { id: "x", url: "https://blackwallnews.com/article", title: "hors périmètre", retrievedAt: "2026-12-08", text: "texte assez long pour un extrait refusé" },
    }, NOW);
  } catch (error) {
    refused = error.status === 403;
  }
  assert(refused, "un hôte étranger est accepté");
});

let failed = 0;
for (const item of tests) {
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
console.log("OK — brouillon sourcé et entreprise isolée");
