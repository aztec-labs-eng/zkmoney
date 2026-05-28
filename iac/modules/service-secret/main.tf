# Convention-named entries in AWS Systems Manager Parameter Store.
#
# Naming, per packages/backend/src/secrets/README.md:
#   /obsidion/<env>/<service>/<KEY>
#
# One SecureString parameter per env-var key. Granular IAM (per-key
# resource policies possible) and native version history per key
# (`aws ssm get-parameter-history`).
#
# This module only creates the *shells* (parameters with placeholder
# values) — real values are pasted in via the AWS console or
# `aws ssm put-parameter --overwrite ...`. Terraform doesn't store the
# values; lifecycle.ignore_changes prevents apply from clobbering
# populated payloads.

resource "aws_ssm_parameter" "this" {
  for_each = var.keys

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
