variable "aws_region" {
  description = "Primary region."
  type        = string
  default     = "eu-west-2"
}

variable "aws_profile" {
  description = "AWS profile. Null uses the ambient credential chain (env / SSO / IMDS) — CI never sets it."
  type        = string
  default     = null
}
