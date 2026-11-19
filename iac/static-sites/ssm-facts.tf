locals {
  ssm_facts = local.production ? {
    "bucket"              = module.auth_web[0].bucket_id
    "distribution-id"     = module.auth_web[0].distribution_id
    "distribution-domain" = module.auth_web[0].distribution_domain
  } : {}
}

resource "aws_ssm_parameter" "auth_web_fact" {
  for_each   = local.ssm_facts
  depends_on = [aws_s3_object.auth_web]

  name  = "/obsidion/${var.environment}/facts/static-sites/auth-web/${each.key}"
  type  = "String"
  value = each.value
}
