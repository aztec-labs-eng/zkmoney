output "key_id" {
  value = aws_kms_key.this.key_id
}

output "key_arn" {
  description = "Pass to the consumer's KMS client (e.g. process.env.SIGNING_KEY_ARN)."
  value       = aws_kms_key.this.arn
}

output "alias" {
  value = aws_kms_alias.this.name
}
