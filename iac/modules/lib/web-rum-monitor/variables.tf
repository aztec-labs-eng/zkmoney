variable "name" {
  description = "Stable environment-scoped CloudWatch RUM app monitor name."
  type        = string
}

variable "domains" {
  description = "Exact application domains accepted by the RUM monitor."
  type        = list(string)

  validation {
    condition     = length(var.domains) > 0 && length(var.domains) <= 5
    error_message = "domains must contain between one and five application domains."
  }
}

variable "session_sample_rate" {
  description = "Proportion of browser sessions retained by CloudWatch RUM."
  type        = number

  validation {
    condition     = var.session_sample_rate >= 0 && var.session_sample_rate <= 1
    error_message = "session_sample_rate must be between zero and one."
  }
}

variable "source_map_retention_days" {
  description = "Days to retain release-specific private browser source maps."
  type        = number
  default     = 90
}

variable "tags" {
  description = "Tags applied to the monitor and supporting resources."
  type        = map(string)
  default     = {}
}
