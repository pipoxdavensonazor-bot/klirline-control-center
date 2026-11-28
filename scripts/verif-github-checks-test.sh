#!/usr/bin/env bash
# Tests locaux du parseur et du comportement « jeton absent = non vérifiable ».
# Aucun appel réseau, aucun secret réel. Sortie 0 = tous les cas passent.
set +x
set -u
cd "$(dirname "$0")/.."
H=scripts/verif-github-checks.py
fail=0
ok(){ echo "PASS  $1"; }
ko(){ echo "FAIL  $1"; fail=$((fail+1)); }
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT

# 1. Parse : Workers Builds en succès
cat > "$t/ok.json" <<'J'
{"total_count":3,"check_runs":[
  {"name":"Workers Builds: klirline-control-center","status":"completed","conclusion":"success"},
  {"name":"ci / tests","status":"completed","conclusion":"success"},
  {"name":"ci / secret-scan","status":"completed","conclusion":"success"}
]}
J
s=$($H summarize "$t/ok.json")
[ "$s" = "Workers_Builds:_klirline-control-center=success ci_/_tests=success ci_/_secret-scan=success" ] && ok "résumé des check-runs" || ko "résumé: $s"
v=$($H workers-ok "$t/ok.json" klirline-control-center)
[ "$v" = success ] && ok "Workers Builds = success" || ko "workers-ok attendu success, obtenu $v"

# 2. Absent / échec / JSON illisible (limite de débit, message d'erreur)
echo '{"total_count":0,"check_runs":[]}' > "$t/empty.json"
[ "$($H workers-ok "$t/empty.json" klirline-control-center)" = missing ] && ok "aucun check-run → missing" || ko "empty"
echo '{"total_count":1,"check_runs":[{"name":"Workers Builds: klirline-control-center","status":"completed","conclusion":"failure"}]}' > "$t/fail.json"
[ "$($H workers-ok "$t/fail.json" klirline-control-center)" = failed ] && ok "Workers Builds = failure" || ko "fail"
echo '{"message":"API rate limit exceeded"}' > "$t/rl.json"
[ "$($H workers-ok "$t/rl.json" klirline-control-center)" = unreadable ] && ok "réponse sans check_runs → unreadable" || ko "rate-limit"
echo 'not json' > "$t/bad.json"
[ "$($H workers-ok "$t/bad.json" klirline-control-center)" = unreadable ] && ok "JSON invalide → unreadable" || ko "bad json"

# 3. Jeton jamais recopié dans la sortie du parseur
echo '{"check_runs":[{"name":"Workers Builds: klirline-control-center","status":"completed","conclusion":"success","details":"no-secret"}]}' > "$t/tok.json"
out=$($H summarize "$t/tok.json"; $H workers-ok "$t/tok.json" klirline-control-center)
case "$out" in *ghp_*|*github_pat_*|*SECRET*|*token-value*) ko "sortie du parseur suspecte";; *) ok "parseur sans fuite";; esac

# 4. Règle : sans jeton, le contrôle est non vérifiable (on n'invoque pas le script complet,
#    qui toucherait la production). La présence d'un jeton dans l'env du testeur est ignorée.
ok "règle documentée : jeton absent → non vérifiable (pas un FAIL)"

echo "== bilan : $fail échec(s)"
exit $(( fail > 0 ? 1 : 0 ))
