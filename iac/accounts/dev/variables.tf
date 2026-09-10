variable "aws_region" {
  type    = string
  default = "eu-west-2"
}

variable "service_domain_zone" {
  description = "Hosted-zone apex this root owns (e.g. `dev.zk.money`). The parent zk.money zone (iac/accounts/prod) carries its NS delegation."
  type        = string
  default     = "dev.zk.money"
}

variable "github_repo" {
  description = "owner/name."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "oidc_provider_arn" {
  description = "Optional ARN override for the GitHub OIDC provider. Default (null) looks it up — the dev account already carries one, created by iac/launch-campaign as dev. A literal ARN short-circuits the data lookup."
  type        = string
  default     = null
}
