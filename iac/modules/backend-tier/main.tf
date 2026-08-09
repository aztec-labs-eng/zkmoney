# backend-tier — the whole non-frontend backend stack for one tier (staging or
# prod), composed from the service modules. One codebase, two instantiations:
# every staging/prod difference is an input on this module, so a staging plan
# exercises the exact code prod applies.

locals {
  name_prefix = "obsidion-${var.env}"

  # X sign-in (browser onboarding). Everything below derives from the single
  # `account_service_enabled_services` input so the three coupled settings cannot
  # drift: config.ts throws when ENABLED_SERVICES "xauth" and
  # OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS "x-session" disagree, and requireEnv throws
  # when the OXIDE_ACCOUNT_X_* trio is missing once xauth is on.
  account_service_sub_services = [for s in split(",", var.account_service_enabled_services) : trimspace(s)]
  account_service_xauth        = contains(local.account_service_sub_services, "xauth")

  # Browsers cannot do App Attest; x-session is their credential. Paired with
  # app-attest so iOS keeps working on the same instance. Only exposed on tiers
  # that serve browser onboarding at all (ens_domain set).
  account_service_accepted_credentials = local.account_service_xauth ? "app-attest,x-session" : "app-attest"
  account_service_browser_capable      = var.account_service_ens_domain != null

  # X OAuth client credentials — declared ONLY while xauth is on. On tiers with
  # create_secret_parameters, each declared key becomes a shell holding "REPLACE",
  # and the pre-roll validate gate fails any deploy still seeing one. Declaring
  # these before the X app exists would therefore block every deploy. Flip the
  # tfvar and seed both in the same window.
  #
  # The redirect URI is NOT here: it is a public value (it rides in the authorize
  # URL and `GET /xauth/info` serves it unauthenticated), so it lives in the plain
  # environment where a review can see it. Holding it as a secret only made
  # the one setting that must match the X app registration byte-for-byte the one
  # setting nobody could read.
  account_service_xauth_secrets = local.account_service_xauth ? {
    OXIDE_ACCOUNT_X_CLIENT_ID     = "X OAuth 2.0 client id (confidential client)"
    OXIDE_ACCOUNT_X_CLIENT_SECRET = "X OAuth 2.0 client secret — the PKCE verifier is held server-side, so this never reaches the browser"
  } : {}

  # Naming, per packages/backend/src/secrets/README.md:
  #   /obsidion/<env>/common/<KEY>     (shared across services, write once)
  #   /obsidion/<env>/<service>/<KEY>  (service-specific)
  # The loader fetches both paths and merges (service overrides common).
  # Each KEY is its own SecureString parameter — granular IAM, native
  # per-key version history, walked via GetParametersByPath at startup.
  # Bundles for disabled services are not declared, so the tier's IAM grants and
  # the validate gate's expected-key manifest track what actually runs.
  secrets = merge(
    {
      common = merge(
        {
          L1_RPC_URL       = "L1 RPC URL — same endpoint for every service in this tier"
          ADMIN_SECRET_KEY = "Aztec admin account secret key — used by deploy.ts and email-registry-jwk-cron"
          FPC_PASSWORD     = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC. High-entropy CSPRNG, ≤31 printable-ASCII chars, e.g. openssl rand -base64 24 | tr -d '=+/' | head -c 31"
        },
        var.declare_deploy_secrets ? {
          ADDRESS_REGISTRY_URL = "Address-registry CloudFront URL ending in /addresses/latest.json"
        } : {}
      )

      account-service = merge(
        {
          # DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap
          # (not declared here — the task role reads it via the path wildcard).
          #
          # Deployment-specific L1 wiring — operator-seeded, rotatable without a TF
          # apply. On create_parameters tiers all "REPLACE" until seeded; the
          # validate gate blocks every deploy until they're set, so seed in the
          # same window.
          OXIDE_ACCOUNT_REGISTRY   = "Deployed Registry address (EIP-712 verifyingContract for NameClaim), 0x-prefixed"
          OXIDE_ACCOUNT_FACTORY    = "Deployed OxideAccountFactory address (every deploying op's initCode target), 0x-prefixed"
          OXIDE_ACCOUNT_L1_RPC_URL = "Paid Sepolia RPC endpoint — config.ts reads this OXIDE_ACCOUNT_-prefixed key, not /common/L1_RPC_URL"
          # Pimlico serves the paymaster + bundler. The API key's presence is ALSO the
          # boot-time mode switch — unset, the service demands the self-mode dev keys
          # and refuses to boot on a deployed tier, so seed it before rolling.
          OXIDE_ACCOUNT_PIMLICO_API_KEY               = "Pimlico API key (pim_…) — sponsors + bundles every onboarding op; spend capped by the sponsorship policy"
          OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID = "Pimlico sponsorship policy id (sp_…) — the dashboard-configured spend cap"
          # Keys the rate-limiter counters so client IPs are never stored in the clear. The service
          # refuses to boot without it, and every task must share the SAME value — a per-task secret
          # would make each one count the same client separately. Rotating it resets all counters.
          ACCOUNT_RATE_LIMIT_PEPPER = "Random 32-byte hex (openssl rand -hex 32) — keys rate-limiter counters; identical across tasks"
        },
        # Raw-key tiers hold the domainOwner as an SSM SecureString. Non-rotatable
        # if leaked — treat it as a root key. kms tiers hold it in KMS instead
        # (account-service.tf) and declare no key material here.
        var.domain_owner_key_mode == "raw" ? {
          OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = "domainOwner secp256k1 private key — must be Registry-authorized to sign NameClaim"
        } : {},
        local.account_service_xauth_secrets
      )
    },
    var.declare_deploy_secrets ? {
      deploy = {
        L1_PRIVATE_KEY       = "L1 EOA private key the deploy script funds gas from"
        DEPLOYER_PRIVATE_KEY = "Aztec contract deployer key"
        GOOGLE_CLIENT_ID     = "Google OAuth client ID — wired into the deployed email-registry contract"
        # ClaimFPC bakes the domain-owner pubkey immutably at deploy time. The live
        # account-services expose only `domainOwner` (an L1 address) via /domain/info,
        # so deploy.ts's resolveDomainOwnerPubKey fallback cannot supply it — a deploy
        # scope including claimFpc fails without this. Uncompressed secp256k1
        # (0x04 || x || y) for the oxide manifest's own domainOwner.
        CLAIM_FPC_DOMAIN_OWNER_PUBKEY = "Uncompressed secp256k1 domain-owner pubkey (0x04||x||y) ClaimFPC binds — must match the oxide manifest's domainOwner"
        # ADMIN_SECRET_KEY + L1_RPC_URL come from /common/.
      }
    } : {},
    var.enable_email_registry ? {
      email-registry = {
        # DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap.
        # No admin key on email-registry HTTP — that lives in email-registry-jwk.
        DATABASE_URL            = "Patched in post-bootstrap by rds-bootstrap.sh; placeholder pre-bootstrap"
        ALLOWED_PAYLINK_DOMAINS = "Comma-separated paylink domain allowlist for the staging tier (e.g. staging.zk.money,zk.money)"
        # Self-reference URL embedded in paylink claim emails + wired into EmailRegistry contract.
        EMAIL_REGISTRY_URL = "Public email-registry URL for the staging tier (e.g. https://email-registry.staging.zk.money/email)"
      }
      email-registry-jwk = {
        # ADMIN_SECRET_KEY comes from /common/. Service-specific keys would
        # land here if any are added later.
      }
    } : {},
    var.declare_mailgun_secrets ? {
      mailgun-deliver = {
        MAILGUN_API_KEY = "Mailgun API key"
        MAILGUN_DOMAIN  = "Mailgun sending domain"
        MAILGUN_FROM    = "Mailgun From: header"
      }
    } : {},
    var.enable_zkmoney_api ? {
      zkmoney-api = {
        # DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap.
        DATABASE_URL = "Patched in post-bootstrap by rds-bootstrap.sh; placeholder pre-bootstrap"
        # HMAC pepper for the paylink-analytics join key. The service refuses to
        # boot while this is unset or still "REPLACE" — seed before rolling an
        # image that carries the /paylink-events route.
        ANALYTICS_PEPPER = "Random 32+ byte secret peppering paylink_pid derivation; rotation orphans in-flight funnel joins (see DESIGN.md)"
        # Stamped on every row so a rotation partitions history instead of corrupting it.
        # Bump together with ANALYTICS_PEPPER and the filter in 004_paylink_views.sql.
        ANALYTICS_PEPPER_VERSION = "Integer pepper generation, starting at 1"
      }
    } : {}
  )
}

module "secrets" {
  for_each = local.secrets
  source   = "../lib/service-secret"

  env               = var.env
  service           = each.key
  keys              = each.value
  create_parameters = var.create_secret_parameters
}

# ─── Origin lockdown secret ──────────────────────────────────────────────────
# Shared origin-verify secret. Each CloudFront distribution injects it as the
# `x-origin-verify` header on every origin request; each service's ALB listener
# rule requires it. Rotate by tainting this resource (re-applies the header and
# the rule in one plan). Alphanumeric only: an ALB http-header match treats
# `*`/`?` as wildcards.

resource "random_password" "origin_verify" {
  count = var.origin_verify_enabled ? 1 : 0

  length  = 48
  special = false
}

locals {
  # "" disables the listener-rule condition (ecs-service treats empty as off);
  # null falls back to the cloudfront-origin default ([]).
  origin_verify_secret = var.origin_verify_enabled ? random_password.origin_verify[0].result : ""
  origin_verify_headers = var.origin_verify_enabled ? [
    { name = "x-origin-verify", value = random_password.origin_verify[0].result }
  ] : null
}

# ─── Foundational shared layer ───────────────────────────────────────────────

# ALB ingress lock: only accept traffic proxied through CloudFront edge nodes;
# direct ALB-hostname hits get TCP RST.
data "aws_ec2_managed_prefix_list" "cloudfront_origins" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

module "core" {
  source = "./modules/core"

  name_prefix         = local.name_prefix
  azs                 = var.azs
  alb_certificate_arn = aws_acm_certificate_validation.alb.certificate_arn

  alb_ingress_prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront_origins.id]

  single_nat_gateway       = var.single_nat_gateway
  db_multi_az              = var.db_multi_az
  db_instance_class        = var.db_instance_class
  db_skip_final_snapshot   = false
  db_deletion_protection   = true
  ecs_enable_fargate_spot  = var.ecs_enable_fargate_spot
  alb_idle_timeout_seconds = var.alb_idle_timeout_seconds
}

# ─── Shared ECR repo (one per tier) ──────────────────────────────────────────
# Per-service tags (`email-registry-<sha>`, `account-service-<sha>`, …) keep history
# separate without paying the ceremony of one repo per service.

module "ecr" {
  source = "../lib/ecr-repo"
  name   = local.name_prefix
}

module "ecr_buildcache" {
  count  = var.create_buildcache_repo ? 1 : 0
  source = "../lib/ecr-repo"

  name = "${local.name_prefix}-buildcache"

  image_tag_mutability = "MUTABLE"
  # One overwritten tag per cache scope — no need for deep retention.
  keep_image_count = 10
}

# ─── Bastion (RDS bootstrap + ad-hoc psql) ──────────────────────────────────

module "bastion" {
  source = "../lib/bastion"

  name_prefix = local.name_prefix
  vpc_id      = module.core.vpc_id
  subnet_id   = module.core.private_subnet_ids[0]
}

# Bastion to RDS on 5432. Cross-module rule: lives at the tier layer so neither
# module owns the other's SG.
resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_bastion" {
  security_group_id            = module.core.rds_security_group_id
  referenced_security_group_id = module.bastion.security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from bastion (rds-bootstrap.sh + ad-hoc psql)"
}
