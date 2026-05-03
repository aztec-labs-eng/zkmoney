variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "github_repo" {
  description = "owner/name."
  type        = string
}

variable "dev_instance_id" {
  description = "EC2 instance ID hosting the compose stack."
  type        = string
}

variable "oidc_provider_arn" {
  description = "ARN of the existing GitHub OIDC provider in this AWS account. If null, the role module will create one."
  type        = string
  default     = null
}
