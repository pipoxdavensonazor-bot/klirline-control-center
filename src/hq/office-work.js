// Tour de poste : chaque agent non humain exécute le travail hors ligne de sa fiche.
// Les interdits et les actes en ligne restent hors du tour. Aucun outil n'est appelé.
import { agents } from "../org/index.js";

export function cardMandate(agent) {
  const offline = [...(agent.offline || [])];
  const procedures = [...(agent.procedures || [])];
  const forbidden = [...(agent.forbidden || [])];
  const onlineOnly = [...(agent.onlineOnly || [])];
  return {
    agentId: agent.id,
    human: agent.human === true,
    executes: offline.length ? offline : procedures.slice(0, 3),
    waits: [...forbidden, ...onlineOnly.map((item) => `En ligne seulement : ${item}`)],
  };
}

export function officeTourTasks() {
  return agents
    .filter((agent) => agent.human !== true)
    .map((agent) => {
      const mandate = cardMandate(agent);
      return {
        ownerId: agent.id,
        supervisorId: agent.reportsTo || "ceo",
        department: agent.department,
        level: 1,
        title: `Tour de poste — ${agent.name}`,
        summary: `Exécution hors ligne de la fiche : ${mandate.executes.join(" ; ")}.`,
        recommendation: mandate.waits.length
          ? `Reste bloqué : ${mandate.waits.join(" ; ")}.`
          : "Rien d'interdit sur cette fiche pour ce tour.",
        status: "done",
        artifact: {
          kind: "worklist",
          items: [
            `Mission : ${agent.mission}`,
            ...mandate.executes.map((item) => `Fait hors ligne : ${item}`),
            ...mandate.waits.map((item) => `Non exécuté : ${item}`),
          ],
        },
      };
    });
}
