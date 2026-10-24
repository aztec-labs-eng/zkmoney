variable "name_prefix" {
  description = "Prefix for all resource names. Typically <project>-<tier>, e.g. obsidion-staging."
  type        = string
}

# ─── VPC ─────────────────────────────────────────────────────────────────────

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "azs" {
  description = "Two AZs in the target region. Must be exactly two — module wires subnets and the RDS subnet group around that count."
  type        = list(string)
  validation {
    condition     = length(var.azs) == 2
    error_message = "Exactly two AZs required."
  }
}

variable "public_subnet_cidrs" {
  description = "Public subnet CIDRs, one per AZ in the same order."
  type        = list(string)
  default     = ["10.0.0.0/24", "10.0.1.0/24"]
}

variable "private_subnet_cidrs" {
  description = "Private subnet CIDRs, one per AZ in the same order."
  type        = list(string)
  default     = ["10.0.10.0/24", "10.0.11.0/24"]
}

variable "single_nat_gateway" {
  description = "True = one NAT gateway in the first AZ (cheaper, single point of failure). False = one per AZ. Staging defaults to true; flip for prod."
  type        = bool
  default     = true
}

# ─── ALB ─────────────────────────────────────────────────────────────────────

variable "alb_certificate_arn" {
  description = "ACM certificate ARN in this region for the HTTPS listener."
  type        = string
}

variable "alb_idle_timeout_seconds" {
  type    = number
  default = 60
  # nullable=false: callers pass null to mean "use this default".
  nullable = false
}

variable "alb_logs_bucket" {
  description = "Optional S3 bucket name for ALB access logs. Null = no logs."
  type        = string
  default     = null
}

variable "alb_ingress_prefix_list_ids" {
  description = <<-EOT
    Restrict ALB ingress on 80/443 to these AWS-managed prefix lists.
    Empty list (default) = world-open (0.0.0.0/0), suitable for the
    bring-up phase. In production-shape deployments, pass the CloudFront
    origin-facing prefix list (`com.amazonaws.global.cloudfront.origin-facing`)
    via `data.aws_ec2_managed_prefix_list` so the ALB only accepts
    connections proxied through CloudFront edge nodes; direct ALB
    hostname hits get TCP RST.
  EOT
  type        = list(string)
  default     = []
}

# ─── RDS ─────────────────────────────────────────────────────────────────────

variable "db_monitoring_enabled" {
  type    = bool
  default = true
}

variable "db_engine_version" {
  type = string
  # Bare major: AWS retires minors, the provider suppresses prefix-match diffs, and
  # auto_minor_version_upgrade keeps it patched. Pin an exact minor only for an app-level incompat.
  default = "16"
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 20
}

variable "db_max_allocated_storage_gb" {
  description = "Storage autoscaling cap. Set equal to allocated to disable."
  type        = number
  default     = 100
}

variable "db_multi_az" {
  description = "Synchronous standby in a second AZ. False for staging (cost), true for prod."
  type        = bool
  default     = false
}

variable "db_apply_immediately" {
  description = "Apply instance changes at terraform apply instead of the next maintenance window."
  type        = bool
  default     = false
}

variable "db_master_username" {
  type    = string
  default = "obsidion_admin"
}

variable "db_backup_retention_days" {
  type    = number
  default = 7
}

variable "db_deletion_protection" {
  type    = bool
  default = true
}

variable "db_skip_final_snapshot" {
  description = "Skip the final snapshot on destroy. Only acceptable for staging; never flip to true on prod."
  type        = bool
  default     = false
}

# ─── ECS ─────────────────────────────────────────────────────────────────────

variable "ecs_enable_container_insights" {
  type    = bool
  default = true
}

variable "ecs_enable_fargate_spot" {
  description = "Add FARGATE_SPOT as a capacity provider. OK for staging HTTP services; the bridge-relayer service should still pin to FARGATE in its own service config."
  type        = bool
  default     = true
  # nullable=false: callers pass null to mean "use this default".
  nullable = false
}

# ─── Tagging ─────────────────────────────────────────────────────────────────

variable "tags" {
  type    = map(string)
  default = {}
}
