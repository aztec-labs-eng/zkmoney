locals {
  env         = "staging"
  name_prefix = "obsidion-${local.env}"

  # Naming follows packages/backend/src/secrets/README.md.
  secrets = {
    deploy_runtime         = { service = "deploy", purpose = "runtime", desc = "ADMIN_SECRET_KEY, L1_PRIVATE_KEY, L1_RPC_URL, DEPLOYER_PRIVATE_KEY for one-off contracts deploy + ens-gateway sepolia setup" }
    bridge_relayer_runtime = { service = "bridge-relayer", purpose = "runtime", desc = "RELAYER_PRIVATE_KEY, ADMIN_SECRET_KEY, L1_RPC_URL, AZTEC_NODE_URL. DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap." }
    fees_runtime           = { service = "fees", purpose = "runtime", desc = "OBSIDION_FPC_OPERATOR_KEY, APP_ATTEST_SIGNING_KEY. ADDRESS_REGISTRY_URL is set as a plain task env var, not in this bundle." }
    email_registry_runtime = { service = "email-registry", purpose = "runtime", desc = "DATABASE_URL (post B.4 split — no admin key)" }
    email_jwk_runtime      = { service = "email-registry-jwk", purpose = "runtime", desc = "ADMIN_SECRET_KEY for the JWK cron (post B.4 split)" }
    mailgun_runtime        = { service = "mailgun-deliver", purpose = "runtime", desc = "MAILGUN_API_KEY, MAILGUN_DOMAIN, MAILGUN_FROM for the SQS-driven delivery Lambda" }
    ens_gateway_runtime    = { service = "ens-gateway", purpose = "runtime", desc = "GATEWAY_SIGNER_PRIVATE_KEY, L1_RPC_URL. DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap. Reused by ens-gateway-poller worker. DEPLOYER_PRIVATE_KEY is NOT here — that's a one-off setup key and lives in deploy_runtime." }
  }
}

module "secrets" {
  for_each = local.secrets
  source   = "../../modules/service-secret"

  env         = local.env
  service     = each.value.service
  purpose     = each.value.purpose
  description = each.value.desc
}

# ─── Foundational shared layer ───────────────────────────────────────────────

module "core" {
  source = "../../modules/core-backend"

  name_prefix         = local.name_prefix
  azs                 = var.azs
  alb_certificate_arn = var.alb_certificate_arn

  # Staging defaults: cost-optimized, single-AZ RDS, single NAT.
  single_nat_gateway     = true
  db_multi_az            = false
  db_instance_class      = "db.t4g.micro"
  db_skip_final_snapshot = false
  db_deletion_protection = true
}

# ─── Address registry (dossier A.4) ──────────────────────────────────────────

module "address_registry" {
  source = "../../modules/address-registry"

  bucket_name         = var.address_registry_bucket_name
  aliases             = var.address_registry_aliases
  acm_certificate_arn = var.address_registry_acm_certificate_arn
}

# ─── Shared ECR repo (one per tier) ──────────────────────────────────────────
# Per-service tags (`fees-<sha>`, `ens-gateway-<sha>`, …) keep history separate
# without paying the ceremony of one repo per service.

module "ecr" {
  source = "../../modules/ecr-repo"
  name   = local.name_prefix
}

# ─── Private DNS for in-VPC service-to-service calls ─────────────────────────
# One namespace per tier. Internal services (bridge-relayer today) register
# under it; callers reach them at <service>.<namespace>:<port>.

module "cloudmap" {
  source = "../../modules/cloudmap-namespace"

  namespace   = "${local.name_prefix}.local"
  vpc_id      = module.core.vpc_id
  description = "Private DNS for ${local.name_prefix} internal services"
}

# ─── Bastion (RDS bootstrap + ad-hoc psql) ──────────────────────────────────

module "bastion" {
  source = "../../modules/bastion"

  name_prefix = local.name_prefix
  vpc_id      = module.core.vpc_id
  subnet_id   = module.core.private_subnet_ids[0]
}

# Bastion → RDS on 5432. Cross-module rule: lives at the env layer so neither
# module owns the other's SG.
resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_bastion" {
  security_group_id            = module.core.rds_security_group_id
  referenced_security_group_id = module.bastion.security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from bastion (rds-bootstrap.sh + ad-hoc psql)"
}

# ─── Services ────────────────────────────────────────────────────────────────

# TODO(sender-discovery): confirm whether this service is staying.
# It was left out of staging IaC because its long-term fate is unresolved —
# this is NOT a "wire it in later" item, it's a "decide if it survives" item.
# See dossier 15-iac-review.md #10. The service currently exists at
# packages/backend/sender-discovery/ (port 5050, DATABASE_URL, App Attest +
# Ed25519) and is in the compose path, but has no module instantiation, no
# `local.secrets` entry, and no entry in iac/scripts/rds-bootstrap.sh.
# If the decision is "keep": add (1) a `sender_discovery_runtime` secret in
# `local.secrets`, (2) a module "sender_discovery" ecs-service block
# (host_headers sender-discovery.<suffix>, container_port 5050), and (3) an
# entry "sender-discovery:sender_discovery" in rds-bootstrap.sh's SERVICES.
# If the decision is "drop": remove packages/backend/sender-discovery/ and
# its compose entries instead.

module "fees" {
  source = "../../modules/ecs-service"

  name        = "fees"
  name_prefix = local.name_prefix

  image          = "${module.ecr.url}:fees-${var.fees_image_tag}"
  container_port = 5040

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5040"
    ZK_MONEY_SECRETS_SOURCE = "aws"
    AWS_REGION              = var.aws_region
    # Plain env var (not a secret) — fees reads this to look up obsidionFPC
    # via ContractService.fetchAddressesForRegistry().
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
  }

  runtime_secret_arn = module.secrets["fees_runtime"].arn

  listener_rule = {
    host_headers = ["fees.${var.service_domain_suffix}"]
    priority     = 100
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
}

# ── ens-gateway ──────────────────────────────────────────────────────────────
# CCIP-Read gateway. secp256k1 signing (EIP-191) → key lives in KMS, app
# calls KMS.Sign at runtime. CloudFront in front of the ALB hostname for
# edge caching (same name → same answer until on-chain state changes).

module "ens_gateway_signing_key" {
  source = "../../modules/kms-signing-key"

  name        = "${local.name_prefix}-ens-gateway-signer"
  description = "ens-gateway CCIP-Read response signer (EIP-191 / secp256k1)"
  # Sign access is granted via aws_iam_role_policy.ens_gateway_kms_sign below
  # (attached after the task role exists).
}

module "ens_gateway" {
  source = "../../modules/ecs-service"

  name        = "ens-gateway"
  name_prefix = local.name_prefix

  image          = "${module.ecr.url}:ens-gateway-${var.ens_gateway_image_tag}"
  container_port = 5030

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5030"
    ZK_MONEY_SECRETS_SOURCE = "aws"
    AWS_REGION              = var.aws_region
    # TRANSITIONAL: KMS resource is provisioned and IAM is granted, but no
    # ens-gateway code path imports kmsAccount.ts yet — the live service still
    # signs with GATEWAY_SIGNER_PRIVATE_KEY out of the runtime secret bundle.
    # This env var is a placeholder so the upcoming code refactor (swap
    # privateKeyToAccount for the KMS signer) lands without an IaC change.
    # Until then, do NOT believe the gateway is KMS-signed in staging.
    GATEWAY_SIGNER_KMS_KEY_ARN = module.ens_gateway_signing_key.key_arn
    # The poller runs as its own worker (module.ens_gateway_poller below);
    # turn off the embedded one so only one process advances the cursor.
    SWEEP_POLLER_ENABLED = "false"
    # bridge-relayer is internal — Cloud Map private DNS, no ALB hop.
    RELAYER_URL = "http://bridge-relayer.${module.cloudmap.namespace}:3457"
  }

  runtime_secret_arn = module.secrets["ens_gateway_runtime"].arn

  listener_rule = {
    # CloudFront fronts this; the ALB host is internal-only, but we still
    # match on it so the listener rule is unambiguous. Lock down further by
    # adding origin_custom_headers + a host-header match if you want
    # CloudFront-only ingress.
    host_headers = ["ens-gateway.${var.service_domain_suffix}"]
    priority     = 110
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
}

# Grant the ens-gateway task role kms:Sign on the signer key. Done as a
# separate policy attachment to break the chicken-and-egg between the key
# (which wants to know its callers) and the service (which doesn't exist
# until its module is evaluated).
data "aws_iam_policy_document" "ens_gateway_kms_sign" {
  statement {
    actions   = ["kms:Sign", "kms:GetPublicKey", "kms:DescribeKey"]
    resources = [module.ens_gateway_signing_key.key_arn]
  }
}

resource "aws_iam_role_policy" "ens_gateway_kms_sign" {
  name   = "kms-sign"
  role   = module.ens_gateway.task_role_name
  policy = data.aws_iam_policy_document.ens_gateway_kms_sign.json
}

# ens-gateway sweep poller — same image, different entry. Singleton; pinned
# to FARGATE (no Spot) because mid-tick interruption costs us nothing for
# the next tick (cursor doesn't advance until success), but the reconcile
# loop deserves the stability.

module "ens_gateway_poller" {
  source = "../../modules/ecs-worker"

  name        = "ens-gateway-poller"
  name_prefix = local.name_prefix

  image   = "${module.ecr.url}:ens-gateway-${var.ens_gateway_image_tag}"
  command = ["node", "--import", "tsx", "poller.ts"]

  env = {
    NETWORK                 = "testnet"
    ZK_MONEY_SECRETS_SOURCE = "aws"
    AWS_REGION              = var.aws_region
    RELAYER_URL             = "http://bridge-relayer.${module.cloudmap.namespace}:3457"
  }

  # Same secret bundle as the HTTP service — both processes read DATABASE_URL,
  # RELAYER_URL, L1_RPC_URL, and the KMS key ARN. The poller ignores any
  # HTTP-only keys.
  runtime_secret_arn = module.secrets["ens_gateway_runtime"].arn

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

module "ens_gateway_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-ens-gateway"
  comment            = "ens-gateway CCIP-Read edge cache"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["ens-gateway.${var.service_domain_suffix}"]
  acm_certificate_arn = var.cloudfront_certificate_arn_us_east_1

  web_acl_arn = module.waf_cloudfront.web_acl_arn

  # Forward Host explicitly so the ALB listener rule's host_headers match on
  # the public hostname (ens-gateway.<suffix>) instead of the ALB's internal
  # DNS name. Without this, every CloudFront-fronted request would hit the
  # listener default action (404). Authorization + Origin retained from the
  # module default.
  forward_headers = ["Host", "Authorization", "Origin"]

  # CCIP-Read responses are deterministic per (name, function) pair until
  # on-chain state changes. Short default TTL is conservative; raise once
  # we measure cache hit rate.
  cache_ttl = {
    min     = 0
    default = 30
    max     = 300
  }
}

# ── bridge-relayer ───────────────────────────────────────────────────────────
# Internal HTTP service. Receives /sweep dispatches from ens-gateway-poller,
# signs L1 transactions, manages the L1 EOA nonce. Singleton (singleton ↔
# singleton-nonce) until C.11 advisory-lock leader election.
#
# L1 EOA → KMS. The single most sensitive key in the system never leaves the
# HSM. Service code calls KMS.Sign instead of holding RELAYER_PRIVATE_KEY in
# process memory.

module "bridge_relayer_l1_eoa" {
  source = "../../modules/kms-signing-key"

  name        = "${local.name_prefix}-bridge-relayer-l1-eoa"
  description = "bridge-relayer L1 EOA signer (secp256k1). Signs sweeps, withdraws, deposits."
  # Sign access is granted via aws_iam_role_policy.bridge_relayer_kms_sign
  # below (attached after the task role exists).
}

module "bridge_relayer" {
  source = "../../modules/ecs-internal-service"

  name        = "bridge-relayer"
  name_prefix = local.name_prefix

  image          = "${module.ecr.url}:bridge-relayer-${var.bridge_relayer_image_tag}"
  container_port = 3457

  env = {
    NETWORK                 = "testnet"
    PORT                    = "3457"
    ZK_MONEY_SECRETS_SOURCE = "aws"
    AWS_REGION              = var.aws_region
    # TRANSITIONAL: KMS resource is provisioned and IAM is granted, but no
    # bridge-relayer code path imports kmsAccount.ts yet — the live service
    # still signs L1 txs with RELAYER_PRIVATE_KEY out of the runtime secret
    # bundle. This env var is a placeholder so the upcoming code refactor
    # (swap privateKeyToAccount for the KMS signer) lands without an IaC
    # change. Until then, do NOT believe the L1 EOA is KMS-signed in staging.
    L1_EOA_KMS_KEY_ARN = module.bridge_relayer_l1_eoa.key_arn
  }

  runtime_secret_arn = module.secrets["bridge_relayer_runtime"].arn

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  cloudmap_namespace_id       = module.cloudmap.id
}

data "aws_iam_policy_document" "bridge_relayer_kms_sign" {
  statement {
    actions   = ["kms:Sign", "kms:GetPublicKey", "kms:DescribeKey"]
    resources = [module.bridge_relayer_l1_eoa.key_arn]
  }
}

resource "aws_iam_role_policy" "bridge_relayer_kms_sign" {
  name   = "kms-sign"
  role   = module.bridge_relayer.task_role_name
  policy = data.aws_iam_policy_document.bridge_relayer_kms_sign.json
}

# ─── WAF (regional + cloudfront) ─────────────────────────────────────────────
# Replaces in-process express-rate-limit (dossier C.2) and adds OWASP / IP-rep
# / known-bad-input managed rules. Two ACLs because WAFv2 scopes can't mix.

module "waf_alb" {
  source = "../../modules/waf-managed"

  name        = "${local.name_prefix}-alb"
  description = "Regional WAF for the public ALB (fees, email-registry HTTP)"
  scope       = "REGIONAL"
  alb_arn     = module.core.alb_arn

  # Staging defaults; tune per-tier. Anonymous IP block off in staging so
  # corporate VPN traffic isn't dropped during demos.
  rate_limit_per_5min = 2000
  block_anonymous_ips = false
}

module "waf_cloudfront" {
  source = "../../modules/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name        = "${local.name_prefix}-cloudfront"
  description = "CloudFront WAF (ens-gateway distribution today; future cacheable HTTP services)"
  scope       = "CLOUDFRONT"

  rate_limit_per_5min = 5000 # CCIP-Read traffic is heavier per IP than direct ALB
  block_anonymous_ips = false
}

# ── email-registry (HTTP) + JWK cron ────────────────────────────────────────
# B.4 split: HTTP service serves public traffic, JWK cron holds ADMIN_SECRET_KEY
# in a separate process so the high-privilege key never sits next to the
# request handlers. Same Docker image, two different CMDs.

module "email_registry" {
  source = "../../modules/ecs-service"

  name        = "email-registry"
  name_prefix = local.name_prefix

  image          = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"
  container_port = 5010

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5010"
    ZK_MONEY_SECRETS_SOURCE = "aws"
    AWS_REGION              = var.aws_region
    # Mailgun delivery is async via SQS — handler enqueues, Lambda calls Mailgun.
    # Removes synchronous Mailgun-HTTP-from-the-request-handler.
    MAILGUN_QUEUE_URL = module.mailgun_queue.url
  }

  runtime_secret_arn = module.secrets["email_registry_runtime"].arn

  listener_rule = {
    host_headers = ["email-registry.${var.service_domain_suffix}"]
    priority     = 120
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
}

# JWK cron — same image, jwk-cron.ts entry. Holds ADMIN_SECRET_KEY via a
# distinct runtime secret bundle; the HTTP service has no access to it because
# its task role is granted only its own secret ARN.
module "email_registry_jwk_cron" {
  source = "../../modules/ecs-worker"

  name        = "email-registry-jwk-cron"
  name_prefix = local.name_prefix

  image   = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"
  command = ["node", "--import", "tsx", "jwk-cron.ts"]

  env = {
    NETWORK                 = "testnet"
    ZK_MONEY_SECRETS_SOURCE = "aws"
    AWS_REGION              = var.aws_region
  }

  runtime_secret_arn = module.secrets["email_jwk_runtime"].arn

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

# ── Mailgun delivery (HTTP → SQS FIFO → Lambda → Mailgun) ──────────────────
# The email-registry HTTP handler enqueues `{paylinkId, recipientEmail, …}`
# to this FIFO queue (message_group_id = paylinkId for ordering, content
# dedup catches double-sends within 5 min). A Lambda consumer drains the
# queue, calls Mailgun, retries via SQS visibility-timeout on failure, DLQs
# after 3 attempts.
#
# Removes synchronous Mailgun-HTTP-from-the-request-handler — delivery is now
# durable and idempotent end-to-end.

module "mailgun_queue" {
  source = "../../modules/sqs-fifo-queue"

  name = "${local.name_prefix}-mailgun-deliver"

  # 60s visibility — Mailgun calls are sub-second; over-budget for retries.
  visibility_timeout_seconds = 60
  max_receive_count          = 3
}

module "mailgun_consumer" {
  source = "../../modules/lambda-sqs-consumer"

  name = "${local.name_prefix}-mailgun-deliver"

  # CI builds the zip from packages/backend/email-registry/src/lambda/mailgun-deliver.ts
  # and uploads. Until then, deploy a stub zip (placeholder) to bring the
  # function up. The ECR-based path is also viable; zip is lighter for a
  # consumer with no Aztec deps.
  zip_path        = var.mailgun_lambda_zip_path
  zip_source_hash = filebase64sha256(var.mailgun_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs20.x"

  queue_arn          = module.mailgun_queue.arn
  runtime_secret_arn = module.secrets["mailgun_runtime"].arn

  env = {
    ZK_MONEY_SECRETS_SOURCE = "aws"
    AWS_REGION              = var.aws_region
    MAILGUN_SECRET_ARN      = module.secrets["mailgun_runtime"].arn
  }

  # Mailgun has per-account rate limits. Cap concurrency so a queue burst
  # doesn't blow our Mailgun quota. Tune per account.
  reserved_concurrency = 5
}

# Allow the email-registry HTTP service to publish to the queue.
data "aws_iam_policy_document" "email_registry_send_mailgun" {
  statement {
    actions   = ["sqs:SendMessage", "sqs:GetQueueUrl", "sqs:GetQueueAttributes"]
    resources = [module.mailgun_queue.arn]
  }
}

resource "aws_iam_role_policy" "email_registry_send_mailgun" {
  name   = "sqs-send-mailgun"
  role   = module.email_registry.task_role_name
  policy = data.aws_iam_policy_document.email_registry_send_mailgun.json
}

# ── paylink-storage (DynamoDB + 2 Lambdas + API Gateway + CloudFront) ──────
# Per dossier 04 §"Deployment strategy". Replaces the file-backed Express
# service with a serverless KV. Native TTL closes the privacy gap (claimed
# paylinks no longer linger forever); hash-as-bearer-token is kept by design.
#
# Two Lambdas (not one) so the GET handler — which sees ~all the traffic —
# only has dynamodb:GetItem. PUT has only dynamodb:PutItem. Compromise
# blast radius is split.

module "paylink_table" {
  source = "../../modules/dynamodb-kv-table"

  name          = "${local.name_prefix}-paylinks"
  partition_key = "hash"
  ttl_attribute = "ttl"
  # Staging defaults; flip both true for prod.
  point_in_time_recovery = false
  deletion_protection    = false
}

module "paylink_get" {
  source = "../../modules/lambda-function"

  name = "${local.name_prefix}-paylink-get"

  zip_path        = var.paylink_get_lambda_zip_path
  zip_source_hash = filebase64sha256(var.paylink_get_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs20.x"
  memory_mb       = 256
  timeout_seconds = 5

  env = {
    AWS_REGION    = var.aws_region
    PAYLINK_TABLE = module.paylink_table.name
  }

  # Cap concurrency so a request flood can't pin the account-wide Lambda
  # quota or fan out into a DDB-write storm. 20 leaves headroom over expected
  # claim traffic (mailgun_consumer = 5 is the lower-volume precedent); raise
  # once we have real traffic numbers.
  reserved_concurrency = 20
}

module "paylink_store" {
  source = "../../modules/lambda-function"

  name = "${local.name_prefix}-paylink-store"

  zip_path        = var.paylink_store_lambda_zip_path
  zip_source_hash = filebase64sha256(var.paylink_store_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs20.x"
  memory_mb       = 256
  timeout_seconds = 5

  env = {
    AWS_REGION       = var.aws_region
    PAYLINK_TABLE    = module.paylink_table.name
    PAYLINK_TTL_DAYS = "30"
  }

  # Same rationale as paylink_get — cap blast radius on PutItem floods.
  reserved_concurrency = 20
}

# Per-handler IAM scoping. GET reads only; PUT writes only.
data "aws_iam_policy_document" "paylink_get" {
  statement {
    actions   = ["dynamodb:GetItem"]
    resources = [module.paylink_table.arn]
  }
}

data "aws_iam_policy_document" "paylink_store" {
  statement {
    actions   = ["dynamodb:PutItem"]
    resources = [module.paylink_table.arn]
  }
}

resource "aws_iam_role_policy" "paylink_get" {
  name   = "ddb-get"
  role   = module.paylink_get.role_name
  policy = data.aws_iam_policy_document.paylink_get.json
}

resource "aws_iam_role_policy" "paylink_store" {
  name   = "ddb-put"
  role   = module.paylink_store.role_name
  policy = data.aws_iam_policy_document.paylink_store.json
}

# ── API Gateway HTTP API (kept inline — only consumer for now) ──────────────

resource "aws_apigatewayv2_api" "paylink" {
  name          = "${local.name_prefix}-paylink"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = ["*"]
    allow_methods = ["GET", "POST", "OPTIONS"]
    allow_headers = ["content-type"]
    max_age       = 86400
  }
}

resource "aws_cloudwatch_log_group" "paylink_api" {
  name              = "/aws/apigw/${local.name_prefix}-paylink"
  retention_in_days = 30
}

resource "aws_apigatewayv2_stage" "paylink" {
  api_id      = aws_apigatewayv2_api.paylink.id
  name        = "$default"
  auto_deploy = true

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.paylink_api.arn
    format = jsonencode({
      requestId      = "$context.requestId"
      ip             = "$context.identity.sourceIp"
      requestTime    = "$context.requestTime"
      routeKey       = "$context.routeKey"
      status         = "$context.status"
      protocol       = "$context.protocol"
      responseLength = "$context.responseLength"
    })
  }

  default_route_settings {
    throttling_burst_limit = 200
    throttling_rate_limit  = 100
  }
}

resource "aws_apigatewayv2_integration" "paylink_get" {
  api_id                 = aws_apigatewayv2_api.paylink.id
  integration_type       = "AWS_PROXY"
  integration_uri        = module.paylink_get.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_integration" "paylink_store" {
  api_id                 = aws_apigatewayv2_api.paylink.id
  integration_type       = "AWS_PROXY"
  integration_uri        = module.paylink_store.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "paylink_get" {
  api_id    = aws_apigatewayv2_api.paylink.id
  route_key = "GET /paylink/{hash}"
  target    = "integrations/${aws_apigatewayv2_integration.paylink_get.id}"
}

resource "aws_apigatewayv2_route" "paylink_store" {
  api_id    = aws_apigatewayv2_api.paylink.id
  route_key = "POST /paylink/store"
  target    = "integrations/${aws_apigatewayv2_integration.paylink_store.id}"
}

resource "aws_lambda_permission" "paylink_get" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = module.paylink_get.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.paylink.execution_arn}/*/*"
}

resource "aws_lambda_permission" "paylink_store" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = module.paylink_store.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.paylink.execution_arn}/*/*"
}

# CloudFront in front. WAF reused from module.waf_cloudfront. The API
# Gateway endpoint hostname strips the stage prefix because we use $default.
module "paylink_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name = "${local.name_prefix}-paylink"
  # API Gateway invoke URL host portion. Strip https:// + path.
  origin_domain_name = replace(aws_apigatewayv2_api.paylink.api_endpoint, "https://", "")

  aliases             = ["paylink.${var.service_domain_suffix}"]
  acm_certificate_arn = var.cloudfront_certificate_arn_us_east_1

  web_acl_arn = module.waf_cloudfront.web_acl_arn

  # GET responses are deterministic per hash (encrypted blob doesn't change).
  # 60s default catches the typical "click → claim" round-trip; 5min max
  # caps how stale a cached view can be after a TTL eviction.
  cache_ttl = {
    min     = 0
    default = 60
    max     = 300
  }

  # Forward POST so /paylink/store reaches the origin uncached.
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST"]
  cached_methods  = ["GET", "HEAD"]
}

# ─── OIDC role for CI ────────────────────────────────────────────────────────

data "aws_iam_policy_document" "staging_deploy" {
  statement {
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
    resources = ["arn:aws:secretsmanager:${var.aws_region}:*:secret:zk_money/staging/*"]
  }

  # address-registry write + invalidate
  statement {
    actions   = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
    resources = [module.address_registry.bucket_arn, "${module.address_registry.bucket_arn}/*"]
  }

  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::*:distribution/${module.address_registry.distribution_id}"]
  }

  # ECR push for service images
  statement {
    actions = [
      "ecr:GetAuthorizationToken",
      "ecr:BatchCheckLayerAvailability",
      "ecr:CompleteLayerUpload",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
      "ecr:DescribeRepositories",
      "ecr:DescribeImages",
    ]
    resources = ["*"]
  }

  # ECS deploy: roll service to a new task definition
  statement {
    actions = [
      "ecs:UpdateService",
      "ecs:DescribeServices",
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
      "ecs:ListTasks",
      "ecs:DescribeTasks",
    ]
    resources = ["*"]
  }

  # iam:PassRole for the task execution + per-service task roles when registering task defs
  statement {
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::*:role/${local.name_prefix}-*"]
  }

  # CloudFront invalidation for ens-gateway after a deploy that changes
  # cacheable paths (rare, but useful to have wired).
  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::*:distribution/${module.ens_gateway_cloudfront.distribution_id}"]
  }
}

module "oidc" {
  source = "../../modules/github-oidc-role"

  env                        = local.env
  repo                       = var.github_repo
  allowed_refs               = ["refs/heads/alpha", "refs/heads/main", "environment:staging"]
  create_oidc_provider       = var.oidc_provider_arn == null
  existing_oidc_provider_arn = var.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.staging_deploy.json
}

# ─── Outputs ─────────────────────────────────────────────────────────────────

output "oidc_role_arn" {
  description = "Paste into GitHub Actions secret AWS_DEPLOY_ROLE_STAGING."
  value       = module.oidc.role_arn
}

output "address_registry_distribution_domain" {
  description = "Public CDN domain for addresses/<version>.json."
  value       = module.address_registry.distribution_domain
}

output "secret_arns" {
  value = { for k, m in module.secrets : k => m.arn }
}

output "alb_dns_name" {
  description = "Point Route53 records at this for *.staging.obsidion.xyz."
  value       = module.core.alb_dns_name
}

output "rds_master_secret_arn" {
  description = "Used by the per-service DB bootstrap step."
  value       = module.core.rds_master_secret_arn
}

output "ecr_url" {
  description = "Shared per-tier ECR repo. Push images with the convention <service>-<sha>."
  value       = module.ecr.url
}

output "bastion_instance_id" {
  description = "Connect via `aws ssm start-session --target <id>` to run rds-bootstrap.sh or ad-hoc psql."
  value       = module.bastion.instance_id
}

output "rds_endpoint" {
  description = "Used by rds-bootstrap.sh."
  value       = module.core.rds_endpoint
}

output "ens_gateway_cloudfront_domain" {
  description = "Public CDN domain for ens-gateway. Point Route53 at this for ens-gateway.<service_domain_suffix>."
  value       = module.ens_gateway_cloudfront.distribution_domain
}

output "ens_gateway_signing_key_arn" {
  description = "KMS key ARN for the ens-gateway CCIP-Read signer. Service reads via GATEWAY_SIGNER_KMS_KEY_ARN env var."
  value       = module.ens_gateway_signing_key.key_arn
}

output "ens_gateway_poller_log_group" {
  description = "CloudWatch log group for the SweepPoller worker."
  value       = module.ens_gateway_poller.log_group_name
}

output "bridge_relayer_internal_url" {
  description = "Internal URL the gateway/poller use to reach the relayer. Cloud Map private DNS, in-VPC only."
  value       = "http://${module.bridge_relayer.discovery_service_name}.${module.cloudmap.namespace}:3457"
}

output "bridge_relayer_l1_eoa_key_arn" {
  description = "KMS key for the bridge-relayer L1 EOA. Service reads via L1_EOA_KMS_KEY_ARN env var."
  value       = module.bridge_relayer_l1_eoa.key_arn
}

output "email_registry_jwk_cron_log_group" {
  description = "CloudWatch log group for the JWK cron worker."
  value       = module.email_registry_jwk_cron.log_group_name
}

output "mailgun_queue_url" {
  description = "Producer (email-registry HTTP) writes to this SQS URL."
  value       = module.mailgun_queue.url
}

output "mailgun_queue_dlq_arn" {
  description = "Dead-letter queue. Alarm on ApproximateNumberOfMessagesVisible > 0."
  value       = module.mailgun_queue.dlq_arn
}

output "mailgun_consumer_log_group" {
  description = "Tail to debug Mailgun delivery."
  value       = module.mailgun_consumer.log_group_name
}

output "waf_alb_acl_arn" {
  value = module.waf_alb.web_acl_arn
}

output "waf_cloudfront_acl_arn" {
  value = module.waf_cloudfront.web_acl_arn
}

output "paylink_table_name" {
  value = module.paylink_table.name
}

output "paylink_api_endpoint" {
  description = "Direct API Gateway endpoint (CloudFront-fronted in production traffic)."
  value       = aws_apigatewayv2_api.paylink.api_endpoint
}

output "paylink_cloudfront_domain" {
  description = "Public CDN domain for paylink. Point Route53 at this for paylink.<service_domain_suffix>."
  value       = module.paylink_cloudfront.distribution_domain
}
