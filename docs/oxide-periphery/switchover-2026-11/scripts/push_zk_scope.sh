#!/usr/bin/env bash
# push_zk_scope.sh: copies the scope pull_oxide_scope.sh pulled into zk.money's Etherplan backend (ZK_PROFILE; table,
# bucket and key from $ZK_FACTS/etherplan/*), then reads it back. Writes: zk.money's scope, which Etherplan only fills
# when it is empty. Gate: no unfinished plan in zk.money's scope before, and the read-back state equals Oxide's.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts zk
scope=$WORK/pull_oxide_scope/oxide-scope.json
[[ -f $scope ]] || die "Run pull_oxide_scope.sh first"
cd "$DEP"
backend=$(zk_env bash bash/etherplan/etherplan_backend_config.sh "$SCOPE_PROJECT" "$OXIDE_ENV")
[[ -f $backend ]] || die "No Etherplan backend for $OXIDE_ENV"
cp "$backend" "$OUT/zk-backend.json"
backend=$OUT/zk-backend.json
cd "$DEP/etherplan/deployment"
zk_env node "$ZK_ETHERPLAN" unfinished --backend "$backend" > "$OUT/unfinished-before.json"
jq -e '.planHash == null and (.transactions | length) == 0' "$OUT/unfinished-before.json" > /dev/null ||
  die "zk.money's scope has an unfinished plan"
zk_env node "$ZK_ETHERPLAN" state push --backend "$backend" --in "$scope" > "$OUT/push-report.json"
zk_env node "$ZK_ETHERPLAN" state pull --backend "$backend" --out "$OUT/zk-scope-after-push.json" > "$OUT/pull-after-push.json"
cmp -s <(jq -S .state "$scope") <(jq -S .state "$OUT/zk-scope-after-push.json") || die "The read-back state differs from Oxide's"
echo "push_zk_scope: pushed $(jq -r '"\(.records) records (\(.signedRecords) signed), \(.resources | length) resources"' "$OUT/push-report.json"); the read-back state equals Oxide's"
