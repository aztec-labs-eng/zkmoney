variable "name" {
  description = "Task slug, used in resource names. e.g. email-registry-jwk-cron."
  type        = string
}

variable "name_prefix" {
  description = "Tier-scoped prefix, e.g. obsidion-staging."
  type        = string
}

# ─── Image / runtime ─────────────────────────────────────────────────────────

variable "image" {
  description = "Full image URI with tag. Typically shares the image with a long-lived companion (e.g. email-registry's HTTP service), with `command` selecting the cron entry point."
  type        = string
}

variable "command" {
  description = "Override the image's default CMD to point at the cron entry point (e.g. [\"node\", \"--import\", \"tsx\", \"jwk-cron.ts\"])."
  type        = list(string)
  default     = null
}

variable "cpu" {
  type    = number
  default = 256
}

variable "memory" {
  type    = number
  default = 512
}

variable "env" {
  description = "Plain env vars. The task entry point should detect ONE_SHOT=true and exit after a single iteration — that contract belongs to the application code, not this module."
  type        = map(string)
  default     = {}
}

variable "runtime_secret_arns" {
  description = "List of SSM Parameter Store ARN patterns the task role can read (typically [common.arn_pattern, service.arn_pattern])."
  type        = list(string)
  default     = []
}

# ─── Schedule ────────────────────────────────────────────────────────────────

variable "schedule_expression" {
  description = "EventBridge Scheduler expression. Either `rate(...)` or `cron(...)`. Examples: `cron(0 * * * ? *)` (hourly on the hour), `rate(1 hour)`."
  type        = string
}

variable "schedule_state" {
  description = "ENABLED (default) starts firing immediately. DISABLED is useful for staged rollouts."
  type        = string
  default     = "ENABLED"
}

variable "max_concurrent_runs" {
  description = "Concurrency cap on the scheduler. Default 1 — if a sync overruns its hourly slot we'd rather skip the next fire than pile up duplicate work."
  type        = number
  default     = 1
}

# ─── Wiring ──────────────────────────────────────────────────────────────────

variable "vpc_id" { type = string }
variable "subnet_ids" {
  description = "Private subnet IDs."
  type        = list(string)
}
variable "ecs_cluster_arn" { type = string }
variable "ecs_task_execution_role_arn" { type = string }
variable "ecs_tasks_security_group_id" { type = string }

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "track_deployed_image" {
  description = "When true, ignore var.image and reuse the image from the family's latest ACTIVE task-definition revision. CI deploy workflows register new revisions outside Terraform; without this, an apply with a stale image var silently rolls the service back. Terraform keeps owning everything else in the task definition (cpu/memory/env/secrets). MUST be false on first bring-up — the data source fails when the family does not exist yet."
  type        = bool
  default     = false
}
