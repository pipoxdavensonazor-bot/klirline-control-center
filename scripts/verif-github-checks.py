#!/usr/bin/env python3
"""Parse un JSON check-runs GitHub (sans jamais afficher de jeton).
Usage :
  verif-github-checks.py summarize <fichier.json>
  verif-github-checks.py workers-ok <fichier.json> <nom-du-worker>
Sortie summarize : une ligne « Nom_avec_underscores=conclusion … » (vide si pas de check_runs).
Sortie workers-ok : « success » | « failed » | « missing » | « unreadable »
"""
import json, sys

def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return None

def summarize(data):
    if not isinstance(data, dict):
        return ""
    runs = data.get("check_runs")
    if not isinstance(runs, list):
        return ""
    parts = []
    for c in runs:
        name = str(c.get("name") or "").replace(" ", "_")
        parts.append(f"{name}={c.get('conclusion')}")
    return " ".join(parts)

def workers_ok(data, worker):
    if not isinstance(data, dict) or not isinstance(data.get("check_runs"), list):
        return "unreadable"
    want = f"Workers Builds: {worker}"
    hits = [c for c in data["check_runs"] if c.get("name") == want]
    if not hits:
        return "missing"
    if any(c.get("conclusion") == "success" and c.get("status") == "completed" for c in hits):
        return "success"
    return "failed"

def main(argv):
    if len(argv) < 3:
        print("usage: verif-github-checks.py summarize|workers-ok <fichier> [worker]", file=sys.stderr)
        return 2
    cmd, path = argv[1], argv[2]
    data = load(path)
    if cmd == "summarize":
        print(summarize(data))
        return 0
    if cmd == "workers-ok":
        worker = argv[3] if len(argv) > 3 else "klirline-control-center"
        print(workers_ok(data, worker))
        return 0
    print("commande inconnue", file=sys.stderr)
    return 2

if __name__ == "__main__":
    sys.exit(main(sys.argv))
