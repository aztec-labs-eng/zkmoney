variable "environment" {
  description = "The Oxide environment this run shapes: v6-dev, devnext, v6-staging or v6-prod. No default."
  type        = string

  validation {
    condition     = contains(["v6-dev", "devnext", "v6-staging", "v6-prod"], var.environment)
    error_message = "environment must be \"v6-dev\", \"devnext\", \"v6-staging\" or \"v6-prod\"."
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
