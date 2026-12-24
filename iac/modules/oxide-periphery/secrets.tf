# Glue: the environment's shared secret containers, which oxide's root keeps for its own services. The services read
# them from Secrets Manager by ARN. An operator writes the values; Terraform never sees them.

locals {
  shared_secret_names = {
    L1_RPC_URL         = "l1-rpc-url"
    L1_METRICS_RPC_URL = "l1-metrics-rpc-url"
    PROVER_L1_RPC_URL  = "prover-l1-rpc-url"
    AZTEC_NODE_API_KEY = "aztec-node-api-key"
  }
  shared_secret_arns = { for ref, secret in aws_secretsmanager_secret.shared : ref => secret.arn }
}

resource "aws_kms_key" "shared_secrets" {
  description             = "zk.money ${var.target} shared service secrets"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}

resource "aws_kms_alias" "shared_secrets" {
  name          = "alias/zkmoney-${var.target}-shared-secrets"
  target_key_id = aws_kms_key.shared_secrets.key_id
}

resource "aws_secretsmanager_secret" "shared" {
  for_each                = local.shared_secret_names
  name                    = "zkmoney/${var.target}/shared/${each.value}"
  kms_key_id              = aws_kms_key.shared_secrets.arn
  recovery_window_in_days = 30
}
