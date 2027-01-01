#!/usr/bin/env bash
# shellcheck source-path=SCRIPTDIR
# Releases one relayer of a deploy target through iac/oxide-periphery (services.md, "Release one service"). It builds
# and pushes the image when the commit's tag is missing, applies only this relayer with the contracts of one
# deployment of the app manifest, seeds and funds its keys, and starts its services. A rerun changes only what
# differs, and restarts the services.
#   TARGET_ENVIRONMENT        the target's Oxide environment
#   RELAYER_ID                rly-*, an ID that no draining oxide-relayer has
#   MAJOR_VERSION             major version of the app manifest
#   DEPLOYMENT_ID             label of the manifest's deployment that the relayer serves
#   RELAYER_ECR_REPOSITORY    the target's relayer repository (iac/oxide-periphery/env.json)
#   OUT_DIR                   where the release's inputs and outputs are kept
#   AZTEC_NODE_URL_PARAMETER  optional: SSM String parameter with a keyless Aztec node URL; without it the relayer
#                             scans its own prover node
#   PROVER_INSTANCE_TYPE, PROVER_DATA_VOLUME_GB, PROVER_AGENTS
#                             the prover node's size: all three, or none for a relayer that earns no latency tips
#   PROVING_SECONDS           with a prover node: how long its proof takes to land on L1
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
repo=$(cd "$here/../../../../.." && pwd -P)
deployer="$repo/packages/tooling/l1-deployer"
die() { echo "ERROR: $*" >&2; exit 1; }

[[ $# -eq 0 ]] || die 'usage: deploy.sh'
: "${TARGET_ENVIRONMENT:?TARGET_ENVIRONMENT is required}"
: "${RELAYER_ID:?RELAYER_ID is required}"
: "${MAJOR_VERSION:?MAJOR_VERSION is required}"
: "${DEPLOYMENT_ID:?DEPLOYMENT_ID is required}"
: "${RELAYER_ECR_REPOSITORY:?RELAYER_ECR_REPOSITORY is required}"
: "${OUT_DIR:?OUT_DIR is required}"
[[ $TARGET_ENVIRONMENT =~ ^[a-z][a-z0-9-]*$ ]] || die "Invalid environment: ${TARGET_ENVIRONMENT}"
[[ $RELAYER_ID =~ ^rly-[a-z0-9]([a-z0-9-]*[a-z0-9])?$ && ${#RELAYER_ID} -le 32 ]] || die "Invalid relayer ID: ${RELAYER_ID}"
[[ $MAJOR_VERSION =~ ^[1-9][0-9]*$ ]] || die "Invalid major version: ${MAJOR_VERSION}"
[[ $DEPLOYMENT_ID =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "Invalid deployment ID: ${DEPLOYMENT_ID}"

prover=false
if [[ -n ${PROVER_INSTANCE_TYPE:-}${PROVER_DATA_VOLUME_GB:-}${PROVER_AGENTS:-} ]]; then
  [[ -n ${PROVER_INSTANCE_TYPE:-} && ${PROVER_DATA_VOLUME_GB:-} =~ ^[1-9][0-9]*$ && ${PROVER_AGENTS:-} =~ ^[1-9][0-9]*$ ]] \
    || die 'A prover node needs PROVER_INSTANCE_TYPE, PROVER_DATA_VOLUME_GB and PROVER_AGENTS.'
  [[ ${PROVING_SECONDS:-} =~ ^[1-9][0-9]*$ ]] || die 'A prover node needs PROVING_SECONDS.'
  prover=true
elif [[ -z ${AZTEC_NODE_URL_PARAMETER:-} ]]; then
  die 'A relayer without a prover node needs AZTEC_NODE_URL_PARAMETER.'
fi

for t in aws cast curl docker jq node terraform; do
  command -v "$t" >/dev/null 2>&1 || die "${t} not found on PATH."
done

# shellcheck source=../../../../../packages/tooling/l1-deployer/bash/lib/periphery_root.sh
source "$deployer/bash/lib/periphery_root.sh"
target="$(periphery_target "$TARGET_ENVIRONMENT")" || die "No target deploys ${TARGET_ENVIRONMENT}."
account="$(jq -er .awsAccountId <<< "$target")"
region="$(jq -er .awsRegion <<< "$target")"
unit="zkmoney-relayer-$(jq -er .target <<< "$target")-${RELAYER_ID}"
manifest_url="https://$(jq -er .oxidePeriphery.manifestCdnDomain <<< "$target")/manifest/v${MAJOR_VERSION}/${TARGET_ENVIRONMENT}/releases.json"

export AWS_REGION="$region" AWS_DEFAULT_REGION="$region" AWS_PAGER=""
caller="$(aws sts get-caller-identity --query Account --output text)"
[ "$caller" = "$account" ] || die "The AWS credentials select account ${caller}, not ${account}."

umask 077
mkdir -p "$OUT_DIR"
out=$(cd "$OUT_DIR" && pwd -P)
cli() { (cd "$deployer" && node dist/cli.js "$@"); }

# The deployment's relay contracts and enclave, as the app manifest publishes them.
curl -fsS --max-time 60 "$manifest_url" -o "$out/manifest.json"
jq -e --arg label "$DEPLOYMENT_ID" '
  [.deployments[]? | select(.label == $label)]
  | if length == 1 then .[0] else error("the manifest has \(length) deployments labeled \($label)") end
  | {relayLedger, relayVault, oxideWithdrawer, enclaveUrl, rollupVersion, chainId}
  | if all(.[]; type == "string") then . else error("the deployment lacks a relay contract, its enclave or its chain") end
' "$out/manifest.json" > "$out/deployment.json"
[[ $(jq -r .chainId "$out/deployment.json") == "$(jq -er .l1ChainId <<< "$target")" ]] \
  || die "Deployment ${DEPLOYMENT_ID} is on another L1 chain than the target."

# shellcheck source=../../../../../packages/tooling/l1-deployer/bash/shared/load_deploy_env.sh
source "$deployer/bash/shared/load_deploy_env.sh" L1_RPC_URL OPERATIONS_FUNDER_PRIVATE_KEY

prover_release=null
if $prover; then
  # The prover node sends its proofs through the vault's timestamper, which records when each lands.
  timestamper=$(ETH_RPC_URL="$L1_RPC_URL" cast call "$(jq -r .relayVault "$out/deployment.json")" 'TIMESTAMPER()(address)')
  [[ $timestamper =~ ^0x[0-9a-fA-F]{40}$ ]] || die "The vault returned no timestamper: ${timestamper}"
  prover_release=$(jq -n --arg type "$PROVER_INSTANCE_TYPE" --argjson volume "$PROVER_DATA_VOLUME_GB" \
    --argjson agents "$PROVER_AGENTS" --argjson seconds "$PROVING_SECONDS" --arg timestamper "$timestamper" \
    --arg rollup "$(jq -r .rollupVersion "$out/deployment.json")" \
    '{instance_type: $type, data_volume_gb: $volume, agents: $agents, rollup_version: $rollup,
      proof_submission_target: $timestamper, proving_seconds: $seconds}')
fi

bash "$here/build_image.sh" push "$RELAYER_ECR_REPOSITORY" "$out/image.json"
digest=$(jq -er '.digest' "$out/image.json")

jq --arg id "$RELAYER_ID" --arg digest "$digest" --arg node "${AZTEC_NODE_URL_PARAMETER:-}" \
  --argjson prover "$prover_release" '
  {relayers: {($id): {
    image_digest: $digest,
    relay_ledger: .relayLedger,
    relay_vault: .relayVault,
    oxide_withdrawer: .oxideWithdrawer,
    enclave_url: .enclaveUrl,
    aztec_node_url_parameter: (if $node == "" then null else $node end),
    prover: $prover
  }}}' "$out/deployment.json" > "$out/release.tfvars.json"

# The plan targets only the relayer's own addresses, so drift elsewhere in the root does not block it.
scopes=("module.oxide_periphery.module.aztec_relayer[\"$RELAYER_ID\"]" "aws_ssm_parameter.aztec_relayer_release[\"$RELAYER_ID\"]")
periphery_init
periphery_plan "$out/release.tfvars.json" "$out/relayer.tfplan" "${scopes[@]}" -- "${scopes[@]/#/-target=}"
periphery_apply "$out/relayer.tfplan"
periphery_output "relayers.$RELAYER_ID" "$out/outputs.json"

# The unit's keys: the seeder keeps a value that exists. The operations funder tops each key up by the target's
# oxidePeriphery.relayerFunding: 0.05 and 0.1 ETH when it sets none.
seeded=RELAYER_L1_PRIVATE_KEY
if $prover; then seeded+=,RELAYER_PROVER_PUBLISHER_KEY,RELAYER_PROVER_NODE_API_KEY; fi
RELAYER_PROVER_NODE_API_KEY=$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))') \
  cli seed_aws_params "$TARGET_ENVIRONMENT" --unit "$RELAYER_ID" --kind relayer --secrets-only --only "$seeded"
funding=$(jq -ec '.oxidePeriphery.relayerFunding // {minimumWei: "50000000000000000", targetWei: "100000000000000000"}' <<< "$target")
# fund SECRET_NAME: tops the key up, logs the top-up and prints the key's address.
fund() {
  local funded
  funded=$(cli fund_l1_key "$unit/$1" "$(jq -er .minimumWei <<< "$funding")" "$(jq -er .targetWei <<< "$funding")") \
    || return
  echo "$funded" >&2
  tail -n 1 <<< "$funded" | jq -er .recipient
}
relayer_address=$(fund l1-private-key)
publisher_address=
if $prover; then
  publisher_address=$(fund prover-publisher-key)
  # The prover node proves as the relayer, which the vault then pays the latency tips to.
  RELAYER_L1_ADDRESS=$relayer_address cli seed_aws_params "$TARGET_ENVIRONMENT" --unit "$RELAYER_ID" --kind relayer \
    --vars-only --only RELAYER_L1_ADDRESS --rotate RELAYER_L1_ADDRESS
fi

# registered INSTANCE: waits five minutes for the host's SSM agent.
registered() {
  for _ in $(seq 1 30); do
    [[ $(aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$1" \
      --query 'InstanceInformationList[0].PingStatus' --output text 2>/dev/null) == Online ]] && return 0
    sleep 10
  done
  return 1
}

# start INSTANCE MOUNT SERVICE...: starts the host's services, which read the release only when they start, and
# requires each container to stay up for 30 seconds.
start() {
  local instance=$1 mount=$2 invocation status
  shift 2
  [[ $instance =~ ^i-[a-f0-9]+$ ]] || die "Invalid instance ID: ${instance}"
  aws ec2 wait instance-status-ok --instance-ids "$instance"
  # A host that boots before its role propagates backs off from SSM for a long time. One reboot makes it register.
  if ! registered "$instance"; then
    echo "${instance} has not registered with SSM. Rebooting it once." >&2
    aws ec2 reboot-instances --instance-ids "$instance"
    registered "$instance" || die "${instance} did not register with SSM."
  fi
  invocation=$(aws ssm send-command --instance-ids "$instance" --document-name AWS-RunShellScript \
    --timeout-seconds 600 --query Command.CommandId --output text \
    --parameters "$(jq -n --arg mount "$mount" --arg services "$*" '{executionTimeout: ["1500"], commands: [
      "set -eu",
      "cloud-init status --wait",
      "mountpoint -q \($mount)",
      "for service in \($services); do systemctl enable \"$service.service\"; systemctl restart \"$service.service\"; done",
      "for service in \($services); do",
      "  id=",
      "  for attempt in $(seq 1 120); do",
      "    id=$(docker inspect -f \"{{if .State.Running}}{{.Id}}{{end}}\" \"$service\" 2>/dev/null || true)",
      "    if [ -n \"$id\" ]; then break; fi",
      "    sleep 5",
      "  done",
      "  [ -n \"$id\" ] || { echo \"$service has no running container\" >&2; exit 1; }",
      "  sleep 30",
      "  [ \"$(docker inspect -f \"{{.Id}} {{.State.Running}}\" \"$service\" 2>/dev/null)\" = \"$id true\" ] || { echo \"$service did not stay up\" >&2; exit 1; }",
      "done"
    ]}')")
  for _ in $(seq 1 320); do
    sleep 5
    status=$(aws ssm get-command-invocation --command-id "$invocation" --instance-id "$instance" \
      --query Status --output text 2>/dev/null || echo Pending)
    case $status in
      Success) echo "Started $* on ${instance}." >&2; return 0 ;;
      Pending | InProgress | Delayed) ;;
      *)
        aws ssm get-command-invocation --command-id "$invocation" --instance-id "$instance" \
          --query '[StandardOutputContent, StandardErrorContent]' --output text >&2
        die "Starting $* on ${instance} ended as ${status}."
        ;;
    esac
  done
  die "Starting $* on ${instance} timed out."
}
if $prover; then
  start "$(jq -er .prover_instance_id.value "$out/outputs.json")" /var/lib/aztec-prover aztec-prover-broker aztec-prover-node
fi
start "$(jq -er .instance_id.value "$out/outputs.json")" /var/lib/aztec-relayer aztec-relayer

jq -n --arg id "$RELAYER_ID" --arg image "$(jq -er .image "$out/image.json")" --arg relayer "$relayer_address" \
  --arg publisher "$publisher_address" --slurpfile deployment "$out/deployment.json" \
  '{relayer_id: $id, image: $image, relayer_address: $relayer,
    prover_publisher_address: (if $publisher == "" then null else $publisher end), deployment: $deployment[0]}' \
  | tee "$out/release.json"
echo "Relayer ${RELAYER_ID} of ${TARGET_ENVIRONMENT} runs ${RELAYER_ECR_REPOSITORY}@${digest} as ${relayer_address}." >&2
