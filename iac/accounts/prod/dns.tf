# Public hosted zone for zk.money with DNSSEC signing. The hosted zone is registrar-agnostic, so
# the GoDaddy → Route 53 Domains registration transfer changes nothing here.

resource "aws_route53_zone" "zk_money" {
  name    = var.domain_name
  comment = "zk.money apex — managed by terraform (iac/accounts/prod/dns)"
}

# ─── DNSSEC ──────────────────────────────────────────────────────────────────
# Route 53 signs the zone with a key-signing key backed by an asymmetric KMS
# key. Hard requirements: us-east-1, ECC_NIST_P256, SIGN_VERIFY.

resource "aws_kms_key" "dnssec" {
  provider = aws.us_east_1

  description              = "KSK for Route 53 DNSSEC signing of ${var.domain_name}"
  customer_master_key_spec = "ECC_NIST_P256"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = 30

  # While a DS for this key is published at the parent registry, deleting it breaks all resolution
  # for the domain — treat any pending-deletion alert as a sev-1.
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowRoute53DnssecService"
        Effect    = "Allow"
        Principal = { Service = "dnssec-route53.amazonaws.com" }
        Action    = ["kms:DescribeKey", "kms:GetPublicKey", "kms:Sign"]
        Resource  = "*"
        Condition = {
          StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
          ArnLike      = { "aws:SourceArn" = "arn:aws:route53:::hostedzone/*" }
        }
      },
      {
        Sid       = "AllowRoute53DnssecServiceCreateGrant"
        Effect    = "Allow"
        Principal = { Service = "dnssec-route53.amazonaws.com" }
        Action    = "kms:CreateGrant"
        Resource  = "*"
        Condition = {
          Bool         = { "kms:GrantIsForAWSResource" = true }
          StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        }
      },
      {
        Sid       = "EnableIAMUserPermissions"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
    ]
  })
}

resource "aws_kms_alias" "dnssec" {
  provider = aws.us_east_1

  name          = "alias/dnssec/${replace(var.domain_name, ".", "-")}"
  target_key_id = aws_kms_key.dnssec.key_id
}

resource "aws_route53_key_signing_key" "zk_money" {
  hosted_zone_id             = aws_route53_zone.zk_money.id
  key_management_service_arn = aws_kms_key.dnssec.arn
  name                       = "${replace(var.domain_name, ".", "-")}-ksk"
  status                     = "ACTIVE"
}

resource "aws_route53_hosted_zone_dnssec" "zk_money" {
  hosted_zone_id = aws_route53_key_signing_key.zk_money.hosted_zone_id
  signing_status = "SIGNING"

  depends_on = [aws_route53_key_signing_key.zk_money]
}

# ─── DS record at the .money registry ────────────────────────────────────────
# Replacing or deleting this takes the domain offline for validating resolvers — any plan touching
# it is a stop-and-look. Route 53 Domains is a us-east-1-only API, hence the aliased provider.

# One-shot adoption of the DS published by hand at cutover. Delete this block once the importing
# apply has landed.
import {
  to = aws_route53domains_delegation_signer_record.zk_money
  id = "zk.money,257-3-13-04rH8RKKs0fntnunaPE8P2baeD8zbZpxweVIYsJc831rrShMiBXlAbJEVHXlI/1FAhVwkBiwgpuKgtYzOl/1kg=="
}

resource "aws_route53domains_delegation_signer_record" "zk_money" {
  provider = aws.us_east_1

  domain_name = var.domain_name

  signing_attributes {
    algorithm  = aws_route53_key_signing_key.zk_money.signing_algorithm_type
    flags      = aws_route53_key_signing_key.zk_money.flag
    public_key = aws_route53_key_signing_key.zk_money.public_key
  }

  # The provider read leaves flags/public_key unset in state (terraform-provider-aws#47928), so
  # without this every plan wants to destroy-and-recreate the live DS. Remove once the read is fixed.
  lifecycle {
    ignore_changes = [signing_attributes]
  }
}

# ─── Records ─────────────────────────────────────────────────────────────────
# One locals map per record type, one for_each resource per type; keys are zone-relative names
# ("" = apex). SOA and the apex NS set are not here — Route 53 manages those with the zone itself.

######### TXT records ###############

locals {
  txt_records = {
    "" = ["v=spf1 mx include:_spf.google.com include:servers.mcsv.net -all"]
    # The doubled "mailto:mailto:" is replicated verbatim from the old zone — reports won't
    # deliver; fix once the cutover is verified.
    "_dmarc" = ["v=DMARC1;p=reject;sp=reject;pct=100;adkim=s;aspf=s;rua=mailto:mailto:hello@aztecprotocol.com;ruf=mailto:mailto:hello@aztecprotocol.com;fo=0:1:d:s"]
    # ENS DNSSEC import anchor, holding the old-account deployer address. Update to the mainnet
    # Safe address before the mainnet ENS claim.
    "_ens" = ["a=0x8c5EE3f90cA6D24eD2e2c1817f0caEE89e521601"]
    # Prove ownership to `aws cloudfront associate-alias` (README, "Apex short links").
    "_"                      = [aws_cloudfront_distribution.apex.domain_name]
    "_www"                   = [aws_cloudfront_distribution.apex.domain_name]
    "mailgun"                = ["v=spf1 include:mailgun.org ~all"]
    "krs._domainkey.mailgun" = ["k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDXh7M54P4yWRCo1xtYmN+q62BfYngFSnVVNf8UeTYZB2yAAhloJpR7+M5cLiP6vDasEQs14ITxwKxIcqTWT6DF6/TWf4vr7Ypzn2IPFA2QhGlQz8VM8Zk5Es9mG1b8v6BkjYYZA2az/r0T6qXoP2s0MwkavVYD9iDiw35A+z108QIDAQAB"]
    "_dmarc.mailgun"         = ["v=DMARC1; p=reject; adkim=s; aspf=s; pct=100; fo=1; ri=3600; rua=mailto:fa911068@dmarc.mailgun.org,mailto:xdevlltwk2n@inbox.ondmarc.com; ruf=mailto:fa911068@dmarc.mailgun.org,mailto:xdevlltwk2n@inbox.ondmarc.com;"]
  }
}

######### CNAME records ###############

locals {
  cname_records = {
    # ACM validation for the old-account cert — keeps it renewing until CloudFront moves over.
    "_a6b33809c62f57ca34adcc309f7a7c80" = {
      ttl     = 60
      records = ["_59089ad4a6799b1aa24fccb80ea6b844.vhzmpjdqfx.acm-validations.aws."]
    }
    # "test" is not a delegated subzone (only dev/staging are), so both paylink records are
    # apex-zone CNAMEs. Targets are Vercel project-specific, not the generic cname.vercel-dns.com.
    "paylink"      = { ttl = 300, records = ["6a3a40c68afb2c17.vercel-dns-016.com."] }
    "paylink.test" = { ttl = 300, records = ["6a3a40c68afb2c17.vercel-dns-016.com."] }
    # WebAuthn RP origin — serves the .well-known/webauthn related origins.
    "auth" = { ttl = 300, records = ["28cc64c9d0e55255.vercel-dns-016.com."] }
    # Product docs, served by the desktop-download-web Vercel project. The live download.zk.money
    # CNAME (same target) was created by hand and is not managed here.
    "docs"          = { ttl = 300, records = ["1390e39e9fac466c.vercel-dns-016.com."] }
    "email.mailgun" = { ttl = 300, records = ["mailgun.org."] }
  }
}

######### MX records ###############

locals {
  mx_records = {
    "mailgun" = {
      ttl     = 300
      records = ["10 mxa.mailgun.org.", "10 mxb.mailgun.org."]
    }
  }
}

######### A/AAAA alias records (CloudFront) ###############
# Alias records, not CNAMEs — the apex can't CNAME, and alias queries are free. Cross-account
# aliases work: targets resolve by DNS name, not ownership.

locals {
  a_alias_records = {
    ""    = "dbxgvn2ahohf9.cloudfront.net"
    "www" = "df5s6hcxbm1xr.cloudfront.net"
    "old" = "d1duyizygu40we.cloudfront.net"
  }

  # Only distributions with IPv6 enabled get an AAAA
  aaaa_alias_records = {
    "" = "dbxgvn2ahohf9.cloudfront.net"
  }

  # CloudFront's fixed hosted zone ID — same for every distribution
  cloudfront_zone_id = "Z2FDTNDATAQYW2"
}

######### NS records (subzone delegations) ###############

locals {
  ns_records = {
    "plyg" = {
      ttl = 300
      records = [
        "ns-1069.awsdns-05.org.",
        "ns-1933.awsdns-49.co.uk.",
        "ns-7.awsdns-00.com.",
        "ns-902.awsdns-48.net.",
      ]
    }
    "staging" = {
      ttl = 300
      records = [
        "ns-301.awsdns-37.com.",
        "ns-1083.awsdns-07.org.",
        "ns-736.awsdns-28.net.",
        "ns-1565.awsdns-03.co.uk.",
      ]
    }
    # Zone lives in the oxide production account (oxide repo, aws/accounts/prod).
    "oxide" = {
      ttl = 300
      records = [
        "ns-476.awsdns-59.com.",
        "ns-1054.awsdns-03.org.",
        "ns-798.awsdns-35.net.",
        "ns-1773.awsdns-29.co.uk.",
      ]
    }
    # Zone lives in the staging account (iac/accounts/staging): prod-backed wallet previews.
    "preview" = {
      ttl = 300
      records = [
        "ns-1104.awsdns-10.org.",
        "ns-170.awsdns-21.com.",
        "ns-1884.awsdns-43.co.uk.",
        "ns-655.awsdns-17.net.",
      ]
    }
  }
}

######### Route 53 records ###############

resource "aws_route53_record" "txt" {
  for_each = local.txt_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "TXT"
  ttl      = 60
  records  = each.value
}

resource "aws_route53_record" "cname" {
  for_each = local.cname_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "CNAME"
  ttl      = each.value.ttl
  records  = each.value.records
}

resource "aws_route53_record" "mx" {
  for_each = local.mx_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "MX"
  ttl      = each.value.ttl
  records  = each.value.records
}

resource "aws_route53_record" "a_alias" {
  for_each = local.a_alias_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "A"

  alias {
    name                   = each.value
    zone_id                = local.cloudfront_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "aaaa_alias" {
  for_each = local.aaaa_alias_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "AAAA"

  alias {
    name                   = each.value
    zone_id                = local.cloudfront_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "ns" {
  for_each = local.ns_records
  zone_id  = aws_route53_zone.zk_money.zone_id
  name     = each.key
  type     = "NS"
  ttl      = each.value.ttl
  records  = each.value.records
}

######### DS records (subzone DNSSEC delegation) ###############

resource "aws_route53_record" "staging_ds" {
  zone_id = aws_route53_zone.zk_money.zone_id
  name    = "staging"
  type    = "DS"
  ttl     = 300
  records = ["52356 13 2 1CFA1E56321CDC7D84D7BBE38F6D996372ADF8D155AEFFA7A13B23A587DFA036"]
}
