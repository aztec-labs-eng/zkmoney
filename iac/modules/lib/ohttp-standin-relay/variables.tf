variable "enabled" {
  description = "Run the stand-in relay. Off on every tier; turn it on only to stand in for the independent relay."
  type        = bool
  default     = false
}

variable "name_prefix" {
  description = "Prefix for every resource name, e.g. zkmoney-staging-standin."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9-]{1,32}$", var.name_prefix))
    error_message = "name_prefix: lowercase alphanumerics and dashes, at most 32 (the ALB name limit)."
  }
}

variable "gateway_origin" {
  description = "Our OHTTP gateway's origin, e.g. https://gateway.staging.zk.money. The relay forwards only there."
  type        = string

  validation {
    condition     = can(regex("^https://[a-z0-9.-]+$", var.gateway_origin))
    error_message = "gateway_origin must be an https origin with no path or trailing slash."
  }
}

variable "certificate_arn" {
  description = "ACM certificate, in this account and region, for the relay's host name. Required when enabled."
  type        = string
  default     = null

  validation {
    condition     = !var.enabled || var.certificate_arn != null
    error_message = "certificate_arn is required when enabled."
  }
}

variable "image" {
  description = "The relay image built from this module's Dockerfile, pinned by digest (<repo>@sha256:<digest>). Required when enabled."
  type        = string
  default     = null

  validation {
    condition     = !var.enabled || can(regex("@sha256:[0-9a-f]{64}$", var.image))
    error_message = "image must be pinned by digest when enabled."
  }
}

variable "idle_timeout_seconds" {
  description = "ALB idle timeout: how long a request may wait for the gateway's answer."
  type        = number
  default     = 60
}

variable "rate_limit_per_ip_per_5min" {
  description = "Requests per client IP over 300 seconds. 30000 (~100 RPS) is far above one wallet's sync, which also leaves room for users behind one NAT, and is a tenth of the gateway's default shared budget."
  type        = number
  default     = 30000
}

variable "desired_count" {
  type    = number
  default = 2
}

variable "vpc_cidr" {
  type    = string
  default = "10.90.0.0/16"
}

variable "tags" {
  type    = map(string)
  default = {}
}
