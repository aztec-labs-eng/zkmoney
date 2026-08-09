# State moves for the backend-tier extraction: every resource formerly defined
# in this root (core.tf / secrets.tf / account-service.tf / address-registry.tf)
# now lives inside module.backend_tier. Pure refactor — the plan against live
# state must show no resource changes. Delete this file once both tiers have
# applied cleanly post-merge. (admin-role.tf stays in this root: account-level
# IAM, not tier shape.)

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

moved {
  from = random_password.origin_verify
  to   = module.backend_tier.random_password.origin_verify[0]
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
  to   = module.backend_tier.aws_route53_record.address_registry
}

# ─── account-service ─────────────────────────────────────────────────────────

moved {
  from = module.account_service_domain_owner
  to   = module.backend_tier.module.account_service_domain_owner[0]
}

moved {
  from = module.account_service
  to   = module.backend_tier.module.account_service
}

moved {
  from = aws_iam_role_policy.account_service_kms_sign
  to   = module.backend_tier.aws_iam_role_policy.account_service_kms_sign[0]
}

moved {
  from = module.account_service_cloudfront
  to   = module.backend_tier.module.account_service_cloudfront
}

moved {
  from = aws_route53_record.account_service
  to   = module.backend_tier.aws_route53_record.account_service
}
