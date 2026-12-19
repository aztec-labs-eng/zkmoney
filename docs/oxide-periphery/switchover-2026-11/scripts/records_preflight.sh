#!/usr/bin/env bash
# records_preflight.sh: read only. Runs the deploy workflow's preflight and the root job's settings and L2 selection from
# the YAML at $WALLET's commit, as GitHub would (lib/run_workflow.mjs), for this env's dispatch inputs, with ZK_PROFILE.
# Its GITHUB_ENV files under wf/ hold secrets until root_plan.sh empties them.
# Gate: every step exits 0; writes the selection, the rollup version and dispatch-inputs.json.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts zk
cd "$WALLET"
[[ -z $(git status --porcelain --untracked-files=all) ]] || die "$WALLET is not clean"
rm -rf "$OUT/wf"
dispatch_inputs_json > "$OUT/dispatch-inputs.json"
yaml=("$WALLET"/node_modules/.pnpm/js-yaml@4.*/node_modules/js-yaml/package.json)
[[ -f ${yaml[0]} ]] || die "No js-yaml 4 in $WALLET/node_modules: run pnpm install"
jq -n --arg repo "$WALLET" --arg yaml "${yaml[0]}" --slurpfile inputs "$OUT/dispatch-inputs.json" --arg out "$OUT/wf" \
  --arg sha "$(git rev-parse HEAD)" --arg path "$PATH" --arg home "$HOME" --arg profile "$ZK_PROFILE" '{
  repo: $repo, yamlFrom: $yaml, inputs: $inputs[0], out: $out, sha: $sha, ref: "refs/heads/main",
  skip: ["Init oxide submodule", "Build the deployer and the contracts it reads", "Check the environment'"'"'s role, region and ref"],
  stopBefore: ["Publish the L2 Broadcaster and prepare the root inputs"],
  baseEnv: {PATH: $path, HOME: $home, LANG: "C.UTF-8", AWS_PROFILE: $profile}}' > "$OUT/wf-config.json"
if ! node "$LIB/run_workflow.mjs" "$OUT/wf-config.json" > "$OUT/wf-report.json" 2> "$OUT/wf-runner.err"; then
  jq -r '.[] | select(.status != null and .status != 0) | "failed: \(.job) / \(.step); see wf/"' "$OUT/wf-report.json" 2> /dev/null || cat "$OUT/wf-runner.err"
  die "The workflow's steps failed"
fi
jq -r '.[] | "\(.job) / \(.step): \(.action)\(if .status != null then " \(.status)" else "" end)"' "$OUT/wf-report.json"
jq -r .preflight.outputs.selection "$OUT/wf/needs.json" | jq -e . > "$OUT/selection.json"
jq -r .preflight.outputs.rollup_version "$OUT/wf/needs.json" > "$OUT/rollup_version"
[[ -z $(git status --porcelain --untracked-files=all) ]] || die "The steps left $WALLET dirty"
echo "records_preflight: every step passed; rollup version $(cat "$OUT/rollup_version"); selection $(jq -c . "$OUT/selection.json")"
