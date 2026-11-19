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
  description = "GitHub repository allowed to assume the dev deploy role."
  type        = string
  default     = "aztec-labs-eng/zkmoney"
}

variable "github_sub_claim_prefix" {
  description = "GitHub OIDC subject prefix after the repository rename; verify against the repository OIDC customization API before applying."
  type        = string
  default     = "repo:aztec-labs-eng@278675722/zkmoney@880588873"
  nullable    = false
}
