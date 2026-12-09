#!/usr/bin/env bash
# manifest_diff.sh: read only. Diffs zk.money's published app manifest files (ZK_PROFILE) leaf by leaf against Oxide's
# bytes that manifest_pins.sh kept, then checks the resolver gateway at https://$OPERATOR_ID.$ZK_DOMAIN/health.
# Gate: every differing leaf lies inside the $DEPLOYMENT_ID entry, and the gateway answers 200.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
need DEPLOYMENT_ID OPERATOR_ID
check_accounts zk
oxide=$WORK/manifest_pins/files
[[ -f $oxide/apps/current.json ]] || die "Run manifest_pins.sh first"
bucket=$(zk_aws ssm get-parameter --name "$ZK_MANIFEST_BUCKET_FACT" --query Parameter.Value --output text)
rm -rf "$OUT/zk"
mkdir -p "$OUT/zk/apps"
ok=true
for file in releases.json apps/releases.json apps/current.json; do
  zk_aws s3 cp --only-show-errors "s3://$bucket/manifest/v$MAJOR_VERSION/$OXIDE_ENV/$file" "$OUT/zk/$file"
  diff=$OUT/${file//\//-}.diff.json
  node "$LIB/leafdiff.js" "$oxide/$file" "$OUT/zk/$file" > "$diff"
  outside=$(jq --arg d "$DEPLOYMENT_ID" '[.[] | select(.deployment != $d)] | length' "$diff")
  echo "$file: $(jq length "$diff") differing leaves, $outside outside $DEPLOYMENT_ID"
  jq -r '.[] | "  \(.path): \(.oxide) -> \(.zk)"' "$diff"
  ((outside == 0)) || ok=false
done
url=https://$OPERATOR_ID.$ZK_DOMAIN/health
code=$(curl -s -o "$OUT/health.body" -w '%{http_code}' --max-time 20 "$url") || code=000
echo "gateway $url: $code"
[[ $code == 200 ]] || ok=false
$ok && echo "manifest_diff: passed"
$ok
