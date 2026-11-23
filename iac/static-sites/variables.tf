variable "environment" {
  description = "Environment whose static sites this root owns; must match credentials and backend."
  type        = string

  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment must be staging or prod."
  }
}

variable "aws_region" {
  description = "Region for site buckets and publication facts."
  type        = string
  default     = "eu-west-2"
}

variable "aws_profile" {
  description = "AWS profile; null uses the ambient credential chain."
  type        = string
  default     = null
}
