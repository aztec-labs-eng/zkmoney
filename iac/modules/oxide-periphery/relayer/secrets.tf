resource "aws_kms_key" "secrets" {
  description             = "${local.name} secret containers"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}
resource "aws_kms_alias" "secrets" {
  name          = "alias/${local.name}-secrets"
  target_key_id = aws_kms_key.secrets.key_id
}

locals {
  env_secrets  = jsondecode(file("${path.module}/env.json")).secrets
  secret_names = toset([for secret in values(local.env_secrets) : secret.secretName if can(secret.secretName)])
  shared_secret_slots = {
    for key, secret in local.env_secrets :
    secret.slot => secret.ref
    if can(secret.ref) && can(secret.slot)
  }
}
# Every container of env.json, with or without a prover node, so a release that adds one replaces no host.
resource "aws_secretsmanager_secret" "relayer" {
  for_each                = local.secret_names
  name                    = "${local.name}/${each.key}"
  kms_key_id              = aws_kms_key.secrets.arn
  recovery_window_in_days = 30
}

locals {
  secret_arns = merge(
    { for name, secret in aws_secretsmanager_secret.relayer : name => secret.arn },
    { for slot, ref in local.shared_secret_slots : slot => var.shared_secret_arns[ref] },
    # Not in env.json, which lists the secrets that the deployer seeds or reads.
    { "prover-l1-rpc-url" = var.shared_secret_arns["PROVER_L1_RPC_URL"] }
  )
}
