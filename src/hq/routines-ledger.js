// Registre léger des routines auto. Sans store.js ni import.meta.url :
// le Worker (Durable Object) importe la capacité, qui ne doit pas tirer le disque Node.
import fs from "node:fs";
import path from "node:path";

function ledgerPath() {
  try {
    if (typeof process !== "undefined" && process.env?.HQ_ROUTINES_PATH) {
      return process.env.HQ_ROUTINES_PATH;
    }
    if (typeof process !== "undefined" && typeof process.cwd === "function") {
      return path.join(process.cwd(), "data", "hq-routines.json");
    }
  } catch {
    return null;
  }
  return null;
}

function dayKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function readRoutineLedger() {
  try {
    const file = ledgerPath();
    if (!file || typeof fs.existsSync !== "function" || !fs.existsSync(file)) return { runs: [] };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return { runs: Array.isArray(parsed.runs) ? parsed.runs : [] };
  } catch {
    return { runs: [] };
  }
}

export function writeRoutineLedger(ledger) {
  const file = ledgerPath();
  if (!file) throw new Error("Chemin du registre des routines indisponible.");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2));
  fs.renameSync(tmp, file);
  return ledger;
}

export async function writeRoutineLedgerAsync(ledger) {
  return writeRoutineLedger(ledger);
}

export function armedTaskIds(ledger = readRoutineLedger()) {
  if (!ledger.runs.length) return new Set();
  const today = dayKey();
  const latest = ledger.runs.reduce((max, run) => (String(run.day || "") > max ? String(run.day) : max), "");
  const day = ledger.runs.some((run) => run.day === today) ? today : latest;
  return new Set(ledger.runs.filter((run) => run.day === day).map((run) => run.taskId));
}
