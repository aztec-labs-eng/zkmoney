variable "environment" {
  description = "Which tier this run shapes: staging or prod. No default — every invocation says which."
  type        = string

  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment must be \"staging\" or \"prod\"."
  }
}

# The interlock: `-var environment=<x>` against the other tier's credentials or backend must die
# before anything is planned. A postcondition (not a `check` block) so the failure is an error.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == (var.environment == "prod" ? "478111025638" : "482881544723")
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account. Wrong -var environment for these credentials (or vice versa)."
    }
  }
}

locals {
  # Suffix == zone in both tiers; prod is the apex, staging a delegated subzone.
  service_domain_zone = var.environment == "prod" ? "zk.money" : "staging.zk.money"
  downloads_host      = "dl.${local.service_domain_zone}"
  bucket_name         = coalesce(var.desktop_downloads_bucket_name, "obsidion-${var.environment}-desktop-downloads")
}

# Staging serves pre-releases, prod serves full releases: publish-desktop-cdn.yml routes on the
# release event's `prerelease` flag, so the two distributions carry different channels of the same
# installers rather than duplicating one.
module "desktop_downloads" {
  source = "../modules/desktop-downloads"

  bucket_name         = local.bucket_name
  aliases             = [local.downloads_host]
  acm_certificate_arn = aws_acm_certificate_validation.downloads.certificate_arn
}
