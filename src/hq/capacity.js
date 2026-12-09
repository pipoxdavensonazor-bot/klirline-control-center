// Inventaire réel des 34 postes de l'organigramme.
// Une fiche (mission, outils, procédure) ne prouve pas qu'un exécuteur est branché.
// Connecté = un transport peut appeler un outil de ce poste. Actif = un déclencheur tourne.
// Testé = une exécution d'outil a été prouvée. La démonstration du moteur ne compte pas.
import { agents, getAgent } from "../org/index.js";
import { HQ_ROSTER } from "./roster.js";
import { POSTES } from "../internal/klirline/postes.js";

export const EXPECTED_POSTS = 34;

function row(agent) {
  const superior = agent.reportsTo ? getAgent(agent.reportsTo) : null;
  const blockers = [];
  if (agent.human === true) blockers.push("Humain : il décide. Il n'est pas un exécuteur d'outils.");
  if (agent.tools?.length) blockers.push("Outils nommés dans la fiche, sans connecteur ni droit.");
  if (agent.onlineOnly?.length) blockers.push("Actions en ligne déclarées, aucun branchement.");
  if (agent.writePlatforms?.length) blockers.push("Écriture de plateforme déclarée, aucun envoi gardé.");
  if (!blockers.length) blockers.push("Aucune exécution prouvée. La fiche ne suffit pas.");
  return {
    id: agent.id,
    name: agent.name,
    title: agent.title,
    department: agent.department,
    reportsTo: agent.reportsTo,
    reportsToName: superior ? superior.name : null,
    mission: agent.mission,
    objectives: agent.kpis || [],
    deliverables: [],
    procedures: agent.procedures || [],
    executor: null,
    triggers: [],
    tools: (agent.tools || []).map((name) => ({ name, connected: false, rights: "aucun" })),
    onlineOnly: agent.onlineOnly || [],
    writePlatforms: agent.writePlatforms || [],
    lastExecution: null,
    blockers,
    dependencies: agent.reportsTo ? [agent.reportsTo] : [],
    flags: { defini: true, connecte: false, teste: false, actif: false, bloque: true },
    ecart: "Fiche de poste seulement. Aucun outil n'a été appelé.",
  };
}

export function capacityReport() {
  const rows = agents.map(row);
  const flags = ["defini", "connecte", "teste", "actif", "bloque"];
  const counts = Object.fromEntries(flags.map((flag) => [flag, rows.filter((item) => item.flags[flag]).length]));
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
      flags: { defini: true, connecte: false, teste: false, actif: false, bloque: true },
      ecart: "Nom Grok enregistré. Le Worker n'appelle pas cet agent et aucun outil n'est branché.",
    })),
    postes: POSTES.map((poste) => ({
      id: poste.id,
      name: poste.name,
      ownerSlug: poste.ownerSlug,
      tasks: poste.tasks.map((task) => ({ id: task.id, cron: task.cron, risk: task.risk, active: false })),
      gaps: poste.gaps || [],
      ecart: "Les cadences cron sont des textes. Aucun planificateur ne les lance.",
    })),
    diagnosis: [
      "Les 34 postes sont des fiches : mission, supérieur, procédure, outils écrits en toutes lettres.",
      "Aucun de ces outils n'est une fonction appelée par le Centre. Le Worker ne contacte pas les agents.",
      "Le roster HQ (15 noms, dont Black Wall News) est une autre liste. Un nom Grok n'est pas un exécuteur connecté.",
      "Les tâches des 8 postes HQ ont une cadence cron, mais rien dans le processus ne l'arme.",
      "La seule identité machine qui peut prendre une commande HQ est office-poll, par délégation. Elle ne publie pas.",
      "Les 34 fiches ne lancent pas la veille. Une exécution Black Wall News n'existe que si un exécuteur HTTP répond au moment de la demande, et la mise en ligne reste sans destination.",
      "Le moteur de démonstration sait faire valider un dossier fictif. Ce n'est pas une exécution, et ce n'est pas une preuve de publication.",
    ],
  };
}
