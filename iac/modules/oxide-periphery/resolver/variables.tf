variable "aws_region" { type = string }
variable "environment" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,14}[a-z0-9]$", var.environment))
    error_message = "environment must be a 2-16 character lowercase DNS label ending with a letter or digit."
  }
}
variable "operator_id" {
  type = string
  validation {
    # The operator_id grammar of deployer/src/lib/unit_id.ts.
    condition     = can(regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?$", var.operator_id)) && length(var.operator_id) <= 32
    error_message = "operator_id must be a lowercase DNS label, at most 32 characters."
  }
}
variable "db_name" {
  type    = string
  default = "resolver"
}
variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}
variable "db_engine_version" {
  type    = string
  default = "17.11"
}
variable "db_allocated_storage_gb" {
  type    = number
  default = 20
}
variable "valkey_node_type" {
  type    = string
  default = "cache.t4g.micro"
}
variable "valkey_engine_version" {
  type    = string
  default = "8.2"
}
variable "bootstrap_enabled" {
  type    = bool
  default = false
}
variable "bootstrap_instance_type" {
  type    = string
  default = "t3.micro"
}
variable "log_retention_days" {
  type    = number
  default = 30
}
variable "zone_id" { type = string }
variable "public_domain" { type = string }
variable "origin_domain" { type = string }
variable "alarm_topic_arn" { type = string }
variable "api_burst_limit" {
  type    = number
  default = 50
}
variable "api_rate_limit" {
  type    = number
  default = 25
}
variable "waf_ip_rate_limit" {
  type    = number
  default = 1000
}
variable "db_connection_alarm_threshold" {
  type    = number
  default = 50
}
variable "target" {
  description = "The wallet target. Every AWS name follows it; metrics keep the Oxide environment."
  type        = string
}
variable "network" {
  description = "The tier's app VPC: the gateway and the bootstrap host run in service_subnet_ids, the database, proxy and Valkey in data_subnet_ids."
  type = object({
    vpc_id             = string
    public_subnet_ids  = list(string)
    service_subnet_ids = list(string)
    data_subnet_ids    = list(string)
  })
}
variable "repository" {
  description = "ECR repository of the resolver-service image."
  type        = object({ url = string, arn = string })
}
variable "shared_secret_arns" {
  description = "Shared Secrets Manager containers of the Oxide environment, keyed by the ref names in env.json."
  type        = map(string)
}
variable "shared_secrets_kms_key_arn" { type = string }
variable "otel_collector" {
  description = "The environment's OTel collector: the OTLP/HTTP metrics URL and the security group producers send to."
  type        = object({ metrics_endpoint_url = string, security_group_id = string })
}

# The gateway's release, which the handover indexer shares. Null creates the foundation only: the gateway needs the
# image and the deployed contracts.
variable "gateway" {
  type = object({
    image_digest            = string
    name_registry_address   = string
    resolver_address        = string
    operator_address        = string
    deposit_token_addresses = list(string)
  })
  default = null
  validation {
    condition     = var.gateway == null || can(regex("^sha256:[a-f0-9]{64}$", var.gateway.image_digest))
    error_message = "image_digest must be an immutable sha256 digest."
  }
  validation {
    condition     = var.gateway == null || try(length(var.gateway.deposit_token_addresses) > 0 && alltrue([for a in var.gateway.deposit_token_addresses : can(regex("^0x[0-9a-fA-F]{40}$", a))]), false)
    error_message = "At least one Ethereum deposit token address is required."
  }
  validation {
    condition     = var.gateway == null || try(can(regex("^0x[0-9a-fA-F]{40}$", var.gateway.operator_address)), false)
    error_message = "operator_address must be the operator's Ethereum address."
  }
}
variable "db_schema" {
  type    = string
  default = "resolver"
  validation {
    condition     = can(regex("^[a-z][a-z0-9_]{0,62}$", var.db_schema))
    error_message = "db_schema must be a lowercase SQL identifier."
  }
}
variable "gateway_memory_mb" {
  type    = number
  default = 4096
}
variable "gateway_timeout_seconds" {
  type = number
  # Must finish before the HTTP API integration timeout (api_integration_timeout_ms, default 29000).
  default = 28
  validation {
    condition     = var.gateway_timeout_seconds >= 1 && var.gateway_timeout_seconds <= 29
    error_message = "Gateway timeout must fit inside the HTTP API deadline."
  }
}
variable "gateway_reserved_concurrency" {
  description = "The most resolves that the gateway runs at the same time. Requests above it get a Lambda throttle 503."
  type        = number
  validation {
    condition     = var.gateway_reserved_concurrency >= 1 && floor(var.gateway_reserved_concurrency) == var.gateway_reserved_concurrency
    error_message = "gateway_reserved_concurrency must be a whole number of at least 1."
  }
}
variable "gateway_provisioned_concurrency" {
  description = "The gateway executions that the live alias keeps initialized, so that resolves skip the cold start. 0 provisions none."
  type        = number
  default     = 0
  validation {
    condition     = var.gateway_provisioned_concurrency >= 0 && floor(var.gateway_provisioned_concurrency) == var.gateway_provisioned_concurrency
    error_message = "gateway_provisioned_concurrency must be a whole number of at least 0."
  }
}
variable "gateway_prover_threads" {
  type    = number
  default = 2
}
variable "api_integration_timeout_ms" {
  type    = number
  default = 29000
  validation {
    condition     = var.api_integration_timeout_ms >= 50 && var.api_integration_timeout_ms <= 30000
    error_message = "HTTP API integration timeout must be 50-30000 ms."
  }
}
variable "requests_per_hour" {
  type    = number
  default = 100
}
variable "permissions_boundary_arn" {
  description = "Permissions boundary of every IAM role here. Null leaves the roles without one."
  type        = string
  default     = null
}
