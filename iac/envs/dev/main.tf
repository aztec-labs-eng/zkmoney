locals {
  env = "dev"

  # Naming, per packages/backend/src/secrets/README.md:
  #   /obsidion/<env>/common/<KEY>     (shared across services, write once)
  #   /obsidion/<env>/<service>/<KEY>  (service-specific)
  # The loader fetches both paths and merges (service overrides common).
  # Each KEY is its own SecureString parameter — granular IAM, native
  # per-key version history, walked via GetParametersByPath at service
  # startup. The `compose` service is the dev-tier compose-time bundle
  # the deploy workflow materializes into .env.dev; every other service
  # is a runtime bundle the backend loader pulls before reading process.env.
  secrets = {
    common = {
      L1_RPC_URL       = "L1 RPC URL — same endpoint for every service in this tier"
      ADMIN_SECRET_KEY = "Aztec admin account secret key — used by deploy.ts, bridge-relayer fee sponsorship, and email-registry-jwk-cron"
      FPC_PASSWORD     = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC, and by the bridge-relayer (follow-up) to pay fees. High-entropy CSPRNG, ≤31 printable-ASCII chars, e.g. openssl rand -base64 24 | tr -d '=+/' | head -c 31"
    }
    compose = {
      NETWORK                      = "L2 network slug: testnet | mainnet | sandbox"
      POSTGRES_PASSWORD            = "Postgres superuser password (compose-time only)"
      EMAIL_REGISTRY_DB_PASSWORD   = "Per-service Postgres role password"
      ENS_GATEWAY_DB_PASSWORD      = "Per-service Postgres role password"
      BRIDGE_RELAYER_DB_PASSWORD   = "Per-service Postgres role password"
      OBSIDION_SECRETS_SOURCE      = "Set to `aws` so loader-aware services fetch from Parameter Store"
      OBSIDION_TIER                = "Set to `dev`"
      AWS_REGION                   = "Set to `eu-west-2`"
      # Mailgun creds for the synchronous send-paylink route. Lives under /compose/ because
      # email-registry HTTP doesn't call loadSecretsIntoEnv() — values must reach docker-compose
      # env interpolation via .env.dev.
      MAILGUN_API_KEY = "Mailgun API key"
      MAILGUN_DOMAIN  = "Mailgun sending domain (e.g. mg.obsidion.xyz)"
      MAILGUN_FROM    = "Mailgun From: header (e.g. Obsidion <postmaster@mg.obsidion.xyz>)"
      # Empty value falls back to email-registry's bundled defaults.
      ALLOWED_PAYLINK_DOMAINS = "Comma-separated paylink domain allowlist for the dev tier (e.g. dev.zk.money,localhost)"
      # Self-reference URL embedded in paylink claim emails + wired into EmailRegistry contract.
      # @obsidion/core default points at the testnet host, so dev sets explicitly.
      EMAIL_REGISTRY_URL = "Public email-registry URL for the dev tier (e.g. https://email.dev.zk.money/email)"
      # Public address-registry URL — points at the dedicated S3+CloudFront below.
      # ContractService.fetchAddressesForRegistry() resolves /latest.json → /<version>.json.
      ADDRESS_REGISTRY_URL = "Public address-registry URL for the dev tier (e.g. https://addresses.dev.zk.money/addresses/latest.json)"
      # OIDC key oracle DynamoDB tables (see the jwk_committed / jwk_probe_state
      # modules below) + the row/lock key. NETWORK_KEY must stay identical to the
      # probe's once Phase 2 lands. Wired into the compose JWK cron via .env.dev.
      NETWORK_KEY           = "Row + commit-lock key for the OIDC oracle DynamoDB stores (e.g. dev-testnet)"
      JWK_COMMITTED_TABLE   = "DynamoDB committed-set table name (output jwk_committed_table_name)"
      JWK_PROBE_STATE_TABLE = "DynamoDB probe-state table name (output jwk_probe_state_table_name)"
    }
    deploy = {
      L1_PRIVATE_KEY       = "L1 EOA private key the deploy script funds gas from"
      DEPLOYER_PRIVATE_KEY = "Aztec contract deployer key"
      # Wired into the email-registry contract at deploy time. deploy.ts:1581
      # throws if either is unset when `oidcKeyRegistry` is in scope.
      GOOGLE_CLIENT_ID = "Google OAuth client ID — wired into the deployed email-registry contract"
      # ADMIN_SECRET_KEY + L1_RPC_URL come from /common/.
      # EMAIL_REGISTRY_URL is read from /compose/ by the deploy workflow (same
      # value used at runtime — no point duplicating).
    }
    bridge-relayer = {
      RELAYER_PRIVATE_KEY = "Bridge relayer L1 EOA private key"
      AZTEC_NODE_URL      = "Aztec node URL the relayer connects to"
      # Shared X-Obsidion-Client bearer; gate lives in the CF Function below, not in the service.
      # To rotate: `aws ssm put-parameter --overwrite ...` then `terraform apply` so the data
      # source re-reads the value and the CF Function republishes with the new SECRET literal.
      RELAYER_CLIENT_SECRET = "Shared bearer token for X-Obsidion-Client — enforced at the CloudFront edge, not by the relayer service"
      # Added 2026-05-28 for oxide v4.3.0 integration. Switches the relayer's TEE signer from a
      # local secp256k1 key to the oxide-published enclave at TEE_ENCLAVE_HTTP_URL; local mode
      # is sandbox-only. See packages/backend/bridge-relayer/src/createRelayerBackend.ts
      # resolveTeeSigner() for the runtime switch logic.
      TEE_BACKEND          = "TEE signer backend: 'local' (sandbox) or 'remote' (testnet/prod)"
      TEE_ENCLAVE_HTTP_URL = "Oxide enclave HTTP endpoint (testnet value: http://54.235.34.228:8080/rpc)"
    }
    fees = {
      # Empty for now. Alpha's FPC refactor (commit 0eb2285e2) folded App Attest
      # + Quote + ObsidionFPC into the sponsor-zk on-chain flow, so the fees
      # service no longer needs OBSIDION_FPC_OPERATOR_KEY or APP_ATTEST_SIGNING_KEY.
      # Kept as a service bundle so the secrets loader still has a path to walk
      # when a runtime value gets added back.
    }
    email-registry-jwk = {
      # ADMIN_SECRET_KEY comes from /common/. Service-specific values would
      # land here if any get added later.
    }
    ens-gateway = {
      GATEWAY_SIGNER_PRIVATE_KEY = "ENS CCIP-Read response signer"
      # Written by deploy-ens-dev after resolver deploy; "REPLACE" sentinel = no resolver yet.
      RESOLVER_ADDRESS = "L1 OffchainResolver contract address (0x-prefixed, 42 chars)"
      # L2 rollup id the tag resolver uses to scope tag lookups (e.g. testnet rollup id).
      # Empty string disables tag scoping; production should set explicitly.
      ROLLUP_ID = "L2 rollup id used by the tag resolver"
      # Feature flag string `true` / `false`. Gates the App Attest middleware on
      # registerTag / updateTag / attestKey routes — production sets `true`.
      APP_ATTEST_ENABLED = "Enable App Attest middleware on tag-mutating routes (true|false)"
      # Feature flag string `true` / `false`. When `true`, skips App Attest signature
      # verification, Schnorr signature verification, and rate limiting — for dev
      # tier convenience. Production sets `false` (or leaves unset).
      IS_TEST_MODE = "Skip attest/Schnorr/rate-limit checks (true|false)"
    }
  }

  # Subdomain → { origin_id, port } for five public services; relayer is shared-secret-gated.
  # The address-registry is served by its own S3+CloudFront distribution below.
  cf_routes = {
    email   = { origin_id = "email-registry", port = 5010 }
    paylink = { origin_id = "paylink-storage", port = 5020 }
    ens     = { origin_id = "ens-gateway", port = 5030 }
    fees    = { origin_id = "fees", port = 5040 }
    relayer = { origin_id = "bridge-relayer", port = 3457 }
  }
}

module "secrets" {
  for_each = local.secrets
  source   = "../../modules/service-secret"

  env     = local.env
  service = each.key
  keys    = each.value
}

# ─── CloudWatch log groups for compose services ──────────────────────────────
# Each container's stdout/stderr ships here via the docker `awslogs` logging
# driver (configured in iac/backend-compose/docker-compose.cloudwatch.yml,
# applied on the dev host only). Team members read via the AWS console without
# needing SSM session access to the box.
#
# Group naming: /obsidion/<env>/<service>. Same convention staging ECS tasks
# follow, so muscle memory carries over.
#
# Retention: 30 days is the dev-tier default. Bump for services with
# investigation-worthy state; lower for noisy ones.
locals {
  compose_log_services = [
    "postgres",
    "email-registry",
    "email-registry-jwk-cron",
    "ens-gateway",
    "paylink-storage",
    "fees",
    "bridge-relayer",
  ]
}

resource "aws_cloudwatch_log_group" "compose" {
  for_each          = toset(local.compose_log_services)
  name              = "/obsidion/${local.env}/${each.key}"
  retention_in_days = 30

  tags = {
    env     = local.env
    service = each.key
  }
}

# The compose-on-VM host. Provisioned in-tree so a fresh `terraform apply`
# brings up the full dev tier without an externally-provisioned EC2.
module "dev_host" {
  source = "../../modules/dev-host"

  name_prefix      = "obsidion-dev"
  aws_region       = var.aws_region
  instance_type    = var.dev_host_instance_type
  root_volume_size = var.dev_host_root_volume_size
  data_volume_size = var.dev_host_data_volume_size

  contracts_artifacts_bucket_arn = aws_s3_bucket.contracts_artifacts.arn
}

# ─── Contracts artifact cache ────────────────────────────────────────────────
# Private S3 bucket holding content-addressed tarballs of compiled Noir
# artifacts. The deploy-backend-dev workflow's prepare-contracts job hashes
# every .nr + Nargo.toml under packages/contracts/contracts and uploads
# artifacts/<sha>.tar.gz on miss; every backend deploy fetches by that hash.
# Lets the EC2 host skip nargo entirely — saves ~10 min per deploy on a
# cache hit.

resource "aws_s3_bucket" "contracts_artifacts" {
  bucket = var.contracts_artifacts_bucket_name
  tags = {
    env       = "dev"
    project   = "obsidion-wallet"
    managedBy = "terraform"
    purpose   = "contracts-artifacts-cache"
  }
}

resource "aws_s3_bucket_public_access_block" "contracts_artifacts" {
  bucket                  = aws_s3_bucket.contracts_artifacts.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "contracts_artifacts" {
  bucket = aws_s3_bucket.contracts_artifacts.id

  rule {
    id     = "expire-old-tarballs"
    status = "Enabled"
    filter { prefix = "artifacts/" }
    expiration { days = 90 }
  }
}

output "contracts_artifacts_bucket_name" {
  description = "S3 bucket holding the contracts artifact cache. Paste into the GH Actions `dev` environment variable OBSIDION_CONTRACTS_ARTIFACTS_BUCKET."
  value       = aws_s3_bucket.contracts_artifacts.id
}

# Inline policy: the OIDC role for dev needs SSM SendCommand on the
# compose host plus read on the dev secret prefix.
data "aws_iam_policy_document" "dev_deploy" {
  statement {
    actions = [
      "ssm:SendCommand",
      "ssm:GetCommandInvocation",
      "ssm:ListCommandInvocations",
    ]
    resources = [
      "arn:aws:ec2:${var.aws_region}:*:instance/${module.dev_host.instance_id}",
      "arn:aws:ssm:${var.aws_region}::document/AWS-RunShellScript",
      "arn:aws:ssm:${var.aws_region}:*:*",
    ]
  }

  statement {
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:DescribeParameters",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter/obsidion/dev/*"]
  }

  # Narrow PutParameter: deploy-ens-dev writes the on-chain resolver address
  # back to SSM after deploy-sepolia.ts emits it. Scoped to the single key
  # so the OIDC role can't accidentally overwrite any other secret value
  # (writes should be tighter than reads).
  statement {
    actions   = ["ssm:PutParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter/obsidion/dev/ens-gateway/RESOLVER_ADDRESS"]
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

  # address-registry write + CloudFront invalidation. Used by the
  # deploy-contracts-dev workflow to upload addresses/<version>.json +
  # addresses/latest.json and invalidate the pointer at the edge.
  statement {
    actions   = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
    resources = [module.address_registry.bucket_arn, "${module.address_registry.bucket_arn}/*"]
  }

  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::*:distribution/${module.address_registry.distribution_id}"]
  }

  # Contracts artifact cache. deploy-backend-dev's prepare-contracts job
  # uses head-object/get-object to check + download, put-object to upload
  # on cache miss. list-bucket isn't required for the head probe but is
  # included for parity with the address-registry statement above (and so
  # `aws s3 ls` works for diagnostics).
  statement {
    actions   = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
    resources = [aws_s3_bucket.contracts_artifacts.arn, "${aws_s3_bucket.contracts_artifacts.arn}/*"]
  }
}

module "oidc" {
  source = "../../modules/github-oidc-role"

  env  = local.env
  repo = var.github_repo
  # Trust scoped to the `dev` GitHub environment. Branch eligibility is
  # controlled by the environment's deployment branch policy in repo
  # Settings, Environments, dev (not in IaC).
  allowed_refs               = ["environment:dev"]
  create_oidc_provider       = var.oidc_provider_arn == null
  existing_oidc_provider_arn = var.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.dev_deploy.json
}

output "oidc_role_arn" {
  description = "Paste this into GitHub Actions secret AWS_DEPLOY_ROLE_DEV."
  value       = module.oidc.role_arn
}

output "dev_instance_id" {
  description = "Paste this into the GitHub Actions variable DEV_INSTANCE_ID."
  value       = module.dev_host.instance_id
}

output "dev_public_ip" {
  description = "EIP attached to the dev host. Use as the CloudFront origin domain (PR 10)."
  value       = module.dev_host.public_ip
}

output "dev_data_volume_id" {
  description = "Persistent EBS volume ID for the dev host's /mnt/data mount. Survives instance replacement; snapshot before any destructive operation."
  value       = module.dev_host.data_volume_id
}

output "secret_path_prefixes" {
  description = "Map of service to SSM path prefix containing all of that service's parameters."
  value       = { for k, m in module.secrets : k => m.path_prefix }
}

# ─── Edge: ACM cert (us-east-1) + CloudFront + Route 53 ─────────────────────
# Single CloudFront distribution fronts six public services via a CF Function that
# dispatches on Host (runtime 2.0+ updateRequestOrigin). ACM cert must live in us-east-1.
# Inlined rather than reusing iac/modules/cloudfront-origin/ — that module is one-origin shaped.

# Look up the dev hosted zone by name. The zone is created out-of-band
# (Phase 0 in the README) but its ID isn't passed in — we discover it at
# plan time so the operator only ever supplies the domain.
data "aws_route53_zone" "dev" {
  name = var.dev_zone
}

# Stable DNS handle on the EIP. CloudFront origins must resolve via DNS
# (an IP literal isn't accepted as origin domain), and a Terraform-managed
# A record keeps the origin domain stable across instance recreation.
resource "aws_route53_record" "dev_host" {
  zone_id = data.aws_route53_zone.dev.zone_id
  name    = "host.${var.dev_zone}"
  type    = "A"
  ttl     = 300
  records = [module.dev_host.public_ip]
}

# Wildcard cert in us-east-1, DNS-validated against the dev zone.
resource "aws_acm_certificate" "edge" {
  provider          = aws.us_east_1
  domain_name       = "*.${var.dev_zone}"
  validation_method = "DNS"

  lifecycle { create_before_destroy = true }
}

# DNS validation records for the cert. The wildcard yields a single
# validation option, but the for_each pattern handles the multi-name case
# safely if `subject_alternative_names` ever gets added.
resource "aws_route53_record" "edge_validation" {
  for_each = {
    for dvo in aws_acm_certificate.edge.domain_validation_options :
    dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  zone_id         = data.aws_route53_zone.dev.zone_id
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

# Live read of the relayer's shared-secret header value. Baked into the
# `relayer_auth` CF Function source on every apply, so manual rotations
# via `aws ssm put-parameter --overwrite` propagate to the edge on the
# next `terraform apply` without touching this file. depends_on ensures
# the parameter exists on first apply (the module.secrets module creates
# it with the standard "REPLACE" placeholder + ignore_changes lifecycle).
#
# ─── Operator rotation runbook ─────────────────────────────────────────────
#
# RELAYER_CLIENT_SECRET is a shared bearer; rotating it requires updating
# every caller in sync. There is no zero-downtime path today (the CF
# Function holds a single literal). Plan a 5-10 minute maintenance window.
#
#   1. Mint a new value (32+ bytes of random):
#        new=$(openssl rand -hex 32)
#
#   2. Update the SSM parameter:
#        aws ssm put-parameter --overwrite --region eu-west-2 \
#          --name /obsidion/dev/bridge-relayer/RELAYER_CLIENT_SECRET \
#          --type SecureString --value "$new"
#
#   3. Run `terraform apply` from iac/envs/dev/ — the data source re-reads
#      and CloudFront republishes the function with the new literal.
#      Propagation to all edge POPs takes 1-2 minutes.
#
#   4. Update every client that holds the secret BEFORE the new literal
#      goes live (or rapidly after, accepting brief 401s):
#        - Mobile builds: EXPO_PUBLIC_RELAYER_CLIENT_SECRET in .env, rebuild
#        - Web bench / any scripted callers
#
# If you need true zero-downtime rotation later: the CF Function would
# need to accept either of two valid secrets during a transition window
# (`SECRET_PRIMARY` + `SECRET_SECONDARY`), driven by two SSM parameters.
# Out of scope until rotation cadence matters.
data "aws_ssm_parameter" "relayer_client_secret" {
  name       = "/obsidion/${local.env}/bridge-relayer/RELAYER_CLIENT_SECRET"
  depends_on = [module.secrets]
}

# Relayer subdomain auth gate. `cf.updateRequestOrigin` doesn't actually swap
# CloudFront's chosen origin connection for custom HTTP origins on the same
# domain — confirmed empirically on 2026-05-19 — so we couldn't multiplex
# six services through one distribution + a routing function. Instead we use
# one distribution per service (below) and keep only this small viewer-request
# function for the relayer's shared-secret header check, attached to the
# relayer distribution alone.
resource "aws_cloudfront_function" "relayer_auth" {
  name    = "obsidion-dev-relayer-auth"
  runtime = "cloudfront-js-2.0"
  comment = "Gate relayer.<dev_zone> on X-Obsidion-Client shared secret"
  publish = true
  # GET /health is allowlisted so blackbox monitoring + the CloudFront
  # origin health check (if ever enabled) can probe the relayer without
  # holding the shared secret. All other paths require the X-Obsidion-Client
  # header. GET-only — POST /health would still be rejected, blocking the
  # obvious "send junk to /health" abuse vector.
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

# One CloudFront distribution per public service. All point at the same
# EIP-bound host on different ports (the dev tier's compose-on-VM shape).
# http-only on the origin side — CloudFront-to-origin runs over the public
# internet to the EIP; TLS is at the edge for the viewer. Cache disabled
# (TTL=0) because backend responses are mutable.
module "service_edge" {
  source   = "../../modules/cloudfront-origin"
  for_each = local.cf_routes

  name                   = "obsidion-dev-${each.key}"
  comment                = "obsidion-dev edge for ${each.key} (port ${each.value.port})"
  origin_domain_name     = aws_route53_record.dev_host.fqdn
  origin_protocol_policy = "http-only"
  origin_http_port       = each.value.port
  aliases                = ["${each.key}.${var.dev_zone}"]
  acm_certificate_arn    = aws_acm_certificate_validation.edge.certificate_arn

  cache_ttl       = { min = 0, default = 0, max = 0 }
  forward_headers = ["Host", "Authorization", "Origin", "X-Obsidion-Client"]

  # Only the relayer distribution carries the shared-secret auth gate.
  viewer_request_function_arn = each.key == "relayer" ? aws_cloudfront_function.relayer_auth.arn : null

  tags = {
    env       = "dev"
    project   = "obsidion-wallet"
    managedBy = "terraform"
    subdomain = each.key
  }
}

resource "aws_route53_record" "service_alias" {
  for_each = local.cf_routes

  zone_id = data.aws_route53_zone.dev.zone_id
  name    = "${each.key}.${var.dev_zone}"
  type    = "A"

  alias {
    name                   = module.service_edge[each.key].distribution_domain
    zone_id                = module.service_edge[each.key].hosted_zone_id
    evaluate_target_health = false
  }
}

output "service_edge_distribution_ids" {
  description = "Map of subdomain → CloudFront distribution ID for invalidations / metrics."
  value       = { for k, m in module.service_edge : k => m.distribution_id }
}

# ─── Address registry ───────────────────────────────────────────────────────
# Dedicated S3+CloudFront for the contract address registry, written by
# deploy-contracts-dev. Aliased at `addresses.<dev_zone>` under the wildcard cert.

module "address_registry" {
  source = "../../modules/address-registry"

  bucket_name         = var.address_registry_bucket_name
  aliases             = ["addresses.${var.dev_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn

  tags = {
    env       = "dev"
    project   = "obsidion-wallet"
    managedBy = "terraform"
    purpose   = "address-registry"
  }
}

resource "aws_route53_record" "address_registry" {
  zone_id = data.aws_route53_zone.dev.zone_id
  name    = "addresses.${var.dev_zone}"
  type    = "A"

  alias {
    name                   = module.address_registry.distribution_domain
    zone_id                = "Z2FDTNDATAQYW2"
    evaluate_target_health = false
  }
}

output "address_registry_bucket_name" {
  description = "S3 bucket backing the dedicated dev address registry. Paste into the GH Actions `dev` environment variable OBSIDION_REGISTRY_BUCKET."
  value       = module.address_registry.bucket_id
}

output "address_registry_distribution_id" {
  description = "CloudFront distribution ID for the dev registry. The deploy-contracts-dev workflow invalidates `/addresses/latest.json` against this."
  value       = module.address_registry.distribution_id
}

output "address_registry_distribution_domain" {
  description = "Public CDN domain for the dev registry (e.g. dxxxxx.cloudfront.net). The `addresses.<dev_zone>` alias points here."
  value       = module.address_registry.distribution_domain
}

# ─── OIDC key oracle stores (DynamoDB) ───────────────────────────────────────
# Two IAM-separated tables (R14), per-env name_prefix so dev never shares rows /
# the commit lock with staging. The JWK cron runs as a docker-compose container
# on the dev host, so it reaches DynamoDB via the dev-host instance role (below)
# and reads the table names + NETWORK_KEY from compose env (materialized into
# .env.dev from the `compose` secret bundle).
#
# committed = post-confirm mirror of the on-chain set + fingerprint + the commit
# lock item (TTL purges a crashed holder's lock). probe-state = per-issuer
# absence counters. In Phase 1 the commit task reads/writes both.

module "jwk_committed" {
  source = "../../modules/dynamodb-kv-table"

  name          = "obsidion-dev-jwk-committed"
  partition_key = "pk"
  # Commit lock item carries an epoch-seconds `ttl`; TTL GCs a crashed holder's lock.
  ttl_attribute = "ttl"

  point_in_time_recovery = false
  deletion_protection    = false
}

module "jwk_probe_state" {
  source = "../../modules/dynamodb-kv-table"

  name          = "obsidion-dev-jwk-probe-state"
  partition_key = "pk"

  point_in_time_recovery = false
  deletion_protection    = false
}

# Dev host's instance role gets RW on both tables — the compose-hosted JWK cron
# runs under this role. Phase 1: the commit task writes probe-state too.
data "aws_iam_policy_document" "jwk_cron_ddb" {
  statement {
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:Query",
    ]
    resources = [
      module.jwk_committed.arn,
      module.jwk_probe_state.arn,
    ]
  }
}

resource "aws_iam_role_policy" "jwk_cron_ddb" {
  name   = "obsidion-dev-host-jwk-ddb"
  role   = module.dev_host.iam_role_name
  policy = data.aws_iam_policy_document.jwk_cron_ddb.json
}

output "jwk_committed_table_name" {
  description = "DynamoDB table holding the committed jwk_id set + fingerprint + commit lock. Set as JWK_COMMITTED_TABLE in the dev compose env."
  value       = module.jwk_committed.name
}

output "jwk_probe_state_table_name" {
  description = "DynamoDB table holding per-issuer absence counters. Set as JWK_PROBE_STATE_TABLE in the dev compose env."
  value       = module.jwk_probe_state.name
}

# ─── OIDC oracle probe — dev tier (no scheduled Lambda) ──────────────────────
# The dev tier has NO ECS cluster: both the commit task and (by extension) the
# probe run as docker-compose containers on the single dev-host VM. A scheduled
# probe Lambda would have no `ecs:RunTask` target here, so we deliberately DO
# NOT deploy one in dev (staging is the real probe target — see
# iac/envs/staging/main.tf module.email_registry_jwk_probe).
#
# Dev exercises the probe LOGIC via the compose path: the same SDK-free handler
# (packages/backend/email-registry/src/probe/handler.ts) runs on the dev host
# under the dev-host instance role, which already holds RW on both DynamoDB
# tables (aws_iam_role_policy.jwk_cron_ddb above). The probe-state RW + committed
# read it needs are a subset of that grant, and triggering a "commit" in dev is
# a local compose action, not ecs:RunTask — so no extra IAM, no Lambda, no
# EventBridge rule is required for the dev tier. NETWORK_KEY + table names reach
# the compose containers via .env.dev (the `compose` secret bundle above).
#
# OIDC oracle alerting (Unit 7) targets STAGING only — see
# iac/envs/staging/main.tf (SNS topic + the four aws_cloudwatch_metric_alarm
# resources). Dev has no scheduled probe Lambda to emit a heartbeat and no ECS
# RunTask path, so the probe-liveness / commit-convergence alarms have nothing
# to watch here; the operator-key-age + commit-failure signals are emitted by
# the compose cron's structured log lines but are inspected locally rather than
# alarmed. No dev SNS topic / metric filters / alarms are provisioned.
