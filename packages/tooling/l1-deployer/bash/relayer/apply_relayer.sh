#!/usr/bin/env bash
# Releases one relayer: applies its release of iac/oxide-periphery, the host and the secret containers together. The
# plan targets only the relayer's own addresses, so drift elsewhere in the root doesn't block it. The host starts the
# relayer only when relayer_start runs after the secrets are seeded.
set -euo pipefail
[[ $# -ge 2 && $# -le 3 ]] || { echo 'usage: apply_relayer CONFIG_JSON OUT_DIR [all|plan|apply-plan]' >&2; exit 2; }
# shellcheck source=bash/lib/relayer_common.sh
source "$(dirname "$0")/../lib/relayer_common.sh"
relayer_load "$1" "$2"
phase=${3:-all}
[[ $phase == all || $phase == plan || $phase == apply-plan ]] || exit 2
umask 077
periphery_init
relayer_tf_outputs runtime > "$relayer_out/runtime-previous.json"
if [[ $(jq 'length' "$relayer_out/runtime-previous.json") -gt 0 ]]; then
  relayer_check_outputs runtime "$relayer_out/runtime-previous.json" previous
fi
plan="$relayer_out/relayer.tfplan"
if [[ $phase != apply-plan ]]; then
  digest=$(jq -er '.digest' "$relayer_out/relayer-image.json")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'Invalid image digest' >&2; exit 1; }
  jq --arg id "$relayer_id" --arg digest "$digest" '
      {relayers: {($id): ({portal, major_version, rollup_version, manifest_url, aztec_node_url_parameter, policy}
        + {image_digest: $digest})}}
    ' "$relayer_config" > "$relayer_out/release.tfvars.json"
  periphery_plan "$relayer_out/release.tfvars.json" "$plan" "${relayer_scopes[@]}" -- "${relayer_scopes[@]/#/-target=}"
  if [[ $phase == plan ]]; then echo "Saved $plan"; exit 0; fi
else
  [[ -f $plan ]] || { echo 'Saved relayer plan missing' >&2; exit 1; }
fi
periphery_apply "$plan"
relayer_tf_outputs foundation > /dev/null
relayer_tf_outputs runtime > /dev/null
relayer_check_outputs foundation "$relayer_out/foundation-outputs.json"
relayer_check_outputs runtime "$relayer_out/runtime-outputs.json"
