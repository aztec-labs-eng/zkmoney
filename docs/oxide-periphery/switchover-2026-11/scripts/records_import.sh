#!/usr/bin/env bash
# records_import.sh [--verify-only]: imports the converted records into zk.money's records bucket (ZK_PROFILE), then
# downloads the whole bucket and checks it against the converted file. Writes: the records bucket, which must be empty
# and named by $ZK_FACTS/records/bucket; the import never overwrites and takes about 20 minutes.
# Gate: empty before; afterwards every object is byte-equal, every pointer equal, nothing else, no delete marker.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts zk
converted=$WORK/records_export_convert/converted.json
[[ -f $converted ]] || die "Run records_export_convert.sh first"
fact=$(zk_aws ssm get-parameter --name "$ZK_FACTS/records/bucket" --query Parameter.Value --output text)
[[ $fact == "$ZK_RECORDS_BUCKET" ]] || die "$ZK_FACTS/records/bucket names $fact, not $ZK_RECORDS_BUCKET"
counts() {
  # shellcheck disable=SC2016
  zk_aws s3api list-object-versions --bucket "$ZK_RECORDS_BUCKET" \
    --query '[length(Versions || `[]`), length(DeleteMarkers || `[]`)]' --output text
}
if [[ ${1:-} != --verify-only ]]; then
  read -r versions markers <<< "$(counts)"
  [[ $versions == 0 && $markers == 0 ]] ||
    die "$ZK_RECORDS_BUCKET is not empty ($versions versions, $markers delete markers): run with --verify-only to check it"
  cd "$DEP"
  echo "importing into s3://$ZK_RECORDS_BUCKET"
  AWS_PROFILE=$ZK_PROFILE node dist/cli.js import_oxide_records "$converted" "$ZK_RECORDS_BUCKET" \
    > "$OUT/import-report.json" 2> "$OUT/import.err" || { tail -5 "$OUT/import.err" >&2; die "The import failed"; }
  echo "import: $(jq -c . "$OUT/import-report.json")"
fi
rm -rf "$OUT/readback"
mkdir -p "$OUT/readback"
zk_aws s3 cp --recursive --only-show-errors "s3://$ZK_RECORDS_BUCKET/" "$OUT/readback/"
node "$LIB/verify_import.mjs" "$converted" "$OUT/readback" > "$OUT/import-verify.json" ||
  die "The bucket differs from the converted records: $(jq -c '{problems: (.problems | length), extra: (.extra | length)}' "$OUT/import-verify.json")"
read -r versions markers <<< "$(counts)"
echo "records_import: $(jq -r '"\(.objects) objects and \(.pointers) pointers read back equal; \(.bucketFiles) files"' "$OUT/import-verify.json"); $versions versions, $markers delete markers"
((markers == 0)) || die "The bucket holds delete markers"
