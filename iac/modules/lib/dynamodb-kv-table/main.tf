# Single-partition-key DynamoDB table with optional TTL.
#
# Use case: opaque KV (paylink-storage hash to encrypted blob). No range key,
# no secondary indexes, no streams. If you need any of those, this isn't
# the right module — write a service-specific one.
#
# On-demand billing avoids capacity planning. For tables with predictable
# steady traffic, switching to provisioned later is a one-line change.

resource "aws_dynamodb_table" "this" {
  name         = var.name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = var.partition_key

  attribute {
    name = var.partition_key
    type = var.partition_key_type
  }

  dynamic "ttl" {
    for_each = var.ttl_attribute == null ? [] : [1]
    content {
      enabled        = true
      attribute_name = var.ttl_attribute
    }
  }

  point_in_time_recovery {
    enabled = var.point_in_time_recovery
  }

  server_side_encryption {
    enabled = true
  }

  deletion_protection_enabled = var.deletion_protection

  tags = var.tags
}
