# Etherplan's AWS backend (etherplan docs/operations/aws-cli.md). `etherplan init` checks each requirement:
# string PK and SK keys with point-in-time recovery, a versioned bucket, and an enabled symmetric key.

resource "aws_kms_key" "etherplan" {
  description             = "zk.money ${var.environment} Etherplan plan and journal encryption"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_kms_alias" "etherplan" {
  name          = "alias/zkmoney-etherplan-${var.environment}"
  target_key_id = aws_kms_key.etherplan.key_id
}

resource "aws_dynamodb_table" "etherplan" {
  name                        = "zkmoney-etherplan-${var.environment}"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "PK"
  range_key                   = "SK"
  deletion_protection_enabled = true

  attribute {
    name = "PK"
    type = "S"
  }

  attribute {
    name = "SK"
    type = "S"
  }

  point_in_time_recovery {
    enabled = true
  }

  server_side_encryption {
    enabled = true
  }

  lifecycle {
    prevent_destroy = true
  }
}
