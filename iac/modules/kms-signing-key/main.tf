# secp256k1 signing key in KMS — for ens-gateway CCIP-Read and bridge-relayer L1 EOA.
# Aztec-curve keys (FPC, admin) can't live here; KMS only supports RSA/ECDSA-NIST/secp256k1/HMAC.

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

# Account-root only — per-service kms:Sign granted out-of-band so the key doesn't have to
# know its callers up front.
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
