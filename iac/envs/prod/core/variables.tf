variable "aws_region" {
  description = "Primary region for the provider session. Route 53/IAM are global or region-fixed per resource; only the DNSSEC KMS key is region-pinned (us-east-1, via the aliased provider)."
  type        = string
  default     = "eu-west-2"
}

variable "domain_name" {
  description = "Apex domain for the public hosted zone."
  type        = string
  default     = "zk.money"
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the core-infra OIDC roles."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "oidc_provider_arn" {
  description = "Optional ARN override for the GitHub OIDC provider. Default (null) looks it up via data source — it already exists in this account (envs/prod's admin role uses the same one)."
  type        = string
  default     = null
}
