variable "env" {
  description = "Environment slug, used in the role name."
  type        = string
}

variable "role_name" {
  description = "IAM role name override. Defaults to `github-actions-<env>`. Set explicitly to adopt an existing role (e.g. import) whose name doesn't follow that pattern."
  type        = string
  default     = null
}

variable "repo" {
  description = "GitHub repo in owner/name form (e.g. obsidion-labs/obsidion-wallet)."
  type        = string
}

variable "sub_claim_prefix" {
  description = "The `sub_claim_prefix` GitHub reports for the repository (`GET /repos/<owner>/<name>/actions/oidc/customization/sub`), copied unchanged. Null uses `repo:<repo>`, the name-only prefix. A repository with immutable subjects (the default for repositories created after 2026-07-15) reports `repo:<owner>@<owner-id>/<name>@<repo-id>`, which the name-only prefix never matches. When set, subjects match exactly, so allowed_refs cannot contain wildcards."
  type        = string
  default     = null

  validation {
    condition = var.sub_claim_prefix == null || var.sub_claim_prefix == "repo:${var.repo}" || contains([
      for m in try(regexall("^repo:([^/@:]+)@[1-9][0-9]*/([^/@:]+)@[1-9][0-9]*$", var.sub_claim_prefix), []) : "${m[0]}/${m[1]}"
    ], var.repo)
    error_message = "sub_claim_prefix must be repo:<owner>/<name> or repo:<owner>@<owner-id>/<name>@<repo-id>, with the same owner and name as repo."
  }
}

variable "allowed_refs" {
  description = "GitHub OIDC sub-claim suffixes allowed to assume this role. Each entry is appended to the subject prefix (`repo:<owner>/<name>:` unless sub_claim_prefix is set). Branch/tag refs use `refs/heads/<branch>` or `refs/tags/<pattern>` and get a `:ref:` infix automatically. Environment-scoped workflows use `environment:<name>` (no `:ref:` infix). Mix both forms freely. Examples: [\"refs/heads/next\"], [\"refs/tags/v*\"], [\"environment:dev\"]."
  type        = list(string)

  validation {
    condition     = var.sub_claim_prefix == null || alltrue([for ref in var.allowed_refs : !strcontains(ref, "*") && !strcontains(ref, "?")])
    error_message = "allowed_refs cannot contain * or ? when sub_claim_prefix is set: those subjects match exactly."
  }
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
  description = "Inline IAM policy JSON, or null to skip it (e.g. a role whose permissions come entirely from managed_policy_arns). Use for env-specific scoping (e.g. SSM SendCommand on the staging instance only). Pass a literal null, not an expression that's only known after apply — see the count gate note in main.tf."
  type        = string
  default     = null
}

variable "permissions_boundary_arn" {
  description = "Permissions boundary ARN, or null for none. Use on roles with broad managed_policy_arns (e.g. AdministratorAccess) so the boundary is the actual ceiling."
  type        = string
  default     = null
}

variable "tags" {
  description = "Tags applied to the role."
  type        = map(string)
  default     = {}
}

variable "max_session_duration" {
  description = "Seconds a session from this role lasts. Raise it only where one credential set must outlive a whole sequence — a contracts deploy runs deploy → publish → record and cannot re-authenticate part-way. AWS default 3600, max 43200."
  type        = number
  default     = 3600

  validation {
    condition     = var.max_session_duration >= 3600 && var.max_session_duration <= 43200
    error_message = "max_session_duration must be between 3600 and 43200 seconds."
  }
}
