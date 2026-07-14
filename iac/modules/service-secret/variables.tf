variable "env" {
  description = "Tier slug: dev | staging | prod. Orthogonal to the L2 network the services point at."
  type        = string
  validation {
    condition     = contains(["dev", "staging", "prod"], var.env)
    error_message = "env must be one of dev, staging, prod."
  }
}

variable "service" {
  description = "Service slug, dashed (e.g. bridge-relayer, email-registry-jwk). Matches packages/backend/src/secrets/README.md."
  type        = string
}

variable "keys" {
  description = "Map of env-var name to human-readable description. Each key becomes its own SSM SecureString parameter at /obsidion/<env>/<service>/<KEY>. Values are NOT in this map — operator pastes them via the AWS console or `aws ssm put-parameter --overwrite`."
  type        = map(string)
}

variable "kms_key_id" {
  description = "Optional customer-managed KMS key for SecureString encryption. Defaults to the AWS-managed alias/aws/ssm."
  type        = string
  default     = null
}

variable "tags" {
  description = "Additional tags."
  type        = map(string)
  default     = {}
}
