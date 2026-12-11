// Lance la première vague de routines auto et exige une preuve réelle.
import fs from "node:fs";
import { FIRST_WAVE, launchRoutines, readRoutineLedger } from "../src/hq/routines.js";
import { capacityReport } from "../src/hq/capacity.js";
import { fileHqStore } from "../src/hq/file-store.js";

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const env = {
  ...process.env,
  HQ_COMMANDS_PATH: process.env.HQ_COMMANDS_PATH || `${process.cwd()}/data/hq-commands-routines-test.json`,
  HQ_ROUTINES_PATH: process.env.HQ_ROUTINES_PATH || `${process.cwd()}/data/hq-routines-test.json`,
};

for (const file of [env.HQ_COMMANDS_PATH, env.HQ_ROUTINES_PATH]) {
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

process.env.HQ_COMMANDS_PATH = env.HQ_COMMANDS_PATH;
process.env.HQ_ROUTINES_PATH = env.HQ_ROUTINES_PATH;

const wave = FIRST_WAVE.filter((id) => id !== "bwn-brouillon" && id !== "tech-sante-sites");
const now = new Date();
const launched = await launchRoutines({ taskIds: wave, force: true, env: process.env, now });
assert(launched.count === wave.length, `vague incomplète ${launched.count}/${wave.length}`);
assert(launched.results.every((item) => item.status === "done" && item.proof?.summary), JSON.stringify(launched.results.map((item) => item.status)));

const again = await launchRoutines({ taskIds: wave, force: true, env: process.env, now });
assert(again.results.every((item) => item.duplicate === true), "la seconde passe n'est pas idempotente");

const store = fileHqStore();
const commands = await store.list({});
assert(commands.filter((item) => String(item.idempotencyKey || "").startsWith("routine:")).length >= wave.length, "commandes routine absentes");

const ledger = readRoutineLedger();
assert(ledger.runs.length >= wave.length, "registre vide");

const capacity = capacityReport();
assert(capacity.routinesArmedToday.length >= wave.length, `routines armées ${capacity.routinesArmedToday.length}`);
assert(capacity.postes.some((poste) => poste.tasks.some((task) => task.active)), "aucune tâche active dans la capacité");

for (const file of [env.HQ_COMMANDS_PATH, env.HQ_ROUTINES_PATH]) {
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

console.log(`OK — ${wave.length} routines auto lancées avec preuve`);
