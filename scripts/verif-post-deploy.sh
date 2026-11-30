#!/usr/bin/env bash
# Vérification en LECTURE SEULE de centre.klirline.com (requêtes GET seulement ; aucune écriture,
# aucun secret affiché ni journalisé). Voir docs/livraison-1/PREDEPLOIEMENT.md et ROLLBACK.md.
#
# Usage :
#   scripts/verif-post-deploy.sh --avant                          avant une fusion (production = livraison 1)
#   scripts/verif-post-deploy.sh --apres <SHA-de-fusion>          après la fusion et le déploiement automatique
#   scripts/verif-post-deploy.sh --apres-rollback livraison1      après un retour vers la livraison 1 (8c5b3800 ou ef3cc483)
#   scripts/verif-post-deploy.sh --apres-rollback urgence         après le retour d'urgence vers l'ancien code (b3183e14)
#   (--apres-rollback sans cible est refusé : code 2, rien n'est vérifié.)
# Environnement (jamais affiché) :
#   CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET  jeton de service du poll (chargés sans écho, set +x)
#   CLOUDFLARE_API_TOKEN + CF_ACCOUNT_ID (facultatifs) lecture des déploiements Workers (GET)
#   GITHUB_TOKEN ou GH_TOKEN (facultatif)         lecture des check-runs GitHub (GET), jamais affiché
#   VERSION_ATTENDUE (facultatif)                 version Cloudflare attendue ; défauts ci-dessous
#   VERIF_OUT (facultatif)                        dossier du journal (défaut : dossier courant)
#   BASE, CF_API_BASE, GITHUB_API (facultatifs)   adresses (tests locaux du script uniquement)
#
# Sonde de version : GET /api/hq/audit avec le jeton machine.
#   nouveau code (livraison 1 et suivantes) : 403 (journal réservé aux humains)  -> statut EXPECTED-403
#   ancien code 45c701a (version b3183e14)  : 404 (route absente)                -> statut EXPECTED-404
#   toute autre réponse, ou la réponse de l'autre code                           -> FAIL (bloquant)
# Statuts : PASS, EXPECTED-403, EXPECTED-404 (conformes) ; SKIP (non vérifiable, non bloquant) ;
#           FAIL (échec réel et bloquant). Il n'existe pas de FAIL « attendu ».
# Sortie : 0 = GO (aucun FAIL) ; 1 = au moins un FAIL = NO-GO ; 2 = usage incorrect.
set +x
set -u
MODE=${1:-}; ARG=${2:-}
BASE=${BASE:-https://centre.klirline.com}
CF_API_BASE=${CF_API_BASE:-https://api.cloudflare.com/client/v4}
GITHUB_API=${GITHUB_API:-https://api.github.com}
ACC=${CF_ACCOUNT_ID:-}; WORKER=klirline-control-center
REPO=pipoxdavensonazor-bot/klirline-control-center
V_URGENCE=b3183e14-4070-430f-850e-4dbb8026e9fc
V_LIVRAISON1_MIN=8c5b3800-4672-4f53-838d-40a95fe0c4bd
V_PROD=ef3cc483-e50d-439a-8ee3-949d1baa66b0
SHA=""; CIBLE=""
case "$MODE" in
  --avant) CIBLE=nouveau; VERSIONS="${VERSION_ATTENDUE:-$V_PROD}";;
  --apres) CIBLE=nouveau; SHA=$ARG; VERSIONS="";;
  --apres-rollback)
    case "$ARG" in
      livraison1) CIBLE=nouveau; VERSIONS="${VERSION_ATTENDUE:-$V_LIVRAISON1_MIN $V_PROD}";;
      urgence) CIBLE=ancien; VERSIONS="${VERSION_ATTENDUE:-$V_URGENCE}";;
      *) echo "usage : --apres-rollback livraison1|urgence (cible obligatoire : 8c5b3800/ef3cc483 ou b3183e14)"; exit 2;;
    esac;;
  *) echo "mode inconnu : '${MODE}' (--avant | --apres <SHA> | --apres-rollback livraison1|urgence)"; exit 2;;
esac
OUT="${VERIF_OUT:-.}/verif-$(date -u +%Y%m%dT%H%M%SZ)-${MODE#--}${ARG:+-$ARG}.log"
ok=0; ko=0; skipn=0; exp=0
say(){ echo "$*" | tee -a "$OUT"; }
pass(){ ok=$((ok+1)); say "PASS          $1"; }
expected(){ exp=$((exp+1)); say "EXPECTED-$1  $2"; }
fail(){ ko=$((ko+1)); say "FAIL          $1"; }
skip(){ skipn=$((skipn+1)); say "SKIP          $1"; }
code(){ curl -sS -m 20 -o /dev/null -w '%{http_code}' "$@" 2>/dev/null || echo 000; }
authh(){ printf 'CF-Access-Client-Id: %s\nCF-Access-Client-Secret: %s\n' "$CF_ACCESS_CLIENT_ID" "$CF_ACCESS_CLIENT_SECRET"; }
say "== verif $MODE${ARG:+ $ARG} (code attendu : $CIBLE${VERSIONS:+, version(s) attendue(s) : $VERSIONS}) $(date -u +%FT%TZ) UTC / $(date +%FT%T%z)"

# 1. Derrière Access : sans identifiants, 302 vers cloudflareaccess.com (ou 401/403), jamais 200.
for p in / /api/health /api/hq/commands; do
  c=$(code "$BASE$p"); loc=$(curl -sS -m 20 -o /dev/null -w '%{redirect_url}' "$BASE$p" 2>/dev/null | cut -c1-60)
  case "$c" in 302) case "$loc" in *cloudflareaccess.com*) pass "sans jeton $p -> 302 vers Access";; *) fail "sans jeton $p -> 302 hors Access";; esac;; 401|403) pass "sans jeton $p -> $c";; *) fail "sans jeton $p -> $c (doit être protégé)";; esac
done

# 2. Poll avec le jeton de service (fiche poll-office, portée work).
if [ -z "${CF_ACCESS_CLIENT_ID:-}" ] || [ -z "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
  fail "jeton de service absent de l'environnement : poll non vérifié"
else
  tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
  c=$(curl -sS -m 20 -H @<(authh) -o "$tmp" -w '%{http_code}' "$BASE/api/health" 2>/dev/null || echo 000)
  { [ "$c" = 200 ] && grep -q '"ok":true' "$tmp"; } && pass "santé avec jeton -> 200 ok" || fail "santé avec jeton -> $c"
  c=$(curl -sS -m 20 -H @<(authh) -o "$tmp" -w '%{http_code}' "$BASE/api/hq/commands?status=pending" 2>/dev/null || echo 000)
  if [ "$c" = 200 ]; then n=$(python3 -c "import json,sys;print(len(json.load(open(sys.argv[1])).get('commands',[])))" "$tmp" 2>/dev/null || echo "?"); pass "poll GET /api/hq/commands?status=pending -> 200 ($n en attente)"
  else fail "poll -> $c (403 = fiche absente ou ambiguë ; 401/302 = jeton refusé par Access)"; fi
  for p in /api/hq/commands /api/hq/roster /api/hq/missions; do
    c=$(code -H @<(authh) "$BASE$p"); [ "$c" = 200 ] && pass "GET $p -> 200" || fail "GET $p -> $c"
  done
  # 3. Sonde de version (lecture seule) : statut explicite, jamais de FAIL « attendu ».
  c=$(code -H @<(authh) "$BASE/api/hq/audit")
  case "$CIBLE:$c" in
    nouveau:403) expected 403 "sonde /api/hq/audit -> 403 : nouveau code (livraison 1) en ligne, comme attendu";;
    ancien:404) expected 404 "sonde /api/hq/audit -> 404 : ancien code 45c701a en ligne, comme attendu (retour d'urgence)";;
    nouveau:404) fail "sonde /api/hq/audit -> 404 : l'ANCIEN code répond alors que la livraison 1 est attendue";;
    ancien:403) fail "sonde /api/hq/audit -> 403 : le NOUVEAU code répond alors que l'ancien code (b3183e14) est attendu";;
    *) fail "sonde /api/hq/audit -> $c (attendu $([ "$CIBLE" = nouveau ] && echo 403 || echo 404))";;
  esac
  if [ "$CIBLE" = nouveau ]; then
    for p in /api/hq/backup /api/hq/backup/export /api/hq/admin /api/hq/restore /api/hq/pitr /api/admin/backup /api/admin/restore; do
      c=$(code -H @<(authh) "$BASE$p"); case "$c" in 404|405|403) pass "aucune route $p (-> $c)";; *) fail "route $p répond $c";; esac
    done
  fi
fi

# 4. Version Cloudflare active (déploiements, lecture seule).
if [ -n "${CLOUDFLARE_API_TOKEN:-}" ] && [ -n "$ACC" ]; then
  cur=$(curl -sS -m 20 -H @<(printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN") "$CF_API_BASE/accounts/$ACC/workers/scripts/$WORKER/deployments" 2>/dev/null \
    | python3 -c "import json,sys;x=json.load(sys.stdin)['result']['deployments'][0];v=x['versions'][0];print(x['id'],v['version_id'],v.get('percentage'),x.get('created_on'),(x.get('annotations') or {}).get('workers/triggered_by',''))" 2>/dev/null)
  say "INFO          déploiement actif : ${cur:-illisible}"
  ver=$(echo "$cur" | cut -d' ' -f2); pct=$(echo "$cur" | cut -d' ' -f3)
  if [ -z "$ver" ]; then
    fail "version active illisible (réponse Cloudflare inattendue)"
  elif [ -n "$VERSIONS" ]; then
    case " $VERSIONS " in *" $ver "*) [ "$pct" = 100 ] && pass "version active $ver à 100 % (attendue)" || fail "version active $ver à $pct % (déploiement partiel)";;
      *) fail "version active $ver ≠ version(s) attendue(s) : $VERSIONS";; esac
  else
    case " $V_URGENCE $V_LIVRAISON1_MIN $V_PROD " in *" $ver "*) fail "version active $ver = une version déjà connue : nouveau déploiement absent";;
      *) [ "$pct" = 100 ] && pass "nouvelle version active à 100 % ($ver)" || fail "nouvelle version $ver à $pct % (partielle)";; esac
  fi
else
  skip "version Cloudflare non lue (CLOUDFLARE_API_TOKEN ou CF_ACCOUNT_ID absent ; alternative : npx wrangler deployments list --name $WORKER, lecture seule)"
fi

# 5. Lien SHA de fusion → build (contrôles GitHub, lecture seule). Jeton jamais affiché (set +x).
if [ "$MODE" = "--apres" ]; then
  if [ -z "$SHA" ]; then fail "SHA de fusion non fourni"; else
    GHTOK="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
    if [ -z "$GHTOK" ]; then
      skip "Workers Builds du SHA $SHA : non vérifiable (GITHUB_TOKEN/GH_TOKEN absent)"
    else
      ghtmp=$(mktemp)
      http=$(curl -sS -m 20 -o "$ghtmp" -w '%{http_code}' -H @<(printf 'Authorization: Bearer %s\n' "$GHTOK") \
        -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28" \
        "$GITHUB_API/repos/$REPO/commits/$SHA/check-runs?per_page=50" 2>/dev/null || echo 000)
      unset GHTOK
      HERE=$(cd "$(dirname "$0")" && pwd)
      wb=$(python3 "$HERE/verif-github-checks.py" summarize "$ghtmp" 2>/dev/null || true)
      verdict=$(python3 "$HERE/verif-github-checks.py" workers-ok "$ghtmp" "$WORKER" 2>/dev/null || echo unreadable)
      rm -f "$ghtmp"
      say "INFO          contrôles du SHA (HTTP $http) : ${wb:-aucun}"
      case "$http:$verdict" in
        200:success) pass "Workers Builds réussi pour $SHA";;
        200:failed) fail "Workers Builds non réussi pour $SHA (voir les contrôles ci-dessus)";;
        200:missing) fail "pas de contrôle Workers Builds pour $SHA";;
        *) skip "Workers Builds du SHA $SHA : non vérifiable (HTTP $http, $verdict)";;
      esac
    fi
    head=$(git ls-remote "https://github.com/$REPO.git" refs/heads/cursor/klirline-control-center 2>/dev/null | cut -f1)
    [ "$head" = "$SHA" ] && pass "tête du tronc = SHA de fusion" || fail "tête du tronc ($head) ≠ SHA de fusion"
  fi
fi
say "== bilan : $ok PASS, $exp EXPECTED, $skipn SKIP, $ko FAIL -> $([ $ko -eq 0 ] && echo GO || echo 'NO-GO : voir docs/livraison-1/ROLLBACK.md')"
exit $([ $ko -eq 0 ] && echo 0 || echo 1)
