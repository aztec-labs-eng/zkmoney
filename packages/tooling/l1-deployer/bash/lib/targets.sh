#!/usr/bin/env bash
# The wallet's deploy targets with an Oxide periphery (targets/<target>.json `oxidePeriphery`), as src/lib/targets.ts
# reads them: each Oxide environment is deployed by one target, through which the stages find the environment's AWS
# resources.

targets_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd -P)/targets
l1_deployer_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)

resolved_periphery_selected() {
  [[ -v PERIPHERY_RESOLVED_TARGET || $1 == plyg-* ]]
}

resolved_periphery_context() {
  node "$l1_deployer_dir/dist/cli.js" periphery_context "$@"
}

# periphery_target OXIDE_ENVIRONMENT: the file of the one target that deploys the environment.
periphery_target() {
  if resolved_periphery_selected "$1"; then
    resolved_periphery_context destination "$1"
    return
  fi
  jq -se --arg oxide "$1" '
    [.[] | select(.oxidePeriphery.oxideEnvironment == $oxide)]
    | if length == 1 then .[0] else error("no single target for \($oxide)") end
  ' "$targets_dir"/*.json
}

# target_field OXIDE_ENVIRONMENT {target|tier}: the target that deploys the environment, or the target's tier.
target_field() {
  periphery_target "$1" | jq -er --arg field "$2" '
    if $field == "target" or $field == "tier" then .[$field] else error("no field \($field)") end'
}

# target_path OXIDE_ENVIRONMENT {factsPath|ssmPath}: an SSM path of the environment's target, under its tier's SSM root.
target_path() {
  if resolved_periphery_selected "$1"; then
    periphery_target "$1" | jq -er --arg name "$2" '.[$name] // error("no path \($name)")'
    return
  fi
  periphery_target "$1" | jq -er --arg name "$2" '
    (.ssmPrefix | strings) as $root
    | {factsPath: "\($root)/facts/oxide-periphery/\(.target)", ssmPath: "\($root)/oxide-periphery/\(.target)"}[$name]
    // error("no path \($name)")'
}

# oxide_environment TARGET: the Oxide environment that the target deploys.
oxide_environment() {
  jq -er '.oxidePeriphery.oxideEnvironment' "$targets_dir/$1.json"
}
