terraform {
  required_version = ">= 1.7.0"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0", configuration_aliases = [aws.use1] }
    random  = { source = "hashicorp/random", version = "~> 3.6" }
    archive = { source = "hashicorp/archive", version = "~> 2.7" }
  }
}

locals {
  # Every resource name starts with the unit's full name. Names with an AWS limit of 64 characters or fewer use
  # the short form: the full name when it fits in 24 characters, otherwise a hashed prefix of it.
  name  = "zkmoney-resolver-${var.target}-${var.operator_id}"
  short = length(local.name) <= 24 ? local.name : "${substr(local.name, 0, 16)}-${substr(sha1(local.name), 0, 6)}"
}
