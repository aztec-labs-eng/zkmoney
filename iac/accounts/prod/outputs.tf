output "zone_id" {
  description = "Hosted zone ID for zk.money. Other roots (envs/*) reference this when creating records or delegated subzones."
  value       = aws_route53_zone.zk_money.zone_id
}

output "name_servers" {
  description = "Route 53 NS set. Step 1 of the GoDaddy cutover: set these as the domain's nameservers (replace all four GoDaddy ones)."
  value       = aws_route53_zone.zk_money.name_servers
}

output "ds_record" {
  description = "DS record for the parent (.money) registry, for verification against what the registry serves post-publication — actual publication happens via the (commented) aws_route53domains_delegation_signer_record after the registrar transfer. Format: <key tag> <algorithm> <digest type> <digest>."
  value       = aws_route53_key_signing_key.zk_money.ds_record
}

output "dnssec_kms_key_arn" {
  description = "us-east-1 KMS key backing the KSK. Never delete while the DS record is published."
  value       = aws_kms_key.dnssec.arn
}

output "deploy_role_arn" {
  description = "Set as AWS_DEPLOY_ROLE_PROD in the production GitHub environment."
  value       = module.deploy.role_arn
}

output "marketing_role_arn" {
  description = "Set as AWS_MARKETING_ROLE_ARN in the marketing-production GitHub environment."
  value       = module.marketing.role_arn
}

output "slack_alerts_configuration_arn" {
  description = "Amazon Q Developer in chat applications configuration routing the account-owned regional production alert topics to Slack."
  value       = aws_chatbot_slack_channel_configuration.alerts.chat_configuration_arn
}

output "regional_alert_topic_arn" {
  description = "Account-owned production alert topic for resources in the primary region."
  value       = local.regional_alerts_distinct ? one(module.regional_alerts[*].arn) : module.us_east_1_alerts.arn
}

output "us_east_1_alert_topic_arn" {
  description = "Account-owned production alert topic for us-east-1 CloudFront and campaign resources."
  value       = module.us_east_1_alerts.arn
}

output "feature_config_publish_role_arn" {
  description = "Set as the AWS_ROLE_ARN secret in the cdn-production GitHub environment."
  value       = module.feature_config_publish.role_arn
}

output "maintenance_role_arn" {
  description = "Set as the AWS_MAINTENANCE_ROLE_ARN variable in the maintenance-production GitHub environment."
  value       = module.maintenance.role_arn
}

output "oxide_periphery_deploy_role_arns" {
  description = "Set each as the AWS_DEPLOYMENT_ROLE_ARN variable in its GitHub environment (oxide-periphery-v6-prod)."
  value       = { for environment, role in module.oxide_periphery_deploy : environment => role.role_arn }
}
