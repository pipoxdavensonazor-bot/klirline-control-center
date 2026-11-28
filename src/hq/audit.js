// Lot 2 : entrée du journal d'audit (acteur, organisation, mission, commande, tentative, action,
// horodatage, autorisation, résultat, empreinte du contenu, coût). Jamais de secret : ni
// claimToken, ni corps complet (seulement son empreinte SHA-256), ni jeton d'accès.
import { createHash } from "node:crypto";

const sha = (text) => `sha256-${createHash("sha256").update(String(text)).digest("hex")}`;

function contentHashOf(body) {
  if (!body || typeof body !== "object") return null;
  if (typeof body.presentedHash === "string") return body.presentedHash;
  const parts = ["body", "proof", "result", "text", "recipient"].filter((key) => typeof body[key] === "string").map((key) => [key, body[key]]);
  return parts.length ? sha(JSON.stringify(parts)) : null;
}

// B2 (revue PR #15) : l'entrée est construite en deux temps. auditBase (requête, avant l'écriture)
// est transmise au dépôt ; auditFinish (résultat) est appelée par le dépôt DANS la transaction de
// l'écriture : un échec du journal annule l'écriture (Durable Object : transactionSync).
export function auditBase({ method, pathname, body, actorId, scopes, human, orgId, clock, action }) {
  const path = String(pathname || "");
  return {
    at: clock.toISOString(),
    actorId: String(actorId || ""),
    orgId: orgId ?? null,
    missionId: path.match(/^\/api\/hq\/missions\/([^/]+)/)?.[1] || null,
    commandId: path.match(/^\/api\/hq\/commands\/([^/]+)/)?.[1] || null,
    attemptId: typeof body?.attemptId === "string" ? body.attemptId : null,
    action: action || `${method} ${path.replace(/hq-[0-9a-f-]{36}/g, ":commande").replace(/msn-[0-9a-f-]{36}/g, ":mission").replace(/tsk-[0-9a-z-]+/g, ":tache")}`,
    authorization: {
      scopes: Array.isArray(scopes) ? scopes.slice(0, 4) : null,
      human: human === true,
      override: typeof body?.overrideReason === "string" ? body.overrideReason.slice(0, 500) : null,
      approval: typeof body?.presentedHash === "string" ? body.presentedHash : null,
      idempotencyKey: typeof body?.idempotencyKey === "string" ? sha(body.idempotencyKey).slice(0, 23) : null,
    },
    contentHash: contentHashOf(body),
    costCents: typeof body?.costCents === "number" && Number.isSafeInteger(body.costCents) ? body.costCents : null,
  };
}

export function auditFinish(base, result) {
  return {
    ...base,
    missionId: base.missionId || result?.body?.mission?.id || null,
    commandId: base.commandId || result?.body?.command?.id || null,
    attemptId: base.attemptId || result?.body?.attemptId || result?.body?.command?.claim?.attemptId || null,
    result: { status: result?.status ?? 500, outcome: result?.body?.outcome || result?.body?.reason || null, error: result?.body?.error ? String(result.body.error).slice(0, 200) : null },
  };
}

export function auditEntry(request) {
  return auditFinish(auditBase(request), request.result);
}
