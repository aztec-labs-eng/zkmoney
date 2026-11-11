# app-tier inputs. Values the two tiers set differently are required (no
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
  description = "Hosted-zone apex where service DNS records live. The zone belongs to the account root (iac/accounts/<tier>); its ID is discovered via data source. Also the wildcard-cert SAN."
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

variable "db_apply_immediately" {
  description = "Apply RDS instance changes at terraform apply instead of the next maintenance window."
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

variable "waf_enabled" {
  type    = bool
  default = true
}

variable "waf_description" {
  description = "CloudFront WAF ACL description. Per-root only because the live tiers already carry different strings and WAFv2 updates on description change; unify at will. No parentheses — WAFv2 validates description against a charset that excludes them."
  type        = string
}

variable "backend_waf_count_mode" {
  description = "Count the shared backend ACL's managed and rate rules instead of blocking."
  type        = bool
  default     = true
  nullable    = false
}

variable "backend_waf_rate_limit_per_5min" {
  description = "Approximate per-IP request ceiling over 300 seconds, shared by account-service and zkmoney-api."
  type        = number
  default     = 5000
  nullable    = false
}

variable "backend_waf_log_retention_days" {
  description = "CloudWatch retention for redacted shared-backend WAF logs."
  type        = number
  nullable    = false
}

variable "backend_geo_enforce" {
  description = "Block geo-policy matches on the shared backend ACL instead of counting them."
  type        = bool
  nullable    = false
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

# ─── account-service ─────────────────────────────────────────────────────────

variable "account_service_image_tag" {
  description = "Container tag for account-service. CI sets this to the commit SHA; used on bring-up while track_deployed_image is false."
  type        = string
}

variable "account_service_track_deployed_image" {
  description = "Reuse the live task-def image (true, steady state — CI roll jobs own the image) vs pin account_service_image_tag (false). A cold bring-up MUST use false for the first apply — the track data source errors when the task-def family doesn't exist yet."
  type        = bool
}

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES. \"domain\" — the NameClaim + SignedTerms signer — is the only sub-service the claim server mounts; config.ts refuses any other name at boot."
  type        = string
}

variable "account_service_chain_id" {
  description = "OXIDE_ACCOUNT_CHAIN_ID (11155111 = Sepolia, 1 = mainnet). Unread by a profile-fed image (the profile supplies the chain id); kept for an image that predates the profile, where an unset value defaults to 31337 and would also bypass auth."
  type        = string
}

variable "account_service_test_mode" {
  description = "Run account-service with IS_TEST_MODE + ALLOW_TEST_MODE: the bootstrap-key credential gate becomes a pass-through and rate limits switch off, so any caller can claim any free tag — sandbox-parity onboarding for test tiers. A full auth bypass on the registration signer; refused on prod (validated here AND pinned false in environment.tf)."
  type        = bool
  default     = false

  validation {
    condition     = !(var.account_service_test_mode && var.env == "prod")
    error_message = "account_service_test_mode is forbidden on prod — it disables the credential gate and rate limits on the registration signer."
  }
}

variable "account_service_memory" {
  type    = number
  default = 2048
}

variable "account_service_cpu" {
  description = "Fargate CPU units for account-service."
  type        = number
}

variable "account_service_autoscale" {
  description = "Replica bounds and CPU target for account-service."
  type = object({
    min                = number
    max                = number
    target_cpu         = number
    cpu_policy_enabled = optional(bool, true)
  })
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

variable "zkmoney_api_cpu" {
  description = "Fargate CPU units for zkmoney-api."
  type        = number
}

variable "zkmoney_api_memory" {
  description = "Fargate memory in MiB for zkmoney-api."
  type        = number
}

variable "zkmoney_api_autoscale" {
  description = "Replica bounds and CPU target for zkmoney-api."
  type = object({
    min        = number
    max        = number
    target_cpu = number
  })
}

variable "zkmoney_api_track_deployed_image" {
  description = "Reuse the live task-def image (true) or pin zkmoney_api_image_tag (false). Bring up a brand-new family with false, then flip to true so CI roll jobs own the image."
  type        = bool
  default     = false
}

# ─── ohttp-gateway ───────────────────────────────────────────────────────────

variable "enable_ohttp_gateway" {
  description = "Stand up the OHTTP gateway (+ its secret bundle, WAF and alarms) at gateway.<zone>. Tiers only: a deployment's two listener priorities have no room for it."
  type        = bool
  default     = false

  validation {
    condition     = !var.enable_ohttp_gateway || var.listener_priority == null
    error_message = "enable_ohttp_gateway is for tiers only; a deployment has no listener priority for it."
  }
}

variable "ohttp_gateway_image_tag" {
  description = "Container tag for ohttp-gateway. CI sets this to the commit SHA; used on bring-up while track_deployed_image is false."
  type        = string
  default     = "latest"
}

variable "ohttp_gateway_track_deployed_image" {
  description = "Reuse the live task-def image (true) or pin ohttp_gateway_image_tag (false). Bring up a brand-new family with false, then flip to true so CI roll jobs own the image."
  type        = bool
  default     = false
}

variable "ohttp_gateway_cpu" {
  description = "Fargate CPU units for ohttp-gateway."
  type        = number
  default     = 256
}

variable "ohttp_gateway_memory" {
  description = "Fargate memory in MiB for ohttp-gateway. Half is MEMORY_BUDGET_BYTES, which must hold TARGETS' concurrency × response caps and the request reserve; the gateway refuses to boot otherwise."
  type        = number
  default     = 2048
}

variable "ohttp_gateway_autoscale" {
  description = "Replica bounds and CPU target for ohttp-gateway."
  type = object({
    min        = number
    max        = number
    target_cpu = number
  })
  default = { min = 1, max = 1, target_cpu = 60 }
}

variable "ohttp_gateway_relay_egress_cidrs" {
  description = "The relay vendor's published egress CIDRs. When set, the WAF refuses every other caller. Empty adds no rule."
  type        = list(string)
  default     = []
}

variable "ohttp_gateway_rate_limit_per_5min" {
  description = "Requests over 300 seconds to the gateway routes, across all callers (every request comes from the relay)."
  type        = number
  default     = 300000
}

variable "ohttp_gateway_keys_rate_limit_per_5min" {
  description = "Requests over 300 seconds to /ohttp-keys, across all callers. Clients pin keys in the build, so only operators and probes read it."
  type        = number
  default     = 1000
}

variable "ohttp_gateway_waf_count_mode" {
  description = "Count the gateway's rate rules instead of blocking. Keep true until ohttp_gateway_relay_egress_cidrs is set: the rules count every caller together, so blocking lets one direct caller shut out every user."
  type        = bool
  default     = true
}

variable "ohttp_gateway_target_names" {
  description = "The target names in the gateway's TARGETS. Each gets 4xx, 5xx and p95 latency alarms."
  type        = list(string)
  default     = ["node", "l1", "account", "predicate", "resolver", "optimism"]
}

variable "ohttp_gateway_4xx_alarm_per_5min" {
  description = "4xx answers per target over five minutes that raise a warning. It counts the target's own 4xx too."
  type        = number
  default     = 100
}

variable "ohttp_gateway_p95_alarm_ms" {
  description = "Per-minute p95 latency per target, in ms, whose fifteen-minute mean raises a warning."
  type        = number
  default     = 5000
}

variable "enable_ohttp_canary" {
  description = "Run the OHTTP canary every five minutes, with its failing and silent alarms. Requires enable_ohttp_gateway and enable_config_service."
  type        = bool
  default     = false
}

variable "ohttp_canary_relay" {
  description = "A relay name from the tier's pin for the canary to use, in place of the profile's pick. Null follows the wallets."
  type        = string
  default     = null
}

variable "ohttp_canary_node_url" {
  description = "The node URL the tier's builds pin with VITE_NODE_URL, when they set one. Null reads the profile's."
  type        = string
  default     = null
}

variable "ohttp_canary_l1_rpc_url" {
  description = "The L1 RPC URL the tier's builds pin with VITE_L1_RPC_URL, when they set one. Null reads the profile's."
  type        = string
  default     = null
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

variable "enable_tag_redirect_distribution" {
  description = "Serve <tag>.<zone> redirects through a wildcard CloudFront distribution. Prod-only; staging's wildcard belongs to wallet previews."
  type        = bool
  default     = false
  nullable    = false
}

variable "web_wallet_basic_auth_required" {
  description = "Fail closed until the web-wallet KeyValueStore basic-auth key exists. Set false only for a reviewed public launch. The tier's preview hosts follow the same gate."
  type        = bool
  default     = true
  nullable    = false
}

variable "web_wallet_waf_count_mode" {
  description = "Count the wallet ACL's managed and rate rules instead of blocking."
  type        = bool
  default     = true
  nullable    = false
}

variable "web_wallet_waf_rate_limit_per_5min" {
  description = "Approximate per-IP request ceiling over 300 seconds for the canonical wallet's /svc/ routes."
  type        = number
  default     = 2000
  nullable    = false
}

variable "web_wallet_geo_enforce" {
  description = "Block geo-policy matches on the wallet ACL instead of counting them."
  type        = bool
  nullable    = false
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

variable "config_profile_generation" {
  description = "The rollup generation this tier's services follow: they fetch profiles/<generation>/current.json from the store. Selects the URL only. Equals the deploy's MANIFEST_AZTEC_VERSION, so a rollup migration bumps both."
  type        = string
  default     = "v5"
}

variable "config_expected_profile_id" {
  description = "The profileId this tier demands the fetched document declare. Deliberately NOT derived from config_profile_generation: if one input chose both the URL and the identity, the runtime check would confirm itself and mispointing a tier at another profile would pass. Set from the tier's own identity (see environment.tf), so repointing the URL alone fails at boot."
  type        = string
}

# ─── Observability ───────────────────────────────────────────────────────────

variable "observability_enabled" {
  description = "Create the alert topic, dashboard, alarms, and log-derived metrics."
  type        = bool
  default     = true
}

variable "observability_actions_enabled" {
  description = "Publish alarm and recovery transitions to the alert topic."
  type        = bool
  default     = false
}

variable "observability_notification_topic_arn" {
  description = "Existing SNS topic ARN for regional alarm delivery. Null uses the observability module-owned topic."
  type        = string
  default     = null
}

variable "edge_observability_notification_topic_arn" {
  description = "Existing us-east-1 SNS topic ARN for CloudFront alarm delivery. Null uses the edge observability module-owned topic."
  type        = string
  default     = null
}

variable "web_wallet_prod_preview_zone" {
  description = "Delegated zone for prod-backed wallet previews hosted by this tier (e.g. `preview.zk.money`): a second preview host with its own bucket, distribution, wildcard certificate and KVS, whose /svc/* is this tier's svc-proxy. Null = none."
  type        = string
  default     = null
}

variable "web_wallet_ios_link_apps" {
  description = "iOS app IDs (<team ID>.<bundle ID>) that open the wallet's link pages (paylinks, pay and request pages, connect links) as universal links. The wallet alias serves them in its AASA."
  type        = list(string)
  default     = []
}

variable "web_wallet_android_link_apps" {
  description = "Android apps that open the wallet's link pages (paylinks, pay and request pages, connect links) as verified app links. The wallet alias serves them in its assetlinks.json."
  type = list(object({
    package_name             = string
    sha256_cert_fingerprints = list(string)
  }))
  default = []
}

variable "web_wallet_prod_preview_ios_apps" {
  description = "iOS app IDs (<team ID>.<bundle ID>) whose web credentials association the prod-backed previews' passkey RP (the zone apex) serves."
  type        = list(string)
  default     = []
}

variable "cloud_console_reader" {
  description = "cloud-console reader access for this tier's report database. Null creates nothing. console_task_role_arn is the console's exact ECS task role; parameter_name is the SSM parameter an operator writes."
  type = object({
    console_task_role_arn     = string
    parameter_name            = string
    console_environment_id    = string
    console_environment_label = string
  })
  default = null
}
