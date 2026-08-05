output "oidc_role_arn" {
  description = "Core-infra apply role ARN. Set as the AWS_DEPLOY_ROLE_CORE environment secret on infra-core (used by upgrade-core.yml)."
  value       = module.oidc.role_arn
}

output "oidc_plan_role_arn" {
  description = "Core-infra plan role ARN (read-only). Set as the AWS_DEPLOY_ROLE_CORE_PLAN repository secret — NOT environment-scoped, since the plan job deliberately carries no environment (used by upgrade-core.yml)."
  value       = module.oidc_plan.role_arn
}
