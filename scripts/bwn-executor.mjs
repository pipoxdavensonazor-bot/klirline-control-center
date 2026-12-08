// Processus séparé. Le Centre l'appelle par HTTP et ne partage pas sa rédaction.
// Aucune clé de modèle n'est lue. Les phrases ne font que reporter des chiffres
// déjà présents dans le contenu reçu.
import http from "node:http";
import { citedTokens, countTokens, datesOf, directionOf, readableText } from "../src/hq/bwn-text.js";
import { verifyClaim } from "../src/hq/bwn-verify.js";

const ACTORS = { klirline: "content", "atelier-nord": "redaction" };
const SUBJECTS = [
  [/\bunemployment rate\b/i, "le taux de chômage"],
  [/établis|etablis/i, "les établis"],
  [/\bwages?\b/i, "le salaire"],
  [/\bconstruction\b/i, "la construction"],
  [/\bquebec\b/i, "le Québec"],
  [/\bemployment\b/i, "l'emploi"],
];

function windows(text) {
  const cuts = [0];
  for (const match of text.matchAll(/\. (?=[A-ZÀ-Ÿ])|; /g)) cuts.push(match.index + match[0].length);
  cuts.push(text.length);
  const found = [];
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const quote = clip(text.slice(cuts[index], cuts[index + 1]).trim());
    if (quote.length >= 40 && (citedTokens(quote).length || countTokens(quote).length)) found.push(quote);
    if (found.length >= 40) break;
  }
  return found;
}

function clip(quote) {
  if (quote.length <= 500) return quote;
  const token = citedTokens(quote)[0] || countTokens(quote)[0];
  if (!token) return "";
  const at = quote.indexOf(token.raw);
  if (at < 0) return "";
  const start = Math.max(0, at - 180);
  const end = Math.min(quote.length, at + token.raw.length + 180);
  return quote.slice(start, end).trim();
}

function sentenceFor(quote) {
  const subject = SUBJECTS.find(([pattern]) => pattern.test(quote));
  const tokens = citedTokens(quote).length ? citedTokens(quote) : (subject ? countTokens(quote) : []);
  if (!tokens.length) return "";
  const direction = directionOf(quote);
  const verb = direction === "baisse"
    ? "indique une baisse :"
    : direction === "hausse"
      ? "indique une hausse :"
      : direction === "stable"
        ? "indique un niveau inchangé :"
        : "indique les valeurs :";
  const who = subject ? ` mentionne ${subject[1]} et` : "";
  const date = datesOf(quote)[0];
  return `Le passage relevé${who} ${verb} ${tokens.map((token) => token.raw).join(", ")}${date ? ` à la date ${date}` : ""}.`;
}

export function claimsFromContent(content) {
  const text = readableText(content);
  const ranked = windows(text)
    .map((quote) => ({ quote, sentence: sentenceFor(quote) }))
    .filter((item) => item.sentence && verifyClaim(item.sentence, [item.quote], content) === "")
    .sort((left, right) => score(right.quote) - score(left.quote));
  const claims = [];
  const seen = new Set();
  for (const item of ranked) {
    if (seen.has(item.sentence)) continue;
    seen.add(item.sentence);
    claims.push({ sentence: item.sentence, quotes: [item.quote] });
    if (claims.length >= 3) break;
  }
  return claims;
}

function score(quote) {
  const cited = citedTokens(quote);
  let value = cited.length >= 1 && cited.length <= 3 ? 2 : 0;
  if (SUBJECTS.some(([pattern]) => pattern.test(quote))) value += 2;
  if (directionOf(quote)) value += 1;
  return value;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1_500_000) reject(new Error("Corps trop grand."));
      else chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("JSON illisible."));
      }
    });
    req.on("error", reject);
  });
}

export function startExecutor(port = 0) {
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || new URL(req.url, "http://127.0.0.1").pathname !== "/execute") {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Introuvable" }));
      return;
    }
    try {
      const body = await readBody(req);
      const actorId = ACTORS[body.companyId];
      if (!actorId || !body.source?.content) {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Dossier incomplet." }));
        return;
      }
      const payload = {
        provider: "bwn-executor-local",
        model: "extracteur-chiffres",
        kind: "extracteur",
        actorId,
        claims: claimsFromContent(body.source.content),
      };
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: error.message || "Requête refusée." }));
    }
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

if (process.argv[1] && process.argv[1].endsWith("bwn-executor.mjs")) {
  const port = Number(process.env.PORT || 0);
  const server = await startExecutor(port);
  console.log(`bwn-executor http://127.0.0.1:${server.address().port}/execute`);
}
