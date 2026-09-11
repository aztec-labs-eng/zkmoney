terraform {
  required_version = ">= 1.7.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
  backend "s3" {}
}
provider "aws" { region = var.region }

module "cloud_console" {
  source                = "../modules/cloud-console"
  region                = var.region
  host                  = var.host
  zone_id               = var.zone_id
  vpc_id                = var.vpc_id
  public_subnet_ids     = var.public_subnet_ids
  private_subnet_ids    = var.private_subnet_ids
  alb_certificate_arn   = var.alb_certificate_arn
  edge_certificate_arn  = var.edge_certificate_arn
  image_tag             = var.image_tag
  origin_verify_secret  = var.origin_verify_secret
  reader_parameter_arns = var.reader_parameter_arns
  reader_role_arns      = var.reader_role_arns
  kms_key_arns          = var.kms_key_arns
  database_cidrs        = var.database_cidrs
  deployment_ready      = var.deployment_ready
  replicas              = var.replicas
  tags                  = var.tags
}
output "console" { value = module.cloud_console }
