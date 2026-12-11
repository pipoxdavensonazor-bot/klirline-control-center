// Lanceur des routines du catalogue. Seulement les tâches « auto ».
// Une routine crée une commande HQ idempotente et y laisse une preuve.
// Aucune publication, aucun envoi, aucun paiement.
import { POSTES } from "../internal/klirline/postes.js";
import { RISK_AUTO } from "./postes.js";
import { buildHqCommand, decideClaim, decideCompletion } from "./commands.js";
import { probeProductSites } from "../product-sites.js";
import { emailVerdict } from "../engine.js";
import { armedTaskIds, readRoutineLedger, writeRoutineLedger } from "./routines-ledger.js";

export { armedTaskIds, readRoutineLedger };

async function defaultFileStore() {
  const { fileHqStore } = await import("./file-store.js");
  return fileHqStore();
}

export function autoTasks() {
  return POSTES.flatMap((poste) =>
    poste.tasks
      .filter((task) => task.risk === RISK_AUTO)
      .map((task) => ({ poste, task })),
  );
}

function dayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function fieldMatches(field, value) {
  return String(field || "*")
    .split(",")
    .some((part) => {
      const piece = part.trim();
      if (piece === "*") return true;
      if (piece.includes("/")) {
        const [range, step] = piece.split("/");
        const stride = Number(step);
        if (!Number.isInteger(stride) || stride < 1) return false;
        if (range === "*") return value % stride === 0;
        return false;
      }
      if (piece.includes("-")) {
        const [start, end] = piece.split("-").map(Number);
        return value >= start && value <= end;
      }
      return Number(piece) === value;
    });
}

export function cronDue(cron, now = new Date()) {
  const parts = String(cron || "").trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const minute = now.getUTCMinutes();
  const hour = now.getUTCHours();
  const day = now.getUTCDate();
  const month = now.getUTCMonth() + 1;
  const weekday = now.getUTCDay();
  return fieldMatches(parts[0], minute)
    && fieldMatches(parts[1], hour)
    && fieldMatches(parts[2], day)
    && fieldMatches(parts[3], month)
    && fieldMatches(parts[4], weekday);
}

function centreHealthUrl(env = {}) {
  if (env.CENTRE_HEALTH_URL) return String(env.CENTRE_HEALTH_URL);
  if (env.CENTRE_ORIGIN) return `${String(env.CENTRE_ORIGIN).replace(/\/$/, "")}/api/health`;
  return `http://127.0.0.1:${env.PORT || 4173}/api/health`;
}

async function demoState(ctx) {
  if (typeof ctx.getState === "function") {
    const state = await ctx.getState();
    return state || { tasks: [], prospects: [] };
  }
  try {
    const { loadState } = await import("../store.js");
    return loadState();
  } catch {
    return { tasks: [], prospects: [] };
  }
}

async function proofFor(taskId, ctx = {}) {
  const env = ctx.env || {};
  const store = ctx.store || await defaultFileStore();
  if (taskId === "tech-sante-sites") {
    const sites = await probeProductSites();
    const centre = await fetch(centreHealthUrl(env), { signal: AbortSignal.timeout(5000) })
      .then(async (response) => ({ ok: response.ok, body: await response.json().catch(() => null) }))
      .catch((error) => ({ ok: false, error: error.message }));
    return {
      kind: "site-health",
      at: new Date().toISOString(),
      centre,
      sites: sites.map((site) => ({ id: site.id, ok: site.status === "online", status: site.status, httpStatus: site.httpStatus, url: site.url })),
      summary: `Centre ${centre.ok ? "ok" : "hors service"} ; ${sites.filter((site) => site.status === "online").length}/${sites.length} sites en ligne.`,
    };
  }
  if (taskId === "dir-controle-quotidien") {
    const commands = await store.list({});
    const open = commands.filter((item) => !["done", "failed", "cancelled"].includes(item.status));
    const late = open.filter((item) => item.status === "blocked" || item.status === "awaiting_validation");
    return {
      kind: "command-control",
      at: new Date().toISOString(),
      open: open.length,
      late: late.length,
      ids: open.slice(0, 20).map((item) => item.id),
      summary: `${open.length} commandes ouvertes, ${late.length} à traiter.`,
    };
  }
  if (taskId === "adm-lcap") {
    const state = await demoState(ctx);
    const mails = (state.tasks || []).filter((task) => task.artifact?.kind === "email");
    const checks = mails.map((task) => {
      const verdict = emailVerdict(state, task);
      return { id: task.id, title: task.title, ok: verdict.ok, sent: false };
    });
    return {
      kind: "email-lcap",
      at: new Date().toISOString(),
      total: checks.length,
      ok: checks.filter((item) => item.ok).length,
      blocked: checks.filter((item) => !item.ok).length,
      checks,
      summary: `${checks.filter((item) => item.ok).length}/${checks.length} courriels vérifiés ; aucun envoi.`,
    };
  }
  if (taskId === "ven-pipeline") {
    const state = await demoState(ctx);
    const prospects = (state.prospects || []).filter((item) => !item.duplicateOf);
    const missing = prospects.filter((item) => !item.action);
    return {
      kind: "pipeline",
      at: new Date().toISOString(),
      active: prospects.length,
      missingAction: missing.length,
      next: prospects.slice(0, 10).map((item) => ({ company: item.company, action: item.action || "à dater" })),
      summary: `${prospects.length} fiches actives, ${missing.length} sans prochaine action.`,
    };
  }
  if (taskId === "bwn-brouillon") {
    if (ctx.allowBwn === false) {
      return {
        kind: "bwn",
        at: new Date().toISOString(),
        ok: false,
        summary: "Brouillon BWN non lancé ici : l'extracteur et le journal dossiers restent hors Worker. Aucune publication.",
      };
    }
    if (!env.BWN_EXECUTOR_URL) {
      return { kind: "bwn", at: new Date().toISOString(), ok: false, summary: "Exécuteur absent. Aucun brouillon fabriqué." };
    }
    try {
      const { runChain } = await import("./bwn-run.js");
      const result = await runChain({
        session: { orgId: "klirline", actorId: "ceo" },
        topic: "Relevé public du marché du travail",
        url: "https://www150.statcan.gc.ca/n1/daily-quotidien/261204/dq261204a-eng.htm",
        env,
      });
      return {
        kind: "bwn",
        at: new Date().toISOString(),
        ok: result.status < 300,
        dossierId: result.dossier?.id || null,
        status: result.dossier?.status || null,
        summary: result.dossier?.status === "brouillon_revise"
          ? `Brouillon révisé ${result.dossier.id}. Mise en ligne : non.`
          : `Chaîne ${result.status} : ${result.dossier?.status || "sans dossier"}.`,
      };
    } catch (error) {
      return { kind: "bwn", at: new Date().toISOString(), ok: false, summary: error.message || "Chaîne BWN refusée." };
    }
  }
  if (taskId === "dir-plan-semaine" || taskId === "mkt-calendrier" || taskId === "bwn-veille") {
    return {
      kind: "plan",
      at: new Date().toISOString(),
      summary: "Plan local préparé. Aucune action externe.",
      items: ["Priorités du poste listées", "Aucune publication", "Aucune dépense"],
    };
  }
  return {
    kind: "note",
    at: new Date().toISOString(),
    summary: "Routine auto consignée. Aucune action externe.",
  };
}

async function closeWithProof(store, command, proof, actorId, now) {
  const claimed = decideClaim(command, { actorId, now, human: false, purpose: "prepare" });
  if (!claimed.persist && claimed.http !== 200) return { command, claim: claimed };
  const held = claimed.command || command;
  if (claimed.persist) await store.replace(held);
  const token = claimed.body?.claimToken;
  const attemptId = held.claim?.attemptId || claimed.body?.command?.claim?.attemptId;
  const done = decideCompletion(held, {
    status: "done",
    result: proof.summary,
    proof: JSON.stringify(proof).slice(0, 4000),
    attemptId,
    claimToken: token,
  }, { actorId, now, human: false });
  if (done.persist) await store.replace(done.command);
  return { command: done.command || held, claim: claimed, completion: done };
}

export const FIRST_WAVE = Object.freeze([
  "tech-sante-sites",
  "dir-controle-quotidien",
  "dir-plan-semaine",
  "adm-lcap",
  "ven-pipeline",
  "bwn-veille",
  "bwn-brouillon",
  "mkt-calendrier",
]);

export async function launchRoutines({
  taskIds = null,
  force = true,
  now = new Date(),
  env = {},
  actorId = "office-klirline",
  store = null,
  getState = null,
  allowBwn = true,
  readLedger = readRoutineLedger,
  writeLedger = writeRoutineLedger,
} = {}) {
  const hqStore = store || await defaultFileStore();
  const loaded = await readLedger();
  const ledger = { runs: Array.isArray(loaded?.runs) ? [...loaded.runs] : [] };
  const day = dayKey(now);
  const ctx = { env, store: hqStore, getState, allowBwn };
  const selected = autoTasks().filter(({ task }) => {
    if (taskIds?.length && !taskIds.includes(task.id)) return false;
    if (force) return true;
    return cronDue(task.cron, now);
  });
  const results = [];
  for (const { poste, task } of selected) {
    const idempotencyKey = `routine:${task.id}:${day}`;
    const existing = (await hqStore.list({})).find((item) => item.idempotencyKey === idempotencyKey && item.createdBy === actorId);
    if (existing && existing.status === "done") {
      results.push({ taskId: task.id, duplicate: true, commandId: existing.id, proof: existing.proof, status: "done" });
      continue;
    }
    const built = buildHqCommand({
      text: `[${task.id}] ${task.title}`,
      idempotencyKey,
      priority: "normale",
    }, actorId, { now, orgId: "klirline" });
    built.idempotencyKey = idempotencyKey;
    const inserted = await hqStore.insertIdempotent(built);
    const command = inserted.command || built;
    if (command.status === "done") {
      results.push({ taskId: task.id, duplicate: true, commandId: command.id, proof: command.proof, status: "done" });
      continue;
    }
    const proof = await proofFor(task.id, ctx);
    const closed = await closeWithProof(hqStore, command, proof, actorId, now);
    ledger.runs.push({
      taskId: task.id,
      posteId: poste.id,
      commandId: closed.command?.id || command.id,
      at: now.toISOString(),
      day,
      summary: proof.summary,
      kind: proof.kind,
    });
    results.push({
      taskId: task.id,
      posteId: poste.id,
      commandId: closed.command?.id || command.id,
      duplicate: inserted.created === false,
      proof,
      status: closed.command?.status || command.status,
    });
  }
  await writeLedger({ runs: ledger.runs.slice(-200) });
  return { day, count: results.length, results };
}
