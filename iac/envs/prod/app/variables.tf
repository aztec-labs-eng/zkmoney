variable "aws_region" {
  description = "Primary region for the prod account. KMS keys are regional; the EOA-address script defaults to this region too."
  type        = string
  default     = "eu-west-2"

  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "Prod is locked to eu-west-2 (London). Change here, in backend.tf, and re-derive the EOA if you move regions."
  }
}

variable "aws_profile" {
  description = "AWS profile for the prod account. Null uses the ambient credential chain (env / SSO / IMDS)."
  type        = string
  default     = null
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the admin OIDC role."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "oidc_provider_arn" {
  description = "Optional ARN override for the GitHub OIDC provider. Default (null) looks it up via data source — the right behavior since the provider already exists in the prod account."
  type        = string
  default     = null
}

variable "service_domain_zone" {
  description = "Hosted-zone apex where prod service DNS records live (zk.money). The zone lives in the prod account (managed by iac/accounts/prod — prod is the apex, not a delegated subzone); Terraform discovers its zone ID via data source."
  type        = string
  default     = "zk.money"
}

variable "publish_dns" {
  description = "Create the public <service>.zk.money A-alias records (addresses + account for the initial launch). Default true (launched). Set false only for a pre-launch bring-up that must not have publicly-discoverable endpoints (services still stand up on their *.cloudfront.net domains). Note: the *.zk.money ACM cert is issued regardless (visible in CT logs)."
  type        = bool
  default     = true
}

# ─── Address registry ────────────────────────────────────────────────────────

variable "address_registry_bucket_name" {
  description = "Globally-unique S3 bucket name for the prod address registry."
  type        = string
  default     = "obsidion-prod-address-registry"
}

# ─── account-service ─────────────────────────────────────────────────────────

variable "account_service_image_tag" {
  description = "Container tag for account-service. CI sets it to the commit SHA."
  type        = string
  default     = "latest"
}

variable "oidc_jwk_cron_track_deployed_image" {
  description = "Reuse the live task-def image (true, the default) vs pin oidc_jwk_cron_image_tag (false). A cold bring-up MUST pass -var 'oidc_jwk_cron_track_deployed_image=false' for the first apply, then let it fall back to the default."
  type        = bool
  default     = true
}

variable "account_service_track_deployed_image" {
  description = "Reuse the live task-def image (true, the default; CI deploy rolls own it) vs pin account_service_image_tag (false). A cold bring-up MUST pass -var 'account_service_track_deployed_image=false' for the first apply (the track data source errors when the task-def family does not exist yet), then let it fall back to the default."
  type        = bool
  default     = true
}

variable "account_service_enabled_services" {
  description = "account-service ENABLED_SERVICES. Default is the full gasless stack (\"domain,paymaster,bundler\"). A cold bring-up MUST pass -var 'account_service_enabled_services=domain' for the initial apply — paymaster/bundler fail closed until OXIDE_ACCOUNT_PIMLICO_API_KEY (+ the sponsorship policy id) is seeded — then fall back to the default once that's green."
  type        = string
  default     = "domain,paymaster,bundler"
}
