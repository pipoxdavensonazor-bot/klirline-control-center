// Jeu de test figé. La chaîne opérationnelle ne le relit pas et ne le présente pas comme une activité.
// Aucune mise en ligne. Le texte du brouillon est produit ici, pas par un modèle.
// Les extraits StatCan ont été lus le 2026-12-08. Ils ne sont pas regénérés au runtime.
import { companyById } from "./companies.js";

export const RETRIEVED_AT = "2026-12-08";
export const STATCAN_URL = "https://www150.statcan.gc.ca/n1/daily-quotidien/261204/dq261204a-eng.htm";

const STATCAN_TEXT = [
  "Released: 2026-12-04",
  "The unemployment rate fell 0.3 percentage points to 6.4% in November, as employment edged up (+24,000; +0.1%) and fewer people searched for work.",
  "Employment edged up in November (+24,000; +0.1%) and the employment rate was unchanged at 60.5%.",
  "Employment edged up in Quebec (+16,000; +0.3%).",
  "Employment level — Que. 4,563,000 0.3%",
  "Unemployment rate — Que. 5.3% November 2026 -0.4 pts",
  "Employment in construction rose by 17,000 (+1.0%) in November.",
  "Average hourly wages among employees rose 2.4% (+$0.88 to $37.88) on a year-over-year basis in November.",
].join("\n");

const ATELIER_TEXT = "Note interne fictive. L'atelier compte 3 établis. Ceci n'est pas une statistique publique.";

export const PACKETS = Object.freeze({
  klirline: Object.freeze({
    companyId: "klirline",
    topic: "Emploi au Canada, novembre 2026",
    title: "L'emploi au Canada en novembre 2026 : le taux de chômage s'établit à 6,4 %",
    source: Object.freeze({
      id: "statcan-daily-261204",
      url: STATCAN_URL,
      title: "The Daily — Labour Force Survey, November 2026",
      retrievedAt: RETRIEVED_AT,
      text: STATCAN_TEXT,
    }),
    claims: Object.freeze([
      Object.freeze({ fragment: "Released: 2026-12-04", sentence: "Statistique Canada a publié ces chiffres le 2026-12-04 (Released: 2026-12-04)." }),
      Object.freeze({ fragment: "fell 0.3 percentage points to 6.4%", sentence: "Le taux de chômage au Canada a baissé de 0,3 point, à 6,4 % (fell 0.3 percentage points to 6.4%)." }),
      Object.freeze({ fragment: "employment rate was unchanged at 60.5%", sentence: "L'emploi a augmenté de 24 000 et le taux d'emploi est resté à 60,5 % (employment rate was unchanged at 60.5%)." }),
      Object.freeze({ fragment: "Employment edged up in Quebec (+16,000; +0.3%)", sentence: "Au Québec, l'emploi a augmenté de 16 000 (Employment edged up in Quebec (+16,000; +0.3%))." }),
      Object.freeze({ fragment: "Unemployment rate — Que. 5.3%", sentence: "Le taux de chômage du Québec s'établit à 5,3 % (Unemployment rate — Que. 5.3%)." }),
      Object.freeze({ fragment: "Employment in construction rose by 17,000 (+1.0%)", sentence: "La construction a gagné 17 000 emplois (Employment in construction rose by 17,000 (+1.0%))." }),
      Object.freeze({ fragment: "rose 2.4% (+$0.88 to $37.88)", sentence: "Le salaire horaire moyen a augmenté de 2,4 %, à 37,88 $ (rose 2.4% (+$0.88 to $37.88))." }),
    ]),
  }),
  "atelier-nord": Object.freeze({
    companyId: "atelier-nord",
    topic: "Établis de l'atelier",
    title: "Note interne fictive — établis",
    source: Object.freeze({
      id: "atelier-etablis",
      url: "https://notes.atelier-nord.example/etablis",
      title: "Note interne fictive",
      retrievedAt: RETRIEVED_AT,
      text: ATELIER_TEXT,
    }),
    claims: Object.freeze([
      Object.freeze({ fragment: "L'atelier compte 3 établis", sentence: "Note fictive, non publique : L'atelier compte 3 établis." }),
    ]),
  }),
});

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function norm(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export function createOffice() {
  return { research: [], drafts: [] };
}

function gate(companyId, actorId, role) {
  const company = companyById(companyId);
  if (!company) fail(404, "Entreprise inconnue.");
  if (!company[role].includes(actorId)) fail(403, "Cet acteur n'a pas ce droit dans cette entreprise.");
  return company;
}

export function openResearch(office, { companyId, actorId, topic, source }, now = new Date()) {
  const company = gate(companyId, actorId, "researchers");
  const title = String(topic || "").trim();
  if (title.length < 8) fail(400, "Sujet de recherche trop court.");
  if (!source?.id || !source.url || !source.title || !source.text || !source.retrievedAt) fail(400, "Source incomplète.");
  if (!company.sourceHosts.includes(hostOf(source.url))) fail(403, "Hôte de source refusé pour cette entreprise.");
  const existing = office.research.find((item) => item.companyId === companyId && item.topic === title);
  if (existing) return { research: existing, duplicate: true };
  const research = {
    id: `rec-${companyId}-${office.research.length + 1}`,
    companyId,
    topic: title,
    actorId,
    source: { id: source.id, url: source.url, title: source.title, retrievedAt: source.retrievedAt, text: source.text },
    claims: [],
    at: now.toISOString(),
  };
  office.research.push(research);
  return { research, duplicate: false };
}

export function addClaim(office, { companyId, actorId, researchId, fragment, sentence }) {
  gate(companyId, actorId, "researchers");
  const research = office.research.find((item) => item.id === researchId && item.companyId === companyId);
  if (!research) fail(404, "Recherche introuvable dans cette entreprise.");
  const piece = norm(fragment);
  const line = String(sentence || "").trim();
  if (piece.length < 8 || line.length < 20) fail(400, "Affirmation trop courte.");
  if (!norm(research.source.text).includes(piece)) fail(400, "Fragment absent de la source déposée.");
  if (!norm(line).includes(piece)) fail(400, "La phrase ne contient pas le fragment cité.");
  const claim = { id: `c-${research.claims.length + 1}`, fragment: piece, sentence: line, sourceId: research.source.id };
  research.claims.push(claim);
  return claim;
}

export function writeDraft(office, { companyId, actorId, researchId, title }, now = new Date()) {
  gate(companyId, actorId, "drafters");
  const research = office.research.find((item) => item.id === researchId && item.companyId === companyId);
  if (!research) fail(404, "Recherche introuvable dans cette entreprise.");
  if (!research.claims.length) fail(409, "Brouillon refusé : aucune affirmation sourcée.");
  const existing = office.drafts.find((item) => item.researchId === researchId);
  if (existing) return { draft: existing, duplicate: true };
  const draft = {
    id: `dr-${companyId}-${office.drafts.length + 1}`,
    companyId,
    researchId,
    title: String(title || research.topic).trim(),
    sentences: research.claims.map((claim) => claim.sentence),
    claims: research.claims.map((claim) => ({ ...claim })),
    source: { ...research.source },
    status: "brouillon",
    published: false,
    url: `http://127.0.0.1/brouillon/${companyId}/${research.id}`,
    revisedAt: null,
    at: now.toISOString(),
  };
  if (draft.url.includes("blackwallnews.com")) fail(409, "URL de mise en ligne refusée.");
  office.drafts.push(draft);
  return { draft, duplicate: false };
}

export function revise(office, { companyId, actorId, draftId }, now = new Date()) {
  gate(companyId, actorId, "reviewers");
  const draft = office.drafts.find((item) => item.id === draftId && item.companyId === companyId);
  if (!draft) fail(404, "Brouillon introuvable dans cette entreprise.");
  if (draft.status === "brouillon_consulte") return { draft, duplicate: true };
  for (const claim of draft.claims) {
    if (!norm(draft.source.text).includes(claim.fragment)) fail(409, "Révision refusée : fragment absent de la source.");
    if (!draft.sentences.some((sentence) => norm(sentence).includes(claim.fragment))) fail(409, "Révision refusée : phrase non sourcée.");
  }
  draft.status = "brouillon_consulte";
  draft.published = false;
  draft.revisedAt = now.toISOString();
  draft.reviewerId = actorId;
  return { draft, duplicate: false };
}

export function consult(office, { companyId, actorId, draftId }) {
  const company = companyById(companyId);
  if (!company) fail(404, "Entreprise inconnue.");
  const draft = office.drafts.find((item) => item.id === draftId);
  const member = ["readers", "researchers", "drafters", "reviewers"].some((role) => company[role].includes(actorId));
  if (!draft || draft.companyId !== companyId || !member) fail(404, "Brouillon introuvable.");
  if (!company.readers.includes(actorId)) fail(403, "Lecture refusée pour cet acteur.");
  if (draft.status !== "brouillon_consulte") fail(409, "Le brouillon n'est pas encore révisé.");
  return { ...draft, published: false };
}

export function runPacket(office, packet, actors, now = new Date()) {
  const opened = openResearch(office, { companyId: packet.companyId, actorId: actors.research, topic: packet.topic, source: packet.source }, now);
  for (const claim of packet.claims) addClaim(office, { companyId: packet.companyId, actorId: actors.research, researchId: opened.research.id, ...claim });
  const written = writeDraft(office, { companyId: packet.companyId, actorId: actors.draft, researchId: opened.research.id, title: packet.title }, now);
  const reviewed = revise(office, { companyId: packet.companyId, actorId: actors.review, draftId: written.draft.id }, now);
  return reviewed.draft;
}

export function renderDraft(draft) {
  const company = companyById(draft.companyId);
  const preuves = draft.claims.map((claim) => `- ${claim.fragment} — ${draft.source.url} — lu le ${draft.source.retrievedAt}`).join("\n");
  return `# ${draft.title}

Statut : brouillon consultable. Ceci n'est pas une mise en ligne.
Entreprise : ${company.name}
Support visé : ${company.publication}
published : false
URL locale : ${draft.url}

${draft.sentences.join("\n\n")}

## Preuves

${preuves}
`;
}

export function klirlineDraftSummary() {
  const office = createOffice();
  const draft = runPacket(office, PACKETS.klirline, { research: "analytics", draft: "content", review: "chief-of-staff" }, new Date("2026-12-08T18:00:00.000Z"));
  return {
    id: draft.id,
    title: draft.title,
    status: draft.status,
    published: false,
    claims: draft.claims.length,
    url: draft.url,
    source: draft.source.url,
  };
}
