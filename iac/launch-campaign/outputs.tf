output "bucket_name" {
  description = "Set OG_IMAGE_BUCKET to this on the Vercel project."
  value       = aws_s3_bucket.og_images.bucket
}

output "bucket_region" {
  description = "Set OG_IMAGE_S3_REGION to this on the Vercel project."
  value       = local.region
}

output "public_base_url" {
  description = "What the app derives when OG_IMAGE_PUBLIC_BASE_URL is unset (direct S3); prefer cdn_url where the CDN is enabled."
  value       = "https://${aws_s3_bucket.og_images.bucket}.s3.${local.region}.amazonaws.com"
}

output "cdn_url" {
  description = "Where served card URLs point (OG_IMAGE_PUBLIC_BASE_URL is set on the API function automatically); for out-of-AWS writers that want CDN URLs, set their env to this."
  value       = local.cdn_domain != null ? "https://${local.cdn_domain}" : null
}

output "writer_user_name" {
  description = "IAM user whose access key feeds OG_IMAGE_S3_ACCESS_KEY_ID / OG_IMAGE_S3_SECRET_ACCESS_KEY (create the key out-of-band)."
  value       = aws_iam_user.og_writer.name
}

output "push_queue_url" {
  description = "Set PUSH_SQS_QUEUE_URL to this (and PUSH_SQS_REGION to the bucket_region output)."
  value       = aws_sqs_queue.push.url
}

output "push_user_name" {
  description = "IAM user for out-of-AWS senders needing static credentials (standard AWS env vars; create the key out-of-band). Local runs use the ambient chain instead."
  value       = aws_iam_user.push.name
}

output "push_lambda_name" {
  description = "The serverless queue consumer; config comes from the launch-campaign-push-<env> secret (fill it like the API's, or pnpm secrets:push covers both)."
  value       = aws_lambda_function.push_worker.function_name
}

output "rds_address" {
  description = "Hostname of the staging/prod campaign Postgres (null on dev, which uses Neon) for composing DATABASE_URL; private, reachable only from the Lambdas."
  value       = local.rds_enabled ? aws_db_instance.campaign[0].address : null
}

output "rds_master_secret_arn" {
  description = "RDS-managed master credentials; read the password from here for the one-time role bootstrap over the bastion tunnel (README's database section)."
  value       = local.rds_enabled ? aws_db_instance.campaign[0].master_user_secret[0].secret_arn : null
}

output "rds_proxy_auth_secret_name" {
  description = "Secret to populate manually with the database username and password; null on dev."
  value       = local.rds_enabled ? aws_secretsmanager_secret.db_proxy_auth[0].name : null
}

output "rds_proxy_endpoint" {
  description = "IAM-authenticated endpoint when the proxy exists; its presence does not indicate active traffic."
  value       = local.rds_proxy_enabled ? aws_db_proxy.campaign[0].endpoint : null
}

output "ci_deploy_role_arn" {
  description = "Code-only OIDC role passed from the infrastructure job to backend deployment."
  value       = local.ci_deploy_enabled ? aws_iam_role.ci_deploy[0].arn : null
}

output "ci_plan_role_arn" {
  description = "Set the AWS_LAUNCH_CAMPAIGN_PLAN_ROLE_STAGING repo secret to this; ci-infra.yml's PR plan job assumes it via OIDC (staging only, read-only)."
  value       = local.ci_plan_enabled ? aws_iam_role.ci_plan[0].arn : null
}

output "bastion_instance_id" {
  description = "SSM target for the operator DB tunnel (aws ssm start-session, README's database section); null on dev."
  value       = local.rds_enabled ? aws_instance.bastion[0].id : null
}

output "site_url" {
  description = "The parallel AWS front end (frontend.tf); the custom hostname when set, else the CloudFront one."
  value       = "https://${local.site_host}"
}

output "invite_url" {
  description = "The parallel bare-domain invite host (invite.tf), or null when disabled."
  value       = local.invite_enabled ? "https://${local.invite_domain}" : null
}

output "frontend_bucket_name" {
  description = "Private bucket the front-end bundle is published to (README's publish steps)."
  value       = aws_s3_bucket.frontend.id
}

output "frontend_distribution_id" {
  description = "CloudFront distribution of the parallel front end, for invalidations after a publish."
  value       = aws_cloudfront_distribution.frontend.id
}

output "frontend_preview_url_pattern" {
  description = "Stable staging-backed PR preview pattern, or null where previews are disabled."
  value       = local.preview_enabled ? "https://pr-<number>.${local.preview_host_zone}" : null
}

output "frontend_preview_distribution_id" {
  description = "Shared staging-backed PR preview distribution, or null where previews are disabled."
  value       = local.preview_enabled ? aws_cloudfront_distribution.frontend_preview[0].id : null
}

output "frontend_auth_kvs_arn" {
  description = "KeyValueStore holding the edge secrets (basic-auth, origin-secret); written out-of-band, see README."
  value       = aws_cloudfront_key_value_store.frontend_auth.arn
}

output "api_endpoint" {
  description = "Stamped CloudFront origin when no custom domain exists; null when execute-api is disabled. Smoke tests use the site URL."
  value       = local.api_domain != null ? null : aws_apigatewayv2_api.api.api_endpoint
}

output "api_custom_domain_target" {
  description = "API Gateway's regional endpoint behind api_domain (the alias record in api.tf already points at it); set CAMPAIGN_API_ORIGIN on the Vercel project to https://<api_domain>."
  value       = local.api_domain != null ? aws_apigatewayv2_domain_name.api[0].domain_name_configuration[0].target_domain_name : null
}

output "api_secret_name" {
  description = "Fill this Secrets Manager secret with the API's JSON env (see api.tf) before the first invoke."
  value       = aws_secretsmanager_secret.api.name
}

output "api_gateway_id" {
  description = "HTTP API id for resetting authorizer caches during origin-secret rotation."
  value       = aws_apigatewayv2_api.api.id
}

output "authorizer_lambda_name" {
  value = aws_lambda_function.authorizer.function_name
}

output "waf_web_acl_arn" {
  description = "Campaign CloudFront WAF ACL attached to the site and any enabled preview and invite distributions."
  value       = module.waf.web_acl_arn
}

output "waf_log_group_name" {
  description = "CloudWatch log group receiving redacted campaign WAF logs."
  value       = module.waf.log_group_name
}

output "api_kms_key_arn" {
  description = "The rotated CMK the API encrypts OAuth tokens with (CAMPAIGN_KMS_KEY_ID is set on the function automatically)."
  value       = aws_kms_key.api_crypto.arn
}

output "api_lambda_name" {
  description = "The API Lambda; config comes from the secret + TF-set env, nothing out-of-band."
  value       = aws_lambda_function.api.function_name
}

output "observability_alert_topic_arn" {
  description = "Encrypted SNS topic for campaign alarms; null on dev. Alarm actions are initially disabled."
  value       = one(module.campaign_observability[*].alert_topic_arn)
}

output "observability_dashboard_name" {
  description = "CloudWatch campaign operations dashboard; null on dev."
  value       = one(module.campaign_observability[*].dashboard_name)
}

output "facts_worker_name" {
  value = try(aws_lambda_function.facts[0].function_name, null)
}

output "facts_worker_arn" {
  value = try(aws_lambda_function.facts[0].arn, null)
}

output "facts_log_group" {
  value = try(aws_cloudwatch_log_group.facts[0].name, null)
}

output "facts_schedule" {
  value = local.facts_enabled ? {
    name  = aws_scheduler_schedule.facts[0].name
    group = local.facts_group_name
    arn   = aws_scheduler_schedule.facts[0].arn
    state = aws_scheduler_schedule.facts[0].state
  } : null
}

output "facts_failure_queues" {
  value = { for kind, queue in aws_sqs_queue.facts_failure : kind => queue.url }
}

output "facts_alarm_actions" {
  value       = var.facts_alarm_actions
  description = "Empty means detection only. Nonempty destinations still require subscription delivery verification."
}

output "facts_absence_alarm_enabled" {
  description = "Persisted monitoring state; normal rollout keeps this true after the first activation, even when forwarding is paused."
  value       = local.facts_enabled && (var.facts_schedule_enabled || var.facts_absence_alarm_enabled)
}
