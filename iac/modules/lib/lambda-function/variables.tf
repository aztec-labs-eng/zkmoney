variable "name" {
  type = string
}

# ─── Source: zip OR image ────────────────────────────────────────────────────

variable "zip_path" {
  type    = string
  default = null
}

variable "zip_source_hash" {
  type    = string
  default = null
}

variable "handler" {
  type    = string
  default = null
}

variable "runtime" {
  type    = string
  default = null
}

variable "image_uri" {
  type    = string
  default = null
}

# ─── Function config ─────────────────────────────────────────────────────────

variable "memory_mb" {
  type    = number
  default = 256
}

variable "timeout_seconds" {
  type    = number
  default = 10
}

variable "ephemeral_storage_mb" {
  description = "Size of /tmp. Raise it for a function that writes there — an on-disk cache or store."
  type        = number
  default     = 512
}

variable "env" {
  type    = map(string)
  default = {}
}

variable "runtime_secret_arns" {
  description = "Optional list of SSM Parameter Store ARN patterns the function role can read."
  type        = list(string)
  default     = []
}

variable "reserved_concurrency" {
  type    = number
  default = -1
}

variable "subnet_ids" {
  type    = list(string)
  default = []
}

variable "security_group_ids" {
  type    = list(string)
  default = []
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "tags" {
  type    = map(string)
  default = {}
}
