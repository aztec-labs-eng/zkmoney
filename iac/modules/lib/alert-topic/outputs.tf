output "arn" {
  description = "ARN of the encrypted SNS alert topic."
  value       = aws_sns_topic.this.arn
}

output "name" {
  description = "Name of the encrypted SNS alert topic."
  value       = aws_sns_topic.this.name
}

output "kms_key_arn" {
  description = "ARN of the KMS key encrypting the alert topic."
  value       = aws_kms_key.this.arn
}
