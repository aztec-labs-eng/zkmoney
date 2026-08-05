output "oidc_role_arn" {
  description = "Core-infra role ARN. Set as AWS_DEPLOY_ROLE_CORE (used by iac-core.yml)."
  value       = module.oidc.role_arn
}
