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

output "apex_distribution_id" {
  description = "The zk.money + www distribution: the target of `aws cloudfront associate-alias`."
  value       = aws_cloudfront_distribution.apex.id
}

output "apex_distribution_domain_name" {
  description = "The apex distribution's CloudFront domain: the _zk.money / _www.zk.money TXT value an alias move checks."
  value       = aws_cloudfront_distribution.apex.domain_name
}
