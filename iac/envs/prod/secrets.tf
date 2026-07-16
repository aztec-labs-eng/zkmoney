# secrets.tf — account-service operator key material for the prod tier:
#   - KMS signing keys (domainOwner BYOK, paymaster-signer AWS-generated)
#   - SSM SecureString shells seeded out-of-band (the bundler raw key)
# Also holds the shared tier locals (env, name_prefix) used across the root.

locals {
  env         = "prod"
  name_prefix = "obsidion-${local.env}"

  # Expected SSM SecureString keys per service (documentation + IAM scoping).
  # Terraform does NOT create these — module.secrets is create_parameters=false
  # for prod (below), so no value ever enters TF state. The seeder
  # (iac/scripts/seed-prod-secrets.sh) and rds-bootstrap.sh create every
  # parameter out-of-band; the task role reads them at runtime by path. This map
  # doubles as the expected-key manifest cross-checked by validate-secrets.sh.
  # Naming: /obsidion/<env>/<service>/<KEY>. domainOwner + paymaster-signer are
  # KMS (their ARNs are non-secret, wired as plain task env vars from the
  # outputs); DATABASE_URL is written by rds-bootstrap.sh.
  secrets = {
    # Shared across services (/obsidion/prod/common/<KEY>); the loader merges
    # common with each service's own path (service overrides common).
    common = {
      L1_RPC_URL       = "L1 RPC URL — same endpoint for every service in this tier"
      ADMIN_SECRET_KEY = "Aztec admin account secret key — used by deploy.ts and email-registry-jwk-cron"
      FPC_PASSWORD     = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC. High-entropy CSPRNG, ≤31 printable-ASCII chars"
    }
    # DEFERRED (2026-07-14): fees + email-registry are not part of the initial
    # prod launch (see iac/envs/prod/{fees,email-registry}.tf and the runbook's
    # "Re-enabling deferred services" section). Their secret bundles are commented
    # out so no unseeded REPLACE shells are created for services that won't run.
    # fees has no service-specific secrets — it reads /common/. ADDRESS_REGISTRY_URL
    # is a plain task env var (fees.tf), not a secret. The empty bundle still yields
    # the path ARNs the task role scopes to.
    # fees = {}
    # email-registry = {
    #   # DATABASE_URL is patched in post-bootstrap by rds-bootstrap.sh (placeholder
    #   # until then); the JWK cron reads it from this same bundle.
    #   DATABASE_URL            = "Patched in post-bootstrap by rds-bootstrap.sh; placeholder pre-bootstrap"
    #   ALLOWED_PAYLINK_DOMAINS = "Comma-separated paylink domain allowlist for the prod tier (e.g. zk.money)"
    #   EMAIL_REGISTRY_URL      = "Public email-registry URL for the prod tier (e.g. https://email-registry.zk.money/email)"
    # }
    account-service = {
      # Deployment-specific L1 wiring — operator-seeded, rotatable without a TF apply.
      OXIDE_ACCOUNT_REGISTRY   = "Deployed Registry address (EIP-712 verifyingContract for NameClaim), 0x-prefixed"
      OXIDE_ACCOUNT_FACTORY    = "Deployed OxideAccountFactory address, 0x-prefixed"
      OXIDE_ACCOUNT_PAYMASTER  = "Deployed OxidePaymaster address, 0x-prefixed"
      OXIDE_ACCOUNT_L1_RPC_URL = "Paid mainnet L1 RPC endpoint — config.ts reads this OXIDE_ACCOUNT_-prefixed key, not /common/L1_RPC_URL"
      # The bundler is the one operator role kept as a raw hot key: it broadcasts
      # handleOps and serializes an in-process nonce (singleton), a poor fit for
      # KMS. ALLOW_RAW_KEYS=true permits it outside IS_TEST_MODE; must be allowlisted
      # on OxidePaymaster and funded with L1 gas. (domainOwner + paymaster-signer are
      # KMS keys, not raw — see the modules below.)
      OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY = "bundler L1 EOA secp256k1 private key — pays handleOps gas; must be allowlisted on OxidePaymaster."
    }
  }
}

# Prod holds funded / high-value keys (bundler EOA, admin key), so the values
# are NEVER managed by Terraform: create_parameters=false means this only
# computes the /obsidion/prod/<service>/* ARN patterns for the task-role IAM
# grant. The seeder + rds-bootstrap.sh create the actual parameters. Extend
# local.secrets as the rest of the tier is built out.
module "secrets" {
  for_each = local.secrets
  source   = "../../modules/service-secret"

  env               = local.env
  service           = each.key
  keys              = each.value
  create_parameters = false
}

# ── account-service KMS signing keys ─────────────────────────────────────────
# The seed of the real prod tier. account-service (DESIGN.md §3.5) has three
# operator roles; the two signing-only ones live in KMS here. The bundler EOA
# broadcasts handleOps and manages an in-process nonce on the hot path, so it
# stays a raw hot key in SSM (ALLOW_RAW_KEYS) rather than KMS — it lands with the
# ECS service when the full tier is built out. Both keys are secp256k1
# (ECC_SECG_P256K1 / SIGN_VERIFY); the ETH address is derived post-apply with
# iac/scripts/kms-eoa-address.mjs (KMS has no address, Terraform can't keccak).
# The module key policy is account-root only — grant the ECS task role kms:Sign
# + kms:GetPublicKey out-of-band when the service lands, or it fails closed.

# domainOwner — signs the EIP-712 NameClaim (signing-only). Non-rotatable root
# key: a leak mints arbitrary names and can't be rotated without redeploying the
# Registry. BYOK so we hold an offline backup and can pre-register the address on
# the Registry before the service runs. Back the imported PEM up offline; import
# with kms-import-material.sh.
module "account_service_domain_owner" {
  source = "../../modules/kms-signing-key"

  name        = "${local.name_prefix}-account-service-domain-owner"
  description = "account-service domainOwner — signs EIP-712 NameClaim. BYOK secp256k1; import via kms-import-material.sh, then Registry-authorize the derived address."
  byok        = true

  tags = { component = "account-service", role = "domain-owner" }
}

# paymaster signer — signs the EIP-191 OxidePaymaster sponsorship (signing-only).
# Rotatable via OxidePaymaster.setSigner, so no offline backup is worth the
# extractability trade-off: AWS-generated (non-extractable, never leaves the
# HSM). Derive its address post-apply and setSigner(addr).
module "account_service_paymaster_signer" {
  source = "../../modules/kms-signing-key"

  name        = "${local.name_prefix}-account-service-paymaster-signer"
  description = "account-service paymaster signer — signs EIP-191 OxidePaymaster sponsorship. AWS-generated secp256k1 (non-extractable); rotatable via OxidePaymaster.setSigner."
  byok        = false

  tags = { component = "account-service", role = "paymaster-signer" }
}
