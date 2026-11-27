locals {
  target     = jsondecode(file("${path.module}/../../targets/${var.environment}.json"))
  tier       = local.target.tier
  account_id = local.target.awsAccountId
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
