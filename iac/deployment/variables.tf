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

# ─── Service image tags ──────────────────────────────────────────────────────

variable "oidc_jwk_cron_track_deployed_image" {
  description = "Reuse the live task-def image (true) vs pin oidc_jwk_cron_image_tag (false). Null takes the per-tier default: prod true (steady state — CI roll jobs own the image); staging false, because the family is brand-new (renamed from email-registry-jwk-cron) and the track data source errors until the first CI roll registers it — flip staging's branch in environment.tf to true after that roll."
  type        = bool
  default     = null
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
  description = "Reuse the live task-def image (true) vs pin zkmoney_api_image_tag (false). Null takes the per-tier default: staging true (the family exists — CI roll jobs own the image); prod false, because the family is brand-new and the track data source errors until the first backend roll registers it — flip prod's branch in environment.tf to true after that roll. See iac/docs/staging-deploy-runbook.md."
  type        = bool
  default     = null
}

# ─── account-service ─────────────────────────────────────────────────────────

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES. Null takes the default \"domain,paymaster,bundler,xauth\" — the full gasless stack plus browser onboarding, both tiers. Set \"domain\" for a phased bring-up that proves App-Attest with zero funds at risk; paymaster/bundler fail closed until OXIDE_ACCOUNT_PIMLICO_API_KEY (+ the sponsorship policy id) is seeded. \"xauth\" also flips OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS to \"app-attest,x-session\" and requires the OXIDE_ACCOUNT_X_CLIENT_{ID,SECRET} secrets, which must be seeded in the same window or the pre-roll validate gate blocks every deploy."
  type        = string
  default     = null
}

variable "account_service_x_redirect_uri" {
  description = "Where X returns the user after consent: the tier's wallet origin + /auth/x/callback (null takes that per-tier default). Registered byte-for-byte on the X app or the code exchange is refused — swapping it to http://localhost:5173/auth/x/callback for local testing takes the deployed wallet out of service. Public by nature (it rides in the authorize URL and GET /xauth/info serves it unauthenticated), so a tfvar rather than an SSM secret."
  type        = string
  default     = null
}

variable "account_service_test_mode" {
  description = "Sandbox-parity onboarding on the tier: account-service accepts any tag claim with no X / App-Attest credential and no rate limits (IS_TEST_MODE + ALLOW_TEST_MODE). Staging only — environment.tf pins prod false regardless of this value. Pair with VITE_ACCOUNT_SERVICE_TEST_MODE=true in the tier's web-wallet build (WEB_WALLET_ACCOUNT_SERVICE_TEST_MODE environment var) or the UI still routes users through X sign-in."
  type        = bool
  default     = false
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
