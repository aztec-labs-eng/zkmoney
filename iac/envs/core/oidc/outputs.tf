output "oidc_role_arn" {
  description = "Core-infra role ARN. Set as AWS_DEPLOY_ROLE_CORE (used by upgrade-core.yml)."
  value       = module.oidc.role_arn
}
