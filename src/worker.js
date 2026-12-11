import { DurableObject } from "cloudflare:workers";
import { accessSettings, assertServiceRoute, identityFromAccess, verifyAccessJwt } from "./access.js";
import { decide, execute, issueCommand, logCall } from "./engine.js";
import { BACKUP_TABLES, authorizeBackup, openBackup, sealBackup } from "./hq/backup.js";
import { BACKUP_EXPORT_LIMITS, assertBackupActor, assertBackupCsrf, backupAuditEntry, backupExportFilename, backupExportRateKey, isBackupExportPath, readBackupSecrets } from "./hq/backup-http.js";
import { decideApproveCommand, decideAssign, decideRejectCommand, decideRequestApprovalCommand, decideAuthorizeCommand, decideClaim, decideCompletion, decideHeartbeat, decideInterrupt, expireLease, sameIdempotentCommand } from "./hq/commands.js";
import { parseApproverEmails } from "./hq/authorize.js";
import { auditBase, auditFinish } from "./hq/audit.js";
import { assertSameOriginPost, isDecisionPath, isRoutinesRunPath } from "./hq/csrf.js";
import { accessScopes, resolveServiceMachine } from "./hq/machine-auth.js";
import { dispatchHq } from "./hq/dispatch.js";
import { FIRST_WAVE, launchRoutines } from "./hq/routines.js";
import { runMissionOperation } from "./hq/missions.js";
import { HQ_AUDIT_GUARDS, HQ_AUDIT_INSERT, HQ_AUDIT_SCHEMA, HQ_AUDIT_SELECT, HQ_INDEX, HQ_INSERT, HQ_MISSION_INDEX, HQ_MISSION_INSERT, HQ_MISSION_SCHEMA, HQ_MISSION_SELECT, HQ_MISSION_UPDATE, HQ_SCHEMA, HQ_SELECT, HQ_UPDATE, hqSelectBindings } from "./hq/sql.js";
import { COMPANY } from "./policy.js";
import { freshState } from "./fresh-state.js";
import { API_LIMITS, RATE_OBJECT_NAME, RATE_RETENTION_MS, nextWindow, rateKey } from "./limits.js";
import { present } from "./present.js";
import { probeProductSites } from "./product-sites.js";
import { loadProspectSource } from "./prospect-feed.js";
import { routeAccess } from "./routes.js";

const jsonHeaders = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...jsonHeaders, ...extra } });
}

const keyCache = new Map();

async function accessKeys(teamDomain) {
  const cached = keyCache.get(teamDomain);
  if (cached && Date.now() - cached.at < 60 * 60 * 1000) return cached.keys;
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    const error = new Error("Les certificats Cloudflare Access sont injoignables.");
    error.status = 503;
    throw error;
  }
  const body = await response.json();
  if (!Array.isArray(body.keys) || !body.keys.length) {
    const error = new Error("Les certificats Cloudflare Access sont vides.");
    error.status = 503;
    throw error;
  }
  keyCache.set(teamDomain, { at: Date.now(), keys: body.keys });
  return body.keys;
}

async function authenticate(request, env) {
  const settings = accessSettings(env);
  if (!settings.ready) {
    const error = new Error("Cloudflare Access n'est pas configuré. Aucun rôle du navigateur n'est accepté.");
    error.status = 503;
    throw error;
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) {
    const error = new Error("Jeton Cloudflare Access manquant.");
    error.status = 401;
    throw error;
  }
  const verified = await verifyAccessJwt(token, {
    teamDomain: settings.teamDomain,
    aud: settings.aud,
    keys: await accessKeys(settings.teamDomain),
    nowMs: Date.now(),
    serviceClientIds: settings.serviceClientIds,
  });
  if (verified.kind === "service") {
    const machine = resolveServiceMachine(verified.clientId, env);
    if (machine) {
      return {
        actorId: machine.actorId,
        orgId: machine.orgId,
        email: `machine:${machine.id}`,
        human: false,
        service: true,
        scopes: machine.scopes,
      };
    }
    // I1 : sans fiche machine, identityFromAccess refuse le jeton de service (403), sans repli.
    return { ...identityFromAccess(verified, settings.accounts), human: false };
  }
  const human = identityFromAccess(verified, settings.accounts);
  return { ...human, human: true, scopes: accessScopes(human.actorId) };
}

async function readJson(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > API_LIMITS.maxBodyBytes) {
    const error = new Error("Requête trop volumineuse.");
    error.status = 413;
    throw error;
  }
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > API_LIMITS.maxBodyBytes) {
    const error = new Error("Requête trop volumineuse.");
    error.status = 413;
    throw error;
  }
  if (!bytes.byteLength) return {};
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    const error = new Error("JSON illisible");
    error.status = 400;
    throw error;
  }
}

export class CompanyState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS company (id TEXT PRIMARY KEY, body TEXT NOT NULL)",
    );
    this.ctx.storage.sql.exec(HQ_SCHEMA);
    this.ctx.storage.sql.exec(HQ_INDEX);
    this.ctx.storage.sql.exec(HQ_MISSION_SCHEMA);
    this.ctx.storage.sql.exec(HQ_MISSION_INDEX);
    this.ctx.storage.sql.exec(HQ_AUDIT_SCHEMA);
    for (const guard of HQ_AUDIT_GUARDS) this.ctx.storage.sql.exec(guard);
  }

  hqAuditAppend(entry) {
    this.ctx.storage.sql.exec(HQ_AUDIT_INSERT, entry.at, JSON.stringify(entry));
  }

  // B2 (revue PR #15) : écriture et entrée d'audit dans UNE transaction SQLite. Si l'ajout au journal
  // échoue, transactionSync annule l'écriture et l'erreur remonte : aucune réponse de succès sans
  // trace, aucune écriture sans trace. Sans auditBase (appel interne), l'écriture reste nue.
  hqAudited(audit, run, summarize) {
    if (!audit) return run();
    return this.ctx.storage.transactionSync(() => {
      const value = run();
      this.hqAuditAppend(auditFinish(audit, summarize(value)));
      return value;
    });
  }

  // Lot 2 (B1/B2) : sauvegarde et restauration. L'export HTTP est limité à POST /api/admin/backup
  // (humain ceo, même organisation). La restauration n'a aucune route HTTP en production.
  async hqBackupExport(identity, reason, keys) {
    const auth = authorizeBackup(identity, reason);
    const rows = {};
    for (const table of BACKUP_TABLES) rows[table] = this.ctx.storage.sql.exec(`SELECT * FROM ${table}`).toArray();
    const at = new Date().toISOString();
    const sealed = await sealBackup({ rows, orgId: auth.orgId, exportedAt: at, actorId: auth.actorId }, keys);
    this.hqAuditAppend({ at, actorId: auth.actorId, orgId: auth.orgId, action: "backup.export", authorization: { human: true, override: auth.reason }, result: { status: 200 }, contentHash: `sha256-${sealed.manifest.payloadSha256}` });
    return sealed;
  }

  async hqBackupRestore(identity, reason, bundle, keys) {
    const auth = authorizeBackup(identity, reason);
    const { manifest, rows } = await openBackup(bundle, { ...keys, expectedOrgId: auth.orgId });
    return this.ctx.storage.transactionSync(() => {
      const used = BACKUP_TABLES.reduce((n, table) => n + Number(this.ctx.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).toArray()[0].n), 0);
      if (used > 0) {
        const error = new Error("Restauration refusée : l'objet cible n'est pas vide.");
        error.status = 409;
        throw error;
      }
      for (const row of rows.hq_command || []) this.ctx.storage.sql.exec("INSERT INTO hq_command (id, status, owner_slug, division, created_at, body) VALUES (?, ?, ?, ?, ?, ?)", row.id, row.status, row.owner_slug, row.division, row.created_at, row.body);
      for (const row of rows.hq_mission || []) this.ctx.storage.sql.exec("INSERT INTO hq_mission (id, status, owner_slug, created_at, body) VALUES (?, ?, ?, ?, ?)", row.id, row.status, row.owner_slug, row.created_at, row.body);
      for (const row of rows.hq_audit || []) this.ctx.storage.sql.exec("INSERT INTO hq_audit (seq, at, body) VALUES (?, ?, ?)", row.seq, row.at, row.body);
      const at = new Date().toISOString();
      this.hqAuditAppend({ at, actorId: auth.actorId, orgId: auth.orgId, action: "backup.restore", authorization: { human: true, override: auth.reason }, result: { status: 200 }, contentHash: `sha256-${manifest.payloadSha256}` });
      return { restored: Object.fromEntries(BACKUP_TABLES.map((table) => [table, (rows[table] || []).length])), exportedAt: manifest.exportedAt };
    });
  }

  // B1 : restauration à un instant (PITR Cloudflare, 30 jours). Signet puis redémarrage de l'objet.
  async hqPitrBookmark(identity, reason, isoTime) {
    authorizeBackup(identity, reason);
    if (typeof this.ctx.storage.getBookmarkForTime !== "function") {
      const error = new Error("PITR indisponible dans cet environnement.");
      error.status = 501;
      throw error;
    }
    return { bookmark: await this.ctx.storage.getBookmarkForTime(new Date(isoTime)) };
  }

  async hqPitrRestore(identity, reason, bookmark) {
    const auth = authorizeBackup(identity, reason);
    if (typeof bookmark !== "string" || !bookmark) {
      const error = new Error("Signet PITR requis.");
      error.status = 400;
      throw error;
    }
    if (typeof this.ctx.storage.onNextSessionRestoreBookmark !== "function") {
      const error = new Error("PITR indisponible dans cet environnement.");
      error.status = 501;
      throw error;
    }
    this.hqAuditAppend({ at: new Date().toISOString(), actorId: auth.actorId, orgId: auth.orgId, action: "pitr.restore", authorization: { human: true, override: auth.reason }, result: { status: 202 }, contentHash: null });
    const undo = await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    this.ctx.abort("Restauration PITR demandée par un humain.");
    return { undo };
  }

  // B2 : la restauration PITR ramène toute la base au signet, journal d'audit compris : l'entrée
  // « pitr.restore » écrite avant la restauration disparaît avec elle (aucune transaction ne peut
  // survivre à un retour arrière de la base). Réconciliation durable : après le redémarrage de
  // l'objet, l'humain ceo appelle hqPitrRecord avec le signet et le signet d'annulation renvoyé par
  // hqPitrRestore ; l'entrée « pitr.restored » est alors écrite dans la base restaurée. PITR reste non
  // routé et non activé (docs/livraison-1/ROLLBACK.md).
  hqPitrRecord(identity, reason, bookmark, undo) {
    const auth = authorizeBackup(identity, reason);
    if (typeof bookmark !== "string" || !bookmark || typeof undo !== "string" || !undo) {
      const error = new Error("Signet et signet d'annulation requis.");
      error.status = 400;
      throw error;
    }
    const at = new Date().toISOString();
    this.hqAuditAppend({ at, actorId: auth.actorId, orgId: auth.orgId, action: "pitr.restored", authorization: { human: true, override: auth.reason }, result: { status: 200 }, contentHash: null, bookmark: bookmark.slice(0, 200), undoBookmark: undo.slice(0, 200) });
    return { recorded: true, at };
  }

  hqAuditList(limit = 100) {
    return this.ctx.storage.sql.exec(HQ_AUDIT_SELECT, limit).toArray().map((row) => ({ seq: Number(row.seq), ...JSON.parse(row.body) }));
  }

  hqList(filter = {}) {
    const rows = this.ctx.storage.sql.exec(HQ_SELECT, ...hqSelectBindings(filter)).toArray();
    return rows.map((row) => JSON.parse(row.body));
  }

  async hqRoutinesLedger() {
    const ledger = await this.ctx.storage.get("hq-routines");
    return ledger && Array.isArray(ledger.runs) ? ledger : { runs: [] };
  }

  async hqRoutinesSave(ledger) {
    await this.ctx.storage.put("hq-routines", { runs: Array.isArray(ledger?.runs) ? ledger.runs.slice(-200) : [] });
  }

  hqGet(id) {
    const rows = this.ctx.storage.sql.exec("SELECT body FROM hq_command WHERE id = ?", id).toArray();
    if (!rows.length) return null;
    return JSON.parse(rows[0].body);
  }

  hqInsert(command, audit) {
    return this.hqAudited(audit, () => this.hqInsertRow(command), (inserted) => ({ status: 201, body: { command: inserted } }));
  }

  hqInsertRow(command) {
    this.ctx.storage.sql.exec(
      HQ_INSERT,
      command.id,
      command.status,
      command.ownerSlug,
      command.division,
      command.createdAt,
      JSON.stringify(command),
    );
    return command;
  }

  // T5 : clé d'idempotence lue dans le JSON existant (aucune nouvelle table ni colonne). Lecture et
  // insertion dans le même appel synchrone du Durable Object : deux POST simultanés ne créent qu'une
  // commande.
  hqInsertIdempotent(command, audit) {
    return this.hqAudited(audit, () => {
      const rows = this.ctx.storage.sql.exec(
        "SELECT body FROM hq_command WHERE json_extract(body, '$.idempotencyKey') = ? AND json_extract(body, '$.createdBy') = ? LIMIT 1",
        command.idempotencyKey,
        command.createdBy,
      ).toArray();
      if (rows.length) return { created: false, command: JSON.parse(rows[0].body) };
      this.hqInsertRow(command);
      return { created: true, command };
    }, (stored) => {
      if (stored.created) return { status: 201, body: { outcome: "created", command: stored.command } };
      if (sameIdempotentCommand(stored.command, command)) return { status: 200, body: { outcome: "duplicate", command: stored.command } };
      return { status: 409, body: { outcome: "conflict", error: "Cette clé d'idempotence a déjà servi pour une autre commande." } };
    });
  }

  hqReplace(command) {
    this.ctx.storage.sql.exec(
      HQ_UPDATE,
      command.status,
      command.ownerSlug,
      command.division,
      JSON.stringify(command),
      command.id,
    );
    return command;
  }

  hqApply(id, decision) {
    if (decision.persist) this.hqReplace(decision.command);
    return { status: decision.http, body: decision.body };
  }

  // Lecture, décision et écriture de la commande + entrée d'audit : une seule transaction.
  hqDecide(id, decide, audit) {
    return this.hqAudited(audit, () => this.hqApply(id, decide(this.hqGet(id))), (response) => response);
  }

  hqClaim(id, options, audit) {
    return this.hqDecide(id, (command) => decideClaim(command, options), audit);
  }

  // T13 (lot 2) : balayage des baux expirés, synchrone et transactionnel (lecture + écriture).
  // B2 : chaque expiration est journalisée dans la même transaction (échec du journal = rien n'expire).
  hqSweep(now, audit) {
    return this.ctx.storage.transactionSync(() => {
      const rows = this.ctx.storage.sql.exec("SELECT body FROM hq_command WHERE status IN ('dispatched', 'running')").toArray();
      let count = 0;
      for (const row of rows) {
        const previous = JSON.parse(row.body);
        const next = expireLease(previous, { now });
        if (next) {
          this.hqReplace(next);
          if (audit) this.hqAuditAppend(auditFinish(audit, { status: 200, body: { outcome: `lease-expired:${previous.status}->${next.status}`, command: next } }));
          count += 1;
        }
      }
      return count;
    });
  }

  hqHeartbeat(id, input, options, audit) {
    return this.hqDecide(id, (command) => decideHeartbeat(command, input, options), audit);
  }

  hqInterrupt(id, options, audit) {
    return this.hqDecide(id, (command) => decideInterrupt(command, options), audit);
  }

  // Revue PR #21 : approbation CEO liée à l'action et autorisation au moment de l'action, chacune
  // lue, décidée et écrite avec son entrée d'audit dans une seule transaction (usage unique garanti).
  // t146u (A3b) : réassignation ou délégation par un humain autorisé, transactionnelle avec l'audit.
  hqAssign(id, input, options, audit) {
    return this.hqDecide(id, (command) => decideAssign(command, input, options), audit);
  }

  // t148u : demande d'approbation (agent) et refus (CEO), transactionnels avec l'audit.
  hqRequestApproval(id, input, options, audit) {
    return this.hqDecide(id, (command) => decideRequestApprovalCommand(command, input, options), audit);
  }

  hqReject(id, input, options, audit) {
    return this.hqDecide(id, (command) => decideRejectCommand(command, input, options), audit);
  }

  hqApprove(id, input, options, audit) {
    return this.hqDecide(id, (command) => decideApproveCommand(command, input, options), audit);
  }

  hqAuthorize(id, input, options, audit) {
    return this.hqDecide(id, (command) => decideAuthorizeCommand(command, input, options), audit);
  }

  hqComplete(id, input, options, audit) {
    return this.hqDecide(id, (command) => decideCompletion(command, input, options), audit);
  }

  hqMissionList() {
    return this.ctx.storage.sql.exec(HQ_MISSION_SELECT).toArray().map((row) => JSON.parse(row.body));
  }

  hqMissionGet(id) {
    const rows = this.ctx.storage.sql.exec("SELECT body FROM hq_mission WHERE id = ?", id).toArray();
    if (!rows.length) return null;
    return JSON.parse(rows[0].body);
  }

  hqMissionInsert(mission, audit) {
    return this.hqAudited(audit, () => {
      this.ctx.storage.sql.exec(HQ_MISSION_INSERT, mission.id, mission.status, mission.ownerSlug, mission.createdAt, JSON.stringify(mission));
      return mission;
    }, (inserted) => ({ status: 201, body: { mission: inserted } }));
  }

  hqMissionReplace(mission) {
    this.ctx.storage.sql.exec(HQ_MISSION_UPDATE, mission.status, mission.ownerSlug, JSON.stringify(mission), mission.id);
    return mission;
  }

  // E1 (banc phase 5) : les commandes d'une mission sont lues par identifiant, sans la fenêtre de
  // 200 de hqList (au-delà, un livrable légitime était refusé : « commande introuvable »).
  hqMissionCommands(mission) {
    if (!mission) return [];
    const ids = [...new Set((mission.tasks || []).map((task) => task.commandId).filter(Boolean))];
    return ids.map((commandId) => this.hqGet(commandId)).filter(Boolean);
  }

  // Lot 2 (cohérence) : lecture, décision et écritures mission + commande dans une seule
  // transaction SQLite. Une panne entre deux écritures annule tout (avant : la commande restait
  // écrite sans la mission, p. ex. commande orpheline ou commande done sans livrable).
  // B2 : l'entrée d'audit est ajoutée dans la même transaction que mission + commande.
  hqMissionOperate(id, operation, input, actorId, options = {}, audit = null) {
    try {
      const result = this.ctx.storage.transactionSync(() => {
        const mission = this.hqMissionGet(id);
        const decided = runMissionOperation(mission, this.hqMissionCommands(mission), operation, input || {}, { ...options, actorId });
        if (decided.insertCommand) this.hqInsertRow(decided.command);
        else if (decided.replaceCommand && decided.command) this.hqReplace(decided.command);
        if (decided.changed && decided.mission) this.hqMissionReplace(decided.mission);
        if (audit) {
          this.hqAuditAppend(auditFinish(audit, {
            status: decided.httpStatus || 200,
            body: { mission: decided.mission || mission, reason: decided.reason, error: decided.error, attemptId: decided.attemptId },
          }));
        }
        return decided;
      });
      return { ok: true, result };
    } catch (error) {
      return { ok: false, status: error.status || 500, error: error.message || "Erreur" };
    }
  }

  read() {
    const rows = this.ctx.storage.sql.exec("SELECT body FROM company WHERE id = 'main'").toArray();
    if (!rows.length) {
      const state = freshState();
      this.write(state);
      return state;
    }
    return JSON.parse(rows[0].body);
  }

  write(state) {
    this.ctx.storage.sql.exec(
      "INSERT INTO company (id, body) VALUES ('main', ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body",
      JSON.stringify(state),
    );
  }

  consume(key, now, maxRequests = API_LIMITS.maxRequests, windowMs = API_LIMITS.windowMs) {
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS rate (key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL)",
    );
    this.ctx.storage.sql.exec("DELETE FROM rate WHERE window_start < ?", now - Math.max(windowMs, RATE_RETENTION_MS));
    const rows = this.ctx.storage.sql.exec("SELECT window_start, count FROM rate WHERE key = ?", key).toArray();
    const current = rows.length ? { windowStart: Number(rows[0].window_start), count: Number(rows[0].count) } : null;
    const next = nextWindow(current, now, windowMs);
    this.ctx.storage.sql.exec(
      "INSERT INTO rate (key, window_start, count) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET window_start = excluded.window_start, count = excluded.count",
      key,
      next.windowStart,
      next.count,
    );
    if (next.count <= maxRequests) return { allowed: true, retryAfter: 0 };
    const retryAfter = Math.max(1, Math.ceil((next.windowStart + windowMs - now) / 1000));
    return { allowed: false, retryAfter };
  }

  apply(kind, payload) {
    try {
      if (kind === "reset") {
        if (payload.actorId !== "ceo") return { status: 403, error: "Seul le CEO recommence la journée de démonstration." };
        const state = freshState();
        this.write(state);
        return { state };
      }
      const state = this.read();
      if (kind === "decision") decide(state, payload.taskId, payload.actorId, payload.decision, payload.note);
      else if (kind === "execute") execute(state, payload.taskId, payload.actorId);
      else if (kind === "call") logCall(state, payload.taskId, payload.actorId, payload.outcome, payload.note);
      else if (kind === "command") issueCommand(state, payload.actorId, payload.text, payload.liveProspects);
      else return { status: 400, error: "Action inconnue" };
      this.write(state);
      return { state };
    } catch (error) {
      return { status: error.status || 500, error: error.message || "Erreur" };
    }
  }
}

async function playbookCatalog(request, env) {
  const response = await env.ASSETS.fetch(new URL("/playbooks.json", request.url));
  if (!response.ok) return [];
  return response.json();
}

export function hqDurableStore(company) {
  return {
    auditAppend: (entry) => company.hqAuditAppend(entry),
    auditList: (limit) => company.hqAuditList(limit),
    sweep: (now, audit) => company.hqSweep(now instanceof Date ? now.toISOString() : now, audit || null),
    list: (filter) => company.hqList(filter),
    get: (id) => company.hqGet(id),
    insert: (command, audit) => company.hqInsert(command, audit || null),
    insertIdempotent: (command, audit) => company.hqInsertIdempotent(command, audit || null),
    replace: (command) => company.hqReplace(command),
    claim: (id, options, audit) => company.hqClaim(id, options, audit || null),
    heartbeat: (id, input, options, audit) => company.hqHeartbeat(id, input, options, audit || null),
    interrupt: (id, options, audit) => company.hqInterrupt(id, options, audit || null),
    complete: (id, input, options, audit) => company.hqComplete(id, input, options, audit || null),
    approve: (id, input, options, audit) => company.hqApprove(id, input, options, audit || null),
    assign: (id, input, options, audit) => company.hqAssign(id, input, options, audit || null),
    requestApproval: (id, input, options, audit) => company.hqRequestApproval(id, input, options, audit || null),
    reject: (id, input, options, audit) => company.hqReject(id, input, options, audit || null),
    authorize: (id, input, options, audit) => company.hqAuthorize(id, input, options, audit || null),
    missionList: () => company.hqMissionList(),
    missionGet: (id) => company.hqMissionGet(id),
    missionInsert: (mission, audit) => company.hqMissionInsert(mission, audit || null),
    missionOperate: async (id, operation, input, actorId, options, audit) => {
      const stored = await company.hqMissionOperate(id, operation, input, actorId, options || {}, audit || null);
      if (!stored?.ok) {
        const error = new Error(stored?.error || "Erreur");
        error.status = stored?.status || 500;
        throw error;
      }
      return stored.result;
    },
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!url.pathname.startsWith("/api/")) {
        const asset = await env.ASSETS.fetch(request);
        const headers = new Headers(asset.headers);
        if (url.pathname.endsWith(".webmanifest") && asset.ok) {
          headers.set("Content-Type", "application/manifest+json; charset=utf-8");
        }
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Referrer-Policy", "no-referrer");
        headers.set("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
        return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
      }

      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const limiter = env.COMPANY.get(env.COMPANY.idFromName(RATE_OBJECT_NAME));
      const ipLimit = await limiter.consume(rateKey({ ip }), Date.now(), API_LIMITS.maxRequestsPerIp);
      if (!ipLimit.allowed) return json(429, { error: "Trop de requêtes." }, { "Retry-After": String(ipLimit.retryAfter) });

      if (routeAccess(url.pathname, request.method) === "public") {
        if (url.pathname === "/api/health") return json(200, { ok: true, company: COMPANY.legalName, accessMode: "cloudflare-access" });
        if (request.method === "GET" && url.pathname === "/api/sites") return json(200, { sites: await probeProductSites() });
        if (url.pathname.startsWith("/api/playbooks/")) {
          const id = url.pathname.split("/").pop();
          if (!/^[a-z0-9-]+$/.test(id)) return json(404, { error: "Playbook introuvable" });
          const file = await env.ASSETS.fetch(new URL(`/knowledge/${id}.md`, request.url));
          if (!file.ok) return json(404, { error: "Playbook introuvable" });
          return json(200, { id, body: await file.text() });
        }
        return json(404, { error: "Introuvable" });
      }

      const identity = await authenticate(request, env);
      assertServiceRoute(identity, url.pathname);
      const emailLimit = await limiter.consume(rateKey({ email: identity.email }), Date.now());
      if (!emailLimit.allowed) return json(429, { error: "Trop de requêtes." }, { "Retry-After": String(emailLimit.retryAfter) });

      const company = env.COMPANY.get(env.COMPANY.idFromName(identity.orgId));

      if (url.pathname.startsWith("/api/admin/")) {
        if (!isBackupExportPath(url.pathname)) return json(404, { error: "Introuvable" });
        try {
          assertBackupCsrf(request, url);
          assertBackupActor(identity);
          const backupLimit = await limiter.consume(
            backupExportRateKey(identity),
            Date.now(),
            BACKUP_EXPORT_LIMITS.maxRequests,
            BACKUP_EXPORT_LIMITS.windowMs,
          );
          if (!backupLimit.allowed) {
            company.hqAuditAppend(backupAuditEntry({ identity, status: 429 }));
            return json(429, { error: "Trop de requêtes." }, { "Retry-After": String(backupLimit.retryAfter) });
          }
          const keys = readBackupSecrets(env);
          const payload = await readJson(request);
          const sealed = await company.hqBackupExport(identity, payload?.reason, keys);
          const filename = backupExportFilename(sealed.manifest.orgId, sealed.manifest.exportedAt);
          return new Response(JSON.stringify(sealed), {
            status: 200,
            headers: {
              ...jsonHeaders,
              "Content-Disposition": `attachment; filename="${filename}"`,
            },
          });
        } catch (error) {
          if (identity?.actorId && identity?.orgId && error.status) {
            try {
              company.hqAuditAppend(backupAuditEntry({ identity, status: error.status }));
            } catch {
              // L'échec du journal ne doit pas masquer le refus d'origine.
            }
          }
          throw error;
        }
      }

      if (url.pathname.startsWith("/api/hq/")) {
        // t148u : approbation et refus depuis le Bureau = POST same-origin uniquement (CSRF).
        // Refus journalisé ; rien n'est lu ni écrit sur la commande.
        if (isDecisionPath(url.pathname) || isRoutinesRunPath(url.pathname)) {
          try {
            assertSameOriginPost(request, url);
          } catch (error) {
            try {
              await company.hqAuditAppend(auditFinish(auditBase({ method: request.method, pathname: url.pathname, body: null, actorId: identity.actorId, scopes: identity.scopes, human: identity.human === true, orgId: identity.orgId, clock: new Date() }), { status: error.status || 403, body: { outcome: "csrf-refused", error: error.message } }));
            } catch {
              // L'échec du journal ne doit pas masquer le refus.
            }
            throw error;
          }
        }
        if (request.method === "POST" && isRoutinesRunPath(url.pathname)) {
          if (identity.human !== true || identity.actorId !== "ceo") {
            return json(403, { error: "Seul le CEO lance les routines." });
          }
          const payload = await readJson(request);
          const taskIds = Array.isArray(payload.taskIds) && payload.taskIds.length ? payload.taskIds.map(String) : [...FIRST_WAVE];
          const ledger = await company.hqRoutinesLedger();
          const launched = await launchRoutines({
            taskIds,
            force: true,
            env: { ...env, CENTRE_ORIGIN: url.origin },
            actorId: "office-klirline",
            store: hqDurableStore(company),
            getState: async () => company.read(),
            allowBwn: false,
            readLedger: () => ledger,
            writeLedger: async (next) => {
              await company.hqRoutinesSave(next);
              Object.assign(ledger, next);
            },
          });
          return json(200, launched);
        }
        const payload = request.method === "GET" ? {} : await readJson(request);
        // T5 : l'en-tête Idempotency-Key vaut idempotencyKey ; deux valeurs différentes sont refusées.
        const headerKey = request.headers.get("Idempotency-Key");
        if (headerKey != null && request.method === "POST" && payload && typeof payload === "object") {
          if (payload.idempotencyKey != null && String(payload.idempotencyKey) !== headerKey) {
            return json(400, { error: "Idempotency-Key et idempotencyKey diffèrent." });
          }
          payload.idempotencyKey = headerKey;
        }
        const result = await dispatchHq(
          hqDurableStore(company),
          {
            method: request.method,
            pathname: url.pathname,
            searchParams: url.searchParams,
            body: payload,
            actorId: identity.actorId,
            scopes: identity.scopes,
            human: identity.human === true,
            orgId: identity.orgId,
            email: identity.human === true ? identity.email : null,
            ceoApprovers: parseApproverEmails(env.CEO_APPROVER_EMAILS),
          },
        );
        return json(result.status, result.body);
      }

      const catalog = await playbookCatalog(request, env);
      const prospectSource = await loadProspectSource(env);
      const viewOf = (state) => ({ ...present(state, identity.actorId, catalog, "cloudflare-access"), prospectSource });

      if (request.method === "GET" && url.pathname === "/api/bootstrap") {
        return json(200, viewOf(await company.read()));
      }

      let kind = null;
      if (request.method === "POST" && url.pathname === "/api/decision") kind = "decision";
      if (request.method === "POST" && url.pathname === "/api/execute") kind = "execute";
      if (request.method === "POST" && url.pathname === "/api/call") kind = "call";
      if (request.method === "POST" && url.pathname === "/api/command") kind = "command";
      if (request.method === "POST" && url.pathname === "/api/reset") kind = "reset";
      if (!kind) return json(404, { error: "Introuvable" });

      const payload = await readJson(request);
      payload.actorId = identity.actorId;
      if (kind === "command") payload.liveProspects = prospectSource.prospects;
      const result = await company.apply(kind, payload);
      if (result.error) return json(result.status || 500, { error: result.error });
      return json(200, viewOf(result.state));
    } catch (error) {
      return json(error.status || 500, { error: error.message || "Erreur" });
    }
  },
};
