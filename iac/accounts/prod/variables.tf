variable "aws_region" {
  description = "Primary region for the provider session. Route 53/IAM are global or region-fixed per resource; only the DNSSEC KMS key is region-pinned (us-east-1, via the aliased provider)."
  type        = string
  default     = "eu-west-2"
}

variable "domain_name" {
  description = "Apex domain for the public hosted zone."
  type        = string
  default     = "zk.money"
}

variable "github_repo" {
  description = "GitHub repo (owner/name) allowed to assume the core-infra OIDC roles."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

variable "oidc_provider_arn" {
  description = "Optional ARN override for the GitHub OIDC provider. Default (null) looks it up via data source — it already exists in this account (envs/prod's admin role uses the same one)."
  type        = string
  default     = null
}

variable "slack_alerts_workspace_id" {
  description = "Slack workspace/team ID authorized with Amazon Q Developer in chat applications for production alerts. Supply it on every plan/apply; it is an identifier, not a secret."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^T[A-Z0-9]+$", var.slack_alerts_workspace_id))
    error_message = "slack_alerts_workspace_id must be a Slack workspace/team ID beginning with T."
  }
}

variable "slack_alerts_channel_id" {
  description = "Slack channel ID receiving production alerts. Supply it on every plan/apply; it is an identifier, not a secret."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[CG][A-Z0-9]+$", var.slack_alerts_channel_id))
    error_message = "slack_alerts_channel_id must be a Slack public or private channel ID beginning with C or G."
  }
}

variable "oncall_sns_endpoint" {
  description = "Grafana OnCall Amazon SNS integration URL that pages on production alerts. The URL is the credential: never commit it. Supply it on every plan/apply."
  type        = string
  sensitive   = true
  nullable    = false

  validation {
    condition     = startswith(var.oncall_sns_endpoint, "https://")
    error_message = "oncall_sns_endpoint must be an https:// URL."
  }
}

variable "apex_aliases_moved" {
  description = "zk.money and www.zk.money have been moved onto the apex distribution. False until then: CloudFront refuses names another distribution still holds."
  type        = bool
  default     = false
}
