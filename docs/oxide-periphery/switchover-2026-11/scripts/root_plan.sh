#!/usr/bin/env bash
# root_plan.sh: the root job's "Publish the L2 Broadcaster and prepare the root inputs" step, then its plan and recheck,
# never the apply, with records_preflight.sh's settings (ZK_PROFILE). publish_root_l2 gets no L2 deployer secret, so it
# only reads. Writes: the plan's object in zk.money's Etherplan bucket. Empties the preflight's GITHUB_ENV files at the end.
# Gate: Broadcaster reused; vars differ from zk.money's root vars only in Oxide-only bridge fields; all reuse; recheck ok.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
need DEPLOYMENT_ID OPERATOR_ID
check_accounts zk
pre=$WORK/records_preflight
envs=("$pre"/wf/root-*-github_env)
root=$DEP/out/root
workspace=$DEP/etherplan/deployment/.etherplan/$OXIDE_ENV
grep -qs . "${envs[@]}" || die "No settings in $pre/wf: run records_preflight.sh first (root_plan.sh empties them when it ends)"
zk_vars=$WORK/static_gates/vars/zk-root.ethpvars
[[ -f $zk_vars ]] || die "Run static_gates.sh first"
[[ -z $(git -C "$WALLET" status --porcelain --untracked-files=all) ]] || die "$WALLET is not clean"
finish() {
  local file
  for file in "${envs[@]}"; do if [[ -f $file ]]; then : > "$file"; fi; done
  if [[ -f $workspace/plan.json ]]; then cp "$workspace/plan.json" "$root/deployment-plan.json"; fi
  if [[ -d $root ]]; then cp -a "$root/." "$OUT/root/"; fi
  rm -rf "$root" "$workspace"
}
rollup=$(jq -r .preflight.outputs.rollup_version "$pre/wf/needs.json")
if [[ -d $workspace ]]; then mv "$workspace" "$OUT/etherplan-before-$(date -u +%Y%m%dT%H%M%SZ)"; fi
rm -rf "$root" "$OUT/root"
mkdir -p "$root" "$OUT/root"
trap finish EXIT
jq -r .preflight.outputs.selection "$pre/wf/needs.json" | jq -e . > "$root/selection.json"
run() {
  zk_env env DEPLOYER=packages/tooling/l1-deployer DEPLOYMENT_ID="$DEPLOYMENT_ID" OPERATOR_ID="$OPERATOR_ID" \
    AZTEC_VERSION="$AZTEC_VERSION" ROOT_OUTPUT_DIR="$root" ROLLUP_VERSION="$rollup" node "$LIB/runenv.mjs" "${envs[@]}" -- "$@"
}
cd "$DEP"
# shellcheck disable=SC2016
bucket=$(run bash -c 'printf %s "$RELEASE_BUCKET"')
[[ $bucket == "$ZK_RECORDS_BUCKET" ]] || die "RELEASE_BUCKET is $bucket, not $ZK_RECORDS_BUCKET"
run node dist/cli.js publish_root_l2 "$root/selection.json" "$root" > "$OUT/publish-root-l2.log" 2>&1
run node dist/cli.js prepare_root "$root/selection.json" "$root" "$bucket" > "$OUT/prepare-root.log" 2>&1
plan_rc=0
run node dist/cli.js run_deployment_root plan "$OXIDE_ENV" "$root/inputs.json" > "$OUT/plan.log" 2>&1 || plan_rc=$?
recheck_rc=0
run node dist/cli.js prepare_root_inputs "$root/selection.json" "$root/bindings.json" "$root" "$bucket" \
  > "$OUT/recheck.log" 2>&1 || recheck_rc=$?
finish
trap - EXIT
ok=true
action=$(jq -r .action "$OUT/root/broadcaster.json")
echo "Broadcaster: $action"
[[ $action == reused ]] || ok=false
node "$LIB/diff_vars.mjs" "$zk_vars" "$OUT/root/root.ethpvars" > "$OUT/vars-vs-zk-root.json"
bridge_only='^bridges\.[^.]+\.(l2Token|txAmountCap|rate|globalLimit|subsidyPolicyEnabled|subsidyPerProverClaim)$'
other=$(jq -c --arg re "$bridge_only" '[.differences[] | select((.path | test($re)) and .generated == "(absent)" | not) | .path]' "$OUT/vars-vs-zk-root.json")
echo "variables: $(jq '.differences | length' "$OUT/vars-vs-zk-root.json") differ from static_gates.sh's zk.money root vars; outside the Oxide-only bridge fields: $other"
[[ $other == "[]" ]] || ok=false
if [[ $plan_rc == 0 && -f $OUT/root/deployment-plan.json ]]; then
  echo "plan: $(grep -hE '^Plan (complete|blocked)' "$OUT/plan.log" | head -1) ($(plan_counts "$OUT/root/deployment-plan.json"))"
  plan_all_reuse "$OUT/root/deployment-plan.json" || ok=false
else
  echo "plan: failed ($plan_rc); see $OUT/plan.log"
  ok=false
fi
echo "recheck: exit $recheck_rc"
[[ $recheck_rc == 0 ]] || ok=false
$ok && echo "root_plan: passed"
$ok
