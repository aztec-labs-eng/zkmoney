terraform {
  required_version = ">= 1.10.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

locals {
  # Every resource name starts with the unit's full name. Names with an AWS limit of 64 characters or fewer use
  # the short form: the full name when it fits in 24 characters, otherwise a hashed prefix of it.
  name      = "zkmoney-relayer-${var.target}-${var.relayer_id}"
  short     = length(local.name) <= 24 ? local.name : "${substr(local.name, 0, 17)}-${substr(sha1(local.name), 0, 6)}"
  image_uri = "${var.repository.url}@${var.image_digest}"
}
