// Configurations d'entreprise. Une entreprise n'hérite ni des lecteurs, ni des sources, ni des brouillons d'une autre.
// Les listes de postes ne branchent aucun exécuteur.

export const COMPANIES = Object.freeze({
  klirline: Object.freeze({
    id: "klirline",
    name: "Klirline",
    publication: "black-wall-news",
    researchers: Object.freeze(["analytics"]),
    drafters: Object.freeze(["content"]),
    reviewers: Object.freeze(["chief-of-staff"]),
    readers: Object.freeze(["ceo", "analytics", "content", "chief-of-staff"]),
    sourceHosts: Object.freeze(["www150.statcan.gc.ca"]),
  }),
  "atelier-nord": Object.freeze({
    id: "atelier-nord",
    name: "Atelier Nord",
    publication: "carnet-interne",
    researchers: Object.freeze(["recherche"]),
    drafters: Object.freeze(["redaction"]),
    reviewers: Object.freeze(["dirigeant"]),
    readers: Object.freeze(["dirigeant", "recherche", "redaction"]),
    sourceHosts: Object.freeze(["notes.atelier-nord.example"]),
    fictional: true,
  }),
});

export function companyById(id) {
  return COMPANIES[id] || null;
}
