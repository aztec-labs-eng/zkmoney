locals {
  tier = var.environment == "devnext" ? "dev" : var.environment

  account_id = {
    dev     = "537528034684"
    staging = "482881544723"
    prod    = "478111025638"
  }[local.tier]
}

# A postcondition, not a `check` block, so a wrong account is an error rather than a warning.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == local.account_id
      error_message = "Credentials are for account ${self.account_id}, not the ${local.tier} account for target ${var.environment}."
    }
  }
}
