locals {
  env         = "staging"
  name_prefix = "obsidion-${local.env}"

  # Naming, per packages/backend/src/secrets/README.md:
  #   /obsidion/<env>/common/<KEY>     (shared across services, write once)
  #   /obsidion/<env>/<service>/<KEY>  (service-specific)
  # The loader fetches both paths and merges (service overrides common).
  # Each KEY is its own SecureString parameter — granular IAM, native
  # per-key version history, walked via GetParametersByPath at startup.
  secrets = {
    common = {
      L1_RPC_URL       = "L1 RPC URL — same endpoint for every service in this tier"
      ADMIN_SECRET_KEY = "Aztec admin account secret key — used by deploy.ts, bridge-relayer fee sponsorship, and email-registry-jwk-cron"
      # Public URL of the address-registry CloudFront distribution
      # (https://addresses.<service_domain_zone>/addresses/latest.json).
      # Read by ContractService at runtime to resolve obsidionFPC,
      # emailRegistry, identityRegistry, and tokenPortal addresses for
      # this tier. Without it, services fall back to the prod testnet
      # default in @obsidion/core/constants — silently loading the
      # wrong addresses. Seeded by seed-staging-secrets.sh; also fetched
      # by deploy-ens-staging to pass to the resolver setup script.
      ADDRESS_REGISTRY_URL = "Address-registry CloudFront URL ending in /addresses/latest.json"
      FPC_PASSWORD         = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC, and by the bridge-relayer (follow-up) to pay fees. High-entropy CSPRNG, ≤31 printable-ASCII chars, e.g. openssl rand -base64 24 | tr -d '=+/' | head -c 31"
    }
    deploy = {
      L1_PRIVATE_KEY       = "L1 EOA private key the deploy script funds gas from"
      DEPLOYER_PRIVATE_KEY = "Aztec contract deployer key (also used for ens-gateway sepolia setup scripts)"
      # Wired into the email-registry contract at deploy time. deploy.ts:1574
      # throws if either is unset when `emailRegistry` is in scope.
      GOOGLE_CLIENT_ID = "Google OAuth client ID — wired into the deployed email-registry contract"
      # ADMIN_SECRET_KEY + L1_RPC_URL come from /common/.
    }
    bridge-relayer = {
      AZTEC_NODE_URL = "Aztec node URL the relayer connects to"
      # ADMIN_SECRET_KEY + L1_RPC_URL come from /common/.
      # DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap.
      # RELAYER_PRIVATE_KEY is intentionally absent: staging signs via KMS
      # (env L1_EOA_KMS_KEY_ARN is set on the task definition, so app.ts
      # takes the KMS branch unconditionally). Leaving the shell out keeps
      # there from being a dormant PK slot an operator could later
      # populate by accident.
      # Oxide v4.3.0 TEE signer config. Without these, resolveTeeSigner()
      # falls back to backend="local" which requires TEE_SECP_SK (not set
      # on staging) and crashes the relayer at boot. Same values as dev's
      # testnet config — both tiers point at the same oxide-published
      # enclave. See packages/backend/bridge-relayer/src/createRelayerBackend.ts
      # resolveTeeSigner() for the runtime switch logic.
      TEE_BACKEND          = "TEE signer backend: 'local' (sandbox) or 'remote' (testnet/prod)"
      TEE_ENCLAVE_HTTP_URL = "Oxide enclave HTTP endpoint (testnet value: http://54.235.34.228:8080/rpc)"
    }
    fees = {
      # Empty after alpha's FPC refactor (commit 0eb2285e2) consolidated
      # ObsidionFPC + App Attest into the sponsor-zk on-chain flow.
      # ADDRESS_REGISTRY_URL is set as a plain task env var, not here.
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
    ens-gateway = {
      # GATEWAY_SIGNER_PRIVATE_KEY is intentionally absent: staging signs
      # CCIP-Read responses via KMS (env GATEWAY_SIGNER_KMS_KEY_ARN is set
      # on both the ens-gateway service and the poller worker, so
      # loadConfig() takes the KMS branch). deploy-ens-staging derives
      # the address via iac/scripts/kms-eoa-address.mjs and bakes it into
      # the OffchainResolver — neither runtime nor deploy needs the PK.
      #
      # Written by deploy-ens-staging after resolver deploy; "REPLACE" sentinel = no resolver yet.
      RESOLVER_ADDRESS = "L1 OffchainResolver contract address (0x-prefixed, 42 chars)"
      # L2 rollup id the tag resolver uses to scope tag lookups (e.g. testnet rollup id).
      # Empty string disables tag scoping; production should set explicitly.
      ROLLUP_ID = "L2 rollup id used by the tag resolver"
      # Feature flag string `true` / `false`. Gates the App Attest middleware on
      # registerTag / updateTag / attestKey routes — production sets `true`.
      APP_ATTEST_ENABLED = "Enable App Attest middleware on tag-mutating routes (true|false)"
      # Feature flag string `true` / `false`. When `true`, skips App Attest signature
      # verification, Schnorr signature verification, and rate limiting. Staging is
      # production-equivalent — value should stay `false` (or unset) here.
      IS_TEST_MODE = "Skip attest/Schnorr/rate-limit checks (true|false)"
      # L1_RPC_URL comes from /common/.
      # DATABASE_URL patched in by rds-bootstrap.sh.
      # DEPLOYER_PRIVATE_KEY is NOT here — that's a one-off setup key in `deploy`.
      # Optional websocket endpoint for Transfer-event deposit detection
      # (#321). Unset/absent, the gateway falls back to HTTP polling (dev
      # runs the fallback). CAUTION: never leave this at "REPLACE" — the
      # sentinel is truthy and config.ts hands it to the ws transport
      # verbatim, breaking the listener. seed-staging-secrets.sh derives a
      # wss:// value from L1_RPC_URL on Alchemy RPCs, else warns; set
      # manually (or delete the param) on non-Alchemy providers.
      L1_WS_URL = "L1 websocket RPC (wss://) for Transfer-event detection; optional — HTTP polling fallback when absent"
    }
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

# AWS-managed prefix list of CloudFront origin-facing IPs. Used to lock
# down the ALB SG so only CloudFront edge nodes can reach origin TCP —
# direct ALB-hostname hits get RST. Region-scoped: the resolved ID below
# is the staging-region ID for the global CloudFront PL.
data "aws_ec2_managed_prefix_list" "cloudfront_origins" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

module "core" {
  source = "../../modules/core-backend"

  name_prefix         = local.name_prefix
  azs                 = var.azs
  alb_certificate_arn = aws_acm_certificate_validation.alb.certificate_arn

  # Every public hostname goes through CloudFront; the ALB only ever sees
  # connections from CloudFront edges. Empty list = world-open (bring-up
  # fallback). Until then there's no way to bypass the CloudFront WAF by
  # hitting the ALB DNS directly.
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

  bucket_name = var.address_registry_bucket_name
  # Mirrors dev's `addresses.<zone>` shape. ContractService.fetchAddressesForRegistry()
  # resolves https://addresses.staging.zk.money/addresses/latest.json. Override
  # via a different alias only if you want a non-conventional registry hostname.
  aliases             = ["addresses.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
}

# ─── Shared ECR repo (one per tier) ──────────────────────────────────────────
# Per-service tags (`fees-<sha>`, `ens-gateway-<sha>`, …) keep history separate
# without paying the ceremony of one repo per service.

module "ecr" {
  source = "../../modules/ecr-repo"
  name   = local.name_prefix
}

# Buildx registry cache for deploy-backend-staging. Separate MUTABLE repo:
# the cache manifest tag (`staging-backend`) is overwritten on every build,
# which the IMMUTABLE image repo above forbids. Registry cache replaces the
# GHA cache backend, whose 10 GB budget can't hold this monorepo's deps
# stage (a single mode=max export both exceeded it and crawled for 30+ min
# on the first staging build). Blob reuse means steady-state exports only
# upload changed layers. The module's untagged-after-1-day lifecycle rule
# garbage-collects superseded cache blobs.
module "ecr_buildcache" {
  source = "../../modules/ecr-repo"
  name   = "${local.name_prefix}-buildcache"

  image_tag_mutability = "MUTABLE"
  # One overwritten tag per cache scope — no need for deep retention.
  keep_image_count = 10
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

module "fees" {
  source = "../../modules/ecs-service"

  name        = "fees"
  name_prefix = local.name_prefix

  # SDK-loading service: boots @obsidion/sdk + contract artifacts through
  # tsx. The 256/512 module defaults OOM-kill tsx's esbuild child at boot
  # (EPIPE from the transform service). 2 GiB has headroom; do not shrink
  # without watching CloudWatch container memory after a clean boot.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:fees-${var.fees_image_tag}"

  # Post-bring-up: CI roll jobs own the image; the *_image_tag vars are

  # bootstrap-only. Flip false only when recreating the tier from scratch.

  track_deployed_image = true
  container_port       = 5040

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5040"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Plain env var (not a secret) — fees reads this to look up obsidionFPC
    # via ContractService.fetchAddressesForRegistry().
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["fees"].arn_pattern, module.secrets["fees"].path_arn]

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
# CCIP-Read gateway. secp256k1 signing (EIP-191), so the key lives in KMS, app
# calls KMS.Sign at runtime. CloudFront in front of the ALB hostname for
# edge caching (same name yields the same answer until on-chain state changes).

module "ens_gateway_signing_key" {
  source = "../../modules/kms-signing-key"

  name        = "${local.name_prefix}-ens-gateway-signer"
  description = "ens-gateway CCIP-Read response signer (EIP-191 / secp256k1)"
  # AWS-generated material: the key is Enabled (signable) straight out of
  # terraform apply — no PendingImport window, no import step. This mints a
  # fresh signer EOA, which is fine: deploy-ens-staging derives the address
  # from this key (kms-eoa-address.mjs) and bakes it into the
  # OffchainResolver constructor, so nothing needs to pre-exist on-chain.
  # Flip to byok = true (+ iac/scripts/kms-import-material.sh) only if you
  # need to preserve a specific signer address, e.g. for prod key escrow.
  byok = false
  # Sign access is granted via aws_iam_role_policy.ens_gateway_kms_sign below
  # (attached after the task role exists).
}

module "ens_gateway" {
  source = "../../modules/ecs-service"

  name        = "ens-gateway"
  name_prefix = local.name_prefix

  # SDK-loading service: boots @obsidion/sdk + contract artifacts through
  # tsx. The 256/512 module defaults OOM-kill tsx's esbuild child at boot
  # (EPIPE from the transform service). 2 GiB has headroom; do not shrink
  # without watching CloudWatch container memory after a clean boot.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:ens-gateway-${var.ens_gateway_image_tag}"

  # Post-bring-up: CI roll jobs own the image; the *_image_tag vars are

  # bootstrap-only. Flip false only when recreating the tier from scratch.

  track_deployed_image = true
  container_port       = 5030

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5030"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # ens-gateway's runtime CCIP-Read signer: KMS-backed secp256k1 key,
    # never leaves the HSM. The companion poller worker (below) reads the
    # same env var and shares the key.
    GATEWAY_SIGNER_KMS_KEY_ARN = module.ens_gateway_signing_key.key_arn
    # The poller runs as its own worker (module.ens_gateway_poller below);
    # turn off the embedded one so only one process advances the cursor.
    SWEEP_POLLER_ENABLED = "false"
    # bridge-relayer is internal — Cloud Map private DNS, no ALB hop.
    RELAYER_URL = "http://bridge-relayer.${module.cloudmap.namespace}:3457"
    # ContractService reads obsidionFPC + emailRegistry + identityRegistry +
    # tokenPortal addresses from this URL at runtime. Without it, services
    # fall back to the prod testnet default in @obsidion/core/constants.
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["ens-gateway"].arn_pattern, module.secrets["ens-gateway"].path_arn]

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

# ens-gateway task role gets kms:Sign as a separate attachment so the key + service modules
# can be evaluated independently.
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

# Poller gets read-only KMS (GetPublicKey/DescribeKey only) — loadConfig()
# constructs a signer eagerly when GATEWAY_SIGNER_KMS_KEY_ARN is set, which
# calls GetPublicKey to derive the Ethereum address. The poller dispatches
# sweeps to the bridge-relayer rather than signing CCIP-Read responses
# itself, so kms:Sign is not granted here.
data "aws_iam_policy_document" "ens_gateway_poller_kms_read" {
  statement {
    actions   = ["kms:GetPublicKey", "kms:DescribeKey"]
    resources = [module.ens_gateway_signing_key.key_arn]
  }
}

resource "aws_iam_role_policy" "ens_gateway_poller_kms_read" {
  name   = "kms-read"
  role   = module.ens_gateway_poller.task_role_name
  policy = data.aws_iam_policy_document.ens_gateway_poller_kms_read.json
}

# ens-gateway sweep poller — same image, different entry. Singleton; pinned
# to FARGATE (no Spot) because mid-tick interruption costs us nothing for
# the next tick (cursor doesn't advance until success), but the reconcile
# loop deserves the stability.

module "ens_gateway_poller" {
  source = "../../modules/ecs-worker"

  name        = "ens-gateway-poller"
  name_prefix = local.name_prefix

  # SDK-loading service: boots @obsidion/sdk + contract artifacts through
  # tsx. The 256/512 module defaults OOM-kill tsx's esbuild child at boot
  # (EPIPE from the transform service). 2 GiB has headroom; do not shrink
  # without watching CloudWatch container memory after a clean boot.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:ens-gateway-${var.ens_gateway_image_tag}"

  # Post-bring-up: CI roll jobs own the image; the *_image_tag vars are

  # bootstrap-only. Flip false only when recreating the tier from scratch.

  track_deployed_image = true
  command              = ["node", "--import", "tsx", "poller.ts"]

  env = {
    NETWORK                 = "testnet"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    RELAYER_URL             = "http://bridge-relayer.${module.cloudmap.namespace}:3457"
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    # loadConfig() throws if neither GATEWAY_SIGNER_PRIVATE_KEY nor this is
    # set, even though the poller doesn't sign CCIP-Read responses itself —
    # signer construction is eager. Read-only KMS (GetPublicKey/DescribeKey)
    # is sufficient for the poller; sign access lives on the HTTP service.
    GATEWAY_SIGNER_KMS_KEY_ARN = module.ens_gateway_signing_key.key_arn
  }

  # Same secret bundle as the HTTP service — both processes read DATABASE_URL,
  # RELAYER_URL, L1_RPC_URL, and the KMS key ARN. The poller ignores any
  # HTTP-only keys.
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["ens-gateway"].arn_pattern, module.secrets["ens-gateway"].path_arn]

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
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn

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

# fees and email-registry CloudFronts. Same shape as ens-gateway minus the
# cache: every request is mutating (or at least not safe to cache without
# explicit per-route opt-in), so TTL=0. Reason for fronting them at all:
# uniform CloudFront WAF coverage + the ALB SG is locked to the
# CloudFront prefix list, so direct ALB-hostname hits get RST.

module "fees_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-fees"
  comment            = "fees edge (TTL=0, mutating)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["fees.${var.service_domain_suffix}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  # Forward Host so the ALB listener rule matches on the public hostname.
  forward_headers = ["Host", "Authorization", "Origin"]

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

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

# ── bridge-relayer ───────────────────────────────────────────────────────────
# Internal HTTP service. Receives /sweep dispatches from ens-gateway-poller,
# signs L1 transactions, manages the L1 EOA nonce. Singleton (singleton matches
# singleton-nonce) until C.11 advisory-lock leader election.
#
# L1 EOA key lives in KMS. The single most sensitive key in the system
# never leaves the HSM. Service code calls KMS.Sign via createKmsAccount
# (packages/backend/bridge-relayer/src/utils/kmsAccount.ts) — no raw
# private key in process memory, no RELAYER_PRIVATE_KEY in SSM either.

module "bridge_relayer_l1_eoa" {
  source = "../../modules/kms-signing-key"

  name        = "${local.name_prefix}-bridge-relayer-l1-eoa"
  description = "bridge-relayer L1 EOA signer (secp256k1). Signs sweeps, withdraws, deposits."
  # AWS-generated material: the key is Enabled (signable) straight out of
  # terraform apply — no PendingImport window, no import step. This mints a
  # fresh L1 EOA, so it MUST be funded with Sepolia ETH before the relayer
  # can sweep — derive the address with
  #   node iac/scripts/kms-eoa-address.mjs <this key's ARN>
  # Flip to byok = true (+ iac/scripts/kms-import-material.sh) only if you
  # need to preserve an existing funded EOA address, e.g. for prod.
  byok = false
  # Sign access is granted via aws_iam_role_policy.bridge_relayer_kms_sign
  # below (attached after the task role exists).
}

module "bridge_relayer" {
  source = "../../modules/ecs-internal-service"

  name        = "bridge-relayer"
  name_prefix = local.name_prefix

  # SDK-loading service: boots @obsidion/sdk + contract artifacts through
  # tsx. The 256/512 module defaults OOM-kill tsx's esbuild child at boot
  # (EPIPE from the transform service). 2 GiB has headroom; do not shrink
  # without watching CloudWatch container memory after a clean boot.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:bridge-relayer-${var.bridge_relayer_image_tag}"

  # Post-bring-up: CI roll jobs own the image; the *_image_tag vars are

  # bootstrap-only. Flip false only when recreating the tier from scratch.

  track_deployed_image = true
  container_port       = 3457

  env = {
    NETWORK                 = "testnet"
    PORT                    = "3457"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # bridge-relayer's runtime L1 signer: KMS-backed secp256k1 key. app.ts
    # constructs a viem LocalAccount via createKmsAccount and plumbs it
    # through SweepManager + L1Withdrawer; no PK ever enters env.
    L1_EOA_KMS_KEY_ARN = module.bridge_relayer_l1_eoa.key_arn
    # ContractService.fetchAddressesForRegistry resolves contract addresses
    # (obsidionFPC, tokenPortal, etc.) from this URL — without it the relayer
    # silently loads the prod testnet registry default.
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    # JobQueue concurrency for sweep handling. Default 1 because all sweeps
    # share one L1 EOA; >1 needs the in-process nonce allocator (not yet
    # built). Bump only with that context — see app.ts:251-266.
    SWEEP_CONCURRENCY = "1"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["bridge-relayer"].arn_pattern, module.secrets["bridge-relayer"].path_arn]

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

# ─── WAF ─────────────────────────────────────────────────────────────────────
# Single CloudFront-scoped WAF: every public service is fronted by CloudFront,
# so all public traffic is filtered at the edge before reaching the ALB. The
# ALB security group additionally restricts ingress to the CloudFront managed
# prefix list (see local.cloudfront_prefix_list + module.core wiring), so
# direct ALB-hostname hits get TCP RST rather than reaching application code.
# The regional waf_alb module was dropped — defense-in-depth duplication was
# only useful while fees/email-registry served traffic ALB-direct.

module "waf_cloudfront" {
  source = "../../modules/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name = "${local.name_prefix}-cloudfront"
  # NOTE: WAFv2 descriptions reject parens/semicolons — pattern ^[\w+=:#@/\-,\.][\w+=:#@/\-,\.\s]+...$
  description = "CloudFront WAF - ens-gateway distribution today, future cacheable HTTP services"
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

  # Post-bring-up: CI roll jobs own the image; the *_image_tag vars are

  # bootstrap-only. Flip false only when recreating the tier from scratch.

  track_deployed_image = true
  container_port       = 5010

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5010"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Mailgun delivery is async via SQS — handler enqueues, Lambda calls Mailgun.
    # Removes synchronous Mailgun-HTTP-from-the-request-handler.
    MAILGUN_QUEUE_URL = module.mailgun_queue.url
    # Resolved against the address registry CloudFront alias; ContractService
    # in this service reads it for emailRegistry contract instance discovery.
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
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
#
# Shape: EventBridge Scheduler fires a one-shot Fargate task on the hour.
# The application code (jwk-cron.ts) detects ONE_SHOT=true and exits after a
# single sync; without that env var it would run node-cron in-container
# forever (the dev tier still does that). Replaces an ecs-worker with
# desired_count=1 + in-process node-cron — same cadence, less idle compute.
module "email_registry_jwk_cron" {
  source = "../../modules/eventbridge-cron-task"

  name        = "email-registry-jwk-cron"
  name_prefix = local.name_prefix

  # SDK-loading service: boots @obsidion/sdk + contract artifacts through
  # tsx. The 256/512 module defaults OOM-kill tsx's esbuild child at boot
  # (EPIPE from the transform service). 2 GiB has headroom; do not shrink
  # without watching CloudWatch container memory after a clean boot.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:email-registry-${var.email_registry_image_tag}"

  # Post-bring-up: CI roll jobs own the image; the *_image_tag vars are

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
    # jwk-cron resolves the email-registry contract instance via
    # ContractService.fetchAddressesForRegistry, which reads this URL.
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    # Application contract: jwk-cron.ts exits after a single sync when this is set.
    ONE_SHOT = "true"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["email-registry-jwk"].arn_pattern, module.secrets["email-registry-jwk"].path_arn]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

# ── Mailgun delivery (HTTP to SQS FIFO to Lambda to Mailgun) ───────────────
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
  runtime         = "nodejs22.x"

  queue_arn           = module.mailgun_queue.arn
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["mailgun-deliver"].arn_pattern, module.secrets["mailgun-deliver"].path_arn]

  env = {
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    # AWS_REGION is a Lambda RESERVED key (runtime injects it) — setting it
    # fails CreateFunction. ECS task defs (above) still set it explicitly.
    MAILGUN_PARAMETER_PATH = module.secrets["mailgun-deliver"].path_prefix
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

  # Forward POST so /paylink/store reaches the origin uncached. CloudFront
  # only accepts three exact AllowedMethods sets — [GET,HEAD],
  # [GET,HEAD,OPTIONS], or all seven — so needing POST means taking the
  # full set. Harmless: the API only routes GET/POST; the rest 404 at origin.
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

# ─── Public DNS records ──────────────────────────────────────────────────────
# Hosted zone is provisioned out-of-band (NS delegation from the parent
# account); Terraform discovers its zone ID via data source. One ALIAS per
# public hostname: ALB-direct for fees/email-registry, CloudFront for
# ens-gateway/paylink, address-registry CloudFront for each entry in
# var.address_registry_aliases.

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

resource "aws_route53_record" "fees" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "fees.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.fees_cloudfront.distribution_domain
    zone_id                = module.fees_cloudfront.hosted_zone_id
    evaluate_target_health = false
  }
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

resource "aws_route53_record" "ens_gateway" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "ens-gateway.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.ens_gateway_cloudfront.distribution_domain
    zone_id                = module.ens_gateway_cloudfront.hosted_zone_id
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

# A record for the address-registry CloudFront. Single alias —
# `addresses.<zone>` (mirrors dev). Z2FDTNDATAQYW2 is CloudFront's fixed
# alias hosted-zone ID; the address-registry module doesn't export
# hosted_zone_id today (cloudfront-origin does), so it's inlined here.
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

# The OIDC role's INLINE policy holds only grants that can be expressed
# against static ARN patterns — no references to module outputs that
# wouldn't exist yet during a -target=module.oidc bootstrap apply. Grants
# tied to specific resource ARNs (address-registry bucket + CloudFront
# distribution IDs) live in dedicated aws_iam_role_policy attachments
# further down the file; each depends only on its target module + the
# role itself. This lets Step 0 of the runbook truly create just the
# OIDC role + ECR + SSM shells without pulling in the full CloudFront
# dependency graph.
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

  # Lambda code roll: the deploy-lambdas-staging workflow builds zips via
  # esbuild and pushes via `aws lambda update-function-code` directly. TF
  # drifts on `filename`/`source_code_hash` until tfvars are re-pointed at
  # the freshly-built zip — operationally cheap to accept until the future
  # S3-backed code source lands.
  statement {
    actions = [
      "lambda:UpdateFunctionCode",
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
    ]
    resources = ["arn:aws:lambda:${var.aws_region}:*:function:${local.name_prefix}-*"]
  }

  # KMS public-key read: the deploy-ens-staging workflow derives the
  # gateway signer's Ethereum address from the KMS key so the deploy
  # script can bake it into the OffchainResolver. Read-only metadata; the
  # actual kms:Sign permission stays on the runtime task role, not here.
  statement {
    actions = [
      "kms:GetPublicKey",
      "kms:DescribeKey",
    ]
    resources = ["arn:aws:kms:${var.aws_region}:*:key/*"]
  }

  # SSM write: deploy-ens-staging publishes the resolver address back to
  # the gateway's runtime secret bundle. Scoped to the single key so the
  # role can't accidentally clobber any other secret.
  statement {
    actions   = ["ssm:PutParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter/obsidion/staging/ens-gateway/RESOLVER_ADDRESS"]
  }
}

# Reuse the account-level GitHub OIDC provider. It's a singleton per AWS
# account, so when dev + staging share an account (the common case) dev
# created it first and staging just references it. The data lookup is
# skipped when var.oidc_provider_arn is explicitly set as an override.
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

# Side-policies attached to the OIDC role for grants that reference dynamic
# module-output ARNs. Split out of the inline policy so the inline policy
# stays static-ARN-only and the OIDC bootstrap doesn't pull the full
# CloudFront dependency graph (address-registry CDN, ens-gateway CDN, the
# ALB origin under it, the WAF + ACM cert) into a -target apply.

data "aws_iam_policy_document" "oidc_address_registry" {
  # deploy-contracts-staging.yml writes /addresses/<version>.json +
  # /addresses/latest.json to the bucket, then optionally creates an
  # invalidation against the CDN.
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

data "aws_iam_policy_document" "oidc_ens_gateway_invalidate" {
  # Lets the workflow invalidate the ens-gateway CDN after a deploy that
  # changes cacheable paths. Rare but operationally useful — keeps a CF
  # cache from masking a fresh resolver address.
  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::*:distribution/${module.ens_gateway_cloudfront.distribution_id}"]
  }
}

resource "aws_iam_role_policy" "oidc_ens_gateway_invalidate" {
  name   = "ens-gateway-invalidate"
  role   = module.oidc.role_name
  policy = data.aws_iam_policy_document.oidc_ens_gateway_invalidate.json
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

output "ens_gateway_cloudfront_domain" {
  description = "Public CDN domain for ens-gateway. The `ens-gateway.<service_domain_suffix>` Route53 ALIAS (aws_route53_record.ens_gateway) points here automatically."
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

output "waf_cloudfront_acl_arn" {
  description = "Single CloudFront-scoped WAF covers every public service. The regional waf_alb was retired when fees + email-registry moved behind CloudFront."
  value       = module.waf_cloudfront.web_acl_arn
}

output "fees_cloudfront_domain" {
  description = "Public CDN domain for fees. The fees.<service_domain_suffix> Route53 ALIAS points here automatically."
  value       = module.fees_cloudfront.distribution_domain
}

output "email_registry_cloudfront_domain" {
  description = "Public CDN domain for email-registry. The email-registry.<service_domain_suffix> Route53 ALIAS points here automatically."
  value       = module.email_registry_cloudfront.distribution_domain
}

output "service_cloudfront_distribution_ids" {
  description = "Map of public service → CloudFront distribution ID. Use for invalidations (`aws cloudfront create-invalidation --distribution-id ...`)."
  value = {
    "fees"           = module.fees_cloudfront.distribution_id
    "email-registry" = module.email_registry_cloudfront.distribution_id
    "ens-gateway"    = module.ens_gateway_cloudfront.distribution_id
    "paylink"        = module.paylink_cloudfront.distribution_id
    "addresses"      = module.address_registry.distribution_id
  }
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
