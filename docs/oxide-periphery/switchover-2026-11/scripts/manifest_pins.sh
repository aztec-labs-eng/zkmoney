#!/usr/bin/env bash
# manifest_pins.sh: read only. Reads the three app manifest files Oxide last published, from the URL copy_oxide_manifest
# reads, keeps a copy of each, and writes the dispatch's pins to $WORK/manifest_pins/oxide_manifest_sha256.txt. Also lists
# zk.money's manifest prefix (ZK_PROFILE). Gate: all three files fetch and parse as JSON.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts zk
cd "$DEP"
site=$(node --input-type=module -e "import('./dist/lib/environment.js').then(m => console.log(m.deployEnvironment().oxide.site))")
[[ $site == "$OX_SITE" ]] || echo "note: the deployer reads Oxide's site at $site; targets/$TARGET.json's bridgeSite is $OX_SITE"
pins_file=$OUT/oxide_manifest_sha256.txt
if [[ -f $pins_file ]]; then cp "$pins_file" "$OUT/oxide_manifest_sha256.previous.txt"; fi
rm -rf "$OUT/files"
mkdir -p "$OUT/files/apps"
pins=()
for file in releases.json apps/releases.json apps/current.json; do
  curl -fsSL --max-time 60 "$site$file" -o "$OUT/files/$file"
  jq -e . "$OUT/files/$file" > /dev/null || die "$site$file is not JSON"
  pins+=("$file=$(sha256sum "$OUT/files/$file" | cut -c1-64)")
done
(IFS=,; printf '%s\n' "${pins[*]}") > "$pins_file"
bucket=$(zk_aws ssm get-parameter --name "$ZK_MANIFEST_BUCKET_FACT" --query Parameter.Value --output text)
prefix=manifest/v$MAJOR_VERSION/$OXIDE_ENV/
zk_aws s3api list-objects-v2 --bucket "$bucket" --prefix "$prefix" --query 'Contents[].Key' --output json > "$OUT/zk-manifest-prefix.json"
echo "oxide_manifest_sha256=$(cat "$pins_file")"
if [[ -f $OUT/oxide_manifest_sha256.previous.txt ]] && ! cmp -s "$pins_file" "$OUT/oxide_manifest_sha256.previous.txt"; then
  echo "CHANGED since the previous read: dispatch with the new pins"
fi
echo "manifest_pins: zk.money's s3://$bucket/$prefix holds $(jq -r 'if . == null or . == [] then "nothing" else join(", ") end' "$OUT/zk-manifest-prefix.json")"
