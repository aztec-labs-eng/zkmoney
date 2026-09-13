locals {
  web_wallet_rum_name = "${local.name_prefix}-web-wallet"
  web_wallet_rum_tags = {
    component   = "observability"
    environment = var.env
  }
}

module "web_wallet_rum" {
  count  = var.enable_web_wallet && var.web_wallet_rum_enabled ? 1 : 0
  source = "../lib/web-rum-monitor"

  name                = local.web_wallet_rum_name
  domains             = ["wallet.${var.service_domain_zone}"]
  session_sample_rate = var.web_wallet_rum_session_sample_rate
  tags                = local.web_wallet_rum_tags
}
