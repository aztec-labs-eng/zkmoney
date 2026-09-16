output "account_generation_bootstrap" {
  value = var.env == "staging" ? {
    vpc_id                  = module.core.vpc_id
    subnet_ids              = module.core.private_subnet_ids
    cluster_arn             = module.core.ecs_cluster_arn
    execution_role_arn      = module.core.ecs_task_execution_role_arn
    security_group_id       = module.core.ecs_tasks_security_group_id
    listener_arn            = module.core.alb_https_listener_arn
    alb_dns_name            = module.core.alb_dns_name
    certificate_arn         = aws_acm_certificate_validation.edge.certificate_arn
    web_acl_arn             = module.waf_cloudfront.web_acl_arn
    zone_id                 = data.aws_route53_zone.service.zone_id
    domain_owner_key_arn    = one(module.account_service_domain_owner[*].key_arn)
    runtime_secret_arns     = [module.secrets["common"].arn_pattern, module.secrets["common"].path_arn, module.secrets["account-service"].arn_pattern, module.secrets["account-service"].path_arn]
    origin_secret_parameter = one(aws_ssm_parameter.account_generation_origin[*].name)
  } : null
}

resource "random_password" "account_generation_origin" {
  count   = var.env == "staging" ? 1 : 0
  length  = 48
  special = false
}

resource "aws_ssm_parameter" "account_generation_origin" {
  count = var.env == "staging" ? 1 : 0
  name  = "/obsidion/staging/account-generations/origin-secret"
  type  = "SecureString"
  value = random_password.account_generation_origin[0].result

  lifecycle {
    precondition {
      condition     = var.domain_owner_key_mode == "kms"
      error_message = "Account generations require the KMS signer."
    }
  }
}
