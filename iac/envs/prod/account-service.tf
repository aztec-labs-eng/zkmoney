# account-service.tf — L1 ERC-4337 onboarding operator (DESIGN.md §3.5).
# SINGLETON: the bundler serializes its shared L1 EOA nonce in-process, so the
# service can't scale horizontally. Signing keys: domainOwner + paymaster-signer
# are KMS (secrets.tf), wired as ARNs below plus a kms:Sign grant; the bundler
# stays a raw hot key in SSM. DATABASE_URL is bootstrapped out-of-band (core.tf).

variable "account_service_image_tag" {
  description = "Container tag for account-service. CI sets it to the commit SHA."
  type        = string
  default     = "latest"
}

variable "account_service_track_deployed_image" {
  description = "Reuse the live task-def image (true, the default; CI deploy rolls own it) vs pin account_service_image_tag (false). Default true so steady-state applies never clobber the CI-rolled image. A cold bring-up MUST pass -var 'account_service_track_deployed_image=false' for the first apply (the track data source errors when the task-def family does not exist yet), then let it fall back to the default."
  type        = bool
  default     = true
}

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES. Default is the full gasless stack (\"domain,paymaster,bundler\"). A cold bring-up MUST pass -var 'account_service_enabled_services=domain' for the initial apply — paymaster/bundler fail closed without funding + OxidePaymaster.setSigner + bundler allowlist (phase-7b checklist) — then fall back to the default once those are green."
  type        = string
  default     = "domain,paymaster,bundler"
}

variable "account_service_per_op_max_cost_wei" {
  description = "Funding-monitor per-op cost anchor (wei). Read only when paymaster/bundler are enabled (the monitor is gated on them in app.ts) — unused/inert in domain mode. Default 430000000000000000 (0.43 ETH) matches the app-side fallback in config.ts."
  type        = string
  default     = "430000000000000000"
}

module "account_service" {
  source = "../../modules/ecs-service"

  name        = "account-service"
  name_prefix = local.name_prefix

  cpu    = 512
  memory = 2048

  image                = "${module.ecr.url}:account-service-${var.account_service_image_tag}"
  track_deployed_image = var.account_service_track_deployed_image
  container_port       = 5060

  # SINGLETON — the bundler's shared L1 EOA nonce is serialized in-process only
  # (BundlerService NonceLock); two tasks race the same pending nonce. min == max
  # == 1 disables autoscaling. Never raise without a cross-process nonce allocator.
  desired_count = 1
  autoscale = {
    min        = 1
    max        = 1
    target_cpu = 60
  }
  is_critical = true # on-demand FARGATE, no Spot — a funded operator with in-flight L1 txs

  env = {
    PORT                    = "5060"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    ENABLED_SERVICES        = var.account_service_enabled_services
    OXIDE_ACCOUNT_CHAIN_ID  = "1" # Ethereum mainnet — flip to 11155111 for prod-on-testnet
    # domainOwner + paymaster-signer sign via KMS (ARNs below). The bundler is a
    # raw hot key in SSM, so ALLOW_RAW_KEYS must stay on — it's a global flag; the
    # two KMS signers are unaffected (config picks KMS when the ARN is set).
    ALLOW_RAW_KEYS                             = "true"
    OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN     = module.account_service_domain_owner.key_arn
    OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN = module.account_service_paymaster_signer.key_arn
    OXIDE_ACCOUNT_FUNDING_MONITOR_ENABLED      = "true"
    OXIDE_ACCOUNT_PER_OP_MAX_COST_WEI          = var.account_service_per_op_max_cost_wei
  }

  runtime_secret_arns = [
    module.secrets["common"].arn_pattern, module.secrets["common"].path_arn,
    module.secrets["account-service"].arn_pattern, module.secrets["account-service"].path_arn,
  ]

  listener_rule = {
    host_headers = ["account.${var.service_domain_zone}"]
    priority     = 140
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
  origin_verify_secret        = random_password.origin_verify.result
}

# The kms-signing-key policy is account-root only, so the task role needs an
# identity-policy grant to actually sign — without it every operation fails with
# AccessDenied. (No staging precedent: staging used raw keys.)
data "aws_iam_policy_document" "account_service_kms_sign" {
  statement {
    actions = ["kms:Sign", "kms:GetPublicKey"]
    resources = [
      module.account_service_domain_owner.key_arn,
      module.account_service_paymaster_signer.key_arn,
    ]
  }
}

resource "aws_iam_role_policy" "account_service_kms_sign" {
  name   = "kms-sign"
  role   = module.account_service.task_role_name
  policy = data.aws_iam_policy_document.account_service_kms_sign.json
}

# App-Attest gate reads x-app-attest-assertion — it MUST be in forward_headers or
# the edge (whitelist origin-request policy) strips it and every device request
# 401s permanently.
module "account_service_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-account-service"
  comment            = "account-service edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["account.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  forward_headers = ["Host", "Authorization", "Origin", "x-app-attest-assertion"]

  # Lock the ALB to this distribution: always sent to the origin (independent of
  # the origin-request policy), and required by the ALB listener rule.
  origin_custom_headers = [{ name = "x-origin-verify", value = random_password.origin_verify.result }]

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]

  # Long onboarding/proving requests exceed the 30s default. 120 = the current
  # "Response timeout per origin" quota in this account; request an increase (AWS max 180) for more.
  origin_read_timeout = 120
}

resource "aws_route53_record" "account_service" {
  count   = var.publish_dns ? 1 : 0 # gated pre-launch — see variables.tf
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "account.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.account_service_cloudfront.distribution_domain
    zone_id                = module.account_service_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}
