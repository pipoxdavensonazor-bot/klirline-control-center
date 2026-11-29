#!/usr/bin/env bash
# Tests locaux de verif-post-deploy.sh (INF-PR17-05) : faux serveur 127.0.0.1, valeurs factices, aucun réseau.
# Vérifie les statuts explicites (EXPECTED-403 / EXPECTED-404 / FAIL), le code de sortie et l'absence de secret.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
W=$(mktemp -d); PORT=${VERIF_TEST_PORT:-18977}
STATE="$W/state.json"; echo '{"audit":403,"version":"x"}' > "$STATE"
python3 "$HERE/verif-post-deploy-mock.py" "$PORT" "$STATE" & SRV=$!
trap 'kill $SRV 2>/dev/null; rm -rf "$W"' EXIT
for i in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.1; done
SECRET="secret-factice-$(date +%s%N)"
fails=0; n=0
run(){ # nom état code_attendu motif_attendu motif_interdit args...
  local name=$1 state=$2 want=$3 must=$4 mustnot=$5; shift 5; n=$((n+1))
  echo "$state" > "$STATE"
  out=$(env -i PATH="$PATH" HOME="$W" BASE="http://127.0.0.1:$PORT" CF_API_BASE="http://127.0.0.1:$PORT/client/v4" VERIF_OUT="$W" \
    CF_ACCESS_CLIENT_ID="id-factice.access" CF_ACCESS_CLIENT_SECRET="$SECRET" ${VERIF_TEST_NO_CF:+VERIF_TEST_NO_CF=1} $([ -n "${VERIF_TEST_NO_CF:-}" ] || echo CLOUDFLARE_API_TOKEN="cf-$SECRET" CF_ACCOUNT_ID="acc-test") \
    bash "${VERIF_SCRIPT:-$HERE/verif-post-deploy.sh}" "$@" 2>&1); rc=$?
  local why=""
  [ "$rc" = "$want" ] || why="code $rc ≠ $want"
  [ -z "$must" ] || echo "$out" | grep -qE -- "$must" || why="$why ; motif absent : $must"
  [ -z "$mustnot" ] || ! echo "$out" | grep -qE -- "$mustnot" || why="$why ; motif interdit présent : $mustnot"
  if echo "$out" | grep -q "$SECRET" || grep -rq "$SECRET" "$W"/verif-*.log 2>/dev/null; then why="$why ; SECRET DANS LA SORTIE OU LE JOURNAL"; fi
  if [ -z "$why" ]; then echo "PASS  $name"; else fails=$((fails+1)); echo "FAIL  $name : $why"; echo "$out" | sed 's/^/        /' | tail -6; fi
}
L1=8c5b3800-4672-4f53-838d-40a95fe0c4bd; PROD=ef3cc483-e50d-439a-8ee3-949d1baa66b0; URG=b3183e14-4070-430f-850e-4dbb8026e9fc
run "R1 retour livraison 1 (8c5b3800, code nouveau) : EXPECTED-403, GO, code 0" "{\"audit\":403,\"version\":\"$L1\"}" 0 "EXPECTED-403.*livraison 1" "^FAIL" --apres-rollback livraison1
run "R2 retour livraison 1 vers ef3cc483 : GO, code 0" "{\"audit\":403,\"version\":\"$PROD\"}" 0 "EXPECTED-403" "^FAIL" --apres-rollback livraison1
run "R3 retour d'urgence (b3183e14, ancien code) : EXPECTED-404, GO, code 0" "{\"audit\":404,\"version\":\"$URG\"}" 0 "EXPECTED-404.*urgence" "^FAIL" --apres-rollback urgence
run "R4 livraison 1 attendue mais l'ancien code répond (404) : FAIL bloquant, code 1" "{\"audit\":404,\"version\":\"$L1\"}" 1 "FAIL.*ANCIEN code" "EXPECTED-" --apres-rollback livraison1
run "R5 urgence attendue mais le nouveau code répond (403) : FAIL bloquant, code 1" "{\"audit\":403,\"version\":\"$URG\"}" 1 "FAIL.*NOUVEAU code" "EXPECTED-" --apres-rollback urgence
run "R6 urgence : version active ≠ b3183e14 : FAIL, code 1" "{\"audit\":404,\"version\":\"$L1\"}" 1 "FAIL.*≠ version" "" --apres-rollback urgence
run "R7 déploiement partiel (50 %) : FAIL, code 1" "{\"audit\":403,\"version\":\"$L1\",\"pct\":50}" 1 "FAIL.*partiel" "" --apres-rollback livraison1
run "R8 --apres-rollback sans cible : refusé, code 2" "{\"audit\":403,\"version\":\"$L1\"}" 2 "cible obligatoire" "PASS" --apres-rollback
run "R9 --avant sur la production livraison 1 (ef3cc483) : EXPECTED-403, GO (plus de FAIL attendu)" "{\"audit\":403,\"version\":\"$PROD\"}" 0 "EXPECTED-403" "^FAIL" --avant
run "R10 poll en 500 : FAIL réel, code 1" "{\"audit\":403,\"version\":\"$L1\",\"poll\":500}" 1 "FAIL.*poll -> 500" "" --apres-rollback livraison1
run "R11 site ouvert sans Access (200) : FAIL réel, code 1" "{\"audit\":403,\"version\":\"$L1\",\"open\":true}" 1 "FAIL.*doit être protégé" "" --apres-rollback livraison1
run "R12 sonde d'audit en 500 : FAIL, code 1" "{\"audit\":500,\"version\":\"$L1\"}" 1 "FAIL.*attendu 403" "EXPECTED-" --apres-rollback livraison1
run "R13 mode inconnu : code 2" "{\"audit\":403,\"version\":\"$L1\"}" 2 "mode inconnu" "" --n-importe-quoi
run "R14 aucun « FAIL attendu » dans le script" "{\"audit\":403,\"version\":\"$L1\"}" 0 "" "FAIL attendu" --apres-rollback livraison1
echo "== bilan : $((n - fails))/$n PASS, $fails échec(s)"
exit $([ $fails -eq 0 ] && echo 0 || echo 1)
