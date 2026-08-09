# Convention-named entries in AWS Systems Manager Parameter Store.
#
# Naming, per packages/backend/src/secrets/README.md:
#   /obsidion/<env>/<service>/<KEY>
#
# One SecureString parameter per env-var key. Granular IAM (per-key
# resource policies possible) and native version history per key
# (`aws ssm get-parameter-history`).
#
# Two modes (var.create_parameters):
#   true  — Terraform creates the *shells* (value=REPLACE); the operator seeds
#           real values out-of-band with `aws ssm put-parameter --overwrite`.
#           lifecycle.ignore_changes stops apply from clobbering the seeded
#           payload, but does NOT keep it out of state: a refresh reads the
#           decrypted value back into Terraform state. Fine for low-value config.
#   false — Terraform creates nothing; the operator/seeder owns every parameter
#           end-to-end. The service reads them at runtime via GetParametersByPath
#           (path-based IAM below), so no value ever touches Terraform state.
#           Use for tiers holding funded / high-value keys.
#
# The path/ARN outputs are pure string construction, so IAM scoping is identical
# in both modes — the task role is granted the /obsidion/<env>/<service>/* path,
# not per-parameter ARNs.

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
