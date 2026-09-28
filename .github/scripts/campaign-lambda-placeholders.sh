#!/usr/bin/env bash
# Source this, then call campaign_lambda_placeholders. iac/launch-campaign hashes the Lambda ZIPs
# at plan time, so terraform errors on a missing file before the ignore_changes on those functions
# (api.tf, authorizer.tf, lambda.tf) can spare it the diff. Configuration-shape work therefore
# needs the files to exist, not to be real: create only the missing ones and remove exactly those
# on exit, so a caller that already built the bundles keeps them.
#
# Never source this in a job that applies — a create ships whatever ZIP is present.

campaign_lambda_placeholders() {
  local dist="packages/launch-campaign-web/dist-lambda" artifact
  mkdir -p "${dist}"
  _campaign_generated_artifacts=()
  for artifact in "${dist}/api-lambda.zip" "${dist}/push-lambda.zip" "${dist}/facts-lambda.zip"; do
    if [[ ! -f "${artifact}" ]]; then
      touch "${artifact}"
      _campaign_generated_artifacts+=("${artifact}")
    fi
  done
  trap _campaign_lambda_placeholders_cleanup EXIT
}

_campaign_lambda_placeholders_cleanup() {
  local artifact
  for artifact in "${_campaign_generated_artifacts[@]}"; do
    rm -f -- "${artifact}"
  done
}
