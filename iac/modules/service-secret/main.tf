# Convention-named entry in AWS Secrets Manager.
#
# Naming, per packages/backend/src/secrets/README.md:
#   zk_money/<env>/<service>/<purpose>
#
# This module only creates the *shell* — the value is pasted in via the AWS
# console (one-time) or rotated by an operator. We do not store secret values
# in Terraform state.

resource "aws_secretsmanager_secret" "this" {
  name                    = "zk_money/${var.env}/${var.service}/${var.purpose}"
  description             = var.description
  recovery_window_in_days = var.recovery_window_in_days
  kms_key_id              = var.kms_key_id

  tags = merge(var.tags, {
    env     = var.env
    service = var.service
    purpose = var.purpose
  })
}
