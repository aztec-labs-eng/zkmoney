# backend-tier inputs. Values the two tiers set differently are required (no
# default) so each root states its shape explicitly; values they agree on are
# fixed here and never reach the roots.

variable "env" {
  description = "Tier name (staging | prod). Drives name_prefix, SSM paths, and OBSIDION_TIER."
  type        = string
}

variable "aws_region" {
  description = "Primary region — exposed to services as AWS_REGION."
  type        = string
}

variable "azs" {
  description = "Two AZs to spread VPC subnets across."
  type        = list(string)
}

variable "service_domain_zone" {
  description = "Hosted-zone apex where service DNS records live. The zone is provisioned out-of-band; its ID is discovered via data source. Also the wildcard-cert SAN."
  type        = string
}

variable "service_domain_suffix" {
  description = "Hostname suffix for ALB-routed services (<name>.<suffix>). Equal to service_domain_zone unless records sit in a parent zone."
  type        = string
}

variable "publish_dns" {
  description = "Create the public <service>.<zone> A-alias records. Set false only for a pre-launch bring-up that must not have publicly-discoverable endpoints (services still stand up on their *.cloudfront.net domains). The wildcard ACM cert is issued regardless (visible in CT logs)."
  type        = bool
  default     = true
}

# ─── Foundation shape ────────────────────────────────────────────────────────

variable "single_nat_gateway" {
  description = "True = one NAT gateway (cheaper, single point of failure — staging). False = one per AZ (prod)."
  type        = bool
}

variable "db_multi_az" {
  description = "RDS synchronous standby in the second AZ (prod)."
  type        = bool
}

variable "db_instance_class" {
  description = "RDS instance class."
  type        = string
}

variable "ecs_enable_fargate_spot" {
  description = "Allow FARGATE_SPOT capacity in the cluster. null = core-backend module default (true). Prod pins on-demand with false."
  type        = bool
  default     = null
}

variable "alb_idle_timeout_seconds" {
  description = "ALB idle timeout. null = core-backend module default (60). Prod raises it for long account-service onboarding/proving requests; keep >= CloudFront origin_read_timeout."
  type        = number
  default     = null
}

variable "create_buildcache_repo" {
  description = "Create the MUTABLE <prefix>-buildcache ECR repo for buildx registry cache (staging CI builds)."
  type        = bool
}

# ─── Edge / origin lockdown ──────────────────────────────────────────────────

variable "origin_verify_enabled" {
  description = "Inject a shared x-origin-verify secret on every CloudFront origin request and require it in each service's ALB listener rule. The CloudFront-origin prefix list only proves traffic came from *some* CloudFront distribution — this proves it came through *ours*."
  type        = bool
}

variable "waf_description" {
  description = "CloudFront WAF ACL description. Per-root only because the live tiers already carry different strings and WAFv2 updates on description change; unify at will. No parentheses — WAFv2 validates description against a charset that excludes them."
  type        = string
}

# ─── Secrets ─────────────────────────────────────────────────────────────────

# ─── L2 network ──────────────────────────────────────────────────────────────

variable "l2_network" {
  description = "Aztec network the tier's services point at (testnet | mainnet) — exposed as NETWORK."
  type        = string
}

# ─── Address registry ────────────────────────────────────────────────────────

variable "address_registry_bucket_name" {
  description = "Globally-unique S3 bucket name for the contract address registry."
  type        = string
}

# ─── oidc-jwk-cron ───────────────────────────────────────────────────────────

variable "enable_oidc_jwk_cron" {
  description = "Stand up the OidcKeyRegistry JWK sync cron (+ its secret bundle)."
  type        = bool
}

variable "oidc_jwk_cron_image_tag" {
  description = "Container tag for the oidc-jwk-cron image. Bootstrap-only once track_deployed_image is on."
  type        = string
  default     = "latest"
}

# ─── account-service ─────────────────────────────────────────────────────────

variable "account_service_image_tag" {
  description = "Container tag for account-service. CI sets this to the commit SHA; used on bring-up while track_deployed_image is false."
  type        = string
}

variable "oidc_jwk_cron_track_deployed_image" {
  description = "Reuse the live task-def image (true, steady state — CI roll jobs own the image) vs pin oidc_jwk_cron_image_tag (false). A cold bring-up MUST use false for the first apply — the track data source errors when the task-def family doesn't exist yet."
  type        = bool
}

variable "account_service_track_deployed_image" {
  description = "Reuse the live task-def image (true, steady state — CI roll jobs own the image) vs pin account_service_image_tag (false). A cold bring-up MUST use false for the first apply — the track data source errors when the task-def family doesn't exist yet."
  type        = bool
}

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES. Full a1 gasless path is \"domain,paymaster,bundler\"; \"domain\" for a phased first deploy; adding \"xauth\" enables browser onboarding and declares the OXIDE_ACCOUNT_X_CLIENT_{ID,SECRET} secret shells — seed them in the same window or the pre-roll validate gate blocks every deploy."
  type        = string
}

variable "account_service_chain_id" {
  description = "OXIDE_ACCOUNT_CHAIN_ID (11155111 = Sepolia, 1 = mainnet). Unset in the service, config.ts defaults to 31337 — which would also bypass auth."
  type        = string
}

variable "account_service_ens_domain" {
  description = "Wire ENS domain for the x-session name binding (/domain/sign only signs claims for namehash(<handle>.<this domain>)). Fixed per network, like the chain id. null = the tier serves no browser onboarding: the OXIDE_ACCOUNT_{ACCEPTED_CREDENTIALS,X_REDIRECT_URI,ENS_DOMAIN} env trio is omitted and the CloudFront edge doesn't forward the x-obsidion-session header trio."
  type        = string
  default     = null
}

variable "account_service_x_redirect_uri" {
  description = "Where X returns the user after consent — must match the X app registration byte-for-byte. Public by nature (rides in the authorize URL; served unauthenticated by GET /xauth/info), so a tfvar rather than an SSM secret. Only read when account_service_ens_domain is set."
  type        = string
  default     = null
}

variable "account_service_x_min_account_age_days" {
  description = "OXIDE_ACCOUNT_X_MIN_ACCOUNT_AGE_DAYS — the age floor /xauth/session enforces on the X account behind a session (the price on the Sybil anchor). \"0\" disables the check outright, including its fail-closed refusal of an account whose created_at is unreadable. Only read when account_service_ens_domain is set."
  type        = string
}

variable "account_service_test_mode" {
  description = "Run account-service with IS_TEST_MODE + ALLOW_TEST_MODE: the credential gate (X session / App Attest) becomes a pass-through and rate limits switch off, so any caller can claim any free tag — sandbox-parity onboarding for test tiers. A full auth bypass on a funded paymaster; refused on prod (validated here AND pinned false in environment.tf)."
  type        = bool
  default     = false

  validation {
    condition     = !(var.account_service_test_mode && var.env == "prod")
    error_message = "account_service_test_mode is forbidden on prod — it disables the credential gate and rate limits on a funded paymaster."
  }
}

variable "account_service_origin_read_timeout" {
  description = "CloudFront origin read timeout for the account-service edge. null = cloudfront-origin module default (30). Prod raises it for long onboarding/proving requests (120 = the current per-origin quota; AWS max 180 by request)."
  type        = number
  default     = null
}

variable "domain_owner_key_mode" {
  description = "How account-service holds its one operator signing key (the domainOwner). \"kms\": an AWS-managed secp256k1 KMS key is created here, its ARN wired as OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN with a kms:Sign task-role grant. \"raw\": the key is a raw SSM SecureString (OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY) and ALLOW_RAW_KEYS=true lets config.ts accept it outside IS_TEST_MODE. Raw is non-rotatable if leaked — treat it as a root key; prefer kms."
  type        = string

  validation {
    condition     = contains(["kms", "raw"], var.domain_owner_key_mode)
    error_message = "domain_owner_key_mode must be \"kms\" or \"raw\"."
  }
}

# ─── zkmoney-api ─────────────────────────────────────────────────────────────

variable "enable_zkmoney_api" {
  description = "Stand up the zkmoney-api analytics ingest service (+ its secret bundle)."
  type        = bool
}

variable "zkmoney_api_image_tag" {
  description = "Container tag for zkmoney-api. CI sets this to the commit SHA; used on bring-up while track_deployed_image is false."
  type        = string
  default     = "latest"
}

variable "zkmoney_api_track_deployed_image" {
  description = "Reuse the live task-def image (true) or pin zkmoney_api_image_tag (false). Bring up a brand-new family with false, then flip to true so CI roll jobs own the image."
  type        = bool
  default     = false
}

# ─── web wallet ──────────────────────────────────────────────────────────────

variable "enable_web_wallet" {
  description = "Stand up the web-wallet host (S3 + CloudFront + generic /svc proxy Lambda)."
  type        = bool
}

variable "enable_web_wallet_previews" {
  description = "Serve per-PR wallet previews at wallet-pr-<n>.<zone> via one shared wildcard CloudFront distribution. Staging-only by intent — a preview host serves unreviewed PR bundles."
  type        = bool
  default     = false
}

variable "web_wallet_proxy_lambda_zip_path" {
  description = "Pre-built svc-proxy Lambda zip (stub-zip-friendly — the publish script's update-function-code owns the real code post-bring-up)."
  type        = string
  default     = null
}

# ─── config service ──────────────────────────────────────────────────────────

variable "enable_config_service" {
  description = "Stand up the config-service static profile store (S3 + CloudFront)."
  type        = bool
}

variable "enable_account_service_profile" {
  description = "Feed account-service its chain id, L1 RPC, Registry and RegistrationController from a config profile instead of the OXIDE_ACCOUNT_* env/SSM values. Requires enable_config_service."
  type        = bool
  default     = false
}

variable "config_service_bucket_name" {
  description = "Globally-unique S3 bucket name for the config service. null derives <name_prefix>-config-service."
  type        = string
  default     = null
}

variable "config_profile_id" {
  description = "Which profile document this tier's services fetch, without the .json (one file under packages/backend/config-service/profiles/). Selects the URL only. Names the tier AND its rollup generation, so a rollup migration bumps it."
  type        = string
  default     = "staging-v5"
}

variable "config_expected_profile_id" {
  description = "The profileId this tier demands the fetched document declare. Deliberately NOT derived from config_profile_id: if one input chose both the URL and the identity, the runtime check would confirm itself and mispointing a tier at another profile would pass. Set from the tier's own identity (see environment.tf), so repointing the URL alone fails at boot."
  type        = string
}
