variable "aws_region" {
  type    = string
  default = "eu-west-2"
}

variable "service_domain_zone" {
  description = "Hosted-zone apex this root owns (e.g. `dev.zk.money`). The parent zk.money zone (iac/accounts/prod) carries its NS delegation."
  type        = string
  default     = "dev.zk.money"
}
