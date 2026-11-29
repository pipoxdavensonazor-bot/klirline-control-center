export const API_LIMITS = {
  windowMs: 60_000,
  maxRequests: 60,
  // I5 (lot 2) : le filtre par IP, avant authentification, n'est qu'un garde-fou anti-inondation.
  // Le quota de 60/min est par identité (email humain ou machine:<id>). Avant, l'IP et l'identité
  // avaient la même limite : toutes les machines d'une même sortie réseau partageaient 60/min.
  maxRequestsPerIp: 600,
  maxBodyBytes: 32_768,
};

// Les compteurs d'export de sauvegarde vivent 1 h : ne pas les effacer avec la fenêtre de 60 s.
export const RATE_RETENTION_MS = 60 * 60 * 1000;

export const RATE_OBJECT_NAME = "api-rate";

export function rateKey({ email, ip } = {}) {
  if (email) return `email:${String(email).trim().toLowerCase()}`;
  return `ip:${ip || "unknown"}`;
}

export function nextWindow(record, now, windowMs = API_LIMITS.windowMs) {
  if (!record || now - record.windowStart >= windowMs) return { windowStart: now, count: 1 };
  return { windowStart: record.windowStart, count: record.count + 1 };
}

export function take(store, key, now, limits = API_LIMITS) {
  const next = nextWindow(store.get(key), now, limits.windowMs);
  store.set(key, next);
  if (next.count <= limits.maxRequests) return { allowed: true, retryAfter: 0 };
  const retryAfter = Math.max(1, Math.ceil((next.windowStart + limits.windowMs - now) / 1000));
  return { allowed: false, retryAfter };
}
