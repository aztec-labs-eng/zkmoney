resource "aws_kms_key" "secrets" {
  description             = "${local.name} application secret containers"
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
resource "aws_secretsmanager_secret" "resolver" {
  for_each                = local.secret_names
  name                    = "${local.name}/${each.key}"
  kms_key_id              = aws_kms_key.secrets.arn
  recovery_window_in_days = 30
}
resource "aws_secretsmanager_secret_version" "valkey_url" {
  secret_id     = aws_secretsmanager_secret.resolver["valkey-url"].id
  secret_string = "rediss://:${random_password.valkey.result}@${aws_elasticache_replication_group.resolver.primary_endpoint_address}:6379"
}
