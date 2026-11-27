#!/usr/bin/env bash
# rm_zk_bridges.sh [--plan-only]: removes the bridge resources (static_gates.sh's rm-from-zk.txt) from zk.money's copy of
# the scope (ZK_PROFILE), then plans zk.money's root in the pipeline's form. Writes: zk.money's scope, and each plan's
# object in zk.money's Etherplan bucket.
# Gate: before the rm, the scope is still the pushed copy; the plan is all reuse (rerun up to twice on a conflict).
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts zk
plan_only=false
if [[ ${1:-} == --plan-only ]]; then plan_only=true; fi
backend=$WORK/push_zk_scope/zk-backend.json
pushed=$WORK/push_zk_scope/zk-scope-after-push.json
vars=$WORK/static_gates/vars/zk-root.ethpvars
list=$WORK/static_gates/rm-from-zk.txt
for file in "$backend" "$pushed" "$vars" "$list"; do [[ -f $file ]] || die "No $file: run push_zk_scope.sh and static_gates.sh first"; done
param() { zk_aws ssm get-parameter --name "$ZK_PREFIX/$1" --query Parameter.Value --output text; }
deployers=$(param L1_DEPLOYERS)
max_spend=$(param DEPLOYMENT_MAX_SPEND_WEI)
named=$(jq -cn --arg p "$(param PORTAL_OWNER)" --arg n "$(param NAME_OWNER)" '{portalOwner: $p, nameOwner: $n}')
ep() { zk_env node "$ZK_ETHERPLAN" "$@"; }
cd "$DEP/etherplan/deployment"
ep init --workspace "$OXIDE_ENV" --backend "$backend" --var-file "$vars" > "$OUT/init.log" 2>&1
ep unfinished --backend "$backend" > "$OUT/unfinished.json"
jq -e '.planHash == null' "$OUT/unfinished.json" > /dev/null || die "zk.money's scope has an unfinished plan"
if ! $plan_only; then
  ep state pull --backend "$backend" --out "$OUT/zk-before-rm.json" > /dev/null
  cmp -s <(jq -S .state "$OUT/zk-before-rm.json") <(jq -S .state "$pushed") ||
    die "zk.money's state moved since push_zk_scope.sh; nothing removed"
  ep state rm --workspace "$OXIDE_ENV" --backend "$backend" --var-file "$vars" --resources "$(paste -sd, "$list")" > "$OUT/rm-report.json"
  echo "state rm: $(jq -c '{status, removed: (.removed | length)}' "$OUT/rm-report.json")"
fi
ep validate --workspace "$OXIDE_ENV" --var-file "$vars" > "$OUT/validate.log" 2>&1
rm -f "$OUT/zk-plan.json"
plan_with_retry "$OUT/zk-plan" ep plan --workspace "$OXIDE_ENV" --deployers "$deployers" --pipeline --named-signers "$named" \
  --max-spend-wei "$max_spend" --out "$OUT/zk-plan.json" --backend "$backend" --var-file "$vars"
echo "rm_zk_bridges: zk.money root plan $(plan_counts "$OUT/zk-plan.json")"
plan_all_reuse "$OUT/zk-plan.json" || die "zk.money's root plan is not all reuse"
