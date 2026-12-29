#!/usr/bin/env bash
# static_gates.sh: read only. Splits the root variables of Oxide's last root run (OX_ROOT_RUN's artifact) into zk.money's
# root and Oxide's slim root with Oxide's bridges file, checks both roots against the pulled scope, and writes the rm
# lists for rm_oxide_app.sh and rm_zk_bridges.sh. Reads PORTAL_OWNER from SSM. Gate: the run's plan is the state's last
# plan, no variable is missing, every resource is covered, and every contract keeps its inputs hash and address.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
need OXIDE_DEPLOYMENT
[[ -d $OXIDE/etherplan/deployment ]] || die "No $OXIDE/etherplan: set OXIDE to an oxide checkout"
scope=$WORK/pull_oxide_scope/oxide-scope.json
[[ -f $scope ]] || die "Run pull_oxide_scope.sh first"
# A run's artifact can also be placed here by hand, under the same path.
artifact=$OUT/artifact/dist/deployment/$OXIDE_ENV/$OXIDE_DEPLOYMENT
if [[ ! -f $artifact/root.ethpvars ]]; then
  need OX_ROOT_RUN
  # gh's own login reads Actions artifacts; a read-only PAT is only the fallback when gh has none.
  if ! gh auth status > /dev/null 2>&1 && [[ -n ${GH_READONLY_PAT:-} ]]; then export GH_TOKEN=$GH_READONLY_PAT; fi
  gh run download "$OX_ROOT_RUN" --repo aztec-labs-eng/oxide --name "deployment-root-$OXIDE_DEPLOYMENT-$OX_ROOT_RUN" --dir "$OUT/artifact"
fi
run_plan=$(jq -r .planHash "$artifact/deployment-plan.json")
last_plan=$(jq -r .state.lastPlanHash "$scope")
[[ ${run_plan,,} == "${last_plan,,}" ]] || die "The run's plan $run_plan is not the state's last plan $last_plan: set OX_ROOT_RUN to Oxide's last root run"
V=$OUT/vars
mkdir -p "$V"
cp "$artifact/root.ethpvars" "$V/oxide-root.ethpvars"
curl -fsSL --max-time 60 "${OX_SITE}bridges/releases.json" -o "$V/bridges-releases.json"
node "$LIB/split_vars.mjs" "$V/oxide-root.ethpvars" "$V/bridges-releases.json" "$OXIDE_DEPLOYMENT" \
  "$DEP/etherplan/deployment/variables.ethp" "$OXIDE/etherplan/deployment/variables.ethp" "$V" > "$OUT/split.json"
zk_index=$DEP/node_modules/etherplan/dist/index.js
ox_index=$OXIDE/node_modules/etherplan/dist/index.js
node "$LIB/root_ids.mjs" "$zk_index" "$DEP/etherplan/deployment/main.ethp" "$V/zk-root.ethpvars" | jq -r '.[]' | sort > "$OUT/zk-ids.txt"
node "$LIB/root_ids.mjs" "$ox_index" "$OXIDE/etherplan/deployment/main.ethp" "$V/slim-root.ethpvars" | jq -r '.[]' | sort > "$OUT/slim-ids.txt"
jq -r '.state.resources | keys[]' "$scope" | sort > "$OUT/state-ids.txt"
comm -23 "$OUT/state-ids.txt" <(sort -u "$OUT/zk-ids.txt" "$OUT/slim-ids.txt") > "$OUT/uncovered.txt"
comm -12 "$OUT/zk-ids.txt" "$OUT/slim-ids.txt" > "$OUT/in-both.txt"
comm -23 "$OUT/state-ids.txt" "$OUT/slim-ids.txt" > "$OUT/rm-from-oxide.txt"
comm -23 "$OUT/state-ids.txt" "$OUT/zk-ids.txt" > "$OUT/rm-from-zk.txt"
node "$LIB/check_identity.mjs" "$zk_index" "$DEP/etherplan/deployment/main.ethp" "$V/zk-root.ethpvars" "$scope" > "$OUT/zk-identity.json"
node "$LIB/check_identity.mjs" "$ox_index" "$OXIDE/etherplan/deployment/main.ethp" "$V/slim-root.ethpvars" "$scope" > "$OUT/slim-identity.json"
# zk.money's deployer writes portalOwner as the PORTAL_OWNER param holds it (#4650). Where Oxide's root recorded it in
# another case, every contract that takes it gets another inputs hash and the root's plan stops on a conflict, so check
# the identity with the param's value: zk.money's copy once copy_params.sh has run, Oxide's before.
if ! owner=$(zk_aws ssm get-parameter --name "$ZK_PREFIX/PORTAL_OWNER" --query Parameter.Value --output text 2> /dev/null); then
  owner=$(ox_aws ssm get-parameter --name "$OX_PARAMS/PORTAL_OWNER" --query Parameter.Value --output text)
fi
[[ $owner =~ ^0x[0-9a-fA-F]{40}$ ]] || die "PORTAL_OWNER is not an address"
sed -E "s/^portalOwner = .*/portalOwner = \"$owner\"/" "$V/zk-root.ethpvars" > "$V/zk-root-deployer-case.ethpvars"
node "$LIB/check_identity.mjs" "$zk_index" "$DEP/etherplan/deployment/main.ethp" "$V/zk-root-deployer-case.ethpvars" "$scope" > "$OUT/zk-identity-deployer-case.json"
count() { wc -l < "$OUT/$1" | tr -d ' '; }
kept() { jq -r '"\(.contracts - (.inputsDiffer | length))/\(.contracts)"' "$OUT/$1-identity.json"; }
echo "state $(count state-ids.txt), zk.money root $(count zk-ids.txt), slim root $(count slim-ids.txt), in both $(count in-both.txt), uncovered $(count uncovered.txt)"
echo "rm from Oxide's scope $(count rm-from-oxide.txt), rm from zk.money's copy $(count rm-from-zk.txt); identity kept: zk.money $(kept zk), slim $(kept slim)"
ok=true
missing=$(jq -c '.zkMissing + .slimMissing' "$OUT/split.json")
[[ $missing == "[]" ]] || { echo "variables that Oxide's root run lacks: $missing"; ok=false; }
[[ ! -s $OUT/uncovered.txt ]] || { echo "uncovered: $(paste -sd, "$OUT/uncovered.txt")"; ok=false; }
differ=$(jq -c .inputsDiffer "$OUT/zk-identity-deployer-case.json")
[[ $differ == "[]" ]] || {
  echo "with PORTAL_OWNER as the param holds it ($owner), these contracts change their inputs hash: $differ"
  echo "Oxide's root recorded $(sed -n 's/^portalOwner = //p' "$V/zk-root.ethpvars"); make the param match before step 6"
  ok=false
}
for side in zk slim; do
  differ=$(jq -c .inputsDiffer "$OUT/$side-identity.json")
  [[ $differ == "[]" ]] || { echo "$side contracts whose inputs hash or address changed: $differ"; ok=false; }
done
$ok && echo "static_gates: passed"
$ok
