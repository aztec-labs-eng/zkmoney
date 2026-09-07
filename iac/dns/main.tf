# Per-environment DNS for launch-campaign: its ACM certificates, the CAA records that let ACM issue
# beneath a Vercel CNAME, and the front end's CNAME. Dev's zone is created here (no iac/accounts
# root); staging's belongs to iac/accounts/staging and is read by name. Prod stays out for now.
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
  zone_name = { dev = "dev.zk.money", staging = "staging.zk.money" }[var.environment]

  # Environments with no iac/accounts root yet; this root creates their zone instead of reading it.
  zone_owned_here = var.environment == "dev"
  zone_id         = local.zone_owned_here ? aws_route53_zone.env[0].zone_id : data.aws_route53_zone.env[0].zone_id

  default_api_domains = { dev = "api.launch.dev.zk.money", staging = "api.launch.staging.zk.money" }
  default_cdn_domains = { dev = "cdn.launch.dev.zk.money", staging = "cdn.launch.staging.zk.money" }
  default_web_domains = { dev = "launch.dev.zk.money", staging = "launch.staging.zk.money" }

  launch_api_domain = var.launch_api_domain == "" ? null : (
    var.launch_api_domain != null ? var.launch_api_domain : lookup(local.default_api_domains, var.environment, null)
  )
  launch_cdn_domain = var.launch_cdn_domain == "" ? null : (
    var.launch_cdn_domain != null ? var.launch_cdn_domain : lookup(local.default_cdn_domains, var.environment, null)
  )
  launch_web_domain = var.launch_web_domain == "" ? null : (
    var.launch_web_domain != null ? var.launch_web_domain : lookup(local.default_web_domains, var.environment, null)
  )
}

resource "aws_route53_zone" "env" {
  count = local.zone_owned_here ? 1 : 0
  name  = local.zone_name

  # Delegated by hand from the parent zone; recreating it breaks resolution until re-delegated.
  lifecycle {
    prevent_destroy = true
  }
}

data "aws_route53_zone" "env" {
  count = local.zone_owned_here ? 0 : 1
  name  = local.zone_name
}

# Certificate for the launch-campaign API custom domain (iac/launch-campaign consumes the ARN).
# Regional API Gateway domains need a same-region certificate, hence var.aws_region.
resource "aws_acm_certificate" "launch_api" {
  count             = local.launch_api_domain != null ? 1 : 0
  domain_name       = local.launch_api_domain
  validation_method = "DNS"

  # The CAA records must exist before ACM runs its issuance checks.
  depends_on = [aws_route53_record.launch_caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "launch_api_validation" {
  for_each = local.launch_api_domain != null ? {
    for dvo in aws_acm_certificate.launch_api[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  } : {}

  zone_id         = local.zone_id
  name            = each.value.name
  type            = each.value.type
  ttl             = 60
  records         = [each.value.record]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "launch_api" {
  count                   = local.launch_api_domain != null ? 1 : 0
  certificate_arn         = aws_acm_certificate.launch_api[0].arn
  validation_record_fqdns = [for r in aws_route53_record.launch_api_validation : r.fqdn]
}

# The web hostname's CNAME to Vercel hands the CAA climb to Vercel's policy (Let's Encrypt et
# al, no Amazon), which blocks ACM issuance for every name beneath it. Explicit CAA at the exact
# hostnames short-circuits the climb so issuance and managed renewal keep working.
resource "aws_route53_record" "launch_caa" {
  for_each = toset([for d in [local.launch_api_domain, local.launch_cdn_domain] : d if d != null])
  zone_id  = local.zone_id
  name     = each.value
  type     = "CAA"
  ttl      = 300
  # Take over a hand-created record at the same name.
  allow_overwrite = true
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
  count             = local.launch_cdn_domain != null ? 1 : 0
  provider          = aws.us_east_1
  domain_name       = local.launch_cdn_domain
  validation_method = "DNS"

  # The CAA records must exist before ACM runs its issuance checks.
  depends_on = [aws_route53_record.launch_caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "launch_cdn_validation" {
  for_each = local.launch_cdn_domain != null ? {
    for dvo in aws_acm_certificate.launch_cdn[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  } : {}

  zone_id         = local.zone_id
  name            = each.value.name
  type            = each.value.type
  ttl             = 60
  records         = [each.value.record]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "launch_cdn" {
  count                   = local.launch_cdn_domain != null ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.launch_cdn[0].arn
  validation_record_fqdns = [for r in aws_route53_record.launch_cdn_validation : r.fqdn]
}

# The Vercel-hosted front end. Vercel provisions TLS once the domain is added to the project and
# this CNAME resolves; if the dashboard shows a project-specific target instead of the classic
# one, override launch_web_vercel_target with it.
resource "aws_route53_record" "launch_web" {
  count   = local.launch_web_domain != null ? 1 : 0
  zone_id = local.zone_id
  name    = local.launch_web_domain
  type    = "CNAME"
  ttl     = 300
  # Take over a hand-created record at the same name.
  allow_overwrite = true
  records         = [var.launch_web_vercel_target]
}
