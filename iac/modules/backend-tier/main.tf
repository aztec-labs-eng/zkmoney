# The whole backend stack for one tier (staging or prod). Every tier difference is an input, so a
# staging plan exercises the exact code prod applies.

locals {
  name_prefix = "obsidion-${var.env}"

  # Everything X sign-in derives from the single account_service_enabled_services input so the
  # three coupled settings cannot drift — config.ts throws when they disagree.
  account_service_sub_services = [for s in split(",", var.account_service_enabled_services) : trimspace(s)]
  account_service_xauth        = contains(local.account_service_sub_services, "xauth")

  # Browsers cannot do App Attest, so x-session is their credential — paired with app-attest so
  # iOS keeps working on the same instance.
  account_service_accepted_credentials = local.account_service_xauth ? "app-attest,x-session" : "app-attest"
  account_service_browser_capable      = var.account_service_ens_domain != null

  # Declared ONLY while xauth is on: each declared key becomes a "REPLACE" shell that fails the
  # validate gate, so declaring these before the X app exists would block every deploy — flip the
  # tfvar and seed both in the same window. The redirect URI is deliberately NOT here: it is a
  # public value that must match the X app registration byte-for-byte, so it lives where a review
  # can see it.
  account_service_xauth_secrets = local.account_service_xauth ? {
    OXIDE_ACCOUNT_X_CLIENT_ID     = "X OAuth 2.0 client id (confidential client)"
    OXIDE_ACCOUNT_X_CLIENT_SECRET = "X OAuth 2.0 client secret — the PKCE verifier is held server-side, so this never reaches the browser"
  } : {}

  # Naming per packages/backend/src/secrets/README.md: /obsidion/<env>/common/<KEY> and
  # /obsidion/<env>/<service>/<KEY>, merged by the loader (service overrides common). Bundles for
  # disabled services are not declared, so IAM grants and the validate gate track what actually runs.
  secrets = merge(
    {
      common = merge(
        {
          L1_RPC_URL       = "L1 RPC URL — same endpoint for every service in this tier"
          ADMIN_SECRET_KEY = "Aztec admin account secret key — used by deploy.ts and oidc-jwk-cron"
          FPC_PASSWORD     = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC. High-entropy CSPRNG, ≤31 printable-ASCII chars, e.g. openssl rand -base64 24 | tr -d '=+/' | head -c 31"
        },
        var.declare_deploy_secrets ? {
          ADDRESS_REGISTRY_URL = "Address-registry CloudFront URL ending in /addresses/latest.json"
        } : {}
      )

      account-service = merge(
        {
          # DATABASE_URL is not declared — rds-bootstrap.sh patches it in and the task role reads
          # it via the path wildcard. The rest are operator-seeded; the validate gate blocks
          # deploys while any is still "REPLACE".
          OXIDE_ACCOUNT_REGISTRY   = "Deployed Registry address (EIP-712 verifyingContract for NameClaim), 0x-prefixed"
          OXIDE_ACCOUNT_FACTORY    = "Deployed OxideAccountFactory address (every deploying op's initCode target), 0x-prefixed"
          OXIDE_ACCOUNT_L1_RPC_URL = "Paid Sepolia RPC endpoint — config.ts reads this OXIDE_ACCOUNT_-prefixed key, not /common/L1_RPC_URL"
          # The Pimlico key's presence is also the boot-time mode switch — unset, the service
          # demands the self-mode dev keys and refuses to boot on a deployed tier.
          OXIDE_ACCOUNT_PIMLICO_API_KEY               = "Pimlico API key (pim_…) — sponsors + bundles every onboarding op; spend capped by the sponsorship policy"
          OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID = "Pimlico sponsorship policy id (sp_…) — the dashboard-configured spend cap"
          # Every task must share the SAME value — per-task secrets would count the same client
          # separately. Rotating it resets all counters.
          ACCOUNT_RATE_LIMIT_PEPPER = "Random 32-byte hex (openssl rand -hex 32) — keys rate-limiter counters; identical across tasks"
        },
        # Raw-key tiers hold the domainOwner as an SSM SecureString — non-rotatable if leaked,
        # treat it as a root key. kms tiers hold it in KMS (account-service.tf) instead.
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
        GOOGLE_CLIENT_ID     = "Google OAuth client ID — registered as an aud in the deployed OidcKeyRegistry contract"
        # ClaimFPC bakes the pubkey immutably at deploy time and the live services expose only the
        # domainOwner address — a deploy scope including claimFpc fails without this.
        CLAIM_FPC_DOMAIN_OWNER_PUBKEY = "Uncompressed secp256k1 domain-owner pubkey (0x04||x||y) ClaimFPC binds — must match the oxide manifest's domainOwner"
        # ADMIN_SECRET_KEY + L1_RPC_URL come from /common/.
      }
    } : {},
    var.enable_oidc_jwk_cron ? {
      oidc-jwk-cron = {
        # ADMIN_SECRET_KEY + FPC_PASSWORD come from /common/.
      }
    } : {},
    var.enable_zkmoney_api ? {
      zkmoney-api = {
        DATABASE_URL = "Patched in post-bootstrap by rds-bootstrap.sh; placeholder pre-bootstrap"
        # The service refuses to boot while this is unset or "REPLACE" — seed before rolling an
        # image that carries the /paylink-events route.
        ANALYTICS_PEPPER = "Random 32+ byte secret peppering paylink_pid derivation; rotation orphans in-flight funnel joins (see DESIGN.md)"
        # Stamped on every row so a rotation partitions history instead of corrupting it. Bump with
        # ANALYTICS_PEPPER and the filter in 004_paylink_views.sql.
        ANALYTICS_PEPPER_VERSION = "Integer pepper generation, starting at 1"
        # Shared with the web wallet's edge middleware, which attaches it to every beacon it proxies;
        # the ingest is world-writable until both sides hold it. Seed it and deploy the wallet BEFORE
        # rolling an image that reads it, or the gate 401s a wallet still posting direct.
        ANALYTICS_INGEST_KEY = "Random 32+ char shared key gating the ingest routes; must equal the wallet deployment's WEB_WALLET_ANALYTICS_INGEST_KEY"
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
# Each distribution injects x-origin-verify on origin requests and each service's ALB listener rule
# requires it; rotate by tainting. Alphanumeric only — an ALB http-header match treats `*`/`?` as
# wildcards.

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
# Per-service tags (`oidc-jwk-cron-<sha>`, `account-service-<sha>`, …) keep history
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
