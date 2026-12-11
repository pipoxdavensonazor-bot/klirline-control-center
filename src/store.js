import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freshState } from "./fresh-state.js";

export { freshState };

function moduleRoot() {
  try {
    const url = import.meta?.url;
    if (typeof url === "string" && url.length) {
      return path.resolve(path.dirname(fileURLToPath(url)), "..");
    }
  } catch {
    // Worker / bundler : import.meta.url peut être absent.
  }
  if (typeof process !== "undefined" && typeof process.cwd === "function") return process.cwd();
  return ".";
}

const root = moduleRoot();
const statePath = path.join(root, "data", "state.json");

export function dataPath(...parts) {
  return path.join(root, ...parts);
}

export function loadState() {
  if (!fs.existsSync(statePath)) {
    const state = freshState();
    saveState(state);
    return state;
  }
  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

export function saveState(state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

export function resetState() {
  const state = freshState();
  saveState(state);
  return state;
}
