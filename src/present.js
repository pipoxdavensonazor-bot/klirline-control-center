import { actionsFor, briefing, emailVerdict } from "./engine.js";
import { DEPARTMENTS, agents, skillDocument } from "./org/index.js";
import { COMPANY, PLATFORMS, canViewAdminHub } from "./policy.js";
import { bureauReport } from "./hq/bureau.js";

export function present(state, actorId, playbookList, accessMode = "demonstration") {
  return {
    company: COMPANY,
    generatedAt: new Date().toISOString(),
    actorId,
    accessMode,
    departments: DEPARTMENTS,
    agents: agents.map((agent) => ({
      ...agent,
      skillDocument: skillDocument(agent),
      reportIds: agents.filter((item) => item.reportsTo === agent.id).map((item) => item.id),
    })),
    platformCatalog: PLATFORMS,
    platforms: state.platforms,
    adminHub: canViewAdminHub(actorId),
    tasks: state.tasks.map((task) => {
      const shown = task.artifact?.kind === "email"
        ? { ...task, artifact: { ...task.artifact, verification: emailVerdict(state, task) } }
        : task;
      return { ...shown, actions: actionsFor(actorId, shown) };
    }),
    briefing: briefing(state),
    audit: state.audit.slice(0, 50),
    outbox: state.outbox,
    calls: state.calls,
    playbooks: playbookList,
    demonstration: state.demonstration,
    bureau: bureauReport(),
  };
}
