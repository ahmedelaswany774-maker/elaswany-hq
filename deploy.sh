#!/usr/bin/env bash
# نشر صفحة المقر على Netlify بأمر واحد.
#
#   ./deploy.sh                    # بيقرا التوكن من الخزنة (VAULT_DIR أو ~/.vault)
#   NETLIFY_TOKEN=nfp_xxx ./deploy.sh   # أو من متغيّر بيئة
#
# التوكن عمره ما بيتبعت ولا بيظهر فى أى مخرَج.
# بعد النشر بيتأكد إن الصفحة راجعة 200 قبل ما يقول "تم".
set -euo pipefail

SITE_ID="37252d05-a6e7-411f-967c-63267d28a857"
SITE_URL="https://elaswany-hq.netlify.app"
API="https://api.netlify.com/api/v1"
FILES=(index.html board.html 1-index.html faces.js desk_status.json)
VAULT_DIR="${VAULT_DIR:-$HOME/.vault}"
VAULT_ENTRY="netlify-pat-es-029-hq-d5acba"

cd "$(dirname "$0")"

TOKEN="${NETLIFY_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -r "$VAULT_DIR/$VAULT_ENTRY/password" ]; then
  TOKEN="$(tr -d '\n' < "$VAULT_DIR/$VAULT_ENTRY/password")"
fi
if [ -z "$TOKEN" ]; then
  echo "مفيش توكن: حط NETLIFY_TOKEN أو حط التوكن فى $VAULT_DIR/$VAULT_ENTRY/password" >&2
  exit 1
fi

for f in "${FILES[@]}"; do
  [ -f "$f" ] || { echo "ناقص ملف: $f" >&2; exit 1; }
done

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp "${FILES[@]}" "$tmp"/
( cd "$tmp" && zip -qr site.zip . )

echo "بنشر ${#FILES[@]} ملف على $SITE_URL …"
resp="$(curl -sS -X POST "$API/sites/$SITE_ID/deploys" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/zip" \
  --data-binary @"$tmp/site.zip")"

deploy_id="$(printf '%s' "$resp" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -1)"
if [ -z "$deploy_id" ]; then
  echo "النشر فشل: $(printf '%s' "$resp" | head -c 300)" >&2
  exit 1
fi
echo "deploy: $deploy_id"

state=""
for _ in $(seq 1 30); do
  sleep 3
  state="$(curl -sS -H "Authorization: Bearer $TOKEN" "$API/deploys/$deploy_id" \
    | sed -n 's/.*"state":"\([^"]*\)".*/\1/p' | head -1)"
  [ "$state" = "ready" ] && break
  [ "$state" = "error" ] && { echo "الـdeploy رجع error" >&2; exit 1; }
done
if [ "$state" != "ready" ]; then
  echo "الـdeploy لسه $state — مش جاهز" >&2
  exit 1
fi

code="$(curl -s -o /dev/null -w '%{http_code}' "$SITE_URL/")"
echo "الحالة: $state · $SITE_URL = $code"
[ "$code" = "200" ] || exit 1
