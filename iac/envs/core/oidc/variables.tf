variable "aws_region" {
  description = "Region for the provider session. IAM/Route53/KMS are global or region-fixed per resource; this just anchors the provider."
  type        = string
  default     = "eu-west-2"
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the role."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "oidc_provider_arn" {
  description = "Optional ARN override for the GitHub OIDC provider. Default (null) looks it up via data source — it already exists in this account (envs/prod's admin role uses the same one)."
  type        = string
  default     = null
}
