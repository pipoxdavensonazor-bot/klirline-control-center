// t148u : protection CSRF des décisions prises depuis le Bureau (session Access par cookie).
// Même règle que l'export de sauvegarde (src/hq/backup-http.js, PR #20) : POST uniquement, en-tête
// Origin obligatoire et identique à l'origine de la requête ; si Sec-Fetch-Site est présent, il doit
// valoir same-origin. Appliquée par le Worker AVANT dispatchHq, quelle que soit l'identité.
export const DECISION_PATH = /^\/api\/hq\/commands\/[^/]+\/(approve|reject)$/;
export const ROUTINES_RUN_PATH = "/api/hq/routines/run";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function isDecisionPath(pathname) {
  return DECISION_PATH.test(String(pathname || ""));
}

export function isRoutinesRunPath(pathname) {
  return String(pathname || "") === ROUTINES_RUN_PATH;
}

export function assertSameOriginPost(request, url) {
  if (request.method !== "POST") fail(405, "Méthode non autorisée.");
  const originHeader = request.headers.get("Origin");
  if (!originHeader) fail(403, "Origine manquante : décision refusée.");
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
