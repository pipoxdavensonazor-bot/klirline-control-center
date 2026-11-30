// Route HTTP d'export de sauvegarde (option 4B) : POST /api/admin/backup.
// Réservée côté serveur à un humain au rôle ceo, même organisation que l'objet ouvert.
// Aucune route de restauration n'est définie ici ni ailleurs dans le Worker.
export const BACKUP_EXPORT_PATH = "/api/admin/backup";

// 3 exports par heure et par identité (courriel + organisation).
export const BACKUP_EXPORT_LIMITS = {
  windowMs: 60 * 60 * 1000,
  maxRequests: 3,
};

const HEX_32 = /^[0-9a-f]{64}$/i;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function isBackupExportPath(pathname) {
  return pathname === BACKUP_EXPORT_PATH;
}

// POST same-origin uniquement : Origin obligatoire et identique à l'origine de la requête.
// Si Sec-Fetch-Site est présent, il doit valoir same-origin.
export function assertBackupCsrf(request, url) {
  if (request.method !== "POST") fail(405, "Méthode non autorisée.");
  const originHeader = request.headers.get("Origin");
  if (!originHeader) fail(403, "Origine manquante.");
  let origin;
  try {
    origin = new URL(originHeader).origin;
  } catch {
    fail(403, "Origine refusée.");
  }
  if (origin !== url.origin) fail(403, "Origine refusée.");
  const site = request.headers.get("Sec-Fetch-Site");
  if (site != null && String(site).toLowerCase() !== "same-origin") fail(403, "Origine refusée.");
}

// Clés S10 lues depuis les secrets du Worker. Aucune valeur n'est renvoyée ni journalisée.
export function readBackupSecrets(env = {}) {
  const encryptionKey = String(env.HQ_BACKUP_ENCRYPTION_KEY ?? "").trim();
  const authKey = String(env.HQ_BACKUP_AUTH_KEY ?? "").trim();
  if (!encryptionKey || !authKey) fail(503, "Les clés de sauvegarde ne sont pas configurées.");
  if (!HEX_32.test(encryptionKey) || !HEX_32.test(authKey)) fail(503, "Les clés de sauvegarde sont invalides.");
  return { encryptionKey: encryptionKey.toLowerCase(), authKey: authKey.toLowerCase() };
}

export function backupExportRateKey(identity = {}) {
  const orgId = String(identity.orgId || "unknown");
  const email = String(identity.email || "unknown").trim().toLowerCase();
  return `backup-export:${orgId}:${email}`;
}

export function backupExportFilename(orgId, exportedAt) {
  const safeOrg = String(orgId || "org").replace(/[^a-z0-9-]/gi, "").slice(0, 64) || "org";
  const safeAt = String(exportedAt || "export").replace(/[^0-9A-Z-]/gi, "").slice(0, 32) || "export";
  return `klirline-hq-backup-${safeOrg}-${safeAt}.json`;
}

// Contrôle d'acteur (humain ceo) avant lecture du corps et des clés.
export function assertBackupActor(identity = {}) {
  if (identity.human !== true || identity.service === true) fail(403, "Sauvegarde et restauration réservées à un humain.");
  if (String(identity.actorId || "") !== "ceo") fail(403, "Rôle non autorisé pour la sauvegarde.");
}

export function backupAuditEntry({ identity, status, contentHash = null }) {
  return {
    at: new Date().toISOString(),
    actorId: identity?.actorId || "unknown",
    orgId: identity?.orgId || "unknown",
    action: "backup.export",
    authorization: { human: identity?.human === true, service: identity?.service === true },
    result: { status },
    contentHash,
  };
}
