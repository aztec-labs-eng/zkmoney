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
