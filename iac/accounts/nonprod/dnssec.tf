# ─── DNSSEC signing + ENS DNS-import anchor ──────────────────────────────────
#
# The ENS DNSRegistrar oracle verifies from the ICANN root down, so the chain must be signed at
# every cut: this root signs the zone, then iac/accounts/prod publishes its DS
# (staging_subzone_ds_record, set from this root's ens_anchor_zone_ds_record output after apply).
#
# While the parent publishes that DS, this key is load-bearing for ALL staging.zk.money resolution
# on validating resolvers — treat a pending-deletion alert as a sev-1. Teardown order: remove DS at
# parent → wait parent DS TTL → NOT_SIGNING → deactivate KSK → only then schedule key deletion.

data "aws_route53_zone" "service" {
  name = var.service_domain_zone
}

# Route 53 DNSSEC requires a us-east-1 ECC_NIST_P256 SIGN_VERIFY key (algorithm 13, which the ENS
# oracle supports).
resource "aws_kms_key" "dnssec" {
  provider = aws.us_east_1

  description              = "KSK for Route 53 DNSSEC signing of ${var.service_domain_zone}"
  customer_master_key_spec = "ECC_NIST_P256"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = 30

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

  name          = "alias/dnssec/${replace(var.service_domain_zone, ".", "-")}"
  target_key_id = aws_kms_key.dnssec.key_id
}

resource "aws_route53_key_signing_key" "service" {
  hosted_zone_id             = data.aws_route53_zone.service.zone_id
  key_management_service_arn = aws_kms_key.dnssec.arn
  name                       = "${replace(var.service_domain_zone, ".", "-")}-ksk"
  status                     = "ACTIVE"
}

resource "aws_route53_hosted_zone_dnssec" "service" {
  hosted_zone_id = aws_route53_key_signing_key.service.hosted_zone_id
  signing_status = "SIGNING"

  depends_on = [aws_route53_key_signing_key.service]
}

# The DNSRegistrar assigns ENS ownership to the `a=` address and proveAndClaimWithResolver requires
# the claim tx to come FROM it, so this must be the staging deployer EOA. Leave in place after the
# claim — re-runs and re-claims need it.
resource "aws_route53_record" "ens_import_txt" {
  count = var.ens_anchor_owner_address != "" ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "_ens.${var.service_domain_zone}"
  type    = "TXT"
  ttl     = 300
  records = ["a=${lower(var.ens_anchor_owner_address)}"]
}
