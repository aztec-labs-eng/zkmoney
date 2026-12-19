#!/usr/bin/env bash
# pull_oxide_scope.sh: read only. Checks that Oxide's Etherplan root scope (OX_PROFILE) has no unfinished plan, then pulls
# its state and journal. The pulled scope is the only undo of rm_oxide_app.sh, so this refuses to overwrite one.
# Gate: no unfinished plan (planHash null, no transactions).
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts ox
[[ -d $OXIDE/etherplan/deployment ]] || die "No $OXIDE/etherplan: set OXIDE to an oxide checkout"
scope=$OUT/oxide-scope.json
[[ ! -e $scope ]] || die "$scope exists and is the undo of rm_oxide_app.sh: move it aside to pull again"
backend=$OUT/oxide-backend.json
jq --arg p "$SCOPE_PROJECT" --arg e "$SCOPE_ENVIRONMENT" --arg l "$SCOPE_LABEL" \
  '{kind: "aws"} + . + {scope: {project: $p, environment: $e, label: $l}}' "$OXIDE/etherplan/.backend/$OXIDE_ENV.json" > "$backend"
cd "$OXIDE/etherplan/deployment"
ox_env node "$OX_ETHERPLAN" unfinished --backend "$backend" --out "$OUT/oxide-unfinished-plan.json" > "$OUT/unfinished.json"
jq -e '.planHash == null and (.transactions | length) == 0' "$OUT/unfinished.json" > /dev/null ||
  die "Oxide's scope has an unfinished plan: $(jq -c '{planHash, transactions: (.transactions | length)}' "$OUT/unfinished.json")"
ox_env node "$OX_ETHERPLAN" state pull --backend "$backend" --out "$scope" > "$OUT/pull-report.json"
cp -p "$scope" "$OUT/oxide-scope.backup.json"
echo "pull_oxide_scope: no unfinished plan; pulled $(jq -r '"\(.records) records (\(.signedRecords) signed), \(.resources | length) resources"' "$OUT/pull-report.json"), last plan $(jq -r .state.lastPlanHash "$scope")"
