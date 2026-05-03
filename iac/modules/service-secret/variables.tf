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

variable "purpose" {
  description = "What the secret holds: e.g. relayer_private_key, db_password, env (compose-time bundle)."
  type        = string
}

variable "description" {
  description = "Human-readable description shown in the AWS console."
  type        = string
  default     = ""
}

variable "recovery_window_in_days" {
  description = "Days the secret can be restored after deletion. Set to 0 to allow immediate delete (only for ephemeral envs)."
  type        = number
  default     = 7
}

variable "kms_key_id" {
  description = "Optional customer-managed KMS key. Defaults to the AWS-managed key for Secrets Manager."
  type        = string
  default     = null
}

variable "tags" {
  description = "Additional tags."
  type        = map(string)
  default     = {}
}
