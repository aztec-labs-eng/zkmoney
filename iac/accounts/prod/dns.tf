# Public hosted zone for zk.money with DNSSEC signing.
#
# Registrar is currently GoDaddy (registrar ONLY — the live zone is a Route 53
# hosted zone in a different AWS account). The registration transfers to
# Route 53 Domains in this account first; the hosted zone is registrar-
# agnostic, so the transfer changes nothing here. Cutover order: transfer →
# record replication + NS switch → DS publication.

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

  # While a DS record for this key is published at the parent (.money)
  # registry, deleting the key breaks all resolution for the domain.
  # 30-day window above is the maximum; treat any pending-deletion alert
  # on this key as a sev-1.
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
# The delegation-signer record that chains DNSSEC validation from the parent
# zone down to ours. Replacing or deleting it takes the domain offline for
# validating resolvers — any plan that touches this resource is a stop-and-look.
# Signing attributes are read off the KSK directly — nothing to copy by hand.
# Route 53 Domains is a us-east-1-only API, hence the aliased provider.

# One-shot adoption of the DS record published by hand at cutover (id from
# `route53domains get-domain-detail`). Delete this block once the importing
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

  # The provider's read leaves flags/public_key unset in state
  # (hashicorp/terraform-provider-aws#47928), so without this every plan wants to
  # destroy-and-recreate the live DS. All three attributes are force-new, so
  # nothing is lost: a KSK rotation is a deliberate replacement either way.
  # Remove once the provider read is fixed.
  lifecycle {
    ignore_changes = [signing_attributes]
  }
}

# ─── Records ─────────────────────────────────────────────────────────────────
# Records in the zk.money zone, replicated from the old account's hosted zone.
#
# Organised as one locals map per record type + one for_each resource per
# type — adding a record is a one-line PR to the right map. Keys are
# zone-relative names ("" = apex, "www" = www.zk.money, etc.).
#
# SOA and the apex NS set are NOT here — Route 53 manages those with the
# zone itself.

######### TXT records ###############

locals {
  txt_records = {
    "" = ["v=spf1 mx include:_spf.google.com include:servers.mcsv.net -all"]
    # Replicated verbatim from the old zone — note the doubled "mailto:mailto:"
    # in rua/ruf is a pre-existing typo there (aggregate/forensic reports
    # won't deliver). Fix in a follow-up PR once the cutover is verified.
    "_dmarc" = ["v=DMARC1;p=reject;sp=reject;pct=100;adkim=s;aspf=s;rua=mailto:mailto:hello@aztecprotocol.com;ruf=mailto:mailto:hello@aztecprotocol.com;fo=0:1:d:s"]
    # ENS DNSSEC import anchor. Current value is the old-account deployer address.
    # Update to the mainnet Safe address before running the mainnet ENS claim.
    "_ens" = ["a=0x8c5EE3f90cA6D24eD2e2c1817f0caEE89e521601"]
  }
}

######### CNAME records ###############

locals {
  cname_records = {
    # ACM validation (cert in the old account — keeps that cert renewing
    # until CloudFront moves over; replace when this account issues its own)
    "_a6b33809c62f57ca34adcc309f7a7c80" = {
      ttl     = 60
      records = ["_59089ad4a6799b1aa24fccb80ea6b844.vhzmpjdqfx.acm-validations.aws."]
    }
    # Paylink landing page (@obsidion/paylink-web) on Vercel. "test" is not
    # a delegated subzone (only dev/staging are), so both are apex-zone CNAMEs.
    # Values are Vercel project-specific targets — not the generic cname.vercel-dns.com.
    "paylink"      = { ttl = 300, records = ["6a3a40c68afb2c17.vercel-dns-016.com."] }
    "paylink.test" = { ttl = 300, records = ["6a3a40c68afb2c17.vercel-dns-016.com."] }
    # WebAuthn RP origin (@obsidion/auth-web) on Vercel — serves the passkey
    # AASA (webcredentials) + .well-known/webauthn related origins.
    "auth" = { ttl = 300, records = ["28cc64c9d0e55255.vercel-dns-016.com."] }
  }
}

######### A/AAAA alias records (CloudFront) ###############
# Alias records, not CNAMEs — apex can't CNAME, and alias queries are free.
# Distributions currently live in the old account; cross-account aliases
# work fine (alias targets resolve by DNS name, not ownership).

locals {
  # name => CloudFront distribution domain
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
    "staging" = {
      ttl = 300
      records = [
        "ns-301.awsdns-37.com.",
        "ns-1083.awsdns-07.org.",
        "ns-736.awsdns-28.net.",
        "ns-1565.awsdns-03.co.uk.",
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
