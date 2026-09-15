#!/usr/bin/env bash
# Transitional code deploy: only ResourceNotFoundException permits skipping the new function.
set -euo pipefail
campaign_env="${1:?environment required}"
campaign_zip="${2:?api-lambda.zip path required}"
case "$campaign_env" in dev|staging|prod) ;; *) echo "Invalid campaign environment" >&2; exit 1 ;; esac
campaign_function="launch-campaign-authorizer-${campaign_env}"
if lookup_error=$(aws lambda get-function --function-name "$campaign_function" --query Configuration.FunctionName --output text 2>&1 >/dev/null); then
  aws lambda update-function-code --function-name "$campaign_function" --zip-file "fileb://${campaign_zip}" >/dev/null
  aws lambda wait function-updated --function-name "$campaign_function"
elif [[ "$lookup_error" == *"(ResourceNotFoundException)"* ]]; then
  echo "${campaign_function}: not created by Terraform yet; skipping"
else
  echo "$lookup_error" >&2
  exit 1
fi
