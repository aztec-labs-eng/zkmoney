variable "role_name" {
  description = "IAM role name. Must be unique within the account."
  type        = string
}

variable "repo" {
  description = "GitHub repo (owner/name), used as the `repo:` portion of every trusted subject."
  type        = string
}

variable "allowed_refs" {
  description = "Trusted OIDC sub suffixes appended to `repo:<owner>/<name>:`. `refs/heads|tags/*` get a `:ref:` infix; `environment:<name>` and `pull_request` append verbatim. Globs allowed."
  type        = list(string)

  validation {
    condition     = length(var.allowed_refs) > 0
    error_message = "A role must trust at least one OIDC subject."
  }
}

variable "oidc_provider_arn" {
  description = "ARN of the account's GitHub Actions OIDC provider."
  type        = string
}

variable "permissions_boundary_arn" {
  description = "Permissions boundary ARN, or null for none."
  type        = string
  default     = null
}

variable "managed_policy_arns" {
  description = "Managed policy ARNs to attach."
  type        = list(string)
  default     = []
}

variable "inline_policy_json" {
  description = "Inline policy JSON, or null when permissions come from managed_policy_arns."
  type        = string
  default     = null
}

variable "max_session_duration" {
  description = "Max session duration, seconds (3600–43200)."
  type        = number
  default     = 3600

  validation {
    condition     = var.max_session_duration >= 3600 && var.max_session_duration <= 43200
    error_message = "max_session_duration must be between 3600 and 43200 seconds."
  }
}

variable "tags" {
  description = "Tags applied to the role."
  type        = map(string)
  default     = {}
}
