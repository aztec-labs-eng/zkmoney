variable "aws_region" {
  description = "Primary region. eu-west-2 (London) is the locked-in dev-tier region; flip with care — providers.tf, the compose-env Secrets Manager region, and any future CloudFront/ACM wiring all assume it."
  type        = string
  default     = "eu-west-2"
}

variable "github_repo" {
  description = "owner/name."
  type        = string
}

variable "oidc_provider_arn" {
  description = "ARN of the existing GitHub OIDC provider in this AWS account. If null, the role module will create one."
  type        = string
  default     = null
}

variable "dev_host_instance_type" {
  description = "EC2 instance type for the dev compose host. t3.medium is the doc-stipulated minimum."
  type        = string
  default     = "t3.medium"
}

variable "dev_host_root_volume_size" {
  description = "Root volume size (GB) for the dev compose host. Sized for build cache + pgdata, not just the AMI."
  type        = number
  default     = 50
}

variable "dev_zone" {
  description = "Apex of the dev DNS zone (locked to `dev.zk.money`). The hosted zone itself is created out-of-band with NS delegation from the parent account; see iac/envs/dev/README.md → Phase 0."
  type        = string
}

variable "dev_zone_route53_zone_id" {
  description = "Route 53 zone ID for var.dev_zone. Captured by the operator after creating the zone in the dev account."
  type        = string
}
