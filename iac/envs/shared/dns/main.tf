# Public hosted zone for zk.money with DNSSEC signing.
#
# Registrar is currently GoDaddy (registrar ONLY — the live zone is a Route 53
# hosted zone in a different AWS account). The registration transfers to
# Route 53 Domains in this account first; the hosted zone is registrar-
# agnostic, so the transfer changes nothing here. Cutover order: transfer →
# record replication + NS switch → DS publication.

data "aws_caller_identity" "current" {}

resource "aws_route53_zone" "zk_money" {
  name    = var.domain_name
  comment = "zk.money apex — managed by terraform (iac/envs/shared/dns)"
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
# Publishes the delegation-signer record that chains DNSSEC validation from
# the parent zone down to ours. UNCOMMENT ONLY AFTER both of:
#   1. the registration has transferred from GoDaddy to Route 53 Domains in
#      this account (this resource drives the registrar API — it 404s while
#      GoDaddy holds the domain), and
#   2. NS delegation to this zone has fully propagated (publishing a DS that
#      points at keys the live nameservers don't serve takes the domain
#      offline for validating resolvers).
# Signing attributes are read off the KSK directly — nothing to copy by hand.
# Route 53 Domains is a us-east-1-only API, hence the aliased provider.
#
# resource "aws_route53domains_delegation_signer_record" "zk_money" {
#   provider = aws.us_east_1
#
#   domain_name = var.domain_name
#
#   signing_attributes {
#     algorithm  = aws_route53_key_signing_key.zk_money.signing_algorithm_type
#     flags      = aws_route53_key_signing_key.zk_money.flag
#     public_key = aws_route53_key_signing_key.zk_money.public_key
#   }
# }
