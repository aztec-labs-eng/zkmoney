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

variable "tags" {
  type    = map(string)
  default = {}
}
