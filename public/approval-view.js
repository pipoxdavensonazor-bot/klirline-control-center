// t148u : état affiché d'une demande d'approbation (fonction pure, partagée par le Bureau et les tests).
// L'affichage n'accorde aucun droit : /approve, /reject et /authorize décident côté serveur.
const TERMINAL = new Set(["done", "failed", "cancelled"]);

export function approvalRequestView(command, request, now = Date.now()) {
  const nowMs = typeof now === "number" ? now : new Date(now).getTime();
  if (!request || typeof request !== "object") return { state: "unknown", label: "Demande illisible", decidable: false };
  if (request.status === "rejected") return { state: "rejected", label: "Refusée", at: request.decidedAt || null, by: request.decidedBy || null, decidable: false };
  if (request.status === "approved") {
    const approval = (command?.approvals || []).find((item) => item.id === request.approvalId) || null;
    if (!approval) return { state: "unknown", label: "Approbation introuvable", decidable: false };
    if (approval.consumedAt) return { state: "consumed", label: "Approuvée puis utilisée (usage unique)", at: approval.consumedAt, by: approval.approvedBy, decidable: false };
    const until = Date.parse(approval.expiresAt || "");
    if (!(until > nowMs)) return { state: "expired", label: "Approuvée, expirée sans usage", at: approval.expiresAt || null, by: approval.approvedBy, decidable: false };
    return { state: "approved", label: "Approuvée — valide jusqu'à expiration, usage unique", until: approval.expiresAt, by: approval.approvedBy, decidable: false };
  }
  if (request.status === "pending") {
    if (TERMINAL.has(command?.status)) return { state: "closed", label: "Commande terminée : plus rien à décider", decidable: false };
    return { state: "pending", label: "En attente de la décision du CEO", decidable: true };
  }
  return { state: "unknown", label: "État inconnu", decidable: false };
}

// Commandes à risque qui portent des demandes d'approbation (toutes, décidées ou non).
export function commandsWithRequests(commands = []) {
  return commands.filter((command) => command?.risk?.level === "approbation-ceo" && Array.isArray(command.approvalRequests) && command.approvalRequests.length);
}
