// Vue unique pour le dirigeant : capacité réelle, chaîne BWN, mode d'emploi.
import { capacityReport } from "./capacity.js";
import { BWN_STEPS } from "./bwn-chain.js";

export const GUIDE = Object.freeze([
  { id: "donner", title: "Donner une mission", text: "Dans l'onglet Bureau, écrivez l'ordre. Il devient une commande HQ. L'onglet des 34 postes reste une démonstration : il ne réveille personne." },
  { id: "suivre", title: "Suivre", text: "Ouvrez Réalité. 33 postes sont autonomes pour lire, brouillonner, noter et analyser. Connecté, testé et actif restent à zéro tant qu'un outil n'a pas été appelé. Une étape Black Wall News n'avance que si la précédente a une preuve." },
  { id: "decider", title: "Décider", text: "Une suggestion d'agent n'est pas une décision. Pour une publication, seul le CEO adopte. L'autorisation existante reste obligatoire, et la destination de cette livraison est une prévisualisation locale." },
  { id: "suspendre", title: "Suspendre", text: "Le CEO peut arrêter le bureau ou révoquer une politique d'autonomie. L'arrêt empêche la suite. Il ne rejoue pas une action déjà consommée à la reprise." },
  { id: "resultats", title: "Consulter les résultats", text: "Lisez les preuves d'étape. « Prévisualisation vérifiée » signifie que l'URL locale et l'empreinte correspondent. Un dossier opérationnel n'existe que s'il a une source, un exécuteur et une révision. Le jeu figé reste un test. Ce n'est pas une mise en ligne sur blackwallnews.com." },
]);

export function bureauReport() {
  const capacity = capacityReport();
  return {
    capacity,
    chain: {
      name: "Black Wall News",
      steps: BWN_STEPS,
      destination: "preview",
      published: false,
      rule: "Aucune étape ne marque l'article en ligne. La mise en ligne réelle n'est pas branchée.",
    },
    guide: GUIDE,
  };
}
