output "oidc_role_arn" {
  description = "Prod admin role ARN. Set as AWS_DEPLOY_ROLE_PROD (used by deploy-prod.yml)."
  value       = module.admin_role.role_arn
}

output "oidc_role_name" {
  value = module.admin_role.role_name
}

output "permissions_boundary_arn" {
  value = aws_iam_policy.boundary.arn
}
