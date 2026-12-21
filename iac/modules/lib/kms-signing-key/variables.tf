variable "name" {
  description = "Alias-friendly key name. Becomes alias/<name>. Conventionally <project>-<tier>-<purpose>, e.g. obsidion-staging-account-service-domain-owner."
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

    True trades custody purity for recoverability: the material exists
    outside KMS at genesis (the import ceremony) and that offline copy can
    restore the key or migrate providers without changing the on-chain EOA
    address — at the cost of a plaintext key having ever existed to custody.

    False (default): AWS-generated material that never exists outside KMS —
    no import ceremony, nothing to custody — but the key is bound to the AWS
    account for its lifetime and unrecoverable if deleted.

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

variable "denied_signing_principal_arns" {
  description = "Principal ARN patterns denied signing with this key, disabling it, scheduling its deletion, and changes that authorize signing."
  type        = list(string)
  default     = []
}
