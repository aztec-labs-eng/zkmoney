variable "name" {
  description = "Worker slug, used in resource names. Distinct from the HTTP service it accompanies (e.g. ens-gateway-poller, not ens-gateway)."
  type        = string
}

variable "name_prefix" {
  description = "Tier-scoped prefix, e.g. obsidion-staging."
  type        = string
}

# ─── Image / runtime ─────────────────────────────────────────────────────────

variable "image" {
  description = "Full image URI with tag. Often shares the image with an `ecs-service` HTTP companion, distinguished by a different `command`."
  type        = string
}

variable "command" {
  description = "Override the image's default CMD. Use to point a shared image at a worker entry point (e.g. [\"node\", \"--import\", \"tsx\", \"poller.ts\"])."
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
  description = "Replica count. Default 1 — workers are typically singletons (cursor advancement, in-flight job state). Bump only after a leader-election story exists (C.11)."
  type        = number
  default     = 1
}

variable "is_critical" {
  description = "True (default) = pin all replicas to FARGATE, no Spot. Workers are singletons whose mid-task interruption is expensive — keep this true."
  type        = bool
  default     = true
}

variable "container_health_check" {
  description = "Optional container-side healthcheck. Workers don't have HTTP /health; if the worker exposes any port (e.g. for prometheus), wire it here. Null = no check."
  type = object({
    command  = list(string)
    interval = number
    timeout  = number
    retries  = number
  })
  default = null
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
