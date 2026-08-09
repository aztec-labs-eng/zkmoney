variable "name" {
  description = "Alias-friendly key name. Becomes alias/<name>. Conventionally <project>-<tier>-<purpose>, e.g. obsidion-staging-ens-gateway-signer."
  type        = string
}

variable "description" {
  type    = string
  default = ""
}

variable "deletion_window_in_days" {
  description = "Window before the key is permanently destroyed after `terraform destroy`. Min 7."
  type        = number
  default     = 30
}

variable "byok" {
  description = <<-EOT
    When true, create a KMS key with EXTERNAL origin (BYOK / "bring your own
    key"). Terraform creates a key *shell* — kms:Sign fails until material
    is imported out-of-band via `iac/scripts/kms-import-material.sh`.

    Use for production: gives you the runtime non-extractability of a normal
    KMS key plus an offline backup of the key material that lets you migrate
    providers, restore after key-material deletion, or recover from an AWS
    account loss without changing the on-chain EOA address.

    Leave false (default) for staging/dev: AWS-generated material, simpler
    operationally, no backup discipline required, but the key is bound to
    the AWS account for its entire lifetime.

    Toggling this on an existing key requires destroy+recreate — KMS does
    not support converting key origin in place. The Ethereum address
    changes when the key changes, so toggling implies a key rotation.
  EOT
  type        = bool
  default     = false
}

variable "tags" {
  type    = map(string)
  default = {}
}
