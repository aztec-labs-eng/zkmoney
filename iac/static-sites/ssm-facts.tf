locals {
  ssm_facts = local.production ? {
    "bucket"              = module.auth_web[0].bucket_id
    "distribution-id"     = module.auth_web[0].distribution_id
    "distribution-domain" = module.auth_web[0].distribution_domain
  } : {}
}

resource "aws_ssm_parameter" "auth_web_fact" {
  for_each = local.ssm_facts

  name  = "/obsidion/${var.environment}/facts/static-sites/auth-web/${each.key}"
  type  = "String"
  value = each.value
}

resource "aws_ssm_parameter" "sites" {
  count = local.production ? 1 : 0
  name  = "/obsidion/${var.environment}/facts/static-sites/sites"
  type  = "String"
  value = jsonencode({
    "auth-web" = {
      bucket          = module.auth_web[0].bucket_id
      distribution_id = module.auth_web[0].distribution_id
    }
  })
}
