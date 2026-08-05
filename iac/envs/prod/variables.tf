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
  description = "Hosted-zone apex where prod service DNS records live (zk.money). The zone lives in the prod account (managed by iac/envs/shared/dns — prod is the apex, not a delegated subzone); Terraform discovers its zone ID via data source."
  type        = string
  default     = "zk.money"
}

variable "publish_dns" {
  description = "Create the public <service>.zk.money A-alias records (addresses + account for the initial launch; email-registry deferred). Default true (launched). Set false only for a pre-launch bring-up that must not have publicly-discoverable endpoints (services still stand up on their *.cloudfront.net domains). Note: the *.zk.money ACM cert is issued regardless (visible in CT logs)."
  type        = bool
  default     = true
}
