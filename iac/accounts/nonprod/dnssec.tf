# ─── DNSSEC signing + ENS DNS-import anchor ──────────────────────────────────
#
# The staging ENS anchor (alice.staging.zk.money) is claimed on Sepolia via
# the ENS DNSRegistrar (DNSSEC import — deploy-ens-staging.yml). The on-chain
# oracle verifies from the ICANN root trust anchor down, so the full chain
# must be signed at every cut:
#
#   root → .money → zk.money (iac/accounts/prod, already signed)
#     → DS for staging.zk.money in zk.money (iac/accounts/prod/dns.tf, gated on
#       var.staging_subzone_ds_record — set after applying THIS root and
#       reading the ens_anchor_zone_ds_record output)
#     → THIS zone signed (below)
#     → _ens.staging.zk.money TXT (below)
#
# Signing this zone before the parent publishes our DS is safe — validating
# resolvers treat an unsigned delegation as insecure (not bogus) until the DS
# appears. Apply order:
#   1. terraform apply iac/accounts/nonprod → zone signed, read ds output
#   2. set staging_subzone_ds_record in iac/accounts/prod tfvars
#   3. terraform apply iac/accounts/prod → DS published in parent
#
# KMS constraint: Route 53 DNSSEC requires a us-east-1 ECC_NIST_P256
# SIGN_VERIFY key (algorithm 13 — supported by the ENS DNSSEC oracle on both
# Sepolia and mainnet). While a DS for this key is published at the parent,
# the key is load-bearing for ALL staging.zk.money resolution on validating
# resolvers. Treat any pending-deletion alert as a sev-1.
# Teardown: remove DS at parent → wait parent DS TTL → NOT_SIGNING →
# deactivate KSK → only then schedule key deletion.

# Own lookup — app/main.tf has its own copy of this same data source for its
# ACM-validation + service records; no cross-root reference (each root's zone
# lookup is cheap and self-contained, same pattern iac/accounts/prod and iac/envs/prod/app
# already use).
data "aws_route53_zone" "service" {
  name = var.service_domain_zone
}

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

# _ens.<zone> TXT — the DNSRegistrar assigns ENS ownership of staging.zk.money
# to the `a=` address, and proveAndClaimWithResolver requires the claim tx to
# come FROM that address. Must be the staging deployer EOA.
#
# Derive the address (key never leaves SSM):
#   cast wallet address "$(aws ssm get-parameter \
#     --name /obsidion/staging/deploy/DEPLOYER_PRIVATE_KEY \
#     --with-decryption --query Parameter.Value --output text)"
#
# Set ens_anchor_owner_address in terraform.tfvars then apply.
# Leave in place after the claim — re-runs and re-claims need it.
resource "aws_route53_record" "ens_import_txt" {
  count = var.ens_anchor_owner_address != "" ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "_ens.${var.service_domain_zone}"
  type    = "TXT"
  ttl     = 300
  records = ["a=${lower(var.ens_anchor_owner_address)}"]
}
