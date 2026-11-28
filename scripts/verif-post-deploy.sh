#!/usr/bin/env bash
# Vérification en LECTURE SEULE de centre.klirline.com (requêtes GET seulement ; aucune écriture,
# aucun secret affiché ni journalisé). Voir docs/livraison-1/PREDEPLOIEMENT.md et ROLLBACK.md.
#
# Usage :
#   scripts/verif-post-deploy.sh --avant                  avant la fusion (production = 45c701a + fiche)
#   scripts/verif-post-deploy.sh --apres <SHA-de-fusion>  après la fusion et le déploiement automatique
#   scripts/verif-post-deploy.sh --apres-rollback         après un rollback (ancien code attendu)
# Environnement (jamais affiché) :
#   CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET  jeton de service du poll (chargés sans écho, set +x)
#   CLOUDFLARE_API_TOKEN + CF_ACCOUNT_ID (facultatifs) lecture des déploiements Workers (GET)
#   GITHUB_TOKEN ou GH_TOKEN (facultatif)         lecture des check-runs GitHub (GET). Jamais affiché
#                                                 ni écrit dans le journal. Absent : le contrôle
#                                                 « Workers Builds du SHA » est non vérifiable, pas un échec.
#   BASELINE_VERSION (facultatif)                 version de référence (défaut : b3183e14-…, point de rollback)
#   VERIF_OUT (facultatif)                        dossier du journal (défaut : dossier courant)
# Sonde de version : GET /api/hq/audit avec le jeton machine → 404 = ancien code (45c701a, pas de
# route), 403 = nouveau code (journal réservé aux humains).
# Sortie : 0 = GO ; 1 = au moins un contrôle en échec = NO-GO (voir ROLLBACK.md).
set +x
set -u
MODE=${1:---apres}; SHA=${2:-}
BASE=${BASE:-https://centre.klirline.com}
ACC=${CF_ACCOUNT_ID:-}; WORKER=klirline-control-center
REPO=pipoxdavensonazor-bot/klirline-control-center
BASELINE=${BASELINE_VERSION:-b3183e14-4070-430f-850e-4dbb8026e9fc}
OUT="${VERIF_OUT:-.}/verif-$(date -u +%Y%m%dT%H%M%SZ)-${MODE#--}.log"
ok=0; ko=0; skipn=0
say(){ echo "$*" | tee -a "$OUT"; }
pass(){ ok=$((ok+1)); say "PASS  $1"; }
fail(){ ko=$((ko+1)); say "FAIL  $1"; }
skip(){ skipn=$((skipn+1)); say "SKIP  $1"; }
code(){ curl -sS -m 20 -o /dev/null -w '%{http_code}' "$@" 2>/dev/null || echo 000; }
authh(){ printf 'CF-Access-Client-Id: %s\nCF-Access-Client-Secret: %s\n' "$CF_ACCESS_CLIENT_ID" "$CF_ACCESS_CLIENT_SECRET"; }
case "$MODE" in --avant|--apres|--apres-rollback) ;; *) echo "mode inconnu : $MODE"; exit 2;; esac
say "== verif $MODE ${SHA:+sha=$SHA} $(date -u +%FT%TZ) UTC / $(date +%FT%T%z)"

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
  # 3. Sonde de version (lecture seule).
  c=$(code -H @<(authh) "$BASE/api/hq/audit")
  case "$MODE" in
    --apres) [ "$c" = 403 ] && pass "sonde /api/hq/audit -> 403 : nouveau code en ligne" || fail "sonde /api/hq/audit -> $c (attendu 403 ; 404 = ancien code)";;
    *) [ "$c" = 404 ] && pass "sonde /api/hq/audit -> 404 : code 45c701a en ligne" || fail "sonde /api/hq/audit -> $c (attendu 404 sur 45c701a)";;
  esac
  if [ "$MODE" = "--apres" ]; then
    for p in /api/hq/backup /api/hq/backup/export /api/hq/admin /api/hq/restore /api/hq/pitr; do
      c=$(code -H @<(authh) "$BASE$p"); case "$c" in 404|405|403) pass "aucune route $p (-> $c)";; *) fail "route $p répond $c";; esac
    done
  fi
fi

# 4. Version Cloudflare active (déploiements, lecture seule).
if [ -n "${CLOUDFLARE_API_TOKEN:-}" ] && [ -n "$ACC" ]; then
  cur=$(curl -sS -m 20 -H @<(printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN") "https://api.cloudflare.com/client/v4/accounts/$ACC/workers/scripts/$WORKER/deployments" 2>/dev/null \
    | python3 -c "import json,sys;x=json.load(sys.stdin)['result']['deployments'][0];v=x['versions'][0];print(x['id'],v['version_id'],v.get('percentage'),x.get('created_on'),(x.get('annotations') or {}).get('workers/triggered_by',''))" 2>/dev/null)
  say "INFO  déploiement actif : ${cur:-illisible} (référence $BASELINE)"
  ver=$(echo "$cur" | cut -d' ' -f2); pct=$(echo "$cur" | cut -d' ' -f3)
  case "$MODE" in
    --avant|--apres-rollback) [ "$ver" = "$BASELINE" ] && [ "$pct" = 100 ] && pass "version active = référence ($BASELINE) à 100 %" || fail "version active $ver ($pct %) ≠ référence $BASELINE";;
    --apres) [ -n "$ver" ] && [ "$ver" != "$BASELINE" ] && [ "$pct" = 100 ] && pass "nouvelle version active à 100 % ($ver)" || fail "version active inchangée ou partielle ($ver, $pct %)";;
  esac
else
  say "INFO  CLOUDFLARE_API_TOKEN ou CF_ACCOUNT_ID absent : version non lue (alternative : npx wrangler deployments list --name $WORKER, lecture seule)"
fi

# 5. Lien SHA de fusion → build (contrôles GitHub, lecture seule).
#    Le jeton (GITHUB_TOKEN ou GH_TOKEN) n'est jamais affiché ni écrit dans le journal (set +x déjà actif).
if [ "$MODE" = "--apres" ]; then
  if [ -z "$SHA" ]; then fail "SHA de fusion non fourni"; else
    GHTOK="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
    if [ -z "$GHTOK" ]; then
      skip "Workers Builds du SHA $SHA : non vérifiable (GITHUB_TOKEN/GH_TOKEN absent ; ce n'est pas un échec)"
    else
      ghtmp=$(mktemp)
      http=$(curl -sS -m 20 -o "$ghtmp" -w '%{http_code}' \
        -H "Authorization: Bearer ${GHTOK}" \
        -H "Accept: application/vnd.github+json" \
        -H "X-GitHub-Api-Version: 2022-11-28" \
        "https://api.github.com/repos/$REPO/commits/$SHA/check-runs?per_page=50" 2>/dev/null || echo 000)
      unset GHTOK
      HERE=$(cd "$(dirname "$0")" && pwd)
      wb=$(python3 "$HERE/verif-github-checks.py" summarize "$ghtmp" 2>/dev/null || true)
      verdict=$(python3 "$HERE/verif-github-checks.py" workers-ok "$ghtmp" "$WORKER" 2>/dev/null || echo unreadable)
      rm -f "$ghtmp"
      say "INFO  contrôles du SHA (HTTP $http) : ${wb:-aucun}"
      case "$http:$verdict" in
        200:success) pass "Workers Builds réussi pour $SHA";;
        200:failed) fail "Workers Builds non réussi pour $SHA (voir les contrôles ci-dessus)";;
        200:missing) fail "pas de contrôle Workers Builds pour $SHA";;
        *) skip "Workers Builds du SHA $SHA : non vérifiable (HTTP $http, $verdict ; ce n'est pas un échec)";;
      esac
    fi
    head=$(git ls-remote "https://github.com/$REPO.git" refs/heads/cursor/klirline-control-center 2>/dev/null | cut -f1)
    [ "$head" = "$SHA" ] && pass "tête du tronc = SHA de fusion" || fail "tête du tronc ($head) ≠ SHA de fusion"
  fi
fi
say "== bilan : $ok PASS, $ko FAIL, $skipn SKIP -> $([ $ko -eq 0 ] && echo GO || echo 'NO-GO : voir docs/livraison-1/ROLLBACK.md')"
exit $([ $ko -eq 0 ] && echo 0 || echo 1)
