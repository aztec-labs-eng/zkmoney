# secp256k1 signing key in KMS — for ens-gateway CCIP-Read and bridge-relayer L1 EOA.
# Aztec-curve keys (FPC, admin) can't live here; KMS only supports RSA/ECDSA-NIST/secp256k1/HMAC.
#
# Two shapes selected by var.byok:
#
#   byok = false (default, staging): aws_kms_key. KMS generates the key
#     material inside the HSM at create time. Non-extractable forever.
#     Simple operationally; no offline backup.
#
#   byok = true (prod): aws_kms_external_key. Terraform creates the key
#     shell only (key_material_base64 deliberately omitted from TF so
#     state never sees the material). The operator imports out-of-band
#     via iac/scripts/kms-import-material.sh, having generated and
#     backed up the secp256k1 key locally first. Runtime behaviour is
#     identical to a non-BYOK key once import completes.
#
# These are two distinct resources because AWS provider v6 split BYOK out
# of aws_kms_key into the dedicated aws_kms_external_key. Switching the
# byok flag on an existing module is a destroy+recreate — KMS does not
# support converting key origin in place. Because the Ethereum address is
# derived from the public key, toggling byok ALSO rotates the EOA address
# (callers must re-fund + re-register on-chain).

resource "aws_kms_key" "managed" {
  count = var.byok ? 0 : 1

  description              = var.description
  customer_master_key_spec = "ECC_SECG_P256K1"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = var.deletion_window_in_days
  enable_key_rotation      = false # ECC keys don't support automatic rotation
  tags                     = var.tags
}

resource "aws_kms_external_key" "byok" {
  count = var.byok ? 1 : 0

  description             = var.description
  key_usage               = "SIGN_VERIFY"
  key_spec                = "ECC_SECG_P256K1"
  deletion_window_in_days = var.deletion_window_in_days
  # No key_material_base64: the operator imports out-of-band via
  # kms-import-material.sh so the unwrapped key never enters TF state.
  # The key sits in PendingImport until that script runs.
  tags = var.tags
}

locals {
  key_id  = var.byok ? aws_kms_external_key.byok[0].id : aws_kms_key.managed[0].key_id
  key_arn = var.byok ? aws_kms_external_key.byok[0].arn : aws_kms_key.managed[0].arn
}

resource "aws_kms_alias" "this" {
  name          = "alias/${var.name}"
  target_key_id = local.key_id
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
  key_id = local.key_id
  policy = data.aws_iam_policy_document.key.json
}

data "aws_caller_identity" "current" {}
