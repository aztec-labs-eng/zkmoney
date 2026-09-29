output "role_arn" {
  description = "ARN of the IAM role GitHub Actions assumes via OIDC."
  value       = aws_iam_role.this.arn
}

output "role_name" {
  value = aws_iam_role.this.name
}

output "subjects" {
  description = "`sub` claim values the trust policy accepts: exact values when sub_claim_prefix is set, StringLike patterns otherwise."
  value       = local.subjects
}
