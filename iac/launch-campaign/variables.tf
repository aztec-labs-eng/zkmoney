variable "environment" {
  description = "Which campaign environment this run shapes: dev, staging, or prod. No default — every invocation says which. Each lives in its own AWS account."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be \"dev\", \"staging\" or \"prod\"."
  }
}

variable "aws_region" {
  description = "Region for the OG image bucket. The app derives the public object URL from bucket + region, so changing it after launch invalidates already-shared preview URLs."
  type        = string
  default     = "eu-west-2"
}

variable "aws_profile" {
  description = "AWS profile. Null uses the ambient credential chain (env / SSO / IMDS) — CI never sets it."
  type        = string
  default     = null
}

variable "bucket_name" {
  description = "Override the derived bucket name (S3 names are global, so the default may be taken)."
  type        = string
  default     = null
}

variable "expected_account_ids" {
  description = "Per-environment account interlock; a null entry skips the check. Staging/prod default to the existing Obsidion accounts; record the dev account id here once it exists."
  type        = map(string)
  default = {
    dev     = null
    staging = "482881544723"
    prod    = "478111025638"
  }
}
