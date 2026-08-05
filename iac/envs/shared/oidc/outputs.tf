output "oidc_role_arn" {
  description = "Shared-infra role ARN. Set as AWS_DEPLOY_ROLE_SHARED (used by iac-shared.yml)."
  value       = module.oidc.role_arn
}
