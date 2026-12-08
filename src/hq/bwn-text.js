// Texte lisible et repères chiffrés partagés par la vérification.
// Le Centre ne rédige pas. L'exécuteur, processus séparé, importe ces repères
// pour copier des chiffres déjà présents. Il ne décide pas qu'une phrase est vraie.

export function readableText(raw) {
  return String(raw || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;|&#x0*a0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;|&#8212;/gi, "—")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => fromCode(Number(dec)))
    .replace(/\s+/g, " ")
    .trim();
}

function fromCode(code) {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return " ";
  try {
    return String.fromCodePoint(code);
  } catch {
    return " ";
  }
}

export function canonNumeric(raw) {
  let value = String(raw || "").normalize("NFKC").replace(/\u00a0/g, " ").trim().toLowerCase();
  value = value.replace(/\$/g, "").replace(/\s*(%|points?|pts?)\s*/g, "").replace(/\s/g, "");
  value = value.replace(/^\+/, "");
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) value = value.replace(/,/g, "");
  else if (/^-?\d+,\d+$/.test(value)) value = value.replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(value)) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Object.is(number, -0) ? "0" : String(number);
}

export function datesOf(text) {
  return [...String(text || "").matchAll(/\b20\d{2}-\d{2}-\d{2}\b/g)].map((match) => match[0]);
}

function richness(raw) {
  let score = raw.length;
  if (/%|\$/.test(raw)) score += 20;
  if (/[+-]/.test(raw) || /\d,\d{3}/.test(raw)) score += 10;
  return score;
}

export function numericTokens(text) {
  const withoutDates = String(text || "").replace(/\b20\d{2}-\d{2}-\d{2}\b/g, " ");
  const pattern = /[+-]?(?:\$\s*)?\d{1,3}(?:[ \u00a0,]\d{3})+(?:[.,]\d+)?%?|[+-]?(?:\$\s*)?\d+(?:[.,]\d+)?%?/g;
  const byCanon = new Map();
  for (const match of withoutDates.matchAll(pattern)) {
    const canon = canonNumeric(match[0]);
    if (canon == null) continue;
    const current = { raw: match[0], canon };
    const previous = byCanon.get(canon);
    if (!previous || richness(current.raw) > richness(previous.raw)) byCanon.set(canon, current);
  }
  return [...byCanon.values()];
}

function strongToken(raw, rateContext) {
  if (/%|\$/.test(raw)) return true;
  if (/[+-]/.test(raw) || /\d,\d{3}/.test(raw)) return true;
  return rateContext && String(canonNumeric(raw) || "").includes(".");
}

export function citedTokens(quote) {
  const rateContext = /percent|percentage|\bpoints?\b|\brate\b/i.test(quote);
  return numericTokens(quote).filter((token) => strongToken(token.raw, rateContext)).slice(0, 4);
}

export function countTokens(quote) {
  const cited = new Set(citedTokens(quote).map((token) => token.canon));
  return numericTokens(quote).filter((token) => {
    if (cited.has(token.canon) || /%|\$|[+-]/.test(token.raw)) return false;
    const number = Number(token.canon);
    if (!Number.isInteger(number) || number <= 0 || number >= 1000) return false;
    if (number >= 1900 && number <= 2099) return false;
    return true;
  }).slice(0, 2);
}

export function directionOf(quote) {
  const text = String(quote || "").replace(/\b20\d{2}-\d{2}-\d{2}\b/g, " ");
  const down = /\b(fell|decline[ds]?|decreas\w*)\b|(?<![\d.])-\d/.test(text);
  const up = /\b(rose|increas\w*|edged up)\b|(?<![\d.])\+\d/.test(text);
  const flat = /\bunchanged\b/i.test(text);
  if (down && !up && !flat) return "baisse";
  if (up && !down && !flat) return "hausse";
  if (flat && !down && !up) return "stable";
  return "";
}
