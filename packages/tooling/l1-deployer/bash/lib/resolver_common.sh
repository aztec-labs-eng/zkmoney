#!/usr/bin/env bash
# Shared resolver namespace selected by the deployer. The resolver lives in iac/oxide-periphery.
# shellcheck disable=SC2034

# shellcheck source=bash/lib/periphery_root.sh
source "$(dirname "${BASH_SOURCE[0]}")/periphery_root.sh"

resolver_load_namespace() {
  : "${TARGET_ENVIRONMENT:?TARGET_ENVIRONMENT is required}"
  : "${OPERATOR_ID:?OPERATOR_ID is required}"

  [[ $TARGET_ENVIRONMENT =~ ^[a-z][a-z0-9-]{0,14}[a-z0-9]$ ]] || {
    echo 'TARGET_ENVIRONMENT must be a 2-16 character lowercase DNS label' >&2
    return 2
  }
  # The operator ID grammar of src/lib/unit_id.ts.
  [[ $OPERATOR_ID =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ && ${#OPERATOR_ID} -le 32 ]] || {
    echo 'OPERATOR_ID must be a lowercase DNS label, at most 32 characters' >&2
    return 2
  }
  # The resolver's first release adds its gateway to the collector's producers, and with it this ingress rule.
  resolver_scopes=('module.oxide_periphery.module.resolver[0]' 'aws_ssm_parameter.release["resolver"]'
    'module.oxide_periphery.module.otel_collector.aws_vpc_security_group_ingress_rule.otlp_from_producer["resolver-gateway"]')
}
