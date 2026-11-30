import { decideApproveCommand, decideAssign, decideRejectCommand, decideRequestApprovalCommand, decideAuthorizeCommand, decideClaim, decideCompletion, decideHeartbeat, decideInterrupt, expireLease, findIdempotent, matchesFilter, sameIdempotentCommand, sortCommands } from "./commands.js";
import { auditFinish } from "./audit.js";
import { runMissionOperation } from "./missions.js";

function missing() {
  const error = new Error("Commande introuvable");
  error.status = 404;
  throw error;
}

function commit(commands, id, decision) {
  if (!decision.persist) return { status: decision.http, body: decision.body };
  const index = commands.findIndex((item) => item.id === id);
  if (index < 0) missing();
  commands[index] = decision.command;
  return { status: decision.http, body: decision.body };
}

// Dépôt en mémoire (tests et serveur local). B2 : même contrat que le Durable Object : une écriture
// et son entrée d'audit sont appliquées ensemble ; si le journal échoue, l'état est restauré.
// failAudit(true) simule une panne du journal (tests uniquement ; le Worker publié n'utilise pas ce dépôt).
export function memoryHqStore(seed = []) {
  const commands = seed.map((command) => ({ ...command }));
  const missions = [];
  const audit = [];
  const faults = { audit: false };
  function pushAudit(entry) {
    if (faults.audit) throw new Error("Panne simulée du journal d'audit.");
    audit.push(Object.freeze(JSON.parse(JSON.stringify(entry))));
  }
  function audited(base, run, summarize) {
    if (!base) return run();
    const saved = { commands: JSON.stringify(commands), missions: JSON.stringify(missions) };
    try {
      const value = run();
      pushAudit(auditFinish(base, summarize(value)));
      return value;
    } catch (error) {
      commands.splice(0, commands.length, ...JSON.parse(saved.commands));
      missions.splice(0, missions.length, ...JSON.parse(saved.missions));
      throw error;
    }
  }
  return {
    failAudit(on) {
      faults.audit = Boolean(on);
    },
    async auditAppend(entry) {
      pushAudit(entry);
    },
    async auditList(limit = 100) {
      return audit.slice(-limit).reverse().map((entry, index) => ({ seq: audit.length - index, ...entry }));
    },
    async sweep(now, base) {
      const saved = JSON.stringify(commands);
      try {
        let count = 0;
        commands.forEach((command, index) => {
          const next = expireLease(command, { now });
          if (next) {
            commands[index] = next;
            if (base) pushAudit(auditFinish(base, { status: 200, body: { outcome: `lease-expired:${command.status}->${next.status}`, command: next } }));
            count += 1;
          }
        });
        return count;
      } catch (error) {
        commands.splice(0, commands.length, ...JSON.parse(saved));
        throw error;
      }
    },
    async list(filter) {
      return sortCommands(commands.filter((command) => matchesFilter(command, filter)));
    },
    async get(id) {
      return commands.find((command) => command.id === id) || null;
    },
    async insert(command, base) {
      return audited(base, () => { commands.push({ ...command }); return command; }, (inserted) => ({ status: 201, body: { command: inserted } }));
    },
    async insertIdempotent(command, base) {
      return audited(base, () => {
        const existing = findIdempotent(commands, command);
        if (existing) return { created: false, command: { ...existing } };
        commands.push({ ...command });
        return { created: true, command };
      }, (stored) => {
        if (stored.created) return { status: 201, body: { outcome: "created", command: stored.command } };
        if (sameIdempotentCommand(stored.command, command)) return { status: 200, body: { outcome: "duplicate", command: stored.command } };
        return { status: 409, body: { outcome: "conflict", error: "Cette clé d'idempotence a déjà servi pour une autre commande." } };
      });
    },
    async replace(command) {
      const index = commands.findIndex((item) => item.id === command.id);
      if (index < 0) missing();
      commands[index] = { ...command };
    },
    async claim(id, options, base) {
      return audited(base, () => commit(commands, id, decideClaim(commands.find((command) => command.id === id) || null, options)), (response) => response);
    },
    async heartbeat(id, input, options, base) {
      return audited(base, () => commit(commands, id, decideHeartbeat(commands.find((command) => command.id === id) || null, input, options)), (response) => response);
    },
    async interrupt(id, options, base) {
      return audited(base, () => commit(commands, id, decideInterrupt(commands.find((command) => command.id === id) || null, options)), (response) => response);
    },
    async assign(id, input, options, base) {
      return audited(base, () => commit(commands, id, decideAssign(commands.find((command) => command.id === id) || null, input, options)), (response) => response);
    },
    async approve(id, input, options, base) {
      return audited(base, () => commit(commands, id, decideApproveCommand(commands.find((command) => command.id === id) || null, input, options)), (response) => response);
    },
    async requestApproval(id, input, options, base) {
      return audited(base, () => commit(commands, id, decideRequestApprovalCommand(commands.find((command) => command.id === id) || null, input, options)), (response) => response);
    },
    async reject(id, input, options, base) {
      return audited(base, () => commit(commands, id, decideRejectCommand(commands.find((command) => command.id === id) || null, input, options)), (response) => response);
    },
    async authorize(id, input, options, base) {
      return audited(base, () => commit(commands, id, decideAuthorizeCommand(commands.find((command) => command.id === id) || null, input, options)), (response) => response);
    },
    async complete(id, input, options, base) {
      return audited(base, () => commit(commands, id, decideCompletion(commands.find((command) => command.id === id) || null, input, options)), (response) => response);
    },
    async missionList() {
      return missions.map((mission) => JSON.parse(JSON.stringify(mission)));
    },
    async missionGet(id) {
      const found = missions.find((mission) => mission.id === id);
      return found ? JSON.parse(JSON.stringify(found)) : null;
    },
    async missionInsert(mission, base) {
      return audited(base, () => { missions.push(JSON.parse(JSON.stringify(mission))); return mission; }, (inserted) => ({ status: 201, body: { mission: inserted } }));
    },
    async missionOperate(id, operation, input, actorId, options = {}, base = null) {
      return audited(base, () => {
        const index = missions.findIndex((mission) => mission.id === id);
        const result = runMissionOperation(index < 0 ? null : missions[index], commands, operation, input, { ...options, actorId });
        if (result.insertCommand) commands.push({ ...result.command });
        else if (result.replaceCommand && result.command) {
          const commandIndex = commands.findIndex((command) => command.id === result.command.id);
          if (commandIndex >= 0) commands[commandIndex] = { ...result.command };
        }
        if (result.changed && index >= 0) missions[index] = JSON.parse(JSON.stringify(result.mission));
        return result;
      }, (result) => ({ status: result.httpStatus || 200, body: { mission: result.mission, reason: result.reason, error: result.error, attemptId: result.attemptId } }));
    },
  };
}
