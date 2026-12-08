// Droits de décider, pas une liste d'agents réveillés.
// GOVERN 2.3 et 3.2 du NIST AI RMF : le dirigeant reste responsable des risques,
// et chaque niveau ne reçoit que le pouvoir de son mandat.
// https://airc.nist.gov/airmf-resources/playbook/govern/
import { companyById } from "./companies.js";

export function mandatesFor(companyId) {
  const company = companyById(companyId);
  if (!company) return null;
  return {
    source: { actorId: company.researchers[0], may: "Retenir une source dont l'hôte est autorisé, avec son URL, sa date, son contenu et son empreinte." },
    draft: { actorId: company.drafters[0], may: "Proposer un brouillon local à partir du contenu récupéré. Ne pas le mettre en ligne." },
    review: { actorId: company.reviewers[0], may: "Accepter ou bloquer le brouillon selon que chaque affirmation tient dans la citation." },
    reserved: {
      actorId: company.id === "klirline" ? "ceo" : company.reviewers[0],
      may: "La mise en ligne, l'envoi, le paiement et le déploiement ne font pas partie de cette chaîne.",
    },
  };
}
