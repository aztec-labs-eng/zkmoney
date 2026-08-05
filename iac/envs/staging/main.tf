locals {
  env         = "staging"
  name_prefix = "obsidion-${local.env}"

  # X sign-in (browser onboarding). Everything below derives from the single
  # `account_service_enabled_services` tfvar so the three coupled settings cannot
  # drift: config.ts throws when ENABLED_SERVICES "xauth" and
  # OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS "x-session" disagree, and requireEnv throws
  # when the OXIDE_ACCOUNT_X_* trio is missing once xauth is on.
  account_service_sub_services = [for s in split(",", var.account_service_enabled_services) : trimspace(s)]
  account_service_xauth        = contains(local.account_service_sub_services, "xauth")

  # Browsers cannot do App Attest; x-session is their credential. Paired with
  # app-attest so iOS keeps working on the same instance.
  account_service_accepted_credentials = local.account_service_xauth ? "app-attest,x-session" : "app-attest"

  # Declared ONLY while xauth is on. This tier runs the service-secret module in
  # create_parameters mode, so each declared key becomes a shell holding
  # "REPLACE" — and validate-staging-secrets.sh is a pre-roll gate in
  # deploy-backend-staging.yml that fails any deploy still seeing one. Declaring
  # these before the X app exists would therefore block every staging deploy.
  # Flip the tfvar and seed both in the same window.
  #
  # The redirect URI is NOT here: it is a public value (it rides in the authorize
  # URL and `GET /xauth/info` serves it unauthenticated), so it lives in the plain
  # environment below where a review can see it. Holding it as a secret only made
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
  secrets = {
    common = {
      L1_RPC_URL           = "L1 RPC URL — same endpoint for every service in this tier"
      ADMIN_SECRET_KEY     = "Aztec admin account secret key — used by deploy.ts and email-registry-jwk-cron"
      ADDRESS_REGISTRY_URL = "Address-registry CloudFront URL ending in /addresses/latest.json"
      FPC_PASSWORD         = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC. High-entropy CSPRNG, ≤31 printable-ASCII chars, e.g. openssl rand -base64 24 | tr -d '=+/' | head -c 31"
    }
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
    mailgun-deliver = {
      MAILGUN_API_KEY = "Mailgun API key"
      MAILGUN_DOMAIN  = "Mailgun sending domain"
      MAILGUN_FROM    = "Mailgun From: header"
    }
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
    account-service = merge({
      # DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap
      # (not declared here — the task role reads it via the path wildcard).
      #
      # Deployment-specific L1 wiring — operator-seeded, rotatable without a TF
      # apply. All "REPLACE" until seeded; validate-staging-secrets.sh blocks every
      # staging deploy until they're set, so seed in the same window.
      OXIDE_ACCOUNT_REGISTRY   = "Deployed Registry address (EIP-712 verifyingContract for NameClaim), 0x-prefixed"
      OXIDE_ACCOUNT_FACTORY    = "Deployed OxideAccountFactory address (every deploying op's initCode target), 0x-prefixed"
      OXIDE_ACCOUNT_L1_RPC_URL = "Paid Sepolia RPC endpoint — config.ts reads this OXIDE_ACCOUNT_-prefixed key, not /common/L1_RPC_URL"
      # Pimlico serves the paymaster + bundler. The API key's presence is ALSO the
      # boot-time mode switch — unset, the service demands the self-mode dev keys
      # and refuses to boot on a deployed tier, so seed it before rolling.
      OXIDE_ACCOUNT_PIMLICO_API_KEY = "Pimlico API key (pim_…) — sponsors + bundles every onboarding op; spend capped by the sponsorship policy"
      OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID = "Pimlico sponsorship policy id (sp_…) — the dashboard-configured spend cap"
      # Raw secp256k1 domainOwner key (0x-prefixed, 32-byte) — reuses the existing
      # staging key already wired into the deployed Registry. ALLOW_RAW_KEYS=true
      # (service env) permits it outside IS_TEST_MODE. Non-rotatable if leaked —
      # treat it as a root key.
      OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY = "domainOwner secp256k1 private key — must be Registry-authorized to sign NameClaim"
    }, local.account_service_xauth_secrets)

  }
}

module "secrets" {
  for_each = local.secrets
  source   = "../../modules/service-secret"

  env     = local.env
  service = each.key
  keys    = each.value
}

# ─── Foundational shared layer ───────────────────────────────────────────────

data "aws_ec2_managed_prefix_list" "cloudfront_origins" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

module "core" {
  source = "../../modules/core-backend"

  name_prefix         = local.name_prefix
  azs                 = var.azs
  alb_certificate_arn = aws_acm_certificate_validation.alb.certificate_arn

  alb_ingress_prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront_origins.id]

  # Staging defaults: cost-optimized, single-AZ RDS, single NAT.
  single_nat_gateway     = true
  db_multi_az            = false
  db_instance_class      = "db.t4g.micro"
  db_skip_final_snapshot = false
  db_deletion_protection = true
}

# ─── Address registry ───────────────────────────────────────────────────────

module "address_registry" {
  source = "../../modules/address-registry"

  bucket_name         = var.address_registry_bucket_name
  aliases             = ["addresses.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
}

# ─── Shared ECR repo (one per tier) ──────────────────────────────────────────
# Per-service tags (`email-registry-<sha>`, `account-service-<sha>`, …) keep history
# separate without paying the ceremony of one repo per service.

module "ecr" {
  source = "../../modules/ecr-repo"
  name   = local.name_prefix
}

module "ecr_buildcache" {
  source = "../../modules/ecr-repo"
  name   = "${local.name_prefix}-buildcache"

  image_tag_mutability = "MUTABLE"
  # One overwritten tag per cache scope — no need for deep retention.
  keep_image_count = 10
}

# ─── Bastion (RDS bootstrap + ad-hoc psql) ──────────────────────────────────

module "bastion" {
  source = "../../modules/bastion"

  name_prefix = local.name_prefix
  vpc_id      = module.core.vpc_id
  subnet_id   = module.core.private_subnet_ids[0]
}

# Bastion to RDS on 5432. Cross-module rule: lives at the env layer so neither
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

module "email_registry_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-email-registry"
  comment            = "email-registry edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["email-registry.${var.service_domain_suffix}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  forward_headers = ["Host", "Authorization", "Origin"]

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

# ─── WAF ─────────────────────────────────────────────────────────────────────
# Single CloudFront WAF covers all public services. ALB SG restricts ingress
# to the CloudFront prefix list; direct ALB hits get RST. The regional
# waf_alb module was dropped.

module "waf_cloudfront" {
  source = "../../modules/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name = "${local.name_prefix}-cloudfront"
  # No parentheses: WAFv2 validates `description` against
  # ^[\w+=:#@/\-,\.][\w+=:#@/\-,\.\s]+[\w+=:#@/\-,\.]$ on update, which excludes them.
  description = "CloudFront WAF - covers every public service: email-registry, paylink, account-service, zkmoney-api"
  scope       = "CLOUDFRONT"

  rate_limit_per_5min = 5000 # CCIP-Read traffic is heavier per IP than direct ALB
  block_anonymous_ips = false
}

# ── email-registry (HTTP) + JWK cron ────────────────────────────────────────
# Privilege split: HTTP serves public traffic, JWK cron holds ADMIN_SECRET_KEY in
# a separate process. Same image, different CMD.

module "email_registry" {
  source = "../../modules/ecs-service"

  name        = "email-registry"
  name_prefix = local.name_prefix

  image = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  container_port       = 5010

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5010"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn]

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
  source = "../../modules/eventbridge-cron-task"

  name        = "email-registry-jwk-cron"
  name_prefix = local.name_prefix

  # SDK-loading service: tsx + @obsidion/sdk + artifacts need ~2GiB at boot;
  # the 256/512 module defaults OOM-kill esbuild. Don't shrink below 2048.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  command              = ["node", "--import", "tsx", "jwk-cron.ts"]

  # Hourly on the hour, UTC. Matches the prior in-container `cron.schedule("0 * * * *")`.
  schedule_expression = "cron(0 * * * ? *)"

  env = {
    NETWORK                 = "testnet"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    ONE_SHOT                = "true"
  }

  # Reads the email-registry bundle for DATABASE_URL (shared EmailRegistry DB).
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}


# ── account-service (a1 gasless onboarding operator) ─────────────────────────
# ERC-4337 onboarding: domain NameClaim signer + Pimlico-hosted paymaster and
# bundler (OXIDE_ACCOUNT_PIMLICO_API_KEY in SSM is both the credential and the
# boot-time mode switch; spend is capped by the Pimlico sponsorship policy). The
# one signing key (domainOwner) is a raw secp256k1 private key via SSM
# (+ ALLOW_RAW_KEYS below), matching the address the deployed Registry trusts.

module "account_service" {
  source = "../../modules/ecs-service"

  name        = "account-service"
  name_prefix = local.name_prefix

  # a1 loads @oxide/l1-contracts + @obsidion/core + viem under tsx; size like the
  # other SDK-adjacent services (256/512 OOM-kills esbuild at boot).
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:account-service-${var.account_service_image_tag}"

  # A brand-new task-def family must use false on its first apply (the track data
  # source errors when the family doesn't exist yet); flip the tfvar to true after
  # bring-up so CI roll jobs own the image. See iac/docs/staging-deploy-runbook.md.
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
  # Pin to on-demand FARGATE (no Spot) — a funded operator with in-flight L1 txs.
  is_critical = true

  env = {
    PORT                    = "5060"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Which sub-services mount. A phased first deploy can set "domain" to prove
    # App-Attest with zero funds at risk, then flip the tfvar to add paymaster,bundler.
    ENABLED_SERVICES = var.account_service_enabled_services
    # Derived from ENABLED_SERVICES, never set independently — the two must agree
    # or config.ts refuses to boot. Adding "xauth" to the tfvar is the only switch.
    OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS = local.account_service_accepted_credentials
    # Where X returns the user. The service sends its own configured value, so this
    # single URL decides which origin can complete sign-in — and it must match the X
    # app registration byte-for-byte or the code exchange is refused. It is the
    # web wallet's production Vercel alias; pointing it at a preview or at
    # localhost:5173 for local testing takes the deployed wallet out of service, since
    # there is only one. `GET /xauth/info` reports whichever origin currently holds it.
    OXIDE_ACCOUNT_X_REDIRECT_URI = var.account_service_x_redirect_uri
    # Sepolia. Unset, config.ts defaults to 31337 (which would also bypass auth).
    OXIDE_ACCOUNT_CHAIN_ID = "11155111"
    # The domainOwner signing key is supplied as a raw secp256k1 private key via
    # SSM (OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY in local.secrets); this flag
    # lets config.ts accept it outside IS_TEST_MODE. Reuses the existing staging
    # key, so the on-chain Registry authorization already matches.
    ALLOW_RAW_KEYS = "true"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["account-service"].arn_pattern, module.secrets["account-service"].path_arn]

  listener_rule = {
    host_headers = ["account.${var.service_domain_suffix}"]
    priority     = 140
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
}

# account-service edge. ALB SG only accepts CloudFront-origin ingress, so the
# service needs its own distribution. TTL=0 (mutating). The origin-request policy
# is a WHITELIST, so every header a credential gate reads MUST be listed in
# forward_headers: x-app-attest-assertion for devices, the x-obsidion-session
# trio for browser X-sessions (id, signature and counter are all inputs to the
# same verification). Omit one and the edge strips it, so the origin sees no
# credential at all and answers 401 "missing credentials" on every real request,
# permanently. The open /xauth/* routes carry no credential, so sign-in still
# succeeds and only the first gated call fails — which is what makes this look
# like a client bug.
module "account_service_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-account-service"
  comment            = "account-service edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["account.${var.service_domain_suffix}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  forward_headers = [
    "Host",
    "Authorization",
    "Origin",
    "x-app-attest-assertion",
    "x-obsidion-session",
    "x-obsidion-session-signature",
    "x-obsidion-session-counter",
  ]

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

# ── zkmoney-api (analytics ingest) ──────────────────────────────────────────
# Append-only events + error-reports store for the web wallet. Plain Express +
# Postgres, no SDK — the module's default cpu/memory fit.

module "zkmoney_api" {
  source = "../../modules/ecs-service"

  name        = "zkmoney-api"
  name_prefix = local.name_prefix

  image = "${module.ecr.url}:zkmoney-api-${var.zkmoney_api_image_tag}"

  # A brand-new task-def family must use false on its first apply (the track data
  # source errors when the family doesn't exist yet); flip the tfvar to true after
  # bring-up so CI roll jobs own the image. See iac/docs/staging-deploy-runbook.md.
  track_deployed_image = var.zkmoney_api_track_deployed_image
  container_port       = 5070

  env = {
    PORT                    = "5070"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
  }

  runtime_secret_arns = [module.secrets["zkmoney-api"].arn_pattern, module.secrets["zkmoney-api"].path_arn]

  listener_rule = {
    host_headers = ["zkmoney.${var.service_domain_suffix}"]
    priority     = 160
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
}

# zkmoney-api stores the User-Agent per event/report (browser/OS breakdowns);
# CloudFront replaces it with "Amazon CloudFront" unless forwarded. TTL=0 on
# these routes, so forwarding it has no cache-key impact.
module "zkmoney_api_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-zkmoney-api"
  comment            = "zkmoney-api edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["zkmoney.${var.service_domain_suffix}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  forward_headers = ["Host", "Authorization", "Origin", "User-Agent"]

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

# ── paylink-storage (DynamoDB + 2 Lambdas + API Gateway + CloudFront) ──────
# Serverless KV replacing the file-backed Express service. DynamoDB TTL drops claimed
# paylinks; hash-as-bearer-token is by design. GET/PUT split into two Lambdas to scope
# IAM (GET handler holds only dynamodb:GetItem; PUT holds only dynamodb:PutItem).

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
  runtime         = "nodejs22.x"
  memory_mb       = 256
  timeout_seconds = 5

  env = {
    # AWS_REGION omitted — Lambda reserved key, injected by the runtime.
    PAYLINK_TABLE = module.paylink_table.name
  }

  # Cap concurrency so a request flood can't pin the account-wide Lambda
  # quota or fan out into a DDB-write storm. 20 leaves headroom over expected
  # claim traffic; raise once we have real traffic numbers.
  reserved_concurrency = 20
}

module "paylink_store" {
  source = "../../modules/lambda-function"

  name = "${local.name_prefix}-paylink-store"

  zip_path        = var.paylink_store_lambda_zip_path
  zip_source_hash = filebase64sha256(var.paylink_store_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs22.x"
  memory_mb       = 256
  timeout_seconds = 5

  env = {
    # AWS_REGION omitted — Lambda reserved key, injected by the runtime.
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
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn

  web_acl_arn = module.waf_cloudfront.web_acl_arn

  # GET responses are deterministic per hash (encrypted blob doesn't change).
  # 60s default catches the typical "click to claim" round-trip; 5min max
  # caps how stale a cached view can be after a TTL eviction.
  cache_ttl = {
    min     = 0
    default = 60
    max     = 300
  }

  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

# ─── Public DNS records ──────────────────────────────────────────────────────
# Hosted zone is provisioned out-of-band (NS delegation from the parent
# account); Terraform discovers its zone ID via data source. One ALIAS per
# public hostname: CloudFront in front of the ALB for email-registry/
# paylink/account-service, plus the address-registry CloudFront.

data "aws_route53_zone" "service" {
  name = var.service_domain_zone
}

# ─── ACM certs (eu-west-2 ALB + us-east-1 CloudFront) ──────────────────────────
# Two certs for the same wildcard SAN, because:
#   - ALB consumes certs in its own region (eu-west-2 here).
#   - CloudFront only consumes us-east-1 certs.
# DNS-validated against the staging hosted zone. The zone itself is still
# provisioned out-of-band (NS delegation from the parent), but cert lifecycle
# now lives in IaC.

resource "aws_acm_certificate" "alb" {
  domain_name       = "*.${var.service_domain_zone}"
  validation_method = "DNS"

  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "alb_validation" {
  for_each = {
    for dvo in aws_acm_certificate.alb.domain_validation_options :
    dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  zone_id         = data.aws_route53_zone.service.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "alb" {
  certificate_arn         = aws_acm_certificate.alb.arn
  validation_record_fqdns = [for r in aws_route53_record.alb_validation : r.fqdn]
}

resource "aws_acm_certificate" "edge" {
  provider          = aws.us_east_1
  domain_name       = "*.${var.service_domain_zone}"
  validation_method = "DNS"

  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "edge_validation" {
  for_each = {
    for dvo in aws_acm_certificate.edge.domain_validation_options :
    dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  zone_id         = data.aws_route53_zone.service.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "edge" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.edge.arn
  validation_record_fqdns = [for r in aws_route53_record.edge_validation : r.fqdn]
}

resource "aws_route53_record" "email_registry" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "email-registry.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.email_registry_cloudfront.distribution_domain
    zone_id                = module.email_registry_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "paylink" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "paylink.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.paylink_cloudfront.distribution_domain
    zone_id                = module.paylink_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "account_service" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "account.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.account_service_cloudfront.distribution_domain
    zone_id                = module.account_service_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "zkmoney_api" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "zkmoney.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.zkmoney_api_cloudfront.distribution_domain
    zone_id                = module.zkmoney_api_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "address_registry" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "addresses.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.address_registry.distribution_domain
    zone_id                = "Z2FDTNDATAQYW2"
    evaluate_target_health = false
  }
}

# ─── OIDC role for CI ────────────────────────────────────────────────────────

data "aws_iam_policy_document" "staging_deploy" {
  statement {
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:DescribeParameters",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter/obsidion/staging/*"]
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }

  # ECR push for service images. BatchGetImage + GetDownloadUrlForLayer
  # are required for buildx's post-push HEAD verification of pushed
  # manifests (including the attestation manifest emitted by default
  # provenance: mode=max), and for `cache-from=type=gha,scope=...` to
  # read existing layer manifests when the ghactions cache has them.
  # Without them buildx errors out with `403 Forbidden` on
  # `HEAD /v2/<repo>/manifests/<digest>` even after the push itself
  # succeeded.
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
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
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

  # Deploy workflow builds zips and pushes via update-function-code directly;
  # the lambda modules ignore_changes on the zip attrs so applies never
  # regress the code (CI owns code, TF owns structure).
  statement {
    actions = [
      "lambda:UpdateFunctionCode",
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
    ]
    resources = ["arn:aws:lambda:${var.aws_region}:*:function:${local.name_prefix}-*"]
  }
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

module "oidc" {
  source = "../../modules/github-oidc-role"

  env  = local.env
  repo = var.github_repo
  # Trust scoped to the `staging` GitHub environment. Branch eligibility is
  # controlled by the environment's deployment branch policy in repo
  # Settings, Environments, staging (not in IaC).
  allowed_refs         = ["environment:staging"]
  create_oidc_provider = false
  existing_oidc_provider_arn = (
    var.oidc_provider_arn != null
    ? var.oidc_provider_arn
    : data.aws_iam_openid_connect_provider.github[0].arn
  )
  inline_policy_json = data.aws_iam_policy_document.staging_deploy.json
}

data "aws_iam_policy_document" "oidc_address_registry" {
  statement {
    actions   = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
    resources = [module.address_registry.bucket_arn, "${module.address_registry.bucket_arn}/*"]
  }

  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::*:distribution/${module.address_registry.distribution_id}"]
  }
}

resource "aws_iam_role_policy" "oidc_address_registry" {
  name   = "address-registry"
  role   = module.oidc.role_name
  policy = data.aws_iam_policy_document.oidc_address_registry.json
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

output "secret_path_prefixes" {
  description = "Map of service to SSM path prefix containing all of that service's parameters."
  value       = { for k, m in module.secrets : k => m.path_prefix }
}

output "alb_dns_name" {
  description = "Internal ALB DNS. Origin for every CloudFront distribution; no public Route53 records point here directly. Kept for ad-hoc diagnostics (curl from inside the VPC, e.g. via the bastion)."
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

output "email_registry_jwk_cron_log_group" {
  description = "CloudWatch log group for the JWK cron worker."
  value       = module.email_registry_jwk_cron.log_group_name
}

output "waf_cloudfront_acl_arn" {
  description = "Single CloudFront-scoped WAF covers every public service. The regional waf_alb was retired when the public services moved behind CloudFront."
  value       = module.waf_cloudfront.web_acl_arn
}

output "email_registry_cloudfront_domain" {
  description = "Public CDN domain for email-registry. The email-registry.<service_domain_suffix> Route53 ALIAS points here automatically."
  value       = module.email_registry_cloudfront.distribution_domain
}

output "service_cloudfront_distribution_ids" {
  description = "Map of public service → CloudFront distribution ID. Use for invalidations (`aws cloudfront create-invalidation --distribution-id ...`)."
  value = {
    "email-registry"  = module.email_registry_cloudfront.distribution_id
    "paylink"         = module.paylink_cloudfront.distribution_id
    "addresses"       = module.address_registry.distribution_id
    "account-service" = module.account_service_cloudfront.distribution_id
  }
}

output "account_service_cloudfront_domain" {
  description = "Public CDN domain for account-service. The `account.<service_domain_suffix>` Route53 ALIAS (aws_route53_record.account_service) points here automatically."
  value       = module.account_service_cloudfront.distribution_domain
}

output "paylink_table_name" {
  value = module.paylink_table.name
}

output "paylink_api_endpoint" {
  description = "Direct API Gateway endpoint (CloudFront-fronted in production traffic)."
  value       = aws_apigatewayv2_api.paylink.api_endpoint
}

output "paylink_cloudfront_domain" {
  description = "Public CDN domain for paylink. The `paylink.<service_domain_suffix>` Route53 ALIAS (aws_route53_record.paylink) points here automatically."
  value       = module.paylink_cloudfront.distribution_domain
}
