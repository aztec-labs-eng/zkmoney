#!/usr/bin/env bash
# init_terraform_root exports the loaded target's terraform inputs, then inits its root against its
# state and moves the shell there. It sets TF_ROOT, TF_DATA_DIR (where plans go) and TF_ENV_ARGS.
#
# Usage: source bash/lib/infra_common.sh   (after deploy_common.sh)

init_terraform_root() {
  # Pins every init to the committed .terraform.lock.hcl, including any added later.
  export TF_CLI_ARGS_init=-lockfile=readonly
  TF_ROOT="$(jq -r .terraformRoot "${TARGET_FILE}")"
  export TF_DATA_DIR="${REPO_ROOT}/.deploy-state/terraform/${TARGET_PROFILE_PREFIX}"
  export TF_VAR_service_domain="$(jq -r .domain "${TARGET_FILE}")"
  export TF_VAR_enable_zkmoney_api="$(jq -r .zkmoneyApi "${TARGET_FILE}")"
  TF_ENV_ARGS=()
  if [ -n "${TARGET_DEPLOYMENT}" ]; then
    export TF_VAR_deployment="${TARGET_DEPLOYMENT}"
    export TF_VAR_profile_generation="${MANIFEST_AZTEC_VERSION}"
    export TF_VAR_aws_account_id="$(jq -r .awsAccountId "${TARGET_FILE}")"
    export TF_VAR_aws_region="${AWS_REGION}"
    export TF_VAR_deployment_listener_priority="$(jq -r .listenerPriority "${TARGET_FILE}")"
    check_playground_resolver_stage
    # A deployment's first apply has no account-service image to track yet.
    local task_error
    task_error="$(mktemp)"
    if aws ecs describe-task-definition --region "${AWS_REGION}" \
      --task-definition "${TARGET_RESOURCE_PREFIX}-account-service" >/dev/null 2>"${task_error}"; then
      :
    elif grep -q 'Unable to describe task definition' "${task_error}"; then
      export TF_VAR_account_service_track_deployed_image=false
    else
      rm -f "${task_error}"
      die "cannot inspect the playground account-service task definition"
    fi
    rm -f "${task_error}"
  else
    unset TF_VAR_deployment
    TF_ENV_ARGS=(-var "environment=${TARGET_ENVIRONMENT}")
  fi
  mkdir -p "${TF_DATA_DIR}"
  cd "${REPO_ROOT}/iac/${TF_ROOT}" || exit 1
  # Every root's backend is partial; the bucket is per-account and the key per root.
  terraform init -input=false \
    -backend-config="bucket=$(jq -r .stateBucket "${TARGET_FILE}")" \
    -backend-config="key=$(jq -r .stateKey "${TARGET_FILE}")" || exit 1
}

check_playground_resolver_stage() {
  local release="${TF_VAR_playground_resolver:-null}"
  jq -e 'type == "object" or type == "null"' <<< "${release}" >/dev/null ||
    die "TF_VAR_playground_resolver must be a JSON object or null"
  if jq -e '.runtime != null' <<< "${release}" >/dev/null; then
    node "${DEPLOYCTL}/src/playground/check_database.ts" "${TARGET}" --resolver
    return
  fi

  local service="${TARGET_RESOURCE_PREFIX}-resolver-service" cluster result status
  cluster="$(playground_foundation_fact | jq -er '.core.ecs_cluster_arn | strings | select(startswith("arn:aws:ecs:"))')" ||
    die "cannot read the playground ECS cluster"
  result="$(aws ecs describe-services --region "${AWS_REGION}" --cluster "${cluster}" --services "${service}" --output json)" ||
    die "cannot inspect the playground resolver service"
  status="$(jq -er --arg service "${service}" '
    if .failures == [] and (.services | length) == 1 and .services[0].serviceName == $service then
      .services[0].status | select(. == "INACTIVE" or . == "ACTIVE" or . == "DRAINING")
    elif .services == [] and (.failures | length) == 1 and .failures[0].reason == "MISSING" and
      (.failures[0].arn | . == $service or endswith("/" + $service)) then
      "MISSING"
    else
      empty
    end
  ' <<< "${result}")" || die "cannot determine whether the playground resolver service exists"
  case "${status}" in
    INACTIVE|MISSING) ;;
    ACTIVE|DRAINING) die "playground resolver service exists; pass its pinned runtime in TF_VAR_playground_resolver" ;;
    *) die "cannot determine whether the playground resolver service exists" ;;
  esac

  if result="$(aws ecs describe-task-definition --region "${AWS_REGION}" \
    --task-definition "${service}" --query taskDefinition.status --output text 2>&1)"; then
    case "${result}" in
      INACTIVE) ;;
      ACTIVE) die "playground resolver task definition exists; pass its pinned runtime in TF_VAR_playground_resolver" ;;
      *) die "cannot determine whether the playground resolver task definition exists" ;;
    esac
  elif [ "${result%.}" != "An error occurred (ClientException) when calling the DescribeTaskDefinition operation: Unable to describe task definition" ]; then
    die "cannot inspect the playground resolver task definition"
  fi
}

playground_foundation_fact() {
  aws ssm get-parameter --region "${AWS_REGION}" --name /obsidion/plyg/facts/foundation \
    --query Parameter.Value --output text
}

save_playground_resolver_input() {
  local plan="${1:?plan required}" input bucket version
  local file="$(dirname "${plan}")/resolver-runtime-input.json"
  local key="playgrounds/${TARGET_PROFILE_PREFIX}/infra/resolver-runtime-input.json"
  input="$(terraform show -json "${plan}" | jq -c '
    .variables.playground_resolver.value.runtime |
    if . == null then null else
      {runtime: {name_registry_address, resolver_address, deposit_token_addresses, operator_address, source_commit, image_digest}}
    end
  ')" || die "cannot read the planned playground resolver input"
  if [ "${input}" = null ]; then
    if jq -e '.runtime != null' <<< "${TF_VAR_playground_resolver:-null}" >/dev/null; then
      die "the saved plan is missing the requested playground resolver input"
    fi
    return 0
  fi
  bucket="$(playground_foundation_fact | jq -er '.catalog_bucket | strings | select(length > 0)')" ||
    die "cannot read the playground catalog bucket"
  (umask 077; printf '%s\n' "${input}" > "${file}")
  version="$(aws s3api put-object --region "${AWS_REGION}" --bucket "${bucket}" --content-type application/json \
    --key "${key}" --body "${file}" --query VersionId --output text)" ||
    die "cannot save the playground resolver input before apply"
  case "${version}" in ""|None|null) die "the playground catalog must version resolver recovery inputs" ;; esac
  printf 'Saved resolver input: s3://%s/%s (version %s)\n' "${bucket}" "${key}" "${version}"
}
