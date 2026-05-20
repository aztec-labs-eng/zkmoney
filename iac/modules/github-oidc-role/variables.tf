variable "env" {
  description = "Environment slug, used in the role name."
  type        = string
}

variable "repo" {
  description = "GitHub repo in owner/name form (e.g. obsidion-labs/obsidion-wallet)."
  type        = string
}

variable "allowed_refs" {
  description = "GitHub OIDC sub-claim suffixes allowed to assume this role. Each entry is appended to `repo:<owner>/<name>:`. Branch/tag refs use `refs/heads/<branch>` or `refs/tags/<pattern>` and get a `:ref:` infix automatically. Environment-scoped workflows use `environment:<name>` (no `:ref:` infix). Mix both forms freely. Examples: [\"refs/heads/alpha\"], [\"refs/tags/v*\"], [\"environment:dev\"]."
  type        = list(string)
}

variable "create_oidc_provider" {
  description = "Whether to create the account-wide GitHub OIDC provider. Set false if it already exists."
  type        = bool
  default     = false
}

variable "existing_oidc_provider_arn" {
  description = "ARN of the existing OIDC provider. Required when create_oidc_provider = false."
  type        = string
  default     = null
}

variable "managed_policy_arns" {
  description = "AWS-managed or customer-managed policy ARNs to attach."
  type        = list(string)
  default     = []
}

variable "inline_policy_json" {
  description = "Inline IAM policy JSON. Required (not nullable). Use for env-specific scoping (e.g. SSM SendCommand on the staging instance only)."
  type        = string
}

variable "tags" {
  description = "Tags applied to the role."
  type        = map(string)
  default     = {}
}
