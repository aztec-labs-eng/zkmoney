# Pure string construction for one service's SSM secret namespace (see
# packages/backend/src/secrets/README.md): the path and IAM ARN patterns for
# /obsidion/<env>/<service>/. Terraform creates NO parameters — GitHub Environments are the
# source of truth and .github/scripts/sync-secrets.sh is the only SSM writer (surface defined
# in iac/secrets/manifest.json), so no secret value can ever enter Terraform state.

data "aws_region" "current" {}
