# account-service — the registration claim server. The one signing key
# (domainOwner) is held per domain_owner_key_mode: a KMS key wired as an ARN + kms:Sign grant, or a
# raw SSM SecureString + ALLOW_RAW_KEYS.

# Non-rotatable root key: a leak mints arbitrary names and can't be rotated without redeploying the
# Registry. AWS-managed material — the key never exists outside KMS, so there is no import ceremony
# and no offline copy to custody. Registry-authorize the derived address (kms-eoa-address.mjs)
# before the service runs.
data "aws_caller_identity" "account_service" {}

locals {
  # One definition: the ALB rule, the CloudFront alias, the DNS record, and the published fact must
  # never disagree about where account-service answers.
  account_service_host = "account.${var.service_domain_suffix}"
}

module "account_service_domain_owner" {
  count  = var.domain_owner_key_mode == "kms" ? 1 : 0
  source = "../lib/kms-signing-key"

  name        = "${local.name_prefix}-account-service-domain-owner"
  description = "account-service domainOwner — signs EIP-712 NameClaim. AWS-managed secp256k1; Registry-authorize the derived address (kms-eoa-address.mjs)."

  # The prod Oxide periphery deploy role and the role namespaces its boundary (iac/accounts/prod) lets it create.
  denied_signing_principal_arns = var.env == "prod" ? [
    "arn:aws:iam::${data.aws_caller_identity.account_service.account_id}:role/github-actions-oxide-periphery-prod",
    "arn:aws:iam::${data.aws_caller_identity.account_service.account_id}:role/zkmoney-*",
    "arn:aws:iam::${data.aws_caller_identity.account_service.account_id}:role/oxide-otel-collector-*",
  ] : []

  tags = { component = "account-service", role = "domain-owner" }
}

module "account_service" {
  source = "../lib/ecs-service"

  name        = "account-service"
  name_prefix = local.name_prefix

  cpu    = var.account_service_cpu
  memory = var.account_service_memory

  image = "${local.ecr_url}:account-service-${var.account_service_image_tag}"

  # A brand-new task-def family must use false on its first apply (the track data
  # source errors when the family doesn't exist yet); flip to true after bring-up
  # so CI roll jobs own the image.
  track_deployed_image = var.account_service_track_deployed_image
  container_port       = 5060

  desired_count = var.account_service_autoscale.min
  autoscale     = var.account_service_autoscale
  # Pin to on-demand FARGATE (no Spot) — the signer behind every registration.
  is_critical = true

  env = merge(
    var.deployment == null ? {} : { OBSIDION_SECRETS_PREFIX = local.ssm_prefix },
    {
      PORT                    = "5060"
      OBSIDION_SECRETS_SOURCE = "aws"
      OBSIDION_TIER           = var.env
      AWS_REGION              = var.aws_region
      # "domain" is the only sub-service the claim server mounts; config.ts refuses any other name.
      ENABLED_SERVICES = var.account_service_enabled_services
      # Unread by a profile-fed image (the profile supplies the chain id); kept for an image that
      # predates the profile and still reads it at boot.
      OXIDE_ACCOUNT_CHAIN_ID = var.account_service_chain_id
      # NameClaim signature lifetime. 14 days, just under the 15-day reservation hold, so a
      # signed claim never outlives the tag it reserves. The code default (1h) expires claims
      # mid-onboarding.
      OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS = "1209600"
    },
    # Profile mode. OXIDE_ACCOUNT_CHAIN_ID above and the SSM addresses are KEPT alongside these:
    # this file applies on merge to next while whatever image is deployed keeps running, so an image
    # that predates the profile must still find what it reads. Retire them once none can be live.
    # NETWORK is new to this service — the resolver compares it against the document's own network,
    # and it comes from l2_network so the cron and this service cannot disagree about the tier's
    # chain.
    var.enable_account_service_profile ? {
      NETWORK                    = var.l2_network
      CONFIG_PROFILE_URL         = local.config_profile_url
      CONFIG_EXPECTED_PROFILE_ID = var.config_expected_profile_id
    } : {},
    # Sandbox-parity onboarding: any tag, no bootstrap-key credential, rate limits off.
    # ALLOW_TEST_MODE is the deliberate override for config.ts's fail-closed refusal of IS_TEST_MODE
    # on a deployed tier. Always declared (not merged conditionally): the task def outranks the SSM
    # bundle, so pinning "false" here means an SSM parameter named IS_TEST_MODE can never flip a
    # tier — the only path to test mode is this reviewable tfvar, which prod refuses outright.
    {
      IS_TEST_MODE    = var.account_service_test_mode ? "true" : "false"
      ALLOW_TEST_MODE = var.account_service_test_mode ? "true" : "false"
    },
    # ALLOW_RAW_KEYS lets config.ts accept a raw key outside IS_TEST_MODE; kms tiers wire the ARN
    # instead.
    var.domain_owner_key_mode == "raw" ? {
      ALLOW_RAW_KEYS = "true"
      } : {
      OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN = module.account_service_domain_owner[0].key_arn
    }
  )

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["account-service"].arn_pattern, module.secrets["account-service"].path_arn]

  listener_rule = {
    host_headers = [local.account_service_host]
    priority     = var.listener_priority == null ? 140 : var.listener_priority
  }

  vpc_id                      = local.core.vpc_id
  subnet_ids                  = local.core.private_subnet_ids
  ecs_cluster_arn             = local.core.ecs_cluster_arn
  ecs_task_execution_role_arn = local.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = local.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = local.core.alb_https_listener_arn
  origin_verify_secret        = local.origin_verify_secret
}

# The kms-signing-key policy is account-root only, so the task role needs an identity-policy grant
# to actually sign.
data "aws_iam_policy_document" "account_service_kms_sign" {
  count = var.domain_owner_key_mode == "kms" ? 1 : 0

  statement {
    actions = ["kms:Sign", "kms:GetPublicKey"]
    resources = [
      module.account_service_domain_owner[0].key_arn,
    ]
  }
}

resource "aws_iam_role_policy" "account_service_kms_sign" {
  count = var.domain_owner_key_mode == "kms" ? 1 : 0

  name   = "kms-sign"
  role   = module.account_service.task_role_name
  policy = data.aws_iam_policy_document.account_service_kms_sign[0].json
}

# The origin-request policy is a WHITELIST — every header the credential gate or trusted campaign
# proxy reads MUST be listed in forward_headers. Otherwise the edge strips it: missing credential
# headers make gated requests 401, while missing proxy headers collapse every campaign viewer onto
# the campaign Lambda's egress-address rate-limit bucket.
module "account_service_cloudfront" {
  source = "../lib/cloudfront-origin"

  name               = "${local.name_prefix}-account-service"
  comment            = "account-service edge (TTL=0, mutating)"
  origin_domain_name = local.core.alb_dns_name

  aliases             = [local.account_service_host]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = one(module.waf_cloudfront[*].web_acl_arn)

  forward_headers = [
    "Host",
    "Authorization",
    "Origin",
    "x-obsidion-bootstrap-signature",
    "x-obsidion-proxy-token",
    "x-obsidion-viewer-ip",
  ]

  origin_custom_headers = local.origin_verify_headers

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]

  # Long onboarding/proving requests exceed the 30s default; keep <= the ALB
  # idle timeout. null = module default.
  origin_read_timeout = var.account_service_origin_read_timeout
}

resource "aws_route53_record" "account_service" {
  count = var.publish_dns ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = local.account_service_host
  type    = "A"

  alias {
    name                   = module.account_service_cloudfront.distribution_domain
    zone_id                = module.account_service_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}

# Profile mode needs the store that serves the document. account-service itself is unconditional and
# prod runs it with the store off, so the dependency cannot be asserted on the service — it hangs off
# the switch instead. A `check` block would only warn, and a warning still applies a task that cannot
# boot.
resource "terraform_data" "account_service_profile_contract" {
  # Counted so a tier with the switch off gets no state addition either — the precondition still
  # runs wherever the resource exists, which is exactly where the dependency applies.
  count = var.enable_account_service_profile ? 1 : 0

  input = var.enable_account_service_profile

  lifecycle {
    precondition {
      condition     = !var.enable_account_service_profile || var.enable_config_service
      error_message = "enable_account_service_profile requires enable_config_service: account-service reads its chain id, L1 RPC, Registry and RegistrationController from a config profile served by that store."
    }
  }
}
