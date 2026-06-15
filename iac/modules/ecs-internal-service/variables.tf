variable "name" {
  description = "Service slug. Becomes the Cloud Map record (e.g. bridge-relayer.<namespace>)."
  type        = string
}

variable "name_prefix" {
  description = "Tier-scoped prefix, e.g. obsidion-staging."
  type        = string
}

# ─── Image / runtime ─────────────────────────────────────────────────────────

variable "image" {
  description = "Full image URI with tag."
  type        = string
}

variable "command" {
  description = "Override the image's default CMD. Null = use the image default."
  type        = list(string)
  default     = null
}

variable "container_port" {
  description = "Port the container listens on. Cloud Map publishes this in SRV records; A records resolve to task IPs (callers use the well-known port directly via the URL)."
  type        = number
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
  type    = map(string)
  default = {}
}

variable "runtime_secret_arns" {
  description = "List of SSM Parameter Store ARN patterns the task role can read (typically [common.arn_pattern, service.arn_pattern])."
  type        = list(string)
  default     = []
}

# ─── Service ─────────────────────────────────────────────────────────────────

variable "desired_count" {
  description = "Default 1. Internal services backing singleton state machines (relayer with L1 nonce in flight) shouldn't be replicated until C.11 advisory-lock leader election."
  type        = number
  default     = 1
}

variable "is_critical" {
  description = "True (default) = pin all replicas to FARGATE, no Spot."
  type        = bool
  default     = true
}

variable "container_health_check" {
  description = "Container-side healthcheck. Defaults to the standard /health probe on the service port if not overridden."
  type = object({
    command     = list(string)
    interval    = number
    timeout     = number
    retries     = number
    startPeriod = optional(number)
  })
  default = null
}

variable "container_start_period_seconds" {
  description = "Container healthCheck.startPeriod for the default health check. Bumped to 120s to cover slow boots (bridge-relayer recoverIncompleteJobs, registry fetch)."
  type        = number
  default     = 120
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

variable "cloudmap_namespace_id" {
  description = "ID of a `cloudmap-namespace` module instance."
  type        = string
}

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
