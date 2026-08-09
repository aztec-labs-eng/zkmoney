# State moves for the backend-tier extraction: every resource formerly defined
# in this root now lives inside module.backend_tier (paylink additionally moved
# into modules/paylink-api). Pure refactor — the plan against live state must
# show no resource changes. Delete this file once both tiers have applied cleanly
# post-merge.

# ─── Foundation ──────────────────────────────────────────────────────────────

moved {
  from = module.secrets
  to   = module.backend_tier.module.secrets
}

moved {
  from = module.core
  to   = module.backend_tier.module.core
}

moved {
  from = module.ecr
  to   = module.backend_tier.module.ecr
}

moved {
  from = module.ecr_buildcache
  to   = module.backend_tier.module.ecr_buildcache[0]
}

moved {
  from = module.bastion
  to   = module.backend_tier.module.bastion
}

moved {
  from = aws_vpc_security_group_ingress_rule.rds_ingress_from_bastion
  to   = module.backend_tier.aws_vpc_security_group_ingress_rule.rds_ingress_from_bastion
}

moved {
  from = module.waf_cloudfront
  to   = module.backend_tier.module.waf_cloudfront
}

# ─── DNS + certs ─────────────────────────────────────────────────────────────

moved {
  from = aws_acm_certificate.alb
  to   = module.backend_tier.aws_acm_certificate.alb
}

moved {
  from = aws_route53_record.alb_validation
  to   = module.backend_tier.aws_route53_record.alb_validation
}

moved {
  from = aws_acm_certificate_validation.alb
  to   = module.backend_tier.aws_acm_certificate_validation.alb
}

moved {
  from = aws_acm_certificate.edge
  to   = module.backend_tier.aws_acm_certificate.edge
}

moved {
  from = aws_route53_record.edge_validation
  to   = module.backend_tier.aws_route53_record.edge_validation
}

moved {
  from = aws_acm_certificate_validation.edge
  to   = module.backend_tier.aws_acm_certificate_validation.edge
}

# ─── Address registry ────────────────────────────────────────────────────────

moved {
  from = module.address_registry
  to   = module.backend_tier.module.address_registry
}

moved {
  from = aws_route53_record.address_registry
  to   = module.backend_tier.aws_route53_record.address_registry[0]
}

# ─── email-registry ──────────────────────────────────────────────────────────

moved {
  from = module.email_registry
  to   = module.backend_tier.module.email_registry[0]
}

moved {
  from = module.email_registry_jwk_cron
  to   = module.backend_tier.module.email_registry_jwk_cron[0]
}

moved {
  from = module.email_registry_cloudfront
  to   = module.backend_tier.module.email_registry_cloudfront[0]
}

moved {
  from = aws_route53_record.email_registry
  to   = module.backend_tier.aws_route53_record.email_registry[0]
}

# ─── account-service ─────────────────────────────────────────────────────────

moved {
  from = module.account_service
  to   = module.backend_tier.module.account_service
}

moved {
  from = module.account_service_cloudfront
  to   = module.backend_tier.module.account_service_cloudfront
}

moved {
  from = aws_route53_record.account_service
  to   = module.backend_tier.aws_route53_record.account_service[0]
}

# ─── zkmoney-api ─────────────────────────────────────────────────────────────

moved {
  from = module.zkmoney_api
  to   = module.backend_tier.module.zkmoney_api[0]
}

moved {
  from = module.zkmoney_api_cloudfront
  to   = module.backend_tier.module.zkmoney_api_cloudfront[0]
}

moved {
  from = aws_route53_record.zkmoney_api
  to   = module.backend_tier.aws_route53_record.zkmoney_api[0]
}

# ─── paylink (root inline resources → modules/paylink-api) ───────────────────

moved {
  from = module.paylink_table
  to   = module.backend_tier.module.paylink[0].module.table
}

moved {
  from = module.paylink_get
  to   = module.backend_tier.module.paylink[0].module.get
}

moved {
  from = module.paylink_store
  to   = module.backend_tier.module.paylink[0].module.store
}

moved {
  from = aws_iam_role_policy.paylink_get
  to   = module.backend_tier.module.paylink[0].aws_iam_role_policy.get
}

moved {
  from = aws_iam_role_policy.paylink_store
  to   = module.backend_tier.module.paylink[0].aws_iam_role_policy.store
}

moved {
  from = aws_apigatewayv2_api.paylink
  to   = module.backend_tier.module.paylink[0].aws_apigatewayv2_api.this
}

moved {
  from = aws_cloudwatch_log_group.paylink_api
  to   = module.backend_tier.module.paylink[0].aws_cloudwatch_log_group.api
}

moved {
  from = aws_apigatewayv2_stage.paylink
  to   = module.backend_tier.module.paylink[0].aws_apigatewayv2_stage.this
}

moved {
  from = aws_apigatewayv2_integration.paylink_get
  to   = module.backend_tier.module.paylink[0].aws_apigatewayv2_integration.get
}

moved {
  from = aws_apigatewayv2_integration.paylink_store
  to   = module.backend_tier.module.paylink[0].aws_apigatewayv2_integration.store
}

moved {
  from = aws_apigatewayv2_route.paylink_get
  to   = module.backend_tier.module.paylink[0].aws_apigatewayv2_route.get
}

moved {
  from = aws_apigatewayv2_route.paylink_store
  to   = module.backend_tier.module.paylink[0].aws_apigatewayv2_route.store
}

moved {
  from = aws_lambda_permission.paylink_get
  to   = module.backend_tier.module.paylink[0].aws_lambda_permission.get
}

moved {
  from = aws_lambda_permission.paylink_store
  to   = module.backend_tier.module.paylink[0].aws_lambda_permission.store
}

moved {
  from = module.paylink_cloudfront
  to   = module.backend_tier.module.paylink[0].module.cloudfront
}

moved {
  from = aws_route53_record.paylink
  to   = module.backend_tier.aws_route53_record.paylink[0]
}

# ─── config service ──────────────────────────────────────────────────────────

moved {
  from = module.config_service
  to   = module.backend_tier.module.config_service[0]
}

moved {
  from = aws_route53_record.config_service
  to   = module.backend_tier.aws_route53_record.config_service[0]
}
