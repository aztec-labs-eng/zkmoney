# Pure string construction for one service's SSM secret namespace (see
# packages/backend/src/secrets/README.md): the path and IAM ARN patterns for
# /obsidion/<env>/<service>/. Terraform creates NO parameters — manifest-managed values live only
# in SSM, written by iac/scripts/seed-secrets.sh (surface: iac/secrets/manifest.json), so no
# secret value can ever enter Terraform state.

data "aws_region" "current" {}
