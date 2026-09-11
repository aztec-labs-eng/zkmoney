variable "region" { type = string }
variable "host" { type = string }
variable "zone_id" { type = string }
variable "vpc_id" { type = string }
variable "public_subnet_ids" { type = list(string) }
variable "private_subnet_ids" { type = list(string) }
variable "alb_certificate_arn" { type = string }
variable "edge_certificate_arn" { type = string }
variable "image_tag" { type = string }
variable "origin_verify_secret" {
  type      = string
  sensitive = true
  validation {
    condition     = length(var.origin_verify_secret) >= 32
    error_message = "Use an independent origin secret of at least 32 characters."
  }
}
variable "reader_parameter_arns" {
  type    = list(string)
  default = []
}
variable "reader_role_arns" {
  type    = list(string)
  default = []
}
variable "kms_key_arns" { type = list(string) }
variable "database_cidrs" {
  description = "Verified private destination ranges after routing/overlap review."
  type        = list(string)
}
variable "deployment_ready" {
  description = "Enable only after image, secrets, Google setup and private routes have been verified."
  type        = bool
  default     = false
}
variable "replicas" {
  type    = number
  default = 1
  validation {
    condition     = var.replicas >= 1 && var.replicas <= 3 && floor(var.replicas) == var.replicas
    error_message = "Use one to three replicas and budget three connections per environment per replica."
  }
}

variable "tags" {
  type    = map(string)
  default = {}
}
