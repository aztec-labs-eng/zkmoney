# Ships the prod tier's CloudWatch logs to Sentinel's log passthrough (Sentinel log source
# "zkmoney"): subscription filter → Firehose → Sentinel's ingest webhook. Account-owned like the
# alert topics in slack.tf — the app root owns the log groups, this root owns the transport.
#
# Both credentials were written by hand from the Sentinel log-source create response:
#   sentinel/log-stream/zkmoney/access-key   Secrets Manager, {"api_key": "<key>"}
#   /sentinel/log-stream/zkmoney/ingest-url  SSM String
# Firehose reads the key from the secret at delivery time, so it never enters this root's state;
# only the secret's ARN does. Rotating the key in Sentinel is a put-secret-value — Firehose picks
# it up within 10 minutes, and Sentinel keeps the previous key valid until the next rotation.

module "sentinel_logs" {
  source = "git::https://github.com/aztec-labs-eng/chainalert-sentinel.git//modules/aws/terraform/sentinel_log_stream?ref=log-stream-v3"

  name_prefix = "obsidion-prod"
  # A group missing here fails the apply, not silently.
  log_group_names = [
    # Created by iac/zkmoney-app as prod.
    "/ecs/obsidion-prod-account-service",
    "/ecs/obsidion-prod-zkmoney-api",
    "/ecs/obsidion-prod-oidc-jwk-cron",
    # Oxide's TEE fleet in this account; created outside this repo.
    "/oxide/tee/oxide-tee-sky-prod-flt-sky-v1/router",
  ]

  ingest_url_ssm_parameter = "/sentinel/log-stream/zkmoney/ingest-url"
  access_key_secret_arn    = data.aws_secretsmanager_secret.sentinel_access_key.arn

  tags = local.observability_tags
}

# Metadata only — this data source never reads the secret's value.
data "aws_secretsmanager_secret" "sentinel_access_key" {
  name = "sentinel/log-stream/zkmoney/access-key"
}

output "sentinel_firehose_arn" {
  description = "Firehose stream delivering to Sentinel. Set it as the zkmoney log source's source-ARN pin."
  value       = module.sentinel_logs.firehose_arn
}
