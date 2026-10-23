variable "installation" {
  type    = string
  default = null

  validation {
    condition     = var.installation == null ? true : can(regex("^[a-z]([a-z0-9-]{0,18}[a-z0-9])?$", var.installation))
    error_message = "installation must be a lowercase slug of at most 20 characters."
  }
}

variable "profile_generation" {
  type    = string
  default = null

  validation {
    condition     = var.profile_generation == null ? true : contains(["v5", "v6"], var.profile_generation)
    error_message = "profile_generation must be v5 or v6."
  }
}

variable "installation_listener_priority" {
  type    = number
  default = null

  validation {
    condition = var.installation_listener_priority == null ? true : (
      var.installation_listener_priority >= 1000 && var.installation_listener_priority <= 49998 && floor(var.installation_listener_priority) == var.installation_listener_priority
    )
    error_message = "Named installations reserve two priorities beginning at an integer from 1000 to 49998."
  }
}

data "aws_ssm_parameter" "foundation" {
  count           = var.installation == null ? 0 : 1
  name            = "/obsidion/${var.environment}/facts/foundation"
  with_decryption = false
}

locals {
  installation_domain = var.installation == null ? null : "${var.installation}.${var.environment}.zk.money"
  installation_prefix = "/obsidion/${var.environment}${var.installation == null ? "" : "/deployments/${var.installation}"}"
}

resource "terraform_data" "installation_policy" {
  lifecycle {
    precondition {
      condition     = var.installation == null || (var.environment == "dev" && var.profile_generation != null && var.installation_listener_priority != null)
      error_message = "Named installations require dev, an explicit generation, and a registered listener priority."
    }
  }
}

variable "installation_registration_mode" {
  type    = string
  default = "campaign"
  validation {
    condition     = contains(["campaign", "test"], var.installation_registration_mode)
    error_message = "installation_registration_mode must be campaign or test."
  }
}
