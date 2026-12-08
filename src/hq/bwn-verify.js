// Vérifie l'affirmation entière. Un fragment collé entre parenthèses ne suffit pas :
// les chiffres, la date et le sens de la variation doivent être dans la citation,
// et la prose hors citation doit porter elle-même ces chiffres.
import { datesOf, directionOf, numericTokens, readableText } from "./bwn-text.js";

const DIRECTION_WORDS = Object.freeze({
  baisse: /\b(baiss\p{L}*|diminu\p{L}*|recul\p{L}*)\b/iu,
  hausse: /\b(hausse\p{L}*|augment\p{L}*|gagn\p{L}*)\b/iu,
  stable: /\b(inchang\p{L}*|restés?|resté|stable|sans changement)\b/iu,
});

function residue(sentence, quotes) {
  let text = String(sentence || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/«[^»]*»/g, " ")
    .replace(/"[^"]*"/g, " ");
  for (const quote of quotes) text = text.split(quote).join(" ");
  return text.replace(/\s+/g, " ").trim();
}

export function verifyClaim(sentence, quotes, rawContent) {
  const line = String(sentence || "").trim();
  if (line.length < 20 || line.length > 500) return "Affirmation illisible.";
  if (!Array.isArray(quotes) || quotes.length < 1) return "Citation manquante.";
  const source = readableText(rawContent);
  const normalized = [];
  for (const quote of quotes) {
    const collapsed = String(quote || "").replace(/\s+/g, " ").trim();
    if (collapsed.length < 24 || collapsed.length > 500) return "Citation trop courte pour porter l'affirmation.";
    if (!source.includes(collapsed)) return "Citation absente du contenu récupéré.";
    normalized.push(collapsed);
  }
  const prose = residue(line, normalized);
  if (prose.replace(/[^\p{L}]/gu, "").length < 12) return "Affirmation incomplète.";
  if (/\b(tombera|pourrait|devrait|prévoit|prevoit)\b/iu.test(prose)) return "Prévision non sourcée.";
  const proseNumbers = numericTokens(prose);
  const allNumbers = numericTokens(line);
  if (allNumbers.length > 0 && proseNumbers.length === 0) return "Preuve limitée à un fragment cité.";
  const quoteText = normalized.join(" ");
  const supported = new Set(numericTokens(quoteText).map((token) => token.canon));
  for (const token of proseNumbers) {
    if (!supported.has(token.canon)) return "Un chiffre de l'affirmation n'est pas dans la citation.";
  }
  for (const date of datesOf(prose)) {
    if (!quoteText.includes(date)) return "Une date de l'affirmation n'est pas dans la citation.";
  }
  const movement = directionOf(quoteText);
  for (const [name, pattern] of Object.entries(DIRECTION_WORDS)) {
    if (pattern.test(prose) && movement !== name) return "Le sens de la variation n'est pas celui de la source.";
  }
  return "";
}

export function verifyAll(claims, rawContent) {
  if (!Array.isArray(claims) || claims.length < 1) return { ok: false, results: [], error: "Aucune affirmation complète." };
  if (claims.length > 8) return { ok: false, results: [], error: "Trop d'affirmations." };
  const results = claims.map((claim) => {
    const reason = verifyClaim(claim?.sentence, claim?.quotes, rawContent);
    return {
      sentence: String(claim?.sentence || ""),
      quotes: Array.isArray(claim?.quotes) ? claim.quotes.map((quote) => String(quote)) : [],
      accepted: reason === "",
      reason: reason || null,
    };
  });
  return { ok: results.every((item) => item.accepted), results, error: results.every((item) => item.accepted) ? "" : "Affirmation refusée." };
}
