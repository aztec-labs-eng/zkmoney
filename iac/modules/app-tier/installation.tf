variable "installation" {
  type    = string
  default = null
}

variable "foundation" {
  description = "Non-secret outputs published by the environment's default installation."
  type        = any
  default     = null
}

variable "dns_zone_name" {
  type    = string
  default = null
}

variable "listener_priority" {
  type    = number
  default = null
}

moved {
  from = module.core
  to   = module.core[0]
}

moved {
  from = module.ecr
  to   = module.ecr[0]
}

moved {
  from = module.bastion
  to   = module.bastion[0]
}

moved {
  from = aws_vpc_security_group_ingress_rule.rds_ingress_from_bastion
  to   = aws_vpc_security_group_ingress_rule.rds_ingress_from_bastion[0]
}

resource "aws_lb_listener_certificate" "installation" {
  count           = var.foundation == null ? 0 : 1
  listener_arn    = local.core.alb_https_listener_arn
  certificate_arn = aws_acm_certificate_validation.alb.certificate_arn
}

output "foundation" {
  value = {
    core                = local.core
    ecr_url             = local.ecr_url
    buildcache_url      = local.buildcache_url
    bastion_instance_id = local.bastion_instance_id
  }
}
