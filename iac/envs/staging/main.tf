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
      L1_RPC_URL           = "L1 RPC URL — same endpoint for every service in this tier"
      ADMIN_SECRET_KEY     = "Aztec admin account secret key — used by deploy.ts, bridge-relayer fee sponsorship, and email-registry-jwk-cron"
      ADDRESS_REGISTRY_URL = "Address-registry CloudFront URL ending in /addresses/latest.json"
      FPC_PASSWORD         = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC, and by the bridge-relayer (follow-up) to pay fees. High-entropy CSPRNG, ≤31 printable-ASCII chars, e.g. openssl rand -base64 24 | tr -d '=+/' | head -c 31"
    }
    deploy = {
      L1_PRIVATE_KEY       = "L1 EOA private key the deploy script funds gas from"
      DEPLOYER_PRIVATE_KEY = "Aztec contract deployer key (also used for ens-gateway sepolia setup scripts)"
      GOOGLE_CLIENT_ID     = "Google OAuth client ID — wired into the deployed email-registry contract"
      # ADMIN_SECRET_KEY + L1_RPC_URL come from /common/.
    }
    bridge-relayer = {
      AZTEC_NODE_URL = "Aztec node URL the relayer connects to"
      # Ships in the app bundle — abuse filtering, not auth.
      RELAYER_CLIENT_SECRET = "Shared bearer token for X-Obsidion-Client — enforced at the CloudFront edge (relayer_auth), not by the relayer service"
      # ADMIN_SECRET_KEY + L1_RPC_URL come from /common/.
      # DATABASE_URL is patched in by iac/scripts/rds-bootstrap.sh post-bootstrap.
      # TEE signer config: both tiers point at the same enclave (testnet).
      # Missing these falls back to the local backend, which crashes on staging.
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
      # Optional websocket RPC for Transfer-event detection. CAUTION: never
      # leave at "REPLACE" (sentinel is truthy, breaks ws transport). HTTP
      # polling fallback when unset.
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
# Per-service tags (`fees-<sha>`, `ens-gateway-<sha>`, …) keep history separate
# without paying the ceremony of one repo per service.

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

  # SDK-loading service: tsx + @obsidion/sdk + artifacts need ~2GiB at boot;
  # the 256/512 module defaults OOM-kill esbuild. Don't shrink below 2048.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:fees-${var.fees_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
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
  byok        = false
  # Sign access is granted via aws_iam_role_policy.ens_gateway_kms_sign below
  # (attached after the task role exists).
}

module "ens_gateway" {
  source = "../../modules/ecs-service"

  name        = "ens-gateway"
  name_prefix = local.name_prefix

  # SDK-loading service: tsx + @obsidion/sdk + artifacts need ~2GiB at boot;
  # the 256/512 module defaults OOM-kill esbuild. Don't shrink below 2048.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:ens-gateway-${var.ens_gateway_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  container_port       = 5030

  env = {
    NETWORK                 = "testnet"
    PORT                    = "5030"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Sepolia. Also keys the poller's event_cursor row — changing it
    # resets the cursor (re-initialises at L1 head).
    L1_CHAIN_ID = "11155111"
    # KMS-backed CCIP-Read signer (never leaves HSM). Shared with the
    # poller worker below.
    GATEWAY_SIGNER_KMS_KEY_ARN = module.ens_gateway_signing_key.key_arn
    # The poller runs as its own worker (module.ens_gateway_poller below);
    # turn off the embedded one so only one process advances the cursor.
    SWEEP_POLLER_ENABLED = "false"
    # bridge-relayer is internal — Cloud Map private DNS, no ALB hop.
    RELAYER_URL          = "http://bridge-relayer.${module.cloudmap.namespace}:3457"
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

  # SDK-loading service: tsx + @obsidion/sdk + artifacts need ~2GiB at boot;
  # the 256/512 module defaults OOM-kill esbuild. Don't shrink below 2048.
  cpu    = 512
  memory = 2048

  image = "${module.ecr.url}:ens-gateway-${var.ens_gateway_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  command              = ["node", "--import", "tsx", "poller.ts"]

  env = {
    NETWORK                    = "testnet"
    OBSIDION_SECRETS_SOURCE    = "aws"
    OBSIDION_TIER              = local.env
    AWS_REGION                 = var.aws_region
    # Sepolia — see ens_gateway env (cursor-key caveat).
    L1_CHAIN_ID                = "11155111"
    RELAYER_URL                = "http://bridge-relayer.${module.cloudmap.namespace}:3457"
    ADDRESS_REGISTRY_URL       = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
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

module "bridge_relayer_l1_eoa" {
  source = "../../modules/kms-signing-key"

  name        = "${local.name_prefix}-bridge-relayer-l1-eoa"
  description = "bridge-relayer L1 EOA signer (secp256k1). Signs sweeps, withdraws, deposits."
  byok        = false
  # Sign access is granted via aws_iam_role_policy.bridge_relayer_kms_sign
  # below (attached after the task role exists).
}

# Public + internal: the ALB/CloudFront path serves the app's withdraw flow
# (edge-gated via aws_cloudfront_function.relayer_auth); the Cloud Map
# registration keeps ens-gateway + the poller on private DNS, no edge hop.
module "bridge_relayer" {
  source = "../../modules/ecs-service"

  name        = "bridge-relayer"
  name_prefix = local.name_prefix

  # Sized for in-process ClientIVC claim proving (multi-core, multi-GB
  # peak), not just SDK boot — 512/2048 stretches one proof to minutes.
  cpu    = 4096
  memory = 8192

  image = "${module.ecr.url}:bridge-relayer-${var.bridge_relayer_image_tag}"

  # track_deployed_image: CI roll jobs own the image; *_image_tag vars are
  # bootstrap-only. Flip false only when recreating the tier from scratch.
  track_deployed_image = true
  container_port       = 3457

  # SINGLETON — all sweeps share one L1 EOA (SWEEP_CONCURRENCY=1, no nonce
  # allocator). min == max == 1 disables autoscaling; never raise without
  # the in-process nonce allocator (see app.ts:251-266).
  desired_count = 1
  autoscale = {
    min        = 1
    max        = 1
    target_cpu = 60
  }
  # Pin to on-demand FARGATE (no Spot) — mid-flight L1 txs deserve stability.
  is_critical = true

  env = {
    NETWORK                 = "testnet"
    PORT                    = "3457"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    # Sepolia. Unset, app.ts defaults to 31337/foundry and L1 writes fail
    # with "invalid chain ID".
    L1_CHAIN_ID = "11155111"
    # Deposit-event recovery scan bound. Code default is 100000 blocks at
    # chunk=10 (~10k getLogs/attempt) — enough to monopolize the single
    # sweep slot. Task env beats the SSM copy (loader won't override env).
    LOG_SCAN_LOOKBACK_BLOCKS = "2000"
    # KMS-backed L1 signer via createKmsAccount; no raw PK in process
    # memory or env.
    L1_EOA_KMS_KEY_ARN   = module.bridge_relayer_l1_eoa.key_arn
    ADDRESS_REGISTRY_URL = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    # JobQueue concurrency for sweep handling. Default 1 because all sweeps
    # share one L1 EOA; >1 needs the in-process nonce allocator (not yet
    # built). Bump only with that context — see app.ts:251-266.
    SWEEP_CONCURRENCY = "1"
  }

  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["bridge-relayer"].arn_pattern, module.secrets["bridge-relayer"].path_arn]

  listener_rule = {
    host_headers = ["relayer.${var.service_domain_suffix}"]
    priority     = 130
  }

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = module.core.alb_https_listener_arn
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

# Baked into the relayer_auth CF Function source at apply time (CF Functions
# can't reach SSM at runtime) — rotating the SSM value requires a re-apply.
data "aws_ssm_parameter" "relayer_client_secret" {
  name       = "/obsidion/${local.env}/bridge-relayer/RELAYER_CLIENT_SECRET"
  depends_on = [module.secrets]
}

# Relayer edge gate: GET /health allowlisted, everything else requires
# X-Obsidion-Client. Token ships in the app bundle — abuse filtering, not auth.
resource "aws_cloudfront_function" "relayer_auth" {
  name    = "${local.name_prefix}-relayer-auth"
  runtime = "cloudfront-js-2.0"
  comment = "Gate relayer.${var.service_domain_suffix} on X-Obsidion-Client shared secret"
  publish = true
  code    = <<-EOT
    var RELAYER_CLIENT_SECRET = ${jsonencode(nonsensitive(data.aws_ssm_parameter.relayer_client_secret.value))}

    function handler(event) {
      var req = event.request
      if (req.method === 'GET' && req.uri === '/health') {
        return req
      }
      var hdr = req.headers['x-obsidion-client']
      if (!hdr || hdr.value !== RELAYER_CLIENT_SECRET) {
        return { statusCode: 401, statusDescription: 'Unauthorized' }
      }
      return req
    }
  EOT
}

module "bridge_relayer_cloudfront" {
  source = "../../modules/cloudfront-origin"

  name               = "${local.name_prefix}-bridge-relayer"
  comment            = "bridge-relayer edge (shared-secret gated)"
  origin_domain_name = module.core.alb_dns_name

  aliases             = ["relayer.${var.service_domain_suffix}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn

  web_acl_arn = module.waf_cloudfront.web_acl_arn

  viewer_request_function_arn = aws_cloudfront_function.relayer_auth.arn

  # Host forwarded for the ALB listener rule's host_headers match (same
  # rationale as ens_gateway_cloudfront above). X-Obsidion-Client is consumed
  # at the edge and not needed by the origin.
  forward_headers = ["Host", "Authorization", "Origin"]

  # Relayer responses are job state — always dynamic, never cache.
  cache_ttl = {
    min     = 0
    default = 0
    max     = 0
  }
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

  name        = "${local.name_prefix}-cloudfront"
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
    # Mailgun delivery is async via SQS — handler enqueues, Lambda calls Mailgun.
    # Removes synchronous Mailgun-HTTP-from-the-request-handler.
    MAILGUN_QUEUE_URL    = module.mailgun_queue.url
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

  # Daily safety-net (03:00 UTC). The probe Lambda (every 5 min) is the primary
  # trigger; this run is the non-optional backstop that recovers from a stale
  # committed store the probe can't detect and emits the operator-key-age metric
  # (Unit 7). ONE_SHOT below makes the task exit after one pass.
  schedule_expression = "cron(0 3 * * ? *)"

  env = {
    NETWORK                 = "testnet"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = local.env
    AWS_REGION              = var.aws_region
    ADDRESS_REGISTRY_URL    = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
    ONE_SHOT                = "true"
    # Shared with the probe (Phase 2): keys every DynamoDB row + the commit lock.
    # Identical on both so they address the same items. NOT getBlock(1).hash().
    NETWORK_KEY           = "${local.env}-testnet"
    JWK_COMMITTED_TABLE   = module.email_registry_jwk_committed.name
    JWK_PROBE_STATE_TABLE = module.email_registry_jwk_probe_state.name
  }

  # Reads the email-registry bundle for DATABASE_URL (shared EmailRegistry DB).
  runtime_secret_arns = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["email-registry"].arn_pattern, module.secrets["email-registry"].path_arn]

  vpc_id                      = module.core.vpc_id
  subnet_ids                  = module.core.private_subnet_ids
  ecs_cluster_arn             = module.core.ecs_cluster_arn
  ecs_task_execution_role_arn = module.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = module.core.ecs_tasks_security_group_id
}

# ── OIDC key oracle stores (DynamoDB) ────────────────────────────────────────
# Two IAM-separated tables (R14). committed = the post-confirm mirror of the
# on-chain set + fingerprint + the commit lock item (TTL purges a crashed
# holder's lock). probe-state = per-issuer absence counters driving remove-safe.
# In Phase 1 the commit task is the sole reader/writer of both; the probe (Phase
# 2) gains read on committed + RW on probe-state.

module "email_registry_jwk_committed" {
  source = "../../modules/dynamodb-kv-table"

  name          = "${local.name_prefix}-jwk-committed"
  partition_key = "pk"
  # The commit lock item carries a `ttl` (epoch-seconds); enabling TTL lets
  # DynamoDB garbage-collect a crashed holder's stale lock.
  ttl_attribute = "ttl"

  point_in_time_recovery = false
  deletion_protection    = false
}

module "email_registry_jwk_probe_state" {
  source = "../../modules/dynamodb-kv-table"

  name          = "${local.name_prefix}-jwk-probe-state"
  partition_key = "pk"

  point_in_time_recovery = false
  deletion_protection    = false
}

# Commit task gets RW on BOTH tables — in Phase 1 it also writes probe-state
# (R14's probe-only-writes-probe-state is a Phase-2 invariant). Scoped to the
# two table ARNs via the cron module's existing task_role_name output.
data "aws_iam_policy_document" "email_registry_jwk_cron_ddb" {
  statement {
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:Query",
    ]
    resources = [
      module.email_registry_jwk_committed.arn,
      module.email_registry_jwk_probe_state.arn,
    ]
  }
}

resource "aws_iam_role_policy" "email_registry_jwk_cron_ddb" {
  name   = "jwk-ddb"
  role   = module.email_registry_jwk_cron.task_role_name
  policy = data.aws_iam_policy_document.email_registry_jwk_cron_ddb.json
}

# ── OIDC oracle probe (SDK-free Lambda, every 5 min) ─────────────────────────
# Cheap fetch/compare half of the oracle (Phase 2). Discovers + fetches JWKS,
# updates absence counters, and triggers the heavy commit task (ecs:RunTask)
# ONLY when intended ≠ committed. Holds NO signing secret — runtime_secret_arns
# is empty, so the lambda-function module skips the SSM/KMS IAM block entirely
# (R14). Bundled by iac/scripts/build-lambdas.sh (jwk-probe), rolled by
# deploy-lambdas-staging.yml.

locals {
  # Family ARN (revision-stripped) of the commit task def, with ":*" so any
  # registered revision is a valid RunTask target. Mirrors the cron module's
  # own internal family-ARN derivation.
  jwk_commit_task_def_family_arn = "${replace(module.email_registry_jwk_cron.task_definition_arn, "/:\\d+$/", "")}:*"
}

module "email_registry_jwk_probe" {
  source = "../../modules/lambda-function"

  name = "${local.name_prefix}-jwk-probe"

  zip_path        = var.jwk_probe_lambda_zip_path
  zip_source_hash = filebase64sha256(var.jwk_probe_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs22.x"
  memory_mb       = 256
  timeout_seconds = 30

  # Empty ⇒ the module skips ALL SSM/KMS IAM. The probe holds no signing
  # secret; this is how R14's "probe holds no operator key" is enforced.
  runtime_secret_arns = []

  env = {
    # AWS_REGION omitted — Lambda reserved key, injected by the runtime.
    NETWORK = "testnet"
    # Identical to the commit task's NETWORK_KEY so both address the same
    # DynamoDB rows + commit lock.
    NETWORK_KEY           = "${local.env}-testnet"
    JWK_COMMITTED_TABLE   = module.email_registry_jwk_committed.name
    JWK_PROBE_STATE_TABLE = module.email_registry_jwk_probe_state.name
    # Removal-grace knobs (R15). Defaults match the handler; set explicitly so
    # they're tunable without a code change.
    REMOVAL_MIN_PROBES     = "3"
    REMOVAL_MIN_ELAPSED_MS = "900000"
    # Commit-task RunTask target. The probe sends the bare task def (no
    # overrides — see the override-Deny below); the task reads its own secrets
    # + NETWORK_KEY from its definition.
    COMMIT_CLUSTER         = module.core.ecs_cluster_arn
    COMMIT_TASK_DEFINITION = module.email_registry_jwk_cron.task_definition_family
    COMMIT_SUBNETS         = join(",", module.core.private_subnet_ids)
    COMMIT_SECURITY_GROUPS = module.core.ecs_tasks_security_group_id
  }

  # A 5-min loop fans out at most one invocation at a time; the commit lock
  # absorbs any overlap. Cap concurrency so a retry storm can't pile up.
  reserved_concurrency = 2
}

# Probe IAM (least privilege, R14):
#   - probe-state table: full RW (absence counters)
#   - committed table:   READ-ONLY (the committer is the sole writer)
#   - ecs:RunTask + iam:PassRole on the commit task def only
# Plus a hard Deny on any override-bearing RunTask (anti-escalation).
data "aws_iam_policy_document" "email_registry_jwk_probe" {
  # probe-state: read + write (bump/reset/clear absence counters).
  statement {
    sid = "ProbeStateRW"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:Query",
    ]
    resources = [module.email_registry_jwk_probe_state.arn]
  }

  # committed: read-only. The probe diffs against this baseline but never
  # writes it (only the committer does, after on-chain confirm).
  statement {
    sid = "CommittedRead"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:Query",
    ]
    resources = [module.email_registry_jwk_committed.arn]
  }

  # Trigger the commit task. Scoped to the one task-def family AND pinned to the
  # commit cluster via the ecs:cluster condition key — the probe can launch this
  # one task def, in this one cluster, and nothing else.
  statement {
    sid       = "RunCommitTask"
    actions   = ["ecs:RunTask"]
    resources = [local.jwk_commit_task_def_family_arn]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [module.core.ecs_cluster_arn]
    }
  }

  # PassRole on the commit task's execution + task roles (RunTask launches the
  # task under these identities). Constrained to ECS so it can't be passed
  # elsewhere.
  statement {
    sid     = "PassCommitTaskRoles"
    actions = ["iam:PassRole"]
    resources = [
      module.core.ecs_task_execution_role_arn,
      module.email_registry_jwk_cron.task_role_arn,
    ]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }

  # Anti-escalation Deny (Key Technical Decision: ecs:RunTask override-Deny).
  # The threat: a RunTask carrying `containerOverrides.environment` could inject
  # ADMIN_SECRET_KEY / FPC_PASSWORD (or swap the command/role) and read secrets
  # R14 bars the probe from — a documented ecs:RunTask escalation path
  # (iterasec.com/blog/privilege-escalation-in-aws-ecs).
  #
  # AWS exposes NO IAM condition key for RunTask container/command/environment
  # overrides (verified against the service-authorization reference: RunTask's
  # only condition keys are ecs:cluster, ecs:capacity-provider,
  # ecs:enable-ebs-volumes, ecs:enable-execute-command, and the aws:*Tag keys —
  # there is no ecs:container-overrides / ecs:overrides key). So overrides
  # cannot be denied key-precisely. Per the plan's fallback, the override threat
  # is instead boxed in by what IS expressible:
  #   1. The Allow above is resource-scoped to the SINGLE commit task-def family
  #      and pinned to the commit cluster (ecs:cluster) — the probe can launch
  #      only this one task, nowhere else.
  #   2. This Deny hard-stops RunTask in any OTHER cluster, so even a future
  #      widening of the Allow can't let the probe launch tasks elsewhere.
  #   3. The probe code (src/probe/triggerCommit.ts) sends NO `overrides` — the
  #      task reads its own secrets + NETWORK_KEY from its definition. That is
  #      the actual override guarantee; this IAM block is its reviewable fence.
  # If AWS ships an override condition key, tighten this to deny it directly.
  statement {
    sid       = "DenyRunTaskOutsideCommitCluster"
    effect    = "Deny"
    actions   = ["ecs:RunTask"]
    resources = ["*"]
    condition {
      test     = "ArnNotEquals"
      variable = "ecs:cluster"
      values   = [module.core.ecs_cluster_arn]
    }
  }
}

resource "aws_iam_role_policy" "email_registry_jwk_probe" {
  name   = "jwk-probe"
  role   = module.email_registry_jwk_probe.role_name
  policy = data.aws_iam_policy_document.email_registry_jwk_probe.json
}

# 5-min schedule via an EventBridge (CloudWatch Events) rule. Lighter than
# EventBridge Scheduler for a Lambda target — a resource-based lambda
# permission replaces the scheduler IAM role the cron module needs for its ECS
# target. Effective rotation latency ≈ this interval (R10).
resource "aws_cloudwatch_event_rule" "jwk_probe" {
  name                = "${local.name_prefix}-jwk-probe"
  description         = "Fire the OIDC oracle probe Lambda every 5 minutes."
  schedule_expression = "rate(5 minutes)"
}

resource "aws_cloudwatch_event_target" "jwk_probe" {
  rule      = aws_cloudwatch_event_rule.jwk_probe.name
  target_id = "jwk-probe"
  arn       = module.email_registry_jwk_probe.function_arn
}

resource "aws_lambda_permission" "jwk_probe_events" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = module.email_registry_jwk_probe.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.jwk_probe.arn
}

# ── OIDC oracle alerting — SNS topic + CloudWatch alarms (Unit 7) ────────────
# The repo's FIRST alarm primitives. Pattern established inline here (next to the
# probe/cron modules, mirroring the inline aws_apigatewayv2_* style); small
# enough to extract into a shared module if more alarms land.
#
# Signals are LOG LINES (no CloudWatch SDK in the backend): the probe emits
# `OIDC_PROBE_METRIC {"metric":"…"}` lines (jwk_probe_log_group) and the commit
# task emits `OIDC_COMMIT_METRIC {"metric":"…"}` lines (the cron log group). Each
# metric filter parses one token into a custom CloudWatch metric an alarm reads.
#
# The token PREFIX means the line is not pure JSON, so `{ $.metric = … }` JSON
# selectors do NOT match. The emitters write compact (no-space) JSON, so the
# count filters match the exact quoted substring `"metric":"<name>"`. The
# value-bearing operator-key-age line carries the gauge as a trailing
# space-delimited token, extracted via a `[token, json, value]` pattern.
#
# Four failure modes are covered (R11):
#   probe-liveness     — the probe Lambda never runs (no heartbeat → missing data)
#   commit-convergence — a divergence the committer never resolves (dead/never-
#                        starting committer; on-chain tx count stays zero)
#   commit-failure     — a commit pass errors out
#   operator-key-age   — the ADMIN_SECRET_KEY is stale (> threshold days)

locals {
  jwk_metric_namespace = "Obsidion/OidcOracle"
}

# ONE SNS topic, all alarms point at it. The subscription TARGET (an inbox vs a
# Slack/PagerDuty webhook) is a PRECONDITION the team MUST set via
# jwk_alert_endpoint before this notifies anyone — an unsubscribed topic pages
# nobody. We provision the topic unconditionally so alarms have a valid action
# even pre-subscription; the subscription is created only when the var is set.
resource "aws_sns_topic" "jwk_oracle_alerts" {
  name = "${local.name_prefix}-jwk-oracle-alerts"
}

resource "aws_sns_topic_subscription" "jwk_oracle_alerts" {
  count     = var.jwk_alert_endpoint == "" ? 0 : 1
  topic_arn = aws_sns_topic.jwk_oracle_alerts.arn
  # https:// ⇒ a webhook (Slack/PagerDuty); anything else ⇒ an email inbox
  # (recipient must click the AWS confirmation link before delivery starts).
  protocol  = startswith(var.jwk_alert_endpoint, "https://") ? "https" : "email"
  endpoint  = var.jwk_alert_endpoint
}

# probe-liveness ──────────────────────────────────────────────────────────────
# Count probe.heartbeat lines (one per non-sandbox probe run). The alarm treats
# MISSING data as breaching, so a Lambda that never runs (emits nothing) alarms.
resource "aws_cloudwatch_log_metric_filter" "jwk_probe_heartbeat" {
  name           = "${local.name_prefix}-jwk-probe-heartbeat"
  log_group_name = module.email_registry_jwk_probe.log_group_name
  # Quoted-substring match against the compact JSON (not a $.metric selector —
  # the line is `OIDC_PROBE_METRIC {json}`, not pure JSON).
  pattern = "\"\\\"metric\\\":\\\"probe.heartbeat\\\"\""

  metric_transformation {
    name          = "ProbeHeartbeat"
    namespace     = local.jwk_metric_namespace
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "jwk_probe_liveness" {
  alarm_name        = "${local.name_prefix}-jwk-probe-liveness"
  alarm_description = "OIDC oracle probe Lambda emitted no heartbeat — it is not running. Check the EventBridge rule ${aws_cloudwatch_event_rule.jwk_probe.name} and the Lambda's logs."

  namespace   = local.jwk_metric_namespace
  metric_name = aws_cloudwatch_log_metric_filter.jwk_probe_heartbeat.metric_transformation[0].name
  statistic   = "Sum"
  # Probe fires every 5 min; require 3 empty windows (~15 min) before paging so a
  # single skipped run doesn't.
  period             = 300
  evaluation_periods = 3
  threshold          = 1
  comparison_operator = "LessThanThreshold"
  # A never-running probe produces NO datapoints — missing must read as breaching.
  treat_missing_data = "breaching"

  alarm_actions = [aws_sns_topic.jwk_oracle_alerts.arn]
  ok_actions    = [aws_sns_topic.jwk_oracle_alerts.arn]
}

# commit-convergence ──────────────────────────────────────────────────────────
# Count commit.unconverged lines (probe fired a trigger / divergence persists).
# A healthy converged system emits none. Alarm when it persists across K probe
# windows — catches a committer that never starts (C3) or never writes the
# fingerprint (E1), even though the on-chain tx count is zero.
resource "aws_cloudwatch_log_metric_filter" "jwk_commit_unconverged" {
  name           = "${local.name_prefix}-jwk-commit-unconverged"
  log_group_name = module.email_registry_jwk_probe.log_group_name
  pattern        = "\"\\\"metric\\\":\\\"commit.unconverged\\\"\""

  metric_transformation {
    name          = "CommitUnconverged"
    namespace     = local.jwk_metric_namespace
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "jwk_commit_convergence" {
  alarm_name        = "${local.name_prefix}-jwk-commit-convergence"
  alarm_description = "OIDC oracle divergence (intended != committed) has persisted across multiple probe windows — the commit task is not converging. Check the ${module.email_registry_jwk_cron.log_group_name} log group and recent ECS RunTask launches."

  namespace   = local.jwk_metric_namespace
  metric_name = aws_cloudwatch_log_metric_filter.jwk_commit_unconverged.metric_transformation[0].name
  statistic   = "Sum"
  # K = 6 probe windows (~30 min) of sustained divergence. One transient
  # unconverged probe (a commit in flight) is normal; sustained is not.
  period             = 300
  evaluation_periods = 6
  threshold          = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  # No divergence ⇒ no datapoints ⇒ healthy.
  treat_missing_data = "notBreaching"

  alarm_actions = [aws_sns_topic.jwk_oracle_alerts.arn]
  ok_actions    = [aws_sns_topic.jwk_oracle_alerts.arn]
}

# commit-failure ──────────────────────────────────────────────────────────────
# Two filters feed ONE metric so the alarm catches both the structured signal
# (OIDC_COMMIT_METRIC commit.failed) and the cron's legacy free-text
# "JWK sync failed" line — belt-and-braces in case a failure short-circuits
# before the structured emit.
resource "aws_cloudwatch_log_metric_filter" "jwk_commit_failed_metric" {
  name           = "${local.name_prefix}-jwk-commit-failed-metric"
  log_group_name = module.email_registry_jwk_cron.log_group_name
  pattern        = "\"\\\"metric\\\":\\\"commit.failed\\\"\""

  metric_transformation {
    name          = "CommitFailed"
    namespace     = local.jwk_metric_namespace
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_log_metric_filter" "jwk_commit_failed_text" {
  name           = "${local.name_prefix}-jwk-commit-failed-text"
  log_group_name = module.email_registry_jwk_cron.log_group_name
  # Unstructured fallback: the cron's existing "JWK sync failed" error line.
  pattern = "\"JWK sync failed\""

  metric_transformation {
    name          = "CommitFailed"
    namespace     = local.jwk_metric_namespace
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "jwk_commit_failure" {
  alarm_name        = "${local.name_prefix}-jwk-commit-failure"
  alarm_description = "An OIDC oracle commit pass failed (commit.failed / 'JWK sync failed'). Inspect the ${module.email_registry_jwk_cron.log_group_name} log group."

  namespace          = local.jwk_metric_namespace
  metric_name        = "CommitFailed"
  statistic          = "Sum"
  period             = 300
  evaluation_periods = 1
  threshold          = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = [aws_sns_topic.jwk_oracle_alerts.arn]
  ok_actions    = [aws_sns_topic.jwk_oracle_alerts.arn]
}

# operator-key-age ────────────────────────────────────────────────────────────
# Extract the `value` (age in days) from the commit task's operator.key_age_days
# line. The daily safety-net run guarantees emission, so a stale key surfaces
# within a day of crossing the threshold.
resource "aws_cloudwatch_log_metric_filter" "jwk_operator_key_age" {
  name           = "${local.name_prefix}-jwk-operator-key-age"
  log_group_name = module.email_registry_jwk_cron.log_group_name
  # Space-delimited: `OIDC_COMMIT_METRIC {json} <N>` → 3 fields. The JSON body is
  # one field (compact, no internal spaces); $value is the trailing age token.
  # The body glob pins this to the operator.key_age_days line.
  pattern = "[token = \"OIDC_COMMIT_METRIC\", body = \"*operator.key_age_days*\", value]"

  metric_transformation {
    name      = "OperatorKeyAgeDays"
    namespace = local.jwk_metric_namespace
    value     = "$value"
    # No default_value: only publish on a real emit so a quiet day leaves the
    # last reading rather than reporting a false 0.
  }
}

resource "aws_cloudwatch_metric_alarm" "jwk_operator_key_age" {
  alarm_name        = "${local.name_prefix}-jwk-operator-key-age"
  alarm_description = "ADMIN_SECRET_KEY (OIDC oracle operator key) is older than ${var.jwk_operator_key_max_age_days} days. Rotate it (the metric reads the SSM parameter's LastModifiedDate, never the key)."

  namespace   = local.jwk_metric_namespace
  metric_name = aws_cloudwatch_log_metric_filter.jwk_operator_key_age.metric_transformation[0].name
  statistic   = "Maximum"
  # Emitted once per daily safety-net run; a 1-day window with one datapoint.
  period             = 86400
  evaluation_periods = 1
  threshold          = var.jwk_operator_key_max_age_days
  comparison_operator = "GreaterThanThreshold"
  # A missing daily emit is a committer-liveness problem the convergence/failure
  # alarms catch — don't double-page from here.
  treat_missing_data = "notBreaching"

  alarm_actions = [aws_sns_topic.jwk_oracle_alerts.arn]
  ok_actions    = [aws_sns_topic.jwk_oracle_alerts.arn]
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
    MAILGUN_PARAMETER_PATH  = module.secrets["mailgun-deliver"].path_prefix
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

resource "aws_route53_record" "bridge_relayer" {
  zone_id = data.aws_route53_zone.service.zone_id
  name    = "relayer.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.bridge_relayer_cloudfront.distribution_domain
    zone_id                = module.bridge_relayer_cloudfront.hosted_zone_id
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

output "jwk_committed_table_name" {
  description = "DynamoDB table holding the committed jwk_id set + fingerprint + commit lock. Wired into the cron via JWK_COMMITTED_TABLE."
  value       = module.email_registry_jwk_committed.name
}

output "jwk_probe_state_table_name" {
  description = "DynamoDB table holding per-issuer absence counters. Wired into the cron via JWK_PROBE_STATE_TABLE."
  value       = module.email_registry_jwk_probe_state.name
}

output "jwk_probe_log_group" {
  description = "CloudWatch log group for the OIDC oracle probe Lambda. Unit 7 attaches metric-filters to the OIDC_PROBE_METRIC log lines (probe.heartbeat / commit.unconverged / probe.anomaly / probe.failure) here."
  value       = module.email_registry_jwk_probe.log_group_name
}

output "jwk_probe_function_name" {
  description = "OIDC oracle probe Lambda function name. deploy-lambdas-staging.yml rolls code into it; the EventBridge rule jwk-probe fires it every 5 minutes."
  value       = module.email_registry_jwk_probe.function_name
}

output "jwk_oracle_alerts_topic_arn" {
  description = "SNS topic all OIDC oracle alarms publish to. Subscribe a target via jwk_alert_endpoint — an unsubscribed topic pages no one."
  value       = aws_sns_topic.jwk_oracle_alerts.arn
}

output "jwk_oracle_alarm_names" {
  description = "OIDC oracle CloudWatch alarm names (probe-liveness, commit-convergence, commit-failure, operator-key-age). Use for fault-injection verification + dashboards."
  value = [
    aws_cloudwatch_metric_alarm.jwk_probe_liveness.alarm_name,
    aws_cloudwatch_metric_alarm.jwk_commit_convergence.alarm_name,
    aws_cloudwatch_metric_alarm.jwk_commit_failure.alarm_name,
    aws_cloudwatch_metric_alarm.jwk_operator_key_age.alarm_name,
  ]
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
