variable "aws_region" {
  description = "Region for the S3 backend and provider endpoints (IAM itself is global)."
  type        = string
  default     = "eu-west-2"
}

variable "aws_profile" {
  description = "AWS profile for the prod account. Null uses the ambient credential chain."
  type        = string
  default     = null
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the role."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "create_oidc_provider" {
  description = "Create the account-wide GitHub OIDC provider, or look it up. It already exists in prod; set true only for a truly greenfield account."
  type        = bool
  default     = false
}
