variable "generation" {
  type = string
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{0,23}$", var.generation))
    error_message = "Use a generation of 1 to 24 lowercase letters, digits or hyphens."
  }
}

variable "image" {
  type = string
  validation {
    condition     = can(regex("^482881544723\\.dkr\\.ecr\\.eu-west-2\\.amazonaws\\.com/[a-z0-9/_-]+@sha256:[0-9a-f]{64}$", var.image))
    error_message = "Use a digest-pinned image in the staging account and region."
  }
}

variable "profile_sha256" {
  type = string
  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.profile_sha256))
    error_message = "Use the exact profile SHA-256."
  }
}

variable "profile_version" {
  type = string
  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+\\.[0-9]+$", var.profile_version))
    error_message = "Use the profile version."
  }
}

variable "listener_priority" {
  type = number
  validation {
    condition     = var.listener_priority >= 1000 && var.listener_priority <= 49999 && floor(var.listener_priority) == var.listener_priority
    error_message = "Choose an unused ALB listener priority between 1000 and 49999."
  }
}

variable "active_task_definition" {
  type     = string
  default  = null
  nullable = true
}

variable "origin_verify_secret" {
  type      = string
  sensitive = true
  validation {
    condition     = can(regex("^[A-Za-z0-9]{48}$", var.origin_verify_secret))
    error_message = "Use the staging account-generation origin secret."
  }
}

variable "bootstrap" {
  type = object({
    vpc_id               = string
    subnet_ids           = list(string)
    cluster_arn          = string
    execution_role_arn   = string
    security_group_id    = string
    listener_arn         = string
    alb_dns_name         = string
    certificate_arn      = string
    web_acl_arn          = string
    zone_id              = string
    domain_owner_key_arn = string
    runtime_secret_arns  = list(string)
  })
}

variable "registration_fee" {
  type = string
  validation {
    condition     = can(regex("^[0-9]+$", var.registration_fee))
    error_message = "Use the reviewed registration fee in wei."
  }
}
variable "registration_min" {
  type = string
  validation {
    condition     = can(regex("^[0-9]+$", var.registration_min))
    error_message = "Use the reviewed registration minimum in wei."
  }
}
