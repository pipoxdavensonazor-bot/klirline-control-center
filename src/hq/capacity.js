// Inventaire réel des 34 postes de l'organigramme.
// Une fiche (mission, outils, procédure) ne prouve pas qu'un exécuteur est branché.
// Connecté = un transport peut appeler un outil de ce poste. Actif = un déclencheur tourne.
// Testé = une exécution d'outil a été prouvée. La démonstration du moteur ne compte pas.
import { agents, getAgent } from "../org/index.js";
import { HQ_ROSTER } from "./roster.js";
import { POSTES } from "../internal/klirline/postes.js";
import { createAutonomy, grantOffice, OFFICE_QUOTA } from "./autonomy.js";
import { SAFE_ACTIONS } from "./authorize.js";
import { armedTaskIds, readRoutineLedger } from "./routines-ledger.js";

export const EXPECTED_POSTS = 34;

function row(agent, policy) {
  const superior = agent.reportsTo ? getAgent(agent.reportsTo) : null;
  const blockers = [];
  if (policy) blockers.push(`Autonome pour lire, brouillonner, noter et analyser, ${OFFICE_QUOTA} actes, révocable.`);
  if (agent.human === true) blockers.push("Humain : il décide. Il n'est pas un exécuteur d'outils.");
  if (agent.onlineOnly?.length) blockers.push("Actes en ligne de la fiche : non branchés, donc non exécutés.");
  if (agent.forbidden?.length) blockers.push("Interdits de la fiche respectés : ils ne partent pas.");
  if (agent.tools?.length) blockers.push("Outils nommés dans la fiche, sans connecteur.");
  if (!blockers.length) blockers.push("Aucune exécution prouvée. La fiche ne suffit pas.");
  return {
    id: agent.id,
    human: agent.human === true,
    name: agent.name,
    title: agent.title,
    department: agent.department,
    reportsTo: agent.reportsTo,
    reportsToName: superior ? superior.name : null,
    mission: agent.mission,
    objectives: agent.kpis || [],
    deliverables: [],
    procedures: agent.procedures || [],
    executor: policy ? "tour-de-poste" : null,
    triggers: policy ? ["tour-de-poste-hors-ligne"] : [],
    tools: (agent.tools || []).map((name) => ({ name, connected: false, rights: "aucun" })),
    onlineOnly: agent.onlineOnly || [],
    writePlatforms: agent.writePlatforms || [],
    lastExecution: policy ? "Tour de poste hors ligne (procédures et offline de la fiche)" : null,
    blockers,
    dependencies: agent.reportsTo ? [agent.reportsTo] : [],
    flags: { defini: true, connecte: false, teste: false, actif: false, bloque: !policy, autonome: Boolean(policy) },
    autonomy: policy ? { actions: [...policy.actions], quota: policy.quota } : null,
    ecart: policy
      ? "Exécute hors ligne ce que sa fiche décrit. Les outils, envois, paiements et publications restent hors branchement ou au CEO."
      : "Le CEO n'exécute pas une fiche d'agent. Il approuve les actes sensibles.",
  };
}

export function capacityReport() {
  const registry = grantOffice(createAutonomy(), [...agents, ...HQ_ROSTER]);
  const policyFor = (id) => registry.policies.find((item) => item.agentId === id) || null;
  const rows = agents.map((agent) => row(agent, policyFor(agent.id)));
  const flags = ["defini", "connecte", "teste", "actif", "bloque", "autonome"];
  const counts = Object.fromEntries(flags.map((flag) => [flag, rows.filter((item) => item.flags[flag]).length]));
  const armed = armedTaskIds(readRoutineLedger());
  return {
    expected: EXPECTED_POSTS,
    count: rows.length,
    matchesExpected: rows.length === EXPECTED_POSTS,
    counts,
    rows,
    hqRoster: HQ_ROSTER.map((agent) => ({
      id: agent.id,
      name: agent.name,
      division: agent.division,
      grokAgentName: agent.grokAgentName,
      flags: { defini: true, connecte: false, teste: false, actif: false, bloque: false, autonome: true },
      autonomy: { actions: [...SAFE_ACTIONS], quota: OFFICE_QUOTA },
      ecart: "Autonome sur les actes sûrs. Le Worker n'appelle pas cet agent et aucun outil n'est branché.",
    })),
    postes: POSTES.map((poste) => ({
      id: poste.id,
      name: poste.name,
      ownerSlug: poste.ownerSlug,
      tasks: poste.tasks.map((task) => ({ id: task.id, cron: task.cron, risk: task.risk, active: armed.has(task.id) })),
      gaps: poste.gaps || [],
      ecart: poste.tasks.some((task) => armed.has(task.id))
        ? "Au moins une routine auto a tourné aujourd'hui avec une preuve."
        : "Les cadences cron sont des textes. Lancez les routines auto pour les armer.",
    })),
    routinesArmedToday: [...armed],
    diagnosis: [
      "Les 34 postes sont des fiches : mission, supérieur, procédure, outils écrits en toutes lettres.",
      "33 postes exécutent le tour hors ligne de leur fiche : procédures et travaux offline. Les interdits et les actes en ligne de la fiche ne partent pas.",
      "Ils décident seuls une lecture, un brouillon, une note interne ou une analyse. Le quota est de 24 actes, et le CEO peut révoquer ou arrêter le bureau.",
      "Le CEO n'a pas cette politique. La publication, l'envoi, le paiement et le déploiement restent son approbation.",
      "Aucun outil nommé n'est une fonction appelée. Autonome ne veut pas dire connecté à une plateforme.",
      "Le roster HQ (15 noms, dont Black Wall News) a la même autonomie sûre. Un nom Grok n'est pas un exécuteur connecté.",
      armed.size
        ? `${armed.size} routine(s) auto armée(s) aujourd'hui. Les tâches à risque CEO restent en attente de votre signature.`
        : "Les tâches des 8 postes HQ ont une cadence cron ; lancez la première vague pour les armer.",
      "La seule identité machine qui peut prendre une commande HQ est office-poll, par délégation. Elle ne publie pas.",
      "Une exécution Black Wall News n'existe que si un exécuteur HTTP répond au moment de la demande, et la mise en ligne reste sans destination.",
      "Le moteur de démonstration sait faire valider un dossier fictif. Ce n'est pas une preuve de publication.",
    ],
  };
}
