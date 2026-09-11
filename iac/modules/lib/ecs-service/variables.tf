variable "name" {
  description = "Service slug, used in resource names and the ALB target group."
  type        = string
}

variable "name_prefix" {
  description = "Tier-scoped prefix to disambiguate resources across staging/prod, e.g. obsidion-staging."
  type        = string
}

# ─── Image / runtime ─────────────────────────────────────────────────────────

variable "image" {
  description = "Full image URI with tag (e.g. 123.dkr.ecr.us-east-1.amazonaws.com/obsidion-staging-fees:abc1234)."
  type        = string
}

variable "container_port" {
  type = number
}

variable "cpu" {
  description = "Fargate CPU units. 256 = 0.25 vCPU. Stick small unless profiling says otherwise."
  type        = number
  default     = 256
}

variable "memory" {
  description = "Fargate memory in MiB. 512 = 0.5 GB."
  type        = number
  default     = 512
}

variable "env" {
  description = "Environment variables exposed to the container."
  type        = map(string)
  default     = {}
}

variable "runtime_secret_arns" {
  description = "List of SSM Parameter Store ARN patterns the task role can read (typically [common.arn_pattern, service.arn_pattern]). Granted to the task role for runtime fetching by the loader at packages/backend/src/secrets/."
  type        = list(string)
  default     = []
}

# ─── Scaling ─────────────────────────────────────────────────────────────────

variable "desired_count" {
  description = "Initial replica count. Autoscaling is configured around this."
  type        = number
  default     = 1
}

variable "autoscale" {
  description = "CPU-target autoscaling bounds. Set min == max to disable scaling."
  type = object({
    min        = number
    max        = number
    target_cpu = number
  })
  default = {
    min        = 1
    max        = 4
    target_cpu = 60
  }
}

variable "is_critical" {
  description = "True = pin all replicas to FARGATE (no Spot). False = base on FARGATE, scale on FARGATE_SPOT. Set true for the bridge-relayer; the rest can default false."
  type        = bool
  default     = false
}

# ─── ALB ─────────────────────────────────────────────────────────────────────

variable "listener_rule" {
  description = "ALB routing condition. Provide host_headers OR path_patterns (or both)."
  type = object({
    host_headers  = optional(list(string), [])
    path_patterns = optional(list(string), [])
    priority      = number
  })
}

variable "origin_verify_secret" {
  description = "When non-empty, the ALB listener rule additionally requires the `x-origin-verify` header to equal this value. CloudFront injects it as a custom origin header, so only traffic through our distribution is routed; a direct ALB hit matches no rule and falls through to the listener's 404. Empty = host-header match only."
  type        = string
  default     = ""
  sensitive   = true
}

variable "healthcheck_path" {
  type    = string
  default = "/health"
}

variable "deregistration_delay_seconds" {
  description = "Connection draining on task deregistration. Lower than the 300s default so Spot reclaims drain faster."
  type        = number
  default     = 30
}

variable "health_check_grace_period_seconds" {
  description = "ECS service grace period before failed healthchecks count. Default 300s for PXE/registry slow boots; tune up for heavier services."
  type        = number
  default     = 300
}

variable "container_start_period_seconds" {
  description = "Container-level healthCheck.startPeriod. Aligned with health_check_grace_period_seconds; raise both together."
  type        = number
  default     = 120
}

# ─── Wiring (from core-backend outputs) ──────────────────────────────────────

variable "vpc_id" { type = string }
variable "subnet_ids" {
  description = "Private subnet IDs for task ENIs."
  type        = list(string)
}
variable "ecs_cluster_arn" { type = string }
variable "ecs_task_execution_role_arn" { type = string }
variable "ecs_tasks_security_group_id" { type = string }
variable "alb_https_listener_arn" { type = string }

variable "cloudmap_namespace_id" {
  description = "Optional Cloud Map private-DNS namespace id. When set, the service additionally registers as <name>.<namespace> for VPC-internal consumers, alongside the ALB attachment."
  type        = string
  default     = null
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

variable "runtime_kms_key_arns" {
  description = "KMS keys allowed for SSM secret decryption."
  type        = list(string)
  default     = ["*"]
}
variable "runtime_ssm_actions" {
  description = "SSM read operations used by this service's loader."
  type        = list(string)
  default     = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:DescribeParameters"]
}
