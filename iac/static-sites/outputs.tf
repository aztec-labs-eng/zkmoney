output "auth_web" {
  description = "Auth hosting outputs for publication, delivery checks, and later DNS cutover."
  value = local.production ? {
    bucket              = module.auth_web[0].bucket_id
    bucket_arn          = module.auth_web[0].bucket_arn
    distribution_id     = module.auth_web[0].distribution_id
    distribution_arn    = module.auth_web[0].distribution_arn
    distribution_domain = module.auth_web[0].distribution_domain
    hosted_zone_id      = module.auth_web[0].hosted_zone_id
  } : null
}
