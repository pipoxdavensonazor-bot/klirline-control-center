// Dossier de mission, demandes, transmission, notifications, dépendances.
// Une dépendance qui reboucle est refusée. Rien ici n'appelle l'extérieur.

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function createDesk() {
  return { missions: [], requests: [], handoffs: [], notifications: [], edges: [] };
}

export function openMission(desk, { id, title, ownerId }, now = new Date()) {
  if (!id || !title || !ownerId) fail(400, "Dossier incomplet.");
  const existing = desk.missions.find((item) => item.id === id);
  if (existing) return { mission: existing, duplicate: true };
  const mission = { id, title, ownerId, files: [], openedAt: now.toISOString() };
  desk.missions.push(mission);
  return { mission, duplicate: false };
}

export function addFile(desk, { missionId, name, authorId, contentHash }, now = new Date()) {
  const mission = desk.missions.find((item) => item.id === missionId);
  if (!mission) fail(404, "Dossier introuvable.");
  if (!name || !authorId || !/^[0-9a-f]{64}$/.test(contentHash || "")) fail(400, "Fichier sans auteur ou sans empreinte.");
  const file = { name, authorId, contentHash, at: now.toISOString() };
  mission.files.push(file);
  return file;
}

export function requestAgent(desk, { fromId, toId, missionId, ask }, now = new Date()) {
  if (!fromId || !toId || fromId === toId) fail(400, "Demande illisible.");
  if (!desk.missions.some((item) => item.id === missionId)) fail(404, "Dossier introuvable.");
  const request = { id: `req-${desk.requests.length + 1}`, fromId, toId, missionId, ask: String(ask || "").slice(0, 500), at: now.toISOString(), status: "ouverte" };
  desk.requests.push(request);
  notify(desk, toId, `${fromId} demande : ${request.ask}`, now);
  return request;
}

export function handoff(desk, { fromId, toId, missionId, contentHash }, now = new Date()) {
  const file = desk.missions.find((item) => item.id === missionId)?.files.find((item) => item.contentHash === contentHash);
  if (!file) fail(409, "On ne transmet pas un livrable absent du dossier.");
  const pass = { fromId, toId, missionId, contentHash, at: now.toISOString() };
  desk.handoffs.push(pass);
  notify(desk, toId, `${fromId} transmet ${file.name}`, now);
  return pass;
}

export function notify(desk, agentId, message, now = new Date()) {
  const note = { agentId, message, at: now.toISOString(), read: false };
  desk.notifications.push(note);
  return note;
}

function reaches(edges, start, target, seen = new Set()) {
  if (start === target) return true;
  if (seen.has(start)) return false;
  seen.add(start);
  return edges.filter((edge) => edge.fromId === start).some((edge) => reaches(edges, edge.toId, target, seen));
}

export function depend(desk, { fromId, toId, missionId }) {
  if (!fromId || !toId || fromId === toId) fail(400, "Dépendance illisible.");
  if (reaches(desk.edges, toId, fromId)) fail(409, "Boucle de délégation refusée.");
  const edge = { fromId, toId, missionId };
  desk.edges.push(edge);
  return edge;
}
