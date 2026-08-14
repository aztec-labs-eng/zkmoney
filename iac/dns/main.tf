# Route 53 zone for a campaign environment, plus the ACM certificate the launch-campaign API
# custom domain needs (its DNS validation records live in the same zone). Dev only for now: the
# staging.zk.money and apex zk.money zones pre-date Terraform and stay unmanaged in their accounts.
#
# The zone is created here; delegation is manual. After apply, add an NS record set for the zone
# name in the parent zk.money zone (prod account) holding the name_servers output. The certificate
# only validates once that delegation resolves, so the first apply blocks on
# aws_acm_certificate_validation until then (fetch the name servers mid-apply with the aws CLI,
# see README).
#
#   terraform init \
#     -backend-config=bucket=<state-bucket-in-that-account> \
#     -backend-config=key=iac/envs/<env>/dns/terraform.tfstate

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      component = "dns"
      managedBy = "terraform"
    }
  }
}

# CloudFront viewer certificates must live in us-east-1 regardless of where everything else runs.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      component = "dns"
      managedBy = "terraform"
    }
  }
}

# Same interlock as iac/launch-campaign: wrong credentials for -var environment die before
# anything is planned.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = lookup(var.expected_account_ids, var.environment, null) == null || self.account_id == var.expected_account_ids[var.environment]
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account. Wrong -var environment for these credentials (or vice versa)."
    }
  }
}

locals {
  zone_name = { dev = "dev.zk.money" }[var.environment]
}

resource "aws_route53_zone" "env" {
  name = local.zone_name
}

# Certificate for the launch-campaign API custom domain (iac/launch-campaign consumes the ARN).
# Regional API Gateway domains need a same-region certificate, hence var.aws_region.
resource "aws_acm_certificate" "launch_api" {
  count             = var.launch_api_domain != null ? 1 : 0
  domain_name       = var.launch_api_domain
  validation_method = "DNS"

  # The CAA records must exist before ACM runs its issuance checks.
  depends_on = [aws_route53_record.launch_caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "launch_api_validation" {
  for_each = var.launch_api_domain != null ? {
    for dvo in aws_acm_certificate.launch_api[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  } : {}

  zone_id         = aws_route53_zone.env.zone_id
  name            = each.value.name
  type            = each.value.type
  ttl             = 60
  records         = [each.value.record]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "launch_api" {
  count                   = var.launch_api_domain != null ? 1 : 0
  certificate_arn         = aws_acm_certificate.launch_api[0].arn
  validation_record_fqdns = [for r in aws_route53_record.launch_api_validation : r.fqdn]
}

# launch.dev.zk.money's CNAME hands the CAA climb to Vercel's policy (Let's Encrypt et al, no
# Amazon), which blocks ACM issuance for every name beneath it. Explicit CAA at the exact
# hostnames short-circuits the climb so issuance and managed renewal keep working.
resource "aws_route53_record" "launch_caa" {
  for_each = toset([for d in [var.launch_api_domain, var.launch_cdn_domain] : d if d != null])
  zone_id  = aws_route53_zone.env.zone_id
  name     = each.value
  type     = "CAA"
  ttl      = 300
  records = [
    "0 issue \"amazon.com\"",
    "0 issue \"amazontrust.com\"",
    "0 issue \"awstrust.com\"",
    "0 issue \"amazonaws.com\"",
  ]
}

# Certificate for the OG-image CDN (CloudFront in iac/launch-campaign consumes the ARN); must be
# us-east-1, CloudFront accepts no other region. Validation records live in the same zone.
resource "aws_acm_certificate" "launch_cdn" {
  count             = var.launch_cdn_domain != null ? 1 : 0
  provider          = aws.us_east_1
  domain_name       = var.launch_cdn_domain
  validation_method = "DNS"

  # The CAA records must exist before ACM runs its issuance checks.
  depends_on = [aws_route53_record.launch_caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "launch_cdn_validation" {
  for_each = var.launch_cdn_domain != null ? {
    for dvo in aws_acm_certificate.launch_cdn[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  } : {}

  zone_id         = aws_route53_zone.env.zone_id
  name            = each.value.name
  type            = each.value.type
  ttl             = 60
  records         = [each.value.record]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "launch_cdn" {
  count                   = var.launch_cdn_domain != null ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.launch_cdn[0].arn
  validation_record_fqdns = [for r in aws_route53_record.launch_cdn_validation : r.fqdn]
}

# The Vercel-hosted front end. Vercel provisions TLS once the domain is added to the project and
# this CNAME resolves; if the dashboard shows a project-specific target instead of the classic
# one, override launch_web_vercel_target with it.
resource "aws_route53_record" "launch_web" {
  count   = var.launch_web_domain != null ? 1 : 0
  zone_id = aws_route53_zone.env.zone_id
  name    = var.launch_web_domain
  type    = "CNAME"
  ttl     = 300
  records = [var.launch_web_vercel_target]
}
