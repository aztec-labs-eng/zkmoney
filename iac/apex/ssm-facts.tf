# Facts the site publish script reads (.github/scripts/marketing-web-publish.sh). Only tiers that
# serve the site have them.
locals {
  ssm_facts = !local.serve_site ? {} : {
    "apex/bucket"          = module.apex_tier.site_bucket
    "apex/distribution-id" = module.apex_tier.distribution_id
  }
}

resource "aws_ssm_parameter" "fact" {
  for_each = local.ssm_facts

  name  = "/obsidion/${var.environment}/facts/${each.key}"
  type  = "String"
  value = each.value
}
