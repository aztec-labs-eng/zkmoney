#!/usr/bin/env bash
# records_export_convert.sh: exports Oxide's records for records_preflight.sh's selection from Oxide's release bucket
# (OX_PROFILE, read only) and converts them into zk.money's records (reads the bridges file and L1). Writes nothing
# remote; the export takes about 10 minutes. Gate: both tools succeed; prints their counts.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts ox
selection=$WORK/records_preflight/selection.json
[[ -f $selection ]] || die "Run records_preflight.sh first"
bucket=$(ox_aws ssm get-parameter --name "$OX_PARAMS/RELEASE_BUCKET" --query Parameter.Value --output text)
cd "$DEP"
echo "exporting from s3://$bucket ($OX_REGION)"
AWS_PROFILE=$OX_PROFILE node dist/cli.js export_oxide_records "$selection" "$bucket" "$OX_REGION" "$OUT/export.json" \
  > "$OUT/export-report.json" 2> "$OUT/export.err" || { tail -5 "$OUT/export.err" >&2; die "The export failed"; }
node dist/cli.js convert_oxide_records "$OUT/export.json" "$OUT/converted.json" \
  > "$OUT/convert-report.json" 2> "$OUT/convert.err" || { tail -5 "$OUT/convert.err" >&2; die "The conversion failed"; }
echo "export: $(jq -c '{pointers: (.pointers | length), objects, notFollowed: (.notFollowed | length)}' "$OUT/export-report.json")"
echo "records_export_convert: $(jq -c '{pointers, objects, conversions: (.conversions | length), unresolvedHistory: (.unresolvedHistory | length)}' "$OUT/convert-report.json")"
