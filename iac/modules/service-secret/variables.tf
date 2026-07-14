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
  description = "Map of env-var name to human-readable description. When create_parameters is true, each key becomes its own SSM SecureString shell at /obsidion/<env>/<service>/<KEY>. Values are NOT in this map — operator seeds them via `aws ssm put-parameter`. When create_parameters is false, this map is documentation only (the expected keys) — no resources are created."
  type        = map(string)
}

variable "create_parameters" {
  description = "When true (default), Terraform creates the SSM SecureString shells (value=REPLACE) for each key. IMPORTANT: a later refresh reads each populated value back into Terraform STATE (ignore_changes only suppresses the plan diff, it does NOT keep the value out of state). Set false for tiers holding funded/high-value keys: no shells are created, the operator/seeder creates every parameter out-of-band, and no secret value ever enters Terraform state. The ARN/path outputs (used for IAM scoping) are pure strings and work either way."
  type        = bool
  default     = true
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
