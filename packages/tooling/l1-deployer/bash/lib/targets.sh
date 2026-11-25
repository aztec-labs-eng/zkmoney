#!/usr/bin/env bash
# The wallet's deploy targets (iac/oxide-periphery/targets.json), as src/lib/targets.ts reads them: each Oxide
# environment is deployed by one target, through which the stages find the environment's AWS resources.

targets_file=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd -P)/iac/oxide-periphery/targets.json

# target_field OXIDE_ENVIRONMENT {target|tier}: the target that deploys the environment, or the target's tier.
target_field() {
  jq -er --arg oxide "$1" --arg field "$2" '
    [.targets | to_entries[] | select(.value.oxideEnvironment == $oxide)]
    | if length == 1 then .[0] else error("no single target for \($oxide)") end
    | if $field == "target" then .key elif $field == "tier" then .value.tier else error("no field \($field)") end
  ' "$targets_file"
}

# target_path OXIDE_ENVIRONMENT {factsPath|ssmPath}: an SSM path of the environment's target.
target_path() {
  local target tier
  target=$(target_field "$1" target) || return 1
  tier=$(target_field "$1" tier) || return 1
  jq -er --arg name "$2" --arg target "$target" --arg tier "$tier" '
    .names[$name] // error("no pattern \($name)") | gsub("<target>"; $target) | gsub("<tier>"; $tier)' "$targets_file"
}
