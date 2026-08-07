# secrets.tf — account-service operator key material for the prod tier:
#   - the domainOwner KMS signing key (BYOK)
#   - SSM SecureStrings seeded out-of-band (Pimlico API key + policy id, L1 wiring)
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
  # Naming: /obsidion/<env>/<service>/<KEY>. The domainOwner is KMS (its ARN is
  # non-secret, wired as a plain task env var from the output); DATABASE_URL is
  # written by rds-bootstrap.sh.
  secrets = {
    # Shared across services (/obsidion/prod/common/<KEY>); the loader merges
    # common with each service's own path (service overrides common).
    common = {
      L1_RPC_URL       = "L1 RPC URL — same endpoint for every service in this tier"
      ADMIN_SECRET_KEY = "Aztec admin account secret key — used by deploy.ts and email-registry-jwk-cron"
      FPC_PASSWORD     = "PasswordFPC fee secret (str<31>) — used by deploy.ts to deploy/fund the PasswordFPC. High-entropy CSPRNG, ≤31 printable-ASCII chars"
    }
    # DEFERRED (2026-07-14): email-registry is not yet wired into the prod
    # tier (see iac/envs/prod/app/email-registry.tf and the runbook's "Re-enabling
    # deferred services" section). Its secret bundle is commented out so no
    # unseeded REPLACE shells are created for a service that won't run.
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
      OXIDE_ACCOUNT_FACTORY    = "Deployed OxideAccountFactory address (every deploying op's initCode target), 0x-prefixed"
      OXIDE_ACCOUNT_L1_RPC_URL = "Paid mainnet L1 RPC endpoint — config.ts reads this OXIDE_ACCOUNT_-prefixed key, not /common/L1_RPC_URL"
      # Pimlico serves the paymaster + bundler. The API key's presence is ALSO the
      # boot-time mode switch — unset, the service demands the self-mode dev keys
      # and refuses to boot on a deployed tier. Spend is capped by the sponsorship
      # policy configured in the Pimlico dashboard. (The domainOwner is a KMS key,
      # not raw — see the module below.)
      OXIDE_ACCOUNT_PIMLICO_API_KEY               = "Pimlico API key (pim_…) — sponsors + bundles every onboarding op"
      OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID = "Pimlico sponsorship policy id (sp_…) — the dashboard-configured spend cap"
      # Keys the rate-limiter counters so client IPs are never stored in the clear. The service
      # refuses to boot without it, and every task must share the SAME value — a per-task secret
      # would make each one count the same client separately. Rotating it resets all counters.
      ACCOUNT_RATE_LIMIT_PEPPER = "Random 32-byte hex (openssl rand -hex 32) — keys rate-limiter counters; identical across tasks"
    }
  }
}

# Prod holds high-value secrets (admin key, Pimlico credential), so the values
# are NEVER managed by Terraform: create_parameters=false means this only
# computes the /obsidion/prod/<service>/* ARN patterns for the task-role IAM
# grant. The seeder + rds-bootstrap.sh create the actual parameters. Extend
# local.secrets as the rest of the tier is built out.
module "secrets" {
  for_each = local.secrets
  source   = "../../../modules/service-secret"

  env               = local.env
  service           = each.key
  keys              = each.value
  create_parameters = false
}

# ── account-service KMS signing key ──────────────────────────────────────────
# account-service (DESIGN.md §3.5) holds one operator signing key, the
# domainOwner, and it lives in KMS here. secp256k1 (ECC_SECG_P256K1 /
# SIGN_VERIFY); the ETH address is derived post-apply with
# iac/scripts/kms-eoa-address.mjs (KMS has no address, Terraform can't keccak).
# The module key policy is account-root only — the ECS task role gets kms:Sign +
# kms:GetPublicKey via aws_iam_role_policy.account_service_kms_sign
# (account-service.tf), or it fails closed.

# domainOwner — signs the EIP-712 NameClaim (signing-only). Non-rotatable root
# key: a leak mints arbitrary names and can't be rotated without redeploying the
# Registry. BYOK so we hold an offline backup and can pre-register the address on
# the Registry before the service runs. Back the imported PEM up offline; import
# with kms-import-material.sh.
module "account_service_domain_owner" {
  source = "../../../modules/kms-signing-key"

  name        = "${local.name_prefix}-account-service-domain-owner"
  description = "account-service domainOwner — signs EIP-712 NameClaim. BYOK secp256k1; import via kms-import-material.sh, then Registry-authorize the derived address."
  byok        = true

  tags = { component = "account-service", role = "domain-owner" }
}
