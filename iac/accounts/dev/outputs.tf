output "zone_id" {
  value = aws_route53_zone.service.zone_id
}

output "name_servers" {
  description = "Must match the `dev` NS record set in the parent zk.money zone (iac/accounts/prod/dns.tf)."
  value       = aws_route53_zone.service.name_servers
}

output "deploy_role_arn" {
  description = "GitHub Actions deploy role for the dev tier."
  value       = module.deploy.role_arn
}

output "plyg_name_servers" {
  value = aws_route53_zone.plyg.name_servers
}

output "playground_role_arn" {
  description = "GitHub Actions deploy role for playground."
  value       = module.playground.role_arn
}

output "feature_config_publish_role_arn" {
  description = "Set as the AWS_ROLE_ARN secret in the cdn-dev GitHub environment."
  value       = module.feature_config_publish.role_arn
}

output "preview_role_arn" {
  description = "Set as the AWS_PREVIEW_ROLE_ARN_DEV variable in the preview-deployments GitHub environment."
  value       = module.preview.role_arn
}

output "oxide_periphery_deploy_role_arns" {
  description = "Set each as the AWS_DEPLOYMENT_ROLE_ARN variable in its GitHub environment (oxide-periphery-dev, oxide-periphery-devnext, oxide-periphery-zkpassport, oxide-periphery-postquantum)."
  value       = { for environment, role in module.oxide_periphery_deploy : environment => role.role_arn }
}
