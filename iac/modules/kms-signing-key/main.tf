# secp256k1 signing key in KMS.
#
# For services whose signing key fits a curve KMS supports — ens-gateway's
# CCIP-Read response signer (EIP-191) and the bridge-relayer / sweeper L1
# EOA. The key never leaves the HSM; the service calls KMS.Sign at runtime.
#
# Aztec-curve keys (FPC signing in fees, Aztec admin keys) cannot live here —
# KMS only supports RSA, ECDSA on NIST/secp256k1, and HMAC.

resource "aws_kms_key" "this" {
  description              = var.description
  customer_master_key_spec = "ECC_SECG_P256K1"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = var.deletion_window_in_days
  enable_key_rotation      = false # ECC keys don't support automatic rotation
  tags                     = var.tags
}

resource "aws_kms_alias" "this" {
  name          = "alias/${var.name}"
  target_key_id = aws_kms_key.this.key_id
}

# Key policy grants the AWS account root full control; per-service signing
# access is granted separately via `aws_iam_role_policy.*_kms_sign` attached
# to each consumer's task role (see staging/main.tf). This sidesteps the
# chicken-and-egg between the key (which would want to know its callers up
# front) and the service modules (whose task roles don't exist until they're
# evaluated) — the role-policy attachment happens after both exist.
data "aws_iam_policy_document" "key" {
  statement {
    sid       = "Root"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }
}

resource "aws_kms_key_policy" "this" {
  key_id = aws_kms_key.this.id
  policy = data.aws_iam_policy_document.key.json
}

data "aws_caller_identity" "current" {}
