variable "name_prefix" {
  description = "Prefix applied to instance/SG/role names. Defaults to `dev` because this module is dev-tier-only."
  type        = string
  default     = "dev"
}

variable "aws_region" {
  description = "Region the host runs in. Used to scope the instance profile's secretsmanager:GetSecretValue ARN."
  type        = string
}

variable "instance_type" {
  description = "EC2 instance type. t3.medium is the doc-stipulated minimum for image builds; size up if compose builds run slow."
  type        = string
  default     = "t3.medium"
}

variable "root_volume_size" {
  description = "Root volume size in GB. The compose stack builds images on the host (no registry) and persists Postgres data via a named volume backed by the root disk."
  type        = number
  default     = 50
}

variable "tags" {
  description = "Extra tags merged on top of the AWS provider's default_tags."
  type        = map(string)
  default     = {}
}
