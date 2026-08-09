output "name" {
  value = aws_ecr_repository.this.name
}

output "arn" {
  value = aws_ecr_repository.this.arn
}

output "url" {
  description = "Full repo URL (e.g. 123.dkr.ecr.us-east-1.amazonaws.com/obsidion-staging-fees). Append :tag to consume."
  value       = aws_ecr_repository.this.repository_url
}
