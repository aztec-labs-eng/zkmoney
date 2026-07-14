variable "name" {
  description = "Function name. Conventionally <project>-<tier>-<purpose>, e.g. obsidion-staging-mailgun-deliver."
  type        = string
}

# ─── Source: pass exactly one of (zip_path + handler + runtime) or image_uri ─

variable "zip_path" {
  description = "Path to a pre-built zip on disk. Used when packaging the Lambda as a zip rather than a container image."
  type        = string
  default     = null
}

variable "zip_source_hash" {
  description = "filebase64sha256() of the zip — forces TF to detect code updates. Pass `data.archive_file.this.output_base64sha256` or compute via filebase64sha256() at the caller."
  type        = string
  default     = null
}

variable "handler" {
  description = "Module.export entry, e.g. index.handler. Required for zip packaging."
  type        = string
  default     = null
}

variable "runtime" {
  description = "Lambda runtime, e.g. nodejs20.x. Required for zip packaging."
  type        = string
  default     = null
}

variable "image_uri" {
  description = "Container image URI (ECR). When set, takes precedence over zip vars."
  type        = string
  default     = null
}

# ─── SQS event source ────────────────────────────────────────────────────────

variable "queue_arn" {
  description = "ARN of the SQS queue this Lambda drains."
  type        = string
}

variable "batch_size" {
  description = "Max messages per invocation. SQS FIFO caps at 10."
  type        = number
  default     = 10
}

variable "batching_window_seconds" {
  description = "How long Lambda waits to fill a batch before invoking. 0 = invoke immediately on first message."
  type        = number
  default     = 0
}

# ─── Function config ─────────────────────────────────────────────────────────

variable "memory_mb" {
  type    = number
  default = 256
}

variable "timeout_seconds" {
  type    = number
  default = 30
}

variable "env" {
  type    = map(string)
  default = {}
}

variable "runtime_secret_arns" {
  description = "Optional list of SSM Parameter Store ARN patterns this Lambda's role can read (typically [common.arn_pattern, service.arn_pattern])."
  type        = list(string)
  default     = []
}

variable "reserved_concurrency" {
  description = "Cap on concurrent invocations. Useful for rate-limiting calls to a flaky downstream (e.g. Mailgun's per-account quota)."
  type        = number
  default     = -1 # unreserved
}

# ─── Optional VPC attachment ─────────────────────────────────────────────────

variable "subnet_ids" {
  description = "Private subnets if the Lambda needs VPC reachability (e.g. RDS, internal ALB). Leave empty for outbound-internet-only consumers."
  type        = list(string)
  default     = []
}

variable "security_group_ids" {
  description = "Required when subnet_ids is non-empty."
  type        = list(string)
  default     = []
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "tags" {
  type    = map(string)
  default = {}
}
