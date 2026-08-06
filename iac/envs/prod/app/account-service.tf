# account-service.tf — L1 ERC-4337 onboarding operator (DESIGN.md §3.5).
# Sponsorship + bundling are Pimlico-hosted (OXIDE_ACCOUNT_PIMLICO_API_KEY in SSM
# is both the credential and the boot-time mode switch; spend is capped by the
# Pimlico sponsorship policy). The one signing key (domainOwner) is KMS
# (secrets.tf), wired as an ARN below plus a kms:Sign grant. DATABASE_URL is
# bootstrapped out-of-band (core.tf).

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
  description = "account-service ENABLED_SERVICES. Default is the full gasless stack (\"domain,paymaster,bundler\"). A cold bring-up MUST pass -var 'account_service_enabled_services=domain' for the initial apply — paymaster/bundler fail closed until OXIDE_ACCOUNT_PIMLICO_API_KEY (+ the sponsorship policy id) is seeded — then fall back to the default once that's green."
  type        = string
  default     = "domain,paymaster,bundler"
}

module "account_service" {
  source = "../../../modules/ecs-service"

  name        = "account-service"
  name_prefix = local.name_prefix

  cpu    = 512
  memory = 2048

  image                = "${module.ecr.url}:account-service-${var.account_service_image_tag}"
  track_deployed_image = var.account_service_track_deployed_image
  container_port       = 5060

  # min == max == 1 disables autoscaling. The service is per-request stateless
  # (bundling is Pimlico-hosted); raise when load warrants it.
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
    # The one signing key (domainOwner) signs via KMS; no raw keys in prod.
    OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN = module.account_service_domain_owner.key_arn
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
    ]
  }
}

resource "aws_iam_role_policy" "account_service_kms_sign" {
  name   = "kms-sign"
  role   = module.account_service.task_role_name
  policy = data.aws_iam_policy_document.account_service_kms_sign.json
}

# Dedicated ACL: per-route per-IP rate rules the shared blanket can't express.
# All scoped rules currently run count-mode (observe-only — the blocking 5000
# blanket is the only enforcement on this ACL); each is individually promotable
# to block from its own CloudWatch count metric, prod only on its own
# observation window. Same rule shapes and limits as staging by design.
# bundler-receipt is open and app-unlimited, so its rule is the intended bound
# for that route once promoted. The blanket matches the shared ACL's 5000 so
# the swap tightens nothing; sampling is off because sampled requests retain
# credential headers and cannot be redacted.
module "account_service_waf" {
  source = "../../../modules/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name        = "${local.name_prefix}-account-service"
  description = "account-service edge WAF - per-route rate rules, count-first"
  scope       = "CLOUDFRONT"

  rate_limit_per_5min      = 5000
  block_anonymous_ips      = false
  sampled_requests_enabled = false

  scoped_rate_rules = [
    { name = "attest-key", priority = 50, limit = 60, method = "POST", path_pattern = "^/attest/key/?$", action = "count" },
    { name = "xauth-start", priority = 51, limit = 60, method = "POST", path_pattern = "^/xauth/start/?$", action = "count" },
    { name = "xauth-session", priority = 52, limit = 60, method = "POST", path_pattern = "^/xauth/session/?$", action = "count" },
    { name = "domain-sign", priority = 53, limit = 60, method = "POST", path_pattern = "^/domain/sign/?$", action = "count" },
    { name = "paymaster-sponsor", priority = 54, limit = 60, method = "POST", path_pattern = "^/paymaster/sponsor/?$", action = "count" },
    { name = "bundler-bundle", priority = 55, limit = 60, method = "POST", path_pattern = "^/bundler/bundle/?$", action = "count" },
    { name = "bundler-receipt", priority = 56, limit = 900, method = "POST", path_pattern = "^/bundler/receipt/?$", action = "count" },
  ]
}

# App-Attest gate reads x-app-attest-assertion — it MUST be in forward_headers or
# the edge (whitelist origin-request policy) strips it and every device request
# 401s permanently.
module "account_service_cloudfront" {
  source = "../../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-account-service"
  comment            = "account-service edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["account.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.account_service_waf.web_acl_arn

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
