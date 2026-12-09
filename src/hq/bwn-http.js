import { companyById } from "./companies.js";
import { dossierResponse, runChain } from "./bwn-run.js";
import { findDossier, presentDossier } from "./bwn-store.js";

function denied(status, error) {
  return { status, body: { error } };
}

export async function handleBwn({ method, pathname, body, session, env = process.env }) {
  if (!session?.orgId) return denied(403, "Organisation absente de la fiche.");
  const company = companyById(session.orgId);
  if (!company) return denied(404, "Dossier introuvable.");
  if (!company.readers.includes(session.actorId)) return denied(403, "Lecture refusée pour cet acteur.");

  if (method === "POST" && pathname === "/api/hq/bwn/runs") {
    try {
      const result = await runChain({ session, url: body?.url, topic: body?.topic, env });
      return { status: result.status, body: dossierResponse(result) };
    } catch (error) {
      if (error.dossier) return { status: error.status || 500, body: { ...presentDossier(error.dossier), error: error.message } };
      return denied(error.status || 500, error.message || "Erreur");
    }
  }

  const match = String(pathname || "").match(/^\/api\/hq\/bwn\/drafts\/(dos_[a-f0-9]{16})$/);
  if (method === "GET" && match) {
    const dossier = findDossier(match[1], env);
    if (!dossier || dossier.companyId !== company.id) return denied(404, "Dossier introuvable.");
    return { status: 200, body: presentDossier(dossier) };
  }
  return denied(404, "Dossier introuvable.");
}
