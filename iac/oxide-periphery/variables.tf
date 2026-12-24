variable "environment" {
  description = "The wallet deployment target. No default."
  type        = string

  validation {
    condition     = contains(["dev", "devnext", "zkpassport", "staging", "prod"], var.environment)
    error_message = "environment must be dev, devnext, zkpassport, staging, or prod."
  }
}

variable "aws_region" {
  type    = string
  default = "eu-west-2"

  validation {
    condition     = var.aws_region == "eu-west-2"
    error_message = "The Oxide periphery runs in eu-west-2, the wallet's region."
  }
}
