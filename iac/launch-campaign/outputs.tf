output "bucket_name" {
  description = "Set OG_IMAGE_BUCKET to this on the Vercel project."
  value       = aws_s3_bucket.og_images.bucket
}

output "bucket_region" {
  description = "Set OG_IMAGE_S3_REGION to this on the Vercel project."
  value       = var.aws_region
}

output "public_base_url" {
  description = "What the app derives when OG_IMAGE_PUBLIC_BASE_URL is unset (direct S3); prefer cdn_url where the CDN is enabled."
  value       = "https://${aws_s3_bucket.og_images.bucket}.s3.${var.aws_region}.amazonaws.com"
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
  description = "Hostname of the staging/prod campaign Postgres (null on dev, which uses Neon); the direct paths — bastion tunnel and DATABASE_URL_UNPOOLED — use it. The Lambdas' DATABASE_URL uses db_proxy_endpoint instead."
  value       = local.rds_enabled ? aws_db_instance.campaign[0].address : null
}

output "db_proxy_endpoint" {
  description = "Host for the Lambdas' DATABASE_URL (db-proxy.tf; null on dev): postgres://campaign_app:<pw>@<this>:5432/launch_campaign?sslmode=no-verify."
  value       = local.rds_enabled ? aws_db_proxy.campaign[0].endpoint : null
}

output "db_proxy_auth_secret_name" {
  description = "Fill with the campaign_app credentials JSON (README's database section) before anything connects through the proxy."
  value       = local.rds_enabled ? aws_secretsmanager_secret.db_proxy_auth[0].name : null
}

output "rds_master_secret_arn" {
  description = "RDS-managed master credentials; read the password from here for the one-time role bootstrap over the bastion tunnel (README's database section)."
  value       = local.rds_enabled ? aws_db_instance.campaign[0].master_user_secret[0].secret_arn : null
}

output "ci_deploy_role_arn" {
  description = "Set the AWS_LAUNCH_CAMPAIGN_DEPLOY_ROLE_<ENV> repo secret to this; GitHub Actions assumes it via OIDC for code-only Lambda deploys (null on prod)."
  value       = local.ci_deploy_enabled ? aws_iam_role.ci_deploy[0].arn : null
}

output "bastion_instance_id" {
  description = "SSM target for the operator DB tunnel (aws ssm start-session, README's database section); null on dev."
  value       = local.rds_enabled ? aws_instance.bastion[0].id : null
}

output "api_endpoint" {
  description = "The HTTP API's execute-api endpoint; serves the backend even without the custom domain (smoke tests, dev)."
  value       = aws_apigatewayv2_api.api.api_endpoint
}

output "api_custom_domain_target" {
  description = "Point the api_domain DNS CNAME here (not needed when the alias record is managed here); set CAMPAIGN_API_ORIGIN on the Vercel project to https://<api_domain>."
  value       = local.api_domain != null ? aws_apigatewayv2_domain_name.api[0].domain_name_configuration[0].target_domain_name : null
}

output "api_secret_name" {
  description = "Fill this Secrets Manager secret with the API's JSON env (see api.tf) before the first invoke."
  value       = aws_secretsmanager_secret.api.name
}

output "api_kms_key_arn" {
  description = "The rotated CMK the API encrypts OAuth tokens with (CAMPAIGN_KMS_KEY_ID is set on the function automatically)."
  value       = aws_kms_key.api_crypto.arn
}

output "api_lambda_name" {
  description = "The API Lambda; config comes from the secret + TF-set env, nothing out-of-band."
  value       = aws_lambda_function.api.function_name
}
