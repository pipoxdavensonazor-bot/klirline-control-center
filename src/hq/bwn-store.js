import fs from "node:fs";
import path from "node:path";
import { dataPath } from "../store.js";

export function dossierPath(env = process.env) {
  return env.BWN_DOSSIER_PATH || dataPath("data", "bwn-dossiers.json");
}

function emptyOffice() {
  return { dossiers: [] };
}

export function readOffice(env = process.env) {
  const file = dossierPath(env);
  if (!fs.existsSync(file)) return emptyOffice();
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!parsed || !Array.isArray(parsed.dossiers)) {
    const error = new Error("Journal des dossiers illisible.");
    error.status = 500;
    throw error;
  }
  return parsed;
}

export function writeOffice(office, env = process.env) {
  const file = dossierPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(office, null, 2));
  fs.renameSync(tmp, file);
}

export function findDossier(id, env = process.env) {
  return readOffice(env).dossiers.find((item) => item.id === id) || null;
}

export function saveDossier(dossier, env = process.env) {
  const office = readOffice(env);
  const index = office.dossiers.findIndex((item) => item.id === dossier.id);
  if (index >= 0) office.dossiers[index] = dossier;
  else office.dossiers.push(dossier);
  writeOffice(office, env);
  return dossier;
}

export function findRevised(companyId, sha256, env = process.env) {
  return readOffice(env).dossiers.find((item) => item.companyId === companyId && item.status === "brouillon_revise" && item.source?.sha256 === sha256) || null;
}

export function liveSummary(env = process.env) {
  let office;
  try {
    office = readOffice(env);
  } catch {
    return null;
  }
  const rows = office.dossiers.filter((item) => item.companyId === "klirline");
  if (!rows.length) return null;
  const dossier = rows.slice().sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))[0];
  return {
    id: dossier.id,
    companyId: dossier.companyId,
    status: dossier.status,
    published: false,
    topic: dossier.topic,
    mandates: dossier.mandates || null,
    agents: dossier.agents || [],
    events: dossier.events || [],
    sentences: dossier.draft?.sentences || [],
    source: {
      url: dossier.source?.url || "",
      retrievedAt: dossier.source?.retrievedAt || "",
      sha256: dossier.source?.sha256 || "",
      bytes: dossier.source?.bytes || 0,
    },
    example: false,
  };
}

export function presentDossier(dossier) {
  return {
    id: dossier.id,
    companyId: dossier.companyId,
    status: dossier.status,
    published: false,
    topic: dossier.topic,
    url: `/api/hq/bwn/drafts/${dossier.id}`,
    draft: dossier.draft,
    source: dossier.source,
    execution: dossier.execution,
    mandates: dossier.mandates,
    agents: dossier.agents,
    events: dossier.events,
    claims: (dossier.claims || []).map((claim) => ({
      sentence: claim.sentence,
      accepted: claim.accepted,
      reason: claim.reason,
    })),
  };
}
