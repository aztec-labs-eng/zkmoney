#!/usr/bin/env bash
# rm_oxide_app.sh [--plan-only]: removes the app resources (static_gates.sh's rm-from-oxide.txt) from Oxide's root scope
# (OX_PROFILE), then plans Oxide's slim root in the pipeline's form. Writes: Oxide's scope, and each plan's object in
# Oxide's Etherplan bucket. Undo: state push pull_oxide_scope.sh's scope into the emptied scope.
# Gate: before the rm, the scope is still the pulled one; the plan is all reuse (rerun up to twice on a conflict).
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts ox
plan_only=false
if [[ ${1:-} == --plan-only ]]; then plan_only=true; fi
scope=$WORK/pull_oxide_scope/oxide-scope.json
backend=$WORK/pull_oxide_scope/oxide-backend.json
vars=$WORK/static_gates/vars/slim-root.ethpvars
list=$WORK/static_gates/rm-from-oxide.txt
for file in "$scope" "$backend" "$vars" "$list"; do [[ -f $file ]] || die "No $file: run pull_oxide_scope.sh and static_gates.sh first"; done
param() { ox_aws ssm get-parameter --name "$OX_PARAMS/$1" --query Parameter.Value --output text; }
deployers=$(param L1_DEPLOYERS)
max_spend=$(param DEPLOYMENT_MAX_SPEND_WEI)
named=$(jq -cn --arg o "$(param PORTAL_OWNER)" '{portalOwner: $o}')
ep() { ox_env node "$OX_ETHERPLAN" "$@"; }
cd "$OXIDE/etherplan/deployment"
ep init --workspace "$OXIDE_ENV" --backend "$backend" --var-file "$vars" > "$OUT/init.log" 2>&1
ep unfinished --backend "$backend" > "$OUT/unfinished.json"
jq -e '.planHash == null' "$OUT/unfinished.json" > /dev/null || die "Oxide's scope has an unfinished plan"
if ! $plan_only; then
  ep state pull --backend "$backend" --out "$OUT/oxide-before-rm.json" > /dev/null
  cmp -s <(jq -S .state "$OUT/oxide-before-rm.json") <(jq -S .state "$scope") ||
    die "Oxide's state moved since pull_oxide_scope.sh; nothing removed"
  ep state rm --workspace "$OXIDE_ENV" --backend "$backend" --var-file "$vars" --resources "$(paste -sd, "$list")" > "$OUT/rm-report.json"
  echo "state rm: $(jq -c '{status, removed: (.removed | length)}' "$OUT/rm-report.json")"
fi
ep validate --workspace "$OXIDE_ENV" --var-file "$vars" > "$OUT/validate.log" 2>&1
rm -f "$OUT/slim-plan.json"
plan_with_retry "$OUT/slim-plan" ep plan --workspace "$OXIDE_ENV" --deployers "$deployers" --pipeline --named-signers "$named" \
  --max-spend-wei "$max_spend" --out "$OUT/slim-plan.json" --backend "$backend" --var-file "$vars"
echo "rm_oxide_app: slim root plan $(plan_counts "$OUT/slim-plan.json")"
plan_all_reuse "$OUT/slim-plan.json" || die "The slim root's plan is not all reuse"
