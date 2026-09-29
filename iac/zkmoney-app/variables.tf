# Operator knobs — tuning an operator may override per invocation. Environment identity
# (what makes staging staging) lives in environment.tf's inline ternaries, not here. Knobs whose
# *default* differs per tier take `default = null` and coalesce against a ternary there.

variable "aws_region" {
  description = "Primary region for both tiers. KMS keys are regional; the EOA-address script defaults to this region too."
  type        = string
  default     = "eu-west-2"

  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "Both tiers are locked to eu-west-2 (London). The aliased aws.us_east_1 provider stays for CloudFront ACM certs + CloudFront-scoped WAF only. Changing region means updating main.tf, both injected backend configs, any CloudFront/ACM cert wiring — and re-deriving the prod EOA."
  }
}

variable "aws_profile" {
  description = "AWS profile. Null uses the ambient credential chain (env / SSO / IMDS) — CI never sets it."
  type        = string
  default     = null
}

variable "publish_dns" {
  description = "Create the public <service>.<zone> A-alias records. Default true (both tiers launched). Set false only for a pre-launch bring-up that must not have publicly-discoverable endpoints (services still stand up on their *.cloudfront.net domains). Note: the wildcard ACM cert is issued regardless (visible in CT logs)."
  type        = bool
  default     = true
}

# ─── WAF rollout ─────────────────────────────────────────────────────────────

variable "backend_waf_count_mode" {
  description = "Count the shared backend ACL's managed and rate rules instead of blocking. Null blocks in prod and counts elsewhere; set explicitly for an emergency rollout override. Geo enforcement is controlled separately by the environment policy."
  type        = bool
  default     = null
}

variable "backend_waf_rate_limit_per_5min" {
  description = "Approximate per-IP request ceiling over 300 seconds, shared by account-service and zkmoney-api."
  type        = number
  default     = 5000
  nullable    = false
}

variable "web_wallet_waf_count_mode" {
  description = "Count the wallet ACL's managed and rate rules instead of blocking. Null blocks in prod and counts elsewhere; set explicitly for an emergency rollout override. Geo enforcement is controlled separately by the environment policy."
  type        = bool
  default     = null
}

variable "web_wallet_waf_rate_limit_per_5min" {
  description = "Approximate per-IP request ceiling over 300 seconds for the canonical wallet's /svc/ routes."
  type        = number
  default     = 2000
  nullable    = false
}

# ─── Service image tags ──────────────────────────────────────────────────────

variable "oidc_jwk_cron_track_deployed_image" {
  description = "Reuse the live task-def image (true) or pin oidc_jwk_cron_image_tag (false). true is the steady state — CI roll jobs own the image. Only set false temporarily when bringing up a brand-new task-def family from scratch, since the track data source fails on its first apply before any revision exists. See iac/docs/staging-deploy-runbook.md."
  type        = bool
  default     = true
}

variable "oidc_jwk_cron_image_tag" {
  description = "Container tag for the oidc-jwk-cron image. Bootstrap-only once track_deployed_image is on."
  type        = string
  default     = "latest"
}

variable "account_service_image_tag" {
  description = "Container tag for account-service. CI sets this to the commit SHA; used on first bring-up while account_service_track_deployed_image is false."
  type        = string
  default     = "latest"
}

variable "account_service_track_deployed_image" {
  description = "Reuse the live task-def image (true) or pin account_service_image_tag (false). true is the steady state — CI roll jobs own the image. Only set false temporarily when bringing up a brand-new task-def family from scratch, since the track data source fails on its first apply before any revision exists. See iac/docs/staging-deploy-runbook.md."
  type        = bool
  default     = true
}

variable "zkmoney_api_image_tag" {
  description = "Container tag for zkmoney-api. CI sets this to the commit SHA; used on first bring-up while zkmoney_api_track_deployed_image is false."
  type        = string
  default     = "latest"
}

variable "zkmoney_api_track_deployed_image" {
  description = "Reuse the live task-def image (true) vs pin zkmoney_api_image_tag (false). Null defaults to true in both tiers so CI roll jobs own the image. Set false only when bringing up a brand-new task-def family before any revision exists, then restore image tracking after the first backend roll. See iac/docs/staging-deploy-runbook.md."
  type        = bool
  default     = null
}

# ─── account-service ─────────────────────────────────────────────────────────

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES. Null takes \"domain\" — the NameClaim + SignedTerms signer, the only sub-service the claim server mounts; config.ts refuses any other name at boot."
  type        = string
  default     = null
}

# ─── Lambda packaging ────────────────────────────────────────────────────────

variable "web_wallet_proxy_lambda_zip_path" {
  description = "Path to the pre-built web-wallet svc-proxy Lambda zip. Stub-zip-friendly for first bring-up: the module ignore_changes on filename/source_code_hash, so deployctl web deploy's update-function-code owns the real code post-bring-up and this value is never revisited."
  type        = string
  default     = "../scripts/lambda-stub.zip"
}

# ─── Config service ──────────────────────────────────────────────────────────

variable "config_service_bucket_name" {
  description = "Globally-unique S3 bucket name for the config service. null derives <name_prefix>-config-service."
  type        = string
  default     = null
  nullable    = true
}

# ─── cloud-console reader ────────────────────────────────────────────────────

variable "cloud_console_reader" {
  description = "Reader access for the cloud-console to this tier's report database (modules/app-tier/modules/cloud-console-reader). Replaces the tier's checked-in settings on the module call in environment.tf. Null uses those settings."
  type = object({
    console_task_role_arn     = string
    parameter_name            = string
    console_environment_id    = string
    console_environment_label = string
  })
  default = null
}

variable "cloud_console_reader_enabled" {
  description = "False creates no cloud-console reader for this tier and plans the removal of an existing one, whatever cloud_console_reader holds."
  type        = bool
  default     = true
  nullable    = false
}
