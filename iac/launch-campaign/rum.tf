locals {
  # Stage the monitor before production. Collection remains a separate, fail-closed switch because
  # the campaign's current consent decision covers only identifier-free count pings, not RUM.
  rum_enabled            = var.environment == "staging"
  rum_collection_enabled = false
  campaign_rum_name      = "launch-campaign-${var.environment}"
  campaign_rum_domains   = distinct(concat([local.site_host], var.site_aliases))
  campaign_rum_tags = {
    component   = "observability"
    environment = var.environment
  }
}

module "campaign_rum" {
  count  = local.rum_enabled ? 1 : 0
  source = "../modules/lib/web-rum-monitor"

  name                = local.campaign_rum_name
  domains             = slice(local.campaign_rum_domains, 0, min(5, length(local.campaign_rum_domains)))
  session_sample_rate = 1.0
  tags                = local.campaign_rum_tags
}
