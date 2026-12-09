// Vérification d'un brouillon de courriel. Elle ne l'envoie pas.
// Règles du bureau : adresse d'une fiche, Klirline nommé, droit de retrait, séquence bornée.
import { THRESHOLDS } from "../policy.js";

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function verifyEmail(draft, context = {}) {
  const to = String(draft?.to || "").trim();
  const body = String(draft?.body || "");
  const subject = String(draft?.subject || "").trim();
  const known = (context.knownEmails || []).map((item) => String(item || "").trim().toLowerCase()).filter(Boolean);
  const touches = Number(context.touches || 0);
  const addressOk = ADDRESS.test(to) && known.includes(to.toLowerCase());
  const namesCompany = /klirline/i.test(body);
  const withdrawal = /\bSTOP\b/.test(body) || /retrait/i.test(body);
  const subjectOk = subject.length >= 3;
  const sequenceOk = touches < THRESHOLDS.maxEmailTouches;
  const attachment = /\.(?:exe|scr|bat|cmd)\b/i.test(body);
  const checks = [
    { id: "adresse", ok: addressOk, label: addressOk ? "Adresse présente sur une fiche" : "Adresse absente des fiches du centre" },
    { id: "identification", ok: namesCompany, label: namesCompany ? "Klirline est nommé" : "Klirline n'est pas nommé" },
    { id: "retrait", ok: withdrawal, label: withdrawal ? "Droit de retrait présent" : "Droit de retrait absent" },
    { id: "objet", ok: subjectOk, label: subjectOk ? "Objet présent" : "Objet absent" },
    { id: "sequence", ok: sequenceOk, label: sequenceOk ? "Séquence sous 4 touches" : "Séquence stoppée à 4 touches" },
    { id: "piece", ok: !attachment, label: attachment ? "Pièce exécutable refusée" : "Pas de pièce exécutable" },
  ];
  return { ok: checks.every((item) => item.ok), sent: false, checks };
}
