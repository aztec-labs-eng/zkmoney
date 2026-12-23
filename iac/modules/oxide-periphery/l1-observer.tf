# The L1 observer: a scheduled Lambda that publishes L1 protocol metrics and L2 chain checks. This module owns its
# substrate and alarms (l1-observer) and its image repository. The observer module deploys the Lambda and its
# schedule from the handles below.
resource "aws_ecr_repository" "l1_observer" {
  name                 = "zkmoney-l1-observer-${var.target}"
  image_tag_mutability = "IMMUTABLE"

  encryption_configuration {
    encryption_type = "AES256"
  }
  image_scanning_configuration {
    scan_on_push = true
  }
}

module "l1_observer" {
  source              = "./l1-observer"
  account_id          = var.account_id
  deployment_env_name = var.oxide_environment
  target              = var.target
  ssm_prefix          = var.ssm_prefix
  kms_key_arn         = aws_kms_key.shared_secrets.arn
  region              = var.region
  vpc_id              = local.network.vpc_id
  l1_rpc_secret_arn   = aws_secretsmanager_secret.shared["L1_METRICS_RPC_URL"].arn

  alarm_sns_topic_arn           = var.alarm_topic_arn
  migration_subsidy_low_tokens  = 100
  fpc_funder_bounty_tokens      = 1
  fpc_funder_bounty_minutes     = 60
  token_symbols                 = var.l1_observer_token_symbols
  escrow_drop_alarm_tokens      = 5000
  missing_alarm_minutes         = 20
  lambda_error_alarm_count      = 2
  aztec_node_api_key_secret_arn = aws_secretsmanager_secret.shared["AZTEC_NODE_API_KEY"].arn
  check_failure_minutes         = 30
  check_failure_count           = 2
  relay_balance_low_tokens      = 2800
  fee_juice_low_tokens          = 1200
  fee_pool_low_tokens           = 25000
  funder_ending_seconds         = 1209600
  relay_request_stuck_seconds   = 3600
  permissions_boundary_arn      = var.permissions_boundary_arn
}

locals {
  l1_observer_handles = {
    "function-name"      = module.l1_observer.function_name
    "execution-role-arn" = module.l1_observer.execution_role_arn
    "security-group-id"  = module.l1_observer.security_group_id
    "subnet-ids"         = join(",", local.network.private_subnet_ids)
    "state-bucket"       = module.l1_observer.state_bucket_name
    "kms-key-arn"        = aws_kms_key.shared_secrets.arn
  }
}

module "observer" {
  source = "./observer"

  deployment_env            = var.oxide_environment
  target                    = var.target
  ssm_prefix                = var.ssm_prefix
  manifest_url              = try(var.l1_observer.manifest_url, null)
  image                     = var.l1_observer == null ? null : "${aws_ecr_repository.l1_observer.repository_url}@${var.l1_observer.image_digest}"
  handles                   = local.l1_observer_handles
  otel_metrics_endpoint_url = module.otel_collector.metrics_endpoint_url
}
