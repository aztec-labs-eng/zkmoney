locals {
  env = "dev"

  # Naming follows packages/backend/src/secrets/README.md:
  #   zk_money/<env>/<service>/<purpose>
  # Each service's `runtime` entry is a JSON bundle the loader unpacks into
  # process.env at startup. `compose/env` is the dev-tier-only bundle the
  # compose stack reads at `docker compose up` time (see
  # iac/modules/backend-compose/.env.example).
  secrets = {
    compose_env            = { service = "compose", purpose = "env", desc = "compose-time interpolation bundle (DB passwords, NETWORK, ZK_MONEY_TIER, ZK_MONEY_SECRETS_SOURCE, AWS_REGION)" }
    deploy_runtime         = { service = "deploy", purpose = "runtime", desc = "ADMIN_SECRET_KEY, L1_PRIVATE_KEY, L1_RPC_URL — read locally by `pnpm run:deploy:testnet`, not by services" }
    bridge_relayer_runtime = { service = "bridge-relayer", purpose = "runtime", desc = "RELAYER_PRIVATE_KEY, L1_RPC_URL, AZTEC_NODE_URL, ADMIN_SECRET_KEY — consumed via loadSecretsIntoEnv() in bridge-relayer/app.ts when ZK_MONEY_TIER is set" }
    fees_runtime           = { service = "fees", purpose = "runtime", desc = "OBSIDION_FPC_OPERATOR_KEY, APP_ATTEST_SIGNING_KEY, L1_RPC_URL — consumed via loadSecretsIntoEnv() in fees/app.ts when ZK_MONEY_TIER is set" }
    email_jwk_runtime      = { service = "email-registry-jwk", purpose = "runtime", desc = "ADMIN_SECRET_KEY — consumed via loadSecretsIntoEnv() in jwk-cron.ts when ZK_MONEY_TIER is set" }
    ens_gateway_runtime    = { service = "ens-gateway", purpose = "runtime", desc = "GATEWAY_SIGNER_PRIVATE_KEY, DEPLOYER_PRIVATE_KEY, L1_RPC_URL — consumed via loadSecretsIntoEnv() in ens-gateway/app.ts when ZK_MONEY_TIER is set" }
    # No `email_registry_runtime` on dev: the email-registry HTTP service
    # doesn't currently call the loader. DATABASE_URL is built from
    # EMAIL_REGISTRY_DB_PASSWORD (in compose_env) at compose-time interpolation.
  }

  # Maps subdomain → { origin_id, port } for the six public services. The
  # CloudFront Function below reads the request Host header and routes to
  # the matching origin via cf.updateRequestOrigin (runtime 2.0 only).
  # bridge-relayer is intentionally absent — it has no public endpoint.
  cf_routes = {
    email              = { origin_id = "email-registry", port = 5010 }
    paylink            = { origin_id = "paylink-storage", port = 5020 }
    ens                = { origin_id = "ens-gateway", port = 5030 }
    fees               = { origin_id = "fees", port = 5040 }
    "sender-discovery" = { origin_id = "sender-discovery", port = 5050 }
    addresses          = { origin_id = "address-registry", port = 8082 }
  }

  cf_aliases = [for k, _ in local.cf_routes : "${k}.${var.dev_zone}"]
}

module "secrets" {
  for_each = local.secrets
  source   = "../../modules/service-secret"

  env         = local.env
  service     = each.value.service
  purpose     = each.value.purpose
  description = each.value.desc
}

# The compose-on-VM host. Provisioned in-tree so a fresh `terraform apply`
# brings up the full dev tier without an externally-provisioned EC2.
module "dev_host" {
  source = "../../modules/dev-host"

  name_prefix      = "obsidion-dev"
  aws_region       = var.aws_region
  instance_type    = var.dev_host_instance_type
  root_volume_size = var.dev_host_root_volume_size
}

# Inline policy: the OIDC role for dev needs SSM SendCommand on the
# compose host plus read on the dev secret prefix.
data "aws_iam_policy_document" "dev_deploy" {
  statement {
    actions = [
      "ssm:SendCommand",
      "ssm:GetCommandInvocation",
      "ssm:ListCommandInvocations",
    ]
    resources = [
      "arn:aws:ec2:${var.aws_region}:*:instance/${module.dev_host.instance_id}",
      "arn:aws:ssm:${var.aws_region}::document/AWS-RunShellScript",
      "arn:aws:ssm:${var.aws_region}:*:*",
    ]
  }

  statement {
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
    resources = ["arn:aws:secretsmanager:${var.aws_region}:*:secret:zk_money/dev/*"]
  }
}

module "oidc" {
  source = "../../modules/github-oidc-role"

  env                        = local.env
  repo                       = var.github_repo
  allowed_refs               = ["refs/heads/alpha", "refs/heads/main"]
  create_oidc_provider       = var.oidc_provider_arn == null
  existing_oidc_provider_arn = var.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.dev_deploy.json
}

output "oidc_role_arn" {
  description = "Paste this into GitHub Actions secret AWS_DEPLOY_ROLE_DEV."
  value       = module.oidc.role_arn
}

output "dev_instance_id" {
  description = "Paste this into the GitHub Actions variable DEV_INSTANCE_ID."
  value       = module.dev_host.instance_id
}

output "dev_public_ip" {
  description = "EIP attached to the dev host. Use as the CloudFront origin domain (PR 10)."
  value       = module.dev_host.public_ip
}

output "secret_arns" {
  value = { for k, m in module.secrets : k => m.arn }
}

# ─── Edge: ACM cert (us-east-1) + CloudFront + Route 53 ─────────────────────
#
# Single CloudFront distribution fronts all six public services. One ACM
# cert in us-east-1 covers `*.<dev_zone>` (CloudFront mandates the cert
# live there even though everything else in this tier runs in
# var.aws_region). A 15-line CloudFront Function inspects the viewer Host
# header and dispatches to the right origin via cf.updateRequestOrigin
# (runtime 2.0+).
#
# Why inline rather than generalizing iac/modules/cloudfront-origin/: that
# module is shaped one-distro-per-origin and is in active use by staging.
# Generalizing it for the dev many-origins-on-one-distro shape would
# double its API surface for a one-off. Doc:
# backend-dossier-alpha/17-dev-path-validation.md §1.

# Look up the dev hosted zone by name. The zone is created out-of-band
# (Phase 0 in the README) but its ID isn't passed in — we discover it at
# plan time so the operator only ever supplies the domain.
data "aws_route53_zone" "dev" {
  name = var.dev_zone
}

# Stable DNS handle on the EIP. CloudFront origins must resolve via DNS
# (an IP literal isn't accepted as origin domain), and a Terraform-managed
# A record keeps the origin domain stable across instance recreation.
resource "aws_route53_record" "dev_host" {
  zone_id = data.aws_route53_zone.dev.zone_id
  name    = "host.${var.dev_zone}"
  type    = "A"
  ttl     = 300
  records = [module.dev_host.public_ip]
}

# Wildcard cert in us-east-1, DNS-validated against the dev zone.
resource "aws_acm_certificate" "edge" {
  provider          = aws.us_east_1
  domain_name       = "*.${var.dev_zone}"
  validation_method = "DNS"

  lifecycle { create_before_destroy = true }
}

# DNS validation records for the cert. The wildcard yields a single
# validation option, but the for_each pattern handles the multi-name case
# safely if `subject_alternative_names` ever gets added.
resource "aws_route53_record" "edge_validation" {
  for_each = {
    for dvo in aws_acm_certificate.edge.domain_validation_options :
    dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  zone_id         = data.aws_route53_zone.dev.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "edge" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.edge.arn
  validation_record_fqdns = [for r in aws_route53_record.edge_validation : r.fqdn]
}

# Origin-selection function. `cf.updateRequestOrigin` requires runtime 2.0.
# Built from local.cf_routes so adding/removing a service updates the map
# in lockstep with the distribution's origins below.
resource "aws_cloudfront_function" "origin_selector" {
  name    = "obsidion-dev-origin-selector"
  runtime = "cloudfront-js-2.0"
  comment = "Route subdomain → origin id for the dev many-origins-on-one-distro shape"
  publish = true
  code    = <<-EOT
    function handler(event) {
      var host = event.request.headers.host.value
      var subdomain = host.split('.')[0]
      var map = ${jsonencode({ for k, v in local.cf_routes : k => v.origin_id })}
      if (map[subdomain]) {
        cf.updateRequestOrigin({ originName: map[subdomain] })
      }
      return event.request
    }
  EOT
}

resource "aws_cloudfront_distribution" "edge" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = "obsidion-dev: six backend services behind one distribution"
  aliases         = local.cf_aliases
  price_class     = "PriceClass_100"

  # One origin per service. All point at the same EIP-bound host on
  # different ports. http-only because origins inside the dev SG are HTTP;
  # CloudFront → origin runs over the public internet to the EIP, which
  # is acceptable for the dev tier (mobile clients still get TLS via
  # CloudFront edge).
  dynamic "origin" {
    for_each = local.cf_routes
    content {
      domain_name = aws_route53_record.dev_host.fqdn
      origin_id   = origin.value.origin_id

      custom_origin_config {
        http_port                = origin.value.port
        https_port               = 443
        origin_protocol_policy   = "http-only"
        origin_ssl_protocols     = ["TLSv1.2"]
        origin_keepalive_timeout = 60
        origin_read_timeout      = 30
      }
    }
  }

  # Default behavior. The function rewrites the origin per-request via
  # cf.updateRequestOrigin, so the `target_origin_id` here is just the
  # fallback when the host doesn't match anything in cf_routes.
  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods         = ["GET", "HEAD", "OPTIONS"]
    target_origin_id       = local.cf_routes.email.origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    # Managed-CachingDisabled. Backend services are mutable; caching at
    # the edge would mask state. Use a per-service caching policy later
    # if any endpoint becomes cacheable (ENS gateway is a candidate).
    cache_policy_id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"

    # Managed-AllViewer. Forwards every viewer header (including Host),
    # cookies, and query strings to origin so backend services see the
    # request unchanged.
    origin_request_policy_id = "216adef6-5c7f-47e4-b989-5492eafa07d3"

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.origin_selector.arn
    }
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.edge.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# One Route 53 alias per public hostname → distribution. Z2FDTNDATAQYW2 is
# CloudFront's fixed hosted-zone ID for alias targets.
resource "aws_route53_record" "edge_aliases" {
  for_each = local.cf_routes

  zone_id = data.aws_route53_zone.dev.zone_id
  name    = "${each.key}.${var.dev_zone}"
  type    = "A"

  alias {
    name                   = aws_cloudfront_distribution.edge.domain_name
    zone_id                = "Z2FDTNDATAQYW2"
    evaluate_target_health = false
  }
}

output "cloudfront_distribution_id" {
  description = "Distribution ID for cache invalidations and metrics."
  value       = aws_cloudfront_distribution.edge.id
}

output "cloudfront_domain_name" {
  description = "Distribution domain (e.g. dxxxxx.cloudfront.net). All six aliases point here."
  value       = aws_cloudfront_distribution.edge.domain_name
}
