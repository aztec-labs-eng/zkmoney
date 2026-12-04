# secp256k1 signing key in KMS — Aztec-curve keys can't live here (KMS only supports
# RSA/ECDSA-NIST/secp256k1/HMAC). byok=true creates an external-key shell the operator imports
# out-of-band so material never enters TF state; toggling byok on an existing module is a
# destroy+recreate that also rotates the derived EOA address (re-fund + re-register on-chain).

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
  # No key_material_base64 — the unwrapped key never enters TF state; import via
  # kms-import-material.sh.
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

# Delegate key access to IAM; explicit denies also constrain delegated roles.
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

  dynamic "statement" {
    for_each = length(var.denied_signing_principal_arns) == 0 ? [] : [1]
    content {
      sid       = "DenySigningAndKeyChanges"
      effect    = "Deny"
      actions   = ["kms:Sign", "kms:DisableKey", "kms:ScheduleKeyDeletion", "kms:PutKeyPolicy", "kms:CreateGrant"]
      resources = ["*"]
      principals {
        type        = "*"
        identifiers = ["*"]
      }
      condition {
        test     = "ArnLike"
        variable = "aws:PrincipalArn"
        values   = var.denied_signing_principal_arns
      }
    }
  }
}

resource "aws_kms_key_policy" "this" {
  key_id = local.key_id
  policy = data.aws_iam_policy_document.key.json
}

data "aws_caller_identity" "current" {}
