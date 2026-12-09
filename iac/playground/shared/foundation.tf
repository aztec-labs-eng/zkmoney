data "aws_route53_zone" "plyg" { name = "plyg.zk.money" }
data "aws_ec2_managed_prefix_list" "cloudfront" { name = "com.amazonaws.global.cloudfront.origin-facing" }
resource "aws_acm_certificate" "alb" {
  domain_name       = "*.plyg.zk.money"
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}
resource "aws_route53_record" "validation" {
  for_each = { for item in aws_acm_certificate.alb.domain_validation_options : item.domain_name => item }
  zone_id  = data.aws_route53_zone.plyg.zone_id
  name     = each.value.resource_record_name
  type     = each.value.resource_record_type
  records  = [each.value.resource_record_value]
  ttl      = 60
}
resource "aws_acm_certificate_validation" "alb" {
  certificate_arn         = aws_acm_certificate.alb.arn
  validation_record_fqdns = [for record in aws_route53_record.validation : record.fqdn]
}
module "core" {
  source                        = "../../modules/app-tier/modules/core"
  name_prefix                   = "obsidion-plyg"
  ecs_enable_container_insights = false
  db_monitoring_enabled         = false
  db_max_allocated_storage_gb   = 20
  azs                           = ["${var.aws_region}a", "${var.aws_region}b"]
  alb_certificate_arn           = aws_acm_certificate_validation.alb.certificate_arn
  alb_ingress_prefix_list_ids   = [data.aws_ec2_managed_prefix_list.cloudfront.id]
}
module "ecr" {
  source = "../../modules/lib/ecr-repo"
  name   = "obsidion-plyg"
}
module "buildcache" {
  source               = "../../modules/lib/ecr-repo"
  name                 = "obsidion-plyg-buildcache"
  image_tag_mutability = "MUTABLE"
  keep_image_count     = 10
}
module "bastion" {
  source      = "../../modules/lib/bastion"
  name_prefix = "obsidion-plyg"
  vpc_id      = module.core.vpc_id
  subnet_id   = module.core.private_subnet_ids[0]
}
resource "aws_vpc_security_group_ingress_rule" "bastion" {
  security_group_id            = module.core.rds_security_group_id
  referenced_security_group_id = module.bastion.security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
locals {
  foundation = {
    core                     = module.core
    ecr_url                  = module.ecr.url
    buildcache_url           = module.buildcache.url
    bastion_instance_id      = module.bastion.instance_id
    edge_certificate_arn     = aws_acm_certificate_validation.edge.certificate_arn
    manifest_bucket          = module.manifest.bucket_id
    catalog_bucket           = module.manifest.bucket_id
    manifest_origin          = "https://${local.manifest_host}"
    manifest_distribution_id = module.manifest.distribution_id
    etherplan = {
      table_name  = aws_dynamodb_table.etherplan.name
      bucket      = aws_s3_bucket.etherplan.bucket
      kms_key_arn = aws_kms_key.etherplan.arn
    }
  }
}
resource "aws_ssm_parameter" "foundation" {
  name  = "/obsidion/plyg/facts/foundation"
  type  = "String"
  value = jsonencode(local.foundation)

  depends_on = [
    aws_s3_bucket_policy.etherplan,
    aws_s3_bucket_public_access_block.etherplan,
    aws_s3_bucket_ownership_controls.etherplan,
    aws_s3_bucket_server_side_encryption_configuration.etherplan,
    aws_s3_bucket_versioning.etherplan,
    module.manifest,
  ]
}
output "foundation" { value = local.foundation }
