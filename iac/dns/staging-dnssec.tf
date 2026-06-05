# DNSSEC signing for the staging.zk.money delegated subzone + ENS anchor record.
#
# Everything staging-DNS lives here so the full chain can be applied in one shot:
#
#   root → .money → zk.money (main.tf, already signed)
#     → DS for staging (aws_route53_record.staging_ds, this file)
#     → staging.zk.money signed (aws_route53_hosted_zone_dnssec.staging, this file)
#     → _ens.staging.zk.money TXT (aws_route53_record.staging_ens_txt, this file)
#
# NS delegation for staging is already in records.tf. Apply ORDER matters:
#   1. Apply this file AFTER the zk.money NS delegation is serving staging's
#      actual nameservers (step 3 of the dns-runbook cutover). Signing the
#      subzone before that is safe (resolvers treat it as insecure, not bogus),
#      but publishing the DS before the NS is live takes staging.zk.money
#      offline for validating resolvers.
#   2. In practice: apply this root once during the cutover; Terraform's
#      dependency graph (staging_ds depends_on staged_dnssec) sequences it.
#
# KMS constraint: Route 53 DNSSEC requires a us-east-1 ECC_NIST_P256
# SIGN_VERIFY key (algorithm 13 — supported by the ENS DNSSEC oracle on both
# Sepolia and mainnet). The key is load-bearing for ALL staging.zk.money
# resolution on validating resolvers while the DS is published. Treat any
# pending-deletion alert on aws_kms_key.staging_dnssec as a sev-1.
# Teardown: remove DS → wait parent DS TTL → NOT_SIGNING → deactivate KSK
# → only then schedule key deletion.

# ── Staging subzone data source ───────────────────────────────────────────────

data "aws_route53_zone" "staging" {
  name = "staging.${var.domain_name}"
}

# ── KMS key (must be us-east-1) ───────────────────────────────────────────────

resource "aws_kms_key" "staging_dnssec" {
  provider = aws.us_east_1

  description              = "KSK for Route 53 DNSSEC signing of staging.${var.domain_name}"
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

resource "aws_kms_alias" "staging_dnssec" {
  provider = aws.us_east_1

  name          = "alias/dnssec/staging-${replace(var.domain_name, ".", "-")}"
  target_key_id = aws_kms_key.staging_dnssec.key_id
}

# ── Staging zone KSK + signing ────────────────────────────────────────────────

resource "aws_route53_key_signing_key" "staging" {
  hosted_zone_id             = data.aws_route53_zone.staging.zone_id
  key_management_service_arn = aws_kms_key.staging_dnssec.arn
  name                       = "staging-${replace(var.domain_name, ".", "-")}-ksk"
  status                     = "ACTIVE"
}

resource "aws_route53_hosted_zone_dnssec" "staging" {
  hosted_zone_id = aws_route53_key_signing_key.staging.hosted_zone_id
  signing_status = "SIGNING"

  depends_on = [aws_route53_key_signing_key.staging]
}

# ── DS record in the parent zk.money zone ────────────────────────────────────
# Chains DNSSEC validation from zk.money down into staging.zk.money.
# Terraform's dependency graph ensures staging_ds is applied AFTER the zone
# is signing. Still: do not apply this root until the NS delegation above is
# serving staging's live nameservers (cutover step 3).

resource "aws_route53_record" "staging_ds" {
  zone_id = aws_route53_zone.zk_money.zone_id
  name    = "staging"
  type    = "DS"
  ttl     = 300
  records = [aws_route53_key_signing_key.staging.ds_record]

  depends_on = [aws_route53_hosted_zone_dnssec.staging]
}

# ── _ens TXT record ───────────────────────────────────────────────────────────
# The Sepolia ENS DNSRegistrar reads this to determine who owns the claimed
# name. `a=<address>` must match the deployer that runs deploy-ens-staging.
#
# Derive the address (the key itself never leaves SSM):
#   cast wallet address "$(aws ssm get-parameter \
#     --name /obsidion/staging/deploy/DEPLOYER_PRIVATE_KEY \
#     --with-decryption --query Parameter.Value --output text)"
#
# Set staging_ens_anchor_owner in terraform.tfvars, then apply.
# Leave in place after the claim — re-runs and re-claims need it.

resource "aws_route53_record" "staging_ens_txt" {
  count = var.staging_ens_anchor_owner != "" ? 1 : 0

  zone_id = data.aws_route53_zone.staging.zone_id
  name    = "_ens.staging.${var.domain_name}"
  type    = "TXT"
  ttl     = 300
  records = ["a=${lower(var.staging_ens_anchor_owner)}"]
}
