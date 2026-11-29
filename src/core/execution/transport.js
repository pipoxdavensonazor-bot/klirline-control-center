// CORE — Transports vers l'API HQ du Centre. Un transport renvoie { status, body } et ne lève pas
// d'exception pour un statut HTTP : le fournisseur décide. Les en-têtes d'authentification sont
// fournis par une fonction et ne sont jamais conservés ni journalisés ici.

// Transport HTTP (Worker local ou distant). headers() renvoie les en-têtes d'identité.
export function httpTransport(baseUrl, headers, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("URL du Centre invalide.");
  return async (method, pathname, body) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${base}${pathname}`, {
        method,
        headers: { "content-type": "application/json", ...(await headers()) },
        body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
        signal: controller.signal,
      });
      const text = await response.text();
      let payload = {};
      try {
        payload = text ? JSON.parse(text) : {};
      } catch {
        payload = { error: `Réponse non JSON (${response.status}).` };
      }
      return { status: response.status, body: payload };
    } finally {
      clearTimeout(timer);
    }
  };
}

// Transport en mémoire : appelle directement dispatchHq (tests, horloge contrôlée).
export function inProcessTransport(dispatchHq, store, identity, clock = () => new Date()) {
  return async (method, pathname, body) => {
    const [path, query = ""] = pathname.split("?");
    try {
      return await dispatchHq(store, {
        method,
        pathname: path,
        searchParams: new URLSearchParams(query),
        body: method === "GET" ? null : (body ?? {}),
        actorId: identity.actorId,
        scopes: identity.scopes,
        human: identity.human === true,
        orgId: identity.orgId,
        now: clock(),
      });
    } catch (error) {
      return { status: error.status || 500, body: { error: error.message } };
    }
  };
}
