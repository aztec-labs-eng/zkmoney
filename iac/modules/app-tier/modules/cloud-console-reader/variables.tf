variable "name_prefix" {
  description = "Tier resource prefix, e.g. obsidion-staging. Names the reader role and the key alias."
  type        = string
}

variable "console_task_role_arn" {
  description = "Exact ARN of the cloud-console ECS task role. It is the only principal that can assume the reader role."
  type        = string

  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+$", var.console_task_role_arn))
    error_message = "console_task_role_arn must be one exact IAM role ARN, without wildcards."
  }
}

variable "parameter_name" {
  description = "Exact SSM parameter name that holds the reader credential JSON. An operator writes the value; Terraform does not create the parameter."
  type        = string

  # The shared ECS execution role, the bastion and the staging plan role can read /obsidion/*. SSM
  # reserves names whose first segment starts with aws or ssm, in any case.
  # cloud-console-reader-secret.sh keeps its rotation locks under /cloud-console-reader-rotation-lock.
  validation {
    condition = (
      can(regex("^(/[A-Za-z0-9_-]+)+$", var.parameter_name)) &&
      !startswith(var.parameter_name, "/obsidion/") &&
      !can(regex("(?i)^/(aws|ssm)", var.parameter_name)) &&
      !can(regex("^/cloud-console-reader-rotation-lock(/|$)", var.parameter_name))
    )
    error_message = "parameter_name must be an absolute SSM path of [A-Za-z0-9_-] segments, outside /obsidion/ and /cloud-console-reader-rotation-lock, and not starting with aws or ssm."
  }
}

variable "console_environment_id" {
  description = "Stable console registry id for this database, e.g. staging."
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,47}$", var.console_environment_id))
    error_message = "console_environment_id must match ^[a-z][a-z0-9-]{0,47}$, the console registry rule."
  }
}

variable "console_environment_label" {
  description = "Console registry label for this database."
  type        = string

  validation {
    condition     = length(var.console_environment_label) > 0 && length(var.console_environment_label) <= 80
    error_message = "console_environment_label must have 1 to 80 characters."
  }
}

variable "report_environment" {
  description = "Report classification of this database: staging or production."
  type        = string

  validation {
    condition     = contains(["staging", "production"], var.report_environment)
    error_message = "report_environment must be staging or production."
  }
}

variable "tags" {
  type    = map(string)
  default = {}
}
