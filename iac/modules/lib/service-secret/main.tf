# One SecureString parameter per key at /obsidion/<env>/<service>/<KEY> (see
# packages/backend/src/secrets/README.md); the path/ARN outputs are pure string construction, so
# IAM scoping is identical whether the parameters exist or not. With create_parameters Terraform
# makes "REPLACE" shells — ignore_changes stops applies clobbering seeded values but a refresh
# still reads them back into state, so tiers holding funded keys set false and no value ever
# touches state.

resource "aws_ssm_parameter" "this" {
  for_each = var.create_parameters ? var.keys : {}

  name        = "/obsidion/${var.env}/${var.service}/${each.key}"
  description = each.value
  type        = "SecureString"
  tier        = "Standard"
  key_id      = var.kms_key_id
  value       = "REPLACE"

  tags = merge(var.tags, {
    env     = var.env
    service = var.service
    key     = each.key
  })

  lifecycle {
    ignore_changes = [value]
  }
}

data "aws_region" "current" {}
