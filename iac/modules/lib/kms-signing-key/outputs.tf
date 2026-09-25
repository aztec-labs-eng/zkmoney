output "key_id" {
  value = local.key_id
}

output "key_arn" {
  description = "Pass to the consumer's KMS client (e.g. process.env.SIGNING_KEY_ARN)."
  value       = local.key_arn
}

output "alias" {
  value = aws_kms_alias.this.name
}

output "byok" {
  description = "Whether this key was created with byok = true. When true, the key is in PendingImport state until packages/tooling/kms-ops/scripts/kms-import-material.sh runs."
  value       = var.byok
}
