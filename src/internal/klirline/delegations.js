// INTERNAL (Klirline) — Délégations d'approbation écrites par le CEO (revue PR #21, point 2).
// Liste VIDE : aucune délégation. Seul le CEO approuve une action sensible.
//
// Format d'une délégation (à ajouter uniquement sur décision écrite du CEO, revue et fusion comprises) :
//   { ref: "KCO-…", grantedBy: "ceo", actorId: "<rôle humain>" | email: "<courriel>",
//     categories: ["send_external"], until: "2026-12-31T23:59:59-05:00" }
// - Toujours un humain authentifié (human: true) ; une machine ne reçoit jamais de délégation.
// - Périmètre = catégories listées seulement ; « until » expire la délégation.
// - Ne jamais y écrire de secret. Le dépôt est public : préférer actorId au courriel.
export const DELEGATIONS = Object.freeze([]);
