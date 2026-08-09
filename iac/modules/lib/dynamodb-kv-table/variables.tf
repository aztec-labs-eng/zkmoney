variable "name" {
  description = "Table name. Conventionally <project>-<tier>-<purpose>, e.g. obsidion-staging-paylinks."
  type        = string
}

variable "partition_key" {
  description = "Partition key attribute name (e.g. \"hash\")."
  type        = string
}

variable "partition_key_type" {
  description = "S (string), N (number), B (binary)."
  type        = string
  default     = "S"
  validation {
    condition     = contains(["S", "N", "B"], var.partition_key_type)
    error_message = "Must be S, N, or B."
  }
}

variable "ttl_attribute" {
  description = "Attribute name holding the epoch-seconds TTL. Null = TTL disabled. Items with this attribute set to a past epoch are purged within ~48h (DynamoDB's contract)."
  type        = string
  default     = null
}

variable "point_in_time_recovery" {
  description = "PITR — continuous backups, restore to any second in the last 35 days. ~$0.20/GB/mo. Worth on for prod; optional for staging."
  type        = bool
  default     = false
}

variable "deletion_protection" {
  description = "Block accidental terraform destroy. Default off in non-prod tiers."
  type        = bool
  default     = false
}

variable "tags" {
  type    = map(string)
  default = {}
}
